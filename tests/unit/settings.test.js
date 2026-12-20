// src/shared/settings.js: 設定の検証・除外サイト・通信権限（設計 8.2-3）
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load, plain, REPO } = require("./helpers");

function setup(permissions = {}) {
  const calls = [];
  const chrome = {
    permissions: {
      contains: async (p) => {
        calls.push(p.origins);
        if (permissions.throws) throw new Error("not available");
        return Boolean(permissions.granted);
      }
    },
    storage: { local: { get: async () => permissions.stored || {} } }
  };
  const ctx = load(["src/shared/config.js", "src/shared/settings.js"], { chrome });
  return { ST: ctx.SJT_SETTINGS, C: ctx.SJT_CONFIG, calls };
}

const { ST, C } = setup();

test("sanitize: 空の設定は既定値になる", () => {
  assert.deepStrictEqual(plain(ST.sanitize({})), { ...plain(C.DEFAULT_SETTINGS), externalConsent: { gemini: 0, deepl: 0 } });
});

test("sanitize: エンジン値の検証と読み替え（不正な値で外部 API に送らない）", () => {
  assert.equal(ST.sanitize({ engine: "gemini" }).engine, "gemini");
  assert.equal(ST.sanitize({ engine: "builtin" }).engine, "builtin");
  // 他の版・設計書のプロバイダー名は「Chrome内蔵AI」に読み替える（Prompt API は内部で自動的に使い分ける: 決定事項 2a）
  assert.equal(ST.sanitize({ engine: "builtin-translator" }).engine, "builtin");
  assert.equal(ST.sanitize({ engine: "builtin-prompt" }).engine, "builtin");
  assert.equal(ST.sanitize({ engine: "openai" }).engine, "auto");
  assert.equal(ST.sanitize({ engine: "__proto__" }).engine, "auto");
  assert.equal(ST.normalizeEngine(42), "auto");
});

test("sanitize: モデル名・上限・追加指示・同意の検証", () => {
  assert.equal(ST.sanitize({ geminiModel: "gemini-3.6-flash" }).geminiModel, "gemini-3.6-flash");
  assert.equal(ST.sanitize({ geminiModel: "bad model/../x" }).geminiModel, C.DEFAULT_GEMINI_MODEL);
  assert.equal(ST.sanitize({ geminiModel: "  gemini-3.8-flash  " }).geminiModel, "gemini-3.8-flash");
  assert.equal(ST.isValidModel("models/gemini"), false);
  assert.equal(ST.isValidModel("gemini-2.5-pro"), true);
  assert.equal(ST.sanitize({ dailyCharLimit: "1500.7" }).dailyCharLimit, 1500);
  assert.equal(ST.sanitize({ dailyCharLimit: -5 }).dailyCharLimit, C.DEFAULT_SETTINGS.dailyCharLimit);
  assert.equal(ST.sanitize({ dailyCharLimit: "abc" }).dailyCharLimit, C.DEFAULT_SETTINGS.dailyCharLimit);
  assert.equal(ST.sanitize({ dailyCharLimit: 0 }).dailyCharLimit, 0);
  assert.equal(ST.sanitize({ geminiCustomPrompt: "  " + "x".repeat(600) }).geminiCustomPrompt.length, C.LIMITS.maxCustomPromptChars);
  assert.deepStrictEqual(plain(ST.sanitize({ externalConsent: { gemini: "yes", deepl: 123 } }).externalConsent), { gemini: 0, deepl: 123 });
  assert.equal(ST.sanitize({ bilingualStyle: "neon" }).bilingualStyle, "standard");
  assert.equal(ST.sanitize({ bilingualStyle: "card" }).bilingualStyle, "card");
  assert.equal(ST.sanitize({ targetLang: "xx" }).targetLang, "ja");
  assert.equal(ST.sanitize({ autoWatch: "false" }).autoWatch, true);
  assert.equal(ST.sanitize({ geminiApiKey: "  key  " }).geminiApiKey, "key");
});

test("styleRequested: スタイルか追加指示を指定したときだけ", () => {
  assert.equal(Boolean(ST.styleRequested({ geminiStyle: "standard", geminiCustomPrompt: "" })), false);
  assert.equal(Boolean(ST.styleRequested({ geminiStyle: "tech", geminiCustomPrompt: "" })), true);
  assert.equal(Boolean(ST.styleRequested({ geminiStyle: "standard", geminiCustomPrompt: "Keep terms" })), true);
});

