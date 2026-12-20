// 翻訳プロバイダーの呼び出し（content script 側の窓口）
// Chrome内蔵AI（Translator / Prompt API）・Gemini・DeepL はすべて service worker で実行する（ADR-01）。
// content script は実行計画（PLAN_PROVIDERS）を受け取り、段ごとに TRANSLATE_BATCH を送るだけで、
// API キーや内蔵AI のインスタンスは扱わない
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.engines) return;

  const C = global.SJT_CONFIG;
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  class EngineError extends Error {
    constructor(code, message, { fatal = false } = {}) {
      super(message);
      this.name = "EngineError";
      this.code = code;
      this.fatal = fatal;
    }
  }

  function meta(id) {
    return C.PROVIDERS[id] || null;
  }

  function isExternal(id) {
    const m = meta(id);
    return Boolean(m && m.external);
  }

  function isLocal(id) {
    const m = meta(id);
    return Boolean(m && !m.external);
  }

  function markupStyleFor(id) {
    const m = meta(id);
    return (m && m.markupStyle) || null;
  }

  // 状態表示の名前（スタイルに対応する段は、標準以外のスタイルを括弧で添える）
  function label(id, session) {
    const m = meta(id);
    if (!m) return String(id || "");
    const style = C.STYLES[session && session.geminiStyle] || C.STYLES.standard;
    if (id === "gemini") return `Gemini(${style.label})`;
    if (m.supportsStyle && style !== C.STYLES.standard) return `${m.label}(${style.label})`;
    return m.label;
  }

  async function send(message) {
    let res;
    try {
      res = await chrome.runtime.sendMessage(message);
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (/context invalidated/i.test(msg)) {
        throw new EngineError("CONTEXT_INVALIDATED", "拡張機能が更新されたため中断しました。ページを再読み込みしてください。", { fatal: true });
      }
      throw new EngineError("NO_RESPONSE", "拡張機能のバックグラウンド処理と通信できませんでした（" + msg.slice(0, 120) + "）。");
    }
    if (!res || !res.ok) {
      throw new EngineError((res && res.code) || "ERROR", (res && res.error) || "翻訳リクエストに失敗しました。", {
        fatal: Boolean(res && res.fatal)
      });
    }
    return res;
  }

  function sanitizeStage(s) {
    if (!s || typeof s !== "object" || !has(C.PROVIDERS, s.id)) return null;
    const accepts = s.accepts === "plain" || s.accepts === "markup" ? s.accepts : "all";
    return { id: s.id, accepts, meta: C.PROVIDERS[s.id] };
  }

  // 実行計画を service worker に問い合わせる（engine・スタイルはこのページに渡されたセッションの値を使う）
  // → { stages: [{ id, accepts, meta }], unconsented, downloadNeeded, promptDownloadable, styleIgnored, sourceLang, ... }
  async function plan(session, { pageLang = "", sample = "" } = {}) {
    const res = await send({
      type: "PLAN_PROVIDERS",
      engine: session.engine,
      style: session.geminiStyle,
      customPrompt: session.geminiCustomPrompt,
      pageLang,
      sample: String(sample || "").slice(0, 2000)
    });
    const raw = res.plan && typeof res.plan === "object" ? res.plan : {};
    const stages = (Array.isArray(raw.stages) ? raw.stages : []).map(sanitizeStage).filter(Boolean);
    const ids = (list) => (Array.isArray(list) ? list.filter((e) => e === "gemini" || e === "deepl") : []);
    return {
      stages,
      unconsented: ids(raw.unconsented),
      downloadNeeded: Boolean(raw.downloadNeeded),
      promptDownloadable: Boolean(raw.promptDownloadable),
      styleRequested: Boolean(raw.styleRequested),
      styleIgnored: Boolean(raw.styleIgnored),
      blocked: Boolean(raw.blocked),
      sourceLang: typeof raw.sourceLang === "string" ? raw.sourceLang : "",
      sourceLangName: typeof raw.sourceLangName === "string" ? raw.sourceLangName : "",
      translator: typeof raw.translator === "string" ? raw.translator : "",
      prompt: typeof raw.prompt === "string" ? raw.prompt : ""
    };
  }

  // 1 バッチを翻訳する。items: [{ text, hint }]、format: "plain" | "markup"
  async function translate(stage, items, format, ctx) {
    const s = ctx.session;
    const res = await send({
      type: "TRANSLATE_BATCH",
      provider: stage.id,
      texts: items.map((it) => it.text),
      hints: items.map((it) => it.hint || ""),
      format: format === "markup" ? "markup" : "plain",
      sourceLang: (ctx.plan && ctx.plan.sourceLang) || "",
      pageLang: ctx.pageLang || "",
      options: {
        model: s.geminiModel,
        style: s.geminiStyle,
        customPrompt: s.geminiCustomPrompt,
        useCache: s.useCache !== false,
        auto: Boolean(ctx.auto),
        runId: s.runId || ""
      }
    });
    if (!Array.isArray(res.translations) || res.translations.length !== items.length) {
      throw new EngineError("BAD_RESPONSE", "翻訳結果の形式が正しくありません。");
    }
    return res;
  }

  // 原文に戻したときに service worker 側の推論を打ち切り、必要なら内蔵AI のセッションを解放してもらう
  function dispose(opts = {}) {
    try {
      const p = chrome.runtime.sendMessage({ type: "DISPOSE_LOCAL_AI", releaseSessions: opts.releaseSessions !== false });
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch {
      /* 拡張機能の更新後などで送れない場合は何もしない */
    }
  }

  SJT.engines = Object.freeze({
    EngineError,
    meta,
    isExternal,
    isLocal,
    markupStyleFor,
    label,
    plan,
    translate,
    dispose
  });
})(globalThis);
