// 翻訳プロバイダーの登録と実行計画（service worker 専用）
// すべてのプロバイダーは同じ契約（TranslationProvider）を実装して register() で登録する:
//   { id, capabilities, checkAvailability(ctx) → { status, detailCode? }, translate(req) → TranslateResult,
//     cacheNamespace?(req) → string, dispose?() }
// capabilities は SJT_CONFIG.PROVIDERS の静的な定義（表示名・マークアップ形式・バッチ上限など）
(function (global) {
  "use strict";
  if (global.SJT_PROVIDERS) return;

  const C = global.SJT_CONFIG;
  const providers = new Map();

  function register(provider) {
    if (!provider || typeof provider.id !== "string" || !C.PROVIDERS[provider.id]) {
      throw new Error("[SJT] unknown provider id: " + (provider && provider.id));
    }
    for (const fn of ["checkAvailability", "translate"]) {
      if (typeof provider[fn] !== "function") throw new Error(`[SJT] provider ${provider.id} must implement ${fn}()`);
    }
    if (provider.capabilities !== C.PROVIDERS[provider.id]) {
      throw new Error(`[SJT] provider ${provider.id} must use SJT_CONFIG.PROVIDERS["${provider.id}"] as capabilities`);
    }
    if (provider.capabilities.cacheable && typeof provider.cacheNamespace !== "function") {
      throw new Error(`[SJT] cacheable provider ${provider.id} must implement cacheNamespace()`);
    }
    providers.set(provider.id, provider);
    return provider;
  }

  function get(id) {
    return providers.get(id) || null;
  }

  function list() {
    return Array.from(providers.values());
  }

  // content script から届いた ID を検証する（旧版の engine: "builtin" も受け付ける）
  function normalizeId(id) {
    if (id === "builtin") return "builtin-translator";
    return typeof id === "string" && Object.prototype.hasOwnProperty.call(C.PROVIDERS, id) ? id : null;
  }

  function disposeAll() {
    for (const p of providers.values()) {
      try {
        if (typeof p.dispose === "function") p.dispose();
      } catch (err) {
        console.warn("[SJT] dispose failed:", err);
      }
    }
  }

  const DOWNLOAD_STATES = new Set(["downloadable", "downloading"]);

  // 実行計画（純粋関数）。段（stage）の並びを返す。各段の accepts は受け持つ翻訳単位:
  //   "plain"  : テキストだけの単位（インラインタグを含む段落は次の段へ回す）
  //   "markup" : インラインタグを含む段落だけ（Translator API はテキストノードごとに分けて訳す）
  //   "all"    : すべて
  // input: {
  //   engine: "auto" | "builtin" | "gemini" | "deepl",
  //   styleRequested: 翻訳スタイル・追加指示を指定しているか,
  //   blocked: 外部APIに送信しないサイトか,
  //   translator / prompt: 内蔵AI の利用可否（available | downloadable | downloading | unavailable | unsupported | skipped）,
  //   cloud: { gemini: { hasKey, consented, hasPermission }, deepl: {...} }
  // }
  // Prompt API（文脈重視）を自動で使うのは、インラインタグを含む段落と、スタイル・追加指示を指定したときだけ
  function planStages(input) {
    const engine = input.engine;
    const tr = input.translator === "available";
    const lm = input.prompt === "available";
    const stages = [];
    const localWanted = engine === "auto" || engine === "builtin";

    if (localWanted) {
      if (input.styleRequested && lm) {
        stages.push({ id: "builtin-prompt", accepts: "all" });
        if (tr) stages.push({ id: "builtin-translator", accepts: "all" });
      } else if (tr && lm) {
        stages.push({ id: "builtin-translator", accepts: "plain" });
        stages.push({ id: "builtin-prompt", accepts: "all" });
        stages.push({ id: "builtin-translator", accepts: "markup" });
      } else if (tr) {
        stages.push({ id: "builtin-translator", accepts: "all" });
      } else if (lm) {
        stages.push({ id: "builtin-prompt", accepts: "all" });
      }
    }

    const cloud = input.cloud || {};
    const unconsented = [];
    if (engine === "auto" && !input.blocked) {
      for (const id of ["gemini", "deepl"]) {
        const c = cloud[id];
        if (!c || !c.hasKey) continue;
        if (c.consented && c.hasPermission) stages.push({ id, accepts: "all" });
        else unconsented.push(id);
      }
    }
    if (engine === "gemini" || engine === "deepl") stages.push({ id: engine, accepts: "all" });

    const usesStyle = stages.some((s) => C.PROVIDERS[s.id].supportsStyle);
    return {
      stages,
      unconsented,
      styleRequested: Boolean(input.styleRequested),
      // スタイルを指定したのに、最初に使う段がスタイルに対応していない（Translator API だけ等）
      styleIgnored: Boolean(input.styleRequested) && stages.length > 0 && !C.PROVIDERS[stages[0].id].supportsStyle,
      usesStyle,
      // 主な言語の組み合わせの Translator モデルが未取得（service worker からは取得を始められない）
      downloadNeeded: localWanted && DOWNLOAD_STATES.has(input.translator),
      promptDownloadable: localWanted && DOWNLOAD_STATES.has(input.prompt)
    };
  }

  global.SJT_PROVIDERS = Object.freeze({ register, get, list, normalizeId, disposeAll, planStages });
})(globalThis);
