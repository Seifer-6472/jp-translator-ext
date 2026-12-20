// プロバイダー: Chrome 内蔵 AI（Prompt API / LanguageModel = Gemini Nano）による文脈重視の翻訳
// ・指示（initialPrompts）を入れたベースセッションを作り、バッチごとに clone() した使い捨てセッションで推論し、必ず destroy() する
//   （履歴が溜まって容量超過や別要素からの指示の混入が起きないようにする）
// ・端末の GPU / CPU を取り合わないよう、推論は 1 本の直列キューで行う
// ・出力は Gemini API と同じ番号付き JSON（SJT_LLM）で受け取り、番号で突き合わせ・異常長の破棄・欠けた要素の再要求を行う
// ・容量超過・タイムアウト・JSON 破損は二分割（直列）で再試行する
(function (global) {
  "use strict";
  if (global.SJT_PROMPT_PROVIDER) return;

  const C = global.SJT_CONFIG;
  const P = global.SJT_PROVIDERS;
  const LLM = global.SJT_LLM;
  const { ApiError } = global.SJT_HTTP;
  const ID = "builtin-prompt";
  const MAX_BASE_SESSIONS = 2;
  const AVAILABILITY_TTL_MS = 10000;

  const bases = new Map(); // キー -> { promise, constraintOk }（挿入順 = 古い順）
  const availabilityCache = new Map();
  let queue = Promise.resolve();
  let idleTimer = null;
  let activeRuns = 0;

  function api() {
    const LM = global.LanguageModel;
    return LM && typeof LM.create === "function" && typeof LM.availability === "function" ? LM : null;
  }

  function normalizeStatus(value) {
    if (value === "readily") return "available";
    if (value === "after-download") return "downloadable";
    if (value === "no") return "unavailable";
    return ["available", "downloadable", "downloading", "unavailable"].includes(value) ? value : "unavailable";
  }

  // availability() と create() には同じ言語・種類の指定を渡す
  function modelOptions(sourceLang, targetLang, minimal) {
    const outputs = [{ type: "text", languages: [targetLang] }];
    if (minimal) return { expectedOutputs: outputs };
    const src = C.PROMPT_API_LANGS.includes(sourceLang) ? sourceLang : "en";
    return {
      expectedInputs: [{ type: "text", languages: Array.from(new Set([src, targetLang])) }],
      expectedOutputs: outputs
    };
  }

  // 原文の言語を指定すると unavailable になる場合は、出力言語だけの指定でも確かめる（対応外の言語を過剰に除外しない）
  async function resolveOptions(sourceLang, targetLang, { fresh = false } = {}) {
    const LM = api();
    if (!LM) return { status: "unsupported", options: null };
    const key = sourceLang + "->" + targetLang;
    const cached = availabilityCache.get(key);
    if (!fresh && cached && Date.now() - cached.at < AVAILABILITY_TTL_MS) return cached.value;
    const check = async (opts) => {
      try {
        return normalizeStatus(await LM.availability(opts));
      } catch {
        return "unavailable";
      }
    };
    let options = modelOptions(sourceLang, targetLang, false);
    let status = await check(options);
    if (status === "unavailable") {
      const minimal = modelOptions(sourceLang, targetLang, true);
      const s2 = await check(minimal);
      if (s2 !== "unavailable") {
        options = minimal;
        status = s2;
      }
    }
    const value = { status, options };
    availabilityCache.set(key, { value, at: Date.now() });
    return value;
  }

  async function checkAvailability({ sourceLang = "en", targetLang = C.DEFAULT_TARGET_LANG, fresh = false } = {}) {
    const { status, options } = await resolveOptions(sourceLang, targetLang, { fresh });
    return {
      status,
      minimal: Boolean(options && !options.expectedInputs),
      detailCode: status === "unsupported" ? "API_UNSUPPORTED" : undefined
    };
  }

  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  function destroyQuietly(obj) {
    try {
      if (obj && typeof obj.destroy === "function") obj.destroy();
    } catch {
      /* 破棄済み */
    }
  }

  function dropBase(key) {
    const entry = bases.get(key);
    if (!entry) return;
    bases.delete(key);
    entry.promise.then(destroyQuietly, () => {});
  }

  function isOptionError(err) {
    const name = err && err.name;
    return name === "TypeError" || name === "NotSupportedError" || name === "RangeError" || name === "SyntaxError";
  }

  // ベースセッション（指示入り）を最大 2 つまで使い回す
  function getBase(key, options, systemText) {
    const existing = bases.get(key);
    if (existing) {
      bases.delete(key);
      bases.set(key, existing); // 最近使ったものを末尾へ
      return existing;
    }
    const LM = api();
    const create = (withSampling) => {
      const opts = { ...options, initialPrompts: [{ role: "system", content: systemText }] };
      if (withSampling) {
        // 拡張機能では temperature / topK を指定できる（両方そろえて渡す必要がある）
        opts.temperature = 0.1;
        opts.topK = 3;
      }
      return LM.create(opts);
    };
    const entry = {
      promise: create(true).catch((err) => (isOptionError(err) ? create(false) : Promise.reject(err))),
      constraintOk: true
    };
    entry.promise.catch(() => {
      if (bases.get(key) === entry) bases.delete(key);
    });
    bases.set(key, entry);
    while (bases.size > MAX_BASE_SESSIONS) dropBase(bases.keys().next().value);
    return entry;
  }

  function classify(err) {
    const name = err && err.name;
    if (name === "QuotaExceededError") return "QUOTA";
    if (name === "TimeoutError") return "TIMEOUT";
    if (name === "AbortError") return "ABORTED";
    if (name === "NotAllowedError") return "MODEL_DOWNLOAD_REQUIRED";
    return "FAILED";
  }

  function toApiError(err) {
    if (err instanceof ApiError) return err;
    const code = classify(err);
    if (code === "MODEL_DOWNLOAD_REQUIRED") {
      return new ApiError("MODEL_DOWNLOAD_REQUIRED", "Chrome内蔵AI（文脈重視・Gemini Nano）のモデルが未取得です。ポップアップか設定ページから取得できます。", { fatal: true });
    }
    if (code === "ABORTED") return new ApiError("ABORTED", "翻訳を中止しました。");
    if (code === "TIMEOUT") return new ApiError("TIMEOUT", "Chrome内蔵AI（文脈重視）の応答が時間内に返りませんでした。");
    if (code === "QUOTA") return new ApiError("LOCAL_QUOTA", "Chrome内蔵AI（文脈重視）が一度に扱える長さを超えました。");
    return new ApiError("LOCAL_PROMPT_FAILED", "Chrome内蔵AI（文脈重視）での翻訳に失敗しました（" + String((err && err.message) || err).slice(0, 120) + "）。");
  }

  function withTimeout(signal) {
    const timeout = AbortSignal.timeout(C.LIMITS.localPromptTimeoutMs);
    return signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : timeout;
  }

  // 使い捨てセッションで 1 回推論する。構造化出力（responseConstraint）を受け付けない環境では以後プレーンな出力にする
  async function promptOnce(entry, texts, req) {
    const base = await entry.promise;
    const input = LLM.buildUserPayload(texts);
    const run = async (useConstraint) => {
      const signal = withTimeout(req.signal);
      let session = null;
      try {
        session = await base.clone({ signal });
        const opts = { signal };
        if (useConstraint) {
          opts.responseConstraint = LLM.buildResponseSchema(texts.length);
          opts.omitResponseConstraintInput = true; // 形式は指示文で伝えているので、スキーマを入力に含めず文脈を節約する
        }
        return await session.prompt(input, opts);
      } finally {
        destroyQuietly(session);
      }
    };
    if (!entry.constraintOk) return run(false);
    try {
      return await run(true);
    } catch (err) {
      if (!isOptionError(err)) throw err;
      entry.constraintOk = false;
      return run(false);
    }
  }

  function merge(target, sub, indices) {
    indices.forEach((idx, j) => {
      if (target.translations[idx] === null && sub.translations[j] !== null) target.translations[idx] = sub.translations[j];
    });
    target.calls += sub.calls;
    if (sub.problem) target.problem = sub.problem;
  }

  // 半分ずつ直列に訳す（ローカル推論のため並列にしない）
  async function splitTranslate(entry, texts, req, depth, budget) {
    const mid = Math.ceil(texts.length / 2);
    const left = await translateTexts(entry, texts.slice(0, mid), req, depth + 1, budget);
    const right = await translateTexts(entry, texts.slice(mid), req, depth + 1, budget);
    return {
      translations: left.translations.concat(right.translations),
      calls: left.calls + right.calls,
      problem: left.problem || right.problem
    };
  }

  async function translateTexts(entry, texts, req, depth, budget) {
    const n = texts.length;
    const out = { translations: new Array(n).fill(null), calls: 0, problem: null };
    if (n === 0) return out;
    if (budget.calls <= 0) {
      out.problem = "CALL_LIMIT";
      return out;
    }
    if (req.signal && req.signal.aborted) throw toApiError(req.signal.reason || new DOMException("aborted", "AbortError"));
    budget.calls -= 1;
    const allIdx = texts.map((_, i) => i);

    let raw;
    try {
      raw = await promptOnce(entry, texts, req);
      out.calls += 1;
    } catch (err) {
      out.calls += 1;
      const code = classify(err);
      if ((code === "QUOTA" || code === "TIMEOUT") && !(req.signal && req.signal.aborted)) {
        if (n > 1 && depth < C.LIMITS.promptMaxSplitDepth) {
          out.problem = code;
          merge(out, await splitTranslate(entry, texts, req, depth, budget), allIdx);
          return out;
        }
        out.problem = code; // 1 件でも入らない・終わらない: 未翻訳のまま返す
        return out;
      }
      throw toApiError(err);
    }

    let parsed = null;
    try {
      parsed = LLM.parseIndexed(raw, n);
    } catch {
      /* 解析できない応答は下で二分割して再試行する */
    }
    if (parsed) {
      parsed.forEach((t, i) => {
        if (t !== null && !LLM.isAbnormalLength(t, texts[i])) out.translations[i] = t;
      });
    } else {
      out.problem = "UNPARSABLE";
    }

    const missing = allIdx.filter((i) => out.translations[i] === null);
    if (missing.length === 0 || depth >= C.LIMITS.promptMaxSplitDepth) return out;
    if (!parsed && n > 1) {
      merge(out, await splitTranslate(entry, texts, req, depth, budget), allIdx);
      return out;
    }
    if (n === 1 && depth >= 1) return out; // 単一要素の再送は 1 回までに留める
    // 欠けた要素だけを再要求する
    const sub = await translateTexts(entry, missing.map((i) => texts[i]), req, depth + 1, budget);
    merge(out, sub, missing);
    return out;
  }

  function beginActive() {
    activeRuns++;
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function endActive() {
    activeRuns = Math.max(0, activeRuns - 1);
    if (activeRuns === 0) scheduleIdleDispose();
  }

  function scheduleIdleDispose() {
    if (idleTimer) clearTimeout(idleTimer);
    if (activeRuns > 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (activeRuns === 0) dispose();
    }, C.LIMITS.localIdleDisposeMs);
  }

  // req: { texts, format, sourceLang, targetLang, style, customPrompt, signal }
  async function translate(req) {
    if (!api()) {
      throw new ApiError("BUILTIN_UNSUPPORTED", "この環境では Chrome内蔵AI（Prompt API）を使えません。", { fatal: true });
    }
    const sourceLang = req.sourceLang && req.sourceLang !== "auto" ? req.sourceLang : "en";
    const { status, options } = await resolveOptions(sourceLang, req.targetLang);
    if (status !== "available") {
      if (status === "downloadable" || status === "downloading") {
        throw new ApiError("MODEL_DOWNLOAD_REQUIRED", "Chrome内蔵AI（文脈重視・Gemini Nano）のモデルが未取得です。ポップアップか設定ページから取得できます。", { fatal: true });
      }
      throw new ApiError("BUILTIN_UNAVAILABLE", "この端末では Chrome内蔵AI（文脈重視・Gemini Nano）を使えません。", { fatal: true });
    }
    const systemText = LLM.buildLocalSystemText(req.format, req.style, req.customPrompt, req.targetLang);
    const key = JSON.stringify([req.targetLang, req.format, req.style, req.customPrompt, options]);

    beginActive();
    try {
      return await enqueue(async () => {
        if (req.signal && req.signal.aborted) throw new ApiError("ABORTED", "翻訳を中止しました。");
        const entry = getBase(key, options, systemText);
        const budget = { calls: C.LIMITS.promptMaxCallsPerBatch };
        let result;
        try {
          result = await translateTexts(entry, req.texts, req, 0, budget);
        } catch (err) {
          const e = toApiError(err);
          if (e.code === "MODEL_DOWNLOAD_REQUIRED" || e.code === "LOCAL_PROMPT_FAILED") dropBase(key);
          throw e;
        }
        if (result.translations.every((t) => t === null) && result.problem) {
          throw new ApiError("BAD_RESPONSE", `Chrome内蔵AI（文脈重視）の応答から翻訳結果を取り出せませんでした（${result.problem}）。`);
        }
        return { translations: result.translations, usage: null, apiCalls: 0, billedChars: 0, localCalls: result.calls };
      });
    } finally {
      endActive();
    }
  }

  function cacheNamespace(req) {
    return ["builtin-prompt", "p" + C.PROMPT_VERSION, req.targetLang, req.style, req.format, req.customPrompt].join("|");
  }

  function dispose() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    for (const key of Array.from(bases.keys())) dropBase(key);
    availabilityCache.clear();
  }

  P.register({ id: ID, capabilities: C.PROVIDERS[ID], checkAvailability, translate, cacheNamespace, dispose });

  global.SJT_PROMPT_PROVIDER = Object.freeze({ modelOptions, resolveOptions, dispose });
})(globalThis);
