// インライン要素を番号付きタグに置き換えた翻訳用文字列の生成・解析
//   <t1>…</t1> : 中身を訳すインライン要素（リンク・強調など）
//   <c2>…</c2> : 訳さずに残す要素（<code> など。中身は文脈として渡す）
//   <x3/>      : 文字を持たない要素（画像・改行・ボタンなど。位置だけを保つ）
// Gemini には短い形式（<t1>）、DeepL には XML 形式（<t i="1">）を使う（DeepL の ignore_tags は固定のタグ名が必要なため）
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.markup) return;

  const TAG_RE = /<(\/)?([tcx])(\d+)?(?:\s+i\s*=\s*["'](\d+)["'])?\s*(\/)?>/g;
  const ENTITY_RE = /&(lt|gt|amp|quot|apos|#(\d+)|#x([0-9a-f]+));/gi;
  const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

  class MarkupError extends Error {}

  function escapeXml(text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function unescapeXml(text) {
    return String(text).replace(ENTITY_RE, (m, name, dec, hex) => {
      if (dec) {
        const cp = Number(dec);
        return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
      }
      if (hex) {
        const cp = parseInt(hex, 16);
        return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
      }
      return ENTITIES[name.toLowerCase()] || m;
    });
  }

  function openTag(type, id, style) {
    return style === "xml" ? `<${type} i="${id}">` : `<${type}${id}>`;
  }

  function closeTag(type, id, style) {
    return style === "xml" ? `</${type}>` : `</${type}${id}>`;
  }

  function emptyTag(type, id, style) {
    return style === "xml" ? `<${type} i="${id}"/>` : `<${type}${id}/>`;
  }

  // dom-collect の run（segment の木）を翻訳用の文字列にする
  function serialize(root, style) {
    let out = "";
    const walk = (node) => {
      for (const seg of node.children) {
        if (seg.kind === "text") {
          out += escapeXml(seg.raw);
        } else if (seg.kind === "vtext") {
          out += openTag("t", seg.id, style) + escapeXml(seg.raw) + closeTag("t", seg.id, style);
        } else if (seg.kind === "el") {
          out += openTag("t", seg.id, style);
          walk(seg);
          out += closeTag("t", seg.id, style);
        } else if (seg.kind === "keep") {
          out += openTag("c", seg.id, style) + escapeXml(seg.text) + closeTag("c", seg.id, style);
        } else if (seg.kind === "opaque") {
          out += emptyTag("x", seg.id, style);
        }
      }
    };
    walk(root);
    return out.replace(/\s+/g, " ").trim();
  }

  function pushText(parent, raw) {
    if (!raw) return;
    const value = unescapeXml(raw);
    const last = parent.children[parent.children.length - 1];
    if (last && last.kind === "text") last.value += value;
    else parent.children.push({ kind: "text", value });
  }

  // 訳文を木に戻す。タグの対応が崩れていれば MarkupError を投げる
  function parse(text) {
    const root = { kind: "root", children: [] };
    const stack = [root];
    let last = 0;
    let m;
    TAG_RE.lastIndex = 0;
    while ((m = TAG_RE.exec(text))) {
      pushText(stack[stack.length - 1], text.slice(last, m.index));
      last = TAG_RE.lastIndex;
      const closing = Boolean(m[1]);
      const type = m[2];
      const idText = m[3] !== undefined ? m[3] : m[4];
      const id = idText !== undefined ? Number(idText) : null;
      const selfClosing = Boolean(m[5]);
      if (closing) {
        const top = stack[stack.length - 1];
        if (stack.length === 1 || top.type !== type || (id !== null && top.id !== id)) {
          throw new MarkupError("タグの対応が崩れています");
        }
        stack.pop();
        continue;
      }
      if (id === null) throw new MarkupError("タグに番号がありません");
      const node = { kind: "tag", type, id, children: [] };
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) stack.push(node);
    }
    pushText(stack[stack.length - 1], text.slice(last));
    if (stack.length !== 1) throw new MarkupError("閉じていないタグがあります");
    return root;
  }

  function sourceHasText(seg) {
    if (seg.kind === "vtext") return /\S/.test(seg.raw);
    return seg.children.some(
      (c) => ((c.kind === "text" || c.kind === "vtext") && /\S/.test(c.raw)) || (c.kind === "el" && sourceHasText(c))
    );
  }

  function parsedHasText(node) {
    return node.children.some((c) => (c.kind === "text" && /\S/.test(c.value)) || (c.kind === "tag" && c.type === "t" && parsedHasText(c)));
  }

  // 元の構造（各タグの種類と親）と一致するかを確かめ、id → 解析結果ノードの Map を返す（不一致なら null）
  function validate(parsed, sourceRoot) {
    const source = new Map();
    const collect = (node, parentId) => {
      for (const seg of node.children) {
        if (seg.kind === "text") continue;
        const type = seg.kind === "el" || seg.kind === "vtext" ? "t" : seg.kind === "keep" ? "c" : "x";
        source.set(seg.id, { type, parentId, seg });
        if (seg.kind === "el") collect(seg, seg.id);
      }
    };
    collect(sourceRoot, -1);

    const seen = new Map();
    const check = (node, parentId) => {
      for (const child of node.children) {
        if (child.kind !== "tag") continue;
        const src = source.get(child.id);
        if (!src || src.type !== child.type || src.parentId !== parentId || seen.has(child.id)) return false;
        seen.set(child.id, child);
        if (child.type === "x" && child.children.some((c) => c.kind === "tag" || /\S/.test(c.value))) return false;
        if (child.type === "t" && !check(child, child.id)) return false;
      }
      return true;
    };
    if (!check(parsed, -1) || seen.size !== source.size) return null;
    // 文字のあったリンク等が空になる訳は採用しない
    for (const [id, src] of source) {
      if (src.type === "t" && sourceHasText(src.seg) && !parsedHasText(seen.get(id))) return null;
    }
    return seen;
  }

  // 2 つのマークアップ文字列のタグ木構造（親・種類・空チェック）が一致するかを検証する（SW キャッシュ前と表示前で共通化）
  function validatePair(sourceText, translatedText) {
    let srcRoot;
    let trRoot;
    try {
      srcRoot = parse(String(sourceText));
      trRoot = parse(String(translatedText));
    } catch {
      return false;
    }
    const source = new Map();
    const collect = (node, parentId) => {
      for (const child of node.children) {
        if (child.kind !== "tag") continue;
        if (source.has(child.id)) return false;
        source.set(child.id, { type: child.type, parentId, hasText: child.type === "t" && parsedHasText(child) });
        if (child.type === "t" && !collect(child, child.id)) return false;
      }
      return true;
    };
    if (!collect(srcRoot, -1)) return false;

    const seen = new Map();
    const check = (node, parentId) => {
      for (const child of node.children) {
        if (child.kind !== "tag") continue;
        const src = source.get(child.id);
        if (!src || src.type !== child.type || src.parentId !== parentId || seen.has(child.id)) return false;
        seen.set(child.id, child);
        if (child.type === "x" && child.children.some((c) => c.kind === "tag" || /\S/.test(c.value))) return false;
        if (child.type === "t" && !check(child, child.id)) return false;
      }
      return true;
    };
    if (!check(trRoot, -1) || seen.size !== source.size) return false;
    for (const [id, src] of source) {
      if (src.type === "t" && src.hasText && !parsedHasText(seen.get(id))) return false;
    }
    return true;
  }

  // 位置ごとのタグの深さ（0 = どのタグの中でもない）。タグ文字列の内部は -1
  function depthMap(text) {
    const depth = new Int16Array(text.length + 1);
    let d = 0;
    let last = 0;
    let m;
    TAG_RE.lastIndex = 0;
    while ((m = TAG_RE.exec(text))) {
      for (let i = last; i < m.index; i++) depth[i] = d;
      for (let i = m.index; i < TAG_RE.lastIndex; i++) depth[i] = -1;
      last = TAG_RE.lastIndex;
      if (m[1]) d = Math.max(0, d - 1);
      else if (!m[5]) d += 1;
    }
    for (let i = last; i <= text.length; i++) depth[i] = d;
    return depth;
  }

  // 上限を超える長文を文の切れ目で分ける。マークアップはタグの外側でしか切らない（切れなければ null）
  function splitForLength(text, maxChars, markup) {
    if (text.length <= maxChars) return [text];
    const depth = markup ? depthMap(text) : null;
    const okAt = (i) => !depth || depth[i] === 0;
    const parts = [];
    let start = 0;
    while (text.length - start > maxChars) {
      const limit = start + maxChars;
      const min = start + Math.floor(maxChars * 0.3);
      let cut = -1;
      for (let i = limit; i > min; i--) {
        if (/[.!?。！？]/.test(text[i - 1]) && (i === text.length || /\s/.test(text[i]) || /[。！？]/.test(text[i - 1])) && okAt(i)) {
          cut = i;
          break;
        }
      }
      if (cut < 0) {
        for (let i = limit; i > min; i--) {
          if (/\s/.test(text[i - 1]) && okAt(i)) {
            cut = i;
            break;
          }
        }
      }
      if (cut < 0) {
        if (markup) return null;
        cut = limit;
        const code = text.charCodeAt(cut - 1);
        if (code >= 0xd800 && code <= 0xdbff) cut -= 1; // サロゲートペアの途中では切らない
      }
      parts.push(text.slice(start, cut));
      start = cut;
    }
    if (start < text.length) parts.push(text.slice(start));
    return parts;
  }

  // 分割して訳した結果をつなぐ（日本語の句点で終わるなら空白を入れない）
  function joinParts(parts) {
    let out = "";
    for (const p of parts) {
      const piece = p.trim();
      if (!piece) continue;
      if (out && !/[。！？」』）\s]$/.test(out) && !/^[\s。、]/.test(piece)) out += " ";
      out += piece;
    }
    return out;
  }

  SJT.markup = Object.freeze({
    MarkupError,
    escapeXml,
    unescapeXml,
    serialize,
    parse,
    validate,
    validatePair,
    splitForLength,
    joinParts
  });
})(globalThis);
