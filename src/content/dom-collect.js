// DOM 収集: 表示中の文章を「翻訳単位」に分ける
// ・ブロック要素の中のインライン要素の並び（run）を 1 単位にする。リンクや <code> を含む文も 1 文として訳せる
// ・1 回の走査で単位を確定し、表示判定・display はその走査の間だけキャッシュする
// ・大きなページでは一定時間ごとにメインスレッドへ処理を返す
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.collect) return;

  const C = global.SJT_CONFIG;
  const TF = SJT.textFilter;
  const PR = SJT.prose;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const MATHML_NS = "http://www.w3.org/1998/Math/MathML";

  const CAT = Object.freeze({ SKIP: 0, INLINE: 1, BLOCK: 2, ATOMIC: 3, OPAQUE: 4, KEEP: 5, BR: 6, PROSE: 7 });

  // 描画されない・翻訳しない要素（xmp 等の古い整形済みテキストも訳さない。pre は下の「文章の pre」だけを訳す）
  const NON_RENDERED_TAGS = new Set([
    "script", "style", "noscript", "template", "head", "title", "meta", "link", "base",
    "datalist", "source", "track", "param", "wbr", "map", "area", "option", "optgroup",
    "xmp", "listing", "plaintext"
  ]);
  // <pre> はコードとして訳さないのが基本。コードの目印（code 要素・ハイライト用のクラス）がない <pre> だけを
  // 「文章の pre」の候補にし、中身を段落ごとに判定する（古い RFC・プレーンテキストの文書: prose.js）
  const PRE_CODE_CHILD_SELECTOR = "code, kbd, samp, var, tt, pre, textarea, input, select, button, table, ul, ol, dl, div, p, section, article";
  const RE_CODE_CLASS = /code|highlight|hljs|prettyprint|prism|shiki|syntax|brush|\blang(?:uage)?-|console|terminal|shell|\bdiff\b|linenums|artwork|art-text|diagram|ascii/i;
  const RE_HEADING_CLASS = /(?:^|\s)h[1-6](?:\s|$)/;
  const PROSE_TALL_VIEWPORTS = 1.5; // これより高い <pre> は段落ごとに目印を置き、近づいた段落から訳す
  // 中に文章を持たない（または専用処理する）置換要素。文中では位置だけを保つ
  const REPLACED_TAGS = new Set([
    "img", "input", "select", "textarea", "canvas", "video", "audio", "iframe", "frame",
    "object", "embed", "picture", "meter", "progress"
  ]);
  // 文中のコードは訳さずに文脈として残す
  const KEEP_TAGS = new Set(["code", "kbd", "samp", "var", "tt"]);
  const INLINE_DISPLAYS = new Set([
    "inline", "contents", "ruby", "ruby-base", "ruby-text", "ruby-base-container", "ruby-text-container"
  ]);
  const SR_ONLY_CLASSES = ["sr-only", "visually-hidden", "screen-reader-text"];
  const EDITABLE_SELECTOR = "[contenteditable]:not([contenteditable='false']), [role='textbox'], [role='searchbox']";

  // 対訳モードでも置換表示にする UI 領域（ヘッダー・ナビ・サイドバー・ボタン等）
  const UI_CHROME_SELECTOR =
    "header, nav, aside, footer, button, [role='navigation'], [role='banner'], [role='contentinfo'], " +
    "[role='button'], [role='menu'], [role='menubar'], [role='tablist'], [role='toolbar'], a.btn, a.Button";

  let unitSeq = 0;
  const nextUnitId = () => ++unitSeq;

  function now() {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  function yieldToMain() {
    if (global.scheduler && typeof global.scheduler.yield === "function") return global.scheduler.yield();
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function composedParent(node) {
    if (node.parentElement) return node.parentElement;
    const p = node.parentNode;
    return p && p.nodeType === 11 && p.host ? p.host : null;
  }

  function closestComposed(el, selector) {
    for (let node = el; node; ) {
      const hit = node.closest(selector);
      if (hit) return hit;
      const root = node.getRootNode();
      node = root && root.host ? root.host : null;
    }
    return null;
  }

  // 開いた shadow root のみを対象にする（閉じた shadow root には立ち入らない）
  function shadowRootOf(el) {
    return el.shadowRoot || null;
  }

  function displayOf(el, ctx) {
    let d = ctx.displayCache.get(el);
    if (d === undefined) {
      try {
        d = getComputedStyle(el).display || "inline";
      } catch {
        d = "inline";
      }
      ctx.displayCache.set(el, d);
    }
    return d;
  }

  // 要素が画面上に実際に表示されているか（不透明度 0・visibility・サイズ 0・1px クリップを除外）
  function computeVisible(el) {
    if (typeof el.checkVisibility === "function") {
      if (
        !el.checkVisibility({
          checkOpacity: true,
          checkVisibilityCSS: true,
          opacityProperty: true,
          visibilityProperty: true
        })
      ) {
        return false;
      }
    } else {
      const style = getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse" ||
        parseFloat(style.opacity) === 0
      ) {
        return false;
      }
    }
    if (el.getClientRects().length === 0) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    if (rect.width <= 1 && rect.height <= 1) {
      const style = getComputedStyle(el);
      if (style.overflow === "hidden" || style.clipPath !== "none" || style.clip !== "auto") return false;
    }
    return true;
  }

  function isVisible(el, ctx) {
    let v = ctx.visibleCache.get(el);
    if (v === undefined) {
      v = computeVisible(el);
      ctx.visibleCache.set(el, v);
    }
    return v;
  }

  function isHiddenByMarkup(el) {
    if (el.hidden) return true;
    if (el.getAttribute("aria-hidden") === "true") return true;
    const tag = el.localName;
    if (tag === "dialog" && !el.open) return true;
    if (el.hasAttribute("popover")) {
      try {
        if (!el.matches(":popover-open")) return true;
      } catch {
        return true;
      }
    }
    const parent = el.parentElement;
    if (parent && parent.localName === "details" && !parent.open && tag !== "summary") return true;
    return false;
  }

  // 編集できる領域（Gmail・Notion 等のエディタ、検索欄など）は読み取りも書き換えもしない
  function isEditableHost(el) {
    if (el.isContentEditable === true) return true;
    const ce = el.getAttribute("contenteditable");
    if (ce !== null && ce.toLowerCase() !== "false") return true;
    const role = el.getAttribute("role");
    return role === "textbox" || role === "searchbox";
  }

  function isInEditable(node) {
    if (!node) return false;
    if (typeof document !== "undefined" && document.designMode === "on") return true;
    const el = node.nodeType === 1 ? node : node.parentElement || (node.parentNode && node.parentNode.host) || null;
    if (!el) return false;
    if (el.isContentEditable === true) return true;
    return Boolean(closestComposed(el, EDITABLE_SELECTOR));
  }

  // HTML 標準の translate="no" と、広く使われる notranslate クラス
  function isNoTranslate(el) {
    const t = el.getAttribute("translate");
    return (t !== null && t.trim().toLowerCase() === "no") || el.classList.contains("notranslate");
  }

  function isScreenReaderOnly(el) {
    return SR_ONLY_CLASSES.some((c) => el.classList.contains(c));
  }

  function isForeign(el) {
    const ns = el.namespaceURI;
    return ns === SVG_NS || ns === MATHML_NS;
  }

  function hasCodeHint(el) {
    const cls = el.getAttribute("class") || "";
    return RE_CODE_CLASS.test(cls) || el.hasAttribute("data-lang") || el.hasAttribute("data-language");
  }

  // 文章の <pre> の候補か（構造だけを見る安い判定。段落の中身の判定は processProse で行う）
  function isProseCandidate(pre) {
    if (!pre || pre.localName !== "pre" || shadowRootOf(pre)) return false;
    if (pre.querySelector(PRE_CODE_CHILD_SELECTOR)) return false;
    for (let el = pre, depth = 0; el && depth < 4; el = el.parentElement, depth++) {
      if (el.localName === "body" || el.localName === "html") break;
      if (hasCodeHint(el)) return false;
    }
    return true;
  }

  function categorize(el, ctx) {
    // SVG / MathML はタグ名が小文字になるため名前空間で判定する
    if (isForeign(el)) return isVisible(el, ctx) ? CAT.OPAQUE : CAT.SKIP;
    const tag = el.localName;
    if (NON_RENDERED_TAGS.has(tag)) return CAT.SKIP;
    if (ctx.isOwnElement(el)) return CAT.SKIP;
    if (isHiddenByMarkup(el) || isEditableHost(el) || isScreenReaderOnly(el)) return CAT.SKIP;
    const display = displayOf(el, ctx);
    if (display === "none") return CAT.SKIP;
    if (tag === "pre") return ctx.prose && !isNoTranslate(el) && isProseCandidate(el) ? CAT.PROSE : CAT.SKIP;
    if (tag === "br") return CAT.BR;
    if (REPLACED_TAGS.has(tag)) return isVisible(el, ctx) ? CAT.OPAQUE : CAT.SKIP;
    const inlineLevel = INLINE_DISPLAYS.has(display);
    if (isNoTranslate(el)) return isVisible(el, ctx) ? CAT.OPAQUE : CAT.SKIP;
    if (KEEP_TAGS.has(tag)) return inlineLevel ? CAT.KEEP : CAT.SKIP;
    const buttonLike = tag === "button" || el.getAttribute("role") === "button";
    if (inlineLevel && !buttonLike) return CAT.INLINE;
    if (inlineLevel || display.startsWith("inline")) return CAT.ATOMIC; // inline-block 等は独立した単位にする
    return CAT.BLOCK;
  }

  // <code> 等の KEEP 要素から、非表示・編集可能・翻訳禁止の子孫を除いた可視テキストだけを抽出する（CR-01）
  function visibleKeepText(el, ctx) {
    let out = "";
    const walk = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          if (c.nodeValue && isTextRendered(c, ctx)) out += c.nodeValue;
          continue;
        }
        if (c.nodeType !== 1) continue;
        if (isForeign(c)) continue;
        const tag = c.localName;
        if (NON_RENDERED_TAGS.has(tag) || REPLACED_TAGS.has(tag) || tag === "pre") continue;
        if (tag === "br") {
          out += " ";
          continue;
        }
        if (ctx.isOwnElement(c) || isHiddenByMarkup(c) || isEditableHost(c) || isNoTranslate(c) || isScreenReaderOnly(c)) {
          continue;
        }
        if (displayOf(c, ctx) === "none") continue;
        walk(c);
      }
    };
    walk(el);
    return out;
  }

  // 祖先も含めて翻訳対象外かを判定する（動的に追加された部分を走査するときに使う）
  function isInsideExcluded(node, ctx) {
    if (typeof document !== "undefined" && document.designMode === "on") return true;
    let el = node.nodeType === 1 ? node : node.parentElement || (node.parentNode && node.parentNode.host) || null;
    for (; el; el = composedParent(el)) {
      if (isForeign(el)) return true;
      const tag = el.localName;
      if (NON_RENDERED_TAGS.has(tag) || KEEP_TAGS.has(tag) || REPLACED_TAGS.has(tag)) return true;
      if (tag === "pre" && !isProseCandidate(el)) return true; // コードの <pre>
      if (ctx.isOwnElement(el)) return true;
      if (isHiddenByMarkup(el) || isEditableHost(el) || isNoTranslate(el) || isScreenReaderOnly(el)) return true;
      if (displayOf(el, ctx) === "none") return true;
    }
    return false;
  }

  // テキストノードが描画されているか（display: contents の親は箱を持たないので、その上の要素で判定する）
  function isTextRendered(text, ctx) {
    const parent = text.parentElement;
    if (!parent) {
      const p = text.parentNode;
      return Boolean(p && p.host && isVisible(p.host, ctx));
    }
    if (!text.assignedSlot && shadowRootOf(parent)) return false; // スロットに割り当てられていない light DOM
    let el = parent;
    while (el && displayOf(el, ctx) === "contents") el = composedParent(el);
    return Boolean(el) && isVisible(el, ctx);
  }

  function isUiChrome(el, ctx) {
    let v = ctx.uiCache.get(el);
    if (v === undefined) {
      v = Boolean(closestComposed(el, UI_CHROME_SELECTOR));
      ctx.uiCache.set(el, v);
    }
    return v;
  }

  function langOf(el, ctx) {
    let v = ctx.langCache.get(el);
    if (v === undefined) {
      const host = closestComposed(el, "[lang]");
      v = host ? host.getAttribute("lang") || "" : "";
      ctx.langCache.set(el, v);
    }
    return v;
  }

  function normalizeBlockText(text) {
    return String(text)
      .replace(/[ \t\r\f\v\u00a0]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{2,}/g, "\n")
      .trim();
  }

  // 対訳表示・内蔵AI 用のプレーンテキスト（<code> の文字も文脈として含め、ノード境界に空白を足さない）
  function plainTextOf(node) {
    let out = "";
    for (const seg of node.children) {
      if (seg.kind === "text" || seg.kind === "vtext") out += seg.raw;
      else if (seg.kind === "keep") out += seg.text;
      else if (seg.kind === "el") out += plainTextOf(seg);
      else if (seg.kind === "opaque") out += seg.br ? "\n" : " ";
    }
    return out;
  }

  const RE_HAS_LETTER = /\p{L}/u;

  // segment の種類
  //   text   : 文字ノード（階層内のタグとタグの間＝「隙間」の文字を担う）
  //   vtext  : 同じ隙間に並ぶ 2 つ目以降の文字ノード（React の {name} 等）。<tN> として個別に訳す
  //   el     : 中身を訳すインライン要素（<tN>）
  //   keep   : 訳さずに残すもの（<code>・置換済みの文字・数字だけの文字ノード）（<cN>）
  //   opaque : 文字を持たない要素（画像・改行・インラインブロック等）（<xN/>）
  class RunBuilder {
    constructor(container, ctx, state) {
      this.container = container;
      this.ctx = ctx;
      this.state = state;
      this.reset(false);
    }

    reset(split) {
      this.root = { kind: "root", children: [], noMove: false, gapText: false };
      this.stack = [this.root];
      this.textSegs = [];
      this.nextId = 0;
      this.first = null;
      this.last = null;
      this.split = split;
      this.hasKeep = false;
      this.hasNew = false;
      this.ownedRecords = new Set();
    }

    top() {
      return this.stack[this.stack.length - 1];
    }

    noteTop(node) {
      if (this.stack.length === 1) {
        if (!this.first) this.first = node;
        this.last = node;
      }
    }

    addText(node, owner) {
      const level = this.top();
      const raw = node.nodeValue;
      const hasContent = /\S/.test(raw);
      // 同じ隙間に 2 つ目の文字ノードがある場合（React の "You have {n} items" 等）は 1 つにまとめず別スロットにする。
      // まとめるとサイト側がその文字ノードだけを更新したときに文が壊れるため
      if (hasContent && !owner && level.gapText) {
        const id = this.nextId++;
        const seg = RE_HAS_LETTER.test(raw)
          ? { kind: "vtext", id, node, raw, parent: node.parentNode, owned: null }
          : { kind: "keep", id, node, raw, text: raw, parent: node.parentNode, owned: null, virtual: true };
        level.children.push(seg);
        this.textSegs.push(seg);
        if (seg.kind === "vtext") this.hasNew = true;
        else this.hasKeep = true;
        this.noteTop(node);
        return;
      }
      const seg = { kind: "text", node, raw, parent: node.parentNode, owned: owner || null };
      level.children.push(seg);
      this.textSegs.push(seg);
      if (owner) {
        this.ownedRecords.add(owner);
      } else if (hasContent) {
        this.hasNew = true;
        level.gapText = true;
      }
      this.noteTop(node);
    }

    addKeep(node, text) {
      const level = this.top();
      level.children.push({ kind: "keep", id: this.nextId++, node, parent: node.parentNode, text });
      level.gapText = false;
      this.hasKeep = true;
      this.noteTop(node);
    }

    addOpaque(node, br) {
      const level = this.top();
      level.children.push({ kind: "opaque", id: this.nextId++, node, parent: node.parentNode, br: Boolean(br) });
      level.gapText = false;
      this.noteTop(node);
    }

    // 単位に含めない兄弟（コメント・非表示要素など）。これがある階層ではノードを並べ替えない
    addSkipped(node) {
      this.top().noMove = true;
      this.noteTop(node);
    }

    open(el) {
      const level = this.top();
      const seg = { kind: "el", id: this.nextId++, node: el, parent: el.parentNode, children: [], noMove: false, gapText: false };
      level.children.push(seg);
      level.gapText = false;
      this.noteTop(el);
      this.stack.push(seg);
    }

    close(el) {
      if (this.stack.length > 1 && this.top().node === el) this.stack.pop();
    }

    flush() {
      if (this.hasNew) {
        if (this.stack.length > 1) this.split = true;
        this.state.runs += 1;
        const units = buildRunUnits(this);
        for (const u of units) this.state.units.push(u);
      }
      this.reset(this.stack.length > 1);
    }
  }

  function buildRunUnits(run) {
    const ctx = run.ctx;
    const container = run.container;
    const anchor = container.nodeType === 11 ? container.host : container;
    if (ctx.isVolatile(anchor)) {
      // サイト側が書き換え続けているブロックは、変化が落ち着いてから訳し直す
      ctx.deferredRoots.add(container);
      return [];
    }
    const langHint = langOf(anchor, ctx);
    const freshText = TF.normalizeSpace(
      run.textSegs.filter((s) => !s.owned).map((s) => s.raw).join("")
    );
    if (!TF.shouldTranslateText(freshText, ctx.filter, langHint)) return [];

    const ui = isUiChrome(anchor, ctx);
    const applyMode = ctx.displayMode === "replace" || ui ? "replace" : "bilingual";
    const base = {
      kind: "run",
      container,
      anchor,
      group: ui ? "ui" : "body",
      applyMode,
      langHint,
      split: run.split,
      first: run.first,
      last: run.last,
      root: run.root,
      coversContainer: false,
      priority: 1
    };

    if (applyMode === "bilingual") {
      const text = normalizeBlockText(plainTextOf(run.root));
      if (!text || ctx.isFailedText(text)) return [];
      return [{ ...base, id: nextUnitId(), format: "plain", text, textSegs: run.textSegs, supersedes: Array.from(run.ownedRecords) }];
    }

    const fresh = run.textSegs.filter((s) => !s.owned && s.kind !== "keep" && /\S/.test(s.raw));
    if (fresh.length === 1 && !run.hasKeep && !run.split) {
      const text = TF.normalizeSpace(fresh[0].raw);
      if (ctx.isFailedText(text)) return [];
      return [{ ...base, id: nextUnitId(), format: "single", text, targetSeg: fresh[0], textSegs: run.textSegs }];
    }
    if (ctx.markupStyle && !run.split) {
      const text = SJT.markup.serialize(run.root, ctx.markupStyle);
      if (!ctx.isFailedText(text)) {
        return [{ ...base, id: nextUnitId(), format: "markup", markupStyle: ctx.markupStyle, text, textSegs: run.textSegs }];
      }
    }
    return splitIntoSingles(base, fresh, ctx);
  }

  // マークアップを使えないエンジン（内蔵AI）やタグ構造が崩れた場合は、テキストノードごとに訳す
  function splitIntoSingles(base, segs, ctx) {
    const out = [];
    for (const seg of segs) {
      const text = TF.normalizeSpace(seg.raw);
      if (!TF.shouldTranslateText(text, ctx.filter, base.langHint) || ctx.isFailedText(text)) continue;
      out.push({
        ...base,
        id: nextUnitId(),
        format: "single",
        markupStyle: null,
        text,
        targetSeg: seg,
        textSegs: [seg],
        perSlot: true,
        coversContainer: false
      });
    }
    return out;
  }

  // マークアップ形式の訳を適用できなかった単位を、テキストノードごとの単位に分け直す
  function fallbackUnits(unit, opts) {
    if (unit.kind !== "run") return [];
    const ctx = { filter: opts.filter, isFailedText: opts.isFailedText || (() => false) };
    const fresh = unit.textSegs.filter(
      (s) => !s.owned && s.kind !== "keep" && /\S/.test(s.raw) && s.node.isConnected && s.node.nodeValue === s.raw
    );
    return splitIntoSingles(unit, fresh, ctx);
  }

  function visit(node, run, ctx, queue, state) {
    const type = node.nodeType;
    if (type === 3) {
      if (!node.nodeValue) return;
      const owner = ctx.ownerOf(node);
      if (owner && owner.kind !== "bilingual") {
        run.addKeep(node, node.nodeValue); // 置換済みの文字は訳さず文脈として残す
        return;
      }
      if (!isTextRendered(node, ctx)) {
        run.addSkipped(node);
        return;
      }
      run.addText(node, owner && owner.kind === "bilingual" ? owner : null);
      return;
    }
    if (type !== 1) {
      if (type === 8) run.addSkipped(node); // コメント（Vue / Lit 等の目印）がある階層では並べ替えない
      return;
    }
    const el = node;
    if (ctx.isOwnElement(el)) return; // 拡張が挿入した対訳要素はページの一部として扱わない
    switch (categorize(el, ctx)) {
      case CAT.SKIP:
        run.addSkipped(el);
        ctx.noteHidden(el); // 後で表示されたときに監視側がこの要素から走査できるように
        return;
      case CAT.BR:
        run.addOpaque(el, true);
        return;
      case CAT.OPAQUE:
        run.addOpaque(el, false);
        return;
      case CAT.KEEP: {
        const keepText = visibleKeepText(el, ctx);
        if (/\S/.test(keepText)) run.addKeep(el, keepText);
        else run.addOpaque(el, false);
        return;
      }
      case CAT.ATOMIC:
        run.addOpaque(el, false);
        queue.push(el);
        return;
      case CAT.INLINE:
        if (shadowRootOf(el)) {
          run.addOpaque(el, false);
          queue.push(el);
          return;
        }
        run.open(el);
        for (let c = el.firstChild; c; c = c.nextSibling) visit(c, run, ctx, queue, state);
        run.close(el);
        return;
      default:
        // BLOCK と PROSE（文章の pre。queue から processProse で処理する）
        state.blockSeen = true;
        run.flush();
        queue.push(el);
    }
  }

  // --- 文章の <pre>（古い RFC・プレーンテキストの文書）---
  // 直下の子ノードを 1 つの文字列に並べ、空行で段落に分ける。訳す段落の境目ではテキストノードを分け（復元時に結合し直す）、
  // 段落ごとに format: "plain" の単位を作る。訳文は段落の最後の行の直後に入れる（dom-apply）。
  // 改ページ（ページのヘッダー・フッターや <pre> の切れ目）で分かれた段落は 1 つの単位にまとめる。

  // <pre> 内の要素から、非表示・編集可能・翻訳禁止・SR 専用の子孫を除いた可視テキストだけを抽出する（CR-01 / B-01）
  function proseElementText(el, ctx) {
    let out = "";
    const walkNode = (c) => {
      if (c.nodeType === 3) {
        const hidden = ctx.proseOriginal(c);
        if (hidden !== null) out += hidden;
        else if (c.nodeValue && isTextRendered(c, ctx)) out += c.nodeValue;
        return;
      }
      if (c.nodeType !== 1) return;
      if (isForeign(c)) return;
      const tag = c.localName;
      if (NON_RENDERED_TAGS.has(tag) || REPLACED_TAGS.has(tag) || tag === "pre") return;
      if (ctx.isOwnElement(c) || isHiddenByMarkup(c) || isEditableHost(c) || isScreenReaderOnly(c)) return;
      if (displayOf(c, ctx) === "none") return;
      if (tag === "br") {
        out += "\n";
        return;
      }
      if (isNoTranslate(c)) {
        if (isVisible(c, ctx)) out += " ";
        return;
      }
      for (let child = c.firstChild; child; child = child.nextSibling) walkNode(child);
    };
    walkNode(el);
    return out;
  }

  // 直下の子ノードの並び。拡張が挿入した要素（対訳・目印）は文字に含めず、目印は次の子ノードに結び付ける
  function proseSegments(pre, ctx) {
    const segs = [];
    let text = "";
    let mark = null;
    for (let n = pre.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 1 && ctx.isOwnElement(n)) {
        if (ctx.isProseMark(n)) mark = n;
        continue;
      }
      // 置換モードで空にした原文は、元の文字で数える（段落の区切りが訳す前と変わらないように）
      const hidden = n.nodeType === 3 ? ctx.proseOriginal(n) : null;
      const t = n.nodeType === 3 ? (hidden !== null ? hidden : n.nodeValue) : n.nodeType === 1 ? proseElementText(n, ctx) : "";
      segs.push({ node: n, start: text.length, end: text.length + t.length, mark });
      mark = null;
      text += t;
    }
    return { text, segs };
  }

  function segIndexAt(segs, pos) {
    let lo = 0;
    let hi = segs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = segs[mid];
      if (pos < s.start) hi = mid - 1;
      else if (pos >= s.end && !(s.start === s.end && pos === s.start)) lo = mid + 1;
      else return mid;
    }
    return -1;
  }

  // その位置で分けられるか（テキストノードの中か、子ノードの境目）
  function canCutAt(segs, pos) {
    const i = segIndexAt(segs, pos);
    if (i < 0) return true;
    const s = segs[i];
    return pos === s.start || pos === s.end || s.node.nodeType === 3;
  }

  function headingHint(segs, chunk, text) {
    let host = null;
    for (const s of segs) {
      if (s.end <= chunk.start || s.start >= chunk.end) continue;
      const part = text.slice(Math.max(s.start, chunk.start), Math.min(s.end, chunk.end));
      if (!/\S/.test(part)) continue;
      if (s.node.nodeType !== 1 || host) return false;
      host = s.node;
    }
    return Boolean(host && RE_HEADING_CLASS.test(host.getAttribute("class") || ""));
  }

  // <pre> の段落の判定（走査ごとにキャッシュ）。doc: <pre> 単独で見て文章が中心か
  function classifyPre(pre, ctx) {
    if (ctx.proseRaw.has(pre)) return ctx.proseRaw.get(pre);
    let result = null;
    if (isProseCandidate(pre)) {
      const { text, segs } = proseSegments(pre, ctx);
      if (/\S/.test(text)) {
        const chunks = PR.findChunks(text, (pos) => canCutAt(segs, pos)).map((c) => {
          const t = text.slice(c.start, c.end);
          return { ...c, text: t, ...PR.classify(t, { heading: headingHint(segs, c, text) }) };
        });
        result = { pre, chunks, doc: PR.isProseDocument(chunks) };
      }
    }
    ctx.proseRaw.set(pre, result);
    return result;
  }

  // 訳す <pre> の段落（訳さない <pre> は null）。文章が中心の <pre> に加えて、ページごとに <pre> が分かれた文書
  // （rfc-editor / datatracker の pre.newpage）では、図や表が多いページでも、隣のページが文章の文書なら文章の段落を訳す
  function analyzeProse(pre, ctx) {
    if (ctx.proseCache.has(pre)) return ctx.proseCache.get(pre);
    const raw = classifyPre(pre, ctx);
    let result = null;
    if (raw && (raw.doc || (raw.chunks.some((c) => PR.isTranslatable(c.type)) && pageOfDocument(pre, ctx)))) {
      result = { pre, chunks: raw.chunks };
    }
    ctx.proseCache.set(pre, result);
    return result;
  }

  // 同じ class（空でない）の隣の <pre> が、単独で文章の文書と判定されるか（ページの続きとみなす）
  function pageOfDocument(pre, ctx) {
    const cls = (pre.getAttribute("class") || "").trim();
    if (!cls) return false;
    for (const dir of [-1, 1]) {
      const other = adjacentPre(pre, dir);
      if (!other || (other.getAttribute("class") || "").trim() !== cls) continue;
      const raw = classifyPre(other, ctx);
      if (raw && raw.doc) return true;
    }
    return false;
  }

  // 改ページで隣り合う <pre>（間の <hr> は飛ばす）
  function adjacentPre(pre, dir) {
    let el = pre;
    for (let i = 0; i < 3; i++) {
      el = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
      if (!el) return null;
      if (el.localName === "pre") return el;
      if (el.localName !== "hr" && el.localName !== "br") return null;
    }
    return null;
  }

  // 前後がページの飾り（furniture）だけの、最初／最後の訳す段落
  function edgeChunk(layout, fromEnd) {
    const list = fromEnd ? layout.chunks.slice().reverse() : layout.chunks;
    let sawFurniture = false;
    for (const c of list) {
      if (c.type === "furniture") {
        sawFurniture = true;
        continue;
      }
      return PR.isTranslatable(c.type) && sawFurniture ? c : null;
    }
    return null;
  }

  // 段落どうしの結合: 同じ <pre> の中（間にページの飾りだけがある）と、隣の <pre> との間
  function proseGroups(layout, ctx) {
    const groups = [];
    let last = null; // 直前の訳す段落のグループ
    let furnitureSince = false;
    for (const c of layout.chunks) {
      if (c.type === "furniture") {
        furnitureSince = true;
        continue;
      }
      if (!PR.isTranslatable(c.type)) {
        last = null;
        continue;
      }
      const prevChunk = last && last.parts[last.parts.length - 1].chunk;
      if (last && furnitureSince && prevChunk.type === "prose" && c.type === "prose" && PR.continues(prevChunk.text, c.text)) {
        last.parts.push({ pre: layout.pre, chunk: c });
      } else {
        last = { parts: [{ pre: layout.pre, chunk: c }] };
        groups.push(last);
      }
      furnitureSince = false;
    }
    // 先頭の段落が前の <pre> の最後の段落の続きなら、前の <pre> の単位に含める（ここでは作らない）
    const head = edgeChunk(layout, false);
    if (head && head.type === "prose") {
      const prev = adjacentPre(layout.pre, -1);
      const prevLayout = prev && analyzeProse(prev, ctx);
      const tail = prevLayout && edgeChunk(prevLayout, true);
      if (tail && tail.type === "prose" && PR.continues(tail.text, head.text) && groups.length && groups[0].parts[0].chunk === head) {
        groups.shift();
      }
    }
    // 最後の段落の続きが次の <pre> の先頭にあれば、その段落も含める
    const tail = edgeChunk(layout, true);
    const lastGroup = groups[groups.length - 1];
    if (tail && tail.type === "prose" && lastGroup && lastGroup.parts[lastGroup.parts.length - 1].chunk === tail) {
      const next = adjacentPre(layout.pre, 1);
      const nextLayout = next && analyzeProse(next, ctx);
      const head2 = nextLayout && edgeChunk(nextLayout, false);
      if (head2 && head2.type === "prose" && PR.continues(tail.text, head2.text)) lastGroup.parts.push({ pre: next, chunk: head2 });
    }
    return groups;
  }

  // 段落の境目でテキストノードを分ける（分けられなかった段落は訳さない）。分けた後の子ノードの並びを返す
  function cutProse(pre, chunks, ctx) {
    const cuts = new Set();
    for (const c of chunks) {
      cuts.add(c.start);
      cuts.add(c.end);
    }
    let { segs } = proseSegments(pre, ctx);
    const plan = [];
    for (const pos of cuts) {
      const i = segIndexAt(segs, pos);
      if (i < 0) continue;
      const s = segs[i];
      if (pos > s.start && pos < s.end && s.node.nodeType === 3) plan.push({ node: s.node, offset: pos - s.start, pos });
    }
    if (plan.length) {
      if (!ctx.splitText) return null;
      // 同じテキストノードの中は後ろから分ける（前の位置がずれないように）
      plan.sort((a, b) => b.pos - a.pos);
      ctx.mutate(() => {
        for (const p of plan) ctx.splitText(p.node, p.offset);
      });
      segs = proseSegments(pre, ctx).segs;
    }
    return segs;
  }

  // 段落に含まれる子ノード（文字を持たない要素・コメントは段落の内側にあるものだけ）
  function chunkNodes(segs, chunk) {
    const nodes = [];
    let mark = null;
    for (const s of segs) {
      const inside = s.start === s.end ? s.start >= chunk.start && s.start < chunk.end : s.start >= chunk.start && s.end <= chunk.end;
      if (!inside) continue;
      if (nodes.length === 0) mark = s.mark;
      nodes.push(s.node);
    }
    return { nodes, mark };
  }

  function preIsTall(pre) {
    try {
      return pre.getBoundingClientRect().height > viewportHeight() * PROSE_TALL_VIEWPORTS;
    } catch {
      return false;
    }
  }

  // onlyMarks: 遅延翻訳で交差した目印だけを訳す（null なら <pre> 全体）
  function processProse(pre, ctx, onlyMarks) {
    const layout = analyzeProse(pre, ctx);
    if (!layout) return;
    if (ctx.isVolatile(pre)) {
      ctx.deferredRoots.add(pre);
      return;
    }
    const groups = proseGroups(layout, ctx);
    if (groups.length === 0) return;
    // 分ける位置は <pre> ごとにまとめる（隣の <pre> の先頭の段落を含む）
    const byPre = new Map();
    for (const g of groups) {
      for (const p of g.parts) {
        if (!byPre.has(p.pre)) byPre.set(p.pre, []);
        byPre.get(p.pre).push(p.chunk);
      }
    }
    const segsByPre = new Map();
    for (const [p, chunks] of byPre) {
      const segs = cutProse(p, chunks, ctx);
      if (segs) segsByPre.set(p, segs);
    }
    const tall = ctx.lazy && Boolean(ctx.insertProseMark) && preIsTall(pre);
    const langHint = langOf(pre, ctx);
    for (const g of groups) {
      const parts = [];
      let ok = true;
      for (const p of g.parts) {
        const segs = segsByPre.get(p.pre);
        const found = segs ? chunkNodes(segs, p.chunk) : null;
        if (!found || found.nodes.length === 0) {
          ok = false;
          break;
        }
        parts.push({ ...p, ...found });
      }
      if (!ok) continue;
      let mark = parts[0].mark;
      if (onlyMarks && !(mark && onlyMarks.has(mark))) continue;
      const unit = proseUnit(pre, parts, ctx, langHint);
      if (!unit) continue;
      if (tall && !mark) mark = ctx.insertProseMark(pre, parts[0].nodes[0]);
      if (tall && mark) unit.anchor = mark;
      ctx.units.push(unit);
    }
  }

  function proseUnit(pre, parts, ctx, langHint) {
    const state = { units: [], blockSeen: false, runs: 0 };
    const queue = [];
    const run = new RunBuilder(pre, ctx, state);
    for (let pi = 0; pi < parts.length; pi++) {
      if (pi > 0) run.addOpaque(pre, true);
      for (const node of parts[pi].nodes) visit(node, run, ctx, queue, state);
    }
    // 段落の中にブロック要素があるものは扱わない（<hr> などは飾りの段落にしか現れない想定）
    if (queue.length > 0 || state.blockSeen || !run.hasNew) return null;
    const text = PR.unwrap(plainTextOf(run.root));
    if (!text || !TF.shouldTranslateText(text, ctx.filter, langHint) || ctx.isFailedText(text)) return null;
    const lastPart = parts[parts.length - 1];
    const firstText = parts[0].chunk.text;
    return {
      kind: "run",
      prose: true,
      id: nextUnitId(),
      container: lastPart.pre, // 訳文を入れる <pre>（改ページで分かれた段落は後半の <pre>）
      anchor: pre,
      group: "body",
      applyMode: ctx.displayMode === "replace" ? "replace" : "bilingual",
      langHint,
      split: false,
      first: parts[0].nodes[0],
      last: lastPart.nodes[lastPart.nodes.length - 1],
      proseNodes: parts.flatMap((p) => p.nodes),
      proseIndent: (firstText.match(/^ */) || [""])[0].length,
      root: run.root,
      coversContainer: false,
      priority: 1,
      format: "plain",
      text,
      textSegs: run.textSegs,
      supersedes: Array.from(run.ownedRecords)
    };
  }

  function processContainer(container, ctx, queue) {
    if (container.nodeType === 1 && container.localName === "pre") {
      if (ctx.prose) processProse(container, ctx, ctx.proseOnly.get(container) || null);
      return;
    }
    if (container.nodeType === 1) {
      const sr = shadowRootOf(container);
      if (sr && !ctx.shadowRoots.has(sr)) {
        ctx.shadowRoots.add(sr);
        queue.push(sr);
      }
    }
    const state = { units: [], blockSeen: false, runs: 0 };
    const run = new RunBuilder(container, ctx, state);
    for (let child = container.firstChild; child; child = child.nextSibling) visit(child, run, ctx, queue, state);
    run.flush();
    if (state.runs === 1 && !state.blockSeen) {
      for (const u of state.units) if (!u.perSlot) u.coversContainer = true;
    }
    for (const u of state.units) ctx.units.push(u);
  }

  function createScanContext(opts) {
    return {
      displayMode: opts.displayMode === "replace" ? "replace" : "bilingual",
      markupStyle: opts.markupStyle || null,
      filter: opts.filter,
      ownerOf: opts.ownerOf || (() => null),
      attrOwned: opts.attrOwned || (() => false),
      isOwnElement: opts.isOwnElement || (() => false),
      isFailedText: opts.isFailedText || (() => false),
      isVolatile: opts.isVolatile || (() => false),
      noteHidden: opts.noteHidden || (() => {}),
      // 文章の <pre>（prose: false で無効）。テキストノードを分ける・目印を置くのは dom-apply が記録して復元する
      prose: opts.prose !== false,
      lazy: Boolean(opts.lazy),
      splitText: opts.splitText || null,
      insertProseMark: opts.insertProseMark || null,
      isProseMark: opts.isProseMark || (() => false),
      proseOriginal: opts.proseOriginal || (() => null),
      mutate: opts.mutate || ((fn) => fn()),
      proseRaw: new WeakMap(),
      proseCache: new WeakMap(),
      proseOnly: new Map(),
      units: [],
      shadowRoots: new Set(),
      deferredRoots: new Set(),
      displayCache: new WeakMap(),
      visibleCache: new WeakMap(),
      uiCache: new WeakMap(),
      langCache: new WeakMap()
    };
  }

  function viewportHeight() {
    return global.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
  }

  // 0: 画面内 / 1: 1 画面分以内 / 2: それより遠い（遅延翻訳の対象）
  function assignPriorities(units) {
    const vh = viewportHeight();
    const rects = new Map();
    for (const u of units) {
      const el = u.anchor;
      if (!el || typeof el.getBoundingClientRect !== "function") {
        u.priority = 1;
        continue;
      }
      let r = rects.get(el);
      if (!r) {
        r = el.getBoundingClientRect();
        rects.set(el, r);
      }
      if (r.bottom >= 0 && r.top <= vh) u.priority = 0;
      else if (r.bottom >= -vh && r.top <= vh * 2) u.priority = 1;
      else u.priority = 2;
    }
  }

  function attrUnit(el, attr, text, ctx, anchor) {
    if (ctx.attrOwned(el, attr)) return null;
    const langHint = langOf(el, ctx);
    if (!TF.shouldTranslateText(text, ctx.filter, langHint) || ctx.isFailedText(text)) return null;
    return {
      kind: "attr",
      id: nextUnitId(),
      el,
      attr,
      text,
      group: "ui",
      applyMode: "replace",
      format: "single",
      langHint,
      anchor: anchor || el,
      priority: 1
    };
  }

  // <select> の選択肢: value 属性が無い option の送信値は表示文字列と同じなので、text ではなく label 属性で表示だけを変える
  function optionUnits(select, ctx, all) {
    const out = [];
    const options = all
      ? Array.from(select.options)
      : select.selectedIndex >= 0
        ? [select.options[select.selectedIndex]]
        : [];
    for (const opt of options) {
      if (!opt || isHiddenByMarkup(opt) || isNoTranslate(opt)) continue;
      const u = attrUnit(opt, "label", TF.normalizeSpace(opt.label), ctx, select);
      if (u) out.push(u);
    }
    if (all) {
      for (const group of select.querySelectorAll("optgroup[label]")) {
        if (isNoTranslate(group)) continue;
        const u = attrUnit(group, "label", TF.normalizeSpace(group.getAttribute("label")), ctx, select);
        if (u) out.push(u);
      }
    }
    return out;
  }

  function queryIncludingSelf(scope, selector) {
    const out = [];
    if (scope.nodeType === 1 && scope.matches(selector)) out.push(scope);
    for (const el of scope.querySelectorAll(selector)) out.push(el);
    return out;
  }

  // フォーム部品そのものは置換要素なので、部品自身の属性と祖先だけで対象外かを判定する
  function isControlExcluded(el, ctx) {
    if (isHiddenByMarkup(el) || isNoTranslate(el) || isEditableHost(el)) return true;
    const parent = composedParent(el);
    return parent ? isInsideExcluded(parent, ctx) : false;
  }

  function collectFormControls(scope, ctx, units) {
    for (const sel of queryIncludingSelf(scope, "select")) {
      if (!isVisible(sel, ctx) || isControlExcluded(sel, ctx)) continue;
      // 一覧表示（multiple / size>1）は全選択肢、ドロップダウンは選択中の 1 件だけ（残りは開いたときに訳す）
      const all = sel.multiple || sel.size > 1;
      for (const u of optionUnits(sel, ctx, all)) units.push(u);
    }
    for (const el of queryIncludingSelf(scope, "input[placeholder], textarea[placeholder]")) {
      if (!isVisible(el, ctx) || isControlExcluded(el, ctx)) continue;
      const u = attrUnit(el, "placeholder", TF.normalizeSpace(el.getAttribute("placeholder")), ctx);
      if (u) units.push(u);
    }
    for (const el of queryIncludingSelf(scope, "input[type='submit'], input[type='button'], input[type='reset']")) {
      // name 付きの submit はボタンの value がそのまま送信値になるため書き換えない
      if (el.type === "submit" && el.hasAttribute("name")) continue;
      if (!isVisible(el, ctx) || isControlExcluded(el, ctx)) continue;
      const u = attrUnit(el, "value", TF.normalizeSpace(el.value), ctx);
      if (u) units.push(u);
    }
  }

  // roots: 走査の起点（document.body・shadow root・動的に変化した要素を持ち上げたブロック）
  // shouldContinue: false を返したら（復元・再実行で世代が変わったら）走査を打ち切る
  async function collect(roots, opts, shouldContinue = () => true) {
    const ctx = createScanContext(opts);
    const queue = [];
    const formScopes = [];
    for (const root of roots) {
      if (!root || !root.isConnected) continue;
      // 長い文章の <pre> の目印（遅延翻訳で画面に近づいた段落）: その段落だけを走査する
      if (root.nodeType === 1 && ctx.isProseMark(root)) {
        const pre = root.parentElement;
        if (!pre || isInsideExcluded(pre, ctx)) continue;
        let only = ctx.proseOnly.get(pre);
        if (!only) {
          only = new Set();
          ctx.proseOnly.set(pre, only);
          queue.push(pre);
        }
        only.add(root);
        continue;
      }
      formScopes.push(root); // フォーム部品は部品ごとに対象外かを判定する
      if (root.nodeType === 1 && isInsideExcluded(root, ctx)) continue;
      if (root.nodeType === 11 && root.host && isInsideExcluded(root.host, ctx)) continue;
      queue.push(root);
    }
    let sliceStart = now();
    for (let i = 0; i < queue.length; i++) {
      if (now() - sliceStart > C.LIMITS.scanSliceMs) {
        await yieldToMain();
        if (!shouldContinue()) return null;
        sliceStart = now();
      }
      const container = queue[i];
      if (!container.isConnected) continue;
      processContainer(container, ctx, queue);
    }
    for (const sr of ctx.shadowRoots) formScopes.push(sr);
    const formUnits = [];
    for (const scope of formScopes) {
      if (scope.isConnected) collectFormControls(scope, ctx, formUnits);
    }
    const units = ctx.units.concat(formUnits);
    assignPriorities(units);
    return { units, shadowRoots: Array.from(ctx.shadowRoots), deferredRoots: Array.from(ctx.deferredRoots) };
  }

  // 変化したノードを、それを含むブロック（またはインラインブロック・shadow root）まで持ち上げる
  function liftToContainer(node, ctx) {
    let el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) {
      const p = node.parentNode;
      return p && p.nodeType === 11 && p.host ? p : null;
    }
    for (;;) {
      const display = displayOf(el, ctx);
      if (display === "none" || !INLINE_DISPLAYS.has(display)) return el;
      const parent = el.parentElement;
      if (parent) {
        el = parent;
        continue;
      }
      const root = el.getRootNode();
      return root && root.nodeType === 11 && root.host ? root : el;
    }
  }

  // 互いに含まれる起点は外側だけを残す（祖先をたどって判定するので大量の起点でも二乗にならない）
  function dedupeRoots(nodes) {
    const set = new Set();
    for (const n of nodes) if (n && n.isConnected) set.add(n);
    const out = [];
    for (const n of set) {
      let covered = false;
      for (let p = n.parentNode || n.host || null; p; p = p.parentNode || p.host || null) {
        if (set.has(p)) {
          covered = true;
          break;
        }
      }
      if (!covered) out.push(n);
    }
    return out;
  }

  // 言語判定用の見本（script/style/code・コードの <pre> を除いた先頭の文字列）
  function sampleText(root, maxChars = 2000) {
    if (!root) return "";
    const preCache = new Map();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        const tag = p.localName;
        if (NON_RENDERED_TAGS.has(tag) || KEEP_TAGS.has(tag)) return NodeFilter.FILTER_REJECT;
        const pre = p.closest("pre");
        if (pre) {
          if (!preCache.has(pre)) preCache.set(pre, isProseCandidate(pre));
          if (!preCache.get(pre)) return NodeFilter.FILTER_REJECT;
        }
        return /\S/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    let out = "";
    let n;
    while ((n = walker.nextNode()) && out.length < maxChars) out += n.nodeValue.replace(/\s+/g, " ") + " ";
    return out.slice(0, maxChars);
  }

  SJT.collect = Object.freeze({
    CAT,
    UI_CHROME_SELECTOR,
    collect,
    createScanContext,
    fallbackUnits,
    optionUnits,
    isControlExcluded,
    isVisible,
    langOf,
    liftToContainer,
    dedupeRoots,
    isInsideExcluded,
    isInEditable,
    isNoTranslate,
    isHiddenByMarkup,
    isEditableHost,
    isProseCandidate,
    categorize,
    closestComposed,
    composedParent,
    shadowRootOf,
    displayOf,
    normalizeBlockText,
    plainTextOf,
    sampleText,
    assignPriorities
  });
})(globalThis);
