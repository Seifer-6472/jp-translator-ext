// 翻訳エンジン: Chrome 内蔵 AI（端末内で処理）と、service worker 経由の Gemini / DeepL
// API キーは content script では扱わない（service worker が storage から直接読む）
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.engines) return;

  const C = global.SJT_CONFIG;
  const TF = SJT.textFilter;

  class EngineError extends Error {
    constructor(code, message, { fatal = false } = {}) {
      super(message);
      this.name = "EngineError";
      this.code = code;
      this.fatal = fatal;
    }
  }

  const MARKUP_STYLE = { gemini: "compact", deepl: "xml", builtin: null };

  function isExternal(engine) {
    return Boolean(C.ENGINES[engine] && C.ENGINES[engine].external);
  }

  function markupStyleFor(engine) {
    return MARKUP_STYLE[engine] || null;
  }

  function label(engine, session) {
    if (engine === "gemini") {
      const style = C.STYLES[session.geminiStyle] || C.STYLES.standard;
      return `Gemini(${style.label})`;
    }
    return (C.ENGINES[engine] && C.ENGINES[engine].label) || engine;
  }

  // --- Chrome 内蔵 AI（Translator / LanguageDetector API）---

  const translators = new Map(); // 原文言語 -> Promise<Translator>（実行中は使い回し、復元時に破棄する）
  const availabilityCache = new Map();
  const detectCache = new Map();
  let detectorPromise = null;

  function builtinSupported() {
    const T = global.Translator;
    return Boolean(T && typeof T.create === "function" && typeof T.availability === "function");
  }

  async function builtinAvailability(sourceLanguage) {
    if (!builtinSupported()) return "unsupported";
    if (availabilityCache.has(sourceLanguage)) return availabilityCache.get(sourceLanguage);
    let result;
    try {
      result = await global.Translator.availability({ sourceLanguage, targetLanguage: "ja" });
    } catch {
      result = "unavailable";
    }
    availabilityCache.set(sourceLanguage, result);
    return result;
  }

  function getTranslator(sourceLanguage) {
    let p = translators.get(sourceLanguage);
    if (!p) {
      p = global.Translator.create({ sourceLanguage, targetLanguage: "ja" });
      translators.set(sourceLanguage, p);
      p.catch(() => {
        if (translators.get(sourceLanguage) === p) translators.delete(sourceLanguage);
      });
    }
    return p;
  }

  function getDetector() {
    const LD = global.LanguageDetector;
    if (!LD || typeof LD.create !== "function") return Promise.resolve(null);
    if (!detectorPromise) {
      detectorPromise = (async () => {
        const availability = typeof LD.availability === "function" ? await LD.availability() : "available";
        // モデルのダウンロードにはページ上でのユーザー操作が必要なため、取得済みの場合だけ使う
        return availability === "available" ? LD.create() : null;
      })().catch(() => null);
    }
    return detectorPromise;
  }

  async function detectLanguage(text) {
    const key = text.slice(0, 500);
    if (detectCache.has(key)) return detectCache.get(key);
    let lang = null;
    const detector = await getDetector();
    if (detector) {
      try {
        const results = await detector.detect(key);
        const top = results && results[0];
        if (top && top.confidence >= 0.5 && top.detectedLanguage && top.detectedLanguage !== "und") {
          lang = TF.baseLang(top.detectedLanguage);
        }
      } catch {
        lang = null;
      }
    }
    if (detectCache.size > 3000) detectCache.clear();
    detectCache.set(key, lang);
    return lang;
  }

  // 原文の言語: 設定 > 十分な長さの文章の言語判定 > 要素/ページの lang > 判定（短文）> 英語
  // （<html lang="ja"> のページ内の外国語を一律に英語とみなさない: B-09）
  async function sourceLanguageFor(text, hint, ctx) {
    const fixed = ctx.session.sourceLang;
    if (fixed && fixed !== "auto") return fixed;
    if (text.length >= 24) {
      const detected = await detectLanguage(text);
      if (detected) return detected;
    }
    const h = TF.baseLang(hint);
    if (/^[a-z]{2,3}$/.test(h) && h !== "ja") return h;
    if (ctx.pageLang && ctx.pageLang !== "ja") return ctx.pageLang;
    const detected = await detectLanguage(text);
    return detected || "en";
  }

  function describeBuiltinError(err) {
    const name = err && err.name;
    if (name === "NotAllowedError") {
      return "内蔵AIの言語モデルが未取得のため使用できませんでした（初回のダウンロードにはページ上での操作が必要です）。";
    }
    if (name === "NotSupportedError") return "内蔵AIはこの言語の組み合わせに対応していません。";
    return "内蔵AIでの翻訳に失敗しました（" + String((err && err.message) || err).slice(0, 120) + "）。";
  }

  // items: [{ text, hint }] → { translations: (string|null)[], failures, unavailable }
  async function translateBuiltin(items, ctx) {
    if (!builtinSupported()) {
      throw new EngineError("BUILTIN_UNSUPPORTED", "このブラウザは Chrome 内蔵AI（Translator API）に対応していません。", { fatal: true });
    }
    const translations = new Array(items.length).fill(null);
    let failures = 0;
    let lastError = null;
    const unusable = new Map(); // 言語 -> エラー（生成に失敗した言語は以降試さない）
    for (let i = 0; i < items.length; i++) {
      if (ctx.isCurrent && !ctx.isCurrent()) break;
      const { text, hint } = items[i];
      try {
        const lang = await sourceLanguageFor(text, hint, ctx);
        if (lang === "ja") {
          translations[i] = text;
          continue;
        }
        if (unusable.has(lang)) throw unusable.get(lang);
        const availability = await builtinAvailability(lang);
        if (availability === "unavailable" || availability === "unsupported") {
          const err = new EngineError("BUILTIN_PAIR", `内蔵AIは「${lang} → 日本語」の翻訳に対応していません。`);
          unusable.set(lang, err);
          throw err;
        }
        let translator;
        try {
          translator = await getTranslator(lang);
        } catch (err) {
          const e = new EngineError("BUILTIN_CREATE", describeBuiltinError(err));
          unusable.set(lang, e);
          throw e;
        }
        const out = await translator.translate(text);
        translations[i] = typeof out === "string" && out.trim() ? out : null;
        if (translations[i] === null) failures++;
      } catch (err) {
        failures++;
        lastError = err;
      }
    }
    return { translations, failures, unavailable: unusable.size > 0, lastError };
  }

  function disposeBuiltin() {
    for (const p of translators.values()) {
      p.then(
        (t) => {
          try {
            if (t && typeof t.destroy === "function") t.destroy();
          } catch {
            /* 破棄済み */
          }
        },
        () => {}
      );
    }
    translators.clear();
    if (detectorPromise) {
      detectorPromise.then((d) => {
        try {
          if (d && typeof d.destroy === "function") d.destroy();
        } catch {
          /* 破棄済み */
        }
      });
    }
    detectorPromise = null;
    detectCache.clear();
    availabilityCache.clear();
  }

  // --- Gemini / DeepL（service worker に依頼）---

  async function translateRemote(engine, texts, format, ctx) {
    const s = ctx.session;
    let res;
    try {
      res = await chrome.runtime.sendMessage({
        type: "TRANSLATE_BATCH",
        engine,
        texts,
        format: format === "markup" ? "markup" : "plain",
        options: {
          model: s.geminiModel,
          style: s.geminiStyle,
          customPrompt: s.geminiCustomPrompt,
          useCache: s.useCache !== false,
          auto: Boolean(ctx.auto),
          runId: s.runId || ""
        }
      });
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
    if (!Array.isArray(res.translations) || res.translations.length !== texts.length) {
      throw new EngineError("BAD_RESPONSE", "翻訳結果の形式が正しくありません。");
    }
    return res;
  }

  // --- 実行順の決定 ---

  // auto: 内蔵AI（使える場合）→ 同意済みのクラウド（Gemini → DeepL）
  async function plan(session, pageLang) {
    if (session.engine === "builtin") return ["builtin"];
    if (session.engine === "gemini" || session.engine === "deepl") return [session.engine];
    const order = [];
    const lang = session.sourceLang && session.sourceLang !== "auto" ? session.sourceLang : pageLang && pageLang !== "ja" ? pageLang : "en";
    const availability = await builtinAvailability(lang);
    if (availability === "available" || availability === "downloadable" || availability === "downloading") order.push("builtin");
    for (const e of session.cloudEngines || []) if (!order.includes(e)) order.push(e);
    return order;
  }

  SJT.engines = Object.freeze({
    EngineError,
    isExternal,
    markupStyleFor,
    label,
    builtinSupported,
    builtinAvailability,
    translateBuiltin,
    translateRemote,
    disposeBuiltin,
    plan
  });
})(globalThis);
