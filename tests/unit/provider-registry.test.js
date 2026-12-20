// src/background/providers/registry.js: プロバイダーの登録と実行計画（設計 8.2-4 / 3.5）
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, plain } = require("./helpers");

function fresh() {
  const ctx = load(["src/shared/config.js", "src/background/providers/registry.js"]);
  return { P: ctx.SJT_PROVIDERS, C: ctx.SJT_CONFIG };
}
const { P } = fresh();

const ready = { hasKey: true, consented: true, hasPermission: true };
const ids = (plan) => plan.stages.map((s) => `${s.id}:${s.accepts}`);
const plan = (input) => plain(P.planStages({ engine: "auto", styleRequested: false, blocked: false, translator: "available", prompt: "available", cloud: {}, ...input }));

test("自動: Translator API で訳し、リンクなどを含む段落だけ Prompt API（決定事項 2a）", () => {
  const p = plan({});
  assert.deepStrictEqual(ids(p), ["builtin-translator:plain", "builtin-prompt:all", "builtin-translator:markup"]);
  assert.equal(p.styleIgnored, false);
  assert.equal(p.downloadNeeded, false);
});

test("自動 + スタイル指定: Prompt API を優先し、Translator API を予備にする", () => {
  const p = plan({ styleRequested: true });
  assert.deepStrictEqual(ids(p), ["builtin-prompt:all", "builtin-translator:all"]);
  assert.equal(p.usesStyle, true);
  assert.equal(p.styleIgnored, false);
});

test("スタイル指定でも Prompt API が使えなければ Translator API（スタイルは反映されないと知らせる）", () => {
  const p = plan({ styleRequested: true, prompt: "unavailable" });
  assert.deepStrictEqual(ids(p), ["builtin-translator:all"]);
  assert.equal(p.styleIgnored, true);
});

test("内蔵AI の片方だけ使える場合", () => {
  assert.deepStrictEqual(ids(plan({ prompt: "unsupported" })), ["builtin-translator:all"]);
  assert.deepStrictEqual(ids(plan({ translator: "unavailable" })), ["builtin-prompt:all"]);
});

test("モデル未取得: service worker からは取得できないので段に入れず、取得が必要と知らせる", () => {
  const p = plan({ translator: "downloadable", prompt: "downloading" });
  assert.deepStrictEqual(ids(p), []);
  assert.equal(p.downloadNeeded, true);
  assert.equal(p.promptDownloadable, true);
});

test("自動: 同意と通信の許可がそろった外部 API だけを後ろに足す（Gemini → DeepL の順）", () => {
  const p = plan({ translator: "unavailable", prompt: "unavailable", cloud: { deepl: ready, gemini: ready } });
  assert.deepStrictEqual(ids(p), ["gemini:all", "deepl:all"]);
  const withLocal = plan({ cloud: { gemini: ready } });
  assert.deepStrictEqual(ids(withLocal).slice(-1), ["gemini:all"]);
});

test("自動: 未同意・未許可の外部 API は使わず unconsented に入れる（キーがなければ候補にもしない）", () => {
  const p = plan({
    translator: "unavailable",
    prompt: "unavailable",
    cloud: {
      gemini: { hasKey: true, consented: true, hasPermission: false },
      deepl: { hasKey: true, consented: false, hasPermission: true }
    }
  });
  assert.deepStrictEqual(ids(p), []);
  assert.deepStrictEqual(p.unconsented, ["gemini", "deepl"]);
  const noKey = plan({ cloud: { gemini: { hasKey: false, consented: true, hasPermission: true } } });
  assert.deepStrictEqual(noKey.unconsented, []);
});

test("外部APIに送信しないサイトでは、同意済みでも外部 API を使わない", () => {
  const p = plan({ blocked: true, cloud: { gemini: ready, deepl: ready } });
  assert.deepStrictEqual(ids(p), ["builtin-translator:plain", "builtin-prompt:all", "builtin-translator:markup"]);
  assert.deepStrictEqual(p.unconsented, []);
});

test("Chrome内蔵AI を選んだら外部 API を足さない", () => {
  const p = plan({ engine: "builtin", translator: "unavailable", prompt: "unavailable", cloud: { gemini: ready } });
  assert.deepStrictEqual(ids(p), []);
  assert.deepStrictEqual(p.unconsented, []);
});

test("Gemini / DeepL を明示的に選んだら、そのエンジンだけ（内蔵AI の状態は見ない）", () => {
  const g = plan({ engine: "gemini", translator: "downloadable", styleRequested: true });
  assert.deepStrictEqual(ids(g), ["gemini:all"]);
  assert.equal(g.downloadNeeded, false);
  assert.equal(g.styleIgnored, false);
  const d = plan({ engine: "deepl", styleRequested: true });
  assert.deepStrictEqual(ids(d), ["deepl:all"]);
  assert.equal(d.styleIgnored, true);
});

test("register: 契約を満たさないプロバイダーは登録しない", () => {
  const { P: reg, C } = fresh();
  const base = { checkAvailability: async () => ({ status: "available" }), translate: async () => ({ translations: [] }) };
  assert.throws(() => reg.register({ ...base, id: "openai", capabilities: {} }), /unknown provider/);
  assert.throws(() => reg.register({ id: "deepl", capabilities: C.PROVIDERS.deepl, checkAvailability: base.checkAvailability }), /translate/);
  assert.throws(() => reg.register({ ...base, id: "deepl", capabilities: { ...C.PROVIDERS.deepl } }), /capabilities/);
  assert.throws(() => reg.register({ ...base, id: "deepl", capabilities: C.PROVIDERS.deepl }), /cacheNamespace/);
  const ok = reg.register({ ...base, id: "builtin-translator", capabilities: C.PROVIDERS["builtin-translator"] });
  assert.equal(reg.get("builtin-translator"), ok);
  assert.equal(reg.get("deepl"), null);
  assert.equal(reg.list().length, 1);
});

test("normalizeId: content script から届いた ID を検証する", () => {
  assert.equal(P.normalizeId("builtin"), "builtin-translator");
  assert.equal(P.normalizeId("builtin-prompt"), "builtin-prompt");
  assert.equal(P.normalizeId("gemini"), "gemini");
  assert.equal(P.normalizeId("toString"), null);
  assert.equal(P.normalizeId("__proto__"), null);
  assert.equal(P.normalizeId(undefined), null);
});

test("disposeAll: 1 つのプロバイダーの失敗で他の解放を止めない", () => {
  const { P: reg, C } = fresh();
  const disposed = [];
  const mk = (id, dispose) => ({
    id,
    capabilities: C.PROVIDERS[id],
    checkAvailability: async () => ({ status: "available" }),
    translate: async () => ({ translations: [] }),
    cacheNamespace: () => id,
    dispose
  });
  reg.register(
    mk("builtin-translator", () => {
      throw new Error("boom");
    })
  );
  reg.register(mk("builtin-prompt", () => disposed.push("prompt")));
  const warn = console.warn;
  console.warn = () => {};
  try {
    reg.disposeAll();
  } finally {
    console.warn = warn;
  }
  assert.deepStrictEqual(disposed, ["prompt"]);
});
