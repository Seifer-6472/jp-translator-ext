// ESLint の設定（flat config）。開発用の依存は tests/package.json にまとめているため、設定もここに置く。
// リポジトリのルートを対象に実行する（--config を指定すると、対象の基準ディレクトリは実行した場所になる）:
//   cd tests && npm run lint        … 中身は「cd .. && eslint -c tests/eslint.config.mjs .」
// 拡張機能のコードはビルドしない classic script（IIFE）で、ファイル間は SJT_* のグローバルでつなぐ。
import js from "@eslint/js";
import globals from "globals";

const readonly = (names) => Object.fromEntries(names.map((name) => [name, "readonly"]));

// 拡張機能の各ファイルが公開・参照するグローバル
const SJT_GLOBALS = readonly([
  "SJT",
  "SJT_CONFIG",
  "SJT_SETTINGS",
  "SJT_FLOW",
  "SJT_UI",
  "SJT_LLM",
  "SJT_HTTP",
  "SJT_CACHE",
  "SJT_USAGE",
  "SJT_PROVIDERS",
  "SJT_LOCAL_LANG",
  "SJT_PROMPT_PROVIDER",
  "SJT_GEMINI",
  "SJT_DEEPL",
  "SJT_CAPS"
]);
// Chrome 内蔵 AI（実行時に存在を確かめてから使う）
const BUILTIN_AI = readonly(["Translator", "LanguageModel", "LanguageDetector"]);
// E2E テストが service worker の中で直接呼ぶ background.js の関数
const SW_FUNCTIONS = readonly([
  "handleTranslateBatch",
  "handleClearCache",
  "completePendingConsent",
  "migrateStorage",
  "toggleBilingualVisibility",
  "toggleTranslation"
]);

export default [
  { ignores: ["**/node_modules/**", "dist/**", "review/**", "readme/**"] },
  js.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-unused-vars": ["error", { args: "after-used", argsIgnorePattern: "^_", caughtErrors: "none" }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": ["error", { destructuring: "all" }],
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-eval": "error"
    }
  },
  {
    // 拡張機能（ポップアップ・設定ページ・content script・service worker）
    files: ["**/*.js"],
    ignores: ["tests/**", "scripts/**"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: { ...globals.browser, ...globals.webextensions, ...SJT_GLOBALS, ...BUILTIN_AI }
    }
  },
  {
    files: ["background.js", "src/background/**/*.js"],
    languageOptions: { globals: { ...globals.serviceworker } }
  },
  {
    // テスト（Node.js）
    files: ["tests/**/*.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "commonjs", globals: { ...globals.node } }
  },
  {
    // E2E の関数の多くはページ・service worker の中で実行される（page.evaluate / worker.evaluate）
    files: ["tests/e2e/**/*.js"],
    languageOptions: { globals: { ...globals.browser, ...globals.webextensions, ...SJT_GLOBALS, ...BUILTIN_AI, ...SW_FUNCTIONS } }
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: { ...globals.node } }
  }
];
