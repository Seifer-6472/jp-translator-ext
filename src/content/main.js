// content script の制御: 状態・実行世代・メッセージ・状態通知ポート
// 状態: idle（未翻訳）/ translating（翻訳中）/ translated（完了）/ partial（一部失敗・中止）/ paused（自動翻訳を停止中）/ error
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.ready) return;

  const C = global.SJT_CONFIG;
  const TF = SJT.textFilter;
  const COL = SJT.collect;
  const AP = SJT.apply;
  const EN = SJT.engines;
  const PL = SJT.pipeline;
  const W = SJT.watch;

  const AUTO_STOP_CODES = new Set([
    "AUTH",
    "QUOTA",
    "BUDGET",
    "AUTO_BUDGET",
    "CONSENT",
    "BLOCKED",
    "NO_KEY",
    "PERMISSION_REQUIRED",
    "CONTEXT_INVALIDATED"
  ]);
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  function emptyStats() {
    return {
      applied: 0,
      failed: 0,
      apiCalls: 0,
      cacheHits: 0,
      billedChars: 0,
      usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 }
    };
  }

  const state = {
    status: "idle",
    gen: 0, // 実行世代: 翻訳開始・中止・復元のたびに増やし、古い処理の結果を捨てる（B-04）
    session: null,
    plan: null, // service worker から受け取った実行計画（段の並びなど）
    stages: [], // 実行する段（内蔵AI が使えないと分かった段は以降の自動翻訳から外す）
    enginesUsed: [],
    pageLang: "",
    filter: null,
    failures: new PL.FailureMemo(),
    budget: new PL.AutoBudget(),
    stats: emptyStats(),
    notes: [],
    warning: null,
    error: null,
    progress: null,
    autoFailures: 0,
    shadowRoots: new Set()
  };

  let watcher = null;
  const ports = new Set();

  // 自動翻訳（動的追加・スクロール・選択肢）の直列実行キュー
  let busy = false;
  let queuedRoots = new Set();
  let queuedFull = false;
  let queuedLazyAnchors = new Set();
  let queuedUnits = [];

  function addNote(text) {
    if (text && !state.notes.includes(text)) state.notes.push(text);
  }

  function usedEngineLabel() {
    const s = state.session;
    if (!s) return "";
    const list = state.enginesUsed.length ? state.enginesUsed : state.stages.slice(0, 1).map((st) => st.id);
    const engines = list.map((e) => EN.label(e, s)).join(" → ");
    const mode = (C.DISPLAY_MODES[s.displayMode] || C.DISPLAY_MODES.bilingual).label;
    return engines ? `${engines}・${mode}` : mode;
  }

  function snapshot() {
    return {
      state: state.status,
      usedEngine: usedEngineLabel(),
      count: state.stats.applied,
      failed: state.stats.failed,
      deferred: watcher ? watcher.pendingCount() : 0,
      apiCalls: state.stats.apiCalls,
      cacheHits: state.stats.cacheHits,
      billedChars: state.stats.billedChars,
      usage: { ...state.stats.usage },
      progress: state.progress,
      notes: state.notes.slice(),
      warning: state.warning,
      error: state.error,
      watching: Boolean(watcher && watcher.active),
      displayMode: state.session ? state.session.displayMode : null,
      bilingualCount: AP.bilingualCount(),
      bilingualHidden: AP.isBilingualHidden()
    };
  }

  function broadcast() {
    if (ports.size === 0) return;
    const status = snapshot();
    for (const port of ports) {
      try {
        port.postMessage({ type: "status", status });
      } catch {
        ports.delete(port);
      }
    }
  }

  function addSummary(summary, { auto = false } = {}) {
    const st = state.stats;
    st.applied += summary.applied;
    st.failed += summary.failed;
    st.apiCalls += summary.apiCalls;
    st.cacheHits += summary.cacheHits;
    st.billedChars += summary.billedChars;
    st.usage.inputTokens += summary.usage.inputTokens;
    st.usage.outputTokens += summary.usage.outputTokens;
    st.usage.thoughtTokens += summary.usage.thoughtTokens;
    for (const e of summary.enginesUsed) if (!state.enginesUsed.includes(e)) state.enginesUsed.push(e);
    // 内蔵AI の段が使えなかった場合は以降の自動翻訳でも試さない（モデル未取得・非対応、または初回翻訳での全失敗）
    const drop = new Set(summary.disabled);
    if (!auto) {
      for (const id of summary.fallbackFrom) {
        if (id === "builtin-translator" && !state.enginesUsed.includes(id)) drop.add(id);
      }
    }
    if (drop.size) state.stages = state.stages.filter((st) => !drop.has(st.id));
    // 外部 API への送信は必ず明示する（S-03）
    const localTried = summary.fallbackFrom.some((id) => EN.isLocal(id));
    for (const e of summary.enginesUsed) {
      if (!EN.isExternal(e)) continue;
      const svc = C.PROVIDERS[e].service;
      const name = EN.label(e, state.session);
      if (localTried) addNote(`Chrome内蔵AIで翻訳できなかった部分は ${name} で翻訳しました（${svc}へ送信）。`);
      else if (state.session.engine === "auto" && !state.plan.stages.some((st) => EN.isLocal(st.id))) {
        const reason = state.plan.downloadNeeded ? "Chrome内蔵AIの言語モデルが未取得のため" : "Chrome内蔵AIをこの環境・言語で使えないため";
        addNote(`${reason} ${name} で翻訳しました（${svc}へ送信）。`);
      }
    }
    if (summary.downloadNeeded.length) addNote(downloadNote(summary.downloadNeeded));
  }

  function langLabel(lang) {
    return (C.TARGET_LANGS[lang] && C.TARGET_LANGS[lang].name) || C.SOURCE_LANGS[lang] || lang;
  }

  function downloadNote(langs) {
    const target = langLabel(state.session ? state.session.targetLang : C.DEFAULT_TARGET_LANG);
    const pairs = langs.slice(0, 3).map((l) => `${langLabel(l)}→${target}`).join("・");
    return `Chrome内蔵AIの言語モデル（${pairs}）が未取得です。ポップアップの「翻訳する」から取得すると、端末内で翻訳できます。`;
  }

  function scanOptions() {
    return {
      displayMode: state.session.displayMode,
      markupStyle: state.stages.map((st) => st.meta.markupStyle).find(Boolean) || null,
      filter: state.filter,
      ownerOf: AP.ownerOf,
      attrOwned: AP.attrOwned,
      isOwnElement: AP.isOwnElement,
      isFailedText: (t) => state.failures.has(t),
      isVolatile: AP.isVolatile,
      noteHidden: watcher ? watcher.noteHidden : undefined,
      // 文章の <pre>（古い RFC・プレーンテキストの文書）を段落ごとに訳すための DOM 操作（dom-apply が記録して復元する）
      lazy: state.session.lazyTranslate,
      mutate: AP.mutate,
      splitText: AP.splitText,
      insertProseMark: AP.insertProseMark,
      isProseMark: AP.isProseMark,
      proseOriginal: AP.proseOriginal
    };
  }

  function pipelineContext(gen, auto) {
    return {
      session: state.session,
      stages: state.stages,
      plan: state.plan,
      pageLang: state.pageLang,
      isCurrent: () => state.gen === gen && (!auto || canAuto()),
      auto,
      budget: state.budget,
      failures: state.failures,
      collectOpts: { filter: state.filter, isFailedText: (t) => state.failures.has(t) },
      onProgress: auto
        ? null
        : (p) => {
            state.progress = p;
            broadcast();
          }
    };
  }

  function stopWatcher() {
    if (watcher) watcher.stop();
    watcher = null;
    queuedRoots = new Set();
    queuedFull = false;
    queuedLazyAnchors = new Set();
    queuedUnits = [];
  }

  function pruneShadowRoots() {
    for (const sr of state.shadowRoots) {
      if (!sr.host || !sr.host.isConnected) state.shadowRoots.delete(sr);
    }
  }

  function restoreInternal({ releaseSessions = true } = {}) {
    state.gen += 1;
    stopWatcher();
    const hadSession = Boolean(state.session);
    AP.restoreAll();
    // service worker 側の推論を打ち切り、必要なら内蔵AI のセッションを解放してもらう（B-09）
    if (hadSession && state.stages.some((st) => EN.isLocal(st.id))) EN.dispose({ releaseSessions });
    state.status = "idle";
    state.session = null;
    state.plan = null;
    state.stages = [];
    state.enginesUsed = [];
    state.stats = emptyStats();
    state.notes = [];
    state.warning = null;
    state.error = null;
    state.progress = null;
    state.autoFailures = 0;
    state.shadowRoots = new Set();
  }

  function canAuto() {
    return (state.status === "translated" || state.status === "partial") && Boolean(watcher && watcher.active);
  }

  function pauseAuto(reason) {
    if (watcher) watcher.pause();
    queuedRoots = new Set();
    queuedFull = false;
    queuedLazyAnchors = new Set();
    queuedUnits = [];
    state.status = "paused";
    addNote(reason);
    broadcast();
  }

  // --- 自動翻訳 ---

  function kick() {
    if (busy || !canAuto()) return;
    if (!queuedFull && queuedRoots.size === 0 && queuedLazyAnchors.size === 0 && queuedUnits.length === 0) return;
    busy = true;
    runAutoJob()
      .catch((err) => console.warn("[SJT] auto translation failed:", err))
      .finally(() => {
        busy = false;
        kick();
      });
  }

  async function runAutoJob() {
    pruneShadowRoots();
    const gen = state.gen;
    const isCurrent = () => state.gen === gen && canAuto();
    const full = queuedFull;
    const roots = full ? [document.body, ...Array.from(state.shadowRoots)] : Array.from(queuedRoots);
    const lazyAnchors = full ? [] : Array.from(queuedLazyAnchors);
    const extra = queuedUnits;
    queuedRoots = new Set();
    queuedFull = false;
    queuedLazyAnchors = new Set();
    queuedUnits = [];

    let scanned = [];
    if (roots.length) {
      const result = await COL.collect(roots, scanOptions(), isCurrent);
      if (!result || !isCurrent()) return;
      for (const sr of result.shadowRoots) {
        state.shadowRoots.add(sr);
        watcher.observeRoot(sr);
      }
      if (result.deferredRoots.length) watcher.deferVolatile(result.deferredRoots);
      scanned = result.units;
      if (full) watcher.noteFullScanResult(scanned.length > 0);
    }

    let now = extra.slice();
    if (state.session.lazyTranslate) {
      const later = scanned.filter((u) => u.priority >= 2);
      if (later.length) watcher.defer(later);
      const visible = scanned.filter((u) => u.priority < 2);
      watcher.cancelDeferred(new Set(visible.map((u) => u.anchor)));
      now = now.concat(visible);
    } else {
      now = now.concat(scanned);
    }

    // 遅延翻訳は交差した時点の最新の DOM と除外属性から再収集する（CR-02）
    const liveLazy = lazyAnchors.filter((a) => a && a.isConnected && !COL.isInEditable(a));
    if (liveLazy.length) {
      const lazyResult = await COL.collect(liveLazy, scanOptions(), isCurrent);
      if (!lazyResult || !isCurrent()) return;
      for (const sr of lazyResult.shadowRoots) {
        state.shadowRoots.add(sr);
        watcher.observeRoot(sr);
      }
      if (lazyResult.deferredRoots.length) watcher.deferVolatile(lazyResult.deferredRoots);
      now = now.concat(lazyResult.units);
    }
    if (now.length === 0) return;

    const summary = await PL.translateUnits(now, pipelineContext(gen, true));
    if (state.gen !== gen) return;
    addSummary(summary, { auto: true });
    if (summary.applied + summary.same > 0) state.autoFailures = 0;
    else if (summary.failed > 0 && !summary.cancelled) state.autoFailures += 1;

    if (summary.budgetExceeded) {
      pauseAuto(
        `自動翻訳の上限（1分あたり ${C.LIMITS.autoCharsPerMinute.toLocaleString()} 文字・1回あたり ${C.LIMITS.autoCharsPerRun.toLocaleString()} 文字）に達したため、スクロールや更新に合わせた翻訳を停止しました。続けるには「翻訳する」を押してください。`
      );
    } else if (summary.fatal && AUTO_STOP_CODES.has(summary.fatal.code)) {
      pauseAuto("自動翻訳を停止しました: " + summary.fatal.message);
    } else if (state.autoFailures >= C.LIMITS.circuitBreakerFailures) {
      const reason = summary.failureErrors[0] ? "（" + summary.failureErrors[0].message + "）" : "";
      pauseAuto(`自動翻訳が ${state.autoFailures} 回続けて失敗したため停止しました${reason}。`);
    } else {
      broadcast();
    }
  }

  function onFlush(roots, { full }) {
    if (full) {
      queuedFull = true;
      queuedRoots = new Set();
    } else if (!queuedFull) {
      for (const r of roots) queuedRoots.add(r);
      if (queuedRoots.size > 400) {
        queuedFull = true;
        queuedRoots = new Set();
      }
    }
    kick();
  }

  function onLazy(anchors) {
    for (const a of anchors) queuedLazyAnchors.add(a);
    kick();
  }

  function onSelect(select) {
    if (!state.session || !canAuto()) return;
    const ctx = COL.createScanContext(scanOptions());
    if (COL.isControlExcluded(select, ctx)) return;
    const units = COL.optionUnits(select, ctx, true);
    if (units.length === 0) return;
    for (const u of units) {
      u.priority = 0;
      queuedUnits.push(u);
    }
    kick();
  }

  // --- 手動の翻訳 ---

  function isPdfViewer() {
    if (document.contentType === "application/pdf") return true;
    const body = document.body;
    return Boolean(body && body.children.length === 1 && body.querySelector("embed[type='application/pdf']"));
  }

  function fail(code, error, extra = {}) {
    stopWatcher();
    const has = AP.hasRecords();
    if (!has) AP.restoreAll(); // 収集時に作った <pre> の分割・目印も残さない
    state.status = has ? "partial" : "error";
    state.error = error;
    broadcast();
    return { ok: false, code, error, ...extra };
  }

  function cancelledResult() {
    return { ok: false, code: "CANCELLED", error: "翻訳を中止しました。" };
  }

  function sanitizeSession(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    return {
      runId: typeof s.runId === "string" ? s.runId : "",
      displayMode: has(C.DISPLAY_MODES, s.displayMode) ? s.displayMode : "bilingual",
      engine: has(C.ENGINES, s.engine) ? s.engine : "auto",
      sourceLang: has(C.SOURCE_LANGS, s.sourceLang) ? s.sourceLang : "auto",
      targetLang: has(C.TARGET_LANGS, s.targetLang) ? s.targetLang : C.DEFAULT_TARGET_LANG,
      bilingualStyle: has(C.BILINGUAL_STYLES, s.bilingualStyle) ? s.bilingualStyle : "standard",
      geminiStyle: has(C.STYLES, s.geminiStyle) ? s.geminiStyle : "standard",
      geminiModel: typeof s.geminiModel === "string" ? s.geminiModel : C.DEFAULT_GEMINI_MODEL,
      geminiCustomPrompt: typeof s.geminiCustomPrompt === "string" ? s.geminiCustomPrompt : "",
      autoWatch: s.autoWatch !== false,
      lazyTranslate: s.lazyTranslate !== false,
      useCache: s.useCache !== false,
      customSkipTerms: Array.isArray(s.customSkipTerms) ? s.customSkipTerms.filter((t) => typeof t === "string") : []
    };
  }

  function engineName(id) {
    return (C.ENGINES[id] && C.ENGINES[id].label) || id;
  }

  // 実行できる段が 1 つもないときの案内（モデル未取得 > 同意・通信許可 > 非対応）
  function emptyPlanFailure(session, plan) {
    const local = session.engine === "auto" || session.engine === "builtin";
    const pair = `${plan.sourceLangName || langLabel(plan.sourceLang) || "英語"}→${langLabel(session.targetLang)}`;
    if (local && plan.downloadNeeded) {
      return fail(
        "MODEL_DOWNLOAD_REQUIRED",
        `Chrome内蔵AIの言語モデル（${pair}）が未取得です。ツールバーの拡張機能アイコンからポップアップを開き「翻訳する」を押すと、ダウンロードしてから翻訳します。`,
        { sourceLang: plan.sourceLang, downloadTarget: "translator" }
      );
    }
    if (local && plan.promptDownloadable) {
      return fail(
        "MODEL_DOWNLOAD_REQUIRED",
        "Chrome内蔵AI（Gemini Nano）のモデルが未取得です。ツールバーの拡張機能アイコンからポップアップを開くと、ダウンロードできます。",
        { sourceLang: plan.sourceLang, downloadTarget: "prompt" }
      );
    }
    if (session.engine === "auto" && plan.unconsented.length > 0 && !plan.blocked) {
      const e = plan.unconsented[0];
      return fail(
        "CONSENT_REQUIRED",
        `Chrome内蔵AIがこの環境（${pair}）では使えません。${engineName(e)} で翻訳するには送信への同意と通信の許可が必要です。`,
        { engine: e }
      );
    }
    const blockedNote = plan.blocked ? "このサイトは外部APIに送信しない設定のため、Gemini / DeepL は使えません。" : "";
    return fail(
      "NO_ENGINE",
      `Chrome内蔵AIがこのブラウザ・言語（${pair}）では使えません。${blockedNote || "設定ページで Gemini または DeepL の APIキーを設定すると翻訳できます。"}`
    );
  }

  async function runTranslation(rawSession) {
    // 前回の翻訳（途中までのものを含む）を戻してから始める（B-04。再翻訳時は内蔵AI のセッションを使い回す）
    restoreInternal({ releaseSessions: false });
    const gen = state.gen;
    const isCurrent = () => state.gen === gen;
    const session = sanitizeSession(rawSession);
    state.session = session;
    state.status = "translating";
    state.progress = { done: 0, total: 0, applied: 0 };
    broadcast();

    if (isPdfViewer()) return fail("PDF", "PDF ビューアで表示中の文書は拡張機能から読み取れないため翻訳できません。");
    const root = document.body;
    if (!root || root.localName === "frameset") {
      state.status = "idle";
      broadcast();
      return { ok: true, state: "idle", count: 0, deferred: 0, failed: 0, empty: true, usedEngine: "", notes: [] };
    }

    state.pageLang = TF.baseLang(document.documentElement && document.documentElement.getAttribute("lang"));
    const sample = COL.sampleText(root);
    state.filter = TF.createContext({
      skipTerms: session.customSkipTerms,
      pageLang: state.pageLang,
      targetLang: session.targetLang,
      pageLooksJapanese: TF.looksJapanese(sample)
    });
    state.failures = new PL.FailureMemo();
    state.budget = new PL.AutoBudget();
    AP.configure({ bilingualStyle: session.bilingualStyle, targetLang: session.targetLang });

    let plan;
    try {
      plan = await EN.plan(session, { pageLang: state.pageLang, sample });
    } catch (err) {
      if (!isCurrent()) return cancelledResult();
      return fail((err && err.code) || "NO_RESPONSE", (err && err.message) || "翻訳の準備ができませんでした。");
    }
    if (!isCurrent()) return cancelledResult();
    state.plan = plan;
    if (plan.stages.length === 0) return emptyPlanFailure(session, plan);
    state.stages = plan.stages.slice();
    if (plan.blocked && session.engine === "auto") {
      addNote("このサイトは外部APIに送信しない設定のため、Chrome内蔵AIだけで翻訳します。");
    }
    if (plan.styleIgnored) {
      addNote(
        `翻訳スタイル・追加指示は、Chrome内蔵AI（文脈重視・Gemini Nano）か Gemini API で反映されます。この環境では使えないため、標準の訳で表示しています。`
      );
    }
    if (plan.downloadNeeded && !plan.stages.some((st) => st.id === "builtin-translator")) addNote(downloadNote([plan.sourceLang || "en"]));

    // 監視は収集の前に始める（翻訳中に起きたページの変化も取りこぼさない）
    watcher = W.createWatcher({ onFlush, onLazy, onSelect });
    watcher.start({ root, watchMutations: session.autoWatch, lazy: session.lazyTranslate });

    const result = await COL.collect([root], scanOptions(), isCurrent);
    if (!isCurrent()) return cancelledResult();
    if (!result) return cancelledResult();
    for (const sr of result.shadowRoots) {
      state.shadowRoots.add(sr);
      watcher.observeRoot(sr);
    }

    let now = result.units;
    let deferred = 0;
    if (session.lazyTranslate) {
      now = result.units.filter((u) => u.priority < 2);
      deferred = watcher.defer(result.units.filter((u) => u.priority >= 2));
    }

    const summary = await PL.translateUnits(now, pipelineContext(gen, false));
    if (!isCurrent()) return cancelledResult();
    addSummary(summary, { auto: false });
    state.progress = null;

    const succeeded = summary.applied + summary.same;
    if (now.length > 0 && succeeded === 0 && (summary.failed > 0 || summary.fatal)) {
      const err = summary.fatal || summary.errors[0];
      if (
        session.engine === "auto" &&
        !plan.blocked &&
        plan.unconsented.length > 0 &&
        !summary.enginesUsed.some((e) => EN.isExternal(e))
      ) {
        const e = plan.unconsented[0];
        return fail(
          "CONSENT_REQUIRED",
          `Chrome内蔵AIでの翻訳に失敗しました（${(err && err.message) || "利用不可"}）。${engineName(e)} で翻訳するには送信への同意と通信の許可が必要です。`,
          { engine: e }
        );
      }
      const extra =
        err && err.code === "MODEL_DOWNLOAD_REQUIRED"
          ? { sourceLang: plan.sourceLang, downloadTarget: summary.downloadNeeded.length ? "translator" : "prompt" }
          : {};
      return fail((err && err.code) || "FAILED", (err && err.message) || "翻訳できませんでした。", extra);
    }

    if (summary.failed > 0) {
      const reason = summary.failureErrors[0] ? `（${summary.failureErrors[0].message}）` : "";
      state.warning = `一部（${summary.failed}箇所）を翻訳できませんでした${reason}。`;
    }
    state.status = summary.failed > 0 || summary.fatal ? "partial" : "translated";
    if (summary.budgetExceeded) addNote("1 日の上限に近いため一部を翻訳しませんでした。");
    if (summary.fatal && AUTO_STOP_CODES.has(summary.fatal.code)) {
      if (watcher) watcher.pause();
      addNote("自動翻訳を停止しました: " + summary.fatal.message);
    }
    if (deferred > 0) addNote(`画面から離れた ${deferred} 箇所は、スクロールして近づいたときに翻訳します。`);
    if (session.engine === "auto" && plan.unconsented.length > 0 && summary.failed > 0) {
      const names = plan.unconsented.map((e) => engineName(e)).join(" / ");
      addNote(`${names} は送信への同意・通信の許可がないため使いませんでした。`);
    }
    broadcast();
    kick(); // 翻訳中に溜まったページの変化・スクロール分を処理する

    return {
      ok: true,
      state: state.status,
      usedEngine: usedEngineLabel(),
      count: summary.applied,
      deferred: watcher ? watcher.pendingCount() : 0,
      failed: summary.failed,
      apiCalls: summary.apiCalls,
      cacheHits: summary.cacheHits,
      billedChars: summary.billedChars,
      usage: summary.usage,
      notes: state.notes.slice(),
      warning: state.warning,
      empty: result.units.length === 0
    };
  }

  function cancel() {
    if (state.status === "idle") return { ok: true };
    state.gen += 1;
    stopWatcher();
    if (state.stages.some((st) => EN.isLocal(st.id))) EN.dispose({ releaseSessions: false }); // service worker 側の推論も打ち切る
    state.progress = null;
    const has = AP.hasRecords();
    if (!has) AP.restoreAll(); // 収集時に作った <pre> の分割・目印も残さない
    state.status = has ? "partial" : "idle";
    if (state.status === "partial") addNote("翻訳を中止しました（翻訳済みの部分はそのまま表示しています）。");
    broadcast();
    return { ok: true };
  }

  function restore() {
    restoreInternal();
    broadcast();
    return { ok: true };
  }

  // 対訳の訳文だけを隠す／表示する（DOM はそのまま・再翻訳しない）
  function setBilingualHidden(hidden) {
    AP.setBilingualHidden(Boolean(hidden));
    broadcast();
    return { ok: true, hidden: AP.isBilingualHidden(), count: AP.bilingualCount() };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string" || sender.id !== chrome.runtime.id) return false;
    switch (msg.type) {
      case "TRANSLATE_PAGE":
        runTranslation(msg.session).then(sendResponse, (err) => {
          console.error("[SJT] translation failed:", err);
          sendResponse(fail("ERROR", "翻訳中にエラーが発生しました（" + String((err && err.message) || err).slice(0, 160) + "）。"));
        });
        return true;
      case "CANCEL":
        sendResponse(cancel());
        return false;
      case "RESTORE_PAGE":
        sendResponse(restore());
        return false;
      case "GET_STATUS":
        sendResponse(snapshot());
        return false;
      case "TOGGLE_BILINGUAL_VISIBILITY":
        sendResponse(setBilingualHidden(typeof msg.hidden === "boolean" ? msg.hidden : !AP.isBilingualHidden()));
        return false;
      default:
        return false;
    }
  });

  // ポップアップが開いている間、翻訳の進み具合と状態を送る
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== C.STATUS_PORT_NAME) return;
    if (port.sender && port.sender.id !== chrome.runtime.id) {
      port.disconnect();
      return;
    }
    ports.add(port);
    port.onDisconnect.addListener(() => ports.delete(port));
    try {
      port.postMessage({ type: "status", status: snapshot() });
    } catch {
      ports.delete(port);
    }
  });

  SJT.main = Object.freeze({ snapshot, setBilingualHidden });
  SJT.ready = true;
})(globalThis);
