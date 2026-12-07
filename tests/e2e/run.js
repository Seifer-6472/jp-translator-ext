// E2E: 実 Chrome に拡張機能（テスト用に API の送信先をモックへ差し替えたコピー）を読み込み、REVIEW の再現ケースを確認する
// 使い方は tests/README.md を参照
"use strict";
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");

const puppeteer = require("puppeteer-core");
const REPO = path.resolve(process.env.SJT_REPO || path.join(__dirname, "..", ".."));
const CHROME = process.env.SJT_CHROME || defaultChromePath();
// テスト用の拡張機能のコピーはリポジトリの外（OS の一時フォルダ）に作る
const OUT_DIR = path.resolve(process.env.SJT_OUT_DIR || path.join(os.tmpdir(), "sjt-e2e"));
const EXT_DIR = path.join(OUT_DIR, "ext-test");
const FIXTURES = path.join(__dirname, "fixtures");
const ONLY = process.argv.slice(2);

const KANA = "あいうえおかきくけこさしすせそたちつてとなにぬねのは";
const kanaText = (s) => s.replace(/[A-Za-z]/g, (c) => KANA[c.toLowerCase().charCodeAt(0) - 97]);
const kanaMarkup = (s) =>
  s
    .split(/(<[^>]*>|&[a-z#0-9]+;)/i)
    .map((part, i) => (i % 2 ? part : kanaText(part)))
    .join("");

// 語順が変わる訳（タグの並べ替えの確認用）
const CANNED = {
  "Click <t0>Save</t0> in the <t1>menu</t1>.": "<t1>めにゅう</t1>の<t0>ほぞん</t0>をくりっく。",
  'Click <t i="0">Save</t> in the <t i="1">menu</t>.': '<t i="1">めにゅう</t>の<t i="0">ほぞん</t>をくりっく。'
};

const mock = {
  delayMs: 0,
  log: [],
  failGemini: 0,
  failOnText: null,
  truncateBatchOver: 0,
  safetyPattern: null,
  rejectThinkingLevel: null,
  invalidKey400: false,
  abnormalPattern: null,
  rateLimitOnce: 0,
  rateLimitLong: false,
  dropExact: null,
  corruptNestingFor: null,
  beforeSendResponse: null
};

function resetMock() {
  mock.delayMs = 0;
  mock.log = [];
  mock.failGemini = 0;
  mock.failOnText = null;
  mock.truncateBatchOver = 0;
  mock.safetyPattern = null;
  mock.rejectThinkingLevel = null;
  mock.invalidKey400 = false;
  mock.abnormalPattern = null;
  mock.rateLimitOnce = 0;
  mock.rateLimitLong = false;
  mock.dropExact = null;
  mock.corruptNestingFor = null;
  mock.beforeSendResponse = null;
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

async function handleGemini(body, res) {
  const items = JSON.parse(body.contents[0].parts[0].text);
  const sys = body.systemInstruction.parts[0].text;
  const isMarkup = sys.includes("番号付きタグ");
  mock.log.push({ engine: "gemini", items, isMarkup, sys, gen: body.generationConfig });
  if (mock.beforeSendResponse) {
    const fn = mock.beforeSendResponse;
    mock.beforeSendResponse = null;
    await fn({ items, isMarkup });
  }
  if (mock.invalidKey400) {
    return sendJson(res, 400, { error: { message: "API key not valid. Please pass a valid API key." } });
  }
  if (mock.rejectThinkingLevel && body.generationConfig?.thinkingConfig?.thinkingLevel === mock.rejectThinkingLevel) {
    return sendJson(res, 400, {
      error: { message: "Invalid value at 'generation_config.thinking_config.thinking_level'" }
    });
  }
  if (mock.rateLimitLong) {
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
    return res.end(JSON.stringify({ error: { message: "Resource exhausted" } }));
  }
  if (mock.rateLimitOnce > 0) {
    mock.rateLimitOnce--;
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "1" });
    return res.end(JSON.stringify({ error: { message: "Too many requests" } }));
  }
  if (mock.failGemini > 0) {
    mock.failGemini--;
    return sendJson(res, 500, { error: { message: "mock failure" } });
  }
  if (mock.failOnText && items.some((it) => it.t.includes(mock.failOnText))) {
    return sendJson(res, 500, { error: { message: "mock targeted failure" } });
  }
  if (mock.safetyPattern && items.some((it) => it.t.includes(mock.safetyPattern))) {
    return sendJson(res, 200, {
      candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 0, thoughtsTokenCount: 0 }
    });
  }
  if (mock.truncateBatchOver > 0 && items.length > mock.truncateBatchOver) {
    return sendJson(res, 200, {
      candidates: [{ content: { parts: [{ text: '[{"i":0,"t":"trunc' }] }, finishReason: "MAX_TOKENS" }],
      usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 5, thoughtsTokenCount: 0 }
    });
  }
  const out = [];
  for (const { i, t } of items) {
    if (t.includes("DROPME") || (mock.dropExact && t === mock.dropExact)) continue;
    let tr;
    if (isMarkup && mock.corruptNestingFor && t.includes(mock.corruptNestingFor)) tr = "<t0>外</t0><t1>内</t1>";
    else if (mock.abnormalPattern && t.includes(mock.abnormalPattern)) tr = "あ".repeat(400);
    else if (CANNED[t]) tr = CANNED[t];
    else if (isMarkup && t.includes("BREAKTAGS")) tr = kanaText(t.replace(/<[^>]*>/g, ""));
    else tr = isMarkup ? kanaMarkup(t) : kanaText(t);
    out.push({ i, t: tr });
  }
  sendJson(res, 200, {
    candidates: [
      {
        content: { parts: [{ thought: true, text: "Let me think about this. [not json]" }, { text: JSON.stringify(out) }] },
        finishReason: "STOP"
      }
    ],
    usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 22, thoughtsTokenCount: 3 }
  });
}

function handleDeepl(body, res) {
  mock.log.push({ engine: "deepl", body });
  const translations = body.text.map((t) => ({
    text: CANNED[t] || (body.tag_handling ? kanaMarkup(t) : kanaText(t)),
    detected_source_language: "EN",
    billed_characters: t.length
  }));
  sendJson(res, 200, { translations });
}

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname.startsWith("/page/")) {
      const name = url.pathname.slice(6).replace(/[^a-z0-9_-]/gi, "");
      const file = path.join(FIXTURES, name + ".html");
      if (!fs.existsSync(file)) {
        res.writeHead(404);
        return res.end("not found");
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(file));
    }
    if (req.method === "POST") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        setTimeout(() => {
          Promise.resolve()
            .then(async () => {
              const body = JSON.parse(raw);
              if (url.pathname.startsWith("/gemini/")) return await handleGemini(body, res);
              if (url.pathname.startsWith("/deepl/")) return handleDeepl(body, res);
              res.writeHead(404);
              res.end();
            })
            .catch((err) => {
              if (!res.headersSent) sendJson(res, 400, { error: { message: String(err) } });
            });
        }, mock.delayMs);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function defaultChromePath() {
  if (process.platform === "win32") return "C:/Program Files/Google/Chrome/Application/chrome.exe";
  if (process.platform === "darwin") return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  return "/usr/bin/google-chrome";
}

// 拡張機能に含めないもの（ドキュメント、テスト、依存パッケージ）
const SKIP_DIRS = new Set(["tests", "node_modules", "review", "readme"]);

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || /\.md$/i.test(entry.name)) continue;
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function buildExtension(port) {
  fs.rmSync(EXT_DIR, { recursive: true, force: true });
  copyDir(REPO, EXT_DIR);
  const cfgPath = path.join(EXT_DIR, "src/shared/config.js");
  let cfg = fs.readFileSync(cfgPath, "utf8");
  cfg = cfg
    .replace("https://generativelanguage.googleapis.com/v1beta/models/", `http://127.0.0.1:${port}/gemini/models/`)
    .replace("https://api-free.deepl.com/v2/translate", `http://127.0.0.1:${port}/deepl/free/v2/translate`)
    .replace("https://api.deepl.com/v2/translate", `http://127.0.0.1:${port}/deepl/pro/v2/translate`)
    .replace("autoCharsPerRun: 150000", "autoCharsPerRun: 4000");
  fs.writeFileSync(cfgPath, cfg);
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  manifest.host_permissions.push("http://127.0.0.1/*");
  fs.writeFileSync(path.join(EXT_DIR, "manifest.json"), JSON.stringify(manifest, null, 2));
}

// --- テスト補助 ---

