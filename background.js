// Service worker 本体: 外部 API への送信（API キーはここでだけ読む）・キャッシュ・利用量・ショートカット
importScripts(
  "src/shared/config.js",
  "src/shared/settings.js",
  "src/shared/tab-flow.js",
  "src/content/markup.js",
  "src/background/http.js",
  "src/background/cache.js",
  "src/background/usage.js",
  "src/background/gemini.js",
  "src/background/deepl.js"
);

const C = SJT_CONFIG;
const ST = SJT_SETTINGS;
const { ApiError } = SJT_HTTP;

// API キーを含む storage.local を content script（Web ページと同じレンダラ）から読めないようにする
try {
  const p = chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
  if (p && typeof p.catch === "function") p.catch((err) => console.warn("[SJT] setAccessLevel failed:", err));
} catch (err) {
  console.warn("[SJT] setAccessLevel failed:", err);
}

// 旧バージョンからの移行: 旧キー apiKey を一度だけ deeplApiKey へ移して削除し、平文キャッシュも消す
async function migrateStorage() {
  const data = await chrome.storage.local.get(["apiKey", "deeplApiKey"]);
  if (typeof data.apiKey === "string" && data.apiKey.trim() && data.deeplApiKey === undefined) {
    await chrome.storage.local.set({ deeplApiKey: data.apiKey.trim() });
  }
  await chrome.storage.local.remove(["apiKey", ...C.CACHE.legacyStorageKeys]);
}

chrome.runtime.onInstalled.addListener(() => {
  migrateStorage().catch((err) => console.warn("[SJT] migration failed:", err));
});

function validateTexts(texts) {
  if (!Array.isArray(texts) || texts.length === 0 || texts.length > C.LIMITS.maxTextsPerRequest) {
    throw new ApiError("BAD_REQUEST", "翻訳する文章の指定が正しくありません。");
  }
  for (const t of texts) {
    if (typeof t !== "string" || t.length > C.LIMITS.maxCharsPerText) {
      throw new ApiError("BAD_REQUEST", "翻訳する文章の指定が正しくありません。");
    }
  }
  return texts;
}

// content 側の validate と同じ厳密な構造検証を使い、崩れた訳をキャッシュしない
function markupTagsMatch(source, translated) {
  return SJT.markup.validatePair(source, translated);
}

// 同じ原文はまとめて 1 回だけ送り、訳が取れなかった（null の）要素はキャッシュしない
// accept: 訳文を採用してよいかの確認（タグが崩れた訳はキャッシュせず、content 側がテキストノード単位で訳し直す）
async function translateWithCache({ texts, namespace, readCache, writeCache, fetcher, accept = () => true }) {
  const results = new Array(texts.length).fill(null);
  const positions = new Map();
  texts.forEach((t, i) => {
    if (!positions.has(t)) positions.set(t, []);
    positions.get(t).push(i);
  });
  const unique = Array.from(positions.keys());

  let keys = null;
  let cached = new Map();
  const epoch = SJT_CACHE.currentEpoch();
  if (readCache || writeCache) {
    try {
      keys = await Promise.all(unique.map((t) => SJT_CACHE.keyFor(namespace, t)));
      if (readCache) cached = await SJT_CACHE.getMany(keys);
    } catch (err) {
      console.warn("[SJT] cache unavailable:", err);
      keys = null;
    }
  }

  let cacheHits = 0;
  const missed = [];
  unique.forEach((text, idx) => {
    const hit = keys ? cached.get(keys[idx]) : undefined;
    if (typeof hit === "string") {
      for (const i of positions.get(text)) results[i] = hit;
      cacheHits += positions.get(text).length;
    } else {
      missed.push(idx);
    }
  });

  const empty = { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 };
  if (missed.length === 0) {
    return { translations: results, usage: empty, cacheHits, apiCalls: 0, billedChars: 0 };
  }

  const fetched = await fetcher(missed.map((idx) => unique[idx]));
  const toStore = [];
  missed.forEach((idx, j) => {
    const translated = fetched.translations[j];
    if (typeof translated !== "string" || !translated.trim()) return;
    if (!accept(unique[idx], translated)) return;
    for (const i of positions.get(unique[idx])) results[i] = translated;
    if (keys && writeCache) toStore.push({ k: keys[idx], v: translated });
  });
  if (toStore.length > 0) {
    // 応答を返す前に書き込みを終える（SW が停止しても保存が失われないように）
    try {
      await SJT_CACHE.putMany(toStore, epoch);
    } catch (err) {
      console.warn("[SJT] cache write failed:", err);
    }
  }
  return {
    translations: results,
    usage: fetched.usage || empty,
    cacheHits,
    apiCalls: fetched.apiCalls || 0,
    billedChars: fetched.billedChars || 0
  };
}

