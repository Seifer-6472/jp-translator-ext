// 翻訳の実行: 重複排除 → 長文分割 → バッチ化 → 並列送信 → 適用
// ・送信前・応答後に実行世代を確認し、復元・中止・再実行の後に古い訳を適用しない（B-04）
// ・UI 部品と本文は別のバッチにする（本文中の指示文が UI の訳に影響しないように: S-05）
// ・自動翻訳（スクロール・動的追加）は外部 API の文字数予算の範囲でだけ行う（S-02）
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
      enginesUsed: [],
      fallbackFrom: [],
      errors: [],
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

  // エンジンに合わせて送る文字列を決める（内蔵AI はタグを扱えないためテキストノードごとに分ける）
  function prepareWork(units, engine, ctx) {
    const style = EN.markupStyleFor(engine);
    const work = [];
    for (const u of units) {
      if (u.kind === "run" && u.format === "markup") {
        if (style) {
          work.push({ unit: u, text: u.markupStyle === style ? u.text : MK.serialize(u.root, style), format: "markup" });
        } else {
          for (const s of COL.fallbackUnits(u, ctx.collectOpts)) {
            s._parentUnit = u;
            work.push({ unit: s, text: s.text, format: "plain" });
          }
        }
      } else {
        work.push({ unit: u, text: u.text, format: "plain" });
      }
    }
    return work;
  }

  function buildJobs(work, engine, ctx, fallbackQueue) {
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
    const maxPiece = Math.max(200, C.BATCH[engine].maxChars - 100);
    const out = [];
    for (const job of jobs.values()) {
      const parts = job.text.length > maxPiece ? MK.splitForLength(job.text, maxPiece, job.format === "markup") : [job.text];
      if (!parts) {
        // タグの外側で切れない長いマークアップはテキストノードごとに訳す
        for (const u of job.units) for (const s of COL.fallbackUnits(u, ctx.collectOpts)) fallbackQueue.push(s);
        continue;
      }
      job.parts = parts;
      job.results = new Array(parts.length).fill(undefined);
      job.error = null;
      out.push(job);
    }
    return out;
  }

  function buildBatches(jobs, engine) {
    const { maxChars, maxItems } = C.BATCH[engine];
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
    return batches;
  }

  async function sendBatch(engine, batch, ctx) {
    const texts = batch.map((p) => p.text);
    if (engine === "builtin") {
      const r = await EN.translateBuiltin(
        batch.map((p) => ({ text: p.text, hint: p.job.hint })),
        ctx
      );
      return { translations: r.translations, apiCalls: 0, cacheHits: 0, billedChars: 0, usage: null, builtin: r };
    }
    return EN.translateRemote(engine, texts, batch[0].job.format, ctx);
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
        if (unit._parentUnit) parentHasSuccess.add(unit._parentUnit);
      } else if (status === S.SAME) {
        summary.same++;
        if (unit._parentUnit) parentHasSuccess.add(unit._parentUnit);
      } else if (status === S.STALE || status === S.EXCLUDED) {
        summary.skipped++;
      } else if (status === S.FALLBACK) {
        for (const s of COL.fallbackUnits(unit, ctx.collectOpts)) fallbackQueue.push(s);
      } else {
        summary.failed++;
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

  // 1 つのエンジンで 1 巡分を訳す。訳せなかった単位（次のエンジンに回すもの）を返す
  async function runPass(engine, units, ctx, summary, fallbackQueue) {
    const rawUnresolved = [];
    const parentHasSuccess = new WeakSet();
    const jobs = buildJobs(prepareWork(units, engine, ctx), engine, ctx, fallbackQueue);
    const batches = buildBatches(jobs, engine);
    if (batches.length === 0) return rawUnresolved;
    ctx.progress.total += jobs.reduce((s, j) => s + j.units.length, 0);
    ctx.reportProgress();

    const settle = (job) => {
      if (job.results.some((r) => r === undefined)) return;
      if (job.units.length === 0) {
        ctx.reportProgress();
        return;
      }
      if (job.results.some((r) => r === null)) {
        // マークアップで訳が返らなかったものはテキストノードごとに再挑戦し、それ以外は次のエンジンへ
        if (job.format === "markup" && !job.error) {
          for (const u of job.units) for (const s of COL.fallbackUnits(u, ctx.collectOpts)) fallbackQueue.push(s);
        } else {
          for (const u of job.units) rawUnresolved.push(u);
        }
      } else {
        const translation = job.results.length > 1 ? MK.joinParts(job.results) : job.results[0];
        applyJob(job, translation, ctx, summary, fallbackQueue, parentHasSuccess);
      }
      ctx.progress.done += job.units.length;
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
          p.job.units = p.job.units.filter((u) => unitStillValid(u, summary));
          if (p.job.units.length > 0) activeBatch.push(p);
          else p.job.results[p.idx] = null;
        }
        if (activeBatch.length === 0) {
          for (const job of new Set(batch.map((p) => p.job))) settle(job);
          continue;
        }
        let res;
        try {
          res = await sendBatch(engine, activeBatch, ctx);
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
        if (res.builtin && res.builtin.lastError && res.builtin.failures > 0) {
          summary.errors.push(res.builtin.lastError);
        }
        activeBatch.forEach((p, i) => {
          const t = res.translations[i];
          p.job.results[p.idx] = typeof t === "string" && t.trim() ? t : null;
        });
        for (const job of new Set(batch.map((p) => p.job))) settle(job);
      }
    };
    const n = Math.min(C.BATCH[engine].concurrency, batches.length);
    await Promise.all(Array.from({ length: n }, worker));

    // 送信されなかったバッチ（中止・予算超過・致命的エラー）の単位は未処理として返す
    for (const job of jobs) {
      if (job.results.some((r) => r === undefined)) for (const u of job.units) rawUnresolved.push(u);
    }
    // 内蔵 AI でマークアップ親単位の全子が未解決だった場合は、元のマークアップ単位のまま次のエンジンへ回す
    const unresolved = [];
    const pushedParents = new Set();
    for (const u of rawUnresolved) {
      if (engine === "builtin" && u._parentUnit && !parentHasSuccess.has(u._parentUnit)) {
        if (!pushedParents.has(u._parentUnit)) {
          pushedParents.add(u._parentUnit);
          unresolved.push(u._parentUnit);
        }
      } else {
        unresolved.push(u);
      }
    }
    return unresolved;
  }

  // ctx: { session, engines, isCurrent, auto, budget, failures, collectOpts, onProgress }
  async function translateUnits(units, ctx) {
    const summary = newSummary();
    ctx.progress = { done: 0, total: 0 };
    let lastReport = 0;
    ctx.reportProgress = () => {
      const t = Date.now();
      if (!ctx.onProgress || t - lastReport < C.LIMITS.statusThrottleMs) return;
      lastReport = t;
      ctx.onProgress({ done: ctx.progress.done, total: ctx.progress.total, applied: summary.applied });
    };

    let pending = units;
    for (let ei = 0; ei < ctx.engines.length && pending.length > 0; ei++) {
      const engine = ctx.engines[ei];
      const hasNext = ei < ctx.engines.length - 1;
      summary.fatal = null;
      let queue = pending;
      const unresolved = [];
      let rounds = 0;
      while (queue.length > 0 && rounds < 3 && ctx.isCurrent()) {
        rounds++;
        const fallbackQueue = [];
        const before = summary.applied + summary.same;
        const left = await runPass(engine, queue, ctx, summary, fallbackQueue);
        if (summary.applied + summary.same > before) {
          if (!summary.enginesUsed.includes(engine)) summary.enginesUsed.push(engine);
        }
        for (const u of left) unresolved.push(u);
        if (summary.fatal || summary.budgetExceeded || summary.cancelled) break;
        queue = fallbackQueue;
      }
      pending = unresolved;
      if (!ctx.isCurrent()) {
        summary.cancelled = true;
        break;
      }
      if (summary.budgetExceeded) break;
      // 1 日の上限・送信先の制限はクラウドのどのエンジンでも同じなので切り替えない
      const stopAll = summary.fatal && ["BUDGET", "AUTO_BUDGET", "BLOCKED", "CONTEXT_INVALIDATED"].includes(summary.fatal.code);
      if (stopAll || !hasNext) break;
      if (pending.length > 0) summary.fallbackFrom.push(engine);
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

  SJT.pipeline = Object.freeze({ AutoBudget, FailureMemo, translateUnits });
})(globalThis);
