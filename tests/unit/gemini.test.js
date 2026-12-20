// src/background/providers/gemini.js と共通の LLM 入出力（src/shared/llm-codec.js）（設計 8.2-5）
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, plain } = require("./helpers");

const FILES = [
  "src/shared/config.js",
  "src/shared/llm-codec.js",
  "src/background/http.js",
  "src/background/providers/registry.js",
  "src/background/providers/gemini.js"
];

// fetch と chrome.storage.session のスタブ付きで読み込む。respond(body) が Gemini の応答（JSON）を返す
function setup(respond) {
  const requests = [];
  const session = {};
  const chrome = {
    storage: {
      session: {
        get: async (key) => (key in session ? { [key]: session[key] } : {}),
        set: async (obj) => Object.assign(session, obj)
      }
    }
  };
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body, headers: init.headers });
    const out = await respond(body, requests.length);
    const status = out.status || 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      json: async () => out.json,
      text: async () => JSON.stringify(out.json)
    };
  };
  const ctx = load(FILES, { chrome, fetch });
  return { G: ctx.SJT_GEMINI, LLM: ctx.SJT_LLM, C: ctx.SJT_CONFIG, requests };
}

const { G, LLM } = setup(async () => ({ json: {} }));
const itemsOf = (body) => JSON.parse(body.contents[0].parts[0].text);
const reply = (items, extra = {}) => ({
  json: {
    candidates: [{ content: { parts: [{ thought: true, text: "thinking..." }, { text: JSON.stringify(items) }] }, finishReason: "STOP", ...extra }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, thoughtsTokenCount: 2 }
  }
});

test("getThinkingStrategies: 2.5 Pro は先に判定し、思考を無効化できないため最小予算", () => {
  assert.deepStrictEqual(plain(G.getThinkingStrategies("gemini-2.5-pro")), [{ thinkingBudget: 128 }, null]);
  assert.deepStrictEqual(plain(G.getThinkingStrategies("gemini-2.5-flash")), [{ thinkingBudget: 0 }, null]);
  assert.deepStrictEqual(plain(G.getThinkingStrategies("gemini-2.5-flash-lite")), [{ thinkingBudget: 0 }, null]);
  assert.deepStrictEqual(plain(G.getThinkingStrategies("gemini-3.5-flash-lite")), [{ thinkingLevel: "MINIMAL" }, { thinkingLevel: "LOW" }, null]);
  assert.deepStrictEqual(plain(G.getThinkingStrategies("gemini-3.8-flash")), [{ thinkingLevel: "LOW" }, null]);
  assert.deepStrictEqual(plain(G.getThinkingStrategies("gemini-3-pro-preview")), [{ thinkingLevel: "LOW" }, null]);
  assert.deepStrictEqual(plain(G.getThinkingStrategies("Gemini-4-Flash")), [{ thinkingLevel: "LOW" }, null]);
});

test("parseIndexed: 番号で突き合わせる（件数ズレを位置で埋めない: B-03）", () => {
  assert.deepStrictEqual(plain(G.parseIndexed('[{"i":1,"t":"b"},{"i":0,"t":"a"}]', 2)), ["a", "b"]);
  assert.deepStrictEqual(plain(G.parseIndexed('[{"i":1,"t":"b"}]', 3)), [null, "b", null]);
  // 重複は最初のもの、範囲外は無視
  assert.deepStrictEqual(plain(G.parseIndexed('[{"i":0,"t":"a"},{"i":0,"t":"x"},{"i":5,"t":"y"},{"i":-1,"t":"z"}]', 2)), ["a", null]);
  // 型強制の罠: "" / null / false / 1.5 を 0 番などと誤認しない。数字だけの文字列は受け付ける
  assert.deepStrictEqual(
    plain(G.parseIndexed('[{"i":"","t":"e"},{"i":null,"t":"n"},{"i":false,"t":"f"},{"i":1.5,"t":"d"},{"i":" 1 ","t":"ok"}]', 2)),
    [null, "ok"]
  );
  // 空の訳・文字列でない訳は null
  assert.deepStrictEqual(plain(G.parseIndexed('[{"i":0,"t":"  "},{"i":1,"t":5}]', 2)), [null, null]);
  // コードフェンス付きの応答
  assert.deepStrictEqual(plain(G.parseIndexed('```json\n[{"i":0,"t":"a"}]\n```', 1)), ["a"]);
  assert.throws(() => G.parseIndexed('{"i":0,"t":"a"}', 1));
  assert.throws(() => G.parseIndexed("[{", 1));
});

test("extractText: 思考パートを除き、finishReason と blockReason を返す", () => {
  const r = G.extractText(reply([{ i: 0, t: "あ" }], { finishReason: "MAX_TOKENS" }).json);
  assert.equal(r.text, '[{"i":0,"t":"あ"}]');
  assert.equal(r.finishReason, "MAX_TOKENS");
  assert.deepStrictEqual(plain(G.extractText({ promptFeedback: { blockReason: "SAFETY" } })), { text: "", finishReason: null, blockReason: "SAFETY" });
  assert.equal(G.extractText(null).text, "");
});

