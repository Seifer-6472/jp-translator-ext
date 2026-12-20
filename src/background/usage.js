// 外部 API の利用量（日次・月次）の記録と、1 日の上限文字数による送信停止
// Chrome内蔵AI（端末内）の処理量は localChars に別に数え、外部 API の上限には含めない
(function (global) {
  "use strict";
  if (global.SJT_USAGE) return;

  const C = global.SJT_CONFIG;
  const { ApiError } = global.SJT_HTTP;
  const STORAGE_KEY = "sjtUsageStats";

  let writeQueue = Promise.resolve();
  let reserveQueue = Promise.resolve();
  let reservedChars = 0;
  const autoBudgets = new Map(); // tabId -> { runId, used, window: [[at, chars]] }

  function localDay(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function emptyTotals() {
    return {
      chars: 0,
      requests: 0,
      geminiInputTokens: 0,
      geminiOutputTokens: 0,
      geminiThoughtTokens: 0,
      deeplBilledChars: 0,
      localChars: 0
    };
  }

  function normalize(stats) {
    const day = localDay();
    const month = day.slice(0, 7);
    const out = stats && typeof stats === "object" ? { ...stats } : {};
    if (out.day !== day || !out.today) {
      out.day = day;
      out.today = emptyTotals();
    }
    if (out.month !== month || !out.thisMonth) {
      out.month = month;
      out.thisMonth = emptyTotals();
    }
    return out;
  }

  async function read() {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    return normalize(data[STORAGE_KEY]);
  }

  // API に送る前に直列予約する（並列バッチが同時に上限を超過しないように）
  function reserve(chars, dailyLimit) {
    const run = async () => {
      await writeQueue;
      if (dailyLimit > 0) {
        const stats = await read();
        if (stats.today.chars + reservedChars + chars > dailyLimit) {
          throw new ApiError(
            "BUDGET",
            `本日の外部API送信の上限（${dailyLimit.toLocaleString("ja-JP")}文字）に達したため送信を止めました。上限は設定ページで変更できます。`,
            { fatal: true }
          );
        }
      }
      reservedChars += chars;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          reservedChars = Math.max(0, reservedChars - chars);
        }
      };
    };
    const next = reserveQueue.catch(() => {}).then(run);
    reserveQueue = next.catch(() => {});
    return next;
  }

  // タブ共通の自動翻訳予算（複数フレームがあっても合算して上限を守る）
  function consumeAuto(tabId, runId, chars) {
    const key = typeof tabId === "number" ? tabId : "global";
    const id = runId || "";
    let entry = autoBudgets.get(key);
    if (!entry || (id && entry.runId !== id)) {
      entry = { runId: id, used: 0, window: [] };
      autoBudgets.set(key, entry);
    }
    const t = Date.now();
    entry.window = entry.window.filter(([at]) => t - at < 60000);
    const lastMinute = entry.window.reduce((s, [, n]) => s + n, 0);
    if (entry.used + chars > C.LIMITS.autoCharsPerRun || lastMinute + chars > C.LIMITS.autoCharsPerMinute) {
      throw new ApiError(
        "AUTO_BUDGET",
        `自動翻訳の上限（1分あたり ${C.LIMITS.autoCharsPerMinute.toLocaleString("ja-JP")} 文字・1回あたり ${C.LIMITS.autoCharsPerRun.toLocaleString("ja-JP")} 文字）に達したため、スクロールや更新に合わせた翻訳を停止しました。続けるには「翻訳する」を押してください。`,
        { fatal: true }
      );
    }
    entry.used += chars;
    entry.window.push([t, chars]);
  }

  function resetAuto(tabId) {
    if (typeof tabId === "number") autoBudgets.delete(tabId);
  }

  function record({ engine, chars, apiCalls, usage, billedChars }) {
    writeQueue = writeQueue
      .then(async () => {
        const stats = await read();
        for (const t of [stats.today, stats.thisMonth]) {
          t.chars += chars || 0;
          t.requests += apiCalls || 0;
          if (engine === "gemini" && usage) {
            t.geminiInputTokens += usage.inputTokens || 0;
            t.geminiOutputTokens += usage.outputTokens || 0;
            t.geminiThoughtTokens += usage.thoughtTokens || 0;
          }
          if (engine === "deepl") t.deeplBilledChars += billedChars || 0;
        }
        await chrome.storage.local.set({ [STORAGE_KEY]: stats });
      })
      .catch((err) => console.warn("[SJT] usage record failed:", err));
    return writeQueue;
  }

  // Chrome内蔵AI で処理した文字数（送信していないので上限の判定には使わない）
  function recordLocal(chars) {
    if (!(chars > 0)) return writeQueue;
    writeQueue = writeQueue
      .then(async () => {
        const stats = await read();
        for (const t of [stats.today, stats.thisMonth]) t.localChars = (Number(t.localChars) || 0) + chars;
        await chrome.storage.local.set({ [STORAGE_KEY]: stats });
      })
      .catch((err) => console.warn("[SJT] usage record failed:", err));
    return writeQueue;
  }

  async function snapshot() {
    return read();
  }

  global.SJT_USAGE = Object.freeze({ reserve, consumeAuto, resetAuto, record, recordLocal, snapshot });
})(globalThis);
