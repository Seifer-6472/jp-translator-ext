const displayModeEl = document.getElementById("displayMode");
const engineEl = document.getElementById("engine");
const sourceLangEl = document.getElementById("sourceLang");
const geminiStyleEl = document.getElementById("geminiStyle");
const geminiCustomPromptEl = document.getElementById("geminiCustomPrompt");
const geminiApiKeyEl = document.getElementById("geminiApiKey");
const geminiModelEl = document.getElementById("geminiModel");
const deeplApiKeyEl = document.getElementById("deeplApiKey");
const autoWatchEl = document.getElementById("autoWatch");
const useCacheEl = document.getElementById("useCache");
const statusEl = document.getElementById("status");

const builtinGroup = document.getElementById("builtinGroup");
const geminiGroup = document.getElementById("geminiGroup");
const deeplGroup = document.getElementById("deeplGroup");

function updateVisibility() {
  const mode = engineEl.value;
  builtinGroup.classList.toggle("hidden", mode !== "auto" && mode !== "builtin");
  geminiGroup.classList.toggle("hidden", mode !== "auto" && mode !== "gemini");
  deeplGroup.classList.toggle("hidden", mode !== "auto" && mode !== "deepl");
}

chrome.storage.local.get(
  [
    "displayMode",
    "engine",
    "sourceLang",
    "geminiStyle",
    "geminiCustomPrompt",
    "geminiApiKey",
    "geminiModel",
    "deeplApiKey",
    "apiKey",
    "autoWatch",
    "useCache"
  ],
  (data) => {
    displayModeEl.value = data.displayMode || "bilingual";
    if (data.engine) engineEl.value = data.engine;
    if (data.sourceLang) sourceLangEl.value = data.sourceLang;
    if (data.geminiStyle) geminiStyleEl.value = data.geminiStyle;
    if (data.geminiCustomPrompt) geminiCustomPromptEl.value = data.geminiCustomPrompt;
    if (data.geminiApiKey) geminiApiKeyEl.value = data.geminiApiKey;
    geminiModelEl.value = data.geminiModel || "gemini-3.5-flash-lite";
    deeplApiKeyEl.value = data.deeplApiKey || data.apiKey || "";
    autoWatchEl.checked = data.autoWatch !== false;
    useCacheEl.checked = data.useCache !== false;
    updateVisibility();
  }
);

function saveSettings() {
  chrome.storage.local.set({
    displayMode: displayModeEl.value,
    engine: engineEl.value,
    sourceLang: sourceLangEl.value,
    geminiStyle: geminiStyleEl.value,
    geminiCustomPrompt: geminiCustomPromptEl.value,
    geminiApiKey: geminiApiKeyEl.value,
    geminiModel: geminiModelEl.value.trim() || "gemini-3.5-flash-lite",
    deeplApiKey: deeplApiKeyEl.value,
    autoWatch: autoWatchEl.checked,
    useCache: useCacheEl.checked
  });
}

engineEl.addEventListener("change", () => {
  updateVisibility();
  saveSettings();
});

[
  displayModeEl,
  sourceLangEl,
  geminiStyleEl,
  geminiCustomPromptEl,
  geminiApiKeyEl,
  geminiModelEl,
  deeplApiKeyEl,
  autoWatchEl,
  useCacheEl
].forEach((el) => {
  el.addEventListener("change", saveSettings);
});

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

document.getElementById("translateBtn").addEventListener("click", async () => {
  saveSettings();
  statusEl.textContent = "翻訳しています…";

  try {
    const tab = await getActiveTab();
    const res = await chrome.tabs.sendMessage(tab.id, {
      type: "TRANSLATE_PAGE",
      displayMode: displayModeEl.value,
      engine: engineEl.value,
      sourceLang: sourceLangEl.value,
      geminiStyle: geminiStyleEl.value,
      geminiCustomPrompt: geminiCustomPromptEl.value,
      geminiApiKey: geminiApiKeyEl.value,
      geminiModel: geminiModelEl.value.trim() || "gemini-3.5-flash-lite",
      deeplApiKey: deeplApiKeyEl.value,
      autoWatch: autoWatchEl.checked,
      useCache: useCacheEl.checked
    });

    if (res?.ok) {
      const lines = [`完了（${res.usedEngine} / ${res.count}箇所）`];
      if (res.usage && (res.usage.inputTokens > 0 || res.usage.outputTokens > 0)) {
        const thoughtNote = res.usage.thoughtTokens ? `・思考${res.usage.thoughtTokens}` : "";
        lines.push(
          `API ${res.apiCalls}回 / 入力${res.usage.inputTokens}・出力${res.usage.outputTokens}${thoughtNote}トークン`
        );
      }
      if (res.cacheHits > 0) {
        lines.push(`キャッシュ再利用: ${res.cacheHits}件`);
      }
      statusEl.textContent = lines.join("\n");
    } else {
      statusEl.textContent = `エラー: ${res?.error || "翻訳できませんでした"}`;
    }
  } catch {
    statusEl.textContent = "ページを再読み込みしてからもう一度お試しください。";
  }
});

document.getElementById("restoreBtn").addEventListener("click", async () => {
  try {
    const tab = await getActiveTab();
    await chrome.tabs.sendMessage(tab.id, { type: "RESTORE_PAGE" });
    statusEl.textContent = "原文に戻しました（動的監視も停止しました）。";
  } catch {
    statusEl.textContent = "原文に戻せませんでした。";
  }
});

document.getElementById("clearCacheBtn").addEventListener("click", async () => {
  try {
    await chrome.runtime.sendMessage({ type: "CLEAR_CACHE" });
    statusEl.textContent = "翻訳キャッシュをクリアしました。";
  } catch {
    statusEl.textContent = "キャッシュのクリアに失敗しました。";
  }
});