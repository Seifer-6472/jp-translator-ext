// ポップアップ: 翻訳の開始/中止/復元・訳文の表示切り替え・内蔵AI のモデル取得・外部送信の同意と通信の許可・環境の表示
// APIキーや詳細設定は設定ページ（options.html）で編集する。ここで変えられるのは表示モードと翻訳エンジンだけ
(function () {
  "use strict";
  const C = SJT_CONFIG;
  const ST = SJT_SETTINGS;
  const FLOW = SJT_FLOW;
  const UI = SJT_UI;
  const $ = UI.$;
  const fmt = UI.fmt;

  const els = {
    form: $("settingsForm"),
    displayMode: $("displayMode"),
    engine: $("engine"),
    engineHint: $("engineHint"),
    envCard: $("envCard"),
    downloadRow: $("downloadRow"),
    downloadProgress: $("downloadProgress"),
    downloadPct: $("downloadPct"),
    downloadCancel: $("downloadCancel"),
    downloadPromptBtn: $("downloadPromptBtn"),
    setupByokBtn: $("setupByokBtn"),
    openOptionsBtn: $("openOptionsBtn"),
    blockThisSite: $("blockThisSite"),
    translateBtn: $("translateBtn"),
    restoreBtn: $("restoreBtn"),
    toggleBilingualBtn: $("toggleBilingualBtn"),
    status: $("status"),
    consentPanel: $("consentPanel"),
    consentTitle: $("consentTitle"),
    consentBody: $("consentBody"),
    consentAccept: $("consentAccept"),
    consentCancel: $("consentCancel")
  };

  const BUSY_STATES = new Set(["translating"]);
  const DOWNLOAD_STATES = new Set(["downloadable", "downloading"]);

  let busy = false;
  let attachedRun = false;
  let runSeq = 0;
  let capsSeq = 0;
  let currentTabId = null;
  let statusPort = null;
  let pendingConsentEngine = null;
  let caps = null; // GET_CAPABILITIES の結果（環境カードとモデル取得の判断に使う）
  let pageInfo = null; // { tabId, url, lang, sample }
  let download = null; // { controller, kind }
  let pendingDownloadLang = null; // 翻訳中に未取得と分かった言語（次の「翻訳する」で取得する）
  let pendingPromptDownload = false; // 翻訳中に Gemini Nano が未取得と分かった場合（次の「翻訳する」で取得する）
  let bilingual = { count: 0, hidden: false };

  const form = UI.createSettingsForm({
    fields: [
      { key: "displayMode", el: els.displayMode, kind: "select" },
      { key: "engine", el: els.engine, kind: "select" }
    ],
    onError: (err) => setStatus(UI.MSG.saveFailed + String((err && err.message) || err), { error: true }),
    onExternalChange: () => {
      updateHint();
      renderEnv();
    }
  });

  // --- 表示 ---

  function buildOptions() {
    $("version").textContent = "v" + chrome.runtime.getManifest().version;
    UI.fillSelect(els.displayMode, Object.entries(C.DISPLAY_MODES).map(([k, v]) => [k, v.option]));
    UI.fillSelect(els.engine, Object.entries(C.ENGINES).map(([k, v]) => [k, v.option]));
  }

  function setStatus(text, { error = false } = {}) {
    els.status.textContent = text;
    els.status.classList.toggle("error", error);
  }

  function updateHint() {
    const hints = {
      auto: "Chrome内蔵AI（端末内・無料）を優先し、使えない場合だけ送信に同意済みの Gemini / DeepL を使います。",
      builtin: "翻訳は端末内で行い、ページの文章を外部に送信しません。",
      gemini: "表示中の文章を Google の Gemini API に送信して翻訳します（APIキーは設定ページで入力）。",
      deepl: "表示中の文章を DeepL の API に送信して翻訳します（APIキーは設定ページで入力）。"
    };
    els.engineHint.textContent = hints[els.engine.value] || "";
  }

  function canSendExternally(settings, engine) {
    if (engine === "gemini" || engine === "deepl") return Boolean(ST.apiKeyFor(settings, engine));
    if (engine === "auto") return Boolean(settings.geminiApiKey || settings.deeplApiKey);
    return false;
  }

  function renderEnv() {
    const settings = form.settings;
    if (!caps || !settings) {
      els.envCard.classList.add("hidden");
      return;
    }
    const desc = UI.describeEnvironment(caps, {
      engine: els.engine.value,
      displayMode: els.displayMode.value,
      styleRequested: ST.styleRequested(settings)
    });
    UI.renderCard(els.envCard, desc);
    els.downloadPromptBtn.classList.toggle("hidden", !desc.actions.includes("downloadPrompt"));
    els.setupByokBtn.classList.toggle("hidden", !desc.actions.includes("setupByok"));
    els.openOptionsBtn.classList.toggle("hidden", !desc.actions.includes("openOptions"));
    const isWeb = /^https?:/i.test((pageInfo && pageInfo.url) || "");
    els.blockThisSite.classList.toggle("hidden", !isWeb || caps.hostBlocked || !canSendExternally(settings, els.engine.value));
    els.envCard.classList.remove("hidden");
  }

  function setBusy(value) {
    busy = value;
    els.translateBtn.textContent = value ? "中止" : "翻訳する";
    els.translateBtn.setAttribute("aria-label", value ? "翻訳を中止" : "翻訳する");
    els.status.setAttribute("aria-busy", value ? "true" : "false");
    document.body.setAttribute("aria-busy", value ? "true" : "false");
  }

  function renderBilingual() {
    els.toggleBilingualBtn.disabled = !(bilingual.count > 0);
    els.toggleBilingualBtn.textContent = bilingual.hidden ? "訳を表示" : "訳を隠す";
    els.toggleBilingualBtn.setAttribute("aria-pressed", bilingual.hidden ? "true" : "false");
  }

  function noteBilingual(s) {
    if (!s) return;
    bilingual = { count: Number(s.bilingualCount) || 0, hidden: Boolean(s.bilingualHidden) };
    renderBilingual();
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

  // --- 対象タブと環境 ---

  async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== "number") throw new FLOW.FlowError("TAB_GONE", "対象のタブが見つかりませんでした。");
    return tab;
  }

  // 言語の推定用に、ページの lang 属性と冒頭の文章を読む（巨大ページでの全文レイアウトを避けるため 1,500 文字で打ち切る）
  async function probePage(tabId) {
    try {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        func: () => {
          const lang = (document.documentElement && document.documentElement.getAttribute("lang")) || "";
          const root = document.body;
          if (!root) return { lang, sample: "" };
          const SKIP = new Set(["script", "style", "noscript", "template", "code", "kbd", "samp", "var", "svg", "math"]);
          const walker = document.createTreeWalker(root, 5 /* SHOW_ELEMENT | SHOW_TEXT */, {
            acceptNode(n) {
              if (n.nodeType === 1) {
                if (SKIP.has(n.localName) || n.hidden || n.getAttribute("aria-hidden") === "true") return 2;
                return 3;
              }
              return /\S/.test(n.nodeValue) ? 1 : 3;
            }
          });
          let sample = "";
          let node;
          while (sample.length < 1500 && (node = walker.nextNode())) {
            sample += (sample ? " " : "") + node.nodeValue;
          }
          return { lang, sample: sample.replace(/\s+/g, " ").trim().slice(0, 1500) };
        }
      });
      return r && r.result ? r.result : { lang: "", sample: "" };
    } catch {
      return { lang: "", sample: "" };
    }
  }

  async function refreshCaps() {
    const seq = ++capsSeq;
    try {
      const tab = await getActiveTab();
      if (!pageInfo || pageInfo.tabId !== tab.id || pageInfo.url !== (tab.url || "")) {
        pageInfo = { tabId: tab.id, url: tab.url || "", ...(await probePage(tab.id)) };
      }
      const settings = form.settings || (await ST.load());
      const next = await UI.getCapabilities({
        sourceLang: settings.sourceLang,
        sample: pageInfo.sample,
        pageLang: pageInfo.lang,
        url: pageInfo.url
      });
      if (seq !== capsSeq) return;
      caps = next;
      renderEnv();
    } catch {
      /* 環境を確認できなくても翻訳はできる（カードを出さないだけ） */
    }
  }

  async function refreshBilingual(tabId) {
    try {
      noteBilingual(await FLOW.getStatus(tabId));
    } catch {
      /* 未注入のページ */
    }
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
        refreshBilingual(tabId);
      } else if (!busy && (s.state === "paused" || s.state === "error")) {
        setStatus(describeStatus(s), { error: s.state === "error" });
      }
      if (!busy) noteBilingual(s);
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

  // --- 内蔵AI のモデル取得（ダウンロードにはユーザー操作が必要なため、ポップアップのクリックで行う: ADR-01）---

  function showProgress(ratio) {
    const pct = Math.round(ratio * 100);
    els.downloadProgress.value = pct;
    els.downloadPct.textContent = pct + "%";
  }

  // fn(signal, onProgress) を呼んでモデルを取得する。fn は await より前に呼ぶ（クリック直後のユーザー操作を失わない）
  async function runDownload(kind, fn) {
    if (download) download.controller.abort();
    const controller = new AbortController();
    download = { controller, kind };
    showProgress(0);
    els.envCard.classList.remove("hidden");
    els.downloadRow.classList.remove("hidden");
    let promise;
    try {
      promise = fn(controller.signal, showProgress);
    } catch (err) {
      promise = Promise.reject(err);
    }
    try {
      await promise;
      showProgress(1);
      return "done";
    } catch (err) {
      if (controller.signal.aborted || (err && err.name === "AbortError")) return "cancelled";
      setStatus(UI.describeDownloadError(err), { error: true });
      return "failed";
    } finally {
      if (download && download.controller === controller) download = null;
      els.downloadRow.classList.add("hidden");
    }
  }

  function needsTranslatorDownload() {
    const engine = form.settings.engine;
    if ((engine !== "auto" && engine !== "builtin") || typeof Translator === "undefined") return null;
    if (pendingDownloadLang) return pendingDownloadLang;
    if (!caps) return null;
    const status = caps.translator.status;
    return DOWNLOAD_STATES.has(status) ? caps.detectedSourceLang || "en" : null;
  }

  function needsPromptDownload() {
    const engine = form.settings.engine;
    if ((engine !== "auto" && engine !== "builtin") || typeof LanguageModel === "undefined") return false;
    if (pendingPromptDownload) return true;
    if (!caps) return false;
    const tr = caps.translator.status;
    const lm = caps.promptAi.status;
    if (!DOWNLOAD_STATES.has(lm)) return false;
    return (!DOWNLOAD_STATES.has(tr) && tr !== "available") || ST.styleRequested(form.settings);
  }

  // --- 同意（S-03: 何をどこへ送るかを示してから外部送信する。通信の許可も同じ操作で求める）---

  function showConsent(engine, code) {
    pendingConsentEngine = engine;
    const info = C.PROVIDERS[engine];
    const consented = form.settings && ST.hasConsent(form.settings, engine);
    const permissionOnly = code === "PERMISSION_REQUIRED" && consented;
    els.consentTitle.textContent = permissionOnly ? `${info.label} への通信の許可` : `${info.label} への送信の確認`;
    els.consentAccept.textContent = permissionOnly ? "許可して翻訳" : "同意して翻訳";
    els.consentBody.textContent = "";
    const intro = document.createElement("div");
    intro.textContent = `翻訳のため、表示中のページの文章を ${info.service} に送信します。`;
    const ul = document.createElement("ul");
    for (const text of [
      "送信するのは画面に表示されている文章（リンク・ボタンの文字を含む）です。入力欄の内容や編集中の文章は送信しません。",
      "送信した文章は送信先の利用規約・プライバシーポリシーに従って扱われます（無料枠ではサービス改善に使われる場合があります）。",
      "続けて Chrome が、この API への通信を許可するか確認します（許可しない場合は送信しません）。",
      "機密情報を扱うサイトは、設定ページの「外部APIに送信しないサイト」に登録してください。同意と通信の許可は設定ページからいつでも取り消せます。"
    ]) {
      const li = document.createElement("li");
      li.textContent = text;
      ul.appendChild(li);
    }
    els.consentBody.append(intro, ul);
    els.consentPanel.classList.remove("hidden");
    els.consentAccept.disabled = false;
    els.consentAccept.focus();
  }

  function hideConsent() {
    pendingConsentEngine = null;
    els.consentPanel.classList.add("hidden");
  }

  // --- 翻訳 ---

  function handleFailure(code, message, extra = {}) {
    if ((code === "CONSENT_REQUIRED" || code === "PERMISSION_REQUIRED") && extra.engine) {
      setStatus(message);
      showConsent(extra.engine, code);
      return;
    }
    if (code === "CANCELLED") {
      setStatus("翻訳を中止しました。");
      return;
    }
    if (code === "MODEL_DOWNLOAD_REQUIRED") {
      if (extra.downloadTarget === "prompt") {
        pendingPromptDownload = true;
        setStatus(`${message}\n・もう一度「翻訳する」または「Gemini Nano を取得」を押すと、モデルを取得してから翻訳します。`, { error: true });
        refreshCaps();
        return;
      }
      pendingDownloadLang = extra.sourceLang || (caps && caps.detectedSourceLang) || "en";
      setStatus(`${message}\n・もう一度「翻訳する」を押すと、言語モデル（${UI.pairName(pendingDownloadLang, form.settings.targetLang)}）を取得してから翻訳します。`, {
        error: true
      });
      return;
    }
    if (code === "NO_KEY") els.openOptionsBtn.classList.remove("hidden");
    setStatus("エラー: " + message, { error: true });
  }

  async function translate() {
    if (!form.settings) return;
    const seq = ++runSeq;
    attachedRun = false;
    const saved = await form.saveNow();
    if (!saved.ok || seq !== runSeq) return;
    hideConsent();
    setBusy(true);
    setStatus("翻訳を準備しています…");
    try {
      // 内蔵AI の言語モデルが未取得なら、このクリックの続きで取得してから翻訳する
      const lang = needsTranslatorDownload();
      if (lang) {
        setStatus(`Chrome内蔵AIの言語モデル（${UI.pairName(lang, form.settings.targetLang)}）をダウンロードしています…`);
        const result = await runDownload("translator", (signal, onProgress) =>
          UI.downloadTranslator({ sourceLanguage: lang, targetLanguage: form.settings.targetLang, signal, onProgress })
        );
        if (seq !== runSeq) return;
        if (result === "cancelled") {
          setStatus("ダウンロードを中止しました。");
          return;
        }
        if (result === "failed") return;
        pendingDownloadLang = null;
      } else if (needsPromptDownload()) {
        setStatus("Gemini Nano（端末内AI）のモデルをダウンロードしています…");
        const src = (caps && caps.detectedSourceLang) || "en";
        const minimal = Boolean(caps && caps.promptAi && caps.promptAi.minimal);
        const result = await runDownload("prompt", (signal, onProgress) =>
          UI.downloadPromptModel({ sourceLanguage: src, targetLanguage: form.settings.targetLang, minimal, signal, onProgress })
        );
        if (seq !== runSeq) return;
        if (result === "cancelled") {
          setStatus("ダウンロードを中止しました。");
          return;
        }
        if (result === "failed") return;
        pendingPromptDownload = false;
      }
      const tab = await getActiveTab();
      if (seq !== runSeq) return;
      currentTabId = tab.id;
      const prep = await FLOW.prepare(tab.id);
      if (seq !== runSeq) return;
      connectStatus(tab.id);
      setStatus("翻訳しています…");
      const res = await FLOW.translate(tab.id, prep.frameIds, prep.session);
      if (seq !== runSeq) return;
      if (res.ok) setStatus(describeResult(res));
      else handleFailure(res.code, res.error, res);
    } catch (err) {
      if (seq !== runSeq) return;
      handleFailure(err && err.code, String((err && err.message) || err), err || {});
    } finally {
      if (seq === runSeq) {
        setBusy(false);
        if (currentTabId !== null) refreshBilingual(currentTabId);
        refreshCaps();
      }
    }
  }

  async function cancel() {
    runSeq += 1;
    attachedRun = false;
    if (download) download.controller.abort();
    setBusy(false);
    setStatus("翻訳を中止しました。");
    if (currentTabId === null) return;
    const res = await FLOW.cancel(currentTabId);
    if (res && res.ok === false) setStatus("中止できませんでした: " + res.error, { error: true });
  }

  async function restore() {
    runSeq += 1;
    attachedRun = false;
    if (download) download.controller.abort();
    setBusy(false);
    try {
      const tab = await getActiveTab();
      const res = await FLOW.restore(tab.id);
      if (res && res.ok === false) {
        setStatus("原文に戻せませんでした: " + res.error, { error: true });
        return;
      }
      setStatus(res && res.nothing ? "このページは翻訳されていません。" : "原文に戻しました（自動翻訳も停止しました）。");
      noteBilingual({ bilingualCount: 0, bilingualHidden: false });
    } catch (err) {
      setStatus("原文に戻せませんでした: " + String((err && err.message) || err), { error: true });
    }
  }

  async function toggleBilingual() {
    try {
      const tab = await getActiveTab();
      const res = await FLOW.setBilingualVisibility(tab.id, bilingual.hidden);
      if (res && res.ok) {
        bilingual = { count: res.count, hidden: !res.visible && res.count > 0 };
        renderBilingual();
        setStatus(res.count === 0 ? "このページには対訳の訳文がありません。" : res.visible ? "訳文を表示しました。" : "訳文を隠しました（もう一度押すと表示します）。");
      }
    } catch (err) {
      setStatus("訳文の表示を切り替えられませんでした: " + String((err && err.message) || err), { error: true });
    }
  }

  async function downloadPrompt() {
    if (busy) return;
    setStatus("Gemini Nano（端末内AI）のモデルをダウンロードしています…");
    const lang = (caps && caps.detectedSourceLang) || "en";
    const target = form.settings ? form.settings.targetLang : C.DEFAULT_TARGET_LANG;
    const minimal = Boolean(caps && caps.promptAi && caps.promptAi.minimal);
    const result = await runDownload("prompt", (signal, onProgress) =>
      UI.downloadPromptModel({ sourceLanguage: lang, targetLanguage: target, minimal, signal, onProgress })
    );
    if (result === "done") {
      pendingPromptDownload = false;
      setStatus("Gemini Nano を取得しました。文脈重視の翻訳を端末内で使えます。");
    } else if (result === "cancelled") setStatus("ダウンロードを中止しました。");
    refreshCaps();
  }

  async function blockThisSite() {
    try {
      let url = (pageInfo && pageInfo.url) || "";
      if (!url) {
        const tab = await getActiveTab();
        url = tab.url || "";
      }
      const host = ST.hostnameOf(url);
      if (!host) {
        setStatus("このページのサイト名を取得できませんでした。", { error: true });
        return;
      }
      const latest = await ST.load();
      if (!ST.isHostBlocked(host, ST.parseSiteList(latest.blockedSites))) {
        const prev = latest.blockedSites.trim();
        await chrome.storage.local.set({ blockedSites: (prev ? prev + "\n" : "") + host });
      }
      setStatus(`${host} を「外部APIに送信しないサイト」に登録しました（設定ページで解除できます）。`);
      refreshCaps();
    } catch (err) {
      setStatus(UI.MSG.saveFailed + String((err && err.message) || err), { error: true });
    }
  }

  // ポップアップを開いたとき、翻訳中・翻訳済みならその状態を表示する（D-03）
  async function showCurrentStatus() {
    try {
      const tab = await getActiveTab();
      currentTabId = tab.id;
      const s = await FLOW.getStatus(tab.id);
      noteBilingual(s);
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
        noteBilingual(s);
        return;
      }
    }
    if (busy && attachedRun) {
      const s = await FLOW.getStatus(tabId);
      attachedRun = false;
      setBusy(false);
      if (s) setStatus(describeStatus(s), { error: s.state === "error" });
      noteBilingual(s);
    }
  }

  // --- イベント ---

  function bindEvents() {
    form.bind({
      onChange: (key) => {
        if (key === "engine") updateHint();
        renderEnv();
      }
    });
    els.translateBtn.addEventListener("click", () => {
      if (busy) cancel();
      else translate();
    });
    els.restoreBtn.addEventListener("click", restore);
    els.toggleBilingualBtn.addEventListener("click", toggleBilingual);
    els.downloadCancel.addEventListener("click", () => {
      if (busy) cancel();
      else if (download) download.controller.abort();
    });
    els.downloadPromptBtn.addEventListener("click", downloadPrompt);
    els.setupByokBtn.addEventListener("click", () => UI.openOptions("byok"));
    els.openOptionsBtn.addEventListener("click", () => UI.openOptions(els.engine.value === "deepl" ? "deepl" : "byok"));
    els.blockThisSite.addEventListener("click", blockThisSite);
    $("settingsLink").addEventListener("click", () => UI.openOptions());
    $("privacyLink").addEventListener("click", () => chrome.tabs.create({ url: C.PRIVACY_POLICY_URL }));
    $("shortcutsLink").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));
    els.consentAccept.addEventListener("click", () => {
      const engine = pendingConsentEngine;
      if (!engine || !form.settings) return;
      // 通信の許可はクリックの直後に求める（await を挟まない）
      const pending = UI.requestConsent(engine, form.settings);
      els.consentAccept.disabled = true;
      pending.then(
        ({ granted }) => {
          hideConsent();
          if (!granted) {
            setStatus(UI.MSG.permissionDenied, { error: true });
            return;
          }
          form.setLocal({ externalConsent: { ...form.settings.externalConsent, [engine]: Date.now() } });
          translate();
        },
        (err) => {
          hideConsent();
          setStatus(UI.MSG.saveFailed + String((err && err.message) || err), { error: true });
        }
      );
    });
    els.consentCancel.addEventListener("click", () => {
      hideConsent();
      setStatus("外部APIへの送信をやめました。Chrome内蔵AIを選ぶと端末内で翻訳できます。");
    });
  }

  buildOptions();
  bindEvents();
  form
    .load()
    .then(() => {
      els.form.disabled = false;
      els.translateBtn.disabled = false;
      els.restoreBtn.disabled = false;
      updateHint();
      refreshCaps();
      return showCurrentStatus();
    })
    .catch((err) => setStatus("設定を読み込めませんでした: " + String((err && err.message) || err), { error: true }));
})();