async function handleTranslateBatch(msg, sender) {
  const engine = msg.engine;
  if (engine !== "gemini" && engine !== "deepl") throw new ApiError("BAD_REQUEST", "不明な翻訳エンジンです。");
  const texts = validateTexts(msg.texts);
  const format = msg.format === "markup" ? "markup" : "plain";
  const options = msg.options && typeof msg.options === "object" ? msg.options : {};
  const settings = await ST.load();
  const label = C.ENGINES[engine].label;

  const tabUrl = sender.tab && sender.tab.url;
  const frameUrl = sender.url;
  const checkAccess = (currentSettings) => {
    const blockedList = ST.parseSiteList(currentSettings.blockedSites);
    const hosts = [ST.hostnameOf(tabUrl), ST.hostnameOf(frameUrl)];
    if (hosts.some((h) => ST.isHostBlocked(h, blockedList))) {
      throw new ApiError("BLOCKED", "このサイトは「外部APIに送信しないサイト」に登録されているため送信しませんでした。", { fatal: true });
    }
    if (!ST.hasConsent(currentSettings, engine)) {
      throw new ApiError("CONSENT", `${label} への送信に同意していないため送信しませんでした。`, { fatal: true });
    }
    const key = ST.apiKeyFor(currentSettings, engine);
    if (!key) throw new ApiError("NO_KEY", `${label} の APIキーが設定されていません。`, { fatal: true });
    return key;
  };
  checkAccess(settings);

  let model = "";
  let style = "standard";
  let customPrompt = "";
  let namespace;
  if (engine === "gemini") {
    model = ST.isValidModel(options.model) ? String(options.model).trim() : settings.geminiModel;
    style = Object.prototype.hasOwnProperty.call(C.STYLES, options.style) ? options.style : "standard";
    customPrompt = typeof options.customPrompt === "string" ? options.customPrompt.trim().slice(0, C.LIMITS.maxCustomPromptChars) : "";
    namespace = ["gemini", "p" + C.PROMPT_VERSION, model, style, format, customPrompt].join("|");
  } else {
    namespace = ["deepl", "v2", "JA", format].join("|");
  }

  const useCache = options.useCache !== false;
  const incognito = Boolean(sender.tab && sender.tab.incognito);
  const isAuto = Boolean(options.auto);
  const runId = typeof options.runId === "string" ? options.runId : "";
  const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;

  // 各外部リクエストの送信直前に同意・除外サイト・APIキー・上限を再確認し、その試行分の文字数を予約・記録する
  const makeAttemptGate = async (attemptChars) => {
    const latest = await ST.load();
    const apiKey = checkAccess(latest);
    const release = await SJT_USAGE.reserve(attemptChars, latest.dailyCharLimit);
    if (isAuto) {
      try {
        SJT_USAGE.consumeAuto(tabId, runId, attemptChars);
      } catch (err) {
        release();
        throw err;
      }
    }
    let finished = false;
    return {
      apiKey,
      async onSent({ apiCalls = 1, usage = null, billedChars = 0 } = {}) {
        if (finished) return;
        finished = true;
        try {
          await SJT_USAGE.record({ engine, chars: attemptChars, apiCalls, usage, billedChars });
        } finally {
          release();
        }
      },
      onAbort() {
        if (finished) return;
        finished = true;
        release();
      }
    };
  };

  return translateWithCache({
    texts,
    namespace,
    readCache: useCache,
    writeCache: useCache && !incognito, // シークレットウィンドウの翻訳はディスクに残さない
    accept: format === "markup" ? markupTagsMatch : undefined,
    fetcher: (missed) =>
      engine === "gemini"
        ? SJT_GEMINI.translate({
            texts: missed,
            format,
            model,
            style,
            customPrompt,
            apiKey: ST.apiKeyFor(settings, "gemini"),
            beforeAttempt: makeAttemptGate
          })
        : SJT_DEEPL.translate({
            texts: missed,
            format,
            apiKey: ST.apiKeyFor(settings, "deepl"),
            beforeAttempt: makeAttemptGate
          })
  });
}

