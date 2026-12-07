// 設定の読み込み・検証（popup と service worker で共用。content script では使わない）
(function (global) {
  "use strict";
  if (global.SJT_SETTINGS) return;

  const C = global.SJT_CONFIG;
  const KEYS = Object.keys(C.DEFAULT_SETTINGS);
  const MODEL_RE = new RegExp(C.GEMINI_MODEL_PATTERN);
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  function str(value, fallback = "") {
    return typeof value === "string" ? value : fallback;
  }

  function bool(value, fallback) {
    return typeof value === "boolean" ? value : fallback;
  }

  // 保存値を検証し、未知の値は既定値に置き換える（不正なエンジン値で DeepL に送られる問題を防ぐ）
  function sanitize(raw = {}) {
    const d = C.DEFAULT_SETTINGS;
    const model = str(raw.geminiModel).trim();
    const limit = Number(raw.dailyCharLimit);
    const consent = raw.externalConsent && typeof raw.externalConsent === "object" ? raw.externalConsent : {};
    return {
      displayMode: has(C.DISPLAY_MODES, raw.displayMode) ? raw.displayMode : d.displayMode,
      engine: has(C.ENGINES, raw.engine) ? raw.engine : d.engine,
      sourceLang: has(C.SOURCE_LANGS, raw.sourceLang) ? raw.sourceLang : d.sourceLang,
      geminiStyle: has(C.STYLES, raw.geminiStyle) ? raw.geminiStyle : d.geminiStyle,
      geminiCustomPrompt: str(raw.geminiCustomPrompt).trim().slice(0, C.LIMITS.maxCustomPromptChars),
      geminiModel: MODEL_RE.test(model) ? model : d.geminiModel,
      geminiApiKey: str(raw.geminiApiKey).trim(),
      deeplApiKey: str(raw.deeplApiKey).trim(),
      autoWatch: bool(raw.autoWatch, d.autoWatch),
      lazyTranslate: bool(raw.lazyTranslate, d.lazyTranslate),
      useCache: bool(raw.useCache, d.useCache),
      dailyCharLimit: Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : d.dailyCharLimit,
      blockedSites: str(raw.blockedSites),
      customSkipTerms: str(raw.customSkipTerms),
      externalConsent: {
        gemini: typeof consent.gemini === "number" ? consent.gemini : 0,
        deepl: typeof consent.deepl === "number" ? consent.deepl : 0
      }
    };
  }

  async function load() {
    const raw = await chrome.storage.local.get(KEYS);
    return sanitize(raw);
  }

  function isValidModel(model) {
    return MODEL_RE.test(String(model || "").trim());
  }

  function hasConsent(settings, engine) {
    return Boolean(settings.externalConsent && settings.externalConsent[engine]);
  }

  function apiKeyFor(settings, engine) {
    if (engine === "gemini") return settings.geminiApiKey;
    if (engine === "deepl") return settings.deeplApiKey;
    return "";
  }

  function hostnameOf(url) {
    try {
      return new URL(url).hostname.toLowerCase().replace(/\.+$/, "");
    } catch {
      return "";
    }
  }

  // URL・IPv6・日本語ドメイン（IDN）をブラウザと一致するホスト名に正規化する（不正値は空文字）
  function normalizeHost(input) {
    let s = String(input || "").trim().toLowerCase();
    if (!s || /[\s@\u0000-\u001f\u007f]/.test(s)) return "";
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "");
    s = s.replace(/^\*\./, "").replace(/^\.+/, "").replace(/\.+$/, "");
    if (!s || s.includes("*")) return "";
    const colons = (s.match(/:/g) || []).length;
    if (colons >= 2 && !s.startsWith("[")) s = "[" + s + "]";
    else if (colons === 1) s = s.replace(/:\d+$/, "");
    else if (s.startsWith("[")) s = s.replace(/\]:\d+$/, "]");
    if (!s || s.includes("..")) return "";
    try {
      const h = new URL("http://" + s).hostname.toLowerCase().replace(/\.+$/, "");
      if (!h || h.includes("..")) return "";
      return h;
    } catch {
      return "";
    }
  }

  // 「1行に1サイト」の除外リストを解析する（無効な行も UI で知らせるために返す）
  function parseSiteListWithInvalid(text) {
    const hosts = [];
    const invalid = [];
    for (const rawLine of String(text || "").split(/[\n,]/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const host = normalizeHost(line);
      if (!host) {
        if (!invalid.includes(line)) invalid.push(line);
        continue;
      }
      if (!hosts.includes(host)) hosts.push(host);
    }
    return { hosts, invalid };
  }

  function parseSiteList(text) {
    return parseSiteListWithInvalid(text).hosts;
  }

  // example.com を登録すると www.example.com などのサブドメインも対象にする（IP アドレスは完全一致のみ）
  function isHostBlocked(host, list) {
    host = String(host || "").toLowerCase().replace(/\.+$/, "");
    if (!host) return false;
    return list.some(
      (entry) =>
        host === entry ||
        (!entry.startsWith("[") && !/^\d+\.\d+\.\d+\.\d+$/.test(entry) && host.endsWith("." + entry))
    );
  }

  function parseSkipTerms(text) {
    const out = [];
    for (const term of String(text || "").split(/[\n,、]/)) {
      const t = term.trim().toLowerCase();
      if (t && t.length <= 100 && !out.includes(t)) out.push(t);
      if (out.length >= 500) break;
    }
    return out;
  }

  global.SJT_SETTINGS = Object.freeze({
    KEYS,
    sanitize,
    load,
    isValidModel,
    hasConsent,
    apiKeyFor,
    hostnameOf,
    normalizeHost,
    parseSiteList,
    parseSiteListWithInvalid,
    isHostBlocked,
    parseSkipTerms
  });
})(globalThis);
