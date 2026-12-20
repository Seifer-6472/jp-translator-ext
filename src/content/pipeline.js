// 翻訳の実行: 重複排除 → 長文分割 → バッチ化 → 送信 → 適用
// ・service worker から受け取った実行計画の段（stage）を順に試し、訳せなかった単位だけを次の段へ回す
//   （段の accepts: plain = タグを含まない単位だけ / markup = インラインタグを含む段落だけ / all = すべて）
// ・送信前・応答後に実行世代を確認し、復元・中止・再実行の後に古い訳を適用しない（B-04）
// ・UI 部品と本文は別のバッチにする（本文中の指示文が UI の訳に影響しないように: S-05）
// ・自動翻訳（スクロール・動的追加）は外部 API の文字数予算の範囲でだけ行う（S-02）
// ・手動の翻訳では各段の最初の 1 バッチだけ小さくし、最初の訳が出るまでの時間を縮める（TTFT）
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.pipeline) return;

  const C = global.SJT_CONFIG;
  const MK = SJT.markup;
  const AP = SJT.apply;
  const COL = SJT.collect;
  const EN = SJT.engines;
  const S = AP.STATUS;

  // この段の失敗は、以降の自動翻訳でもその段を使わない（毎回失敗する呼び出しを繰り返さない）
  const DISABLE_STAGE_CODES = new Set(["BUILTIN_UNSUPPORTED", "BUILTIN_UNAVAILABLE", "MODEL_DOWNLOAD_REQUIRED"]);
  // 1 日の上限・送信先の制限などはどの段でも同じなので、次の段に切り替えない
  const STOP_ALL_CODES = new Set(["BUDGET", "AUTO_BUDGET", "BLOCKED", "CONTEXT_INVALIDATED"]);

  // 自動翻訳の文字数予算（1 分あたり・1 回の「翻訳する」あたり）
  class AutoBudget {
    constructor(perMinute = C.LIMITS.autoCharsPerMinute, perRun = C.LIMITS.autoCharsPerRun) {
      this.perMinute = perMinute;
      this.perRun = perRun;
      this.used = 0;
      this.window = []; // [時刻, 文字数]
    }

    tryConsume(chars) {
      const t = Date.now();
      this.window = this.window.filter(([at]) => t - at < 60000);
      const lastMinute = this.window.reduce((s, [, n]) => s + n, 0);
      if (this.used + chars > this.perRun || lastMinute + chars > this.perMinute) return false;
      this.used += chars;
      this.window.push([t, chars]);
      return true;
    }
  }

  // 同じ文章の失敗回数（上限に達した文章は自動翻訳で再送しない）
  class FailureMemo {
    constructor(limit = C.LIMITS.maxFailuresPerText) {
      this.limit = limit;
      this.counts = new Map();
    }

    note(text) {
      if (this.counts.size > 5000) this.counts.clear();
      this.counts.set(text, (this.counts.get(text) || 0) + 1);
    }

    has(text) {
      return (this.counts.get(text) || 0) >= this.limit;
    }
  }

  function newSummary() {
    return {
      applied: 0,
      same: 0,
      failed: 0,
      skipped: 0,
      apiCalls: 0,
      cacheHits: 0,
      billedChars: 0,
      usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 },
      enginesUsed: [], // 1 箇所以上を訳せた段の ID
      triedStages: [], // 単位を 1 つ以上受け持った段の ID
      fallbackFrom: [], // 訳せなかった単位を次の段へ回した段の ID（実際に試した段だけ）
      disabled: [], // 以降の自動翻訳で使わない段の ID
      downloadNeeded: [], // 内蔵AI の言語モデルが未取得だった原文の言語
      errors: [],
      failureErrors: [], // 最後に未解決の単位を残した段のエラー（「一部を翻訳できませんでした」の理由に使う）
      fatal: null,
      budgetExceeded: false,
      cancelled: false
    };
  }

  function addUsage(summary, res) {
    summary.apiCalls += Number(res.apiCalls) || 0;
    summary.cacheHits += Number(res.cacheHits) || 0;
    summary.billedChars += Number(res.billedChars) || 0;
    if (res.usage) {
      summary.usage.inputTokens += Number(res.usage.inputTokens) || 0;
      summary.usage.outputTokens += Number(res.usage.outputTokens) || 0;
      summary.usage.thoughtTokens += Number(res.usage.thoughtTokens) || 0;
    }
  }

  // インラインタグを含む段落そのもの、またはそこからテキストノードごとに分けた単位か
  function isMarkupOrigin(u) {
    return (u.kind === "run" && u.format === "markup") || Boolean(u._parentUnit);
  }

  function stageAccepts(stage, u) {
    if (stage.accepts === "plain") return !isMarkupOrigin(u);
    if (stage.accepts === "markup") return isMarkupOrigin(u);
    return true;
  }

  // マークアップ単位をテキストノードごとの単位に分ける（元の段落を _parentUnit で覚えておく）
  function splitToTextNodes(u, ctx) {
    const parent = u._parentUnit || u;
    return COL.fallbackUnits(u, ctx.collectOpts).map((s) => {
      s._parentUnit = parent;
      return s;
    });
  }

  // 段に合わせて送る文字列を決める（タグを扱えない段はテキストノードごとに分ける）
  function prepareWork(units, stage, ctx) {
    const style = stage.meta.markupStyle;
    const work = [];
    for (const u of units) {
      if (u.kind === "run" && u.format === "markup") {
        if (style) {
          work.push({ unit: u, text: u.markupStyle === style ? u.text : MK.serialize(u.root, style), format: "markup" });
        } else {
          const subs = splitToTextNodes(u, ctx);
          ctx.progress.total += subs.length - 1;
          for (const s of subs) work.push({ unit: s, text: s.text, format: "plain" });
        }
      } else {
        work.push({ unit: u, text: u.text, format: "plain" });
      }
    }
    return work;
  }

  function buildJobs(work, stage, ctx, fallbackQueue) {
    const jobs = new Map();
    for (const w of work) {
      const key = w.format + "\u0000" + w.text;
      let job = jobs.get(key);
      if (!job) {
        job = { text: w.text, format: w.format, group: "body", units: [], priority: 9, hint: w.unit.langHint || "" };
        jobs.set(key, job);
      }
      job.units.push(w.unit);
      if (w.unit.group === "ui") job.group = "ui";
      job.priority = Math.min(job.priority, w.unit.priority);
    }
    const maxPiece = Math.max(200, stage.meta.batch.maxChars - 100);
    const out = [];
    for (const job of jobs.values()) {
      const parts = job.text.length > maxPiece ? MK.splitForLength(job.text, maxPiece, job.format === "markup") : [job.text];
      if (!parts) {
        // タグの外側で切れない長いマークアップはテキストノードごとに訳す
        for (const u of job.units) {
          const subs = splitToTextNodes(u, ctx);
          ctx.progress.total += subs.length - 1;
          for (const s of subs) fallbackQueue.push(s);
        }
        continue;
      }
      job.parts = parts;
      job.results = new Array(parts.length).fill(undefined);
      job.error = null;
      out.push(job);
    }
    return out;
  }

  function buildBatches(jobs, stage, ctx) {
    const { maxChars, maxItems, firstBatch } = stage.meta.batch;
    const buckets = new Map();
    for (const job of jobs) {
      const key = job.group + "|" + job.format;
      if (!buckets.has(key)) buckets.set(key, []);
      job.parts.forEach((text, idx) => buckets.get(key).push({ job, idx, text }));
    }
    const batches = [];
    for (const pieces of buckets.values()) {
      pieces.sort((a, b) => a.job.priority - b.job.priority);
      let current = [];
      let chars = 0;
      for (const p of pieces) {
        const size = p.text.length + 4;
        if (current.length > 0 && (current.length >= maxItems || chars + size > maxChars)) {
          batches.push(current);
          current = [];
          chars = 0;
        }
        current.push(p);
        chars += size;
      }
      if (current.length) batches.push(current);
    }
    const minPriority = (b) => Math.min(...b.map((p) => p.job.priority));
    batches.sort((a, b) => minPriority(a) - minPriority(b));

    // 最初の 1 バッチ（画面内の要素から並ぶ）だけ小さく分け、最初の訳を早く表示する
    if (firstBatch && !ctx.auto && batches.length > 0 && !ctx.firstBatchDone.has(stage.id)) {
      ctx.firstBatchDone.add(stage.id);
      const head = batches[0];
      let n = 0;
      let chars = 0;
      while (n < head.length && n < firstBatch.maxItems) {
        const size = head[n].text.length + 4;
        if (n > 0 && chars + size > firstBatch.maxChars) break;
        chars += size;
        n++;
      }
      if (n < head.length) batches.splice(0, 1, head.slice(0, n), head.slice(n));
    }
    return batches;
  }

  function sendBatch(stage, batch, ctx) {
    return EN.translate(
      stage,
      batch.map((p) => ({ text: p.text, hint: p.job.hint })),
      batch[0].job.format,
      ctx
    );
  }

  function applyJob(job, translation, ctx, summary, fallbackQueue, parentHasSuccess) {
    for (const unit of job.units) {
      if (!ctx.isCurrent()) return;
      let status;
      try {
        status = AP.applyUnit(unit, translation, { displayMode: ctx.session.displayMode });
      } catch (err) {
        console.warn("[SJT] apply failed:", err);
        status = S.EMPTY;
      }
      if (status === S.APPLIED) {
        summary.applied++;
        ctx.progress.done++;
        if (unit._parentUnit) parentHasSuccess.add(unit._parentUnit);
      } else if (status === S.SAME) {
        summary.same++;
        ctx.progress.done++;
        if (unit._parentUnit) parentHasSuccess.add(unit._parentUnit);
      } else if (status === S.STALE || status === S.EXCLUDED) {
        summary.skipped++;
        ctx.progress.done++;
      } else if (status === S.FALLBACK) {
        const subs = splitToTextNodes(unit, ctx);
        ctx.progress.total += subs.length - 1;
        for (const s of subs) fallbackQueue.push(s);
      } else {
        summary.failed++;
        ctx.progress.done++;
        ctx.failures.note(unit.text);
      }
    }
  }

  function unitStillValid(u, summary) {
    if (!AP.isUnitStillAllowed(u)) {
      summary.skipped++;
      return false;
    }
    if (u.kind === "attr") {
      if (AP.currentAttrText(u.el, u.attr).replace(/\s+/g, " ").trim() !== u.text) {
        summary.skipped++;
        return false;
      }
      return true;
    }
    if (!AP.runIntact(u)) {
      summary.skipped++;
      return false;
    }
    return true;
  }

  function noteResponse(summary, res) {
    if (res.warning && res.warning.message) {
      summary.errors.push(new EN.EngineError(res.warning.code || "LOCAL_ERROR", String(res.warning.message)));
    }
    if (Array.isArray(res.downloadNeeded)) {
      for (const lang of res.downloadNeeded) {
        if (typeof lang === "string" && !summary.downloadNeeded.includes(lang)) summary.downloadNeeded.push(lang);
      }
    }
  }

  // 1 つの段で 1 巡分を訳す。訳せなかった単位（次の段に回すもの）を返す
  async function runPass(stage, units, ctx, summary, fallbackQueue) {
    const rawUnresolved = [];
    const parentHasSuccess = new WeakSet();
    const jobs = buildJobs(prepareWork(units, stage, ctx), stage, ctx, fallbackQueue);
    const batches = buildBatches(jobs, stage, ctx);
    if (batches.length === 0) return rawUnresolved;
    ctx.reportProgress();

    const settle = (job) => {
      if (job.results.some((r) => r === undefined)) return;
      if (job.units.length === 0) {
        ctx.reportProgress();
        return;
      }
      if (job.results.some((r) => r === null)) {
        // マークアップで訳が返らなかったものはテキストノードごとに再挑戦し、それ以外は次の段へ
        if (job.format === "markup" && !job.error) {
          for (const u of job.units) {
            const subs = splitToTextNodes(u, ctx);
            ctx.progress.total += subs.length - 1;
            for (const s of subs) fallbackQueue.push(s);
          }
        } else {
          for (const u of job.units) rawUnresolved.push(u);
        }
      } else {
        const translation = job.results.length > 1 ? MK.joinParts(job.results) : job.results[0];
        applyJob(job, translation, ctx, summary, fallbackQueue, parentHasSuccess);
      }
      ctx.reportProgress();
    };

    let next = 0;
    let stopped = false;
    const worker = async () => {
      while (next < batches.length && !stopped) {
        if (!ctx.isCurrent()) {
          summary.cancelled = true;
          stopped = true;
          return;
        }
        const batch = batches[next++];
        // 並列待ちの間に無効・変更された単位を送信直前に取り除く（CR-02 / CR-03）
        const activeBatch = [];
        for (const p of batch) {
          const beforeLen = p.job.units.length;
          p.job.units = p.job.units.filter((u) => unitStillValid(u, summary));
          const dropped = beforeLen - p.job.units.length;
          if (dropped > 0) ctx.progress.done += dropped;
          if (p.job.units.length > 0) activeBatch.push(p);
          else p.job.results[p.idx] = null;
        }
        if (activeBatch.length === 0) {
          for (const job of new Set(batch.map((p) => p.job))) settle(job);
          continue;
        }
        let res;
        try {
          res = await sendBatch(stage, activeBatch, ctx);
        } catch (err) {
          if (!ctx.isCurrent()) {
            summary.cancelled = true;
            stopped = true;
            return;
          }
          if (err && err.code === "AUTO_BUDGET") summary.budgetExceeded = true;
          summary.errors.push(err);
          if (err && err.fatal) {
            summary.fatal = err;
            stopped = true;
            if (DISABLE_STAGE_CODES.has(err.code) && !summary.disabled.includes(stage.id)) summary.disabled.push(stage.id);
          }
          for (const p of activeBatch) {
            p.job.error = err;
            p.job.results[p.idx] = null;
          }
          for (const job of new Set(batch.map((p) => p.job))) settle(job);
          continue;
        }
        if (!ctx.isCurrent()) {
          summary.cancelled = true;
          stopped = true;
          return;
        }
        addUsage(summary, res);
        noteResponse(summary, res);
        activeBatch.forEach((p, i) => {
          const t = res.translations[i];
          p.job.results[p.idx] = typeof t === "string" && t.trim() ? t : null;
        });
        for (const job of new Set(batch.map((p) => p.job))) settle(job);
      }
    };
    const n = Math.min(stage.meta.batch.concurrency, batches.length);
    await Promise.all(Array.from({ length: n }, worker));

    // 送信されなかったバッチ（中止・予算超過・致命的エラー）の単位は未処理として返す
    for (const job of jobs) {
      if (job.results.some((r) => r === undefined)) for (const u of job.units) rawUnresolved.push(u);
    }
    // タグを扱えない段（Translator API）で段落の全テキストノードが未解決だった場合は、
    // 元のマークアップ単位のまま次の段へ回す（次の段がタグを扱えるなら段落ごと訳せる: AG-02）
    const parentCounts = new Map();
    for (const u of rawUnresolved) {
      if (!stage.meta.markupStyle && u._parentUnit && !parentHasSuccess.has(u._parentUnit)) {
        parentCounts.set(u._parentUnit, (parentCounts.get(u._parentUnit) || 0) + 1);
      }
    }
    const unresolved = [];
    const pushedParents = new Set();
    for (const u of rawUnresolved) {
      if (!stage.meta.markupStyle && u._parentUnit && !parentHasSuccess.has(u._parentUnit)) {
        if (!pushedParents.has(u._parentUnit)) {
          pushedParents.add(u._parentUnit);
          const k = parentCounts.get(u._parentUnit);
          if (k > 1) ctx.progress.total -= k - 1;
          unresolved.push(u._parentUnit);
        }
      } else {
        unresolved.push(u);
      }
    }
    return unresolved;
  }

  // ctx: { session, stages, plan, pageLang, isCurrent, auto, budget, failures, collectOpts, onProgress }
  async function translateUnits(units, ctx) {
    const summary = newSummary();
    ctx.progress = { done: 0, total: units.length };
    ctx.firstBatchDone = new Set();
    let lastReport = 0;
    ctx.reportProgress = () => {
      const t = Date.now();
      if (!ctx.onProgress || t - lastReport < C.LIMITS.statusThrottleMs) return;
      lastReport = t;
      const total = Math.max(0, ctx.progress.total);
      const done = Math.min(total, Math.max(0, ctx.progress.done));
      ctx.onProgress({ done, total, applied: summary.applied });
    };

    const stages = ctx.stages || [];
    let pending = units;
    for (let si = 0; si < stages.length && pending.length > 0; si++) {
      const stage = stages[si];
      const accepted = [];
      const passed = [];
      for (const u of pending) (stageAccepts(stage, u) ? accepted : passed).push(u);
      if (accepted.length === 0) continue; // この段が受け持つ単位がない（試していない段は fallbackFrom に含めない）
      if (!summary.triedStages.includes(stage.id)) summary.triedStages.push(stage.id);

      summary.fatal = null;
      const errorsBefore = summary.errors.length;
      let queue = accepted;
      const unresolved = [];
      let rounds = 0;
      while (queue.length > 0 && ctx.isCurrent()) {
        if (rounds >= 3) {
          // テキストノードごとの再挑戦を繰り返しても残った単位は次の段へ
          for (const u of queue) unresolved.push(u);
          break;
        }
        rounds++;
        const fallbackQueue = [];
        const before = summary.applied + summary.same;
        const left = await runPass(stage, queue, ctx, summary, fallbackQueue);
        if (summary.applied + summary.same > before && !summary.enginesUsed.includes(stage.id)) summary.enginesUsed.push(stage.id);
        for (const u of left) unresolved.push(u);
        if (summary.fatal || summary.budgetExceeded || summary.cancelled) {
          for (const u of fallbackQueue) unresolved.push(u);
          break;
        }
        queue = fallbackQueue;
      }
      pending = passed.concat(unresolved);
      // 前の段で失敗しても後の段で訳せた単位の理由は出さない（最後に訳し残した段の理由だけを残す）
      if (unresolved.length > 0) summary.failureErrors = summary.errors.slice(errorsBefore);
      if (!ctx.isCurrent()) {
        summary.cancelled = true;
        break;
      }
      if (summary.budgetExceeded) break;
      if (summary.fatal && STOP_ALL_CODES.has(summary.fatal.code)) break;
      if (unresolved.length > 0 && !summary.fallbackFrom.includes(stage.id)) summary.fallbackFrom.push(stage.id);
    }
    if (!summary.cancelled && !summary.budgetExceeded) {
      for (const u of pending) {
        summary.failed++;
        ctx.failures.note(u.text);
      }
    }
    ctx.progress.done = ctx.progress.total;
    if (ctx.onProgress) ctx.onProgress({ done: ctx.progress.done, total: ctx.progress.total, applied: summary.applied });
    return summary;
  }

  SJT.pipeline = Object.freeze({ AutoBudget, FailureMemo, translateUnits, stageAccepts, isMarkupOrigin });
})(globalThis);
