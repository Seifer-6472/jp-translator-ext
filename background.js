const CACHE_STORAGE_KEY = "sjt_translation_cache_v2";
const MAX_CACHE_ENTRIES = 2500;

// トークン節約のため指示文は高密度・簡潔に最適化
const GEMINI_STYLE_PROMPTS = {
  standard: "自然な日本語へ。固有名詞・記号は維持。",
  tech: "IT技術文書向け。API/関数/コマンド/設定キー/一般的IT用語は英語維持で簡潔に。",
  polite: "丁寧な「です・ます調」でビジネス・公式文書向けに。",
  casual: "自然で親しみやすい口語表現で。",
  literal: "意訳や省略を抑え原文に忠実に。"
};

// モデルごとに動作確認済みの thinkingConfig を記憶
const modelThinkingCache = new Map();

function getThinkingStrategies(targetModel) {
  const lower = targetModel.toLowerCase();
  if (lower.includes("2.5")) {
    return [{ thinkingBudget: 0 }, null];
  }
  if (
    lower.includes("gemini-4") ||
    lower.includes("3.8") ||
    lower.includes("3.7") ||
    lower.includes("pro")
  ) {
    return [{ thinkingLevel: "LOW" }, null];
  }
  return [{ thinkingLevel: "MINIMAL" }, { thinkingLevel: "LOW" }, null];
}

// インメモリLRUキャッシュ
let memoryCache = null;
let cacheLoadPromise = null;
let cacheSaveTimer = null;

async function ensureCacheLoaded() {
  if (memoryCache) return memoryCache;
  if (!cacheLoadPromise) {
    cacheLoadPromise = new Promise((resolve) => {
      chrome.storage.local.get([CACHE_STORAGE_KEY], (data) => {
        const entries = Array.isArray(data[CACHE_STORAGE_KEY])
          ? data[CACHE_STORAGE_KEY]
          : [];
        memoryCache = new Map(entries);
        resolve(memoryCache);
      });
    });
  }
  return cacheLoadPromise;
}

function scheduleCacheSave() {
  if (cacheSaveTimer) clearTimeout(cacheSaveTimer);
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    if (!memoryCache) return;
    chrome.storage.local.set({
      [CACHE_STORAGE_KEY]: Array.from(memoryCache.entries())
    });
  }, 800);
}

function getCachedTranslation(cache, fullKey) {
  if (!cache.has(fullKey)) return undefined;
  const val = cache.get(fullKey);
  cache.delete(fullKey);
  cache.set(fullKey, val);
  return val;
}

function setCachedTranslation(cache, fullKey, value) {
  if (cache.has(fullKey)) {
    cache.delete(fullKey);
  }
  cache.set(fullKey, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }
}

async function clearTranslationCache() {
  memoryCache = new Map();
  if (cacheSaveTimer) {
    clearTimeout(cacheSaveTimer);
    cacheSaveTimer = null;
  }
  await chrome.storage.local.remove(CACHE_STORAGE_KEY);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, options, maxRetries = 2) {
  let attempt = 0;
  while (true) {
    const res = await fetch(url, options);
    if ((res.status === 429 || res.status === 503 || res.status === 500) && attempt < maxRetries) {
      const waitMs = 600 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
      attempt++;
      await sleep(waitMs);
      continue;
    }
    return res;
  }
}

async function handleDeepLRaw({ texts, apiKey }) {
  if (!apiKey?.trim()) {
    throw new Error("DeepLのAPIキーが設定されていません。");
  }

  const key = apiKey.trim();
  const endpoint = key.endsWith(":fx")
    ? "https://api-free.deepl.com/v2/translate"
    : "https://api.deepl.com/v2/translate";

  const res = await fetchWithRetry(endpoint, {
    method: "POST",
    headers: {
      "Authorization": "DeepL-Auth-Key " + key,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      text: texts,
      target_lang: "JA"
    })
  });

  if (!res.ok) {
    const msg = await res.text();
    throw new Error("DeepL HTTP " + res.status + ": " + msg);
  }

  const data = await res.json();
  return {
    translations: data.translations.map((item) => item.text),
    usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 },
    apiCalls: 1
  };
}

function parseJsonStringArray(rawText) {
  const cleaned = rawText
    .trim()
    .replace(/^\x60{3}(?:json)?\s*/i, "")
    .replace(/\s*\x60{3}$/i, "")
    .trim();

  const parsed = JSON.parse(cleaned);
  if (!Array.isArray(parsed)) {
    throw new Error("Geminiの応答がJSON配列ではありませんでした。");
  }
  return parsed.map((item) => (typeof item === "string" ? item : String(item ?? "")));
}

