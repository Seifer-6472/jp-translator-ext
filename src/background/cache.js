// 翻訳キャッシュ（IndexedDB）
// ・エントリ単位で読み書きする（毎回 2,500 件を丸ごと書き出す旧方式を廃止）
// ・キーは「名前空間 + 原文」の SHA-256。原文そのものは保存しない
// ・合計サイズ・件数の上限と有効期限（TTL）を持ち、古いものから削除する
// ・chrome.storage.local とは別の保存領域なので、満杯になっても設定の保存は巻き添えにならない
(function (global) {
  "use strict";
  if (global.SJT_CACHE) return;

  const C = global.SJT_CONFIG;
  const DB_VERSION = 2;
  const STORE = "entries";
  const META = "meta";
  const TOTALS_KEY = "totals";
  const DAY_MS = 24 * 60 * 60 * 1000;
  const TTL_MS = C.CACHE.ttlDays * DAY_MS;

  let dbPromise = null;
  let epoch = 0; // clear() のたびに増やし、クリア前に始まった要求の書き込みを捨てる
  let lastExpirySweep = 0;

  function requestToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  // 途中の要求が失敗したときに未処理の reject が残らないよう、待つ前から catch を付けておく
  function transactionDone(tx) {
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
    });
    done.catch(() => {});
    return done;
  }

  function openOnce() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(C.CACHE.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        let store;
        if (!db.objectStoreNames.contains(STORE)) {
          store = db.createObjectStore(STORE, { keyPath: "k" });
          store.createIndex("at", "at");
        } else {
          store = req.transaction.objectStore(STORE);
        }
        if (!store.indexNames.contains("exp")) store.createIndex("exp", "exp");
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "key" });
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("IndexedDB open blocked"));
    });
  }

  // 開けない（破損など）場合は一度だけ作り直す
  function openDb() {
    if (!dbPromise) {
      dbPromise = openOnce()
        .catch(async (err) => {
          console.warn("[SJT] cache open failed, recreating:", err);
          await requestToPromise(indexedDB.deleteDatabase(C.CACHE.dbName)).catch(() => {});
          return openOnce();
        })
        .catch((err) => {
          dbPromise = null;
          throw err;
        });
    }
    return dbPromise;
  }

  async function sha256Hex(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    let hex = "";
    for (const b of new Uint8Array(buf)) hex += b.toString(16).padStart(2, "0");
    return hex;
  }

  function keyFor(namespace, text) {
    return sha256Hex(namespace + "\u0000" + text);
  }

  // おおよその占有バイト数（キー 64 文字 + オブジェクトの余白 + UTF-16 の訳文）
  function sizeOf(value) {
    return 96 + String(value).length * 2;
  }

  function readTotals(meta) {
    return requestToPromise(meta.get(TOTALS_KEY)).then(
      (t) => t || { key: TOTALS_KEY, count: 0, bytes: 0 }
    );
  }

  // 固定期限（exp インデックス）を過ぎたエントリを物理削除する
  function deleteExpiredByIndex(store, totals, now) {
    if (!store.indexNames.contains("exp")) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const req = store.index("exp").openCursor(IDBKeyRange.upperBound(now));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        const entry = cursor.value || {};
        cursor.delete();
        totals.count = Math.max(0, totals.count - 1);
        totals.bytes = Math.max(0, totals.bytes - (entry.n || 0));
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  // 「at」インデックスを古い順にたどって削除する（期限切れ、または上限超過分）
  function deleteOldest(store, totals, { cutoff = 0, targetCount = Infinity, targetBytes = Infinity }) {
    return new Promise((resolve, reject) => {
      const req = store.index("at").openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        const entry = cursor.value || {};
        const created = typeof entry.createdAt === "number" ? entry.createdAt : entry.at;
        const expired = !(typeof created === "number") || created < cutoff;
        const over = totals.count > targetCount || totals.bytes > targetBytes;
        if (!expired && !over) return resolve();
        cursor.delete();
        totals.count = Math.max(0, totals.count - 1);
        totals.bytes = Math.max(0, totals.bytes - (entry.n || 0));
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function enforceLimits(db, { sweepExpired, shrinkRatio = 0.9, forceShrink = false } = {}) {
    const tx = db.transaction([STORE, META], "readwrite");
    const store = tx.objectStore(STORE);
    const meta = tx.objectStore(META);
    const done = transactionDone(tx);
    const totals = await readTotals(meta);
    const now = Date.now();
    if (sweepExpired) {
      await deleteExpiredByIndex(store, totals, now);
    }
    const overLimit = totals.count > C.CACHE.maxEntries || totals.bytes > C.CACHE.maxBytes;
    const shouldShrink = overLimit || (forceShrink && totals.count > 0);
    if (sweepExpired || shouldShrink) {
      const baseCount = forceShrink ? totals.count : C.CACHE.maxEntries;
      const baseBytes = forceShrink ? totals.bytes : C.CACHE.maxBytes;
      let targetCount = shouldShrink ? Math.floor(baseCount * shrinkRatio) : Infinity;
      const targetBytes = shouldShrink ? Math.floor(baseBytes * shrinkRatio) : Infinity;
      if (forceShrink && totals.count > 0 && targetCount >= totals.count) targetCount = totals.count - 1;
      await deleteOldest(store, totals, {
        cutoff: sweepExpired ? now - TTL_MS : 0,
        targetCount,
        targetBytes
      });
      meta.put(totals);
    }
    await done;
  }

  async function maybeSweepExpired(db) {
    const now = Date.now();
    if (now - lastExpirySweep < 60 * 60 * 1000) return;
    lastExpirySweep = now;
    await enforceLimits(db, { sweepExpired: true });
  }

  async function getMany(keys) {
    const out = new Map();
    if (keys.length === 0) return out;
    const entryEpoch = epoch;
    const db = await openDb();
    await maybeSweepExpired(db).catch((err) => console.warn("[SJT] cache sweep failed:", err));
    if (entryEpoch !== epoch) return out;
    const tx = db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const done = transactionDone(tx);
    const entries = await Promise.all(keys.map((k) => requestToPromise(store.get(k))));
    await done;
    if (entryEpoch !== epoch) return out;
    const now = Date.now();
    const stale = [];
    entries.forEach((entry, i) => {
      if (!entry || typeof entry.v !== "string" || typeof entry.at !== "number") return;
      const created = typeof entry.createdAt === "number" ? entry.createdAt : entry.at;
      if (now - created > TTL_MS) return;
      out.set(keys[i], entry.v);
      if (now - entry.at > DAY_MS) stale.push(entry); // LRU の時刻更新は 1 日 1 回まで（期限自体は延ばさない）
    });
    if (stale.length > 0 && entryEpoch === epoch) touch(db, stale, now, entryEpoch).catch(() => {});
    return out;
  }

  // 最終利用時刻の更新。クリア後の復活や削除済みレコードの再作成を防ぐため、世代と存在を確認する
  async function touch(db, entries, now, entryEpoch) {
    if (entryEpoch !== epoch) return;
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const done = transactionDone(tx);
    const existingList = await Promise.all(entries.map((entry) => requestToPromise(store.get(entry.k))));
    if (entryEpoch !== epoch) {
      try {
        tx.abort();
      } catch {
        /* already finished */
      }
      await done.catch(() => {});
      return;
    }
    for (const existing of existingList) {
      if (!existing) continue;
      store.put({ ...existing, at: now });
    }
    await done;
  }

  async function writeEntries(db, entries) {
    const tx = db.transaction([STORE, META], "readwrite");
    const store = tx.objectStore(STORE);
    const meta = tx.objectStore(META);
    const done = transactionDone(tx);
    const totals = await readTotals(meta);
    const now = Date.now();
    const exp = now + TTL_MS;
    const previous = await Promise.all(entries.map(({ k }) => requestToPromise(store.get(k))));
    entries.forEach(({ k, v }, i) => {
      const n = sizeOf(v);
      const prev = previous[i];
      if (prev) totals.bytes += n - (prev.n || 0);
      else {
        totals.count += 1;
        totals.bytes += n;
      }
      store.put({ k, v, n, at: now, createdAt: now, exp });
    });
    meta.put(totals);
    await done;
    return totals;
  }

  async function putMany(entries, entryEpoch) {
    if (entries.length === 0 || entryEpoch !== epoch) return;
    const db = await openDb();
    if (entryEpoch !== epoch) return;
    let totals;
    try {
      totals = await writeEntries(db, entries);
    } catch (err) {
      if (!err || err.name !== "QuotaExceededError") throw err;
      await enforceLimits(db, { shrinkRatio: 0.5, forceShrink: true }).catch(() => {});
      if (entryEpoch !== epoch) return;
      totals = await writeEntries(db, entries);
    }
    if (totals.count > C.CACHE.maxEntries || totals.bytes > C.CACHE.maxBytes) {
      if (entryEpoch !== epoch) return;
      await enforceLimits(db, {});
    }
  }

  async function clear() {
    epoch += 1;
    const db = await openDb();
    const tx = db.transaction([STORE, META], "readwrite");
    tx.objectStore(STORE).clear();
    tx.objectStore(META).put({ key: TOTALS_KEY, count: 0, bytes: 0 });
    await transactionDone(tx);
  }

  async function stats() {
    const db = await openDb();
    const tx = db.transaction(META, "readonly");
    const done = transactionDone(tx);
    const totals = await readTotals(tx.objectStore(META));
    await done;
    return { count: totals.count, bytes: totals.bytes };
  }

  global.SJT_CACHE = Object.freeze({
    keyFor,
    getMany,
    putMany,
    clear,
    stats,
    enforceLimits,
    openDb,
    currentEpoch: () => epoch
  });
})(globalThis);