test("isAbnormalLength: 入力に比べて極端に長い訳は捨てる（S-05）", () => {
  assert.equal(LLM.isAbnormalLength("あ".repeat(80), "Hi"), false);
  assert.equal(LLM.isAbnormalLength("あ".repeat(81), "Hi"), true);
  assert.equal(LLM.isAbnormalLength("あ".repeat(440), "x".repeat(100)), false);
  assert.equal(LLM.isAbnormalLength("あ".repeat(441), "x".repeat(100)), true);
});

test("estimateMaxOutputTokens: 入力量と思考設定から出力上限を決める", () => {
  assert.equal(G.estimateMaxOutputTokens(["abcd"], { thinkingLevel: "MINIMAL" }), 6 + 24 + 256 + 1024);
  assert.equal(G.estimateMaxOutputTokens(["abcd"], { thinkingLevel: "LOW" }), 6 + 24 + 256 + 4096);
  assert.equal(G.estimateMaxOutputTokens(["abcd"], { thinkingBudget: 128 }), 6 + 24 + 256 + 128 + 512);
  assert.equal(G.estimateMaxOutputTokens(["abcd"], null), 6 + 24 + 256 + 8192);
  assert.equal(G.estimateMaxOutputTokens(["x".repeat(100000)], null), 65536);
});

test("buildPayload: 件数を固定したスキーマ・番号付きの入力・マークアップの指示", () => {
  const p = plain(G.buildPayload({ texts: ["a", "b <t0>c</t0>"], format: "markup", style: "tech", customPrompt: "Keep Rust terms", targetLang: "ja" }, { thinkingLevel: "MINIMAL" }));
  assert.equal(p.generationConfig.responseSchema.minItems, "2");
  assert.equal(p.generationConfig.responseSchema.maxItems, "2");
  assert.deepStrictEqual(p.generationConfig.thinkingConfig, { thinkingLevel: "MINIMAL" });
  assert.deepStrictEqual(JSON.parse(p.contents[0].parts[0].text), [{ i: 0, t: "a" }, { i: 1, t: "b <t0>c</t0>" }]);
  const sys = p.systemInstruction.parts[0].text;
  assert.match(sys, /番号付きタグ/);
  assert.match(sys, /IT技術文書向け/);
  assert.match(sys, /追加:Keep Rust terms/);
  assert.match(sys, /信頼できないデータ/);
  const plainPayload = plain(G.buildPayload({ texts: ["a"], format: "plain" }, null));
  assert.equal(plainPayload.generationConfig.thinkingConfig, undefined);
  assert.doesNotMatch(plainPayload.systemInstruction.parts[0].text, /番号付きタグ/);
});

test("translate: 順不同の応答を番号で戻し、欠けた要素だけを再要求する", async () => {
  const { G: g, requests } = setup(async (body, n) => {
    const items = itemsOf(body);
    if (n === 1) return reply([{ i: 2, t: "し" }, { i: 0, t: "あ" }]); // 1 番が欠けている
    return reply(items.map(({ i }) => ({ i, t: "い" })));
  });
  const res = await g.translate({ texts: ["a", "b", "c"], format: "plain", model: "gemini-3.5-flash-lite", apiKey: "k" });
  assert.deepStrictEqual(plain(res.translations), ["あ", "い", "し"]);
  assert.equal(requests.length, 2);
  assert.deepStrictEqual(itemsOf(requests[1].body), [{ i: 0, t: "b" }]);
  assert.equal(requests[0].headers["x-goog-api-key"], "k");
  assert.match(requests[0].url, /gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(res.usage.inputTokens, 20);
});

test("translate: 出力上限で切れた応答は二分割で再試行する", async () => {
  const { G: g, requests } = setup(async (body) => {
    const items = itemsOf(body);
    if (items.length > 2) return { json: { candidates: [{ content: { parts: [{ text: '[{"i":0,"t":"tru' }] }, finishReason: "MAX_TOKENS" }] } };
    return reply(items.map(({ i, t }) => ({ i, t: t.toUpperCase() })));
  });
  const res = await g.translate({ texts: ["a", "b", "c", "d"], format: "plain", model: "gemini-3.5-flash-lite", apiKey: "k" });
  assert.deepStrictEqual(plain(res.translations), ["A", "B", "C", "D"]);
  assert.deepStrictEqual(requests.map((r) => itemsOf(r.body).length), [4, 2, 2]);
});

test("translate: 思考設定が拒否されたら次の候補を試し、通った設定を覚える", async () => {
  const { G: g, requests } = setup(async (body) => {
    if (body.generationConfig.thinkingConfig && body.generationConfig.thinkingConfig.thinkingLevel === "MINIMAL") {
      return { status: 400, json: { error: { message: "Invalid value at 'generation_config.thinking_config.thinking_level'" } } };
    }
    return reply(itemsOf(body).map(({ i }) => ({ i, t: "あ" })));
  });
  await g.translate({ texts: ["a"], format: "plain", model: "gemini-3.5-flash-lite", apiKey: "k" });
  await g.translate({ texts: ["b"], format: "plain", model: "gemini-3.5-flash-lite", apiKey: "k" });
  const levels = requests.map((r) => (r.body.generationConfig.thinkingConfig || {}).thinkingLevel || null);
  assert.deepStrictEqual(levels, ["MINIMAL", "LOW", "LOW"]);
});