const results = [];
let current = null;
function check(cond, label, detail) {
  current.checks.push({ ok: Boolean(cond), label, detail: cond ? undefined : detail });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hasLatin = (s) => /[A-Za-z]/.test(s);
const hasKana = (s) => /[\u3040-\u309f]/.test(s);

async function main() {
  const server = await startServer();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  buildExtension(port);

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    pipe: true,
    enableExtensions: [EXT_DIR],
    args: ["--no-first-run", "--no-default-browser-check", "--window-size=1000,800"],
    defaultViewport: { width: 1000, height: 800 }
  });
  const swTarget = await browser.waitForTarget((t) => t.type() === "service_worker", { timeout: 10000 });
  const worker = await swTarget.worker();
  worker.on("console", (m) => process.env.SJT_DEBUG && console.log("[sw]", m.text()));
  const sw = (fn, ...args) => worker.evaluate(fn, ...args);

  const defaults = {
    displayMode: "replace",
    engine: "gemini",
    geminiApiKey: "test-gemini-key",
    deeplApiKey: "test-deepl-key:fx",
    externalConsent: { gemini: Date.now(), deepl: Date.now() },
    autoWatch: true,
    lazyTranslate: false,
    useCache: false
  };
  const setSettings = (extra = {}) =>
    sw(async (o) => {
      const keep = await chrome.storage.local.get("sjtUsageStats");
      await chrome.storage.local.clear();
      await chrome.storage.local.set({ ...o });
      if (keep.sjtUsageStats && o.__keepUsage) await chrome.storage.local.set(keep);
    }, { ...defaults, ...extra });
  const clearCache = () => sw(() => SJT_CACHE.clear());

  async function openPage(name) {
    const page = await browser.newPage();
    page.on("console", (m) => process.env.SJT_DEBUG && console.log("[page]", m.text()));
    page.on("pageerror", (e) => console.log("[pageerror]", e.message));
    await page.goto(`${base}/page/${name}`, { waitUntil: "load" });
    await page.bringToFront();
    return page;
  }
  const flow = (action, url) =>
    sw(
      async (action, url) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.url === url);
        if (!tab) return { ok: false, error: "tab not found" };
        try {
          if (action === "translate") {
            const prep = await SJT_FLOW.prepare(tab.id);
            return await SJT_FLOW.translate(tab.id, prep.frameIds, prep.session);
          }
          if (action === "restore") return await SJT_FLOW.restore(tab.id);
          if (action === "cancel") return await SJT_FLOW.cancel(tab.id);
          if (action === "status") return await SJT_FLOW.getStatus(tab.id);
        } catch (e) {
          return { ok: false, code: e.code, error: e.message, thrown: true, engine: e.engine };
        }
      },
      action,
      url
    );

  const snapshotDom = (page) =>
    page.evaluate(() => ({
      body: document.body.innerHTML,
      shadow: document.getElementById("widget") && document.getElementById("widget").shadowRoot
        ? document.getElementById("widget").shadowRoot.innerHTML
        : null,
      styles: document.querySelectorAll("#sjt-bilingual-style").length
    }));
  const text = (page, sel) => page.$eval(sel, (el) => el.textContent);

  const tests = {
    async replaceGemini() {
      await setSettings({ displayMode: "replace" });
      const page = await openPage("basic");
      const before = await snapshotDom(page);
      mock.log = [];
      const res = await flow("translate", page.url());
      check(res.ok, "translate ok", res);
      check(res.count > 10, "many units applied", res.count);
      for (const sel of ["#title", "#p-plain", "#li-inner", "#sum", "#nav-home", "#cookie-btn", "#hex", "#modal-p"]) {
        const t = await text(page, sel);
        if (sel === "#modal-p") check(hasLatin(t), "hidden modal not translated", t);
        else check(!hasLatin(t) && hasKana(t), `translated ${sel}`, t);
      }
      // インライン要素を保ったまま 1 文として訳す（D-02）
      const inline = await page.$eval("#p-inline", (p) => ({ text: p.textContent, link: !!p.querySelector("#p-link"), b: !!p.querySelector("#p-b") }));
      check(!hasLatin(inline.text) && inline.link && inline.b, "inline markup kept", inline);
      const sentAsOne = mock.log.some((l) => l.items.some((it) => it.t === "Click <t0>this link</t0> to download the <t1>latest</t1> version."));
      check(sentAsOne, "inline paragraph sent as one markup unit", mock.log.map((l) => l.items.map((i) => i.t)).flat().slice(0, 40));
      check((await text(page, "#code1")) === "npm install", "code kept");
      check(mock.log.some((l) => l.items.some((it) => it.t === "Run <c0>npm install</c0> to install dependencies.")), "code sent as context (B-11)");
      // 並べ替え
      const order = await page.$eval("#p-reorder", (p) => Array.from(p.children).map((c) => c.id));
      check(order.join(",") === "ro-a,ro-b", "tags reordered to Japanese order", order);
      // li の直下テキスト・ボタン付き div・flex（B-10）
      const liOuter = await page.$eval("#li-outer", (li) => li.firstChild.nodeValue);
      check(!hasLatin(liOuter), "li direct text translated (B-10)", liOuter);
      const cookie = await page.$eval("#cookie", (d) => d.firstChild.nodeValue);
      check(!hasLatin(cookie), "div direct text with button translated (B-10)", cookie);
      const flex = await page.$eval("#flexrow", (d) => d.firstChild.nodeValue);
      check(!hasLatin(flex), "flex direct text translated", flex);
      // フォーム（B-02）
      const form = await page.evaluate(() => {
        const f = document.getElementById("form1");
        const sel = document.getElementById("sel");
        return {
          fruit: new FormData(f).get("fruit"),
          optText: sel.options[0].text,
          optLabel: sel.options[0].label,
          optValue: sel.options[0].value,
          named: document.getElementById("submit-named").value,
          namedSubmitData: new FormData(f, document.getElementById("submit-named")).get("action"),
          plain: document.getElementById("submit-plain").value,
          btn: document.getElementById("btn-input").value,
          placeholder: document.getElementById("q").placeholder
        };
      });
      check(form.fruit === "Apple pie" && form.optText === "Apple pie" && form.optValue === "Apple pie", "option submit value unchanged (B-02)", form);
      check(!hasLatin(form.optLabel), "option label translated", form);
      check(form.named === "Save changes" && form.namedSubmitData === "Save changes", "named submit untouched (B-02)", form);
      check(!hasLatin(form.plain) && !hasLatin(form.btn), "unnamed submit/button translated", form);
      check(!hasLatin(form.placeholder), "placeholder translated", form);
      // 除外（B-01・B-16）
      check((await text(page, "#editor")) === "Draft email to my boss", "contenteditable untouched (B-01)");
      check(!mock.log.some((l) => l.items.some((it) => it.t.includes("Draft email"))), "contenteditable not sent (B-01/S-03)");
      check((await text(page, "#notr")) === "Brand Name Product", "translate=no untouched (B-16)");
      check((await text(page, "#notr2")) === "Another brand name", ".notranslate untouched (B-16)");
      check((await text(page, "#svg-text")) === "Chart label text", "svg text untouched (B-16)");
      check((await text(page, "#hidden-p")) === "Hidden paragraph text", "hidden untouched");
      check((await text(page, "#ja")) === "これは日本語の文章です。", "japanese untouched");
      check(mock.log.some((l) => l.items.some((it) => it.t.includes("Привет"))), "cyrillic sent (B-12)");
      // 件数ズレ（B-03）: 落とされた文は原文のまま、他の文はずれない
      check((await text(page, "#dropme")) === "This sentence DROPME should fail", "dropped item stays original (B-03)");
      check(res.failed >= 1, "failed counted", res.failed);
      // タグを壊した訳は採用せず、テキストノードごとに訳し直す
      const bt = await page.$eval("#breaktags", (p) => ({ text: p.textContent, link: !!p.querySelector("#bt-a") }));
      check(!hasLatin(bt.text) && bt.link, "broken-tag translation falls back per text node", bt);
      // React 風の隣接テキストノード
      const react = await page.$eval("#react-like", (p) => Array.from(p.childNodes).map((n) => n.nodeValue));
      check(react.length === 3 && react[1] === "3" && !hasLatin(react.join("")), "adjacent text nodes translated per slot", react);
      // shadow DOM
      const shadow = await page.$eval("#widget", (w) => w.shadowRoot.getElementById("shadow-p").textContent);
      check(!hasLatin(shadow), "open shadow DOM translated (D-05)", shadow);
      // lang="ja"（D-05）
      const lang = await page.$eval("#title", (h) => h.getAttribute("lang"));
      check(lang === "ja", "lang=ja on replaced block (D-05)", lang);
      // Gemini リクエスト（思考パート除外・maxOutputTokens・インジェクション対策）
      const g = mock.log.find((l) => l.engine === "gemini");
      check(g && g.gen.maxOutputTokens > 0 && g.gen.responseSchema.items.type === "OBJECT", "gemini indexed schema + maxOutputTokens (B-03/S-05)", g && g.gen);
      check(g && /信頼できないデータ/.test(g.sys), "prompt injection boundary (S-05)");
      // UI と本文は別バッチ（S-05）
      const mixed = mock.log.some((l) => l.items.some((it) => it.t === "Home") && l.items.some((it) => it.t.includes("simple paragraph")));
      check(!mixed, "UI and body in separate batches (S-05)");

      // 復元（B-05・B-19）
      const r = await flow("restore", page.url());
      check(r.ok !== false, "restore ok", r);
      const after = await snapshotDom(page);
      check(after.body === before.body, "body restored exactly", diff(before.body, after.body));
      check(after.shadow === before.shadow, "shadow restored exactly", diff(before.shadow || "", after.shadow || ""));
      check(after.styles === 0, "style removed (B-19)");
      const st = await flow("status", page.url());
      check(st && st.state === "idle", "state idle after restore", st);
      await page.close();
    },

    async bilingual() {
      await setSettings({ displayMode: "bilingual" });
      const page = await openPage("basic");
      const before = await snapshotDom(page);
      const res = await flow("translate", page.url());
      check(res.ok, "translate ok", res);
      const info = await page.evaluate(() => {
        const spans = Array.from(document.querySelectorAll(".sjt-bilingual-trans"));
        const after = (id) => {
          const el = document.getElementById(id);
          const s = el.querySelector(".sjt-bilingual-trans") || (el.nextElementSibling && el.nextElementSibling.matches(".sjt-bilingual-trans") ? el.nextElementSibling : null);
          return s ? s.textContent : null;
        };
        const flex = document.getElementById("flexrow");
        return {
          count: spans.length,
          plain: after("p-plain"),
          liOuter: Array.from(document.getElementById("li-outer").children).some((c) => c.matches(".sjt-bilingual-trans")),
          liInner: after("li-inner"),
          // flex の行コンテナでは横に並べない（B-10）
          flexInside: Array.from(flex.children).filter((c) => c.matches(".sjt-bilingual-trans")).map((c) => c.className),
          flexAfter: Boolean(flex.nextElementSibling && flex.nextElementSibling.matches(".sjt-bilingual-trans")),
          flexAfterText: flex.nextElementSibling && flex.nextElementSibling.matches(".sjt-bilingual-trans") ? flex.nextElementSibling.textContent : null,
          nav: document.getElementById("nav-home").textContent,
          navTitle: document.getElementById("nav-home").getAttribute("title"),
          btn: document.getElementById("cookie-btn").textContent,
          styleCount: document.querySelectorAll("#sjt-bilingual-style").length,
          shadowSpan: !!document.getElementById("widget").shadowRoot.querySelector(".sjt-bilingual-trans"),
          shadowStyle: !!document.getElementById("widget").shadowRoot.querySelector("#sjt-bilingual-style"),
          inlineSpan: after("p-inline"),
          lang: spans.every((s) => s.getAttribute("lang") === "ja")
        };
      });
      check(info.count > 10, "bilingual spans inserted", info.count);
      check(info.plain && !hasLatin(info.plain), "plain paragraph has translation", info.plain);
      check(info.liOuter && info.liInner, "nested li both translated (B-10)", info);
      check(
        info.flexAfter === true &&
          info.flexInside.length === 0 &&
          Boolean(info.flexAfterText) &&
          !hasLatin(info.flexAfterText) &&
          hasKana(info.flexAfterText),
        "flex row container places bilingual span after container (B-10)",
        info
      );
      check(!hasLatin(info.nav) && info.navTitle === "Home", "UI chrome replaced with original as title", info);
      check(!hasLatin(info.btn), "button replaced in bilingual mode", info.btn);
      check(info.styleCount === 1 && info.shadowSpan && info.shadowStyle, "style injected into document and shadow root", info);
      check(info.inlineSpan && !info.inlineSpan.includes("<"), "inline paragraph plain bilingual text", info.inlineSpan);
      check(info.lang, "spans have lang=ja");
      if (process.env.SJT_SHOT) await page.screenshot({ path: path.join(OUT_DIR, "bilingual.png"), fullPage: true });
      await flow("restore", page.url());
      const after = await snapshotDom(page);
      check(after.body === before.body, "bilingual restored exactly", diff(before.body, after.body));
      check(after.shadow === before.shadow, "shadow restored exactly");
      check(after.styles === 0, "style removed");
      await page.close();
    },

    async dynamic() {
      await setSettings({ displayMode: "replace" });
      const page = await openPage("basic");
      const res = await flow("translate", page.url());
      check(res.ok, "translate ok", res);
      // 自己変更によって不要な再スキャンが起きない（B-06）
      mock.log = [];
      await sleep(1200);
      check(mock.log.length === 0, "no spurious self-rescan after translate (B-06)", mock.log.length);
      // 可視スピナーのクラス変化だけでは再走査しない（AG-01）
      await page.evaluate(() => {
        for (let i = 0; i < 4; i++) document.getElementById("spin").classList.toggle("on");
      });
      await sleep(500);
      check(mock.log.length === 0, "visible spinner class toggle causes no rescan (AG-01)", mock.log.length);
      // 追加された段落
      await page.evaluate(() => {
        const p = document.createElement("p");
        p.id = "dyn1";
        p.textContent = "Freshly added paragraph";
        document.querySelector("main").appendChild(p);
      });
      await page.waitForFunction(() => !/[A-Za-z]/.test(document.getElementById("dyn1").textContent), { timeout: 4000 }).catch(() => {});
      check(!hasLatin(await text(page, "#dyn1")), "dynamically added paragraph translated");
      // 260ms 未満の周期でクラスが変わり続けても、モーダルが訳される（B-07）
      await page.evaluate(() => {
        window.__spin = setInterval(() => document.getElementById("spin").classList.toggle("on"), 100);
        setTimeout(() => document.getElementById("modal").classList.add("open"), 300);
      });
      const t0 = Date.now();
      await page.waitForFunction(() => !/[A-Za-z]/.test(document.getElementById("modal-p").textContent), { timeout: 5000 }).catch(() => {});
      const modal = await text(page, "#modal-p");
      check(!hasLatin(modal), "modal translated despite constant mutations (B-07)", { modal, ms: Date.now() - t0 });
      await page.evaluate(() => clearInterval(window.__spin));
      // サイト側が訳した文字ノードを書き換えた → 訳し直す（B-05）
      await page.evaluate(() => {
        document.getElementById("p-plain").firstChild.nodeValue = "Updated by the site";
      });
      await page.waitForFunction(() => !/[A-Za-z]/.test(document.getElementById("p-plain").textContent), { timeout: 4000 }).catch(() => {});
      const upd = await text(page, "#p-plain");
      check(upd === kanaText("Updated by the site"), "site-updated text retranslated (B-05)", upd);
      // React 風: 数字だけの文字ノードの更新で文が壊れない
      await page.evaluate(() => {
        document.getElementById("react-like").childNodes[1].nodeValue = "5";
      });
      await sleep(1500);
      const react = await page.$eval("#react-like", (p) => Array.from(p.childNodes).map((n) => n.nodeValue));
      check(react[1] === "5" && !hasLatin(react.join("")), "letterless dynamic node update keeps sentence", react);
      // 選択肢: 操作したときに残りを訳す（B-19）
      await page.focus("#sel");
      await page.waitForFunction(() => !/[A-Za-z]/.test(document.getElementById("sel").options[1].label), { timeout: 4000 }).catch(() => {});
      const opt2 = await page.$eval("#sel", (s) => ({ label: s.options[1].label, value: s.options[1].value }));
      check(!hasLatin(opt2.label) && opt2.value === "Banana bread", "select options translated on focus (B-19)", opt2);
      // 動的に追加された選択肢
      await page.evaluate(() => {
        const o = document.createElement("option");
        o.textContent = "Cherry tart";
        document.getElementById("sel").appendChild(o);
        document.getElementById("sel").blur();
      });
      await sleep(400);
      await page.focus("#sel");
      await page.waitForFunction(() => !/[A-Za-z]/.test(document.getElementById("sel").options[2].label), { timeout: 4000 }).catch(() => {});
      const opt3 = await page.$eval("#sel", (s) => s.options[2].label);
      check(!hasLatin(opt3), "late-added option translated on next interaction (B-19)", opt3);
      // 編集可能領域への入力は翻訳しない（B-01）
      await page.evaluate(() => {
        const p = document.createElement("p");
        p.textContent = "Typed into the editor";
        document.getElementById("editor").appendChild(p);
      });
      await sleep(1500);
      check((await page.$eval("#editor", (e) => e.textContent)).includes("Typed into the editor"), "editor additions not translated (B-01)");
      // 翻訳後に編集可能になった領域は原文に戻す
      await page.evaluate(() => document.getElementById("p-code").setAttribute("contenteditable", "true"));
      await sleep(600);
      const pcode = await text(page, "#p-code");
      check(pcode === "Run npm install to install dependencies.", "region that became editable restored (B-01)", pcode);
      // 語順並べ替え済みブロックが編集可能になっても子要素の順序まで復元される（CR-10 / AG）
      await page.evaluate(() => document.getElementById("p-reorder").setAttribute("contenteditable", "true"));
      await sleep(400);
      const reordAfterCe = await page.$eval("#p-reorder", (p) => ({
        order: Array.from(p.children).map((c) => c.id).join(","),
        text: p.textContent
      }));
      check(
        reordAfterCe.order === "ro-b,ro-a" && reordAfterCe.text === "Click Save in the menu.",
        "restoreWithin also restores reordered children (CR-10)",
        reordAfterCe
      );
      await page.evaluate(() => document.getElementById("p-reorder").removeAttribute("contenteditable"));
      await flow("restore", page.url());
      // サイトがリンク間に挿入したテキストノードを、全体復元で先頭へ飛ばさない（CR-10）
      await flow("translate", page.url());
      await page.evaluate(() => {
        const p = document.getElementById("p-reorder");
        const a = document.getElementById("ro-a");
        p.insertBefore(document.createTextNode(" [SITE] "), a.nextSibling);
      });
      await flow("restore", page.url());
      const siteOrder = await page.$eval("#p-reorder", (p) => ({
        text: p.textContent,
        nodes: Array.from(p.childNodes).map((n) => (n.nodeType === 1 ? n.id : n.nodeValue))
      }));
      const idxB = siteOrder.nodes.indexOf("ro-b");
      const idxSite = siteOrder.nodes.indexOf(" [SITE] ");
      const idxA = siteOrder.nodes.indexOf("ro-a");
      check(
        idxB > -1 && idxA > -1 && idxB < idxA && idxSite > 0 && idxSite < siteOrder.nodes.length - 1,
        "site-inserted node stays inside paragraph and link order is restored (CR-10)",
        siteOrder
      );
      await page.close();

      // 対訳モードで原文 TextNode が削除されたら対訳 span も除去される（CR-11）
      await setSettings({ displayMode: "bilingual" });
      const pageBi = await openPage("basic");
      await flow("translate", pageBi.url());
      await pageBi.evaluate(() => {
        const p = document.getElementById("p-plain");
        while (p.firstChild && p.firstChild.nodeType === 3) p.firstChild.remove();
      });
      await sleep(400);
      const hasStaleBi = await pageBi.evaluate(() => {
        const p = document.getElementById("p-plain");
        return Boolean(p.querySelector(".sjt-bilingual-trans") || (p.nextElementSibling && p.nextElementSibling.matches(".sjt-bilingual-trans")));
      });
      check(!hasStaleBi, "bilingual span removed when source text node is removed (CR-11)");
      await flow("restore", pageBi.url());
      await pageBi.close();
    },

    async staleAndRace() {
      await setSettings({ displayMode: "replace", autoWatch: false });
      const page = await openPage("basic");
      // 翻訳待ちの間にサイトが書き換えた文は、古い原文の訳で上書きしない（B-05）
      // 同時に、待機中に子 span が contenteditable 化 / submit ボタンへ name 付与された場合も保護する（CR-03）
      mock.delayMs = 1200;
      const pending = flow("translate", page.url());
      await sleep(400);
      await page.evaluate(() => {
        document.getElementById("p-plain").firstChild.nodeValue = "Changed during flight";
        document.getElementById("p-link").setAttribute("contenteditable", "true");
        document.getElementById("submit-plain").setAttribute("name", "late_action");
      });
      const res = await pending;
      mock.delayMs = 0;
      check(res.ok, "translate ok", res);
      check((await text(page, "#p-plain")) === "Changed during flight", "in-flight change not overwritten (B-05)");
      check((await text(page, "#p-link")) === "this link", "in-flight editable child span not overwritten (CR-03)");
      const lateSubmitVal = await page.$eval("#submit-plain", (el) => el.value);
      check(lateSubmitVal === "Send message", "submit button gaining name during flight stays untouched (CR-03)", lateSubmitVal);
      // 訳した後にサイトが書き換えた値は、復元で古い原文に戻さない（B-05）
      await page.evaluate(() => {
        document.getElementById("title").firstChild.nodeValue = "Site value 5 items";
      });
      await flow("restore", page.url());
      check((await text(page, "#title")) === "Site value 5 items", "restore keeps site-updated value (B-05)");
      check((await text(page, "#p-inline")) === "Click this link to download the latest version.", "others restored");
      await page.close();

      // 翻訳中の「原文に戻す」で、遅れて届いた訳が適用されない（B-04）
      await setSettings({ displayMode: "replace", autoWatch: true });
      const page2 = await openPage("basic");
      const before = await snapshotDom(page2);
      mock.delayMs = 1500;
      const pending2 = flow("translate", page2.url());
      await sleep(500);
      const st = await flow("status", page2.url());
      check(st && st.state === "translating", "status translating during run (D-03)", st);
      await flow("restore", page2.url());
      const res2 = await pending2;
      await sleep(2500);
      mock.delayMs = 0;
      const after = await snapshotDom(page2);
      check(after.body === before.body, "no late writes after restore (B-04)", diff(before.body, after.body));
      check(res2.ok === false, "cancelled run reports not ok", res2);
      const st2 = await flow("status", page2.url());
      check(st2 && st2.state === "idle", "idle after restore during run", st2);
      // 翻訳中の CANCEL（B-04 / D-03）
      mock.delayMs = 1500;
      const pendingCancel = flow("translate", page2.url());
      await sleep(400);
      const cRes = await flow("cancel", page2.url());
      const resCancel = await pendingCancel;
      await sleep(1600);
      mock.delayMs = 0;
      check(cRes.ok !== false, "cancel ok", cRes);
      check(resCancel.ok === false && resCancel.code === "CANCELLED", "cancelled run returns CANCELLED (B-04)", resCancel);
      const stCancel = await flow("status", page2.url());
      check(stCancel && stCancel.state === "idle", "state idle after early cancel (B-04)", stCancel);
      check((await snapshotDom(page2)).body === before.body, "no late writes after cancel (B-04)");
      // 連続実行（ボタン連打）でも旧実行がキャンセルされ二重に適用されない（B-04）
      mock.delayMs = 500;
      const a = flow("translate", page2.url());
      await sleep(100);
      const b = flow("translate", page2.url());
      const [ra, rb] = await Promise.all([a, b]);
      mock.delayMs = 0;
      check(ra.ok === false && ra.code === "CANCELLED" && rb.ok === true, "superseded run cancelled and latest completes (B-04)", [ra, rb]);
      const dup = await page2.evaluate(() => document.querySelectorAll("#p-plain").length === 1 && !/[A-Za-z]/.test(document.getElementById("p-plain").textContent));
      check(dup, "concurrent runs leave consistent DOM");
      await flow("restore", page2.url());
      const after2 = await snapshotDom(page2);
      check(after2.body === before.body, "restored after concurrent runs", diff(before.body, after2.body));
      await page2.close();

      // 一部バッチ失敗（partial）→ モード切替再翻訳 → 完全復元（B-04 / B-10）
      await setSettings({ displayMode: "replace", autoWatch: false });
      const page3 = await openPage("basic");
      const before3 = await snapshotDom(page3);
      mock.failOnText = "simple paragraph";
      const rPart = await flow("translate", page3.url());
      mock.failOnText = null;
      check(rPart.ok === true && rPart.state === "partial" && rPart.failed > 0 && Boolean(rPart.warning), "partial failure sets state=partial with warning (B-04)", rPart);
      check((await text(page3, "#p-plain")) === "This is a simple paragraph of text.", "failed batch stays original");
      check(!hasLatin(await text(page3, "#nav-home")), "other batch succeeded");
      await setSettings({ displayMode: "bilingual", autoWatch: false });
      const rNext = await flow("translate", page3.url());
      check(rNext.ok === true, "re-translate after partial ok", rNext);
      const nextCheck = await page3.evaluate(() => {
        const p = document.getElementById("p-plain");
        const span = p.querySelector(".sjt-bilingual-trans");
        return {
          orig: p.firstChild && p.firstChild.nodeValue,
          spanText: span ? span.textContent : null
        };
      });
      check(nextCheck.orig === "This is a simple paragraph of text." && Boolean(nextCheck.spanText) && !hasLatin(nextCheck.spanText), "mode switch restores partial and applies bilingual cleanly (B-04)", nextCheck);
      await flow("restore", page3.url());
      const after3 = await snapshotDom(page3);
      check(after3.body === before3.body, "restored cleanly after partial re-translate", diff(before3.body, after3.body));
      await page3.close();
    },

    async cacheAndUsage() {
      await setSettings({ displayMode: "replace", useCache: true });
      await clearCache();
      const page = await openPage("basic");
      mock.log = [];
      const r1 = await flow("translate", page.url());
      const calls1 = mock.log.length;
      await flow("restore", page.url());
      mock.log = [];
      const r2 = await flow("translate", page.url());
      check(r1.ok && r2.ok, "both runs ok", [r1, r2]);
      check(r2.cacheHits > 0, "second run uses cache", r2.cacheHits);
      const resent = mock.log.flatMap((l) => l.items.map((i) => i.t));
      check(resent.every((t) => t.includes("DROPME") || t.includes("BREAKTAGS")), "only uncached (failed) texts resent (B-03)", resent);
      check(calls1 > 0, "first run called api");
      const usage = await sw(() => SJT_USAGE.snapshot());
      check(usage.today.chars > 0 && usage.today.geminiInputTokens > 0, "usage recorded (D-05)", usage.today);
      const stats = await sw(() => SJT_CACHE.stats());
      check(stats.count > 0 && stats.bytes > 0, "cache stats", stats);
      // キャッシュのキーは原文を含まない（S-04）
      const keys = await sw(
        () =>
          new Promise((resolve) => {
            const req = indexedDB.open("sjt-translation-cache");
            req.onsuccess = () => {
              const tx = req.result.transaction("entries", "readonly");
              const all = tx.objectStore("entries").getAll();
              all.onsuccess = () => resolve(all.result.slice(0, 5));
            };
          })
      );
      check(keys.every((e) => /^[0-9a-f]{64}$/.test(e.k) && !("src" in e)), "cache keys are hashes (S-04)", keys);
      await flow("restore", page.url());
      await clearCache();
      await page.close();
    },

    async consentAndBlock() {
      await setSettings({ externalConsent: {} });
      const page = await openPage("basic");
      const client = await page.createCDPSession();
      const contexts = [];
      client.on("Runtime.executionContextCreated", (e) => contexts.push(e.context));
      await client.send("Runtime.enable");

      const r = await flow("translate", page.url());
      check(r.ok === false && r.code === "CONSENT_REQUIRED" && r.engine === "gemini", "consent required (S-03)", r);
      await setSettings({ blockedSites: "127.0.0.1" });
      const r2 = await flow("translate", page.url());
      check(r2.ok === false && r2.code === "BLOCKED", "blocked site (S-03)", r2);
      // background 側でも送信元と除外サイトを確認する（content script の isolated world から直接送信した場合: S-03 / S-07）
      await setSettings({ blockedSites: "" });
      await flow("translate", page.url());
      await flow("restore", page.url());
      await sleep(300);
      await setSettings({ blockedSites: "127.0.0.1" });
      mock.log = [];
      const ctx = contexts.find((c) => c.auxData && c.auxData.type === "isolated" && /Simple JP/.test(c.name) && c.auxData.frameId === page.mainFrame()._id);
      check(Boolean(ctx), "found content script world for bypass check", contexts.map((c) => c.name));
      if (ctx) {
        const bypass = await client.send("Runtime.evaluate", {
          contextId: ctx.id,
          awaitPromise: true,
          returnByValue: true,
          expression:
            "chrome.runtime.sendMessage({ type: 'TRANSLATE_BATCH', engine: 'gemini', texts: ['Direct bypass attempt'], format: 'plain', options: {} })"
        });
        check(
          bypass.result.value && bypass.result.value.ok === false && bypass.result.value.code === "BLOCKED" && mock.log.length === 0,
          "SW blocks direct TRANSLATE_BATCH from blocked site (S-03)",
          bypass.result.value
        );
        const clearForbidden = await client.send("Runtime.evaluate", {
          contextId: ctx.id,
          awaitPromise: true,
          returnByValue: true,
          expression: "chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' })"
        });
        check(
          clearForbidden.result.value && clearForbidden.result.value.ok === false && clearForbidden.result.value.code === "FORBIDDEN",
          "SW rejects CLEAR_CACHE from content script (S-07)",
          clearForbidden.result.value
        );
        const usageForbidden = await client.send("Runtime.evaluate", {
          contextId: ctx.id,
          awaitPromise: true,
          returnByValue: true,
          expression: "chrome.runtime.sendMessage({ type: 'GET_USAGE' })"
        });
        check(
          usageForbidden.result.value && usageForbidden.result.value.ok === false && usageForbidden.result.value.code === "FORBIDDEN",
          "SW rejects GET_USAGE from content script (S-07)",
          usageForbidden.result.value
        );
      }
      // API キーが content script に渡らない（S-01）
      const session = await sw(async () => {
        const s = SJT_FLOW.buildSession(await SJT_SETTINGS.load(), "https://example.com/");
        return JSON.stringify(s);
      });
      check(!/test-gemini-key|test-deepl-key/.test(session), "session has no api keys (S-01)", session);
      await page.close();
    },

    async deepl() {
      await setSettings({ engine: "deepl", displayMode: "replace" });
      const page = await openPage("basic");
      mock.log = [];
      const res = await flow("translate", page.url());
      check(res.ok, "deepl ok", res);
      const d = mock.log.find((l) => l.engine === "deepl" && l.body.tag_handling);
      check(d && d.body.tag_handling === "xml" && d.body.ignore_tags.includes("c") && d.body.show_billed_characters === true, "deepl xml tags + billed chars (D-02/D-05)", d && d.body);
      check(d && d.body.text.some((t) => t.includes('<t i="0">')), "xml style tags sent", d && d.body.text);
      check(res.billedChars > 0, "billed chars reported", res.billedChars);
      const order = await page.$eval("#p-reorder", (p) => Array.from(p.children).map((c) => c.id));
      check(order.join(",") === "ro-a,ro-b", "deepl reorder applied", order);
      check((await text(page, "#code1")) === "npm install", "code kept with deepl");
      await flow("restore", page.url());
      await page.close();
    },

    async budget() {
      // 1 日の上限（background）
      await setSettings({ dailyCharLimit: 30 });
      const page = await openPage("basic");
      const res = await flow("translate", page.url());
      check(res.ok === false && /上限/.test(res.error), "daily limit stops sending (S-02)", res);
      await flow("restore", page.url());
      // 自動翻訳の上限（content）: テスト版は 1 回あたり 4000 文字
      await setSettings({ dailyCharLimit: 0 });
      const r2 = await flow("translate", page.url());
      check(r2.ok, "translate ok", r2);
      await page.evaluate(() => {
        let i = 0;
        window.__flood = setInterval(() => {
          const p = document.createElement("p");
          p.className = "flood";
          p.textContent = "Endless feed item number " + "abcdefghij".repeat(10) + " " + i++ + " " + Math.random().toString(36);
          document.querySelector("main").appendChild(p);
        }, 50);
      });
      await sleep(6000);
      await page.evaluate(() => clearInterval(window.__flood));
      const st = await flow("status", page.url());
      check(st && st.state === "paused", "auto translation paused by budget (S-02)", st && { state: st.state, notes: st.notes });
      await flow("restore", page.url());
      await page.close();
    },

    async circuitBreaker() {
      await setSettings({});
      const page = await openPage("basic");
      const r = await flow("translate", page.url());
      check(r.ok, "translate ok");
      mock.failGemini = 1000;
      for (let i = 0; i < 4; i++) {
        await page.evaluate((i) => {
          const p = document.createElement("p");
          p.textContent = "Failing dynamic paragraph " + "xyz".repeat(i + 1);
          document.querySelector("main").appendChild(p);
        }, i);
        await sleep(2500);
      }
      const st = await flow("status", page.url());
      mock.failGemini = 0;
      check(st && st.state === "paused", "circuit breaker pauses auto translation (S-02)", st && { state: st.state, notes: st.notes });
      await flow("restore", page.url());
      await page.close();
    },

    async lazy() {
      await setSettings({ lazyTranslate: true });
      const page = await openPage("long");
      mock.log = [];
      const res = await flow("translate", page.url());
      check(res.ok && res.deferred > 0, "far content deferred (D-01)", res);
      const lastBefore = await text(page, "#para-79");
      check(hasLatin(lastBefore), "far paragraph not yet translated");
      const sentBefore = mock.log.flatMap((l) => l.items).length;
      // スクロール前に画面外段落へ translate="no" を付与しても遅延翻訳で送信・置換されない（CR-02）
      await page.evaluate(() => {
        document.getElementById("para-78").setAttribute("translate", "no");
      });
      await sleep(500);
      mock.log = [];
      await page.evaluate(() => document.getElementById("para-79").scrollIntoView());
      await page.waitForFunction(() => !/[A-Za-z]/.test(document.getElementById("para-79").textContent), { timeout: 5000 }).catch(() => {});
      const lazySent = mock.log.flatMap((l) => l.items.map((it) => it.t));
      check(!hasLatin(await text(page, "#para-79")), "far paragraph translated after scroll (D-01)");
      check((await text(page, "#para-78")) === "Paragraph number a with some body text" && !lazySent.some((t) => t.includes("Paragraph number a")), "deferred paragraph marked translate=no not sent or modified (CR-02)", { text78: await text(page, "#para-78"), lazySent });
      check(sentBefore < 80, "initial run sent fewer than all paragraphs", sentBefore);
      await flow("restore", page.url());
      await page.close();
    },

    async autoEngine() {
      const page = await openPage("basic");
      const avail = await page.evaluate(async () => {
        if (typeof Translator === "undefined") return "no-api";
        try {
          return await Translator.availability({ sourceLanguage: "en", targetLanguage: "ja" });
        } catch (e) {
          return "error:" + e.message;
        }
      });
      if (process.env.SJT_DEBUG) console.log("[builtin availability]", avail);
      await setSettings({ engine: "auto", externalConsent: { gemini: Date.now() } });
      mock.log = [];
      const r = await flow("translate", page.url());
      if (/内蔵AI/.test(r.usedEngine || "")) {
        // 内蔵AI が使える環境: 外部へは送らない
        const sample = await text(page, "#p-plain");
        check(r.ok && mock.log.length === 0, "builtin used without external request (S-03)", { r, sample });
        check(!hasLatin(sample), "builtin produced translation", sample);
      } else {
        check(r.ok && /Gemini/.test(r.usedEngine), "auto uses consented Gemini when builtin unavailable (B-09)", { avail, r });
      }
      await flow("restore", page.url());

      // 内蔵AI の生成が失敗する場合（モデル未取得でユーザー操作が必要など）を isolated world で再現する
      const client = await page.createCDPSession();
      const contexts = [];
      client.on("Runtime.executionContextCreated", (e) => contexts.push(e.context));
      await client.send("Runtime.enable");
      const tabId = await sw(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, page.url());
      const runWithBrokenBuiltin = async () => {
        const prep = await sw(async (id) => {
          try {
            return await SJT_FLOW.prepare(id);
          } catch (e) {
            return { error: e.message, code: e.code, engine: e.engine };
          }
        }, tabId);
        if (prep.error) return prep;
        const ctx = contexts.filter((c) => c.auxData && c.auxData.type === "isolated" && /Simple JP/.test(c.name)).pop();
        await client.send("Runtime.evaluate", {
          contextId: ctx.id,
          expression:
            "globalThis.Translator = { availability: async () => 'downloadable', create: async () => { throw new DOMException('Requires a user gesture', 'NotAllowedError'); } }; 1"
        });
        return sw((id, p) => SJT_FLOW.translate(id, p.frameIds, p.session), tabId, prep);
      };
      mock.log = [];
      const r3 = await runWithBrokenBuiltin();
      check(r3.ok && /Gemini/.test(r3.usedEngine), "auto falls back to consented Gemini when builtin fails (B-09)", r3);
      check((r3.notes || []).some((n) => /内蔵AIで翻訳できなかった/.test(n) && /送信/.test(n)), "fallback to external API disclosed (S-03)", r3.notes);
      check(mock.log.length > 0, "gemini called on fallback");
      // 内蔵 AI 失敗からクラウドへのフォールバック時もインラインマークアップ保護・並べ替えが維持される（AG）
      const fbInlineSent = mock.log.some((l) => l.items.some((it) => it.t === "Click <t0>this link</t0> to download the <t1>latest</t1> version."));
      const fbOrder = await page.$eval("#p-reorder", (p) => Array.from(p.children).map((c) => c.id).join(","));
      check(fbInlineSent && fbOrder === "ro-a,ro-b", "auto fallback preserves markup protection and reorder (AG)", { fbInlineSent, fbOrder });
      await flow("restore", page.url());
      // 同意がなければ外部へは送らず、失敗として報告する
      await setSettings({ engine: "auto", externalConsent: {} });
      mock.log = [];
      const r4 = await runWithBrokenBuiltin();
      check(mock.log.length === 0, "no external request without consent (S-03)", mock.log.length);
      check(r4.ok === false && /内蔵AI/.test(r4.error), "builtin failure reported, not '0 items done' (B-09)", r4);
      await flow("restore", page.url());
      await page.close();
    },

    async shortcutToggle() {
      await setSettings({});
      const page = await openPage("basic");
      const before = await snapshotDom(page);
      const tabId = await sw(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, page.url());
      await sw((id) => toggleTranslation(id), tabId);
      check(!hasLatin(await text(page, "#p-plain")), "shortcut translates (D-05)");
      const badge = await sw((id) => chrome.action.getTitle({ tabId: id }), tabId);
      check(/翻訳しました/.test(badge), "badge title reports result", badge);
      await sw((id) => toggleTranslation(id), tabId);
      const after = await snapshotDom(page);
      check(after.body === before.body, "shortcut restores", diff(before.body, after.body));
      await page.close();
    },

    async migration() {
      await sw(async () => {
        await chrome.storage.local.clear();
        await chrome.storage.local.set({ apiKey: "legacy-key", sjt_translation_cache_v2: [["a", "b"]] });
        await migrateStorage();
      });
      const a = await sw(() => chrome.storage.local.get(null));
      check(a.deeplApiKey === "legacy-key" && !("apiKey" in a) && !("sjt_translation_cache_v2" in a), "legacy key migrated once (B-15)", a);
      await sw(async () => {
        await chrome.storage.local.clear();
        await chrome.storage.local.set({ apiKey: "legacy-key", deeplApiKey: "" });
        await migrateStorage();
      });
      const b = await sw(() => chrome.storage.local.get(null));
      check(b.deeplApiKey === "" && !("apiKey" in b), "cleared key not resurrected (B-15)", b);
      const s = await sw(() => SJT_SETTINGS.sanitize({ engine: "bogus", displayMode: "x", geminiModel: "../evil" }));
      check(s.engine === "auto" && s.displayMode === "bilingual" && s.geminiModel === "gemini-3.5-flash-lite", "invalid settings sanitized (B-17)", s);
      // 除外サイトのホスト名正規化（IDN・IPv6・末尾ドット・不正行）（CR-07）
      const siteTest = await sw(() => {
        const parsed = SJT_SETTINGS.parseSiteListWithInvalid("日本語.jp\n::1\n[2001:db8::1]:8443\nhttps://example.com./path\nbad host!");
        return {
          parsed,
          idnMatch: SJT_SETTINGS.isHostBlocked(SJT_SETTINGS.hostnameOf("https://日本語.jp./"), parsed.hosts),
          ipv6Match: SJT_SETTINGS.isHostBlocked(SJT_SETTINGS.hostnameOf("http://[::1]:3000/"), parsed.hosts),
          ipv6BracketMatch: SJT_SETTINGS.isHostBlocked(SJT_SETTINGS.hostnameOf("https://[2001:db8::1]/"), parsed.hosts),
          dotMatch: SJT_SETTINGS.isHostBlocked(SJT_SETTINGS.hostnameOf("https://sub.example.com./"), parsed.hosts)
        };
      });
      check(
        siteTest.parsed.invalid.includes("bad host!") &&
          siteTest.idnMatch &&
          siteTest.ipv6Match &&
          siteTest.ipv6BracketMatch &&
          siteTest.dotMatch,
        "IDN, IPv6, trailing dot, and invalid line detection (CR-07)",
        siteTest
      );
    },

    async contentStorageBlocked() {
      await setSettings({});
      const page = await openPage("basic");
      const client = await page.createCDPSession();
      const contexts = [];
      client.on("Runtime.executionContextCreated", (e) => contexts.push(e.context));
      await client.send("Runtime.enable");
      await flow("translate", page.url());
      await sleep(300);
      const ctx = contexts.find((c) => c.auxData && c.auxData.type === "isolated" && /Simple JP/.test(c.name) && c.auxData.frameId === page.mainFrame()._id);
      check(Boolean(ctx), "found content script world", contexts.map((c) => c.name));
      if (ctx) {
        const r = await client.send("Runtime.evaluate", {
          contextId: ctx.id,
          awaitPromise: true,
          returnByValue: true,
          expression: "chrome.storage.local.get(null).then((v) => 'READ:' + JSON.stringify(v), (e) => 'BLOCKED:' + e.message)"
        });
        const v = r.result.value;
        check(typeof v === "string" && v.startsWith("BLOCKED"), "content script cannot read storage.local (S-01)", v);
        const ready = await client.send("Runtime.evaluate", { contextId: ctx.id, returnByValue: true, expression: "JSON.stringify(Object.keys(globalThis.SJT))" });
        const mods = JSON.parse(ready.result.value);
        check(mods.includes("main") && mods.includes("apply") && mods.includes("collect"), "content modules loaded", mods);
      }
      await flow("restore", page.url());
      await page.close();
    },

    async popup() {
      await setSettings({ geminiApiKey: "k1" });
      const extId = new URL(swTarget.url()).host;
      const page = await browser.newPage();
      await page.goto(`chrome-extension://${extId}/popup.html`);
      await page.waitForFunction(() => !document.getElementById("settingsForm").disabled, { timeout: 4000 });
      const info = await page.evaluate(() => ({
        title: document.title,
        version: document.getElementById("version").textContent,
        engines: Array.from(document.getElementById("engine").options).map((o) => o.value),
        styles: document.getElementById("geminiStyle").options.length,
        role: document.getElementById("status").getAttribute("role"),
        live: document.getElementById("status").getAttribute("aria-live"),
        key: document.getElementById("geminiApiKey").value,
        hint: document.getElementById("geminiModelHint").textContent
      }));
      check(info.title && info.version === "v3.0.1", "title + manifest version (B-17)", info);
      check(info.engines.join(",") === "auto,builtin,gemini,deepl" && info.styles === 5, "options built from config (D-03)", info);
      check(info.role === "status" && info.live === "polite", "status is live region (D-05)", info);
      check(info.key === "k1", "settings loaded", info);
      check(!/自動オフ/.test(info.hint), "thinking hint corrected (B-17)", info.hint);
      // input だけで保存される（change を待たない: B-17）
      await page.click("#geminiCustomPrompt");
      await page.keyboard.type("Keep Rust terms");
      await sleep(600);
      const saved = await sw(() => chrome.storage.local.get("geminiCustomPrompt"));
      check(saved.geminiCustomPrompt === "Keep Rust terms", "saved on input (B-17)", saved);
      // 不正なモデル名は保存しない
      await page.$eval("#geminiModel", (el) => (el.value = ""));
      await page.click("#geminiModel");
      await page.keyboard.type("bad model/../x");
      await sleep(600);
      const m = await sw(() => chrome.storage.local.get("geminiModel"));
      const invalidShown = await page.$eval("#geminiModelError", (e) => !e.classList.contains("hidden"));
      check(m.geminiModel !== "bad model/../x" && invalidShown, "invalid model not saved", { m, invalidShown });
      // 日次上限の入力途中空欄で「0（無制限）」として保存しない（B-17）
      await page.click("#advanced summary");
      await page.click("#dailyCharLimit", { clickCount: 3 });
      await page.keyboard.press("Backspace");
      await sleep(600);
      const d = await sw(() => chrome.storage.local.get("dailyCharLimit"));
      check(d.dailyCharLimit === 200000, "empty dailyCharLimit keeps previous limit (B-17)", d);
      // URL 別の案内判定（B-17）
      const urlMsgs = await sw(() => ({
        chrome: SJT_FLOW.describeUrl("chrome://extensions"),
        store: SJT_FLOW.describeUrl("https://chromewebstore.google.com/detail/x"),
        file: SJT_FLOW.explainInjectionError(new Error("Cannot access file://"), "file:///a.html")
      }));
      check(
        urlMsgs.chrome?.code === "RESTRICTED" && urlMsgs.store?.code === "RESTRICTED" && urlMsgs.file?.code === "FILE_ACCESS",
        "URL-specific guidance codes (B-17)",
        urlMsgs
      );
      // 無効な除外サイト行を UI でエラー表示する（CR-07）
      await page.evaluate(() => {
        const el = document.getElementById("blockedSites");
        el.value = "bad host!";
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await sleep(300);
      const bsInvalid = await page.$eval("#blockedSites", (e) => ({
        ariaInvalid: e.getAttribute("aria-invalid"),
        errHidden: document.getElementById("blockedSitesError").classList.contains("hidden")
      }));
      check(bsInvalid.ariaInvalid === "true" && !bsInvalid.errHidden, "invalid blockedSites row shows alert (CR-07)", bsInvalid);
      await page.evaluate(() => {
        const el = document.getElementById("blockedSites");
        el.value = "";
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await sleep(300);

      // 設定保存失敗時に古い設定で外部翻訳へ進まない（CR-06） & 準備中の中止が効く（CR-12）
      const targetPage = await openPage("inner");
      const targetTabId = await sw(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, targetPage.url());
      const targetUrl = targetPage.url();
      await page.bringToFront();
      await setSettings({ engine: "gemini", geminiApiKey: "k1", externalConsent: { gemini: Date.now() } });
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction(() => !document.getElementById("settingsForm").disabled, { timeout: 4000 });
      await page.evaluate(
        (tid, turl) => {
          chrome.tabs.query = async () => [{ id: tid, url: turl }];
          chrome.storage.local.set = () => Promise.reject(new Error("simulated storage write failure"));
        },
        targetTabId,
        targetUrl
      );
      await page.select("#engine", "builtin");
      mock.log = [];
      await page.click("#translateBtn");
      await sleep(500);
      const saveErrStatus = await text(page, "#status");
      check(mock.log.length === 0 && /保存できませんでした/.test(saveErrStatus), "save failure stops translation without falling back to stale external settings (CR-06)", saveErrStatus);
      await page.close();

      // 準備中の「中止」が効き、後から翻訳が始まらない（CR-12）
      await setSettings({ engine: "gemini", geminiApiKey: "k1", externalConsent: { gemini: Date.now() } });
      const p2 = await browser.newPage();
      let p3 = null;
      try {
        await p2.goto(`chrome-extension://${extId}/popup.html`);
        await p2.waitForFunction(() => !document.getElementById("settingsForm").disabled, { timeout: 4000 });
        await p2.evaluate(
          (tid, turl) => {
            chrome.tabs.query = async () => [{ id: tid, url: turl }];
            const origExec = chrome.scripting.executeScript.bind(chrome.scripting);
            chrome.scripting.executeScript = async (inj) => {
              await new Promise((r) => setTimeout(r, 600));
              return origExec(inj);
            };
          },
          targetTabId,
          targetUrl
        );
        mock.log = [];
        await p2.click("#translateBtn");
        await sleep(150);
        await p2.click("#translateBtn"); // 中止クリック
        await sleep(900);
        check(
          mock.log.length === 0 && (await text(p2, "#translateBtn")) === "翻訳する" && (await text(targetPage, "#inner-p")) === "Text inside the frame",
          "cancel during prepare aborts before translation starts (CR-12)",
          { calls: mock.log.length, btn: await text(p2, "#translateBtn") }
        );

        // 別操作で開始した翻訳を開いたポップアップが接続後に完了通知で「中止」ボタンを解除する（CR-17）
        mock.delayMs = 1000;
        const bgRun = flow("translate", targetUrl);
        await sleep(300);
        p3 = await browser.newPage();
        await p3.evaluateOnNewDocument(
          (tid, turl) => {
            if (globalThis.chrome?.tabs) {
              chrome.tabs.query = async () => [{ id: tid, url: turl }];
            } else {
              let _chrome;
              Object.defineProperty(globalThis, "chrome", {
                configurable: true,
                get: () => _chrome,
                set: (val) => {
                  _chrome = val;
                  if (val && val.tabs) val.tabs.query = async () => [{ id: tid, url: turl }];
                }
              });
            }
          },
          targetTabId,
          targetUrl
        );
        await p3.goto(`chrome-extension://${extId}/popup.html`);
        await p3.waitForFunction(() => document.getElementById("translateBtn").textContent === "中止", { timeout: 4000 });
        await bgRun;
        mock.delayMs = 0;
        await p3.waitForFunction(() => document.getElementById("translateBtn").textContent === "翻訳する", { timeout: 4000 });
        const p3Status = await text(p3, "#status");
        check(/完了|翻訳済み/.test(p3Status), "attached popup leaves busy state on completion broadcast (CR-17)", p3Status);
        await flow("restore", targetUrl);
      } finally {
        mock.delayMs = 0;
        await p2.close().catch(() => {});
        if (p3) await p3.close().catch(() => {});
        await targetPage.close().catch(() => {});
      }
    },

    async iframe() {
      await setSettings({});
      const page = await openPage("frames");
      await page.waitForFunction(() => document.querySelector("iframe").contentDocument && document.querySelector("iframe").contentDocument.readyState === "complete");
      const res = await flow("translate", page.url());
      check(res.ok && res.frames >= 2, "translated in frames (D-05)", res);
      const inner = await page.evaluate(() => document.querySelector("iframe").contentDocument.getElementById("inner-p").textContent);
      check(!hasLatin(inner), "iframe text translated", inner);
      // 親＋子フレーム合算での自動翻訳タブ共通予算（CR-08）
      await setSettings({ dailyCharLimit: 0, autoWatch: true });
      await flow("translate", page.url());
      await page.evaluate(() => {
        const mk = (doc, prefix) => {
          for (let i = 0; i < 20; i++) {
            const p = doc.createElement("p");
            p.textContent = `${prefix} item ${i}: ` + "abcdefghij".repeat(16);
            doc.body.appendChild(p);
          }
        };
        mk(document, "OuterFrame");
        mk(document.querySelector("iframe").contentDocument, "InnerFrame");
      });
      await sleep(3000);
      const sentChars = mock.log.flatMap((l) => l.items).reduce((s, it) => s + it.t.length, 0);
      const frameStatus = await flow("status", page.url());
      check(
        frameStatus && frameStatus.state === "paused" && sentChars <= 4500,
        "shared auto budget caps combined frames (CR-08)",
        { state: frameStatus && frameStatus.state, sentChars }
      );
      await flow("restore", page.url());
      const inner2 = await page.evaluate(() => document.querySelector("iframe").contentDocument.getElementById("inner-p").textContent);
      check(inner2 === "Text inside the frame", "iframe restored", inner2);
      // aggregate の空親＋子エラー保持、親成功＋子失敗 partial、および子フレームのみ翻訳時の shortcutToggle（CR-13）
      const aggCheck = await sw(() => ({
        emptyParentChildConsent: SJT_FLOW.aggregate([
          { frameId: 0, ok: true, empty: true, state: "idle", count: 0, notes: [] },
          { frameId: 1, ok: false, code: "CONSENT_REQUIRED", error: "consent", engine: "gemini" }
        ]),
        parentOkChildFail: SJT_FLOW.aggregate([
          { frameId: 0, ok: true, empty: false, state: "translated", usedEngine: "Gemini", count: 2, notes: [] },
          { frameId: 1, ok: false, code: "FAILED", error: "subframe failed" }
        ])
      }));
      check(
        aggCheck.emptyParentChildConsent.ok === false &&
          aggCheck.emptyParentChildConsent.code === "CONSENT_REQUIRED" &&
          aggCheck.parentOkChildFail.state === "partial" &&
          aggCheck.parentOkChildFail.failed === 1,
        "aggregate preserves subframe errors and partial state (CR-13)",
        aggCheck
      );
      await page.evaluate(() => document.getElementById("outer-p").remove());
      const tabId = await sw(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, page.url());
      await sw((id) => toggleTranslation(id), tabId);
      const subOnly1 = await page.evaluate(() => document.querySelector("iframe").contentDocument.getElementById("inner-p").textContent);
      await sw((id) => toggleTranslation(id), tabId);
      const subOnly2 = await page.evaluate(() => document.querySelector("iframe").contentDocument.getElementById("inner-p").textContent);
      check(!hasLatin(subOnly1) && subOnly2 === "Text inside the frame", "shortcutToggle restores iframe-only page (CR-13)", { subOnly1, subOnly2 });
      await page.close();
    },

    async geminiEdgeCases() {
      await setSettings({ displayMode: "replace", autoWatch: false });
      const page = await openPage("inner");
      await page.evaluate(() => {
        const mk = (id, text) => {
          const p = document.createElement("p");
          p.id = id;
          p.textContent = text;
          document.body.appendChild(p);
        };
        mk("g2", "Second sentence here");
        mk("g3", "Third sentence here");
        mk("g4", "Fourth sentence here");
      });

      // 1. MAX_TOKENS 途中切れでの二分割リカバリ（B-08）
      mock.truncateBatchOver = 1;
      mock.log = [];
      const rTrunc = await flow("translate", page.url());
      mock.truncateBatchOver = 0;
      check(rTrunc.ok && mock.log.length >= 3, "MAX_TOKENS triggers split retry (B-08)", { rTrunc, calls: mock.log.length });
      for (const id of ["#inner-p", "#g2", "#g3", "#g4"]) {
        check(!hasLatin(await text(page, id)), `MAX_TOKENS split translated ${id}`);
      }
      await flow("restore", page.url());

      // 2. SAFETY ブロックでの切り分け（B-08）
      await page.evaluate(() => {
        document.getElementById("g3").textContent = "Paragraph with UNSAFE_TOKEN inside";
      });
      mock.safetyPattern = "UNSAFE_TOKEN";
      const rSafe = await flow("translate", page.url());
      mock.safetyPattern = null;
      check(rSafe.ok && rSafe.failed === 1, "SAFETY isolates failing item (B-08)", rSafe);
      check(!hasLatin(await text(page, "#inner-p")) && !hasLatin(await text(page, "#g2")) && !hasLatin(await text(page, "#g4")), "non-blocked items translated");
      check((await text(page, "#g3")) === "Paragraph with UNSAFE_TOKEN inside", "SAFETY item remains original");
      await flow("restore", page.url());

      // 3. 思考設定 400 フォールバック & session 記憶（B-08）
      await page.evaluate(() => {
        document.getElementById("g3").textContent = "Third sentence here";
      });
      await setSettings({ displayMode: "replace", autoWatch: false, geminiModel: "gemini-3.5-flash-lite-test400" });
      mock.rejectThinkingLevel = "MINIMAL";
      mock.log = [];
      const rThink1 = await flow("translate", page.url());
      const callsThink1 = mock.log.length;
      const memo = await sw(() => chrome.storage.session.get("sjtThinkingByModel"));
      check(
        rThink1.ok && callsThink1 === 2 && memo.sjtThinkingByModel?.["gemini-3.5-flash-lite-test400"]?.thinkingLevel === "LOW",
        "thinking 400 falls back to LOW and saves to session (B-08)",
        { callsThink1, memo }
      );
      await flow("restore", page.url());
      mock.log = [];
      const rThink2 = await flow("translate", page.url());
      mock.rejectThinkingLevel = null;
      check(
        rThink2.ok && mock.log.length === 1 && mock.log[0].gen.thinkingConfig?.thinkingLevel === "LOW",
        "subsequent call reuses saved thinkingLevel without probing (B-08)",
        { calls: mock.log.length, cfg: mock.log[0]?.gen?.thinkingConfig }
      );
      await flow("restore", page.url());

      // 4. 思考設定以外の 400（API キー不正）は総当たりしない（B-08）
      await setSettings({ displayMode: "replace", autoWatch: false, geminiModel: "gemini-3.5-flash-lite-testauth" });
      mock.invalidKey400 = true;
      mock.log = [];
      const rAuth = await flow("translate", page.url());
      mock.invalidKey400 = false;
      check(rAuth.ok === false && rAuth.code === "AUTH" && mock.log.length === 1, "non-thinking 400 stops immediately without probing (B-08)", { rAuth, calls: mock.log.length });

      // 5. gemini-2.5-pro は thinkingBudget: 128 を使う（B-08）
      await setSettings({ displayMode: "replace", autoWatch: false, geminiModel: "gemini-2.5-pro" });
      mock.log = [];
      const r25 = await flow("translate", page.url());
      check(r25.ok && mock.log[0]?.gen?.thinkingConfig?.thinkingBudget === 128, "gemini-2.5-pro uses thinkingBudget=128 (B-08)", mock.log[0]?.gen?.thinkingConfig);
      await flow("restore", page.url());

      // 6. 異常長訳文の破棄と非キャッシュ（S-05）
      await clearCache();
      await setSettings({ displayMode: "replace", autoWatch: false, useCache: true });
      await page.evaluate(() => {
        document.getElementById("g2").textContent = "Short ABNORMAL_ME";
      });
      mock.abnormalPattern = "ABNORMAL_ME";
      const rAbn1 = await flow("translate", page.url());
      check(rAbn1.ok && rAbn1.failed >= 1 && (await text(page, "#g2")) === "Short ABNORMAL_ME", "abnormal-length translation discarded (S-05)", rAbn1);
      await flow("restore", page.url());
      mock.log = [];
      const rAbn2 = await flow("translate", page.url());
      mock.abnormalPattern = null;
      const resent = mock.log.flatMap((l) => l.items.map((it) => it.t));
      check(rAbn2.ok && resent.length > 0 && resent.every((t) => t === "Short ABNORMAL_ME"), "discarded abnormal translation not cached (S-05)", resent);
      await flow("restore", page.url());
      await clearCache();
      await page.close();
    },

    async httpAndLongText() {
      await setSettings({ displayMode: "replace", autoWatch: false });
      const page = await openPage("inner");

      // 1. 429 + Retry-After: 1 で再試行回復（B-13）
      mock.rateLimitOnce = 1;
      mock.log = [];
      const rRetry = await flow("translate", page.url());
      check(rRetry.ok && mock.log.length === 2, "429 Retry-After=1 retries and succeeds (B-13)", { rRetry, calls: mock.log.length });
      await flow("restore", page.url());

      // 2. 429 + Retry-After: 60 (> maxRetryAfterMs) は待機せず中断（B-13）
      mock.rateLimitLong = true;
      mock.log = [];
      const t0 = Date.now();
      const rLong = await flow("translate", page.url());
      const elapsed = Date.now() - t0;
      mock.rateLimitLong = false;
      check(rLong.ok === false && rLong.code === "RATE_LIMIT" && mock.log.length === 1 && elapsed < 4000, "429 Retry-After=60 aborts immediately (B-13)", { rLong, calls: mock.log.length, elapsed });

      // 3. 単一長文（> 4,000 文字）の文境界分割・再結合・復元（B-13）
      const longSentence = "This is a moderately long test sentence for splitting across boundary limits. ";
      const longBody = Array.from({ length: 65 }, (_, i) => `Item ${i + 1}: ` + longSentence).join("");
      await page.evaluate((txt) => {
        const p = document.createElement("p");
        p.id = "long-p";
        p.textContent = txt;
        document.body.appendChild(p);
      }, longBody);
      mock.log = [];
      const rSplit = await flow("translate", page.url());
      const sentPieces = mock.log.flatMap((l) => l.items.map((it) => it.t)).filter((t) => t.includes("Item 1:") || t.includes("splitting across"));
      const afterLong = await text(page, "#long-p");
      check(
        rSplit.ok && sentPieces.length >= 2 && sentPieces.every((t) => t.length <= 3500) && !hasLatin(afterLong) && hasKana(afterLong),
        "single oversized paragraph split and rejoined cleanly (B-13)",
        { pieces: sentPieces.length, maxLen: Math.max(0, ...sentPieces.map((t) => t.length)) }
      );
      await flow("restore", page.url());
      check((await text(page, "#long-p")) === longBody, "oversized paragraph restored exactly");
      await page.close();
    },

    async filterAndForms() {
      await setSettings({ displayMode: "replace", autoWatch: false, customSkipTerms: "foobarterm" });
      const page = await openPage("inner");
      await page.evaluate(() => {
        const wrap = document.createElement("div");
        wrap.innerHTML = [
          '<div role="textbox" id="tb">Typing in ARIA textbox</div>',
          '<form id="f2"><select name="s2" id="s2" size="3"><optgroup id="og" label="Bakery items"><option id="opt-exp" value="v_apple" selected>Apple tart</option><option id="opt-imp">Lemon cake</option></optgroup></select></form>',
          '<p id="mixed-kana">Click ボタン to start working now</p>',
          '<p id="skip-custom">foobarterm</p>'
        ].join("");
        document.body.appendChild(wrap);
      });
      mock.log = [];
      const r1 = await flow("translate", page.url());
      check(r1.ok, "filterAndForms first run ok", r1);
      const sent1 = mock.log.flatMap((l) => l.items.map((it) => it.t));
      check((await text(page, "#tb")) === "Typing in ARIA textbox" && !sent1.some((t) => t.includes("ARIA textbox")), "role=textbox excluded (B-01)");
      check(!hasLatin(await text(page, "#mixed-kana")) && hasKana(await text(page, "#mixed-kana")), "mixed kana English paragraph translated (B-12)");
      check((await text(page, "#skip-custom")) === "foobarterm" && !sent1.includes("foobarterm"), "customSkipTerms excluded (B-12)");
      const f2State = await page.evaluate(() => {
        const f = document.getElementById("f2");
        const exp = document.getElementById("opt-exp");
        const imp = document.getElementById("opt-imp");
        const og = document.getElementById("og");
        return {
          val: new FormData(f).get("s2"),
          expHasLabel: exp.hasAttribute("label"),
          expLabel: exp.label,
          impValue: imp.value,
          impLabel: imp.label,
          ogLabel: og.getAttribute("label")
        };
      });
      check(
        f2State.val === "v_apple" &&
          f2State.expHasLabel &&
          !hasLatin(f2State.expLabel) &&
          f2State.impValue === "Lemon cake" &&
          !hasLatin(f2State.impLabel) &&
          !hasLatin(f2State.ogLabel),
        "explicit value option & optgroup label translated preserving values (B-02)",
        f2State
      );
      await flow("restore", page.url());
      const f2Restored = await page.evaluate(() => ({
        expHasLabel: document.getElementById("opt-exp").hasAttribute("label"),
        ogLabel: document.getElementById("og").getAttribute("label")
      }));
      check(!f2Restored.expHasLabel && f2Restored.ogLabel === "Bakery items", "option & optgroup attributes restored exactly (B-02)", f2Restored);

      // lang="ja" ページでの漢字語スキップ & 英文翻訳（B-12）
      await page.evaluate(() => {
        document.documentElement.lang = "ja";
        const k = document.createElement("p");
        k.id = "kanji-ja";
        k.textContent = "会社概要";
        const e = document.createElement("p");
        e.id = "en-on-ja";
        e.textContent = "English sentence on Japanese page";
        document.body.append(k, e);
      });
      mock.log = [];
      const r2 = await flow("translate", page.url());
      const sent2 = mock.log.flatMap((l) => l.items.map((it) => it.t));
      check(r2.ok && !sent2.includes("会社概要") && (await text(page, "#kanji-ja")) === "会社概要", "kanji-only Japanese skipped on lang=ja page (B-12)", sent2);
      check(!hasLatin(await text(page, "#en-on-ja")), "English translated on lang=ja page");
      await flow("restore", page.url());

      // handleClearCache による全削除（B-14）
      await clearCache();
      await setSettings({ displayMode: "replace", autoWatch: false, useCache: true });
      await flow("translate", page.url());
      const beforeClear = await sw(() => SJT_CACHE.stats());
      await sw(() => handleClearCache());
      const afterClear = await sw(() => SJT_CACHE.stats());
      check(beforeClear.count > 0 && afterClear.count === 0, "handleClearCache empties IndexedDB (B-14)", { beforeClear, afterClear });
      await flow("restore", page.url());
      await page.close();
    },

    async v301Regressions() {
      // 1. CR-01: 段落内 translate="no" / .notranslate と code 内非表示・禁止子孫が両モードで送信されない
      for (const mode of ["replace", "bilingual"]) {
        await setSettings({ displayMode: mode, autoWatch: false });
        const page = await openPage("inner");
        await page.evaluate(() => {
          document.getElementById("inner-p").remove();
          const p = document.createElement("p");
          p.id = "cr01";
          p.innerHTML =
            'Use <span id="cr01-nt" translate="no">SECRET_BRAND</span> and <span id="cr01-nc" class="notranslate">SECRET_CLASS</span> with <code id="cr01-code">npm run<span hidden>HIDDEN_CODE</span><span translate="no">NO_CODE</span></code> now.';
          document.body.appendChild(p);
        });
        mock.log = [];
        const r = await flow("translate", page.url());
        const sent = mock.log.flatMap((l) => l.items.map((it) => it.t)).join("\n");
        const domCheck = await page.evaluate(() => ({
          nt: document.getElementById("cr01-nt").textContent,
          nc: document.getElementById("cr01-nc").textContent,
          code: document.getElementById("cr01-code").textContent
        }));
        check(
          r.ok &&
            !/SECRET_BRAND|SECRET_CLASS|HIDDEN_CODE|NO_CODE/.test(sent) &&
            domCheck.nt === "SECRET_BRAND" &&
            domCheck.nc === "SECRET_CLASS" &&
            domCheck.code.includes("npm run"),
          `CR-01 excluded inline text never sent (${mode})`,
          { sent, domCheck }
        );
        await flow("restore", page.url());
        await page.close();
      }

      // 2. CR-04: 日次上限到達時の欠落再送阻止、同意取消後の次試行阻止、reserve() の並列原子性
      await setSettings({ displayMode: "replace", autoWatch: false, dailyCharLimit: 10 });
      const p4 = await openPage("inner");
      await p4.evaluate(() => {
        document.getElementById("inner-p").textContent = "Alpha";
        const b = document.createElement("p");
        b.id = "b5";
        b.textContent = "Betaa";
        document.body.appendChild(b);
      });
      mock.dropExact = "Betaa";
      mock.log = [];
      const rBudget = await flow("translate", p4.url());
      mock.dropExact = null;
      const uAfter = await sw(() => SJT_USAGE.snapshot());
      check(
        rBudget.ok === false && rBudget.code === "BUDGET" && mock.log.length === 1 && uAfter.today.chars === 10,
        "CR-04 missing retry blocked at dailyCharLimit without exceeding 10 chars",
        { rBudget, calls: mock.log.length, todayChars: uAfter.today.chars }
      );
      await flow("restore", p4.url());

      // 初回応答直前の同意取消で欠落分の 2 回目リクエストが始まらない
      await setSettings({ displayMode: "replace", autoWatch: false, dailyCharLimit: 0 });
      mock.dropExact = "Betaa";
      mock.log = [];
      mock.beforeSendResponse = async () => {
        await sw(() => chrome.storage.local.set({ externalConsent: {} }));
      };
      const rRevoke = await flow("translate", p4.url());
      mock.dropExact = null;
      check(
        rRevoke.ok === false && rRevoke.code === "CONSENT" && mock.log.length === 1,
        "CR-04 consent revocation before response stops missing-item retry",
        { rRevoke, calls: mock.log.length }
      );
      await flow("restore", p4.url());

      // 500 再試行直前の同意取消でも次の試行が始まらない
      await setSettings({ displayMode: "replace", autoWatch: false, dailyCharLimit: 0 });
      mock.failGemini = 2;
      mock.log = [];
      mock.beforeSendResponse = async () => {
        await sw(() => chrome.storage.local.set({ externalConsent: {} }));
      };
      const rRetryRevoke = await flow("translate", p4.url());
      mock.failGemini = 0;
      check(
        rRetryRevoke.ok === false && rRetryRevoke.code === "CONSENT" && mock.log.length === 1,
        "CR-04 consent revocation stops HTTP 500 retry",
        { rRetryRevoke, calls: mock.log.length }
      );
      await flow("restore", p4.url());

      // reserve() の並列実行が上限を超過しない
      const parallelReserve = await sw(async () => {
        await chrome.storage.local.remove("sjtUsageStats");
        const tasks = [0, 1, 2].map(() =>
          SJT_USAGE.reserve(3000, 5000).then(
            (rel) => ({ ok: true, rel }),
            (err) => ({ ok: false, code: err.code })
          )
        );
        const res = await Promise.all(tasks);
        for (const x of res) if (x.ok) x.rel();
        return res.map((x) => (x.ok ? "OK" : x.code));
      });
      check(
        parallelReserve.filter((x) => x === "OK").length === 1 && parallelReserve.filter((x) => x === "BUDGET").length === 2,
        "CR-04 SJT_USAGE.reserve serializes concurrent reservations",
        parallelReserve
      );
      await p4.close();

      // 3. CR-05 / CR-09 / CR-16: touch() 復活防止・固定 30 日 TTL・forceShrink 削減
      await clearCache();
      const cacheChecks = await sw(async () => {
        const db = await SJT_CACHE.openDb();
        const now = Date.now();
        const day = 24 * 60 * 60 * 1000;
        const kOldTouch = await SJT_CACHE.keyFor("ns", "touch_race");
        const kExpired = await SJT_CACHE.keyFor("ns", "expired_31d");
        const kShrinkA = await SJT_CACHE.keyFor("ns", "shrink_a");
        const kShrinkB = await SJT_CACHE.keyFor("ns", "shrink_b");
        await new Promise((resolve, reject) => {
          const tx = db.transaction(["entries", "meta"], "readwrite");
          const st = tx.objectStore("entries");
          st.put({ k: kOldTouch, v: "訳1", n: 100, at: now - 2 * day, createdAt: now - 2 * day, exp: now + 28 * day });
          st.put({ k: kExpired, v: "訳2", n: 100, at: now - 5 * day, createdAt: now - 31 * day, exp: now - day });
          st.put({ k: kShrinkA, v: "訳A", n: 100, at: now - 3 * day, createdAt: now - 3 * day, exp: now + 27 * day });
          st.put({ k: kShrinkB, v: "訳B", n: 100, at: now - 1 * day, createdAt: now - 1 * day, exp: now + 29 * day });
          tx.objectStore("meta").put({ key: "totals", count: 4, bytes: 400 });
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
        const expHit = await SJT_CACHE.getMany([kExpired]);
        await SJT_CACHE.enforceLimits(db, { shrinkRatio: 0.5, forceShrink: true });
        const afterShrink = await SJT_CACHE.stats();
        const [hitMap] = await Promise.all([SJT_CACHE.getMany([kShrinkB]), SJT_CACHE.clear()]);
        await new Promise((r) => setTimeout(r, 80));
        const afterClearStats = await SJT_CACHE.stats();
        const resurrected = await SJT_CACHE.getMany([kShrinkB, kOldTouch]);
        return {
          expHitSize: expHit.size,
          afterShrinkCount: afterShrink.count,
          beforeClearGot: hitMap.size,
          afterClearCount: afterClearStats.count,
          resurrectedSize: resurrected.size
        };
      });
      check(
        cacheChecks.expHitSize === 0 &&
          cacheChecks.afterShrinkCount <= 2 &&
          cacheChecks.afterClearCount === 0 &&
          cacheChecks.resurrectedSize === 0,
        "CR-05/CR-09/CR-16 fixed TTL, forceShrink under 8MB, and no touch resurrection after clear",
        cacheChecks
      );

      // 4. CR-14: 入れ子崩れマークアップはキャッシュされない
      await clearCache();
      await setSettings({ displayMode: "replace", autoWatch: false, useCache: true });
      const p14 = await openPage("inner");
      await p14.evaluate(() => {
        document.getElementById("inner-p").innerHTML = 'Click <b id="n-b">outer <a id="n-a" href="#">inner</a></b> word.';
        const ok = document.createElement("p");
        ok.id = "p14-ok";
        ok.textContent = "Good plain sentence here";
        document.body.appendChild(ok);
      });
      mock.corruptNestingFor = "outer";
      await flow("translate", p14.url());
      mock.corruptNestingFor = null;
      const cStats = await sw(() => SJT_CACHE.stats());
      const keys14 = await sw(
        () =>
          new Promise((resolve) => {
            const req = indexedDB.open("sjt-translation-cache");
            req.onsuccess = () => {
              const tx = req.result.transaction("entries", "readonly");
              const all = tx.objectStore("entries").getAll();
              all.onsuccess = () => resolve(all.result.map((e) => e.v));
            };
          })
      );
      check(
        cStats.count > 0 && !keys14.includes("<t0>外</t0><t1>内</t1>"),
        "CR-14 structurally mismatched markup translation is not cached",
        { cStats, keys14 }
      );
      await flow("restore", p14.url());
      await clearCache();
      await p14.close();
    }
  };

  for (const [name, fn] of Object.entries(tests)) {
    if (ONLY.length && !ONLY.includes(name)) continue;
    resetMock();
    current = { name, checks: [] };
    results.push(current);
    const t = Date.now();
    try {
      await fn();
    } catch (err) {
      current.checks.push({ ok: false, label: "exception", detail: String(err && err.stack || err) });
    }
    current.ms = Date.now() - t;
  }

  await browser.close();
  server.close();

  let failed = 0;
  for (const r of results) {
    const bad = r.checks.filter((c) => !c.ok);
    failed += bad.length;
    console.log(`${bad.length ? "FAIL" : "PASS"} ${r.name} (${r.checks.length - bad.length}/${r.checks.length}, ${r.ms}ms)`);
    for (const c of bad) console.log("   ✗", c.label, c.detail !== undefined ? JSON.stringify(c.detail).slice(0, 600) : "");
  }
  console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
  process.exit(failed ? 1 : 0);
}

function diff(a, b) {
  if (a === b) return null;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return { at: i, before: a.slice(Math.max(0, i - 80), i + 120), after: b.slice(Math.max(0, i - 80), i + 120) };
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
