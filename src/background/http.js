// 外部 API 呼び出しの共通処理（タイムアウト・再試行・エラー整形）
(function (global) {
  "use strict";
  if (global.SJT_HTTP) return;

  const C = global.SJT_CONFIG;

  // code: 呼び出し側（content script）が自動翻訳の停止判断などに使う分類
  // fatal: 再試行しても直らない（キー不正・上限到達・同意なし等）
  class ApiError extends Error {
    constructor(code, message, { status = 0, fatal = false } = {}) {
      super(message);
      this.name = "ApiError";
      this.code = code;
      this.status = status;
      this.fatal = fatal;
    }
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504, 529]);

  function backoffMs(attempt) {
    return 600 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
  }

  function parseRetryAfter(res) {
    const value = res.headers && typeof res.headers.get === "function" ? res.headers.get("retry-after") : null;
    if (!value) return null;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(value);
    return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
  }

  // ・各試行の直前に beforeAttempt() を呼び、同意・除外サイト・上限を確認して予約を取得する
  // ・応答が timeoutMs 以内に来なければ打ち切る（MV3 SW の 30 秒制限の手前）
  // ・429/5xx は Retry-After を優先して待ち、無ければ指数バックオフで再試行する
  // ・ネットワーク例外（fetch の reject）も再試行する
  async function requestWithRetry(url, options, { retries = C.LIMITS.maxRetries, timeoutMs = C.LIMITS.requestTimeoutMs, beforeAttempt = null } = {}) {
    for (let attempt = 0; ; attempt++) {
      const gate = beforeAttempt ? await beforeAttempt() : null;
      const reqOptions = typeof options === "function" ? options(gate) : options;
      let res;
      try {
        res = await fetch(url, { ...reqOptions, signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        if (gate && gate.onAbort) await gate.onAbort();
        if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
          throw new ApiError("TIMEOUT", `応答が ${Math.round(timeoutMs / 1000)} 秒以内に返りませんでした。`);
        }
        if (attempt < retries) {
          await sleep(backoffMs(attempt));
          continue;
        }
        throw new ApiError("NETWORK", "ネットワークに接続できませんでした（" + String((err && err.message) || err) + "）。");
      }
      if (RETRYABLE_STATUS.has(res.status) && attempt < retries) {
        const wait = parseRetryAfter(res) ?? backoffMs(attempt);
        if (wait <= C.LIMITS.maxRetryAfterMs) {
          if (gate && gate.onSent) await gate.onSent({ apiCalls: 1 });
          try {
            await res.body?.cancel();
          } catch {
            /* 本文の破棄に失敗しても再試行は続ける */
          }
          await sleep(wait);
          continue;
        }
      }
      return { res, gate };
    }
  }

  async function fetchWithRetry(url, options, opts = {}) {
    const { res } = await requestWithRetry(url, options, opts);
    return res;
  }

  // エラー本文から人が読めるメッセージだけを取り出し、長さを制限する
  async function readErrorDetail(res) {
    let text = "";
    try {
      text = await res.text();
    } catch {
      /* 本文なし */
    }
    let message = text;
    try {
      const json = JSON.parse(text);
      message = (json && json.error && json.error.message) || (json && json.message) || text;
    } catch {
      if (/^\s*</.test(text)) message = ""; // プロキシ等の HTML エラーページは表示しない
    }
    message = String(message || "").replace(/\s+/g, " ").trim();
    return message.length > 240 ? message.slice(0, 240) + "…" : message;
  }

  global.SJT_HTTP = Object.freeze({ ApiError, fetchWithRetry, requestWithRetry, readErrorDetail, sleep });
})(globalThis);
