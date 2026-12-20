// src/content/markup.js: インラインタグの番号付き表現（設計 8.2-2）
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, plain } = require("./helpers");

const ctx = load(["src/shared/config.js", "src/content/markup.js"]);
const MK = ctx.SJT.markup;

// dom-collect が作る run（segment の木）と同じ形
const run = {
  kind: "root",
  children: [
    { kind: "text", raw: "Click  " },
    { kind: "el", id: 0, children: [{ kind: "text", raw: "Save" }] },
    { kind: "text", raw: " & run " },
    { kind: "keep", id: 1, text: "a<b" },
    { kind: "opaque", id: 2 },
    { kind: "vtext", id: 3, raw: "now" }
  ]
};

test("serialize: Gemini / Prompt API 用の短い形式と DeepL 用の XML 形式", () => {
  assert.equal(MK.serialize(run, "compact"), "Click <t0>Save</t0> &amp; run <c1>a&lt;b</c1><x2/><t3>now</t3>");
  assert.equal(MK.serialize(run, "xml"), 'Click <t i="0">Save</t> &amp; run <c i="1">a&lt;b</c><x i="2"/><t i="3">now</t>');
});

test("escapeXml / unescapeXml（数値文字参照・範囲外の値を含む）", () => {
  assert.equal(MK.escapeXml("a<b & c>d"), "a&lt;b &amp; c&gt;d");
  assert.equal(MK.unescapeXml("&lt;b&gt; &amp;amp; &#65;&#x1F600; &quot;&apos; &AMP;"), "<b> &amp; A😀 \"' &");
  // 範囲外・未知の参照はそのまま残す
  assert.equal(MK.unescapeXml("&#1114112; &#x110000; &nbsp;"), "&#1114112; &#x110000; &nbsp;");
});

test("parse: 両方の形式を木に戻す", () => {
  assert.deepStrictEqual(plain(MK.parse("A <t0>b &amp; c</t0><x1/>")), {
    kind: "root",
    children: [
      { kind: "text", value: "A " },
      { kind: "tag", type: "t", id: 0, children: [{ kind: "text", value: "b & c" }] },
      { kind: "tag", type: "x", id: 1, children: [] }
    ]
  });
  assert.deepStrictEqual(plain(MK.parse('<t i="2">x<c i="3">y</c></t>')), {
    kind: "root",
    children: [{ kind: "tag", type: "t", id: 2, children: [{ kind: "text", value: "x" }, { kind: "tag", type: "c", id: 3, children: [{ kind: "text", value: "y" }] }] }]
  });
});

test("parse: タグの対応が崩れていたら MarkupError", () => {
  for (const bad of ["<t0>a</t1>", "<t0>a", "</t0>", "<t>a</t>", "<t0><c1>a</t0></c1>"]) {
    assert.throws(() => MK.parse(bad), (err) => err instanceof MK.MarkupError, bad);
  }
});

test("validatePair: 語順に合わせたタグの移動は認める", () => {
  assert.equal(MK.validatePair("Click <t0>Save</t0> in the <t1>menu</t1>.", "<t1>めにゅう</t1>の<t0>ほぞん</t0>をくりっく。"), true);
  assert.equal(MK.validatePair('a <t i="0">b</t> <x i="1"/>', '<x i="1"/>あ <t i="0">い</t>'), true);
  assert.equal(MK.validatePair("Run <c0>npm i</c0> now", "<c0>npm i</c0> を実行"), true);
});

test("validatePair: 入れ子の崩れ・重複・欠落・余分・空のリンク・中身のある x は拒否する", () => {
  const cases = [
    ["<t0>a<t1>b</t1></t0>", "<t0>あ</t0><t1>い</t1>"], // 入れ子の崩れ
    ["<t0>a</t0> <t1>b</t1>", "<t0>あ</t0><t0>い</t0>"], // 重複
    ["<t0>a</t0> <t1>b</t1>", "<t0>あ</t0>い"], // 欠落
    ["<t0>a</t0>", "<t0>あ</t0><t1>い</t1>"], // 余分
    ["<t0>a</t0>", "<t0> </t0>あ"], // 文字のあったリンクが空
    ["a<x1/>", "あ<x1>z</x1>"], // x に中身
    ["<t0>a</t0>", "<c0>あ</c0>"], // 種類の変化
    ["<t0>a</t0><t0>b</t0>", "<t0>あ</t0><t0>い</t0>"], // 原文側の重複
    ["<t0>a</t0>", "<t0>あ"] // 解析できない
  ];
  for (const [src, tr] of cases) assert.equal(MK.validatePair(src, tr), false, `${src} => ${tr}`);
});

test("splitForLength: 文の切れ目で分け、つなげると元に戻る", () => {
  assert.deepStrictEqual(plain(MK.splitForLength("short", 10, false)), ["short"]);
  const text = "First sentence here. Second sentence here. Third one ends.";
  const parts = plain(MK.splitForLength(text, 25, false));
  assert.ok(parts.length > 1);
  assert.equal(parts.join(""), text);
  for (const p of parts) assert.ok(p.length <= 25, p);
  assert.ok(parts[0].endsWith("."), parts[0]);
  // 日本語の句点でも切る（空白がなくてもよい）
  const ja = "これは一つ目の文です。これは二つ目の文です。これは三つ目の文です。";
  const jaParts = plain(MK.splitForLength(ja, 15, false));
  assert.equal(jaParts.join(""), ja);
  for (const p of jaParts) assert.ok(p.endsWith("。"), p);
});

test("splitForLength: サロゲートペアの途中で切らない", () => {
  const emoji = "😀".repeat(20);
  const parts = plain(MK.splitForLength(emoji, 7, false));
  assert.equal(parts.join(""), emoji);
  const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  for (const p of parts) assert.ok(!lone.test(p), JSON.stringify(p));
});

test("splitForLength: マークアップはタグの外側でしか切らない（切れなければ null）", () => {
  assert.equal(MK.splitForLength("<t0>aaaa bbbb cccc dddd eeee</t0>", 12, true), null);
  const text = "Hello world again. <t0>link text</t0> and more words here.";
  const parts = plain(MK.splitForLength(text, 30, true));
  assert.ok(Array.isArray(parts) && parts.length > 1);
  assert.equal(parts.join(""), text);
  for (const p of parts) assert.doesNotThrow(() => MK.parse(p), p);
});

test("joinParts: 日本語の句点のあとは空白を入れない", () => {
  assert.equal(MK.joinParts(["Hello.", "World."]), "Hello. World.");
  assert.equal(MK.joinParts(["こんにちは。", " 世界。"]), "こんにちは。世界。");
  assert.equal(MK.joinParts(["前半", "", "後半"]), "前半 後半");
});
