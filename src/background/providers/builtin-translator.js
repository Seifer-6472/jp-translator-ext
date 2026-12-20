// プロバイダー: Chrome 内蔵 AI（Translator API + LanguageDetector API）
// service worker（拡張機能のオリジン）で動かすことで、サイトごとのモデル可否の隠蔽・ページ側の Permissions-Policy・
// iframe の制限に左右されず、複数のタブ・フレームで同じインスタンスを使い回せる（ADR-01）。
// service worker にはユーザー操作がないため、モデルの初回取得（downloadable / downloading）はポップアップのクリックで行う。
(function (global) {
  "use strict";
  if (global.SJT_LOCAL_LANG) return;

  const C = global.SJT_CONFIG;
  const P = global.SJT_PROVIDERS;
  const { ApiError } = global.SJT_HTTP;
  const MK = global.SJT.markup;
  const ID = "builtin-translator";
  const AVAILABILITY_TTL_MS = 10000;
  const DETECTOR_RETRY_MS = 30000;

  const translators = new Map(); // "en->ja" -> Promise<Translator>
  const availabilityCache = new Map(); // "en->ja" -> { value, at }
  const detectCache = new Map();
  let detector = null; // { promise, at }
  let idleTimer = null;
  let activeRuns = 0;

  function baseLang(lang) {
    return String(lang || "").trim().toLowerCase().split(/[-_]/)[0];
  }

  function langName(lang) {
    if (lang === C.DEFAULT_TARGET_LANG || (C.TARGET_LANGS[lang] && C.TARGET_LANGS[lang].name)) {
      return (C.TARGET_LANGS[lang] || {}).name || lang;
    }
    return C.SOURCE_LANGS[lang] || lang;
  }

  function translatorApi() {
    const T = global.Translator;
    return T && typeof T.create === "function" && typeof T.availability === "function" ? T : null;
  }

  function detectorApi() {
    const LD = global.LanguageDetector;
    return LD && typeof LD.create === "function" ? LD : null;
  }

  // 旧仕様の値（readily / after-download / no）も新しい値に読み替える
  function normalizeStatus(value) {
    if (value === "readily") return "available";
    if (value === "after-download") return "downloadable";
    if (value === "no") return "unavailable";
    return ["available", "downloadable", "downloading", "unavailable"].includes(value) ? value : "unavailable";
  }

  async function pairAvailability(sourceLanguage, targetLanguage, { fresh = false } = {}) {
    const T = translatorApi();
    if (!T) return "unsupported";
    const key = sourceLanguage + "->" + targetLanguage;
    const cached = availabilityCache.get(key);
    if (!fresh && cached && Date.now() - cached.at < AVAILABILITY_TTL_MS) return cached.value;
    let value;
    try {
      value = normalizeStatus(await T.availability({ sourceLanguage, targetLanguage }));
    } catch {
      value = "unavailable";
    }
    availabilityCache.set(key, { value, at: Date.now() });
    return value;
  }

  async function detectorStatus() {
    const LD = detectorApi();
    if (!LD) return "unsupported";
    if (typeof LD.availability !== "function") return "available";
    try {
      return normalizeStatus(await LD.availability());
    } catch {
      return "unavailable";
    }
  }

  // 言語判定はモデル取得済みのときだけ使う（取得にはユーザー操作が必要なため、未取得なら null）
  function getDetector() {
    const LD = detectorApi();
    if (!LD) return Promise.resolve(null);
    if (detector && (detector.ok || Date.now() - detector.at < DETECTOR_RETRY_MS)) return detector.promise;
    const entry = { promise: null, at: Date.now(), ok: false };
    entry.promise = (async () => ((await detectorStatus()) === "available" ? LD.create() : null))()
      .then((d) => {
        entry.ok = Boolean(d);
        return d;
      })
      .catch(() => null);
    detector = entry;
    return entry.promise;
  }

  async function detect(text) {
    const key = String(text).slice(0, 500);
    if (detectCache.has(key)) return detectCache.get(key);
    let lang = null;
    const d = await getDetector();
    if (d) {
      try {
        const results = await d.detect(key);
        const top = results && results[0];
        if (top && top.confidence >= 0.5 && top.detectedLanguage && top.detectedLanguage !== "und") {
          lang = baseLang(top.detectedLanguage);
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
  async function sourceLanguageFor(text, hint, req) {
    const fixed = req.fixedSourceLang;
    if (fixed && fixed !== "auto") return fixed;
    const target = req.targetLang;
    if (text.length >= 24) {
      const detected = await detect(text);
      if (detected) return detected;
    }
    const h = baseLang(hint);
    if (/^[a-z]{2,3}$/.test(h) && h !== target) return h;
    const page = baseLang(req.pageLang);
    if (/^[a-z]{2,3}$/.test(page) && page !== target) return page;
    const detected = await detect(text);
    return detected || "en";
  }

  function getTranslator(sourceLanguage, targetLanguage) {
    const key = sourceLanguage + "->" + targetLanguage;
    let p = translators.get(key);
    if (!p) {
      p = translatorApi().create({ sourceLanguage, targetLanguage });
      translators.set(key, p);
      p.then(
        () => availabilityCache.set(key, { value: "available", at: Date.now() }),
        () => {
          if (translators.get(key) === p) translators.delete(key);
        }
      );
    }
    return p;
  }

  function createError(err, lang, target) {
    const pair = `${langName(lang)}→${langName(target)}`;
    const name = err && err.name;
    if (name === "NotAllowedError") {
      return new ApiError(
        "MODEL_DOWNLOAD_REQUIRED",
        `Chrome内蔵AIの言語モデル（${pair}）が未取得です。ツールバーの拡張機能アイコンからポップアップを開き「翻訳する」を押すと取得できます。`
      );
    }
    if (name === "NotSupportedError") return new ApiError("BUILTIN_PAIR", `Chrome内蔵AIは「${pair}」の翻訳に対応していません。`);
    return new ApiError("BUILTIN_CREATE", "Chrome内蔵AIを起動できませんでした（" + String((err && err.message) || err).slice(0, 120) + "）。");
  }

  // 1 回の入力上限（inputQuota）を超える長文は文の切れ目で分けて訳す
  async function translateOne(translator, text, signal, depth = 0) {
    try {
      return await translator.translate(text, signal ? { signal } : undefined);
    } catch (err) {
      if (err && err.name === "QuotaExceededError" && depth < 3 && text.length > 200) {
        const parts = MK.splitForLength(text, Math.max(150, Math.floor(text.length / 2)), false) || [text];
        if (parts.length > 1) {
          const out = [];
          for (const part of parts) out.push(await translateOne(translator, part, signal, depth + 1));
          return MK.joinParts(out);
        }
      }
      throw err;
    }
  }

  function beginActive() {
    activeRuns++;
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function endActive() {
    activeRuns = Math.max(0, activeRuns - 1);
    if (activeRuns === 0) scheduleIdleDispose();
  }

  function scheduleIdleDispose() {
    if (idleTimer) clearTimeout(idleTimer);
    if (activeRuns > 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (activeRuns === 0) dispose();
    }, C.LIMITS.localIdleDisposeMs);
  }

  // req: { texts, hints, targetLang, pageLang, fixedSourceLang, signal }
  async function translate(req) {
    if (!translatorApi()) {
      throw new ApiError("BUILTIN_UNSUPPORTED", "この環境では Chrome内蔵AI（Translator API）を使えません。", { fatal: true });
    }
    const { texts, hints = [], targetLang, signal } = req;
    const translations = new Array(texts.length).fill(null);
    const unusable = new Map(); // 言語 -> エラー（生成に失敗した言語は以降試さない）
    const downloadNeeded = new Set();
    let failures = 0;
    let lastError = null;
    beginActive();
    try {
      for (let i = 0; i < texts.length; i++) {
        if (signal && signal.aborted) break;
        const text = texts[i];
        try {
          const lang = await sourceLanguageFor(text, hints[i], req);
          if (lang === targetLang) {
            translations[i] = text; // 翻訳先の言語の文章はそのまま（適用時に「変化なし」になる）
            continue;
          }
          if (unusable.has(lang)) throw unusable.get(lang);
          const availability = await pairAvailability(lang, targetLang);
          if (availability === "unavailable" || availability === "unsupported") {
            const err = new ApiError("BUILTIN_PAIR", `Chrome内蔵AIは「${langName(lang)}→${langName(targetLang)}」の翻訳に対応していません。`);
            unusable.set(lang, err);
            throw err;
          }
          let translator;
          try {
            translator = await getTranslator(lang, targetLang);
          } catch (err) {
            const e = createError(err, lang, targetLang);
            if (e.code === "MODEL_DOWNLOAD_REQUIRED") downloadNeeded.add(lang);
            unusable.set(lang, e);
            throw e;
          }
          const out = await translateOne(translator, text, signal);
          translations[i] = typeof out === "string" && out.trim() ? out : null;
          if (translations[i] === null) failures++;
        } catch (err) {
          if (signal && signal.aborted) break;
          failures++;
          lastError = err;
        }
      }
    } finally {
      endActive();
    }
    return {
      translations,
      usage: null,
      apiCalls: 0,
      billedChars: 0,
      failures,
      lastError: lastError ? { code: lastError.code || "BUILTIN_ERROR", message: String(lastError.message || lastError) } : null,
      downloadNeeded: Array.from(downloadNeeded)
    };
  }

  async function checkAvailability({ sourceLang = "en", targetLang = C.DEFAULT_TARGET_LANG, fresh = false } = {}) {
    const status = await pairAvailability(sourceLang, targetLang, { fresh });
    return { status, detailCode: status === "unsupported" ? "API_UNSUPPORTED" : undefined, pair: `${sourceLang}->${targetLang}` };
  }

  function destroyQuietly(obj) {
    try {
      if (obj && typeof obj.destroy === "function") obj.destroy();
    } catch {
      /* 破棄済み */
    }
  }

  function dispose() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    for (const p of translators.values()) p.then(destroyQuietly, () => {});
    translators.clear();
    if (detector) detector.promise.then(destroyQuietly, () => {});
    detector = null;
    detectCache.clear();
    availabilityCache.clear();
  }

  P.register({ id: ID, capabilities: C.PROVIDERS[ID], checkAvailability, translate, dispose });

  // 言語判定は環境診断（capabilities.js）と実行計画でも使う
  global.SJT_LOCAL_LANG = Object.freeze({ detect, detectorStatus, baseLang, langName, normalizeStatus });
})(globalThis);
