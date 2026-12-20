// src/background/providers/builtin-prompt.js: Chrome Prompt API（Gemini Nano）プロバイダー（設計 8.2-6 / 3.3）
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, plain, domError } = require("./helpers");

const FILES = [
  "src/shared/config.js",
  "src/shared/llm-codec.js",
  "src/background/http.js",
  "src/background/providers/registry.js",
  "src/background/providers/builtin-prompt.js"
];

// LanguageModel のスタブ。onPrompt(items, opts, call) が訳の配列（{i, t}）を返すか、例外を投げる
function setup({ availability = "available", onPrompt, onCreate } = {}) {
  const log = { creates: [], clones: 0, destroyed: 0, prompts: [] };
  const LanguageModel = {
    availability: async () => availability,
    create: async (opts) => {
      log.creates.push(opts);
      if (onCreate) await onCreate(opts, log.creates.length);
      return {
        clone: async () => {
          log.clones++;
          let destroyed = false;
          return {
            prompt: async (input, opts2) => {
              const items = JSON.parse(input);
              log.prompts.push({ items, constraint: Boolean(opts2 && opts2.responseConstraint) });
              const out = await onPrompt(items, opts2 || {}, log.prompts.length);
              return typeof out === "string" ? out : JSON.stringify(out);
            },
            destroy() {
              if (!destroyed) {
                destroyed = true;
                log.destroyed++;
              }
            }
          };
        },
        destroy() {}
      };
    }
  };
  const ctx = load(FILES, availability === null ? {} : { LanguageModel });
  const provider = ctx.SJT_PROVIDERS.get("builtin-prompt");
  const translate = (texts, extra = {}) =>
    provider.translate({ texts, format: "plain", sourceLang: "en", targetLang: "ja", style: "standard", customPrompt: "", ...extra });
  return { provider, translate, log, C: ctx.SJT_CONFIG, PP: ctx.SJT_PROMPT_PROVIDER };
}

const upper = (items) => items.map(({ i, t }) => ({ i, t: t.toUpperCase() }));

test("指示入りのベースセッションを clone して推論し、必ず destroy する（失敗時も）", async () => {
  let fail = true;
  const { translate, log, provider } = setup({
    onPrompt: (items) => {
      if (fail) {
        fail = false;
        throw new Error("model crashed");
      }
      return upper(items);
    }
  });
  await assert.rejects(translate(["a"]), (err) => err.code === "LOCAL_PROMPT_FAILED");
  const res = await translate(["a", "b"]);
  assert.deepStrictEqual(plain(res.translations), ["A", "B"]);
  assert.equal(log.clones, 2);
  assert.equal(log.destroyed, log.clones);
  const sys = log.creates[0].initialPrompts[0];
  assert.equal(sys.role, "system");
  assert.match(sys.content, /信頼できない/);
  assert.equal(log.creates[0].temperature, 0.1);
  assert.equal(log.creates[0].topK, 3);
  assert.deepStrictEqual(plain(log.creates[0].expectedOutputs), [{ type: "text", languages: ["ja"] }]);
  assert.equal(res.apiCalls, 0); // 外部 API の呼び出しではない
  provider.dispose();
});

test("ベースセッションはスタイルごとに作り、同じ条件なら使い回す", async () => {
  const { translate, log, provider } = setup({ onPrompt: upper });
  await translate(["a"]);
  await translate(["b"]);
  await translate(["c"], { style: "tech" });
  assert.equal(log.creates.length, 2);
  assert.match(log.creates[1].initialPrompts[0].content, /IT技術文書向け/);
  assert.equal(log.destroyed, log.clones);
  provider.dispose();
});

test("サンプリング指定を受け付けない環境では指定なしで作り直す", async () => {
  const { translate, log, provider } = setup({
    onCreate: (opts) => {
      if ("temperature" in opts) throw new TypeError("temperature not supported");
    },
    onPrompt: upper
  });
  const res = await translate(["a"]);
  assert.deepStrictEqual(plain(res.translations), ["A"]);
  assert.equal(log.creates.length, 2);
  assert.equal("temperature" in log.creates[1], false);
  provider.dispose();
});

