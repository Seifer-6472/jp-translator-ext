// 動的監視と遅延翻訳
// ・MutationObserver のレコードから変化した部分木だけを「汚れた起点」として集め、まとめて走査する（全体の再走査をしない: B-07）
// ・デバウンスに最大待ち時間を設け、短い周期で変化し続ける要素があっても翻訳が止まらないようにする（B-07）
// ・サイト側の文字の書き換え（characterData）も監視し、訳の記録を外して訳し直す（B-05）
// ・画面から遠い部分は IntersectionObserver で近づいたときに訳す（D-01）
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.watch) return;

  const C = global.SJT_CONFIG;
  const COL = SJT.collect;
  const AP = SJT.apply;

  const VISIBILITY_ATTRS = new Set(["class", "style", "hidden", "open", "aria-hidden", "popover"]);
  const OBSERVE_OPTIONS = {
    childList: true,
    subtree: true,
    characterData: true,
    characterDataOldValue: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [
      "class", "style", "hidden", "open", "aria-hidden", "popover",
      "lang", "translate", "contenteditable", "role", "placeholder", "value", "label"
    ]
  };
  const MAX_DIRTY_ROOTS = 400;
  const FULL_SCAN_MIN_MS = 1500;
  const FULL_SCAN_MAX_MS = 30000;
  const VOLATILE_RECHECK_MS = 4500;

  // handlers: { onFlush(roots, { full }), onLazy(units), onSelect(select) }
  function createWatcher(handlers) {
    let observer = null;
    const observedRoots = new WeakSet();
    let dirty = new Set();
    let timer = null;
    let firstDirtyAt = 0;
    let fullScanTimer = null;
    let fullScanDelay = FULL_SCAN_MIN_MS;
    let wantFull = false;
    let hiddenSeen = new WeakSet();
    let hiddenAncestors = new WeakSet();
    let io = null;
    let pending = new Map(); // 画面外のアンカー要素 -> 待機件数（スクロール時に再走査するため古い単位は保持しない）
    let volatileTimer = null;
    let volatileRoots = new Set();
    let active = false;
    let paused = false;

    function isOurs(node) {
      if (!node) return false;
      const el = node.nodeType === 1 ? node : node.parentElement;
      for (let e = el; e; e = e.parentElement) if (AP.isOwnElement(e)) return true;
      return false;
    }

    function markDirty(node) {
      if (!node) return;
      dirty.add(node);
      schedule();
    }

    function schedule() {
      if (!active || paused) return;
      const t = Date.now();
      if (!firstDirtyAt) firstDirtyAt = t;
      if (timer) clearTimeout(timer);
      const wait = Math.max(0, Math.min(C.LIMITS.dynamicDebounceMs, firstDirtyAt + C.LIMITS.dynamicMaxWaitMs - t));
      timer = setTimeout(fire, wait);
    }

    function fire() {
      timer = null;
      firstDirtyAt = 0;
      if (!active || paused) return;
      const nodes = Array.from(dirty);
      dirty = new Set();
      if (nodes.length === 0) return;
      AP.purge();
      purgePending();
      if (nodes.length > MAX_DIRTY_ROOTS) {
        handlers.onFlush([], { full: true });
        return;
      }
      const ctx = COL.createScanContext({});
      const lifted = [];
      for (const n of nodes) {
        if (!n.isConnected) continue;
        const root = COL.liftToContainer(n, ctx);
        if (root) lifted.push(root);
      }
      const roots = COL.dedupeRoots(lifted);
      if (roots.length) handlers.onFlush(roots, { full: false });
    }

    function requestFullScan() {
      if (!active || paused || fullScanTimer) return;
      wantFull = true;
      fullScanTimer = setTimeout(() => {
        fullScanTimer = null;
        if (!active || paused || !wantFull) return;
        wantFull = false;
        handlers.onFlush([], { full: true });
      }, fullScanDelay);
    }

    // 全体走査で新しい文章が見つからなければ間隔を延ばす（クラスを変え続けるページで走査し続けない）
    function noteFullScanResult(found) {
      fullScanDelay = found ? FULL_SCAN_MIN_MS : Math.min(FULL_SCAN_MAX_MS, fullScanDelay * 2);
    }

    function handleAttribute(m) {
      const el = m.target;
      if (isOurs(el)) return;
      const attr = m.attributeName;
      if (attr === "contenteditable" || attr === "role") {
        // 編集可能になった領域に入れた訳は原文に戻す（訳文がエディタに取り込まれて保存されないように）
        if (COL.isInEditable(el)) AP.restoreWithin(el);
        else markDirty(el);
        return;
      }
      if (COL.isInEditable(el)) return;
      if (attr === "placeholder" || attr === "value" || attr === "label") {
        if (m.oldValue !== null && m.oldValue === el.getAttribute(attr)) return;
        AP.noteAttrChanged(el, attr);
        markDirty(el);
        return;
      }
      if (attr === "lang" || attr === "translate") {
        markDirty(el);
        return;
      }
      if (!VISIBILITY_ATTRS.has(attr)) return;
      if (m.oldValue === el.getAttribute(attr)) return;
      if (hiddenSeen.has(el) || hiddenAncestors.has(el)) {
        markDirty(el); // 前回の走査で非表示だった要素（またはその祖先）が変化した
        return;
      }
      if (attr === "open" || attr === "hidden" || attr === "aria-hidden" || attr === "popover") {
        markDirty(el);
        return;
      }
      const tag = el.localName;
      if (tag === "html" || tag === "body") requestFullScan(); // ページ全体の表示切り替え（モーダル表示など）
    }

    function handleRecords(records) {
      for (const m of records) {
        if (m.type === "characterData") {
          const node = m.target;
          if (m.oldValue === node.nodeValue) continue;
          if (isOurs(node) || COL.isInEditable(node)) continue;
          const opt = node.parentElement && node.parentElement.localName === "option" ? node.parentElement : null;
          if (opt) {
            AP.noteAttrChanged(opt, "label");
            if (opt.parentElement) markDirty(opt.parentElement);
            continue;
          }
          AP.noteTextChanged(node);
          markDirty(node);
        } else if (m.type === "childList") {
          const target = m.target;
          if (isOurs(target)) continue;
          for (const n of m.removedNodes) {
            if (n.nodeType === 1 && AP.noteOwnRemoved(n)) markDirty(target);
            else if (AP.noteSourceRemoved(n)) markDirty(target);
          }
          if (target.localName === "option") {
            AP.noteAttrChanged(target, "label");
            if (target.parentElement) markDirty(target.parentElement);
            continue;
          }
          if (COL.isInEditable(target)) continue;
          for (const n of m.addedNodes) {
            if (n.nodeType === 8) continue;
            if (n.nodeType === 3) {
              if (/\S/.test(n.nodeValue)) markDirty(target);
              continue;
            }
            if (n.nodeType === 1 && !AP.isOwnElement(n)) markDirty(n);
          }
        } else if (m.type === "attributes") {
          handleAttribute(m);
        }
      }
    }

    function onMutations(records) {
      if (!active) return;
      handleRecords(records);
      // 処理中に外した対訳要素などの自分の変更は捨てる
      if (observer) observer.takeRecords();
    }

    function observeRoot(root) {
      if (!observer || !root || observedRoots.has(root)) return;
      try {
        observer.observe(root, OBSERVE_OPTIONS);
        observedRoots.add(root);
      } catch {
        /* 監視できない（切り離されたノードなど） */
      }
    }

    function onIntersect(entries) {
      const anchors = [];
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const count = pending.get(e.target);
        pending.delete(e.target);
        io.unobserve(e.target);
        if (count) anchors.push(e.target);
      }
      if (anchors.length && active && !paused) handlers.onLazy(anchors);
    }

    function defer(units) {
      if (!io) return 0;
      const counts = new Map();
      for (const u of units) {
        counts.set(u.anchor, (counts.get(u.anchor) || 0) + 1);
      }
      for (const [anchor, count] of counts) {
        pending.set(anchor, count);
        io.observe(anchor);
      }
      return units.length;
    }

    function cancelDeferred(anchors) {
      for (const a of anchors) {
        if (pending.delete(a) && io) io.unobserve(a);
      }
    }

    function purgePending() {
      for (const anchor of pending.keys()) {
        if (!anchor.isConnected) {
          pending.delete(anchor);
          if (io) io.unobserve(anchor);
        }
      }
    }

    function pendingCount() {
      let n = 0;
      for (const count of pending.values()) n += count;
      return n;
    }

    // 書き換えが続いて保留したブロックは、変化が落ち着いてから走査し直す
    function deferVolatile(roots) {
      for (const r of roots) volatileRoots.add(r);
      if (volatileTimer || volatileRoots.size === 0) return;
      volatileTimer = setTimeout(() => {
        volatileTimer = null;
        const list = Array.from(volatileRoots);
        volatileRoots = new Set();
        for (const r of list) if (r.isConnected) markDirty(r);
      }, VOLATILE_RECHECK_MS);
    }

    function selectFromEvent(e) {
      const path = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
      for (const n of path) {
        if (n && n.nodeType === 1 && n.localName === "select") return n;
      }
      return null;
    }

    // ドロップダウンを開こうとしたときに、未翻訳の選択肢を訳す（後から入れ替わった選択肢も対象: B-19）
    function onSelectEvent(e) {
      if (!active || paused) return;
      const select = selectFromEvent(e);
      if (select && !COL.isInEditable(select)) handlers.onSelect(select);
    }

    function start({ root, shadowRoots = [], watchMutations = true, lazy = false }) {
      stop();
      active = true;
      paused = false;
      hiddenSeen = new WeakSet();
      hiddenAncestors = new WeakSet();
      if (watchMutations) {
        observer = new MutationObserver(onMutations);
        observeRoot(root);
        for (const sr of shadowRoots) observeRoot(sr);
        // 自分の DOM 変更の前後で未配信レコードを処理・破棄する（B-06: 非同期に届く自分の変更を誤検知しない）
        AP.setObserverHooks({
          flush() {
            if (!observer) return;
            const recs = observer.takeRecords();
            if (recs.length) handleRecords(recs);
          },
          discard() {
            if (observer) observer.takeRecords();
          }
        });
        document.addEventListener("pointerdown", onSelectEvent, true);
        document.addEventListener("focusin", onSelectEvent, true);
        document.addEventListener("keydown", onSelectEvent, true);
      }
      if (lazy && typeof IntersectionObserver === "function") {
        io = new IntersectionObserver(onIntersect, { rootMargin: C.LIMITS.lazyRootMargin });
      }
    }

    function stop() {
      active = false;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      AP.setObserverHooks(null);
      if (timer) clearTimeout(timer);
      if (fullScanTimer) clearTimeout(fullScanTimer);
      if (volatileTimer) clearTimeout(volatileTimer);
      timer = fullScanTimer = volatileTimer = null;
      firstDirtyAt = 0;
      wantFull = false;
      fullScanDelay = FULL_SCAN_MIN_MS;
      dirty = new Set();
      volatileRoots = new Set();
      if (io) io.disconnect();
      io = null;
      pending = new Map();
      document.removeEventListener("pointerdown", onSelectEvent, true);
      document.removeEventListener("focusin", onSelectEvent, true);
      document.removeEventListener("keydown", onSelectEvent, true);
    }

    // 自動翻訳を一時停止する（予算超過・連続失敗）。監視は止め、既に入れた訳はそのまま残す
    function pause() {
      paused = true;
      if (timer) clearTimeout(timer);
      if (fullScanTimer) clearTimeout(fullScanTimer);
      if (volatileTimer) clearTimeout(volatileTimer);
      timer = fullScanTimer = volatileTimer = null;
      firstDirtyAt = 0;
      dirty = new Set();
      volatileRoots = new Set();
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      AP.setObserverHooks(null);
      if (io) io.disconnect();
      io = null;
      pending = new Map();
      document.removeEventListener("pointerdown", onSelectEvent, true);
      document.removeEventListener("focusin", onSelectEvent, true);
      document.removeEventListener("keydown", onSelectEvent, true);
    }

    return {
      start,
      stop,
      pause,
      defer,
      cancelDeferred,
      pendingCount,
      deferVolatile,
      observeRoot,
      requestFullScan,
      noteFullScanResult,
      noteHidden: (el) => {
        hiddenSeen.add(el);
        for (let p = el.parentElement; p && p.localName !== "body" && p.localName !== "html"; p = p.parentElement) {
          hiddenAncestors.add(p);
        }
      },
      get active() {
        return active && !paused;
      },
      get hasPendingWork() {
        return dirty.size > 0 || Boolean(timer) || Boolean(fullScanTimer);
      }
    };
  }

  SJT.watch = Object.freeze({ createWatcher });
})(globalThis);
