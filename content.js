const BILINGUAL_STYLE_ID = "sjt-bilingual-style";
const BILINGUAL_CLASS = "sjt-bilingual-trans";
const DONE_ATTR = "data-sjt-done";

// サブツリーごとスキップするタグ（<select>・<input>・<textarea>は専用コレクタで可視テキストだけ拾う）
const EXCLUDED_SUBTREE_TAGS = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "CODE", "PRE",
  "TEXTAREA", "INPUT", "SVG", "CANVAS", "IFRAME",
  "AUDIO", "VIDEO", "KBD", "SAMP", "VAR", "TEMPLATE",
  "HEAD", "SELECT", "OPTION", "TOOL-TIP"
]);

// 対訳モードでもレイアウト崩壊を防ぐため「完全置換」にするUI領域・コントロール
const UI_CHROME_SELECTOR =
  "header, nav, aside, footer, button, [role='navigation'], [role='banner'], [role='contentinfo'], [role='button'], a.Button, a.btn";

// 対訳モード（本文エリア）で除外する祖先
const BILINGUAL_EXCLUDED_SELECTOR =
  "script, style, noscript, code, pre, textarea, input, select, svg, tool-tip, [aria-hidden='true'], [hidden], .sr-only, .visually-hidden, .headerlink, " +
  UI_CHROME_SELECTOR;

// 対訳モード（本文エリア）の翻訳候補
const BILINGUAL_CANDIDATE_SELECTOR =
  "p, h1, h2, h3, h4, h5, h6, li, blockquote, figcaption, td, th, dt, dd, summary, label, div, span.note";

// 翻訳不要な汎用略語（小文字で照合）
const SKIP_EXACT_TERMS = new Set([
  "url", "id", "ok", "api", "faq", "html", "css", "json", "xml",
  "http", "https", "ssh", "gpg", "ai", "ui", "ux", "pc", "os", "npm",
  "db", "cli", "ami", "ari", "cdr", "sip", "tls", "dns", "fax", "ttl"
]);

const STYLE_LABELS = {
  standard: "標準",
  tech: "IT技術文書",
  polite: "です・ます調",
  casual: "カジュアル",
  literal: "原文重視"
};

let isTranslated = false;
let activeSession = null;

// 原文復元用マップ & 二重翻訳防止セット
const savedTextNodes = new Map();       // TextNode -> original nodeValue
const savedOptionNodes = new Map();     // HTMLOptionElement -> original text
const savedPlaceholders = new Map();    // Element -> original placeholder
const savedInputValues = new Map();     // HTMLInputElement -> original value
const addedTitleEls = new Set();        // 原文確認用に仮付与した title 属性の復元用
const markedDoneEls = new Set();        // data-sjt-done を付与した要素の復元用
let translatedBilingualEls = new WeakSet();
let translatedSelectEls = new WeakSet();

// 動的監視 & 自己DOM更新ガード
let mutationObserver = null;
let dynamicDebounceTimer = null;
let isDynamicBusy = false;
let pendingDynamicScan = false;
let selectListenerAttached = false;
let isApplyingDom = false;

