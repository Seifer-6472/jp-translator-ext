// タブへのオンデマンド注入と翻訳の開始・停止・復元・訳文の表示切り替え（popup とキーボードショートカット用の service worker で共用）
(function (global) {
  "use strict";
  if (global.SJT_FLOW) return;

  const C = global.SJT_CONFIG;
  const ST = global.SJT_SETTINGS;

  class FlowError extends Error {
    constructor(code, message, extra = {}) {
      super(message);
      this.name = "FlowError";
      this.code = code;
      Object.assign(this, extra);
    }
  }

  const MSG_RESTRICTED =
    "このページ（ブラウザの内部ページやウェブストアなど）は、ブラウザの制限により拡張機能から翻訳できません。";
  const MSG_FILE =
    "ローカルファイルを翻訳するには、chrome://extensions で本拡張の「詳細」を開き、「ファイルの URL へのアクセスを許可する」をオンにしてください。";
  const MSG_NO_PERMISSION =
    "このページへのアクセス権がありません。ツールバーの拡張機能アイコンからポップアップを開き直して実行してください。";

  // URL から「拡張機能では扱えないページ」を判定する（chrome:// やウェブストアに一律「再読み込み」を案内しない）
  function describeUrl(url) {
    if (!url) return null;
    let u;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    if (u.protocol === "http:" || u.protocol === "https:") {
      const host = u.hostname.toLowerCase();
      if (host === "chromewebstore.google.com" || (host === "chrome.google.com" && u.pathname.startsWith("/webstore"))) {
        return { code: "RESTRICTED", message: MSG_RESTRICTED };
      }
      return null;
    }
    if (u.protocol === "file:") return null;
    return { code: "RESTRICTED", message: MSG_RESTRICTED };
  }

  function explainInjectionError(err, url) {
    const msg = String((err && err.message) || err || "");
    const byUrl = describeUrl(url);
    if (byUrl) return byUrl;
    if (/^file:/i.test(url || "") || /file:\/\//i.test(msg)) return { code: "FILE_ACCESS", message: MSG_FILE };
    if (/chrome:\/\/|chrome-extension:\/\/|extensions gallery|cannot be scripted|webstore/i.test(msg)) {
      return { code: "RESTRICTED", message: MSG_RESTRICTED };
    }
    if (/Cannot access|permission|host/i.test(msg)) return { code: "NO_PERMISSION", message: MSG_NO_PERMISSION };
    if (/No tab with id|tab was closed|No frame with id/i.test(msg)) {
      return { code: "TAB_GONE", message: "対象のタブが見つかりませんでした。" };
    }
    return { code: "INJECT_FAILED", message: "このページでは翻訳を開始できませんでした（" + msg.slice(0, 160) + "）。" };
  }

  async function getTab(tabId) {
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      throw new FlowError("TAB_GONE", "対象のタブが見つかりませんでした。");
    }
  }

  async function probeWith(target) {
    const results = await chrome.scripting.executeScript({
      target,
      func: () => Boolean(globalThis.SJT && globalThis.SJT.ready)
    });
    return (results || []).map((r) => ({ frameId: r.frameId, loaded: r.result === true }));
  }

  // 全フレームのうちスクリプトを実行できたフレームを列挙する（権限のない別オリジンの iframe は含まれない）
  async function probeFrames(tabId) {
    try {
      return await probeWith({ tabId, allFrames: true });
    } catch (err) {
      // 一部フレームの失敗で全体が失敗した場合はメインフレームだけで続行する
      try {
        return await probeWith({ tabId, frameIds: [0] });
      } catch {
        throw err;
      }
    }
  }

  async function injectFrames(tabId, frameIds) {
    await chrome.scripting.executeScript({ target: { tabId, frameIds }, files: C.CONTENT_SCRIPT_FILES });
  }

  // 翻訳するタブにだけ content script を注入する（manifest の全サイト常時注入は廃止）
  async function ensureInjected(tabId, url) {
    let frames;
    try {
      frames = await probeFrames(tabId);
    } catch (err) {
      const e = explainInjectionError(err, url);
      throw new FlowError(e.code, e.message);
    }
    if (!frames.some((f) => f.frameId === 0)) {
      throw new FlowError("INJECT_FAILED", "このページでは翻訳を開始できませんでした。");
    }
    const missing = frames.filter((f) => !f.loaded).map((f) => f.frameId);
    if (missing.length > 0) {
      try {
        await injectFrames(tabId, missing);
      } catch (err) {
        // 注入中に消えたフレームなどがあれば 1 つずつ注入し直す
        const injected = new Set();
        for (const frameId of missing) {
          try {
            await injectFrames(tabId, [frameId]);
            injected.add(frameId);
          } catch {
            /* このフレームは対象外にする */
          }
        }
        if (missing.includes(0) && !injected.has(0)) {
          const e = explainInjectionError(err, url);
          throw new FlowError(e.code, e.message);
        }
        frames = frames.filter((f) => f.loaded || injected.has(f.frameId));
      }
    }
    return frames.map((f) => f.frameId).sort((a, b) => a - b);
  }

  let runSeq = 0;

  // content script に渡す設定（API キーは含めない）。実行する段の並びは content script が service worker に問い合わせる
  // perms: { gemini: bool, deepl: bool }（外部 API への通信が Chrome で許可されているか。optional_host_permissions）
  function buildSession(settings, url, runId = "", perms = null) {
    const host = ST.hostnameOf(url);
    const blocked = ST.isHostBlocked(host, ST.parseSiteList(settings.blockedSites));
    const engine = settings.engine;

    if (engine === "gemini" || engine === "deepl") {
      const label = C.ENGINES[engine].label;
      if (blocked) {
        throw new FlowError(
          "BLOCKED",
          `このサイト（${host}）は「外部APIに送信しないサイト」に登録されています。Chrome内蔵AIを選ぶか、設定ページで登録を外してください。`
        );
      }
      if (!ST.apiKeyFor(settings, engine)) {
        throw new FlowError("NO_KEY", `${label} の APIキーが設定されていません。設定ページで入力してください。`, { engine });
      }
      if (!ST.hasConsent(settings, engine)) {
        throw new FlowError("CONSENT_REQUIRED", `${label} へ送信するには同意が必要です。`, { engine });
      }
      if (perms && perms[engine] === false) {
        throw new FlowError("PERMISSION_REQUIRED", `${label} の API への通信を Chrome で許可する必要があります。`, { engine });
      }
    }

    return {
      runId,
      displayMode: settings.displayMode,
      engine,
      sourceLang: settings.sourceLang,
      targetLang: settings.targetLang,
      bilingualStyle: settings.bilingualStyle,
      geminiStyle: settings.geminiStyle,
      geminiModel: settings.geminiModel,
      geminiCustomPrompt: settings.geminiCustomPrompt,
      autoWatch: settings.autoWatch,
      lazyTranslate: settings.lazyTranslate,
      useCache: settings.useCache,
      customSkipTerms: ST.parseSkipTerms(settings.customSkipTerms)
    };
  }

  // 注入とセッション構築まで（popup はこの後にステータス用ポートを接続してから translate を呼ぶ）
  async function prepare(tabId) {
    const tab = await getTab(tabId);
    const url = tab.url || tab.pendingUrl || "";
    const restricted = describeUrl(url);
    if (restricted) throw new FlowError(restricted.code, restricted.message);
    const settings = await ST.load();
    const runId = Date.now().toString(36) + "-" + (++runSeq);
    const perms = settings.engine === "gemini" || settings.engine === "deepl" ? await ST.permissionStatus(settings) : null;
    const session = buildSession(settings, url, runId, perms);
    const frameIds = await ensureInjected(tabId, url);
    return { frameIds, session, url };
  }

  function sumUsage(list) {
    const usage = { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 };
    for (const r of list) {
      if (!r.usage) continue;
      usage.inputTokens += r.usage.inputTokens || 0;
      usage.outputTokens += r.usage.outputTokens || 0;
      usage.thoughtTokens += r.usage.thoughtTokens || 0;
    }
    return usage;
  }

  // フレームごとの結果を 1 つにまとめる（空の親フレームが子のエラー・同意要求を隠さないようにする: CR-13）
  function aggregate(responses) {
    const main = responses.find((r) => r.frameId === 0) || responses[0] || null;
    const ok = responses.filter((r) => r.ok);
    const failedFrames = responses.filter((r) => !r.ok);
    const withText = ok.filter((r) => !r.empty);
    const sum = (key) => ok.reduce((s, r) => s + (Number(r[key]) || 0), 0);
    const notes = [];
    for (const r of ok) for (const n of r.notes || []) if (!notes.includes(n)) notes.push(n);
    const warning = (ok.find((r) => r.warning) || {}).warning || null;
    if (ok.length === 0 || (withText.length === 0 && failedFrames.length > 0)) {
      const errFrame = (main && !main.ok ? main : failedFrames[0]) || main;
      return {
        ok: false,
        code: (errFrame && errFrame.code) || "FAILED",
        error: (errFrame && errFrame.error) || "翻訳できませんでした。",
        engine: (errFrame && errFrame.engine) || null,
        sourceLang: (errFrame && errFrame.sourceLang) || null,
        downloadTarget: (errFrame && errFrame.downloadTarget) || null,
        frames: responses.length
      };
    }
    const primary = (main && main.ok && !main.empty && main) || withText[0] || ok[0];
    let finalState = primary.state;
    let finalWarning = warning;
    let extraFailed = 0;
    if (failedFrames.length > 0) {
      extraFailed = failedFrames.length;
      if (finalState === "translated") finalState = "partial";
      const firstErr = failedFrames[0];
      if (!finalWarning) finalWarning = "一部のフレームで翻訳に失敗しました: " + (firstErr.error || "エラー");
    }
    return {
      ok: true,
      empty: withText.length === 0,
      state: finalState,
      usedEngine: primary.usedEngine,
      count: sum("count"),
      deferred: sum("deferred"),
      failed: sum("failed") + extraFailed,
      apiCalls: sum("apiCalls"),
      cacheHits: sum("cacheHits"),
      billedChars: sum("billedChars"),
      usage: sumUsage(ok),
      notes,
      warning: finalWarning,
      frames: responses.length,
      translatedFrames: ok.length
    };
  }

  async function translate(tabId, frameIds, session) {
    const responses = await Promise.all(
      frameIds.map((frameId) =>
        chrome.tabs
          .sendMessage(tabId, { type: "TRANSLATE_PAGE", session }, { frameId })
          .then((res) => ({ frameId, ...(res || { ok: false, error: "ページから応答がありませんでした。" }) }))
          .catch((err) => ({
            frameId,
            ok: false,
            code: "NO_RESPONSE",
            error: "ページとの通信に失敗しました（" + String((err && err.message) || err) + "）。"
          }))
      )
    );
    // サブフレームだけの失敗（翻訳対象なし等）は全体の失敗にしない
    return aggregate(responses);
  }

  async function sendToAllFrames(tabId, message) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, message);
      return res || { ok: true };
    } catch (err) {
      const msg = String((err && err.message) || err);
      // content script が未注入なら戻すものはない
      if (/Receiving end does not exist|Could not establish connection/i.test(msg)) return { ok: true, nothing: true };
      return { ok: false, error: msg };
    }
  }

  function restore(tabId) {
    return sendToAllFrames(tabId, { type: "RESTORE_PAGE" });
  }

  function cancel(tabId) {
    return sendToAllFrames(tabId, { type: "CANCEL" });
  }

  const STATUS_RANK = { translating: 5, paused: 4, partial: 3, translated: 2, error: 1, idle: 0 };

  // 訳文の表示状態は全フレームの合計で返す（iframe 内の対訳も数える）
  function withBilingual(status, list) {
    if (!status) return status;
    const count = list.reduce((s, x) => s + (Number(x.bilingualCount) || 0), 0);
    return { ...status, bilingualCount: count, bilingualHidden: list.some((x) => x.bilingualHidden && x.bilingualCount > 0) };
  }

  async function getStatus(tabId) {
    let mainStatus = null;
    try {
      mainStatus = await chrome.tabs.sendMessage(tabId, { type: "GET_STATUS" }, { frameId: 0 });
    } catch {
      /* 未注入のフレーム */
    }
    if (mainStatus && mainStatus.state === "translating") return mainStatus;
    // frameset 親や他フレームに paused / partial / translating 等があれば優先して集約する（CR-08 / CR-13）
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: () => (globalThis.SJT && globalThis.SJT.main ? globalThis.SJT.main.snapshot() : null)
      });
      const list = (results || []).map((r) => r && r.result).filter((s) => s && s.state);
      if (list.length === 0) return mainStatus;
      const sorted = list.slice().sort((a, b) => (STATUS_RANK[b.state] || 0) - (STATUS_RANK[a.state] || 0));
      return withBilingual(sorted[0].state === "idle" && mainStatus ? mainStatus : sorted[0], list);
    } catch {
      return mainStatus;
    }
  }

  // 対訳の訳文を隠す／表示する（再翻訳しない）。全フレームに同じ状態を送る
  async function setBilingualVisibility(tabId, visible) {
    const hidden = !visible;
    let frameIds = [0];
    try {
      const frames = await probeFrames(tabId);
      const loaded = frames.filter((f) => f.loaded).map((f) => f.frameId);
      if (loaded.length) frameIds = loaded;
    } catch {
      /* メインフレームだけに送る */
    }
    const replies = await Promise.all(
      frameIds.map((frameId) =>
        chrome.tabs.sendMessage(tabId, { type: "TOGGLE_BILINGUAL_VISIBILITY", hidden }, { frameId }).catch(() => null)
      )
    );
    const ok = replies.filter((r) => r && r.ok);
    if (ok.length === 0) return { ok: true, visible: true, count: 0, nothing: true };
    return { ok: true, visible, count: ok.reduce((s, r) => s + (Number(r.count) || 0), 0) };
  }

  // ショートカット・ポップアップ用: 今の表示状態を反転する
  async function toggleBilingualVisibility(tabId) {
    const status = await getStatus(tabId);
    const visible = Boolean(status && status.bilingualHidden);
    return setBilingualVisibility(tabId, visible);
  }

  global.SJT_FLOW = Object.freeze({
    FlowError,
    describeUrl,
    explainInjectionError,
    buildSession,
    ensureInjected,
    prepare,
    translate,
    aggregate,
    restore,
    cancel,
    getStatus,
    setBilingualVisibility,
    toggleBilingualVisibility
  });
})(globalThis);
