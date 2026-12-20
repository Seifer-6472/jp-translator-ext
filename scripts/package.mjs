// Chrome ウェブストア提出用の ZIP を作る（設計 9.1）。同梱するファイルは許可リスト方式で選び、
// 設計書・テスト・レビュー記録・開発用の設定などが混ざらないようにする。依存パッケージは不要。
//   node scripts/package.mjs          … dist/simple-jp-translator-v<version>.zip を作る
//   node scripts/package.mjs --check  … ZIP をメモリ上で作って検証だけする（CI 用。ファイルは書かない）
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import zlib from "node:zlib";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CHECK_ONLY = process.argv.includes("--check");

// --- 同梱するファイル（許可リスト）---
const TOP_FILES = ["manifest.json", "background.js", "popup.html", "popup.js", "options.html", "options.js", "LICENSE"];
const ICON_SIZES = [16, 32, 48, 128];
const TREE_RULES = [
  { dir: "src", ext: /\.(?:js|css)$/ },
  { dir: "_locales", ext: /^messages\.json$/ }
];
// 同梱してはいけないもの（許可リストの取りこぼしを二重に防ぐ）
const FORBIDDEN = [/\.md$/i, /(^|\/)\./, /(^|\/)(tests|review|readme|docs|notes|scripts|dist|node_modules)\//, /\.(?:mjs|map|zip|log)$/i];
const BROAD_HOSTS = new Set(["<all_urls>", "*://*/*", "http://*/*", "https://*/*", "file:///*"]);

const errors = [];
const fail = (msg) => errors.push(msg);
const toPosix = (p) => p.split(sep).join("/");

function listTree(dir, test) {
  const out = [];
  const abs = join(ROOT, dir);
  if (!existsSync(abs)) return out;
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const rel = toPosix(join(dir, entry.name));
    if (entry.isDirectory()) out.push(...listTree(rel, test));
    else if (test.test(entry.name)) out.push(rel);
  }
  return out;
}

function collectFiles() {
  const files = [...TOP_FILES, ...ICON_SIZES.map((s) => `icons/icon${s}.png`)];
  for (const rule of TREE_RULES) files.push(...listTree(rule.dir, rule.ext));
  for (const f of files) if (!existsSync(join(ROOT, f))) fail(`同梱するファイルがありません: ${f}`);
  return Array.from(new Set(files)).sort();
}

// --- 検証 ---

function loadConfig() {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(join(ROOT, "src/shared/config.js"), "utf8"), ctx, { filename: "src/shared/config.js" });
  return ctx.SJT_CONFIG;
}

function originPattern(url) {
  const u = new URL(url);
  return `${u.protocol}//${u.hostname}/*`;
}

