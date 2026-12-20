// 整形済みテキスト（<pre>）の中の文章の判定と、翻訳用の文章への整形（DOM に触れない純粋な関数）
// ・古い RFC（rfc-editor.org / datatracker の HTML 版・.txt）やプレーンテキストの文書は、本文全体が <pre> の中にある
// ・空行で段落に分け、段落ごとに「文章・見出し・ページの飾り（ヘッダー/フッター）・目次・コード」を判定する
// ・コード・表・図（ASCII アート）・ABNF・HTTP メッセージの例は訳さない（迷ったら訳さない側に倒す）
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.prose) return;

  const HSPACE = "[ \\t\\r\\f\\v\\u00a0]";
  // 空行（空白だけの行を含む）。段落の区切り
  const RE_BLANK_RUN = new RegExp(`\\n(?:${HSPACE}*\\n)+`, "g");
  const RE_WORD = /\p{L}[\p{L}\p{M}'’]*/gu;
  const RE_LETTER = /\p{L}/gu;
  // 文章にはほとんど出てこない記号（コード・ABNF・図で多い）
  const RE_CODE_SYMBOL = /[{}<>=;|\\^~`$#@*_+]/g;
  const RE_URL = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S/i;
  const RE_EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
  // 目次の行（"Introduction ........ 7"）
  const RE_DOT_LEADER = /(?:\.\s?){4,}\s*\d+\s*$/;
  // 段組み（表・ページのヘッダー/フッター・著者の一覧）: 4 個以上の空白、または 3 個の空白が 2 か所以上
  const RE_WIDE_GAP = /\S {4,}\S/;
  const RE_GAP3 = /\S {3}\S/g;
  // 箇条書きの先頭（"o  ", "- ", "1. ", "(a) "）
  const RE_BULLET = /^(?:[-*+•o]|\d{1,3}[.)]|\(\w{1,3}\)|[a-z][.)])\s+(?=\S)/;
  // 文の終わり（句読点の後の閉じ括弧・引用符は許す）
  const RE_TERMINAL = /[.!?:;。！？][)"'”’\]]*$/;
  // 1 行だけでコードと分かる行
  const CODE_LINE_RES = [
    /^(?:\/\/|\/\*|\*\/|#!|<!--|-->|#include\b|#define\b)/, // コメント・プリプロセッサ
    /^\*(?:\s|$)/, // ブロックコメントの続きの行
    /^<\/?[A-Za-z][\w:.-]*(?:\s[^>]*)?\/?>(?:.*>)?$/, // HTML / XML のタグだけの行（"<n>*<m>element" のような説明文は除く）
    /^(?:GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH|CONNECT|TRACE)\s+\S+\s+HTTP\/\d/, // HTTP のリクエスト行
    /^HTTP\/\d(?:\.\d)?\s+\d{3}\b/, // HTTP のステータス行
    /^[\w.-]+\s*(?:=\/?|::=|:=)\s*\S/, // ABNF・代入（"rule = ..."）
    /^[$%>]\s+\S+/, // シェルのプロンプト
    /^(?:def|class)\s+[A-Za-z_]\w*\s*[(:]/, // Python の定義
    /^(?:if|for|while|switch|catch)\s*\(/, // C 系の制御文
    /^(?:function|var|let|const|import|return|public|private|static|void|int|struct|package|func|fn)\b.*[;{=(]\s*$/,
    /[{}]\s*$/, // 行末の { }
    /\b[A-Za-z_$][\w$]*\([^()]*\)\s*[;{]\s*$/, // 行末が関数呼び出しの文
    /(?:==|!=|=>|->|&&|\|\||::|\+\+|\+=|<<|>>)/ // 演算子
  ];
  // "Host: www.example.com" のようなヘッダーの行（値が 1 語で英単語を含まない）
  const RE_HEADER_FIELD = /^[A-Za-z][A-Za-z0-9-]*:\s+\S+$/;
  // 見出しの番号（"3.2.2" / "1." / 付録の "A." "A.1" / "Appendix B"）。"A more elaborate example" の "A" は番号ではない
  const RE_SECTION_NUMBER = /^(?:\d+(?:\.\d+)*\.?|[A-Z]\.(?:\d+(?:\.\d+)*\.?)?|Appendix\s+[A-Z0-9]+\.?)\s+/;
  // 見出しの最後には来ない語（冠詞・前置詞・接続詞・be 動詞）
  const RE_FRAGMENT_END = /\s(?:a|an|the|of|to|in|on|for|with|by|as|at|from|and|or|is|are|be|that|which)$/i;

  function count(re, text) {
    const m = text.match(re);
    return m ? m.length : 0;
  }

  // 段落に分ける。返す範囲 [start, end) の end は最後の行の改行の直後（訳文はここに入れる）、
  // 次の段落は空行の後（次の段落の行頭の字下げを含む）から始まる。
  // canCut(pos): その位置で DOM のテキストを分けられるか（要素の中で切れる区切りは使わない）
  function findChunks(text, canCut = () => true) {
    const chunks = [];
    let start = 0;
    RE_BLANK_RUN.lastIndex = 0;
    let m;
    while ((m = RE_BLANK_RUN.exec(text))) {
      const cutA = m.index + 1;
      const cutB = m.index + m[0].length;
      if (!canCut(cutA) || !canCut(cutB)) continue;
      chunks.push({ start, end: cutA });
      start = cutB;
    }
    chunks.push({ start, end: text.length });
    return chunks.filter((c) => /\S/.test(text.slice(c.start, c.end)));
  }

  function splitLines(text) {
    return String(text)
      .replace(/\r\n?/g, "\n")
      .replace(/\n$/, "")
      .split("\n")
      .map((l) => l.replace(/[ \t\f\v\u00a0]+$/, "").replace(/\t/g, "        "));
  }

  function indentOf(line) {
    return line.match(/^ */)[0].length;
  }

  function isColumnar(content) {
    if (RE_WIDE_GAP.test(content)) return true;
    return count(RE_GAP3, content) >= 2;
  }

  function isCodeLine(content) {
    if (CODE_LINE_RES.some((re) => re.test(content))) return true;
    // 行末の ; は箇条書きの文でも使う（"- the method;"）。代入・関数呼び出しを含むか、2 語以下の短い文（"return x;"）だけをコードとみなす
    return /;\s*$/.test(content) && (/=|\w\(/.test(content) || count(RE_WORD, content) <= 2);
  }

  // 1 行の見出しらしさ（"1.2 Requirements" / "Status of this Memo" / "Abstract"）
  function looksLikeHeading(content) {
    if (content.length < 2 || content.length > 100) return false;
    if (RE_URL.test(content) || RE_HEADER_FIELD.test(content)) return false;
    const number = RE_SECTION_NUMBER.exec(content);
    const body = number ? content.slice(number[0].length) : content;
    // 番号の無い見出しは大文字か数字で始まる（"npm install" のような小文字のコマンドを見出しと誤認しない。"3.2.2 http URL" は見出し）
    if (!number && !/^[\p{Lu}\d]/u.test(body)) return false;
    const words = count(RE_WORD, body);
    if (words < 1 || words > 12) return false;
    // 句読点で終わる 4 語以上の行は 1 行の文（"This specification defines the protocol referred to as HTTP/1.1."）
    if (words >= 4 && /[.!?;,]$/.test(body)) return false;
    // 冠詞・前置詞・接続詞などで終わる行は文の途中（"The server MUST respond with the" は改ページで次のページに続く）
    if (words >= 2 && RE_FRAGMENT_END.test(body)) return false;
    const nonSpace = body.replace(/\s/g, "").length;
    if (count(RE_LETTER, body) / Math.max(1, nonSpace) < 0.6) return false; // "404 Not Found" も見出しにする
    return count(RE_CODE_SYMBOL, body) === 0;
  }

  // type: prose（段落）/ heading（見出し）/ furniture（ページのヘッダー・フッター・表など段組みの行）/
  //       toc（目次）/ code（コード・図・例）/ other（判断できない短い行）
  function classify(text, opts = {}) {
    const lines = splitLines(text).filter((l) => /\S/.test(l));
    if (lines.length === 0) return { type: "empty", lines: 0, letters: 0, words: 0 };
    const contents = lines.map((l) => l.trim());
    const all = contents.join(" ");
    const letters = count(RE_LETTER, all);
    const words = count(RE_WORD, all);
    const info = { lines: lines.length, letters, words };

    const tocLines = contents.filter((c) => RE_DOT_LEADER.test(c)).length;
    if (tocLines > 0 && tocLines / lines.length >= 0.3) return { type: "toc", ...info };
    const columnar = contents.filter(isColumnar).length;
    if (columnar > 0 && (lines.length === 1 || columnar / lines.length >= 0.3)) return { type: "furniture", ...info };
    const codeLines = contents.filter(isCodeLine).length;
    if (codeLines > 0) return { type: "code", ...info };

    const nonSpace = all.replace(/\s/g, "").length;
    const letterRatio = letters / Math.max(1, nonSpace);
    const symbolRatio = count(RE_CODE_SYMBOL, all) / Math.max(1, nonSpace);
    // 空白で区切った語の数（URL・メールアドレス・識別子は 1 語になり、文章より少なくなる）
    const tokens = contents.reduce((n, c) => n + c.split(/\s+/).length, 0);
    const plain = letterRatio >= 0.7 && symbolRatio <= 0.04 && !RE_EMAIL.test(all);
    if (lines.length === 1) {
      if (opts.heading || looksLikeHeading(contents[0])) return { type: "heading", ...info };
      const sentence = plain && tokens >= 5 && words >= 4 && !RE_URL.test(all);
      // 文の切れ端も文章として扱う: 改ページで分かれた文の終わり（"beyond the common forms."。前の段落に続けて訳す）と、
      // 例の前置き（"An example is"）
      const c0 = contents[0];
      const fragment =
        plain && !RE_URL.test(all) && ((/^\p{Ll}/u.test(c0) && RE_TERMINAL.test(c0)) || (words >= 2 && RE_FRAGMENT_END.test(c0)));
      return { type: sentence || fragment ? "prose" : "other", ...info };
    }
    if (opts.heading && lines.length <= 2 && looksLikeHeading(all)) return { type: "heading", ...info };
    // 複数行: 1 行あたりの語数・文字の割合・記号の少なさ・句読点で文章かを判断する。
    // 用語の定義（"octet" の次の行に字下げの深い説明 "An eight bit byte."）は、用語の行を除いて数える
    const term = contents[0].split(/\s+/).length <= 4 && !RE_TERMINAL.test(contents[0]) && indentOf(lines[1]) > indentOf(lines[0]);
    const bodyContents = term ? contents.slice(1) : contents;
    const perLine = bodyContents.reduce((n, c) => n + c.split(/\s+/).length, 0) / bodyContents.length;
    const punct = /[.,;:!?][)"'”’\]]*(?:\s|$)/.test(all);
    if (plain && perLine >= 4 && (punct || perLine >= 6)) return { type: "prose", ...info };
    return { type: "other", ...info };
  }

  function isTranslatable(type) {
    return type === "prose" || type === "heading";
  }

  // 改行で折り返された段落を 1 つの文章に戻す。箇条書き・定義（短い行の次に字下げが深い行）・引用の深さの変化では改行を残す
  function unwrap(text) {
    const lines = splitLines(text).filter((l) => /\S/.test(l));
    if (lines.length === 0) return "";
    const quoteDepth = (l) => (l.trim().match(/^(?:>\s?)+/) || [""])[0].replace(/\s/g, "").length;
    const allQuoted = lines.every((l) => quoteDepth(l) > 0);
    const maxLen = Math.max(...lines.map((l) => l.trim().length));
    const out = [];
    let prev = null;
    for (const raw of lines) {
      let content = raw.trim();
      const depth = quoteDepth(raw);
      if (allQuoted) content = content.replace(/^>\s?/, "");
      const indent = indentOf(raw);
      if (prev === null) {
        out.push(content);
      } else {
        const bullet = RE_BULLET.test(content);
        const term = prev.content.length < maxLen * 0.6 && !RE_TERMINAL.test(prev.content) && indent > prev.indent;
        const quoteChange = !allQuoted && depth !== prev.depth;
        if (bullet || term || quoteChange) {
          out.push("\n" + content);
        } else if (/\p{L}-$/u.test(prev.content) && /^\p{Ll}/u.test(content)) {
          out.push(content); // 行末のハイフンで分かれた複合語（application-\nlevel）
        } else {
          out.push(" " + content);
        }
      }
      prev = { content, indent, depth };
    }
    return out
      .join("")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n");
  }

  // 改ページで分かれた段落の続きか（前の段落が文の途中で終わり、次の段落が小文字で始まる。箇条書きの "o " などは除く）。
  // 前の段落が冠詞・前置詞・接続詞やカンマで終わっていれば、次が大文字（"SMTP server ..."）で始まっても続き
  function continues(prevText, nextText) {
    const prevLines = splitLines(prevText).filter((l) => /\S/.test(l));
    const nextLines = splitLines(nextText).filter((l) => /\S/.test(l));
    if (!prevLines.length || !nextLines.length) return false;
    const last = prevLines[prevLines.length - 1].trim();
    const first = nextLines[0].trim();
    if (RE_TERMINAL.test(last)) return false;
    if (RE_BULLET.test(first)) return false;
    if (/^\p{Ll}/u.test(first)) return true;
    return /^\p{Lu}/u.test(first) && (RE_FRAGMENT_END.test(" " + last) || /,$/.test(last));
  }

  // <pre> 全体として文章が中心か（コードの中のコメント 1 段落だけで翻訳しないように）
  function isProseDocument(classified) {
    let letters = 0;
    let proseLetters = 0;
    let codeLines = 0;
    let lines = 0;
    let paragraph = false;
    for (const c of classified) {
      if (c.type === "furniture" || c.type === "toc" || c.type === "empty") continue; // ページの飾り・目次は数えない
      letters += c.letters;
      lines += c.lines;
      if (c.type === "code") codeLines += c.lines;
      if (isTranslatable(c.type)) proseLetters += c.letters;
      if (c.type === "prose" && c.words >= 12) paragraph = true;
    }
    if (!paragraph || letters === 0) return false;
    return proseLetters / letters >= 0.5 && codeLines / Math.max(1, lines) <= 0.4;
  }

  SJT.prose = Object.freeze({ findChunks, classify, isTranslatable, unwrap, continues, isProseDocument, splitLines });
})(globalThis);
