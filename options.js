// 設定ページ: 翻訳の設定・APIキー・外部送信の同意と通信の許可・送信の制限・利用状況（変更は自動で保存する: B-17）
(function () {
  "use strict";
  const C = SJT_CONFIG;
  const ST = SJT_SETTINGS;
  const UI = SJT_UI;
  const $ = UI.$;
  const fmt = UI.fmt;

  const SELECTS = ["displayMode", "bilingualStyle", "engine", "sourceLang", "geminiStyle"];
  const TEXTS = ["geminiCustomPrompt", "geminiApiKey", "geminiModel", "deeplApiKey", "dailyCharLimit", "blockedSites", "customSkipTerms"];
  const CHECKS = ["autoWatch", "lazyTranslate", "useCache"];

  const els = {};
  for (const id of [...SELECTS, ...TEXTS, ...CHECKS]) els[id] = $(id);
  const status = $("status");
  let promptDownload = null;
  let lastCaps = null;
  let consentRenderSeq = 0;

  function setStatus(text, { error = false } = {}) {
    status.textContent = text;
    status.classList.toggle("error", error);
  }

  function updateBlockedSitesValidation(text) {
    const { invalid } = ST.parseSiteListWithInvalid(text);
    const hasInvalid = invalid.length > 0;
    els.blockedSites.setAttribute("aria-invalid", hasInvalid ? "true" : "false");
    const err = $("blockedSitesError");
    err.classList.toggle("hidden", !hasInvalid);
    err.textContent = hasInvalid ? "無効なホスト名の行は無視されます: " + invalid.slice(0, 3).join(", ") + (invalid.length > 3 ? " 他" : "") : "";
  }

  // 保存前の補正（B-17: 入力途中の空欄や不正なモデル名を保存しない）
  function normalize(raw, latest) {
    if (String(raw.dailyCharLimit).trim() === "") raw.dailyCharLimit = latest.dailyCharLimit; // 空欄を「無制限」として保存しない
    const modelText = String(raw.geminiModel).trim();
    const modelValid = !modelText || ST.isValidModel(modelText);
    els.geminiModel.setAttribute("aria-invalid", modelValid ? "false" : "true");
    $("geminiModelError").classList.toggle("hidden", modelValid);
    if (!modelText) raw.geminiModel = C.DEFAULT_GEMINI_MODEL;
    else if (!modelValid) raw.geminiModel = latest.geminiModel;
    updateBlockedSitesValidation(raw.blockedSites);
  }

  const form = UI.createSettingsForm({
    fields: [
      ...SELECTS.map((key) => ({ key, el: els[key], kind: "select" })),
      ...TEXTS.map((key) => ({ key, el: els[key], kind: "text" })),
      ...CHECKS.map((key) => ({ key, el: els[key], kind: "check" }))
    ],
    normalize,
    onError: (err) => setStatus(UI.MSG.saveFailed + String((err && err.message) || err), { error: true }),
    onSaved: () => renderConsentState(),
    onExternalChange: () => {
      updateHints();
      renderConsentState();
    }
  });

  function buildOptions() {
    $("version").textContent = "v" + chrome.runtime.getManifest().version;
    UI.fillSelect(els.displayMode, Object.entries(C.DISPLAY_MODES).map(([k, v]) => [k, v.option]));
    UI.fillSelect(els.bilingualStyle, Object.entries(C.BILINGUAL_STYLES).map(([k, v]) => [k, v.option]));
    UI.fillSelect(els.engine, Object.entries(C.ENGINES).map(([k, v]) => [k, v.option]));
    UI.fillSelect(els.sourceLang, Object.entries(C.SOURCE_LANGS));
    UI.fillSelect(els.geminiStyle, Object.entries(C.STYLES).map(([k, v]) => [k, v.option]));
    const list = $("geminiModels");
    for (const model of C.GEMINI_MODEL_SUGGESTIONS) {
      const opt = document.createElement("option");
      opt.value = model;
      list.appendChild(opt);
    }
    els.geminiModel.placeholder = C.DEFAULT_GEMINI_MODEL;
  }

  function updateHints() {
    const hints = {
      auto: "Chrome内蔵AI（端末内・無料）を優先し、使えない部分だけ送信に同意済みの Gemini / DeepL を使います。",
      builtin: "翻訳は端末内で行い、ページの文章を外部に送信しません。",
      gemini: "表示中の文章を Google の Gemini API に送信して翻訳します。",
      deepl: "表示中の文章を DeepL の API に送信して翻訳します（翻訳スタイル・追加指示は使われません）。"
    };
    $("engineHint").textContent = hints[els.engine.value] || "";
  }

  // --- 外部送信の同意と通信の許可 ---

  async function renderConsentState() {
    const s = form.readCurrent() || form.settings;
    if (!s) return;
    const seq = ++consentRenderSeq;
    let perms = { gemini: false, deepl: false };
    try {
      perms = await ST.permissionStatus(s);
    } catch {
      /* 確認できない場合は未許可として表示する */
    }
    if (seq !== consentRenderSeq) return;
    const current = form.readCurrent() || s;
    for (const engine of ["gemini", "deepl"]) {
      const hasKey = Boolean(ST.apiKeyFor(current, engine));
      const at = current.externalConsent[engine];
      const lines = [
        `APIキー: ${hasKey ? "設定済み" : "未設定"}`,
        `送信への同意: ${at ? "同意済み（" + new Date(at).toLocaleDateString("ja-JP") + "）" : "未同意"}`,
        `Chrome での通信の許可: ${hasKey ? (perms[engine] ? "許可済み" : "未許可") : "—"}`
      ];
      $(engine + "State").textContent = lines.join("\n");
      const cap = engine === "gemini" ? "Gemini" : "Deepl";
      $("consent" + cap).disabled = !hasKey || (Boolean(at) && perms[engine]);
      $("revoke" + cap).disabled = !at && !perms[engine];
    }
  }

  function consentClick(engine) {
    const s = form.readCurrent();
    if (!s || !ST.apiKeyFor(s, engine)) return;
    const label = C.PROVIDERS[engine].label;
    const service = C.PROVIDERS[engine].service;
    // 通信の許可はクリックの直後に求める（await を挟まない）
    const pending = UI.requestConsent(engine, s);
    const saving = form.saveNow();
    pending.then(
      async ({ granted }) => {
        await saving;
        if (granted) {
          const latest = form.settings || s;
          form.setLocal({ externalConsent: { ...latest.externalConsent, [engine]: Date.now() } });
          setStatus(`${label} への送信に同意しました。翻訳のときに表示中の文章を ${service} に送信します。`);
        } else {
          setStatus(UI.MSG.permissionDenied, { error: true });
        }
        renderConsentState();
      },
      (err) => setStatus(UI.MSG.saveFailed + String((err && err.message) || err), { error: true })
    );
  }

  async function revokeClick(engine) {
    try {
      await UI.revokeConsent(engine);
      const latest = form.settings;
      if (latest) form.setLocal({ externalConsent: { ...latest.externalConsent, [engine]: 0 } });
      setStatus(`${C.PROVIDERS[engine].label} への送信の同意を取り消し、通信の許可も返却しました。`);
    } catch (err) {
      setStatus(UI.MSG.saveFailed + String((err && err.message) || err), { error: true });
    }
    renderConsentState();
  }

  // --- Chrome内蔵AI の状態と Gemini Nano の取得 ---

  async function renderLocalState() {
    const box = $("localState");
    let caps;
    try {
      caps = await UI.getCapabilities({});
      lastCaps = caps;
    } catch (err) {
      box.textContent = "Chrome内蔵AIの状態を確認できませんでした（" + String((err && err.message) || err) + "）。";
      return;
    }
    const pair = UI.pairName(caps.detectedSourceLang, caps.targetLang);
    const lines = [
      `翻訳（${pair}）: ${UI.MSG.translatorStatus[caps.translator.status] || caps.translator.status}`,
      `文脈重視（Gemini Nano）: ${UI.MSG.nanoStatus[caps.promptAi.status] || caps.promptAi.status}`,
      `言語の判定: ${UI.MSG.translatorStatus[caps.languageDetector.status] || caps.languageDetector.status}`
    ];
    const reason = UI.translatorReason(caps);
    if (reason) lines.push(reason);
    if (caps.chromeMajor) lines.push(`Chrome のバージョン: ${caps.chromeMajor}`);
    box.textContent = lines.join("\n");
    const canDownload = caps.promptAi.status === "downloadable" || caps.promptAi.status === "downloading";
    $("downloadPromptBtn").classList.toggle("hidden", !canDownload || Boolean(promptDownload));
  }

  function showPromptProgress(ratio) {
    const pct = Math.round(ratio * 100);
    $("promptProgress").value = pct;
    $("promptPct").textContent = pct + "%";
  }

  async function downloadPrompt() {
    if (promptDownload) return;
    const controller = new AbortController();
    promptDownload = controller;
    showPromptProgress(0);
    $("promptDownloadRow").classList.remove("hidden");
    $("downloadPromptBtn").classList.add("hidden");
    setStatus("Gemini Nano（端末内AI）のモデルをダウンロードしています…");
    // クリックの直後に取得を始める（ユーザー操作が必要）
    let promise;
    try {
      promise = UI.downloadPromptModel({
        targetLanguage: form.settings ? form.settings.targetLang : C.DEFAULT_TARGET_LANG,
        minimal: Boolean(lastCaps && lastCaps.promptAi && lastCaps.promptAi.minimal),
        signal: controller.signal,
        onProgress: showPromptProgress
      });
    } catch (err) {
      promise = Promise.reject(err);
    }
    try {
      await promise;
      setStatus("Gemini Nano を取得しました。文脈重視の翻訳を端末内で使えます。");
    } catch (err) {
      if (controller.signal.aborted || (err && err.name === "AbortError")) setStatus("ダウンロードを中止しました。");
      else setStatus(UI.describeDownloadError(err), { error: true });
    } finally {
      promptDownload = null;
      $("promptDownloadRow").classList.add("hidden");
      renderLocalState();
    }
  }

  // --- 利用状況・キャッシュ ---

  async function refreshUsage() {
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: "GET_USAGE" });
    } catch {
      res = null;
    }
    const box = $("usageStats");
    if (!res || !res.ok) {
      box.textContent = "利用状況を取得できませんでした。";
      return;
    }
    const t = res.usage.today;
    const m = res.usage.thisMonth;
    const limit = form.settings ? form.settings.dailyCharLimit : 0;
    const lines = [
      `今日（外部API）: ${fmt(t.chars)} 文字${limit ? ` / 上限 ${fmt(limit)}` : ""}・${fmt(t.requests)} 回`,
      `今月（外部API）: ${fmt(m.chars)} 文字・${fmt(m.requests)} 回`,
      `今月の内訳: Gemini 入力 ${fmt(m.geminiInputTokens)}・出力 ${fmt(m.geminiOutputTokens)}・思考 ${fmt(m.geminiThoughtTokens)} トークン / DeepL 課金 ${fmt(m.deeplBilledChars)} 文字`
    ];
    if (m.localChars) lines.push(`今月の Chrome内蔵AI: ${fmt(m.localChars)} 文字（端末内で処理・送信なし）`);
    if (res.cache) lines.push(`キャッシュ: ${fmt(res.cache.count)} 件（${(res.cache.bytes / 1024 / 1024).toFixed(1)} MB）`);
    box.textContent = lines.join("\n");
  }

  async function clearCache() {
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: "CLEAR_CACHE" });
    } catch (err) {
      res = { ok: false, error: String((err && err.message) || err) };
    }
    if (res && res.ok) setStatus("翻訳キャッシュをクリアしました。");
    else setStatus("キャッシュのクリアに失敗しました: " + ((res && res.error) || "不明なエラー"), { error: true });
    refreshUsage();
  }

  // options.html#byok などで開かれたら、その欄にフォーカスする（ポップアップの「APIキーを設定」から）
  function focusFromHash({ force = false } = {}) {
    const target = { byok: "geminiApiKey", gemini: "geminiApiKey", deepl: "deeplApiKey" }[location.hash.slice(1)];
    if (!target) return;
    const el = els[target];
    const active = document.activeElement;
    if (!force && active && active !== document.body && active !== document.documentElement && active !== el) return;
    el.scrollIntoView({ block: "center" });
    el.focus();
  }

  // Blink のフラグメント移動（<section id="byok"> 等）によるフォーカスリセット後にもフォーカスし直す
  function scheduleFocusFromHash() {
    focusFromHash();
    if (document.readyState !== "complete") {
      window.addEventListener("load", () => setTimeout(() => focusFromHash(), 0), { once: true });
    } else {
      setTimeout(() => focusFromHash(), 0);
    }
  }

  function bindEvents() {
    form.bind({
      onInput: (key) => {
        if (key === "geminiApiKey" || key === "deeplApiKey") renderConsentState();
      },
      onChange: (key) => {
        if (key === "engine") updateHints();
        if (key === "geminiApiKey" || key === "deeplApiKey") renderConsentState();
      }
    });
    $("consentGemini").addEventListener("click", () => consentClick("gemini"));
    $("consentDeepl").addEventListener("click", () => consentClick("deepl"));
    $("revokeGemini").addEventListener("click", () => revokeClick("gemini"));
    $("revokeDeepl").addEventListener("click", () => revokeClick("deepl"));
    $("downloadPromptBtn").addEventListener("click", downloadPrompt);
    $("promptCancel").addEventListener("click", () => promptDownload && promptDownload.abort());
    $("clearCacheBtn").addEventListener("click", clearCache);
    $("privacyLink").addEventListener("click", () => chrome.tabs.create({ url: C.PRIVACY_POLICY_URL }));
    $("shortcutsLink").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));
    window.addEventListener("hashchange", () => focusFromHash({ force: true }));
    if (chrome.permissions && chrome.permissions.onAdded) {
      chrome.permissions.onAdded.addListener(() => renderConsentState());
      chrome.permissions.onRemoved.addListener(() => renderConsentState());
    }
  }

  buildOptions();
  bindEvents();
  form
    .load()
    .then((s) => {
      $("optionsForm").disabled = false;
      updateHints();
      updateBlockedSitesValidation(s.blockedSites);
      renderConsentState();
      renderLocalState();
      refreshUsage();
      scheduleFocusFromHash();
    })
    .catch((err) => setStatus("設定を読み込めませんでした: " + String((err && err.message) || err), { error: true }));
})();
