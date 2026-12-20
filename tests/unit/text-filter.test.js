// src/content/text-filter.js: 翻訳する文章かどうかの判定（設計 8.2-1）
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./helpers");

const ctx = load(["src/shared/config.js", "src/content/text-filter.js"]);
const TF = ctx.SJT.textFilter;
const base = TF.createContext({});
const translate = (text, opts, hint) => TF.shouldTranslateText(text, TF.createContext(opts), hint);

test("どの文字体系の文章も翻訳対象にする（日本語以外）", () => {
  for (const text of [
    "This is a simple paragraph.",
    "Привет, как дела?",
    "안녕하세요 반갑습니다",
    "这是一个中文句子",
    "مرحبا بالعالم",
    "Γειά σου κόσμε",
    "שלום עולם",
    "नमस्ते दुनिया",
    "Xin chào thế giới"
  ]) {
    assert.equal(TF.shouldTranslateText(text, base), true, text);
  }
});

test("日本語（仮名を含む文章）は翻訳しない", () => {
  assert.equal(TF.shouldTranslateText("これは日本語の文章です。", base), false);
  assert.equal(TF.shouldTranslateText("カタカナのボタン", base), false);
  // 仮名が少しでも漢字と合わせて他の文字以上なら日本語
  assert.equal(TF.shouldTranslateText("Chrome拡張機能を使う", base), false);
  // 英語が大半で仮名が少しだけなら翻訳する
  assert.equal(TF.shouldTranslateText("Click the button labeled ボタン to continue", base), true);
});

test("漢字だけの短い語は lang 属性とページの日本語らしさで判断する", () => {
  assert.equal(TF.shouldTranslateText("会社概要", base, "ja"), false);
  assert.equal(TF.shouldTranslateText("会社概要", base, "zh-CN"), true);
  assert.equal(TF.shouldTranslateText("会社概要", TF.createContext({ pageLang: "ja" })), false);
  assert.equal(TF.shouldTranslateText("会社概要", TF.createContext({ pageLooksJapanese: true })), false);
  assert.equal(TF.shouldTranslateText("会社概要", TF.createContext({ pageLang: "zh", pageLooksJapanese: true })), true);
  assert.equal(TF.shouldTranslateText("会社概要", base), true);
});

test("16 進数の誤検出をしない（defaced などの英単語は翻訳する）", () => {
  assert.equal(TF.shouldTranslateText("defaced", base), true);
  assert.equal(TF.shouldTranslateText("deadbeef12", base), false);
  assert.equal(TF.shouldTranslateText("0x1F", base), false);
  assert.equal(TF.shouldTranslateText("a1b2c3d4e5f6", base), false);
});

test("技術的な識別子・URL・数値などは翻訳しない", () => {
  for (const text of [
    "app_amd",
    "say.c",
    "ABC-123",
    "v22.8-rc1",
    "MessageSend",
    "https://example.com/path",
    "www.example.com",
    "user@example.com",
    "@someone",
    "© 2026 Example Inc.",
    "3.5k",
    "12345",
    "!!",
    "a"
  ]) {
    assert.equal(TF.shouldTranslateText(text, base), false, text);
  }
  // 普通の 1 語は翻訳する
  assert.equal(TF.shouldTranslateText("Hello", base), true);
  assert.equal(TF.shouldTranslateText("Settings", base), true);
});

test("既定の略語と利用者が追加した語は翻訳しない（大文字・小文字を区別しない）", () => {
  assert.equal(TF.shouldTranslateText("API", base), false);
  assert.equal(TF.shouldTranslateText("FAQ", base), false);
  assert.equal(TF.shouldTranslateText("SIP", base), true);
  assert.equal(translate("SIP", { skipTerms: ["sip"] }), false);
  assert.equal(translate("Sip", { skipTerms: [" SIP "] }), false);
  // 完全一致だけ（文の一部なら翻訳する）
  assert.equal(translate("SIP trunk settings", { skipTerms: ["sip"] }), true);
});

test("isTargetLanguage: v3.1 の翻訳先は日本語（Phase 3 で他言語を追加する口）", () => {
  assert.equal(TF.isTargetLanguage("これは日本語です", base), true);
  assert.equal(TF.isTargetLanguage("This is English", base), false);
  const other = TF.createContext({ targetLang: "ko" });
  assert.equal(other.targetLang, "ko");
  assert.equal(TF.isTargetLanguage("これは日本語です", other), false);
  assert.equal(TF.createContext({ targetLang: "" }).targetLang, "ja");
});

test("looksJapanese / baseLang / normalizeSpace", () => {
  assert.equal(TF.looksJapanese("これはテストのページです。日本語の文章がたくさんあります。"), true);
  assert.equal(TF.looksJapanese("This page is written in English and has plenty of words."), false);
  assert.equal(TF.looksJapanese("短い"), false);
  assert.equal(TF.baseLang("en-US"), "en");
  assert.equal(TF.baseLang("ZH_hant"), "zh");
  assert.equal(TF.baseLang(undefined), "");
  assert.equal(TF.normalizeSpace("  a \n\t b  "), "a b");
  assert.equal(TF.normalizeSpace(null), "");
});