test("normalizeHost: URL・ワイルドカード・末尾ドット・ポート・IPv6・IDN", () => {
  const cases = {
    "https://Example.COM/path?q=1": "example.com",
    "*.example.com": "example.com",
    "example.com.": "example.com",
    "example.com:8080": "example.com",
    "日本語.jp": "xn--wgv71a119e.jp",
    "::1": "[::1]",
    "[::1]:8080": "[::1]",
    "192.168.0.1": "192.168.0.1",
    "bad host!": "",
    "a..b": "",
    "user@example.com": "",
    "*": "",
    "": ""
  };
  for (const [input, expected] of Object.entries(cases)) assert.equal(ST.normalizeHost(input), expected, input);
});

test("isHostBlocked: サブドメインも対象、IP アドレスは完全一致だけ", () => {
  const list = ["example.com", "192.168.0.1", "[::1]"];
  assert.equal(ST.isHostBlocked("example.com", list), true);
  assert.equal(ST.isHostBlocked("www.example.com", list), true);
  assert.equal(ST.isHostBlocked("WWW.EXAMPLE.COM.", list), true);
  assert.equal(ST.isHostBlocked("badexample.com", list), false);
  assert.equal(ST.isHostBlocked("192.168.0.1", list), true);
  assert.equal(ST.isHostBlocked("10.192.168.0.1", list), false);
  assert.equal(ST.isHostBlocked("[::1]", list), true);
  assert.equal(ST.isHostBlocked("", list), false);
});

test("parseSiteListWithInvalid: コメント・重複・無効な行", () => {
  assert.deepStrictEqual(plain(ST.parseSiteListWithInvalid("example.com\n# comment\nbad host!\nhttps://EXAMPLE.com/x\n, foo.org\nbad host!")), {
    hosts: ["example.com", "foo.org"],
    invalid: ["bad host!"]
  });
  assert.deepStrictEqual(plain(ST.parseSiteList("")), []);
});

test("parseSkipTerms: 改行・カンマ・読点で区切り、小文字にして重複を除く", () => {
  assert.deepStrictEqual(plain(ST.parseSkipTerms("SIP, cdr、AMI\n\nsip")), ["sip", "cdr", "ami"]);
});

test("通信権限のオリジンは manifest の optional_host_permissions と一致する", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "manifest.json"), "utf8"));
  assert.equal(manifest.host_permissions, undefined);
  const all = [...plain(ST.allOrigins("gemini")), ...plain(ST.allOrigins("deepl"))];
  assert.deepStrictEqual(all.sort(), [...manifest.optional_host_permissions].sort());
  assert.deepStrictEqual(plain(ST.requiredOrigins("gemini", {})), ["https://generativelanguage.googleapis.com/*"]);
  assert.deepStrictEqual(plain(ST.requiredOrigins("deepl", { deeplApiKey: "abc:fx" })), ["https://api-free.deepl.com/*"]);
  assert.deepStrictEqual(plain(ST.requiredOrigins("deepl", { deeplApiKey: "abc" })), ["https://api.deepl.com/*"]);
  assert.deepStrictEqual(plain(ST.requiredOrigins("builtin", {})), []);
  assert.equal(ST.originPattern("http://127.0.0.1:8080/x"), "http://127.0.0.1/*");
  assert.equal(ST.originPattern("not a url"), "");
});

test("hasPermission / permissionStatus: キーのないエンジンは確認しない・確認できなければ未許可", async () => {
  const granted = setup({ granted: true });
  const settings = { geminiApiKey: "k", deeplApiKey: "" };
  assert.deepStrictEqual(plain(await granted.ST.permissionStatus(settings)), { gemini: true, deepl: false });
  assert.deepStrictEqual(plain(granted.calls), [["https://generativelanguage.googleapis.com/*"]]);
  const denied = setup({ granted: false });
  assert.equal(await denied.ST.hasPermission("gemini", settings), false);
  const broken = setup({ throws: true });
  assert.equal(await broken.ST.hasPermission("gemini", settings), false);
  assert.equal(await granted.ST.hasPermission("builtin", settings), false);
});

test("load: 保存値を検証してから返す", async () => {
  const { ST: loaded } = setup({ stored: { engine: "builtin-prompt", displayMode: "replace", geminiModel: "x y" } });
  const s = await loaded.load();
  assert.equal(s.engine, "builtin");
  assert.equal(s.displayMode, "replace");
  assert.equal(s.geminiModel, C.DEFAULT_GEMINI_MODEL);
});
