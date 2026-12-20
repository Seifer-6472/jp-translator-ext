// ポップアップと設定ページの共通処理（グローバルには SJT_UI だけを公開する）
// ・表示文言は MSG に集約する（Phase 3 で chrome.i18n.getMessage へ置き換えやすくする: 設計 10.1）
// ・設定の保存は「このページが扱う項目だけ」を、保存の直前に読み直した最新の設定に重ねて書く
//   （ポップアップと設定ページを同時に開いていても、古い値で上書きしない）
// ・内蔵AI のモデル取得と外部 API の通信許可は、ユーザー操作（クリック）の中で呼ぶ
(function (global) {
  "use strict";
  if (global.SJT_UI) return;

  const C = global.SJT_CONFIG;
  const ST = global.SJT_SETTINGS;
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  const MSG = Object.freeze({
    loadingSettings: "設定を読み込み中です。",
    saveFailed: "設定を保存できませんでした: ",
    localReady: "端末内AI 準備完了（キー不要・無料）",
    localNanoReady: "端末内AI（Gemini Nano）で翻訳します（キー不要・無料）",
    downloadNeeded: (pair) => `初回のみ言語モデル（${pair}）の取得が必要です`,
    nanoDownloadNeeded: "初回のみ Gemini Nano（端末内AI）の取得が必要です",
    downloadHint: "「翻訳する」を押すと、ダウンロードしてから翻訳します（端末内で完結・APIキー不要）。",
    downloadingNow: "ダウンロード中です。完了すると端末内で翻訳できます。",
    localUnavailable: "この環境では Chrome内蔵AIを使えません",
    needChrome: (major) => `Chrome 138 以降が必要です（現在 Chrome ${major}）。`,
    apiDisabled: "このブラウザでは Translator API が使えません（Chrome の設定や管理者のポリシーで無効になっている可能性があります）。",
    pairUnsupported: (pair) => `この言語の組み合わせ（${pair}）には対応していません。`,
    nanoNeededForStyle: "翻訳スタイル・追加指示やリンクを含む段落の文脈重視の翻訳には、Gemini Nano（端末内AI）の取得が必要です。",
    byokFallback: (label) => `送信に同意済みの ${label} で翻訳します（外部へ送信）。`,
    byokSuggest: "Gemini または DeepL の APIキー（無料枠あり）を設定すると翻訳できます。",
    blockedLocalOnly: "このサイトでは外部APIに送信しません（Chrome内蔵AIだけで翻訳）。",
    blockedSite: "このサイトは「外部APIに送信しないサイト」に登録されています",
    noKey: (label) => `${label} の APIキーが未設定です`,
    noKeyHint: "設定ページで APIキーを入力すると翻訳できます。",
    external: (label, service) => `${label} で翻訳します（${service}へ送信）`,
    externalFirstTime: "初回は送信への同意と、Chrome での通信の許可を確認します。",
    nanoStatus: {
      available: "利用可",
      downloadable: "未取得",
      downloading: "取得中",
      unavailable: "この端末は非対応",
      unsupported: "非対応",
      skipped: "—"
    },
    translatorStatus: {
      available: "利用可",
      downloadable: "未取得",
      downloading: "取得中",
      unavailable: "未対応の組み合わせ",
      unsupported: "非対応",
      skipped: "—"
    },
    apiMissingInPage: "この画面では Chrome内蔵AI のモデルを取得できませんでした（API が見つかりません）。",
    downloadNeedsGesture: "モデルの取得にはクリック操作が必要です。もう一度ボタンを押してください。",
    downloadFailed: "モデルを取得できませんでした: ",
    permissionDenied: "通信の許可が得られなかったため、外部APIへの送信を中止しました（同意も保存していません）。"
  });

  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Number(n || 0).toLocaleString("ja-JP");

  function fillSelect(select, entries) {
    select.textContent = "";
    for (const [value, text] of entries) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = text;
      select.appendChild(opt);
    }
  }

  function langName(lang) {
    if (C.TARGET_LANGS[lang]) return C.TARGET_LANGS[lang].name;
    return C.SOURCE_LANGS[lang] || lang || "";
  }

  function pairName(sourceLang, targetLang) {
    return `${langName(sourceLang || "en")}→${langName(targetLang || C.DEFAULT_TARGET_LANG)}`;
  }

  // --- 設定フォーム ---

  // fields: [{ key, el, kind: "select" | "check" | "text" }]
  // normalize(raw, latest): 保存前の項目ごとの補正（不正なモデル名は保存しない等）
  function createSettingsForm({ fields, normalize = null, onError = () => {}, onSaved = () => {}, onExternalChange = () => {} }) {
    const keys = fields.map((f) => f.key);
    let settings = null;
    let saveTimer = null;

    function readRaw() {
      const raw = {};
      for (const f of fields) raw[f.key] = f.kind === "check" ? f.el.checked : f.el.value;
      return raw;
    }

    function fill(f, value) {
      if (f.kind === "check") f.el.checked = Boolean(value);
      else f.el.value = String(value == null ? "" : value);
    }

    async function load() {
      settings = await ST.load();
      for (const f of fields) fill(f, settings[f.key]);
      return settings;
    }

    async function saveNow() {
      if (!settings) return { ok: false, error: new Error(MSG.loadingSettings) };
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      const raw = readRaw();
      try {
        const latest = await ST.load();
        if (normalize) normalize(raw, latest);
        const next = ST.sanitize({ ...latest, ...raw });
        const toSave = {};
        for (const k of keys) toSave[k] = next[k];
        await chrome.storage.local.set(toSave);
        settings = next;
        onSaved(next);
        return { ok: true, settings: next };
      } catch (err) {
        onError(err);
        return { ok: false, error: err };
      }
    }

    function scheduleSave() {
      if (!settings) return;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, 300);
    }

    function flush() {
      if (saveTimer) saveNow();
    }

    function bind({ onChange = () => {}, onInput = () => {} } = {}) {
      for (const f of fields) {
        if (f.kind === "text") {
          f.el.addEventListener("input", () => {
            onInput(f.key);
            scheduleSave();
          });
          f.el.addEventListener("change", () => {
            onChange(f.key);
            saveNow();
          });
        } else {
          f.el.addEventListener("change", () => {
            onChange(f.key);
            saveNow();
          });
        }
      }
      // 入力途中でページを閉じても保存する
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flush();
      });
      global.addEventListener("pagehide", flush);
      // 他のページ（ポップアップ⇔設定ページ）で変わった値を反映する（入力中の欄はそのまま）
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !settings) return;
        const changedKeys = Object.keys(changes).filter((k) => has(C.DEFAULT_SETTINGS, k));
        if (changedKeys.length === 0) return;
        const patch = {};
        for (const k of changedKeys) patch[k] = changes[k].newValue;
        settings = ST.sanitize({ ...settings, ...patch });
        for (const f of fields) {
          if (!changedKeys.includes(f.key) || f.el === document.activeElement || saveTimer) continue;
          fill(f, settings[f.key]);
        }
        onExternalChange(changedKeys, settings);
      });
    }

    return {
      load,
      saveNow,
      scheduleSave,
      flush,
      bind,
      readCurrent() {
        if (!settings) return null;
        const raw = readRaw();
        if (normalize) normalize(raw, settings);
        return ST.sanitize({ ...settings, ...raw });
      },
      get settings() {
        return settings;
      },
      setLocal(patch) {
        if (settings) settings = ST.sanitize({ ...settings, ...patch });
      }
    };
  }

  // --- 内蔵AI のモデル取得（ダウンロードにはユーザー操作が必要: ポップアップ・設定ページのクリックで呼ぶ）---

  // downloadprogress の loaded は 0〜1 の割合（実装によってはバイト数と total）。0〜1 に揃える
  function progressRatio(e) {
    const loaded = Number(e && e.loaded) || 0;
    const total = Number(e && e.total) || 0;
    const r = total > 1 ? loaded / total : loaded;
    return Math.max(0, Math.min(1, r));
  }

  function monitorWith(onProgress) {
    return (m) => {
      m.addEventListener("downloadprogress", (e) => {
        if (onProgress) onProgress(progressRatio(e));
      });
    };
  }

  function destroyQuietly(obj) {
    try {
      if (obj && typeof obj.destroy === "function") obj.destroy();
    } catch {
      /* 破棄済み */
    }
  }

  function missingApiError() {
    const err = new Error(MSG.apiMissingInPage);
    err.code = "UNSUPPORTED";
    return err;
  }

  // Translator API の言語モデル（原文の言語→翻訳先）を取得する。取得後のインスタンスは service worker 側で作り直すので破棄する
  async function downloadTranslator({ sourceLanguage, targetLanguage = C.DEFAULT_TARGET_LANG, signal, onProgress }) {
    const T = global.Translator;
    if (!T || typeof T.create !== "function") throw missingApiError();
    const translator = await T.create({ sourceLanguage, targetLanguage, signal, monitor: monitorWith(onProgress) });
    destroyQuietly(translator);
  }

  // Prompt API（Gemini Nano）のモデルを取得する（service worker の availability と同じ言語指定を渡す）
  async function downloadPromptModel({ sourceLanguage = "en", targetLanguage = C.DEFAULT_TARGET_LANG, minimal = false, signal, onProgress }) {
    const LM = global.LanguageModel;
    if (!LM || typeof LM.create !== "function") throw missingApiError();
    const outputs = [{ type: "text", languages: [targetLanguage] }];
    if (minimal) {
      const session = await LM.create({ expectedOutputs: outputs, signal, monitor: monitorWith(onProgress) });
      destroyQuietly(session);
      return;
    }
    const src = C.PROMPT_API_LANGS.includes(sourceLanguage) ? sourceLanguage : "en";
    const full = { expectedInputs: [{ type: "text", languages: Array.from(new Set([src, targetLanguage])) }], expectedOutputs: outputs };
    let session;
    try {
      session = await LM.create({ ...full, signal, monitor: monitorWith(onProgress) });
    } catch (err) {
      if (!err || (err.name !== "NotSupportedError" && err.name !== "TypeError")) throw err;
      session = await LM.create({ expectedOutputs: outputs, signal, monitor: monitorWith(onProgress) });
    }
    destroyQuietly(session);
  }

  function describeDownloadError(err) {
    const name = err && err.name;
    if (name === "NotAllowedError") return MSG.downloadNeedsGesture;
    return MSG.downloadFailed + String((err && err.message) || err).slice(0, 160);
  }

  // --- 外部 API への送信の同意と通信の許可（optional_host_permissions）---

  // クリックの処理の中で、最初に同期的に呼ぶ（chrome.permissions.request はユーザー操作の直後でないと拒否される）。
  // 権限の確認でポップアップが閉じても、許可されたら service worker が同意を保存できるよう目印を残す
  function requestConsent(engine, settings) {
    const origins = ST.requiredOrigins(engine, settings).filter(Boolean);
    const at = Date.now();
    let pendingWrite;
    try {
      pendingWrite = Promise.resolve(chrome.storage.session.set({ [C.PENDING_CONSENT_KEY]: { engine, at, origins } })).catch(() => {});
    } catch {
      pendingWrite = Promise.resolve();
    }
    let request;
    try {
      request = chrome.permissions.request({ origins });
    } catch (err) {
      request = Promise.reject(err);
    }
    return (async () => {
      let granted = false;
      try {
        granted = Boolean(await request);
      } catch {
        /* 確認できなければ許可されなかったものとして扱う */
      }
      await pendingWrite;
      if (granted) {
        const latest = await ST.load();
        await chrome.storage.local.set({ externalConsent: { ...latest.externalConsent, [engine]: at } });
      }
      try {
        await chrome.storage.session.remove(C.PENDING_CONSENT_KEY);
      } catch {
        /* 目印が無くても問題ない */
      }
      return { granted, origins };
    })();
  }

  // 同意を取り消し、そのエンジンのために許可された通信の権限も返却する
  async function revokeConsent(engine) {
    const latest = await ST.load();
    await chrome.storage.local.set({ externalConsent: { ...latest.externalConsent, [engine]: 0 } });
    let removed = false;
    try {
      removed = Boolean(await chrome.permissions.remove({ origins: ST.allOrigins(engine) }));
    } catch {
      /* 許可されていない権限は返却できない（同意の取り消しは保存済み） */
    }
    return { removed };
  }

  // --- 環境の説明（ポップアップの環境カード・設定ページの状態表示）---

  function translatorReason(caps) {
    const st = caps.translator.status;
    if (st === "unsupported") {
      return caps.chromeMajor && caps.chromeMajor < 138 ? MSG.needChrome(caps.chromeMajor) : MSG.apiDisabled;
    }
    if (st === "unavailable") return MSG.pairUnsupported(pairName(caps.detectedSourceLang, caps.targetLang));
    return "";
  }

  const DOWNLOAD_STATES = new Set(["downloadable", "downloading"]);

  // caps: GET_CAPABILITIES の結果 / view: { engine, displayMode, styleRequested }
  // → { tone: "ok" | "download" | "info" | "warn", title, lines: string[], actions: string[] }
  //   actions: "downloadPrompt"（Gemini Nano を取得）/ "setupByok"（APIキーを設定）/ "openOptions"
  function describeEnvironment(caps, view) {
    const engine = view.engine;
    const lines = [];
    const actions = [];
    if (engine === "gemini" || engine === "deepl") {
      const info = C.PROVIDERS[engine];
      const c = caps.byok[engine];
      if (!c.hasKey) return { tone: "warn", title: MSG.noKey(info.label), lines: [MSG.noKeyHint], actions: ["openOptions"] };
      if (caps.hostBlocked) return { tone: "warn", title: MSG.blockedSite, lines: [], actions: ["openOptions"] };
      if (!c.consented || !c.hasPermission) lines.push(MSG.externalFirstTime);
      return { tone: "info", title: MSG.external(info.label, info.service), lines, actions };
    }

    const pair = pairName(caps.detectedSourceLang, caps.targetLang);
    const tr = caps.translator.status;
    const lm = caps.promptAi.status;
    let tone;
    let title;
    if (tr === "available") {
      tone = "ok";
      title = MSG.localReady;
      lines.push(`翻訳（${pair}）: ${MSG.translatorStatus.available}・Gemini Nano: ${MSG.nanoStatus[lm] || lm}`);
    } else if (DOWNLOAD_STATES.has(tr)) {
      tone = "download";
      title = MSG.downloadNeeded(pair);
      lines.push(tr === "downloading" ? MSG.downloadingNow : MSG.downloadHint);
    } else if (lm === "available") {
      tone = "ok";
      title = MSG.localNanoReady;
      lines.push(translatorReason(caps));
    } else if (DOWNLOAD_STATES.has(lm)) {
      tone = "download";
      title = MSG.nanoDownloadNeeded;
      lines.push(translatorReason(caps));
      lines.push(lm === "downloading" ? MSG.downloadingNow : MSG.downloadHint);
      actions.push("downloadPrompt");
    } else {
      tone = "warn";
      title = MSG.localUnavailable;
      lines.push(translatorReason(caps));
      const ready = engine === "auto" && !caps.hostBlocked ? ["gemini", "deepl"].find((e) => caps.byok[e].hasKey && caps.byok[e].consented && caps.byok[e].hasPermission) : null;
      if (ready) lines.push(MSG.byokFallback(C.PROVIDERS[ready].label));
      else {
        lines.push(MSG.byokSuggest);
        actions.push("setupByok");
      }
    }
    if (DOWNLOAD_STATES.has(lm) && !actions.includes("downloadPrompt") && (view.styleRequested || view.displayMode === "replace")) {
      lines.push(MSG.nanoNeededForStyle);
      actions.push("downloadPrompt");
    }
    if (engine === "auto" && caps.hostBlocked) lines.push(MSG.blockedLocalOnly);
    return { tone, title, lines: lines.filter(Boolean), actions };
  }

  function renderCard(card, desc) {
    card.dataset.tone = desc.tone;
    const title = card.querySelector(".card-title-text");
    const dot = card.querySelector(".dot");
    const list = card.querySelector(".card-lines");
    if (title) title.textContent = desc.title;
    if (dot) dot.textContent = { ok: "●", download: "↓", info: "↗", warn: "!" }[desc.tone] || "•";
    if (list) {
      list.textContent = "";
      for (const line of desc.lines) {
        const li = document.createElement("li");
        li.textContent = line;
        list.appendChild(li);
      }
    }
  }

  async function getCapabilities(input = {}) {
    const res = await chrome.runtime.sendMessage({ type: "GET_CAPABILITIES", ...input });
    if (!res || !res.ok) throw new Error((res && res.error) || "環境を確認できませんでした。");
    return res.capabilities;
  }

  // 設定ページを開く（hash を付けると、その欄までスクロールしてフォーカスする）
  function openOptions(hash = "") {
    if (!hash && chrome.runtime.openOptionsPage) return chrome.runtime.openOptionsPage();
    return chrome.tabs.create({ url: chrome.runtime.getURL("options.html" + (hash ? "#" + hash : "")) });
  }

  global.SJT_UI = Object.freeze({
    MSG,
    $,
    fmt,
    fillSelect,
    langName,
    pairName,
    createSettingsForm,
    progressRatio,
    downloadTranslator,
    downloadPromptModel,
    describeDownloadError,
    requestConsent,
    revokeConsent,
    translatorReason,
    describeEnvironment,
    renderCard,
    getCapabilities,
    openOptions
  });
})(globalThis);