test("responseConstraint を受け付けない環境では、以後プレーンな出力で推論する", async () => {
  const { translate, log, provider } = setup({
    onPrompt: (items, opts) => {
      if (opts.responseConstraint) throw new TypeError("responseConstraint not supported");
      return upper(items);
    }
  });
  assert.deepStrictEqual(plain((await translate(["a"])).translations), ["A"]);
  assert.deepStrictEqual(plain((await translate(["b"])).translations), ["B"]);
  assert.deepStrictEqual(log.prompts.map((p) => p.constraint), [true, false, false]);
  assert.equal(log.destroyed, log.clones);
  provider.dispose();
});

test("QuotaExceededError は二分割して直列に再試行する", async () => {
  const { translate, log, provider } = setup({
    onPrompt: (items) => {
      if (items.length > 2) throw domError("QuotaExceededError");
      return upper(items);
    }
  });
  const res = await translate(["a", "b", "c", "d"]);
  assert.deepStrictEqual(plain(res.translations), ["A", "B", "C", "D"]);
  assert.deepStrictEqual(log.prompts.map((p) => p.items.length), [4, 2, 2]);
  assert.equal(res.localCalls, 3);
  assert.equal(log.destroyed, log.clones);
  provider.dispose();
});

test("1 件でも入らなければ未翻訳（null）のまま返し、全件失敗ならエラー", async () => {
  const { translate, provider } = setup({ onPrompt: () => Promise.reject(domError("QuotaExceededError")) });
  await assert.rejects(translate(["a"]), (err) => err.code === "BAD_RESPONSE" && /QUOTA/.test(err.message));
  provider.dispose();
});

test("極端に長い訳（プロンプトインジェクション等）は捨て、欠けた要素だけを 1 回再要求する（S-05）", async () => {
  const { translate, log, provider } = setup({
    onPrompt: (items) => items.map(({ i, t }) => ({ i, t: t === "evil" ? "ごみ".repeat(200) : t.toUpperCase() }))
  });
  const res = await translate(["ok", "evil", "fine"]);
  assert.deepStrictEqual(plain(res.translations), ["OK", null, "FINE"]);
  assert.deepStrictEqual(log.prompts.map((p) => p.items.map((it) => it.t)), [["ok", "evil", "fine"], ["evil"]]);
  provider.dispose();
});

test("番号の欠けた応答・壊れた JSON から回復する（B-03）", async () => {
  const { translate, log, provider } = setup({
    onPrompt: (items, _opts, call) => {
      if (call === 1) return '[{"i":1,"t":"B"}'; // 壊れた JSON → 二分割
      if (items.length === 2 && call === 2) return [{ i: 0, t: "A" }]; // 1 番が欠けている → その要素だけ再要求
      return upper(items);
    }
  });
  const res = await translate(["a", "b", "c", "d"]);
  assert.deepStrictEqual(plain(res.translations), ["A", "B", "C", "D"]);
  assert.equal(log.destroyed, log.clones);
  provider.dispose();
});

test("利用できない環境・モデル未取得は致命的エラーで知らせる", async () => {
  const unsupported = setup({ availability: null });
  await assert.rejects(unsupported.translate(["a"]), (err) => err.code === "BUILTIN_UNSUPPORTED" && err.fatal);
  const downloadable = setup({ availability: "downloadable", onPrompt: upper });
  await assert.rejects(downloadable.translate(["a"]), (err) => err.code === "MODEL_DOWNLOAD_REQUIRED" && err.fatal);
  const unavailable = setup({ availability: "unavailable", onPrompt: upper });
  await assert.rejects(unavailable.translate(["a"]), (err) => err.code === "BUILTIN_UNAVAILABLE" && err.fatal);
  const gesture = setup({
    onCreate: () => {
      throw domError("NotAllowedError");
    },
    onPrompt: upper
  });
  await assert.rejects(gesture.translate(["a"]), (err) => err.code === "MODEL_DOWNLOAD_REQUIRED" && err.fatal);
});

