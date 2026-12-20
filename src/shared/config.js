// 拡張全体で共有する定数・既定値（popup / options / service worker / content script の全てから読み込む）
// classic script として読み込まれるため、グローバルには SJT_CONFIG だけを公開する。
(function (global) {
  "use strict";
  if (global.SJT_CONFIG) return;

  function deepFreeze(obj) {
    for (const value of Object.values(obj)) {
      if (value && typeof value === "object" && !Object.isFrozen(value)) deepFreeze(value);
    }
    return Object.freeze(obj);
  }

  const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
  // 翻訳先の言語（Phase 3 で選べるようにする。v3.1 では UI に出さず "ja" に固定）
  const DEFAULT_TARGET_LANG = "ja";

  global.SJT_CONFIG = deepFreeze({
    DEFAULT_GEMINI_MODEL,
    DEFAULT_TARGET_LANG,
    // 設定ページの候補表示用（任意のモデル名も入力できる）
    GEMINI_MODEL_SUGGESTIONS: [
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.1-flash-lite"
    ],
    // URL パスに埋め込むため、英数字と . _ - だけを許可する
    GEMINI_MODEL_PATTERN: "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$",
    // プロンプトやスキーマを変えたら上げる（キャッシュの名前空間に含まれ、古い訳を自動的に使わなくなる）
    PROMPT_VERSION: 3,

    // ストアのダッシュボードにも登録する公開プライバシーポリシー（docs/privacy.html を GitHub Pages で公開）
    PRIVACY_POLICY_URL: "https://seifer-6472.github.io/jp-translator-ext/privacy.html",

    DISPLAY_MODES: {
      bilingual: { label: "対訳", option: "対訳モード（原文の下に日本語を表示）" },
      replace: { label: "置換", option: "置換モード（本文を日本語に置き換え）" }
    },

    // 利用者が選ぶ翻訳エンジン。実行時は service worker のプロバイダー計画（PLAN_PROVIDERS）で
    // 下の PROVIDERS の並び（段）に解決する。Prompt API は「Chrome内蔵AI」の中で自動的に使い分ける
    ENGINES: {
      auto: { label: "自動", option: "自動（無料の内蔵AI優先 → 同意済みの Gemini / DeepL）", external: false },
      builtin: { label: "Chrome内蔵AI", option: "Chrome内蔵AI（キー不要・端末内で処理）", external: false },
      gemini: { label: "Gemini", option: "Gemini API（Google に送信・要キー）", external: true, service: "Google の Gemini API" },
      deepl: { label: "DeepL", option: "DeepL API（DeepL に送信・要キー）", external: true, service: "DeepL の API" }
    },
    // 他の版・設計書で使われたエンジン値の読み替え
    ENGINE_ALIASES: { "builtin-translator": "builtin", "builtin-prompt": "builtin" },

    // 翻訳プロバイダー（実体）。service worker の providers/*.js がこの定義に処理を結び付けて登録する
    //   markupStyle: 置換モードのインラインタグ形式（null はタグを扱えないためテキストノードごとに訳す）
    //   batch.firstBatch: 最初の 1 バッチだけ小さくして、最初の訳が出るまでの時間を縮める
    PROVIDERS: {
      "builtin-translator": {
        label: "Chrome内蔵AI",
        external: false,
        service: null,
        markupStyle: null,
        supportsStyle: false,
        cacheable: false,
        batch: { maxChars: 4000, maxItems: 200, concurrency: 1, firstBatch: { maxChars: 600, maxItems: 8 } }
      },
      "builtin-prompt": {
        label: "Chrome内蔵AI・文脈重視",
        external: false,
        service: null,
        markupStyle: "compact",
        supportsStyle: true,
        cacheable: true,
        batch: { maxChars: 1200, maxItems: 10, concurrency: 1, firstBatch: { maxChars: 500, maxItems: 4 } }
      },
      gemini: {
        label: "Gemini",
        external: true,
        service: "Google の Gemini API",
        markupStyle: "compact",
        supportsStyle: true,
        cacheable: true,
        batch: { maxChars: 3500, maxItems: 80, concurrency: 3 }
      },
      deepl: {
        label: "DeepL",
        external: true,
        service: "DeepL の API",
        markupStyle: "xml",
        supportsStyle: false,
        cacheable: true,
        batch: { maxChars: 4500, maxItems: 50, concurrency: 2 }
      }
    },

    // 翻訳先の言語（Phase 3 で tier と注意表示 caveatKey を持つ言語を追加する）
    TARGET_LANGS: {
      ja: { name: "日本語", englishName: "Japanese", deepl: "JA", tier: 1 }
    },
    // Prompt API（Gemini Nano）が入出力に対応している言語
    PROMPT_API_LANGS: ["en", "ja", "es", "de", "fr"],

    SOURCE_LANGS: {
      auto: "自動判別",
      en: "英語",
      zh: "中国語",
      ko: "韓国語",
      fr: "フランス語",
      de: "ドイツ語",
      es: "スペイン語",
      ru: "ロシア語"
    },

    // 翻訳スタイル（Gemini API と Chrome内蔵AI・文脈重視で共用。選択肢・状態表示のラベル・指示文を一元管理）
    STYLES: {
      standard: { label: "標準", option: "標準（自然な日本語）", prompt: "自然な日本語へ。固有名詞・記号は維持。" },
      tech: { label: "IT技術文書", option: "IT技術文書（専門用語は英語維持）", prompt: "IT技術文書向け。API/関数/コマンド/設定キー/一般的IT用語は英語維持で簡潔に。" },
      polite: { label: "です・ます調", option: "です・ます調（丁寧・ビジネス向け）", prompt: "丁寧な「です・ます調」でビジネス・公式文書向けに。" },
      casual: { label: "カジュアル", option: "カジュアル（ブログ・SNS向け）", prompt: "自然で親しみやすい口語表現で。" },
      literal: { label: "原文重視", option: "原文重視（意訳控えめ）", prompt: "意訳や省略を抑え原文に忠実に。" }
    },

    // 対訳（並記）の見た目
    BILINGUAL_STYLES: {
      standard: { label: "標準", option: "標準（左にアクセントの線）" },
      subtle: { label: "控えめ", option: "控えめ（線なし・薄い文字）" },
      card: { label: "カード", option: "カード（薄い背景で囲む・長文向け）" }
    },

    DEFAULT_SETTINGS: {
      displayMode: "bilingual",
      engine: "auto",
      sourceLang: "auto",
      targetLang: DEFAULT_TARGET_LANG,
      bilingualStyle: "standard",
      geminiStyle: "standard",
      geminiCustomPrompt: "",
      geminiModel: DEFAULT_GEMINI_MODEL,
      geminiApiKey: "",
      deeplApiKey: "",
      autoWatch: true,
      lazyTranslate: true,
      useCache: true,
      dailyCharLimit: 200000,
      blockedSites: "",
      customSkipTerms: "",
      externalConsent: {}
    },

    // API キーは content script に渡さない（service worker が storage から直接読む）
    SECRET_SETTING_KEYS: ["geminiApiKey", "deeplApiKey"],

    LIMITS: {
      maxTextsPerRequest: 200,
      maxCharsPerText: 12000,
      maxCustomPromptChars: 500,
      requestTimeoutMs: 25000, // MV3 の service worker は fetch の応答が 30 秒を超えると停止され得るため、その手前で打ち切る
      maxRetries: 2,
      maxRetryAfterMs: 20000,
      geminiMaxCallsPerBatch: 8,
      geminiMaxSplitDepth: 3,
      localPromptTimeoutMs: 45000, // Gemini Nano の 1 回の推論の上限（遅い端末でも途中で切りすぎないよう外部 API より長め）
      promptMaxCallsPerBatch: 8,
      promptMaxSplitDepth: 3,
      localIdleDisposeMs: 60000, // 内蔵AI のセッションを使わなくなってから解放するまで
      autoCharsPerMinute: 30000, // スクロール・動的追加による自動翻訳の 1 分あたり上限（外部 API のみ）
      autoCharsPerRun: 150000, // 1 回の「翻訳する」から始まる自動翻訳の合計上限（外部 API のみ）
      circuitBreakerFailures: 3, // 自動翻訳が連続でこの回数失敗したら停止
      maxFailuresPerText: 2, // 同じ文章の再試行回数の上限
      maxRetranslationsPerBlock: 3, // サイト側が書き換え続けるブロックを再翻訳する回数の上限
      dynamicDebounceMs: 260,
      dynamicMaxWaitMs: 1000,
      lazyRootMargin: "100% 0px 100% 0px",
      scanSliceMs: 12,
      statusThrottleMs: 200
    },

    CACHE: {
      dbName: "sjt-translation-cache",
      maxBytes: 8 * 1024 * 1024,
      maxEntries: 20000,
      ttlDays: 30,
      // 旧バージョンが chrome.storage.local に平文で保存していたキャッシュ（起動時・更新時に削除する）
      legacyStorageKeys: ["sjt_translation_cache_v2", "sjt_translation_cache_v1", "sjt_translation_cache"]
    },

    // 送信先。ホスト部分は manifest.json の optional_host_permissions と一致させる
    ENDPOINTS: {
      geminiModels: "https://generativelanguage.googleapis.com/v1beta/models/",
      deeplFree: "https://api-free.deepl.com/v2/translate",
      deeplPro: "https://api.deepl.com/v2/translate"
    },

    // 翻訳を実行するタブにだけ、この順で注入する（manifest の content_scripts は使わない）
    CONTENT_SCRIPT_FILES: [
      "src/shared/config.js",
      "src/content/text-filter.js",
      "src/content/prose.js",
      "src/content/dom-collect.js",
      "src/content/markup.js",
      "src/content/dom-apply.js",
      "src/content/engines.js",
      "src/content/pipeline.js",
      "src/content/watch.js",
      "src/content/main.js"
    ],

    BILINGUAL_CLASS: "sjt-bilingual-trans",
    STYLE_ELEMENT_ID: "sjt-bilingual-style",
    STATUS_PORT_NAME: "sjt-status",
    // ポップアップで「同意して翻訳」を押してから権限の確認が終わるまでの目印（ポップアップが閉じても同意を保存するため）
    PENDING_CONSENT_KEY: "sjtPendingConsent"
  });
})(globalThis);
