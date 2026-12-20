// 環境診断（service worker 専用）: Chrome内蔵AI（Translator / Prompt API / LanguageDetector）と外部 API（BYOK）の利用可否
// ポップアップ・設定ページの環境カード（GET_CAPABILITIES）と、翻訳の実行計画（PLAN_PROVIDERS）で共用する
(function (global) {
  "use strict";
  if (global.SJT_CAPS) return;

  const ST = global.SJT_SETTINGS;
  const P = global.SJT_PROVIDERS;
  const LANG = global.SJT_LOCAL_LANG;

  function chromeMajor() {
    try {
      const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
      const chrome = brands.find((b) => /Chrom/i.test(b.brand));
      if (chrome) return Number(chrome.version) || null;
      const m = /Chrome\/(\d+)/.exec(navigator.userAgent || "");
      return m ? Number(m[1]) : null;
    } catch {
      return null;
    }
  }

  // 主な原文の言語: 設定 > 見本の文章の言語判定 > ページの lang > 英語
  async function detectSourceLanguage({ fixed, sample, pageLang, targetLang }) {
    if (fixed && fixed !== "auto") return fixed;
    const text = String(sample || "").replace(/\s+/g, " ").trim().slice(0, 2000);
    if (text.length >= 24) {
      const detected = await LANG.detect(text);
      if (detected && detected !== targetLang) return detected;
    }
    const page = LANG.baseLang(pageLang);
    if (/^[a-z]{2,3}$/.test(page) && page !== targetLang) return page;
    return "en";
  }

  function isBlocked(settings, urls) {
    const list = ST.parseSiteList(settings.blockedSites);
    return urls.some((u) => u && ST.isHostBlocked(ST.hostnameOf(u), list));
  }

  async function cloudStatus(settings, engine) {
    const hasKey = Boolean(ST.apiKeyFor(settings, engine));
    const consented = ST.hasConsent(settings, engine);
    const hasPermission = hasKey ? await ST.hasPermission(engine, settings) : false;
    return { hasKey, consented, hasPermission };
  }

  async function localStatus(sourceLang, targetLang, fresh) {
    const [translator, prompt] = await Promise.all([
      P.get("builtin-translator").checkAvailability({ sourceLang, targetLang, fresh }),
      P.get("builtin-prompt").checkAvailability({ sourceLang, targetLang, fresh })
    ]);
    return { translator, prompt };
  }

  // input: { sourceLang?, sample?, pageLang?, url? }
  async function getCapabilities(input = {}) {
    const settings = await ST.load();
    const targetLang = settings.targetLang;
    const fixed = input.sourceLang && input.sourceLang !== "auto" ? input.sourceLang : settings.sourceLang;
    const detectedSourceLang = await detectSourceLanguage({ fixed, sample: input.sample, pageLang: input.pageLang, targetLang });
    const [local, detector, gemini, deepl] = await Promise.all([
      localStatus(detectedSourceLang, targetLang, true),
      LANG.detectorStatus(),
      cloudStatus(settings, "gemini"),
      cloudStatus(settings, "deepl")
    ]);
    return {
      chromeMajor: chromeMajor(),
      engine: settings.engine,
      detectedSourceLang,
      sourceLangName: LANG.langName(detectedSourceLang),
      targetLang,
      translator: { supported: local.translator.status !== "unsupported", status: local.translator.status, pair: `${detectedSourceLang}->${targetLang}` },
      promptAi: { supported: local.prompt.status !== "unsupported", status: local.prompt.status, minimal: Boolean(local.prompt.minimal) },
      languageDetector: { supported: detector !== "unsupported", status: detector },
      byok: { gemini, deepl },
      hostBlocked: input.url ? isBlocked(settings, [input.url]) : false,
      styleRequested: ST.styleRequested(settings)
    };
  }

  // 翻訳の実行計画。engine / style は content script が受け取ったセッションの値を使い、
  // 外部 API の可否（キー・同意・通信権限・除外サイト）は保存済みの設定から判断する
  async function planFor({ engine, style, customPrompt, pageLang, sample, urls }) {
    const settings = await ST.load();
    const targetLang = settings.targetLang;
    const blocked = isBlocked(settings, urls || []);
    const localWanted = engine === "auto" || engine === "builtin";
    const sourceLang = localWanted
      ? await detectSourceLanguage({ fixed: settings.sourceLang, sample, pageLang, targetLang })
      : settings.sourceLang !== "auto"
        ? settings.sourceLang
        : "en";
    const local = localWanted ? await localStatus(sourceLang, targetLang, true) : null;
    const cloud = engine === "auto" ? { gemini: await cloudStatus(settings, "gemini"), deepl: await cloudStatus(settings, "deepl") } : {};
    const styleRequested = (style && style !== "standard") || Boolean(customPrompt);
    const plan = P.planStages({
      engine,
      styleRequested,
      blocked,
      translator: local ? local.translator.status : "skipped",
      prompt: local ? local.prompt.status : "skipped",
      cloud
    });
    return {
      ...plan,
      sourceLang,
      sourceLangName: LANG.langName(sourceLang),
      targetLang,
      blocked,
      translator: local ? local.translator.status : "skipped",
      prompt: local ? local.prompt.status : "skipped"
    };
  }

  global.SJT_CAPS = Object.freeze({ chromeMajor, detectSourceLanguage, isBlocked, cloudStatus, getCapabilities, planFor });
})(globalThis);