async function callGeminiOnce({ texts, apiKey, model, style, customPrompt }) {
  const key = apiKey.trim();
  const targetModel = (model || "gemini-3.5-flash-lite").trim();
  const endpoint =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(targetModel) +
    ":generateContent";

  const styleGuide = GEMINI_STYLE_PROMPTS[style] || GEMINI_STYLE_PROMPTS.standard;
  const extraGuide = customPrompt?.trim() ? "追加:" + customPrompt.trim() : "";

  const systemText = [
    "JSON文字列配列の各要素を日本語へ翻訳し、同じ要素数・順序のJSON配列のみ返却。",
    "方針:" + styleGuide,
    extraGuide
  ].filter(Boolean).join("\n");

  const makePayload = (thinkingConfig) => {
    const generationConfig = {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: {
        type: "ARRAY",
        items: { type: "STRING" }
      }
    };
    if (thinkingConfig) {
      generationConfig.thinkingConfig = thinkingConfig;
    }
    return {
      systemInstruction: {
        parts: [{ text: systemText }]
      },
      contents: [
        {
          role: "user",
          parts: [{ text: JSON.stringify(texts) }]
        }
      ],
      generationConfig
    };
  };

  const candidates = modelThinkingCache.has(targetModel)
    ? [modelThinkingCache.get(targetModel)]
    : getThinkingStrategies(targetModel);

  let res = null;
  let lastErrText = "";

  for (let i = 0; i < candidates.length; i++) {
    const thinkingConfig = candidates[i];
    res = await fetchWithRetry(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key
      },
      body: JSON.stringify(makePayload(thinkingConfig))
    });

    if (res.ok) {
      modelThinkingCache.set(targetModel, thinkingConfig);
      break;
    }

    lastErrText = await res.text();
    const hasNext = i < candidates.length - 1;
    if (res.status === 400 && thinkingConfig && hasNext) {
      continue;
    }
    throw new Error("Gemini HTTP " + res.status + ": " + lastErrText);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || "")
    .join("") || "";

  if (!rawText) {
    const reason = data?.candidates?.[0]?.finishReason || "EMPTY_RESPONSE";
    throw new Error("Geminiから翻訳結果を取得できませんでした (" + reason + ")");
  }

  const usageMeta = data?.usageMetadata || {};
  const usage = {
    inputTokens: usageMeta.promptTokenCount || 0,
    outputTokens: usageMeta.candidatesTokenCount || 0,
    thoughtTokens: usageMeta.thoughtsTokenCount || 0
  };

  return {
    translations: parseJsonStringArray(rawText),
    usage,
    apiCalls: 1
  };
}

async function handleGeminiRaw(params, depth = 0) {
  if (!params.apiKey?.trim()) {
    throw new Error("GeminiのAPIキーが設定されていません。");
  }

  const result = await callGeminiOnce(params);

  if (result.translations.length === params.texts.length) {
    return result;
  }

  if (params.texts.length > 1 && depth < 2) {
    const mid = Math.ceil(params.texts.length / 2);
    const left = await handleGeminiRaw({ ...params, texts: params.texts.slice(0, mid) }, depth + 1);
    const right = await handleGeminiRaw({ ...params, texts: params.texts.slice(mid) }, depth + 1);
    return {
      translations: [...left.translations, ...right.translations],
      usage: {
        inputTokens: result.usage.inputTokens + left.usage.inputTokens + right.usage.inputTokens,
        outputTokens: result.usage.outputTokens + left.usage.outputTokens + right.usage.outputTokens,
        thoughtTokens: result.usage.thoughtTokens + left.usage.thoughtTokens + right.usage.thoughtTokens
      },
      apiCalls: result.apiCalls + left.apiCalls + right.apiCalls
    };
  }

  const aligned = params.texts.map((orig, i) => result.translations[i] || orig);
  return { ...result, translations: aligned };
}

async function translateWithCache({ texts, namespace, useCache, fetcher }) {
  const results = new Array(texts.length);
  const missedTextToIndices = new Map();
  let cacheHits = 0;

  const cache = useCache ? await ensureCacheLoaded() : null;

  for (let i = 0; i < texts.length; i++) {
    const text = texts[i];
    if (cache) {
      const fullKey = namespace + "\0" + text;
      const hit = getCachedTranslation(cache, fullKey);
      if (hit !== undefined) {
        results[i] = hit;
        cacheHits++;
        continue;
      }
    }
    if (!missedTextToIndices.has(text)) {
      missedTextToIndices.set(text, []);
    }
    missedTextToIndices.get(text).push(i);
  }

  const missedTexts = Array.from(missedTextToIndices.keys());
  if (missedTexts.length === 0) {
    if (cache && cacheHits > 0) scheduleCacheSave();
    return {
      translations: results,
      usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 },
      cacheHits,
      apiCalls: 0
    };
  }

  const fetched = await fetcher(missedTexts);
  missedTexts.forEach((origText, idx) => {
    const translated = fetched.translations[idx] ?? origText;
    for (const targetIdx of missedTextToIndices.get(origText)) {
      results[targetIdx] = translated;
    }
    if (cache && typeof translated === "string" && translated.trim()) {
      setCachedTranslation(cache, namespace + "\0" + origText, translated);
    }
  });

  if (cache) scheduleCacheSave();

  return {
    translations: results,
    usage: fetched.usage,
    cacheHits,
    apiCalls: fetched.apiCalls
  };
}

chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  if (req.type === "GEMINI_TRANSLATE") {
    const model = (req.model || "gemini-3.5-flash-lite").trim();
    const style = req.style || "standard";
    const customPrompt = (req.customPrompt || "").trim();
    const namespace = "gemini|" + model + "|" + style + "|" + customPrompt;

    translateWithCache({
      texts: req.texts || [],
      namespace,
      useCache: req.useCache !== false,
      fetcher: (missedTexts) =>
        handleGeminiRaw({
          texts: missedTexts,
          apiKey: req.apiKey,
          model,
          style,
          customPrompt
        })
    })
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (req.type === "DEEPL_TRANSLATE") {
    translateWithCache({
      texts: req.texts || [],
      namespace: "deepl|JA",
      useCache: req.useCache !== false,
      fetcher: (missedTexts) =>
        handleDeepLRaw({
          texts: missedTexts,
          apiKey: req.apiKey
        })
    })
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (req.type === "CLEAR_CACHE") {
    clearTranslationCache()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
});
// === EOF background.js ===