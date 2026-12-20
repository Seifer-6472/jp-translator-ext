// Service worker 本体: 翻訳プロバイダー（Chrome内蔵AI・Gemini・DeepL）の実行・実行計画・環境診断・キャッシュ・利用量・
// 外部 API の同意と通信権限の確認・ショートカット（API キーはここでだけ読む）
importScripts(
  "src/shared/config.js",
  "src/shared/settings.js",
  "src/shared/tab-flow.js",
  "src/shared/llm-codec.js",
  "src/content/markup.js",
  "src/background/http.js",
  "src/background/cache.js",
  "src/background/usage.js",
  "src/background/providers/registry.js",
  "src/background/providers/builtin-translator.js",
  "src/background/providers/builtin-prompt.js",
  "src/background/providers/gemini.js",
  "src/background/providers/deepl.js",
  "src/background/capabilities.js"
);

const C = SJT_CONFIG;
const ST = SJT_SETTINGS;
const { ApiError } = SJT_HTTP;
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// API キーを含む storage.local を content script（Web ページと同じレンダラ）から読めないようにする
try {
  const p = chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
  if (p && typeof p.catch === "function") p.catch((err) => console.warn("[SJT] setAccessLevel failed:", err));
} catch (err) {
  console.warn("[SJT] setAccessLevel failed:", err);
}

