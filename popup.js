// ポップアップ: 設定の編集・翻訳の開始/中止/復元・外部送信の同意・利用状況の表示
(function () {
  "use strict";
  const C = SJT_CONFIG;
  const ST = SJT_SETTINGS;
  const FLOW = SJT_FLOW;

  const $ = (id) => document.getElementById(id);
  const els = {
    form: $("settingsForm"),
    advancedForm: $("advancedForm"),
    displayMode: $("displayMode"),
    engine: $("engine"),
    engineHint: $("engineHint"),
    sourceLang: $("sourceLang"),
    geminiStyle: $("geminiStyle"),
    geminiCustomPrompt: $("geminiCustomPrompt"),
    geminiApiKey: $("geminiApiKey"),
    geminiModel: $("geminiModel"),
    geminiModelError: $("geminiModelError"),
    deeplApiKey: $("deeplApiKey"),
    autoWatch: $("autoWatch"),
    lazyTranslate: $("lazyTranslate"),
    useCache: $("useCache"),
    dailyCharLimit: $("dailyCharLimit"),
    blockedSites: $("blockedSites"),
    blockedSitesError: $("blockedSitesError"),
    customSkipTerms: $("customSkipTerms"),
    translateBtn: $("translateBtn"),
    restoreBtn: $("restoreBtn"),
    status: $("status"),
    consentPanel: $("consentPanel"),
    consentTitle: $("consentTitle"),
    consentBody: $("consentBody"),
    consentAccept: $("consentAccept"),
    consentCancel: $("consentCancel"),
    consentState: $("consentState"),
    usageStats: $("usageStats"),
    builtinGroup: $("builtinGroup"),
    geminiGroup: $("geminiGroup"),
    deeplGroup: $("deeplGroup")
  };

  const TEXT_FIELDS = ["geminiCustomPrompt", "geminiApiKey", "geminiModel", "deeplApiKey", "dailyCharLimit", "blockedSites", "customSkipTerms"];
  const SELECT_FIELDS = ["displayMode", "engine", "sourceLang", "geminiStyle"];
  const CHECK_FIELDS = ["autoWatch", "lazyTranslate", "useCache"];
  const BUSY_STATES = new Set(["translating"]);

  let settings = null; // 読み込み完了までは null（B-17: 読み込み前の操作で空の値を保存しない）
  let saveTimer = null;
  let busy = false;
  let attachedRun = false;
  let runSeq = 0;
  let currentTabId = null;
  let statusPort = null;
  let pendingConsentEngine = null;

  const fmt = (n) => Number(n || 0).toLocaleString("ja-JP");

  // --- 表示 ---

  function fillSelect(select, entries) {
    select.textContent = "";
    for (const [value, text] of entries) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = text;
      select.appendChild(opt);
    }
  }

  function buildOptions() {
    $("version").textContent = "v" + chrome.runtime.getManifest().version;
    fillSelect(els.displayMode, Object.entries(C.DISPLAY_MODES).map(([k, v]) => [k, v.option]));
    fillSelect(els.engine, Object.entries(C.ENGINES).map(([k, v]) => [k, v.option]));
    fillSelect(els.sourceLang, Object.entries(C.SOURCE_LANGS));
    fillSelect(els.geminiStyle, Object.entries(C.STYLES).map(([k, v]) => [k, v.option]));
    const list = $("geminiModels");
    for (const model of C.GEMINI_MODEL_SUGGESTIONS) {
      const opt = document.createElement("option");
      opt.value = model;
      list.appendChild(opt);
    }
    els.geminiModel.placeholder = C.DEFAULT_GEMINI_MODEL;
  }

  function setStatus(text, { error = false } = {}) {
    els.status.textContent = text;
    els.status.classList.toggle("error", error);
  }

  function updateVisibility() {
    const engine = els.engine.value;
    els.builtinGroup.classList.toggle("hidden", engine !== "auto" && engine !== "builtin");
    els.geminiGroup.classList.toggle("hidden", engine !== "auto" && engine !== "gemini");
    els.deeplGroup.classList.toggle("hidden", engine !== "auto" && engine !== "deepl");
    const hints = {
      auto: "Chrome内蔵AI（端末内）を優先し、使えない場合は送信に同意済みの Gemini / DeepL を使います。",
      builtin: "翻訳は端末内で行い、ページの文章を外部に送信しません。",
      gemini: "表示中の文章を Google の Gemini API に送信して翻訳します。",
      deepl: "表示中の文章を DeepL の API に送信して翻訳します。"
    };
    els.engineHint.textContent = hints[engine] || "";
  }

  function renderConsentState() {
    if (!settings) return;
    const lines = ["gemini", "deepl"].map((e) => {
      const at = settings.externalConsent[e];
      return `${C.ENGINES[e].label}: ${at ? "同意済み（" + new Date(at).toLocaleDateString("ja-JP") + "）" : "未同意"}`;
    });
    els.consentState.textContent = lines.join("\n");
    $("revokeGemini").disabled = !settings.externalConsent.gemini;
    $("revokeDeepl").disabled = !settings.externalConsent.deepl;
  }

  function setBusy(value) {
    busy = value;
    els.translateBtn.textContent = value ? "中止" : "翻訳する";
    els.translateBtn.setAttribute("aria-label", value ? "翻訳を中止" : "翻訳する");
    els.status.setAttribute("aria-busy", value ? "true" : "false");
    document.body.setAttribute("aria-busy", value ? "true" : "false");
  }

  function describeResult(res) {
    if (res.empty && !res.count && !res.deferred) {
      return "翻訳する文章が見つかりませんでした（日本語のページ、または翻訳しない設定の部分だけです）。";
    }
    const lines = [`完了（${res.usedEngine} / ${fmt(res.count)}箇所）`];
    const u = res.usage || {};
    if (u.inputTokens || u.outputTokens) {
      const thought = u.thoughtTokens ? `・思考 ${fmt(u.thoughtTokens)}` : "";
      lines.push(`API ${fmt(res.apiCalls)}回 / 入力 ${fmt(u.inputTokens)}・出力 ${fmt(u.outputTokens)}${thought} トークン`);
    } else if (res.apiCalls) {
      lines.push(`API ${fmt(res.apiCalls)}回`);
    }
    if (res.billedChars) lines.push(`DeepL 課金文字数: ${fmt(res.billedChars)}`);
    if (res.cacheHits) lines.push(`キャッシュ再利用: ${fmt(res.cacheHits)}件`);
    if (res.warning) lines.push("注意: " + res.warning);
    for (const note of res.notes || []) lines.push("・" + note);
    return lines.join("\n");
  }

  function describeStatus(s) {
    if (!s || !s.state || s.state === "idle") return "";
    if (s.state === "translating") {
      const p = s.progress;
      return p && p.total ? `翻訳しています… ${fmt(p.done)} / ${fmt(p.total)}` : "翻訳しています…";
    }
    if (s.state === "error") return s.error ? "エラー: " + s.error : "";
    const head = { translated: "翻訳済み", partial: "翻訳済み（一部未完了）", paused: "翻訳済み（自動翻訳は停止中）" }[s.state] || "";
    const lines = [`${head}（${s.usedEngine} / ${fmt(s.count)}箇所）`];
    if (s.deferred) lines.push(`未翻訳で待機中: ${fmt(s.deferred)}箇所（スクロールで翻訳）`);
    if (s.warning) lines.push("注意: " + s.warning);
    for (const note of s.notes || []) lines.push("・" + note);
    return lines.join("\n");
  }

  // --- 設定の保存（change で即時、input はデバウンスして保存: B-17）---

  function readForm() {
    const raw = {};
    for (const k of SELECT_FIELDS) raw[k] = els[k].value;
    for (const k of CHECK_FIELDS) raw[k] = els[k].checked;
    for (const k of TEXT_FIELDS) raw[k] = els[k].value;
    return raw;
  }

  function updateBlockedSitesValidation(text) {
    const { invalid } = ST.parseSiteListWithInvalid(text);
    const hasInvalid = invalid.length > 0;
    els.blockedSites.setAttribute("aria-invalid", hasInvalid ? "true" : "false");
    els.blockedSitesError.classList.toggle("hidden", !hasInvalid);
    els.blockedSitesError.textContent = hasInvalid
      ? "無効なホスト名の行は無視されます: " + invalid.slice(0, 3).join(", ") + (invalid.length > 3 ? " 他" : "")
      : "";
  }

  async function saveNow() {
    if (!settings) return { ok: false, error: new Error("設定を読み込み中です。") };
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const raw = readForm();
    if (String(raw.dailyCharLimit).trim() === "") raw.dailyCharLimit = settings.dailyCharLimit; // 入力途中の空欄を「無制限」として保存しない
    const modelText = raw.geminiModel.trim();
    const modelValid = !modelText || ST.isValidModel(modelText);
    els.geminiModel.setAttribute("aria-invalid", modelValid ? "false" : "true");
    els.geminiModelError.classList.toggle("hidden", modelValid);
    if (!modelText) raw.geminiModel = C.DEFAULT_GEMINI_MODEL;
    else if (!modelValid) raw.geminiModel = settings.geminiModel; // 不正なモデル名は保存しない
    updateBlockedSitesValidation(raw.blockedSites);

    const next = ST.sanitize({ ...settings, ...raw, externalConsent: settings.externalConsent });
    const toSave = {};
    for (const k of ST.KEYS) if (k !== "externalConsent") toSave[k] = next[k];
    try {
      await chrome.storage.local.set(toSave);
      settings = next;
      return { ok: true };
    } catch (err) {
      const msg = String((err && err.message) || err);
      setStatus("設定を保存できませんでした: " + msg, { error: true });
      return { ok: false, error: err };
    }
  }

  function scheduleSave() {
    if (!settings) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 300);
  }

  async function saveConsent(engine, value) {
    settings = ST.sanitize({ ...settings, externalConsent: { ...settings.externalConsent, [engine]: value } });
    await chrome.storage.local.set({ externalConsent: settings.externalConsent });
    renderConsentState();
  }

  async function loadSettings() {
    settings = await ST.load();
    for (const k of SELECT_FIELDS) els[k].value = settings[k];
    for (const k of CHECK_FIELDS) els[k].checked = settings[k];
    for (const k of TEXT_FIELDS) els[k].value = String(settings[k]);
    updateVisibility();
    updateBlockedSitesValidation(settings.blockedSites);
    renderConsentState();
    els.form.disabled = false;
    els.advancedForm.disabled = false;
    els.translateBtn.disabled = false;
    els.restoreBtn.disabled = false;
  }

  // --- 対象タブ ---

  async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== "number") throw new FLOW.FlowError("TAB_GONE", "対象のタブが見つかりませんでした。");
    return tab;
  }

  function connectStatus(tabId) {
    disconnectStatus();
    try {
      statusPort = chrome.tabs.connect(tabId, { name: C.STATUS_PORT_NAME, frameId: 0 });
    } catch {
      statusPort = null;
      return;
    }
    statusPort.onMessage.addListener((msg) => {
      if (!msg || msg.type !== "status") return;
      const s = msg.status;
      // 翻訳中は進み具合を、接続中の他操作の完了や自動翻訳の停止はそのまま表示する（CR-17）
      if (busy && s.state === "translating") {
        setStatus(describeStatus(s));
      } else if (attachedRun && busy && s.state !== "translating") {
        attachedRun = false;
        setBusy(false);
        setStatus(describeStatus(s), { error: s.state === "error" });
        refreshUsage();
      } else if (!busy && (s.state === "paused" || s.state === "error")) {
        setStatus(describeStatus(s), { error: s.state === "error" });
      }
    });
    statusPort.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      statusPort = null;
    });
  }

  function disconnectStatus() {
    if (statusPort) {
      try {
        statusPort.disconnect();
      } catch {
        /* 切断済み */
      }
    }
    statusPort = null;
  }

  // --- 同意（S-03: 何をどこへ送るかを示してから外部送信する）---

  function showConsent(engine) {
    pendingConsentEngine = engine;
    const info = C.ENGINES[engine];
    els.consentTitle.textContent = `${info.label} への送信の確認`;
    els.consentBody.textContent = "";
    const intro = document.createElement("div");
    intro.textContent = `翻訳のため、表示中のページの文章を ${info.service} に送信します。`;
    const ul = document.createElement("ul");
    for (const text of [
      "送信するのは画面に表示されている文章（リンク・ボタンの文字を含む）です。入力欄の内容や編集中の文章は送信しません。",
      "送信した文章は送信先の利用規約・プライバシーポリシーに従って扱われます（無料枠ではサービス改善に使われる場合があります）。",
      "機密情報を扱うサイトは「詳細設定」の「外部APIに送信しないサイト」に登録してください。",
      "同意は詳細設定からいつでも取り消せます。"
    ]) {
      const li = document.createElement("li");
      li.textContent = text;
      ul.appendChild(li);
    }
    els.consentBody.append(intro, ul);
    els.consentPanel.classList.remove("hidden");
    els.consentAccept.focus();
  }

  function hideConsent() {
    pendingConsentEngine = null;
    els.consentPanel.classList.add("hidden");
  }

  // --- 内蔵AI の言語モデル取得（ダウンロードにはユーザー操作が必要なため、ポップアップのクリックで開始する）---

  async function warmUpBuiltin() {
    const engine = settings.engine;
    if ((engine !== "auto" && engine !== "builtin") || typeof Translator === "undefined") return null;
    const sourceLanguage = settings.sourceLang !== "auto" ? settings.sourceLang : "en";
    try {
      const availability = await Translator.availability({ sourceLanguage, targetLanguage: "ja" });
      if (availability !== "downloadable" && availability !== "downloading") return null;
      Translator.create({ sourceLanguage, targetLanguage: "ja" })
        .then((t) => t && typeof t.destroy === "function" && t.destroy())
        .catch(() => {});
      return `Chrome内蔵AIの言語モデル（${C.SOURCE_LANGS[sourceLanguage] || sourceLanguage}→日本語）のダウンロードを開始しました。完了後は端末内で翻訳できます。`;
    } catch {
      return null;
    }
  }

  // --- 翻訳 ---

  async function translate() {
    if (!settings) return;
    const seq = ++runSeq;
    attachedRun = false;
    const saved = await saveNow();
    if (!saved.ok || seq !== runSeq) return;
    hideConsent();
    setBusy(true);
    setStatus("翻訳を準備しています…");
    const warmUpNote = await warmUpBuiltin();
    if (seq !== runSeq) return;
    try {
      const tab = await getActiveTab();
      if (seq !== runSeq) return;
      currentTabId = tab.id;
      const prep = await FLOW.prepare(tab.id);
      if (seq !== runSeq) return;
      connectStatus(tab.id);
      setStatus("翻訳しています…");
      const res = await FLOW.translate(tab.id, prep.frameIds, prep.session);
      if (seq !== runSeq) return;
      if (res.ok) {
        const text = describeResult(res);
        setStatus(warmUpNote ? text + "\n・" + warmUpNote : text);
      } else if (res.code === "CONSENT_REQUIRED" && res.engine) {
        setStatus(res.error);
        showConsent(res.engine);
      } else if (res.code === "CANCELLED") {
        setStatus("翻訳を中止しました。");
      } else {
        setStatus("エラー: " + res.error + (warmUpNote ? "\n・" + warmUpNote : ""), { error: true });
      }
    } catch (err) {
      if (seq !== runSeq) return;
      if (err && err.code === "CONSENT_REQUIRED" && err.engine) {
        setStatus(err.message);
        showConsent(err.engine);
      } else {
        setStatus("エラー: " + String((err && err.message) || err), { error: true });
      }
    } finally {
      if (seq === runSeq) {
        setBusy(false);
        refreshUsage();
      }
    }
  }

  async function cancel() {
    runSeq += 1;
    attachedRun = false;
    setBusy(false);
    setStatus("翻訳を中止しました。");
    if (currentTabId === null) return;
    const res = await FLOW.cancel(currentTabId);
    if (res && res.ok === false) setStatus("中止できませんでした: " + res.error, { error: true });
  }

  async function restore() {
    runSeq += 1;
    attachedRun = false;
    setBusy(false);
    try {
      const tab = await getActiveTab();
      const res = await FLOW.restore(tab.id);
      if (res && res.ok === false) {
        setStatus("原文に戻せませんでした: " + res.error, { error: true });
        return;
      }
      setStatus(res && res.nothing ? "このページは翻訳されていません。" : "原文に戻しました（自動翻訳も停止しました）。");
    } catch (err) {
      setStatus("原文に戻せませんでした: " + String((err && err.message) || err), { error: true });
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
    if (!res || !res.ok) {
      els.usageStats.textContent = "利用状況を取得できませんでした。";
      return;
    }
    const t = res.usage.today;
    const m = res.usage.thisMonth;
    const limit = settings ? settings.dailyCharLimit : 0;
    const lines = [
      `今日: ${fmt(t.chars)} 文字${limit ? ` / 上限 ${fmt(limit)}` : ""}・${fmt(t.requests)} 回`,
      `今月: ${fmt(m.chars)} 文字・${fmt(m.requests)} 回`,
      `今月の内訳: Gemini 入力 ${fmt(m.geminiInputTokens)}・出力 ${fmt(m.geminiOutputTokens)}・思考 ${fmt(m.geminiThoughtTokens)} トークン / DeepL 課金 ${fmt(m.deeplBilledChars)} 文字`
    ];
    if (res.cache) lines.push(`キャッシュ: ${fmt(res.cache.count)} 件（${(res.cache.bytes / 1024 / 1024).toFixed(1)} MB）`);
    els.usageStats.textContent = lines.join("\n");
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

  async function blockThisSite() {
    try {
      const tab = await getActiveTab();
      const host = ST.hostnameOf(tab.url || "");
      if (!host) {
        setStatus("このページのサイト名を取得できませんでした。", { error: true });
        return;
      }
      const prev = els.blockedSites.value;
      const list = ST.parseSiteList(prev);
      if (!ST.isHostBlocked(host, list)) {
        els.blockedSites.value = (prev.trim() ? prev.trim() + "\n" : "") + host;
        const saved = await saveNow();
        if (!saved.ok) {
          els.blockedSites.value = prev;
          return;
        }
      }
      setStatus(`${host} を「外部APIに送信しないサイト」に登録しました。`);
    } catch (err) {
      setStatus(String((err && err.message) || err), { error: true });
    }
  }

  // ポップアップを開いたとき、翻訳中・翻訳済みならその状態を表示する（D-03）
  async function showCurrentStatus() {
    try {
      const tab = await getActiveTab();
      currentTabId = tab.id;
      const s = await FLOW.getStatus(tab.id);
      if (!s || !s.state || s.state === "idle") return;
      setStatus(describeStatus(s), { error: s.state === "error" });
      if (BUSY_STATES.has(s.state)) {
        attachedRun = true;
        setBusy(true);
        connectStatus(tab.id);
        waitUntilSettled(tab.id);
      }
    } catch {
      /* 未注入のページ */
    }
  }

  // 別の操作（ショートカット・前回のポップアップ）で始まった翻訳の完了を待つ（CR-17: 上限到達時も再同期して完了を見失わない）
  async function waitUntilSettled(tabId) {
    for (let i = 0; i < 600 && busy && attachedRun; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (!busy || !attachedRun) return;
      const s = await FLOW.getStatus(tabId);
      if (!s || !BUSY_STATES.has(s.state)) {
        attachedRun = false;
        setBusy(false);
        if (s) setStatus(describeStatus(s), { error: s.state === "error" });
        refreshUsage();
        return;
      }
    }
    if (busy && attachedRun) {
      const s = await FLOW.getStatus(tabId);
      attachedRun = false;
      setBusy(false);
      if (s) setStatus(describeStatus(s), { error: s.state === "error" });
      refreshUsage();
    }
  }

  // --- イベント ---

  function bindEvents() {
    for (const k of SELECT_FIELDS.concat(CHECK_FIELDS)) {
      els[k].addEventListener("change", () => {
        if (k === "engine") updateVisibility();
        saveNow();
      });
    }
    for (const k of TEXT_FIELDS) {
      els[k].addEventListener("input", scheduleSave);
      els[k].addEventListener("change", saveNow);
    }
    // 入力途中でポップアップを閉じても保存する
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && saveTimer) saveNow();
    });
    window.addEventListener("pagehide", () => {
      if (saveTimer) saveNow();
    });

    els.translateBtn.addEventListener("click", () => {
      if (busy) cancel();
      else translate();
    });
    els.restoreBtn.addEventListener("click", restore);
    $("clearCacheBtn").addEventListener("click", clearCache);
    $("blockThisSite").addEventListener("click", blockThisSite);
    $("revokeGemini").addEventListener("click", () => saveConsent("gemini", 0));
    $("revokeDeepl").addEventListener("click", () => saveConsent("deepl", 0));
    els.consentAccept.addEventListener("click", async () => {
      const engine = pendingConsentEngine;
      if (!engine) return;
      await saveConsent(engine, Date.now());
      hideConsent();
      translate();
    });
    els.consentCancel.addEventListener("click", () => {
      hideConsent();
      setStatus("外部APIへの送信をやめました。Chrome内蔵AIを選ぶと端末内で翻訳できます。");
    });
    $("advanced").addEventListener("toggle", (e) => {
      if (e.target.open) refreshUsage();
    });
  }

  buildOptions();
  bindEvents();
  loadSettings()
    .then(showCurrentStatus)
    .catch((err) => setStatus("設定を読み込めませんでした: " + String((err && err.message) || err), { error: true }));
})();