test("availability: 原文の言語の指定で使えなければ出力言語だけで確かめる", async () => {
  const seen = [];
  const ctx = load(FILES, {
    LanguageModel: {
      availability: async (opts) => {
        seen.push(opts);
        return opts.expectedInputs ? "unavailable" : "available";
      },
      create: async () => ({})
    }
  });
  const res = await ctx.SJT_PROMPT_PROVIDER.resolveOptions("ru", "ja");
  assert.equal(res.status, "available");
  assert.equal(res.options.expectedInputs, undefined);
  // 対応外の原文の言語は英語として指定する
  assert.deepStrictEqual(plain(seen[0].expectedInputs), [{ type: "text", languages: ["en", "ja"] }]);
  const legacy = load(FILES, { LanguageModel: { availability: async () => "readily", create: async () => ({}) } });
  assert.equal((await legacy.SJT_PROVIDERS.get("builtin-prompt").checkAvailability({})).status, "available");
});

test("キャッシュの名前空間はスタイル・形式・追加指示・プロンプトの版を含む", () => {
  const { provider, C } = setup({ onPrompt: upper });
  const ns = provider.cacheNamespace({ targetLang: "ja", style: "tech", format: "markup", customPrompt: "x" });
  assert.equal(ns, `builtin-prompt|p${C.PROMPT_VERSION}|ja|tech|markup|x`);
});

test("アイドル破棄タイマーは推論実行中には発火せず、完了後に解放する", async () => {
  const timers = new Map();
  let nextId = 1;
  const fakeSetTimeout = (fn, ms) => {
    const id = nextId++;
    timers.set(id, { fn, ms });
    return id;
  };
  const fakeClearTimeout = (id) => {
    timers.delete(id);
  };
  let releasePrompt = null;
  let baseDestroyed = 0;
  const LanguageModel = {
    availability: async () => "available",
    create: async () => ({
      clone: async () => ({
        prompt: (input) =>
          new Promise((resolve) => {
            releasePrompt = () => resolve(JSON.stringify(JSON.parse(input).map(({ i, t }) => ({ i, t: t.toUpperCase() }))));
          }),
        destroy() {}
      }),
      destroy() {
        baseDestroyed++;
      }
    })
  };
  const ctx = load(FILES, { LanguageModel, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
  const provider = ctx.SJT_PROVIDERS.get("builtin-prompt");
  const idleMs = ctx.SJT_CONFIG.LIMITS.localIdleDisposeMs;
  const req = (text) => ({ texts: [text], format: "plain", sourceLang: "en", targetLang: "ja", style: "standard", customPrompt: "" });
  const waitReady = async () => {
    for (let i = 0; i < 50 && !releasePrompt; i++) await new Promise((r) => setImmediate(r));
    assert.ok(releasePrompt, "prompt should have started");
  };

  const p1 = provider.translate(req("one"));
  await waitReady();
  const r1 = releasePrompt;
  releasePrompt = null;
  r1();
  await p1;
  const scheduled1 = [...timers.values()].filter((t) => t.ms === idleMs);
  assert.equal(scheduled1.length, 1);

  const p2 = provider.translate(req("two"));
  await waitReady();
  assert.equal([...timers.values()].filter((t) => t.ms === idleMs).length, 0);
  scheduled1[0].fn();
  assert.equal(baseDestroyed, 0);

  const r2 = releasePrompt;
  releasePrompt = null;
  r2();
  await p2;
  const scheduled2 = [...timers.values()].filter((t) => t.ms === idleMs);
  assert.equal(scheduled2.length, 1);
  scheduled2[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(baseDestroyed, 1);
});