function ensureBilingualStyle() {
  if (document.getElementById(BILINGUAL_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = BILINGUAL_STYLE_ID;
  style.textContent = [
    "." + BILINGUAL_CLASS + " {",
    "  display: block;",
    "  margin-top: 4px;",
    "  margin-bottom: 2px;",
    "  padding: 2px 0 2px 10px;",
    "  border-left: 3px solid #1a73e8;",
    "  font-size: 0.92em;",
    "  font-weight: normal;",
    "  font-style: normal;",
    "  line-height: 1.5;",
    "  opacity: 0.88;",
    "  white-space: pre-wrap;",
    "  word-break: break-word;",
    "}"
  ].join("\n");
  (document.head || document.documentElement).appendChild(style);
}

// 翻訳不要なテキスト（日本語済み・技術識別子・URL・メール・数値略記・チケットID等）を除外
function shouldTranslateText(text) {
  if (!text || text.length < 2) return false;
  if (/[ぁ-んァ-ヶ]/.test(text)) return false;
  if (SKIP_EXACT_TERMS.has(text.toLowerCase())) return false;
  if (!/[A-Za-z\u00C0-\u024F\u4E00-\u9FFF\uAC00-\uD7AF]/.test(text)) return false;
  if (/^©\s*\d{4}/i.test(text)) return false;
  if (/^https?:\/\/\S+$/i.test(text)) return false;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return false;
  if (/^@[\w.-]+$/.test(text)) return false;
  if (/^\d+(?:\.\d+)?[kmb]$/i.test(text)) return false;
  if (/^(?:0x)?[0-9a-f]{7,40}$/i.test(text)) return false;

  // 空白を含まない単一トークンの技術識別子（app_amd / say.c / ASTERISK-30027 / certified-22.8-cert6 / MessageSend 等）
  if (!/\s/.test(text)) {
    if (text.includes("_") && /^[A-Za-z0-9_.\-]+$/.test(text)) return false;
    if (/^[A-Za-z0-9_\-]+\.[A-Za-z0-9]{1,6}$/.test(text)) return false;
    if (/^[A-Z][A-Z0-9]+-\d+$/.test(text)) return false;
    if (/^[A-Za-z0-9._\-]*\d+\.\d+[A-Za-z0-9._\-]*$/.test(text)) return false;
    if (/^[A-Za-z0-9]+$/.test(text) && /[a-z][A-Z]/.test(text)) return false;
  }

  return true;
}

// サブツリー全体が非表示・除外対象かを判定
function isSubtreeExcluded(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
  if (EXCLUDED_SUBTREE_TAGS.has(el.tagName)) return true;
  if (el.classList.contains(BILINGUAL_CLASS)) return true;
  if (el.classList.contains("headerlink")) return true;
  if (el.hidden) return true;
  if (el.getAttribute("aria-hidden") === "true") return true;
  if (el.tagName === "DIALOG" && !el.open) return true;

  if (el.hasAttribute("popover")) {
    try {
      if (!el.matches(":popover-open")) return true;
    } catch {
      return true;
    }
  }

  if (
    el.parentElement &&
    el.parentElement.tagName === "DETAILS" &&
    !el.parentElement.open &&
    el.tagName !== "SUMMARY"
  ) {
    return true;
  }

  if (
    el.classList.contains("sr-only") ||
    el.classList.contains("visually-hidden") ||
    el.classList.contains("show-on-focus")
  ) {
    return true;
  }

  const style = window.getComputedStyle(el);
  if (style.display === "none") return true;
  return false;
}

// 要素が画面上に実際に表示されているか判定（Androidブラウザ互換）
function isLeafElementVisible(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;

  if (typeof el.checkVisibility === "function") {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      return false;
    }
  } else {
    const style = window.getComputedStyle(el);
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

  // 1pxクリップ系のスクリーンリーダー専用要素を除外
  if (rect.width <= 1 && rect.height <= 1) {
    const style = window.getComputedStyle(el);
    if (style.overflow === "hidden" || style.clipPath !== "none" || style.clip !== "auto") {
      return false;
    }
  }

  return true;
}

// 要素内の「本当に見えているテキスト」だけを抽出（本文対訳時はUI部品サブツリーも除外して重複防止）
function extractVisibleText(el, skipUiChrome) {
  if (!el || isSubtreeExcluded(el)) return "";

  const parts = [];
  const walker = document.createTreeWalker(
    el,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (isSubtreeExcluded(node)) return NodeFilter.FILTER_REJECT;
          if (skipUiChrome && node !== el && node.matches(UI_CHROME_SELECTOR)) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_SKIP;
        }
        if (savedTextNodes.has(node)) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || !isLeafElementVisible(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        const trimmed = node.nodeValue.trim();
        if (!trimmed || trimmed === "¶" || trimmed === "#") {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  let current;
  while ((current = walker.nextNode())) {
    parts.push(current.nodeValue.trim());
  }

  return parts.join(" ").replace(/\s+/g, " ").replace(/\s*¶\s*$/, "").trim();
}

function isInViewport(el) {
  const rect = el.getBoundingClientRect();
  return rect.bottom >= 0 && rect.top <= (window.innerHeight || document.documentElement.clientHeight);
}

// フォーム部品の可視テキスト（選択中option・placeholder・inputボタン）を低コストに収集
function collectVisibleFormControlTargets(root = document.body) {
  if (!root) return [];
  const targets = [];

  // 1. 表示中 <select> の現在選択されている1件のみ（他の選択肢は開くまで0トークン）
  const selects = root.querySelectorAll("select");
  for (const sel of selects) {
    if (!isLeafElementVisible(sel)) continue;
    const opt = sel.options[sel.selectedIndex] || sel.options[0];
    if (!opt || savedOptionNodes.has(opt)) continue;
    const text = opt.text.trim();
    if (!shouldTranslateText(text)) continue;
    targets.push({
      kind: "option",
      option: opt,
      text,
      priority: isInViewport(sel) ? 0 : 1
    });
  }

  // 2. 表示中 <input>/<textarea> の placeholder
  const placeholderEls = root.querySelectorAll("input[placeholder], textarea[placeholder]");
  for (const el of placeholderEls) {
    if (savedPlaceholders.has(el)) continue;
    if (!isLeafElementVisible(el)) continue;
    const text = (el.getAttribute("placeholder") || "").trim();
    if (!shouldTranslateText(text)) continue;
    targets.push({
      kind: "placeholder",
      element: el,
      text,
      priority: isInViewport(el) ? 0 : 1
    });
  }

  // 3. 表示中 <input type="submit|button|reset"> のボタンラベル
  const inputButtons = root.querySelectorAll(
    "input[type='submit'], input[type='button'], input[type='reset']"
  );
  for (const el of inputButtons) {
    if (savedInputValues.has(el)) continue;
    if (!isLeafElementVisible(el)) continue;
    const text = (el.value || "").trim();
    if (!shouldTranslateText(text)) continue;
    targets.push({
      kind: "inputValue",
      element: el,
      text,
      priority: isInViewport(el) ? 0 : 1
    });
  }

  return targets;
}

// テキストノード置換の収集（onlyUiChrome=true のときはサイドバー・ヘッダー・ナビ・ボタン等のみ収集）
function collectTextNodeTargets(root = document.body, onlyUiChrome = false) {
  if (!root) return [];
  const targets = [];

  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          return isSubtreeExcluded(node)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP;
        }

        if (savedTextNodes.has(node)) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || !isLeafElementVisible(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (onlyUiChrome && !parent.closest(UI_CHROME_SELECTOR)) {
          return NodeFilter.FILTER_REJECT;
        }
        const text = node.nodeValue.trim();
        if (!shouldTranslateText(text)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  let current;
  while ((current = walker.nextNode())) {
    targets.push({
      kind: "node",
      node: current,
      text: current.nodeValue.trim(),
      attachOriginalTitle: onlyUiChrome,
      priority: isInViewport(current.parentElement) ? 0 : 1
    });
  }

  return targets;
}

// 置換モード：ページ全体の可視テキスト＋フォーム部品を完全置換
function collectReplaceTargets(root = document.body) {
  return collectTextNodeTargets(root, false).concat(collectVisibleFormControlTargets(root));
}

// ハイブリッド対訳モード：
// ・サイドバー / ヘッダー / ナビ / フッター / ボタン / フォーム → レイアウト非破壊の「完全置換」
// ・本文エリアの段落 / 見出し / リスト等 → 原文＋青い左線の「両方表示（対訳）」
function collectHybridBilingualTargets(root = document.body) {
  if (!root) return [];

  // 1. UI領域（サイドバー・ヘッダー・ナビ・フッター・ボタン）はテキストノード単位で完全置換
  const uiTargets = collectTextNodeTargets(root, true);

  // 2. 本文エリアは末端ブロック単位で対訳表示
  const all = Array.from(root.querySelectorAll(BILINGUAL_CANDIDATE_SELECTOR));
  const filtered = [];
  const textByEl = new Map();

  for (const el of all) {
    if (translatedBilingualEls.has(el)) continue;
    if (el.hasAttribute(DONE_ATTR)) continue;
    if (el.classList.contains(BILINGUAL_CLASS)) continue;
    if (el.closest(BILINGUAL_EXCLUDED_SELECTOR)) continue;
    if (el.querySelector("." + BILINGUAL_CLASS + ", [" + DONE_ATTR + "]")) continue;
    if (isSubtreeExcluded(el) || !isLeafElementVisible(el)) continue;

    // div は他のブロック・フォーム要素を含まない末端コンテナのみ対象にする
    if (el.tagName === "DIV") {
      if (
        el.querySelector(
          "p, div, ul, ol, table, blockquote, h1, h2, h3, h4, h5, h6, pre, label, button, form, select, dl, section, nav, header, footer"
        )
      ) {
        continue;
      }
    }

    // 入れ子リスト（ul/ol/nav）を含む親 li は丸ごと結合せず、子要素側に任せる
    if (el.tagName === "LI" && el.querySelector("ul, ol, nav")) {
      continue;
    }

    const text = extractVisibleText(el, true);
    if (!shouldTranslateText(text)) continue;

    filtered.push(el);
    textByEl.set(el, text);
  }

  // 候補の中にさらに別の候補を子孫として含む親要素を除外
  const candidateSet = new Set(filtered);
  const leafElements = filtered.filter((el) => {
    for (const child of el.querySelectorAll(BILINGUAL_CANDIDATE_SELECTOR)) {
      if (candidateSet.has(child)) return false;
    }
    return true;
  });

  const bodyTargets = leafElements.map((el) => ({
    kind: "element",
    element: el,
    text: textByEl.get(el),
    priority: isInViewport(el) ? 0 : 1
  }));

  // 3. フォーム部品（選択中option・placeholder・inputボタン）
  const formTargets = collectVisibleFormControlTargets(root);

  return uiTargets.concat(bodyTargets, formTargets);
}

function markDone(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
  el.setAttribute(DONE_ATTR, "1");
  markedDoneEls.add(el);
}

function applyTranslation(target, translated) {
  if (typeof translated !== "string" || !translated.trim()) return false;
  const cleanTranslated = translated.trim();

  isApplyingDom = true;
  try {
    if (target.kind === "node") {
      if (!target.node.isConnected) return false;
      const raw = target.node.nodeValue;
      if (!savedTextNodes.has(target.node)) {
        savedTextNodes.set(target.node, raw);
      }
      const leading = raw.match(/^\s*/)?.[0] || "";
      const trailing = raw.match(/\s*$/)?.[0] || "";
      target.node.nodeValue = leading + cleanTranslated + trailing;

      // UIメニューを完全置換した場合、ホバーで元の英語を確認できるよう title を付与（既存titleは上書きしない）
      const parent = target.node.parentElement;
      if (parent) {
        markDone(parent);
        if (
          target.attachOriginalTitle &&
          cleanTranslated.toLowerCase() !== target.text.trim().toLowerCase()
        ) {
          const titleHost = parent.closest("a, button") || parent;
          if (!titleHost.hasAttribute("title")) {
            titleHost.setAttribute("title", target.text);
            addedTitleEls.add(titleHost);
          }
        }
      }
      return true;
    }

    if (target.kind === "option") {
      if (!target.option.isConnected) return false;
      if (!savedOptionNodes.has(target.option)) {
        savedOptionNodes.set(target.option, target.option.text);
      }
      target.option.text = cleanTranslated;
      return true;
    }

    if (target.kind === "placeholder") {
      if (!target.element.isConnected) return false;
      if (!savedPlaceholders.has(target.element)) {
        savedPlaceholders.set(target.element, target.element.getAttribute("placeholder") || "");
      }
      target.element.setAttribute("placeholder", cleanTranslated);
      return true;
    }

    if (target.kind === "inputValue") {
      if (!target.element.isConnected) return false;
      if (!savedInputValues.has(target.element)) {
        savedInputValues.set(target.element, target.element.value || "");
      }
      if (!target.element.hasAttribute("title")) {
        target.element.setAttribute("title", target.text);
        addedTitleEls.add(target.element);
      }
      target.element.value = cleanTranslated;
      markDone(target.element);
      return true;
    }

    // 対訳モード（本文エリアのブロック要素）
    const el = target.element;
    if (!el.isConnected || translatedBilingualEls.has(el)) return false;

    // 原文と訳文が同一の場合は冗長表示を省く
    if (cleanTranslated.toLowerCase() === target.text.trim().toLowerCase()) {
      translatedBilingualEls.add(el);
      markDone(el);
      return false;
    }

    const transEl = document.createElement("span");
    transEl.className = BILINGUAL_CLASS;
    transEl.setAttribute("lang", "ja");
    transEl.textContent = cleanTranslated;
    el.appendChild(transEl);
    translatedBilingualEls.add(el);
    markDone(el);
    return true;
  } finally {
    isApplyingDom = false;
  }
}

function detectSourceLang(preferred) {
  if (preferred && preferred !== "auto") return preferred;
  const htmlLang = (document.documentElement.lang || "en").toLowerCase();
  const base = htmlLang.split("-")[0];
  return base === "ja" ? "en" : base;
}

// 重複排除＋画面内優先＋文字数ベース動的バッチ生成
function buildOptimizedBatches(targets, maxChars, maxItems) {
  const sorted = [...targets].sort((a, b) => a.priority - b.priority);

  const uniqueMap = new Map();
  for (const target of sorted) {
    if (!uniqueMap.has(target.text)) {
      uniqueMap.set(target.text, []);
    }
    uniqueMap.get(target.text).push(target);
  }

  const batches = [];
  let currentTexts = [];
  let currentChars = 0;

  for (const text of uniqueMap.keys()) {
    const projectedChars = currentChars + text.length + 4;
    if (
      currentTexts.length > 0 &&
      (currentTexts.length >= maxItems || projectedChars > maxChars)
    ) {
      batches.push(currentTexts);
      currentTexts = [];
      currentChars = 0;
    }
    currentTexts.push(text);
    currentChars += text.length + 4;
  }

  if (currentTexts.length > 0) {
    batches.push(currentTexts);
  }

  return { batches, uniqueMap };
}

async function translateWithBuiltIn(targets, sourceLang) {
  if (!("Translator" in self)) {
    throw new Error("このブラウザは内蔵Translator APIに非対応です。GeminiまたはDeepLを選択してください。");
  }

  const translator = await Translator.create({
    sourceLanguage: detectSourceLang(sourceLang),
    targetLanguage: "ja"
  });

  const { batches, uniqueMap } = buildOptimizedBatches(targets, 10000, 1000);
  let applied = 0;

  for (const batch of batches) {
    for (const text of batch) {
      try {
        const translated = await translator.translate(text);
        for (const target of uniqueMap.get(text) || []) {
          if (applyTranslation(target, translated)) applied++;
        }
      } catch {
        // 個別の失敗は無視して続行
      }
    }
  }

  return {
    count: applied,
    cacheHits: 0,
    apiCalls: 0,
    usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 }
  };
}

async function translateInParallelBatches(
  targets,
  { maxChars, maxItems, concurrency, messageBuilder }
) {
  const { batches, uniqueMap } = buildOptimizedBatches(targets, maxChars, maxItems);
  const stats = {
    count: 0,
    cacheHits: 0,
    apiCalls: 0,
    usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 }
  };

  if (batches.length === 0) return stats;

  let nextIdx = 0;
  let firstError = null;

  async function worker() {
    while (nextIdx < batches.length && !firstError) {
      const idx = nextIdx++;
      const texts = batches[idx];

      try {
        const res = await chrome.runtime.sendMessage(messageBuilder(texts));
        if (!res || !res.ok) {
          throw new Error(res?.error || "翻訳リクエストに失敗しました。");
        }

        texts.forEach((origText, i) => {
          const translated = res.translations?.[i];
          for (const target of uniqueMap.get(origText) || []) {
            if (applyTranslation(target, translated)) stats.count++;
          }
        });

        stats.cacheHits += res.cacheHits || 0;
        stats.apiCalls += res.apiCalls || 0;
        if (res.usage) {
          stats.usage.inputTokens += res.usage.inputTokens || 0;
          stats.usage.outputTokens += res.usage.outputTokens || 0;
          stats.usage.thoughtTokens += res.usage.thoughtTokens || 0;
        }
      } catch (err) {
        if (!firstError) firstError = err;
      }
    }
  }

  const workerCount = Math.min(concurrency, batches.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (firstError) throw firstError;
  return stats;
}

function resolveEngine(req) {
  if (req.engine !== "auto") return req.engine;
  if ("Translator" in self) return "builtin";
  if (req.geminiApiKey?.trim()) return "gemini";
  if (req.deeplApiKey?.trim()) return "deepl";
  throw new Error("内蔵AI非対応の環境です。GeminiまたはDeepLのAPIキーを設定してください。");
}

async function executeTranslation(targets, session) {
  if (targets.length === 0) {
    return {
      count: 0,
      cacheHits: 0,
      apiCalls: 0,
      usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 }
    };
  }

  if (session.engine === "builtin") {
    return translateWithBuiltIn(targets, session.sourceLang);
  }

  if (session.engine === "gemini") {
    return translateInParallelBatches(targets, {
      maxChars: 3500,
      maxItems: 80,
      concurrency: 3,
      messageBuilder: (texts) => ({
        type: "GEMINI_TRANSLATE",
        texts,
        apiKey: session.geminiApiKey,
        model: session.geminiModel,
        style: session.geminiStyle,
        customPrompt: session.geminiCustomPrompt,
        useCache: session.useCache
      })
    });
  }

  return translateInParallelBatches(targets, {
    maxChars: 4500,
    maxItems: 50,
    concurrency: 2,
    messageBuilder: (texts) => ({
      type: "DEEPL_TRANSLATE",
      texts,
      apiKey: session.deeplApiKey,
      useCache: session.useCache
    })
  });
}

// モーダルやアコーディオン展開時の差分翻訳を実行
async function runDynamicTranslation() {
  if (!isTranslated || !activeSession) return;
  if (isDynamicBusy) {
    pendingDynamicScan = true;
    return;
  }

  isDynamicBusy = true;
  try {
    const targets =
      activeSession.displayMode === "bilingual"
        ? collectHybridBilingualTargets(document.body)
        : collectReplaceTargets(document.body);

    if (targets.length > 0) {
      await executeTranslation(targets, activeSession);
    }
  } catch {
    // 動的要素のバックグラウンド翻訳失敗はサイレントに無視
  } finally {
    isDynamicBusy = false;
    if (pendingDynamicScan && isTranslated) {
      pendingDynamicScan = false;
      scheduleDynamicTranslation();
    }
  }
}

function scheduleDynamicTranslation() {
  if (!isTranslated || !activeSession?.autoWatch) return;
  if (dynamicDebounceTimer) clearTimeout(dynamicDebounceTimer);
  dynamicDebounceTimer = setTimeout(() => {
    dynamicDebounceTimer = null;
    runDynamicTranslation();
  }, 260);
}

// <select> をクリック・タップした瞬間だけ残りの選択肢をオンデマンド翻訳
async function handleSelectInteraction(event) {
  if (!isTranslated || !activeSession?.autoWatch) return;
  const selectEl = event.target?.closest?.("select");
  if (!selectEl || translatedSelectEls.has(selectEl)) return;

  translatedSelectEls.add(selectEl);
  const targets = Array.from(selectEl.options)
    .filter((opt) => !savedOptionNodes.has(opt) && shouldTranslateText(opt.text.trim()))
    .map((opt) => ({
      kind: "option",
      option: opt,
      text: opt.text.trim(),
      priority: 0
    }));

  if (targets.length === 0) return;

  try {
    await executeTranslation(targets, activeSession);
  } catch {
    translatedSelectEls.delete(selectEl);
  }
}

function startDynamicWatch() {
  stopDynamicWatch();
  if (!activeSession?.autoWatch) return;

  mutationObserver = new MutationObserver((mutations) => {
    if (isApplyingDom) return;
    for (const m of mutations) {
      if (m.type === "childList" && m.addedNodes.length > 0) {
        const hasRealChange = Array.from(m.addedNodes).some((n) => {
          if (n.nodeType !== Node.ELEMENT_NODE) return true;
          if (n.classList?.contains(BILINGUAL_CLASS)) return false;
          return true;
        });
        if (hasRealChange) {
          scheduleDynamicTranslation();
          return;
        }
      } else if (m.type === "attributes") {
        scheduleDynamicTranslation();
        return;
      }
    }
  });

  mutationObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["open", "hidden", "aria-hidden", "aria-expanded", "style", "class"]
  });

  if (!selectListenerAttached) {
    document.addEventListener("pointerdown", handleSelectInteraction, true);
    document.addEventListener("focusin", handleSelectInteraction, true);
    selectListenerAttached = true;
  }
}

function stopDynamicWatch() {
  if (mutationObserver) {
    mutationObserver.disconnect();
    mutationObserver = null;
  }
  if (dynamicDebounceTimer) {
    clearTimeout(dynamicDebounceTimer);
    dynamicDebounceTimer = null;
  }
  pendingDynamicScan = false;
  if (selectListenerAttached) {
    document.removeEventListener("pointerdown", handleSelectInteraction, true);
    document.removeEventListener("focusin", handleSelectInteraction, true);
    selectListenerAttached = false;
  }
}

function restorePage() {
  stopDynamicWatch();
  isApplyingDom = true;
  try {
    for (const [node, original] of savedTextNodes.entries()) {
      if (node.isConnected) {
        node.nodeValue = original;
      }
    }
    savedTextNodes.clear();

    for (const [opt, original] of savedOptionNodes.entries()) {
      if (opt.isConnected) {
        opt.text = original;
      }
    }
    savedOptionNodes.clear();

    for (const [el, original] of savedPlaceholders.entries()) {
      if (el.isConnected) {
        el.setAttribute("placeholder", original);
      }
    }
    savedPlaceholders.clear();

    for (const [el, original] of savedInputValues.entries()) {
      if (el.isConnected) {
        el.value = original;
      }
    }
    savedInputValues.clear();

    for (const el of addedTitleEls) {
      if (el.isConnected) {
        el.removeAttribute("title");
      }
    }
    addedTitleEls.clear();

    for (const el of markedDoneEls) {
      if (el.isConnected) {
        el.removeAttribute(DONE_ATTR);
      }
    }
    markedDoneEls.clear();

    document.querySelectorAll("." + BILINGUAL_CLASS).forEach((el) => el.remove());
  } finally {
    isApplyingDom = false;
  }

  translatedBilingualEls = new WeakSet();
  translatedSelectEls = new WeakSet();
  isTranslated = false;
  activeSession = null;
}

chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  if (req.type === "TRANSLATE_PAGE") {
    if (isTranslated) {
      restorePage();
    }

    const displayMode = req.displayMode === "bilingual" ? "bilingual" : "replace";
    if (displayMode === "bilingual") {
      ensureBilingualStyle();
    }

    let selectedEngine;
    try {
      selectedEngine = resolveEngine(req);
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
      return;
    }

    const targets =
      displayMode === "bilingual"
        ? collectHybridBilingualTargets(document.body)
        : collectReplaceTargets(document.body);

    if (targets.length === 0) {
      sendResponse({ ok: false, error: "表示中の翻訳対象テキストが見つかりませんでした。" });
      return;
    }

    const session = {
      engine: selectedEngine,
      displayMode,
      sourceLang: req.sourceLang,
      geminiApiKey: req.geminiApiKey,
      geminiModel: req.geminiModel,
      geminiStyle: req.geminiStyle,
      geminiCustomPrompt: req.geminiCustomPrompt,
      deeplApiKey: req.deeplApiKey,
      useCache: req.useCache !== false,
      autoWatch: req.autoWatch !== false
    };

    const modeLabel = displayMode === "bilingual" ? "対訳(UI置換)" : "置換";
    let label = "";
    if (selectedEngine === "builtin") {
      label = "Chrome内蔵AI・" + modeLabel;
    } else if (selectedEngine === "gemini") {
      const styleName = STYLE_LABELS[req.geminiStyle] || STYLE_LABELS.standard;
      label = "Gemini(" + styleName + ")・" + modeLabel;
    } else {
      label = "DeepL・" + modeLabel;
    }

    executeTranslation(targets, session)
      .then((stats) => {
        isTranslated = true;
        activeSession = session;
        startDynamicWatch();
        sendResponse({
          ok: true,
          usedEngine: label,
          ...stats
        });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: err.message });
      });

    return true;
  }

  if (req.type === "RESTORE_PAGE") {
    restorePage();
    sendResponse({ ok: true });
  }
});
// === EOF content.js ===