async function handleClearCache() {
  await SJT_CACHE.clear();
  await chrome.storage.local.remove(C.CACHE.legacyStorageKeys);
  return {};
}

async function handleGetUsage() {
  const usage = await SJT_USAGE.snapshot();
  let cache = null;
  try {
    cache = await SJT_CACHE.stats();
  } catch {
    cache = null;
  }
  return { usage, cache };
}

function isFromOwnContentScript(sender) {
  return sender.id === chrome.runtime.id && Boolean(sender.tab);
}

function isFromOwnExtensionPage(sender) {
  return sender.id === chrome.runtime.id && String(sender.url || "").startsWith(chrome.runtime.getURL(""));
}

chrome.tabs?.onRemoved?.addListener?.((tabId) => SJT_USAGE.resetAuto(tabId));

const HANDLERS = {
  TRANSLATE_BATCH: { allow: isFromOwnContentScript, run: handleTranslateBatch },
  CLEAR_CACHE: { allow: isFromOwnExtensionPage, run: handleClearCache },
  GET_USAGE: { allow: isFromOwnExtensionPage, run: handleGetUsage }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = msg && typeof msg.type === "string" ? HANDLERS[msg.type] : null;
  if (!handler) return false;
  if (!handler.allow(sender)) {
    sendResponse({ ok: false, code: "FORBIDDEN", error: "許可されていない送信元です。" });
    return false;
  }
  Promise.resolve()
    .then(() => handler.run(msg, sender))
    .then(
      (result) => sendResponse({ ok: true, ...result }),
      (err) =>
        sendResponse({
          ok: false,
          code: (err && err.code) || "ERROR",
          fatal: Boolean(err && err.fatal),
          error: String((err && err.message) || err)
        })
    );
  return true;
});

// --- キーボードショートカット（翻訳 ⇔ 原文に戻す）---

function setBadge(tabId, text, title) {
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  if (text === "!") chrome.action.setBadgeBackgroundColor({ tabId, color: "#d93025" }).catch(() => {});
  else chrome.action.setBadgeBackgroundColor({ tabId, color: "#1a73e8" }).catch(() => {});
  chrome.action.setTitle({ tabId, title: title || "Simple JP Translator" }).catch(() => {});
}

const ACTIVE_STATES = new Set(["translating", "translated", "partial", "paused"]);
const togglingTabs = new Set();

async function toggleTranslation(tabId) {
  if (togglingTabs.has(tabId)) return;
  togglingTabs.add(tabId);
  try {
    const status = await SJT_FLOW.getStatus(tabId);
    if (status && ACTIVE_STATES.has(status.state)) {
      const res = await SJT_FLOW.restore(tabId);
      if (res && res.ok === false) setBadge(tabId, "!", "原文に戻せませんでした: " + res.error);
      else setBadge(tabId, "");
      return;
    }
    setBadge(tabId, "…", "翻訳しています…");
    try {
      const prep = await SJT_FLOW.prepare(tabId);
      const result = await SJT_FLOW.translate(tabId, prep.frameIds, prep.session);
      if (result.ok && result.empty) setBadge(tabId, "", "翻訳対象の文章が見つかりませんでした");
      else if (result.ok) setBadge(tabId, "", `翻訳しました（${result.usedEngine} / ${result.count}箇所）`);
      else setBadge(tabId, "!", "翻訳できませんでした: " + result.error);
    } catch (err) {
      const message =
        err && err.code === "CONSENT_REQUIRED"
          ? "外部APIへの送信に同意が必要です。拡張機能のアイコンからポップアップを開いて翻訳してください。"
          : String((err && err.message) || err);
      setBadge(tabId, "!", "翻訳できませんでした: " + message);
    }
  } finally {
    togglingTabs.delete(tabId);
  }
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "toggle-translation" || !tab || typeof tab.id !== "number") return;
  toggleTranslation(tab.id).catch((err) => setBadge(tab.id, "!", String((err && err.message) || err)));
});