// 旧バージョンからの移行: 旧キー apiKey を一度だけ deeplApiKey へ移して削除し、平文キャッシュも消す
async function migrateStorage() {
  const data = await chrome.storage.local.get(["apiKey", "deeplApiKey", "engine"]);
  if (typeof data.apiKey === "string" && data.apiKey.trim() && data.deeplApiKey === undefined) {
    await chrome.storage.local.set({ deeplApiKey: data.apiKey.trim() });
  }
  // 他の版で使われたエンジン値（builtin-translator 等）を現在の値に揃える
  if (typeof data.engine === "string" && !has(C.ENGINES, data.engine)) {
    await chrome.storage.local.set({ engine: ST.normalizeEngine(data.engine) });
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

function baseLang(lang) {
  const b = String(lang || "").trim().toLowerCase().split(/[-_]/)[0];
  return /^[a-z]{2,3}$/.test(b) ? b : "";
}

// content 側の validate と同じ厳密な構造検証を使い、崩れた訳をキャッシュしない
function markupTagsMatch(source, translated) {
  return SJT.markup.validatePair(source, translated);
}

// 同じ原文はまとめて 1 回だけ送り、訳が取れなかった（null の）要素はキャッシュしない
// accept: 訳文を採用してよいかの確認（タグが崩れた訳はキャッシュせず、content 側がテキストノード単位で訳し直す）
// fetcher(missedTexts, missedHints): キャッシュに無かった原文だけを訳す
// cacheIdentical: 原文と同じ訳（固有名詞など）もキャッシュするか（端末内の推論は訳し損ねの可能性があるため保存しない）
async function translateWithCache({ texts, hints = [], namespace, readCache, writeCache, fetcher, accept = () => true, cacheIdentical = true }) {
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
  if (namespace && (readCache || writeCache)) {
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
    return { translations: results, usage: empty, cacheHits, apiCalls: 0, billedChars: 0, sentChars: 0 };
  }

  const missedTexts = missed.map((idx) => unique[idx]);
  const missedHints = missedTexts.map((t) => hints[positions.get(t)[0]] || "");
  const fetched = await fetcher(missedTexts, missedHints);
  const toStore = [];
  let acceptedChars = 0;
  missed.forEach((idx, j) => {
    const translated = fetched.translations[j];
    if (typeof translated !== "string" || !translated.trim()) return;
    if (!accept(unique[idx], translated)) return;
    for (const i of positions.get(unique[idx])) results[i] = translated;
    acceptedChars += unique[idx].length;
    if (keys && writeCache && (cacheIdentical || translated !== unique[idx])) toStore.push({ k: keys[idx], v: translated });
  });
  if (toStore.length > 0) {
    // 応答を返す前に書き込みを終える（SW が停止しても保存が失われないように）
    try {
      await SJT_CACHE.putMany(toStore, epoch);
    } catch (err) {
      console.warn("[SJT] cache write failed:", err);
    }
  }
  const out = {
    translations: results,
    usage: fetched.usage || empty,
    cacheHits,
    apiCalls: fetched.apiCalls || 0,
    billedChars: fetched.billedChars || 0,
    sentChars: acceptedChars
  };
  if (fetched.lastError) out.warning = fetched.lastError;
  if (Array.isArray(fetched.downloadNeeded) && fetched.downloadNeeded.length) out.downloadNeeded = fetched.downloadNeeded;
  return out;
}

// --- 実行中の翻訳リクエスト（原文に戻す・中止・タブを閉じたときに、そのフレームの内蔵AI 推論を打ち切る）---

const inflight = new Map(); // "tabId:frameId" -> Set<AbortController>
let keepAliveTimer = null;

function syncKeepAlive() {
  if (inflight.size > 0 && !keepAliveTimer) {
    // ローカル推論等が 30 秒を超えても service worker がアイドル停止しないよう、実行中だけ延長する
    keepAliveTimer = setInterval(() => {
      try {
        const p = chrome.storage?.session?.get?.(null);
        if (p && typeof p.catch === "function") p.catch(() => {});
      } catch {
        /* 延長に失敗しても処理自体は続ける */
      }
    }, 20000);
  } else if (inflight.size === 0 && keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

function inflightKey(tabId, frameId) {
  const prefix = typeof tabId === "number" ? tabId : "unknown";
  return prefix + ":" + (typeof frameId === "number" ? frameId : 0);
}

function trackInflight(tabId, frameId) {
  const controller = new AbortController();
  const key = inflightKey(tabId, frameId);
  if (!inflight.has(key)) inflight.set(key, new Set());
  inflight.get(key).add(controller);
  controller.sjtKey = key;
  syncKeepAlive();
  return controller;
}

function untrackInflight(controller) {
  const set = controller.sjtKey ? inflight.get(controller.sjtKey) : null;
  if (!set) return;
  set.delete(controller);
  if (set.size === 0) inflight.delete(controller.sjtKey);
  syncKeepAlive();
}

// frameId を省略するとタブ内のすべてのフレームを対象にする
function abortInflight(tabId, frameId) {
  for (const [key, set] of Array.from(inflight.entries())) {
    const match = frameId === undefined ? key.startsWith(tabId + ":") : key === inflightKey(tabId, frameId);
    if (!match) continue;
    for (const c of set) c.abort();
    inflight.delete(key);
  }
  syncKeepAlive();
}

// --- 翻訳（全プロバイダー共通の入口）---

async function handleTranslateBatch(msg, sender) {
  const providerId = SJT_PROVIDERS.normalizeId(msg.provider || msg.engine);
  const provider = providerId ? SJT_PROVIDERS.get(providerId) : null;
  if (!provider) throw new ApiError("BAD_REQUEST", "不明な翻訳エンジンです。");
  const meta = provider.capabilities;
  const texts = validateTexts(msg.texts);
  const hints = texts.map((_, i) => (Array.isArray(msg.hints) && typeof msg.hints[i] === "string" ? baseLang(msg.hints[i]) : ""));
  const format = msg.format === "markup" ? "markup" : "plain";
  const options = msg.options && typeof msg.options === "object" ? msg.options : {};
  const settings = await ST.load();
  const label = meta.label;

  const tabUrl = sender.tab && sender.tab.url;
  const frameUrl = sender.url;
  const useCache = options.useCache !== false;
  const incognito = Boolean(sender.tab && sender.tab.incognito);
  const isAuto = Boolean(options.auto);
  const runId = typeof options.runId === "string" ? options.runId : "";
  const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;

  const style = meta.supportsStyle && has(C.STYLES, options.style) ? options.style : "standard";
  const customPrompt =
    meta.supportsStyle && typeof options.customPrompt === "string" ? options.customPrompt.trim().slice(0, C.LIMITS.maxCustomPromptChars) : "";
  const model = providerId === "gemini" ? (ST.isValidModel(options.model) ? String(options.model).trim() : settings.geminiModel) : "";
  const msgSource = baseLang(msg.sourceLang);
  const req = {
    format,
    targetLang: settings.targetLang,
    sourceLang: settings.sourceLang !== "auto" ? settings.sourceLang : msgSource || "auto",
    fixedSourceLang: settings.sourceLang,
    pageLang: baseLang(msg.pageLang),
    model,
    style,
    customPrompt,
    useCache,
    incognito,
    auto: isAuto,
    runId,
    tabId,
    tabUrl,
    frameUrl,
    apiKey: "",
    beforeAttempt: null
  };

  if (meta.external) {
    // 送信のたびに除外サイト・同意・APIキー・通信権限（optional_host_permissions）を確認する（S-03 / CR-04）
    const checkAccess = async (current) => {
      const blockedList = ST.parseSiteList(current.blockedSites);
      const hosts = [ST.hostnameOf(tabUrl), ST.hostnameOf(frameUrl)];
      if (hosts.some((h) => ST.isHostBlocked(h, blockedList))) {
        throw new ApiError("BLOCKED", "このサイトは「外部APIに送信しないサイト」に登録されているため送信しませんでした。", { fatal: true });
      }
      if (!ST.hasConsent(current, providerId)) {
        throw new ApiError("CONSENT", `${label} への送信に同意していないため送信しませんでした。`, { fatal: true });
      }
      const key = ST.apiKeyFor(current, providerId);
      if (!key) throw new ApiError("NO_KEY", `${label} の APIキーが設定されていません。`, { fatal: true });
      if (!(await ST.hasPermission(providerId, current))) {
        throw new ApiError(
          "PERMISSION_REQUIRED",
          `${label} の API への通信が Chrome で許可されていないため送信しませんでした。ポップアップの「許可して翻訳」から許可してください。`,
          { fatal: true }
        );
      }
      return key;
    };
    req.apiKey = await checkAccess(settings);

    // 各外部リクエストの送信直前に同意・除外サイト・APIキー・権限・上限を再確認し、その試行分の文字数を予約・記録する
    req.beforeAttempt = async (attemptChars) => {
      const latest = await ST.load();
      const apiKey = await checkAccess(latest);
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
            await SJT_USAGE.record({ engine: providerId, chars: attemptChars, apiCalls, usage, billedChars });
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
  }

  const controller = trackInflight(tabId, sender.frameId);
  try {
    const result = await translateWithCache({
      texts,
      hints,
      namespace: meta.cacheable ? provider.cacheNamespace(req) : null,
      readCache: meta.cacheable && useCache,
      writeCache: meta.cacheable && useCache && !incognito, // シークレットウィンドウの翻訳はディスクに残さない
      accept: format === "markup" ? markupTagsMatch : undefined,
      cacheIdentical: meta.external,
      fetcher: (missedTexts, missedHints) => provider.translate({ ...req, texts: missedTexts, hints: missedHints, signal: controller.signal })
    });
    if (!meta.external && result.sentChars > 0) SJT_USAGE.recordLocal(result.sentChars);
    delete result.sentChars;
    return result;
  } finally {
    untrackInflight(controller);
  }
}

// content script が翻訳を始めるときの実行計画（プロバイダーの段の並び。APIキーなどは含めない）
async function handlePlanProviders(msg, sender) {
  const engine = ST.normalizeEngine(msg.engine);
  const style = has(C.STYLES, msg.style) ? msg.style : "standard";
  const customPrompt = typeof msg.customPrompt === "string" ? msg.customPrompt.trim().slice(0, C.LIMITS.maxCustomPromptChars) : "";
  const plan = await SJT_CAPS.planFor({
    engine,
    style,
    customPrompt,
    pageLang: baseLang(msg.pageLang),
    sample: typeof msg.sample === "string" ? msg.sample.slice(0, 2000) : "",
    urls: [sender.tab && sender.tab.url, sender.url]
  });
  return { plan };
}

async function handleGetCapabilities(msg) {
  const capabilities = await SJT_CAPS.getCapabilities({
    sourceLang: typeof msg.sourceLang === "string" ? msg.sourceLang : "",
    sample: typeof msg.sample === "string" ? msg.sample.slice(0, 2000) : "",
    pageLang: baseLang(msg.pageLang),
    url: typeof msg.url === "string" ? msg.url : ""
  });
  return { capabilities };
}

// 原文に戻した・中止したフレームの推論を打ち切り、どのタブも使っていなければ内蔵AI のセッションを解放する
// （拡張機能のページから tabId を指定した場合は、そのタブのすべてのフレームを対象にする）
async function handleDisposeLocalAi(msg, sender) {
  if (sender.tab && typeof sender.tab.id === "number") abortInflight(sender.tab.id, sender.frameId);
  else if (typeof msg.tabId === "number") abortInflight(msg.tabId);
  if (msg.releaseSessions !== false && inflight.size === 0) SJT_PROVIDERS.disposeAll();
  return {};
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
    /* キャッシュの統計が取れなくても利用状況は返す */
  }
  return { usage, cache };
}

function isFromOwnContentScript(sender) {
  return sender.id === chrome.runtime.id && Boolean(sender.tab);
}

function isFromOwnExtensionPage(sender) {
  return sender.id === chrome.runtime.id && String(sender.url || "").startsWith(chrome.runtime.getURL(""));
}

function isFromOwnExtension(sender) {
  return isFromOwnContentScript(sender) || isFromOwnExtensionPage(sender);
}

chrome.tabs?.onRemoved?.addListener?.((tabId) => {
  SJT_USAGE.resetAuto(tabId);
  abortInflight(tabId);
});

const HANDLERS = {
  TRANSLATE_BATCH: { allow: isFromOwnContentScript, run: handleTranslateBatch },
  PLAN_PROVIDERS: { allow: isFromOwnContentScript, run: handlePlanProviders },
  GET_CAPABILITIES: { allow: isFromOwnExtensionPage, run: handleGetCapabilities },
  DISPOSE_LOCAL_AI: { allow: isFromOwnExtension, run: handleDisposeLocalAi },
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

// --- 外部 API の通信権限（optional_host_permissions）---

// ポップアップで「同意して翻訳」を押した後、権限の確認ダイアログでポップアップが閉じても、許可されたら同意を保存する
async function completePendingConsent() {
  const data = await chrome.storage.session.get(C.PENDING_CONSENT_KEY);
  const pending = data[C.PENDING_CONSENT_KEY];
  if (!pending || typeof pending !== "object") return;
  if (Date.now() - Number(pending.at || 0) > 5 * 60 * 1000 || (pending.engine !== "gemini" && pending.engine !== "deepl")) {
    await chrome.storage.session.remove(C.PENDING_CONSENT_KEY);
    return;
  }
  const settings = await ST.load();
  const validOrigins = ST.allOrigins(pending.engine);
  const pendingOrigins =
    Array.isArray(pending.origins) && pending.origins.length > 0 && pending.origins.every((o) => typeof o === "string" && validOrigins.includes(o))
      ? pending.origins
      : null;
  const hasPerm =
    (await ST.hasPermission(pending.engine, settings)) ||
    (pendingOrigins ? Boolean(chrome.permissions && (await chrome.permissions.contains({ origins: pendingOrigins }))) : false);
  if (!hasPerm) return;
  if (!ST.hasConsent(settings, pending.engine)) {
    await chrome.storage.local.set({ externalConsent: { ...settings.externalConsent, [pending.engine]: Number(pending.at) || Date.now() } });
  }
  await chrome.storage.session.remove(C.PENDING_CONSENT_KEY);
}

chrome.permissions?.onAdded?.addListener?.(() => {
  completePendingConsent().catch((err) => console.warn("[SJT] pending consent failed:", err));
});

// --- キーボードショートカット（翻訳 ⇔ 原文に戻す・訳の表示切り替え）---

const BADGE_COLORS = { "!": "#d93025", DL: "#1967d2" };

function setBadge(tabId, text, title) {
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLORS[text] || "#1a73e8" }).catch(() => {});
  chrome.action.setTitle({ tabId, title: title || "Simple JP Translator" }).catch(() => {});
}

const ACTIVE_STATES = new Set(["translating", "translated", "partial", "paused"]);
const togglingTabs = new Set();

function shortcutErrorBadge(tabId, code, message) {
  if (code === "MODEL_DOWNLOAD_REQUIRED") {
    setBadge(
      tabId,
      "DL",
      "Chrome内蔵AIの言語モデルの取得が必要です。ツールバーの拡張機能アイコンからポップアップを開き「翻訳する」を押してください。"
    );
    return;
  }
  if (code === "CONSENT_REQUIRED" || code === "PERMISSION_REQUIRED") {
    setBadge(tabId, "!", "外部APIへの送信に同意・許可が必要です。拡張機能のアイコンからポップアップを開いて翻訳してください。");
    return;
  }
  setBadge(tabId, "!", "翻訳できませんでした: " + message);
}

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
      else shortcutErrorBadge(tabId, result.code, result.error);
    } catch (err) {
      shortcutErrorBadge(tabId, err && err.code, String((err && err.message) || err));
    }
  } finally {
    togglingTabs.delete(tabId);
  }
}

// 対訳の訳文だけを隠す／表示する（再翻訳しない）
async function toggleBilingualVisibility(tabId) {
  const res = await SJT_FLOW.toggleBilingualVisibility(tabId);
  if (res && res.ok && res.count > 0) {
    setBadge(tabId, "", res.visible ? "訳文を表示しています" : "訳文を隠しています（もう一度押すと表示）");
  } else if (res && res.ok) {
    setBadge(tabId, "", "このページには対訳の訳文がありません");
  } else {
    setBadge(tabId, "!", "訳文の表示を切り替えられませんでした: " + ((res && res.error) || "不明なエラー"));
  }
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (!tab || typeof tab.id !== "number") return;
  if (command === "toggle-translation") {
    toggleTranslation(tab.id).catch((err) => setBadge(tab.id, "!", String((err && err.message) || err)));
  } else if (command === "toggle-bilingual-visibility") {
    toggleBilingualVisibility(tab.id).catch((err) => setBadge(tab.id, "!", String((err && err.message) || err)));
  }
});
