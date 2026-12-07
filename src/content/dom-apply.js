// 訳文の DOM への適用と原文への復元
// ・書き換えたノード・属性は「記録」として原文と適用した訳文の両方を持ち、復元時は現在値が訳文のままのものだけを戻す
// ・記録は WeakRef でノードを参照し、ページが捨てたノードを保持し続けない
// ・自分の DOM 変更の前後で MutationObserver の未配信レコードを処理・破棄し、自分の変更を「サイト側の変化」と誤認しない
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.apply) return;

  const C = global.SJT_CONFIG;
  const TF = SJT.textFilter;
  const COL = SJT.collect;
  const MK = SJT.markup;

  const BILINGUAL_CLASS = C.BILINGUAL_CLASS;
  const FLEX_CLASS = BILINGUAL_CLASS + "--flex";
  const VOLATILE_QUIET_MS = 4000;
  // 並べ替えで動かすと再読み込み・再生停止・入力内容の消失が起きうる要素
  const UNMOVABLE_SELECTOR =
    "iframe, frame, object, embed, video, audio, canvas, input, select, textarea, button, [contenteditable]";
  // 兄弟として対訳を挿入すると構造が崩れる要素
  const NO_SIBLING_TAGS = new Set([
    "li", "summary", "dt", "dd", "td", "th", "tr", "caption", "legend", "option", "optgroup",
    "thead", "tbody", "tfoot", "body", "html"
  ]);

  // 色はページの文字色と混ぜて、明るい背景でも暗い背景でも見えるようにする
  const STYLE_TEXT = [
    `.${BILINGUAL_CLASS} {`,
    "  display: block !important;",
    "  margin: 0.25em 0 0.15em !important;",
    "  padding: 0.1em 0 0.1em 0.65em !important;",
    "  border-inline-start: 3px solid color-mix(in srgb, #1a73e8 65%, currentColor) !important;",
    "  float: none !important;",
    "  position: static !important;",
    "  font-size: 0.92em;",
    "  font-weight: normal;",
    "  font-style: normal;",
    "  line-height: 1.5;",
    "  text-align: start;",
    "  text-indent: 0;",
    "  white-space: pre-line;",
    "  overflow-wrap: anywhere;",
    "}",
    `.${FLEX_CLASS} { flex: 1 1 100%; min-width: 0; grid-column: 1 / -1; }`
  ].join("\n");

  const STATUS = Object.freeze({
    APPLIED: "applied", // DOM を書き換えた
    SAME: "same", // 訳が原文と同じ（書き換えないが翻訳済みとして記録）
    STALE: "stale", // 収集後にサイト側が書き換えた（適用しない。変化は監視側が拾う）
    EXCLUDED: "excluded", // 編集可能になった・ページから外れた
    FALLBACK: "fallback", // タグ構造が合わず適用できない（テキストノードごとに訳し直す）
    EMPTY: "empty" // 訳が空
  });

  let records = [];
  let owners = new WeakMap(); // Text -> 記録（text / bilingual）
  let attrOwners = new WeakMap(); // Element -> Map(attr -> 記録)
  let ownElements = new WeakSet(); // 拡張が挿入した要素（対訳 span・style）
  let spanRecords = new WeakMap(); // 対訳 span -> 記録
  let styleByRoot = new WeakMap(); // Document / ShadowRoot -> style 要素
  let styleRefs = [];
  let churn = new WeakMap(); // ブロック -> { count, lastAt }（サイト側に訳を上書きされた回数）
  let observerHooks = null;
  let mutateDepth = 0;

  function now() {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  function setObserverHooks(hooks) {
    observerHooks = hooks;
  }

  // 自分の DOM 変更を囲む。前に未配信のサイト側レコードを処理し、後に自分の変更のレコードを捨てる
  function mutate(fn) {
    const hooks = mutateDepth === 0 ? observerHooks : null;
    mutateDepth++;
    try {
      if (hooks) hooks.flush();
      return fn();
    } finally {
      mutateDepth--;
      if (hooks) hooks.discard();
    }
  }

  function isOwnElement(el) {
    return ownElements.has(el);
  }

  function ownerOf(node) {
    const rec = owners.get(node);
    return rec && !rec.dead ? rec : null;
  }

  function attrOwned(el, attr) {
    const map = attrOwners.get(el);
    const rec = map && map.get(attr);
    return Boolean(rec && !rec.dead);
  }

  function isVolatile(anchor) {
    const c = churn.get(anchor);
    return Boolean(c && c.count >= C.LIMITS.maxRetranslationsPerBlock && now() - c.lastAt < VOLATILE_QUIET_MS);
  }

  function noteChurn(anchorRef) {
    const anchor = anchorRef && anchorRef.deref();
    if (!anchor) return null;
    const c = churn.get(anchor) || { count: 0, lastAt: 0 };
    c.count += 1;
    c.lastAt = now();
    churn.set(anchor, c);
    return anchor;
  }

  function hasRecords() {
    return records.some((r) => !r.dead);
  }

  // --- 記録 ---

  function claimText(node, value, anchor) {
    let rec = owners.get(node);
    if (!rec || rec.kind !== "text" || rec.dead) {
      rec = {
        kind: "text",
        ref: new WeakRef(node),
        original: node.nodeValue,
        applied: value,
        created: false,
        anchorRef: anchor ? new WeakRef(anchor) : null
      };
      records.push(rec);
      owners.set(node, rec);
    }
    if (node.nodeValue !== value) node.nodeValue = value;
    rec.applied = value;
    return rec;
  }

  function claimCreated(node, anchor) {
    const rec = {
      kind: "text",
      ref: new WeakRef(node),
      original: null,
      applied: node.nodeValue,
      created: true,
      anchorRef: anchor ? new WeakRef(anchor) : null
    };
    records.push(rec);
    owners.set(node, rec);
    return rec;
  }

  function claimAttr(el, attr, value) {
    let map = attrOwners.get(el);
    if (!map) {
      map = new Map();
      attrOwners.set(el, map);
    }
    let rec = map.get(attr);
    if (!rec || rec.dead) {
      rec = {
        kind: "attr",
        ref: new WeakRef(el),
        attr,
        hadAttr: el.hasAttribute(attr),
        original: el.getAttribute(attr),
        originalValue: attr === "value" && el.localName === "input" ? el.value : null,
        applied: value
      };
      records.push(rec);
      map.set(attr, rec);
    }
    if (el.getAttribute(attr) !== value) el.setAttribute(attr, value);
    if (attr === "value" && el.localName === "input" && el.value !== value) el.value = value;
    rec.applied = value;
    return rec;
  }

  function markLang(el) {
    if (!el || el.nodeType !== 1) return;
    const tag = el.localName;
    if (tag === "html" || tag === "body") return;
    if (TF.baseLang(el.getAttribute("lang")) === "ja") return;
    claimAttr(el, "lang", "ja");
  }

  function addOriginalTitle(host, original, translated) {
    if (!host || host.nodeType !== 1 || host.hasAttribute("title")) return;
    if (TF.normalizeSpace(original).toLowerCase() === TF.normalizeSpace(translated).toLowerCase()) return;
    claimAttr(host, "title", TF.normalizeSpace(original).slice(0, 300));
  }

  const TITLE_HOST_SELECTOR = "a, button, [role='button']";

  // 対訳モードで置換した UI 部品（リンク・ボタン）には、ホバーで原文を確認できるよう title を付ける
  function addUiTitles(unit, translated) {
    if (unit.format === "markup") {
      const hosts = [];
      const walk = (level) => {
        for (const seg of level.children) {
          if (seg.kind !== "el") continue;
          if (seg.node.matches(TITLE_HOST_SELECTOR)) hosts.push(seg);
          else walk(seg);
        }
      };
      walk(unit.root);
      for (const seg of hosts) addOriginalTitle(seg.node, COL.plainTextOf(seg), seg.node.textContent);
      if (hosts.length === 0) {
        const host = unit.anchor.closest(TITLE_HOST_SELECTOR);
        if (host) addOriginalTitle(host, COL.plainTextOf(unit.root), host.textContent);
      }
      return;
    }
    const start = unit.targetSeg.node.parentElement;
    const host = (start && start.closest(TITLE_HOST_SELECTOR)) || start;
    addOriginalTitle(host, unit.text, translated);
  }

  // --- スタイル ---

  function ensureStyle(root) {
    if (!root || (root.nodeType !== 9 && root.nodeType !== 11)) return;
    let style = styleByRoot.get(root);
    if (style && style.isConnected) return;
    const doc = root.nodeType === 9 ? root : root.ownerDocument;
    if (!style) {
      style = doc.createElement("style");
      style.id = C.STYLE_ELEMENT_ID;
      style.textContent = STYLE_TEXT;
      ownElements.add(style);
      styleByRoot.set(root, style);
      styleRefs.push(new WeakRef(style));
    }
    const parent = root.nodeType === 9 ? root.head || root.documentElement : root;
    if (parent) parent.appendChild(style);
  }

  // --- 収集時からの変化の確認（B-05: 古い原文の訳で上書きしない）---

  function segIntact(seg) {
    const node = seg.node;
    if (!node || !node.isConnected || node.parentNode !== seg.parent) return false;
    if (seg.kind === "text" || seg.kind === "vtext") return node.nodeValue === seg.raw;
    if (seg.kind === "keep" && node.nodeType === 3) return node.nodeValue === seg.text;
    return true;
  }

  function treeIntact(level) {
    for (const seg of level.children) {
      if (!segIntact(seg)) return false;
      if (seg.kind === "el" && !treeIntact(seg)) return false;
    }
    return true;
  }

  function runIntact(unit) {
    if (unit.format === "single") return segIntact(unit.targetSeg);
    if (unit.format === "plain") return unit.textSegs.every(segIntact);
    return treeIntact(unit.root);
  }

  function currentAttrText(el, attr) {
    if (attr === "label" && el.localName === "option") return el.label;
    if (attr === "value") return el.value;
    return el.getAttribute(attr) || "";
  }

  function cleanSingleLine(text) {
    return String(text).replace(/\s+/g, " ").trim();
  }

  function leadWs(raw) {
    return raw.match(/^\s*/)[0];
  }

  function trailWs(raw) {
    const m = raw.match(/\s*$/);
    return m ? m[0] : "";
  }

  // --- 置換（1 つのテキストノード）---

  function applySingle(unit, translated) {
    const value = cleanSingleLine(translated);
    if (!value) return STATUS.EMPTY;
    const node = unit.targetSeg.node;
    const raw = node.nodeValue;
    const next = leadWs(raw) + value + trailWs(raw);
    claimText(node, next, unit.anchor);
    return next === raw ? STATUS.SAME : STATUS.APPLIED;
  }

  // --- 置換（インラインタグ付き）---

  function tagText(node) {
    let out = "";
    for (const c of node.children) if (c.kind === "text") out += c.value;
    return out;
  }

  function isMovable(node) {
    if (node.nodeType !== 1) return true;
    const active = node.ownerDocument && node.ownerDocument.activeElement;
    if (active && active !== node.ownerDocument.body && (node === active || node.contains(active))) return false;
    if (node.localName.includes("-") || COL.shadowRootOf(node)) return false;
    if (node.matches(UNMOVABLE_SELECTOR) || node.querySelector(UNMOVABLE_SELECTOR)) return false;
    let count = 0;
    for (const el of node.getElementsByTagName("*")) {
      if (++count > 200 || el.localName.includes("-")) return false;
    }
    return true;
  }

  // 隙間（タグとタグの間）の訳文を、その隙間の文字ノードに入れる
  function planGap(segs, rawValue, atStart, atEnd, nextTag, prevTag, ops) {
    let value = rawValue.replace(/\s+/g, " ");
    if (atStart) value = value.trimStart();
    if (atEnd) value = value.trimEnd();
    const carriers = segs.filter((s) => /\S/.test(s.raw));
    if (segs.length === 0) {
      if (!value.trim()) return true;
      // 原文では文字が無かった位置に訳文の文字がある（語順の違い）→ 文字ノードを新しく作る
      const ref = nextTag ? nextTag.node : prevTag ? prevTag.node : null;
      if (!ref || !ref.parentNode) return false;
      ops.push({ type: "create", parent: ref.parentNode, before: nextTag ? nextTag.node : prevTag.node.nextSibling, value });
      return true;
    }
    if (carriers.length === 0 && !value.trim()) return true; // 空白だけの隙間はそのまま
    const carrier = carriers[0] || segs[0];
    let v = value;
    if (atStart && carrier === segs[0]) v = leadWs(carrier.raw) + v;
    if (atEnd && carrier === segs[segs.length - 1]) v += trailWs(carrier.raw);
    ops.push({ type: "set", node: carrier.node, value: v });
    for (const s of carriers) if (s !== carrier) ops.push({ type: "set", node: s.node, value: "" });
    return true;
  }

  // タグの順序が原文と違う階層: ノードを訳文の順に並べ替える（並べ替えできない階層なら失敗）
  function planReorder(src, tr, srcById, ops) {
    if (src.noMove) return false;
    const nodes = src.children.map((c) => c.node);
    const parent = nodes[0] && nodes[0].parentNode;
    if (!parent || nodes.some((n) => n.parentNode !== parent)) return false;
    for (const c of src.children) if (!isMovable(c.node)) return false;

    const pieces = [];
    for (const c of tr.children) {
      if (c.kind === "tag") pieces.push({ tag: c });
      else if (pieces.length && pieces[pieces.length - 1].text !== undefined) pieces[pieces.length - 1].text += c.value;
      else pieces.push({ text: c.value });
    }
    const pool = src.children.filter((c) => c.kind === "text");
    let pi = 0;
    const seq = [];
    pieces.forEach((p, idx) => {
      if (p.tag) {
        seq.push(srcById.get(p.tag.id).node);
        return;
      }
      let value = p.text.replace(/\s+/g, " ");
      if (idx === 0) value = value.trimStart();
      if (idx === pieces.length - 1) value = value.trimEnd();
      if (!value) return;
      if (pi < pool.length) {
        const seg = pool[pi++];
        ops.push({ type: "set", node: seg.node, value });
        seq.push(seg.node);
      } else {
        seq.push({ create: value });
      }
    });
    for (; pi < pool.length; pi++) {
      const seg = pool[pi];
      if (/\S/.test(seg.raw)) ops.push({ type: "set", node: seg.node, value: "" });
      seq.push(seg.node);
    }
    ops.push({ type: "reorder", parent, original: nodes, seq });
    return true;
  }

  function planLevel(src, tr, ops) {
    const srcTags = src.children.filter((c) => c.kind !== "text");
    const trTags = tr.children.filter((c) => c.kind === "tag");
    if (srcTags.length !== trTags.length) return false;
    const trById = new Map(trTags.map((t) => [t.id, t]));
    const srcById = new Map(srcTags.map((s) => [s.id, s]));
    for (const s of srcTags) {
      const t = trById.get(s.id);
      if (!t) return false;
      if (s.kind === "el") {
        if (!planLevel(s, t, ops)) return false;
      } else if (s.kind === "vtext") {
        const value = cleanSingleLine(tagText(t));
        if (!value) return false;
        ops.push({ type: "set", node: s.node, value: leadWs(s.raw) + value + trailWs(s.raw) });
      }
    }

    const sameOrder = srcTags.every((s, i) => trTags[i].id === s.id);
    if (!sameOrder) return planReorder(src, tr, srcById, ops);

    const trGaps = [""];
    for (const c of tr.children) {
      if (c.kind === "tag") trGaps.push("");
      else trGaps[trGaps.length - 1] += c.value;
    }
    const srcGaps = [[]];
    for (const c of src.children) {
      if (c.kind === "text") srcGaps[srcGaps.length - 1].push(c);
      else srcGaps.push([]);
    }
    const n = srcTags.length;
    for (let k = 0; k <= n; k++) {
      const ok = planGap(srcGaps[k], trGaps[k], k === 0, k === n, k < n ? srcTags[k] : null, k > 0 ? srcTags[k - 1] : null, ops);
      if (!ok) return false;
    }
    return true;
  }

  function executeOps(ops, unit) {
    const anchor = unit.anchor;
    const doc = anchor.ownerDocument || document;
    let changed = false;
    for (const op of ops) {
      if (op.type === "set") {
        if (op.node.nodeValue !== op.value) changed = true;
        claimText(op.node, op.value, anchor);
      } else if (op.type === "create") {
        const node = doc.createTextNode(op.value);
        const before = op.before && op.before.parentNode === op.parent ? op.before : null;
        op.parent.insertBefore(node, before);
        claimCreated(node, anchor);
        changed = true;
      } else if (op.type === "reorder") {
        const last = op.original[op.original.length - 1];
        const ref = last.nextSibling;
        const created = [];
        const seqNodes = op.seq.map((item) => {
          if (item.create === undefined) return item;
          const node = doc.createTextNode(item.create);
          created.push(node);
          return node;
        });
        records.push({
          kind: "order",
          parentRef: new WeakRef(op.parent),
          nodeRefs: op.original.map((n) => new WeakRef(n))
        });
        for (const node of seqNodes) op.parent.insertBefore(node, ref);
        for (const node of created) claimCreated(node, anchor);
        changed = true;
      }
    }
    return changed;
  }

  function applyMarkup(unit, translated) {
    let parsed;
    try {
      parsed = MK.parse(String(translated).trim());
    } catch {
      return STATUS.FALLBACK;
    }
    if (!MK.validate(parsed, unit.root)) return STATUS.FALLBACK;
    const ops = [];
    if (!planLevel(unit.root, parsed, ops)) return STATUS.FALLBACK;
    return executeOps(ops, unit) ? STATUS.APPLIED : STATUS.SAME;
  }

  // --- 対訳 ---

  function canPlaceAfter(container, display) {
    if (NO_SIBLING_TAGS.has(container.localName) || !container.parentElement) return false;
    let style;
    try {
      style = getComputedStyle(container);
    } catch {
      return false;
    }
    if (style.position === "absolute" || style.position === "fixed" || style.position === "sticky") return false;
    let parentDisplay = "block";
    try {
      parentDisplay = getComputedStyle(container.parentElement).display;
    } catch {
      /* 既定値のまま */
    }
    if (/flex|grid|table|contents|ruby/.test(parentDisplay)) return false;
    return /flex|grid/.test(display);
  }

  // flex / grid の行方向コンテナの末尾に display:block の要素を足すと横に並ぶため、
  // 単独のブロックならその直後に、そうでなければ折り返し用のクラスを付けて中に入れる
  function placeBilingual(span, unit) {
    const container = unit.container;
    let mode = "inside";
    if (container.nodeType === 1) {
      let display = "block";
      let direction = "row";
      try {
        const cs = getComputedStyle(container);
        display = cs.display;
        direction = cs.flexDirection;
      } catch {
        /* 既定値のまま */
      }
      const rowFlex = /flex/.test(display) && !/column/.test(direction);
      if (rowFlex || /grid/.test(display)) mode = canPlaceAfter(container, display) ? "after" : "flex";
    }
    if (mode === "after") {
      // 同じコンテナの別の対訳が既に直後にあれば、その後ろに並べる
      let ref = container;
      while (ref.nextSibling && ref.nextSibling.nodeType === 1 && ownElements.has(ref.nextSibling)) ref = ref.nextSibling;
      ref.after(span);
      return;
    }
    if (mode === "flex") span.classList.add(FLEX_CLASS);
    const last = unit.last;
    if (last && last.parentNode && last.isConnected) last.parentNode.insertBefore(span, last.nextSibling);
    else container.appendChild(span);
  }

  function dropBilingual(rec) {
    if (rec.dead) return;
    rec.dead = true;
    const span = rec.spanRef && rec.spanRef.deref();
    if (span && span.parentNode) span.remove();
    for (const ref of rec.sourceRefs) {
      const node = ref.deref();
      if (node && owners.get(node) === rec) owners.delete(node);
    }
  }

  function applyBilingual(unit, translated) {
    const text = String(translated)
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n");
    if (!text) return STATUS.EMPTY;
    for (const old of unit.supersedes || []) dropBilingual(old);
    const rec = { kind: "bilingual", spanRef: null, sourceRefs: [], anchorRef: new WeakRef(unit.anchor) };
    const same = TF.normalizeSpace(text).toLowerCase() === TF.normalizeSpace(unit.text).toLowerCase();
    if (!same) {
      const doc = unit.anchor.ownerDocument || document;
      const span = doc.createElement("span");
      span.className = BILINGUAL_CLASS;
      span.setAttribute("lang", "ja");
      span.setAttribute("translate", "no"); // 他の翻訳機能による二重翻訳を防ぐ
      span.textContent = text;
      ownElements.add(span);
      placeBilingual(span, unit);
      ensureStyle(span.getRootNode());
      rec.spanRef = new WeakRef(span);
      spanRecords.set(span, rec);
    }
    for (const seg of unit.textSegs) {
      owners.set(seg.node, rec);
      rec.sourceRefs.push(new WeakRef(seg.node));
    }
    records.push(rec);
    return same ? STATUS.SAME : STATUS.APPLIED;
  }

  // --- 属性（option の label・placeholder・ボタンの value）---

  // 訳が原文と同じ属性: 書き換えずに翻訳済みとして記録だけする
  function markAttrDone(el, attr) {
    let map = attrOwners.get(el);
    if (!map) {
      map = new Map();
      attrOwners.set(el, map);
    }
    if (map.has(attr) && !map.get(attr).dead) return;
    const current = el.getAttribute(attr);
    const rec = { kind: "attr", ref: new WeakRef(el), attr, hadAttr: current !== null, original: current, applied: current };
    records.push(rec);
    map.set(attr, rec);
  }

  function applyAttr(unit, translated) {
    const el = unit.el;
    const value = cleanSingleLine(translated);
    if (!value) return STATUS.EMPTY;
    if (value === unit.text) {
      markAttrDone(el, unit.attr);
      return STATUS.SAME;
    }
    claimAttr(el, unit.attr, value);
    if (unit.attr === "value") {
      addOriginalTitle(el, unit.text, value);
      markLang(el);
    }
    return STATUS.APPLIED;
  }

  // 待機中（遅延・バッチ分割・非同期応答）に編集可能・除外属性・送信名付きボタンへ変わっていないかをノード単位で確認する（CR-02/CR-03）
  function levelAllowed(level, ctx) {
    for (const seg of level.children) {
      if (!seg.node) continue;
      if (seg.kind === "keep" || seg.kind === "opaque") {
        if (COL.isInEditable(seg.node)) return false;
        continue;
      }
      if (COL.isInEditable(seg.node) || COL.isInsideExcluded(seg.node, ctx)) return false;
      if (seg.kind === "el" && !levelAllowed(seg, ctx)) return false;
    }
    return true;
  }

  function isUnitStillAllowed(unit) {
    const ctx = COL.createScanContext({ isOwnElement });
    if (unit.kind === "attr") {
      const el = unit.el;
      if (!el || !el.isConnected) return false;
      if (el.localName === "option" || el.localName === "optgroup") {
        const sel = el.closest("select");
        if (!sel || COL.isControlExcluded(sel, ctx)) return false;
        return !COL.isHiddenByMarkup(el) && !COL.isNoTranslate(el) && !COL.isEditableHost(el);
      }
      if (COL.isControlExcluded(el, ctx)) return false;
      if (unit.attr === "value" && el.localName === "input" && el.type === "submit" && el.hasAttribute("name")) return false;
      return true;
    }
    if (!unit.anchor || !unit.anchor.isConnected || !unit.container || !unit.container.isConnected) return false;
    if (COL.isInEditable(unit.anchor) || COL.isInEditable(unit.container)) return false;
    if (unit.container.nodeType === 1 && COL.isInsideExcluded(unit.container, ctx)) return false;
    if (unit.anchor !== unit.container && COL.isInsideExcluded(unit.anchor, ctx)) return false;
    if (unit.format === "single") {
      const n = unit.targetSeg && unit.targetSeg.node;
      return Boolean(n && !COL.isInEditable(n) && !COL.isInsideExcluded(n, ctx));
    }
    if (unit.format === "plain") {
      return unit.textSegs.every((s) => s.node && !COL.isInEditable(s.node) && !COL.isInsideExcluded(s.node, ctx));
    }
    return levelAllowed(unit.root, ctx);
  }

  // --- 入口 ---

  // opts: { displayMode: "bilingual" | "replace" }
  function applyUnit(unit, translated, opts = {}) {
    if (typeof translated !== "string" || !translated.trim()) return STATUS.EMPTY;
    return mutate(() => {
      if (!isUnitStillAllowed(unit)) return STATUS.EXCLUDED;
      if (unit.kind === "attr") {
        const el = unit.el;
        if (cleanSingleLine(currentAttrText(el, unit.attr)) !== unit.text) return STATUS.STALE;
        return applyAttr(unit, translated);
      }
      if (!runIntact(unit)) return STATUS.STALE;

      if (unit.applyMode === "bilingual") return applyBilingual(unit, translated);

      const status = unit.format === "markup" ? applyMarkup(unit, translated) : applySingle(unit, translated);
      if (status === STATUS.APPLIED) {
        if (unit.coversContainer && unit.container.nodeType === 1) markLang(unit.container);
        if (unit.group === "ui" && opts.displayMode === "bilingual") addUiTitles(unit, translated);
      }
      return status;
    });
  }

  // --- サイト側の変化への追従（B-05）---

  // 訳を入れた文字ノードをサイト側が書き換えた: 記録を外し（復元時にサイトの値を壊さない）、再翻訳の対象に戻す
  function noteTextChanged(node) {
    const rec = owners.get(node);
    if (!rec || rec.dead) return null;
    if (rec.kind === "text") {
      if (node.nodeValue === rec.applied) return null;
      rec.dead = true;
      owners.delete(node);
      return noteChurn(rec.anchorRef);
    }
    if (rec.kind === "bilingual") {
      dropBilingual(rec); // 原文が変わったので古い対訳を外す（呼び出し側が自分の変更レコードを捨てる）
      return noteChurn(rec.anchorRef);
    }
    return null;
  }

  // サイト側が対訳 span を取り除いた（再描画など）: 記録を外して、そのブロックを訳し直せるようにする
  function noteOwnRemoved(node) {
    if (node.nodeType !== 1 || !ownElements.has(node)) return false;
    const rec = spanRecords.get(node);
    if (!rec || rec.dead) return false;
    dropBilingual(rec);
    return true;
  }

  // サイト側が原文テキストノードを削除した（空になった通知等）: 対訳も取り除き、残りの文字があれば再走査させる（CR-11）
  function noteSourceRemoved(node) {
    if (!node || ownElements.has(node)) return false;
    let needRescan = false;
    const handleText = (textNode) => {
      const rec = owners.get(textNode);
      if (!rec || rec.dead) return;
      if (rec.kind === "bilingual") {
        const hasOtherLive = rec.sourceRefs.some((r) => {
          const n = r.deref();
          return n && n !== textNode && n.isConnected;
        });
        dropBilingual(rec);
        if (hasOtherLive) needRescan = true;
      } else if (rec.kind === "text") {
        rec.dead = true;
        owners.delete(textNode);
      }
    };
    if (node.nodeType === 3) {
      handleText(node);
      return needRescan;
    }
    if (node.nodeType === 1) {
      const walker = (node.ownerDocument || document).createTreeWalker(node, 4 /* NodeFilter.SHOW_TEXT */);
      let t;
      while ((t = walker.nextNode())) handleText(t);
    }
    return needRescan;
  }

  // 翻訳後に編集可能になった領域（インライン編集の開始など）は原文に戻す（B-01 / CR-10: 順序記録も逆順で戻す）
  function restoreWithin(root) {
    if (!root || typeof root.contains !== "function") return 0;
    let restored = 0;
    mutate(() => {
      for (let i = records.length - 1; i >= 0; i--) {
        const rec = records[i];
        if (rec.dead) continue;
        if (rec.kind === "order") {
          const parent = rec.parentRef.deref();
          if (!parent || (parent !== root && !root.contains(parent))) continue;
          try {
            restoreRecord(rec);
          } catch (err) {
            console.warn("[SJT] restore failed:", err);
          }
          rec.dead = true;
          restored++;
          continue;
        }
        const node =
          rec.kind === "bilingual"
            ? (rec.spanRef && rec.spanRef.deref()) || (rec.sourceRefs[0] && rec.sourceRefs[0].deref())
            : rec.ref.deref();
        if (!node || (node !== root && !root.contains(node))) continue;
        try {
          restoreRecord(rec);
        } catch (err) {
          console.warn("[SJT] restore failed:", err);
        }
        rec.dead = true;
        if (rec.kind === "attr") {
          const map = attrOwners.get(node);
          if (map && map.get(rec.attr) === rec) map.delete(rec.attr);
        }
        restored++;
      }
    });
    return restored;
  }

  function noteAttrChanged(el, attr) {
    const map = attrOwners.get(el);
    const rec = map && map.get(attr);
    if (!rec || rec.dead) return false;
    if (el.getAttribute(attr) === rec.applied) return false;
    rec.dead = true;
    map.delete(attr);
    return true;
  }

  // --- 復元 ---

  function restoreRecord(rec) {
    if (rec.kind === "text") {
      const node = rec.ref.deref();
      if (!node) return;
      if (owners.get(node) === rec) owners.delete(node);
      if (node.nodeValue !== rec.applied) return; // サイト側が書き換えた値は残す
      if (rec.created) {
        if (node.parentNode) node.remove();
      } else if (rec.original !== rec.applied) {
        node.nodeValue = rec.original;
      }
    } else if (rec.kind === "order") {
      const parent = rec.parentRef.deref();
      const nodes = rec.nodeRefs.map((r) => r.deref());
      if (!parent || nodes.some((n) => !n || n.parentNode !== parent)) return;
      const origSet = new Set(nodes);
      const slots = [];
      for (const child of parent.childNodes) {
        if (origSet.has(child)) slots.push(child);
      }
      if (slots.length !== nodes.length) return;
      const all = Array.from(parent.childNodes);
      const firstIdx = all.indexOf(slots[0]);
      const lastIdx = all.indexOf(slots[slots.length - 1]);
      if (lastIdx - firstIdx + 1 === slots.length) {
        const ref = slots[slots.length - 1].nextSibling;
        for (const n of nodes) parent.insertBefore(n, ref);
        return;
      }
      // 間にサイト側が挿入した要素がある場合でも、外部要素の相対位置を変えずに元の並べ順だけを取り戻す（CR-10）
      const doc = parent.ownerDocument || document;
      const markers = slots.map((slot) => {
        const m = doc.createTextNode("");
        parent.insertBefore(m, slot);
        return m;
      });
      for (let k = 0; k < nodes.length; k++) {
        parent.insertBefore(nodes[k], markers[k]);
        markers[k].remove();
      }
    } else if (rec.kind === "bilingual") {
      dropBilingual(rec);
    } else if (rec.kind === "attr") {
      const el = rec.ref.deref();
      if (!el) return;
      if (currentAttrText(el, rec.attr) !== rec.applied) return;
      if (rec.hadAttr && rec.original !== null) el.setAttribute(rec.attr, rec.original);
      else el.removeAttribute(rec.attr);
      if (rec.attr === "value" && rec.originalValue !== null && el.localName === "input") {
        el.value = rec.originalValue;
      }
    }
  }

  function restoreAll() {
    const list = records;
    records = [];
    mutate(() => {
      for (let i = list.length - 1; i >= 0; i--) {
        const rec = list[i];
        if (rec.dead && rec.kind !== "order") continue;
        try {
          restoreRecord(rec);
        } catch (err) {
          console.warn("[SJT] restore failed:", err);
        }
        rec.dead = true;
      }
      for (const ref of styleRefs) {
        const style = ref.deref();
        if (style && style.parentNode) style.remove();
      }
    });
    owners = new WeakMap();
    attrOwners = new WeakMap();
    ownElements = new WeakSet();
    spanRecords = new WeakMap();
    styleByRoot = new WeakMap();
    styleRefs = [];
    churn = new WeakMap();
  }

  // ページが捨てたノードの記録を取り除く（B-18）。ノードは WeakRef で持つため GC を妨げない
  function purge() {
    records = records.filter((rec) => {
      if (rec.kind === "order") return Boolean(rec.parentRef.deref());
      if (rec.dead) return false;
      if (rec.kind === "bilingual") {
        return Boolean((rec.spanRef && rec.spanRef.deref()) || rec.sourceRefs.some((r) => r.deref()));
      }
      return Boolean(rec.ref.deref());
    });
    styleRefs = styleRefs.filter((r) => r.deref());
  }

  SJT.apply = Object.freeze({
    STATUS,
    setObserverHooks,
    mutate,
    applyUnit,
    runIntact,
    currentAttrText,
    isUnitStillAllowed,
    isOwnElement,
    ownerOf,
    attrOwned,
    isVolatile,
    hasRecords,
    noteTextChanged,
    noteAttrChanged,
    noteOwnRemoved,
    noteSourceRemoved,
    restoreWithin,
    restoreAll,
    purge
  });
})(globalThis);