function checkManifest(manifest, files) {
  const has = (f) => files.includes(f);
  if (manifest.manifest_version !== 3) fail("manifest_version が 3 ではありません");
  if (!/^\d+(\.\d+){0,3}$/.test(String(manifest.version || ""))) fail(`version の形式が不正です: ${manifest.version}`);
  for (const key of ["host_permissions", "optional_host_permissions"]) {
    for (const p of manifest[key] || []) if (BROAD_HOSTS.has(p) || /^\*:\/\/\*/.test(p)) fail(`${key} に広すぎるホスト権限があります: ${p}`);
  }
  if (manifest.host_permissions && manifest.host_permissions.length) fail("host_permissions は使わない設計です（外部 API は optional_host_permissions）");
  if (manifest.content_scripts) fail("content_scripts は使わない設計です（activeTab + scripting でオンデマンド注入）");
  const csp = JSON.stringify(manifest.content_security_policy || "");
  if (/unsafe-eval|https?:\/\//.test(csp)) fail("content_security_policy でリモートコードや eval を許可しています");
  const perms = manifest.permissions || [];
  for (const p of perms) if (!["activeTab", "scripting", "storage"].includes(p)) fail(`想定外の permissions: ${p}`);

  // manifest が参照するファイル
  const refs = [manifest.background && manifest.background.service_worker, manifest.action && manifest.action.default_popup, manifest.options_ui && manifest.options_ui.page];
  refs.push(...Object.values(manifest.icons || {}), ...Object.values((manifest.action && manifest.action.default_icon) || {}));
  for (const ref of refs) if (!ref || !has(ref)) fail(`manifest が参照するファイルが ZIP にありません: ${ref}`);

  // 外部 API の送信先と optional_host_permissions の一致（設定ページの「通信の許可」と同じオリジン）
  const C = loadConfig();
  const origins = Array.from(new Set(Object.values(C.ENDPOINTS).map(originPattern))).sort();
  const optional = [...(manifest.optional_host_permissions || [])].sort();
  if (JSON.stringify(origins) !== JSON.stringify(optional)) fail(`config.js の送信先 ${origins.join(", ")} と optional_host_permissions ${optional.join(", ")} が一致しません`);
  if (!/^https:\/\//.test(C.PRIVACY_POLICY_URL)) fail("PRIVACY_POLICY_URL が https ではありません");
  for (const f of C.CONTENT_SCRIPT_FILES) if (!has(f)) fail(`CONTENT_SCRIPT_FILES のファイルが ZIP にありません: ${f}`);
  return C;
}

function checkLocales(manifest, files) {
  const locales = files.filter((f) => /^_locales\/[^/]+\/messages\.json$/.test(f)).map((f) => f.split("/")[1]);
  if (!manifest.default_locale) {
    if (locales.length) fail("_locales があるのに default_locale がありません");
    return;
  }
  if (!locales.includes(manifest.default_locale)) fail(`default_locale（${manifest.default_locale}）の messages.json がありません`);
  const used = new Set();
  JSON.stringify(manifest).replace(/__MSG_(\w+)__/g, (_, key) => used.add(key));
  const keySets = {};
  for (const locale of locales) {
    let messages;
    try {
      messages = JSON.parse(readFileSync(join(ROOT, "_locales", locale, "messages.json"), "utf8"));
    } catch (err) {
      fail(`_locales/${locale}/messages.json を解析できません: ${err.message}`);
      continue;
    }
    keySets[locale] = Object.keys(messages).sort().join(",");
    for (const key of used) if (!messages[key] || !messages[key].message) fail(`_locales/${locale} に ${key} がありません`);
    // ストアの制限: 名前 75 文字・説明 132 文字
    if (messages.extName && messages.extName.message.length > 75) fail(`_locales/${locale} の extName が 75 文字を超えています`);
    if (messages.extDescription && messages.extDescription.message.length > 132) {
      fail(`_locales/${locale} の extDescription が 132 文字を超えています（${messages.extDescription.message.length} 文字）`);
    }
  }
  const sets = Object.values(keySets);
  if (sets.some((s) => s !== sets[0])) fail("言語ごとの messages.json のキーがそろっていません");
}

// HTML・service worker が読み込むファイルがそろっていて、リモートのコードを読み込まないこと
function checkReferences(files) {
  const has = (f) => files.includes(f);
  for (const page of files.filter((f) => f.endsWith(".html"))) {
    const html = readFileSync(join(ROOT, page), "utf8");
    for (const m of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*"([^"]+)"/gi)) {
      const ref = m[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("//")) fail(`${page} が外部のファイルを読み込んでいます: ${ref}`);
      else if (!has(ref)) fail(`${page} が参照するファイルが ZIP にありません: ${ref}`);
    }
    if (/\son[a-z]+\s*=/i.test(html.replace(/<!--[\s\S]*?-->/g, ""))) fail(`${page} にインラインのイベントハンドラーがあります（MV3 の CSP で動きません）`);
  }
  const sw = readFileSync(join(ROOT, "background.js"), "utf8");
  const imports = /importScripts\(([\s\S]*?)\);/.exec(sw);
  if (!imports) fail("background.js の importScripts が見つかりません");
  else for (const m of imports[1].matchAll(/"([^"]+)"/g)) if (!has(m[1])) fail(`background.js が読み込むファイルが ZIP にありません: ${m[1]}`);
  for (const js of files.filter((f) => f.endsWith(".js"))) {
    const code = readFileSync(join(ROOT, js), "utf8");
    if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(code)) fail(`${js} で eval / new Function を使っています`);
    if (/importScripts\(\s*["']https?:/.test(code)) fail(`${js} がリモートのスクリプトを読み込んでいます`);
  }
}

function checkForbidden(files) {
  for (const f of files) for (const re of FORBIDDEN) if (re.test(f)) fail(`同梱してはいけないファイルです: ${f}`);
}

// --- ZIP の書き出し（Node 標準の zlib だけを使う最小限の実装: deflate + CRC-32）---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// 再現性のため、すべてのファイルの日時を固定する（2026-01-01 00:00）
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const name of files) {
    const data = readFileSync(join(ROOT, name));
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 のファイル名
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(useDeflate ? 8 : 0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

// 作った ZIP を読み戻し、全エントリーを展開して元のファイルと一致するか確かめる
function verifyZip(zip, files) {
  const endAt = zip.length - 22;
  if (zip.readUInt32LE(endAt) !== 0x06054b50) return fail("ZIP の終端レコードが見つかりません");
  const count = zip.readUInt16LE(endAt + 10);
  let p = zip.readUInt32LE(endAt + 16);
  const names = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) return fail("ZIP の中央ディレクトリが壊れています");
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const localAt = zip.readUInt32LE(p + 42);
    const name = zip.toString("utf8", p + 46, p + 46 + nameLen);
    const dataAt = localAt + 30 + zip.readUInt16LE(localAt + 26) + zip.readUInt16LE(localAt + 28);
    const raw = zip.subarray(dataAt, dataAt + size);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    if (!data.equals(readFileSync(join(ROOT, name)))) fail(`ZIP の ${name} が元のファイルと一致しません`);
    names.push(name);
    p += 46 + nameLen;
  }
  if (JSON.stringify(names) !== JSON.stringify(files)) fail("ZIP のファイル一覧が同梱リストと一致しません");
}

// --- 実行 ---

const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
const files = collectFiles();
checkForbidden(files);
checkManifest(manifest, files);
checkLocales(manifest, files);
checkReferences(files);

const zipName = `simple-jp-translator-v${manifest.version}.zip`;
let zip = null;
if (errors.length === 0) {
  zip = buildZip(files);
  verifyZip(zip, files);
}

if (errors.length) {
  console.error(`✗ パッケージの検証に失敗しました（${errors.length} 件）`);
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}

const totalBytes = files.reduce((s, f) => s + statSync(join(ROOT, f)).size, 0);
console.log(`✓ ${files.length} files (${(totalBytes / 1024).toFixed(1)} KB → ZIP ${(zip.length / 1024).toFixed(1)} KB)`);
for (const f of files) console.log("  " + f);
if (CHECK_ONLY) {
  console.log(`✓ 検証のみ（${zipName} は作っていません）`);
} else {
  const distDir = join(ROOT, "dist");
  mkdirSync(distDir, { recursive: true });
  // 生成物を git に含めない（review/・readme/ と同じく、フォルダー内の .gitignore で除外する）
  if (!existsSync(join(distDir, ".gitignore"))) writeFileSync(join(distDir, ".gitignore"), "*\n");
  writeFileSync(join(distDir, zipName), zip);
  console.log(`✓ ${toPosix(relative(ROOT, join(distDir, zipName)))}`);
}
