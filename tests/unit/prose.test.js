// src/content/prose.js: <pre> の中の文章（古い RFC・プレーンテキスト）の段落分け・判定・整形
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, plain } = require("./helpers");

const ctx = load(["src/content/prose.js"]);
const PR = ctx.SJT.prose;
const type = (text, opts) => PR.classify(text, opts).type;
const slices = (text, chunks) => plain(chunks).map((c) => text.slice(c.start, c.end));

test("findChunks: 空行で段落に分け、段落の終わりは最後の行の改行の直後・次の段落は空行の後から", () => {
  const text = "Para one line 1\nline 2\n\n   Para two\n\n\nPara three";
  assert.deepEqual(slices(text, PR.findChunks(text)), ["Para one line 1\nline 2\n", "   Para two\n", "Para three"]);
  // 空白（NBSP を含む）だけの行も空行として扱う
  const nbsp = "A b c\n  \nD e f";
  assert.deepEqual(slices(nbsp, PR.findChunks(nbsp)), ["A b c\n", "D e f"]);
  // CRLF の改行
  const crlf = "First line\r\n\r\nSecond line";
  assert.deepEqual(slices(crlf, PR.findChunks(crlf)), ["First line\r\n", "Second line"]);
  // 空白だけの段落は返さない
  const edges = "\n\nHello world\n\n  \n";
  assert.deepEqual(slices(edges, PR.findChunks(edges)), ["Hello world\n"]);
  assert.deepEqual(plain(PR.findChunks("")), []);
});

test("findChunks: canCut が拒んだ位置（要素の途中）では段落を分けない", () => {
  const text = "Para one line 1\nline 2\n\n   Para two\n\n\nPara three";
  const firstCut = text.indexOf("\n\n") + 1;
  const chunks = PR.findChunks(text, (pos) => pos !== firstCut);
  assert.deepEqual(slices(text, chunks), ["Para one line 1\nline 2\n\n   Para two\n", "Para three"]);
  // 区切りの後ろ側（次の段落の始まり）を拒んでも分けない
  const secondStart = text.indexOf("Para three");
  assert.equal(PR.findChunks(text, (pos) => pos !== secondStart).length, 2);
});

test("classify: RFC の本文の段落は prose", () => {
  assert.equal(
    type(
      "   The Hypertext Transfer Protocol (HTTP) is an application-level\n" +
        "   protocol for distributed, collaborative, hypermedia information\n" +
        "   systems."
    ),
    "prose"
  );
  // 1 行の文（句読点で終わる 4 語以上の行は見出しにしない）
  assert.equal(type("   This specification defines the protocol referred to as HTTP/1.1."), "prose");
  assert.equal(type("   Copyright (C) The Internet Society (1999).  All Rights Reserved."), "prose");
  // 行末が ; の箇条書き（コードと誤認しない）
  assert.equal(
    type(
      "      - the request method is GET or HEAD and the response is cacheable;\n" +
        "      - the response status code is understood by the cache;"
    ),
    "prose"
  );
  // 括弧の中の参照で終わる行（関数呼び出しと誤認しない）
  assert.equal(
    type(
      "      1. It has been checked for equivalence with what the origin server\n" +
        "         would have returned by revalidating the response with the\n" +
        "         origin server (section 13.3);"
    ),
    "prose"
  );
  // 文中の <m> や (s) はタグ・関数呼び出しではない
  assert.equal(
    type(
      "   <m> occurrences of element. Default values are 0 and infinity so\n" +
        "   that the header field name(s) can appear any number of times,\n" +
        "   including zero."
    ),
    "prose"
  );
  // "for ...:" で始まる文は Python の構文ではない
  assert.equal(type("   for this reason, implementations SHOULD NOT depend on the order\n   of these fields."), "prose");
});

test("classify: 見出し（番号付き・大文字で始まる短い行）", () => {
  for (const text of ["1.1 Purpose", "   Status of this Memo", "Abstract", "14.9.3 Modifications of the Basic Expiration Mechanism", "Appendix A. Internet Media Type message/http", "10.4.5 404 Not Found"]) {
    assert.equal(type(text), "heading", text);
  }
  // 番号付きなら小文字で始まる見出しもある（"3.2.2 http URL"）。文頭の "A" は付録の番号ではない
  assert.equal(type("3.2.2 http URL"), "heading");
  assert.equal(type("A.1 Introduction"), "heading");
  assert.equal(type("   A more elaborate example is"), "prose");
  // 前置詞・冠詞で終わる 1 行は文の途中（改ページで次のページの段落に続けられるよう prose）
  assert.equal(type("   The server MUST respond with the"), "prose");
  assert.equal(type("   An example is"), "prose");
  // 小文字で始まるコマンドや URL・ヘッダーの行は見出しではない
  assert.notEqual(type("npm install"), "heading");
  assert.notEqual(type("   http://www.ietf.org/shadow.html"), "heading");
  assert.notEqual(type("Host: www.w3.org"), "heading");
  // 見出しの要素（<span class="h2"> など）の手がかりがあれば 1 行を見出しにする
  assert.equal(type("introduction", { heading: true }), "heading");
});

test("classify: ページのヘッダー・フッター・表・目次は furniture / toc", () => {
  assert.equal(type("Fielding, et al.            Standards Track                    [Page 1]"), "furniture");
  assert.equal(type("RFC 2616                        HTTP/1.1                       June 1999"), "furniture");
  assert.equal(
    type("   Method         Cacheable   Safe\n   GET            yes         yes\n   POST           no          no"),
    "furniture"
  );
  assert.equal(
    type(
      "   1   Introduction ...................................................7\n" +
        "   1.1    Purpose......................................................7\n" +
        "   1.2   Requirements .................................................8"
    ),
    "toc"
  );
});

test("classify: コード・ABNF・HTTP メッセージの例は code（訳さない）", () => {
  for (const text of [
    "   int main(void) {\n       return 0;\n   }",
    "       token = 1*<any CHAR except CTLs or separators>",
    "       GET /pub/WWW/TheProject.html HTTP/1.1\n       Host: www.w3.org",
    "       HTTP/1.1 200 OK\n       Content-Type: text/html",
    "      apparent_age = max(0, response_time - date_value);",
    "   $ curl -v https://example.com/",
    "   <html>\n   <body>",
    "   // This comment explains the code below\n   x = y + 1",
    "   def parse(text):\n       return text.split()",
    "   if (a && b) start();"
  ]) {
    assert.equal(type(text), "code", text);
  }
  // "=" の位置をそろえた ABNF は段組み（furniture）になるが、どちらにしても訳さない
  const aligned = "       Reason-Phrase  = *<TEXT, excluding CR, LF>\n       token          = 1*<any CHAR except CTLs or separators>";
  assert.equal(PR.isTranslatable(type(aligned)), false);
});

test("classify: URL の並び・メールアドレスの行・短すぎる行は訳さない（other）", () => {
  assert.equal(type("   http://www.ietf.org/ietf/1id-abstracts.txt\n   http://www.ietf.org/shadow.html"), "other");
  assert.equal(type("   EMail: fielding@ics.uci.edu"), "other");
  assert.equal(type("   Roy T. Fielding\n   fielding@ics.uci.edu\n   University of California"), "other");
  assert.equal(type("   see below"), "other");
  // 見出しの名前だけの箇条書き・接続詞だけの行は訳さない
  assert.equal(type("      - Content-Location"), "other");
  assert.equal(type("   or"), "other");
  // 改ページで分かれた文の終わり（小文字で始まり句読点で終わる 1 行）は前の段落に続ける文章
  assert.equal(type("   beyond the common forms."), "prose");
  assert.equal(type("   servers."), "prose");
  assert.equal(PR.continues("   to be interpreted by the origin\n", "   servers."), true);
  assert.equal(type("   \n   "), "empty");
  assert.equal(PR.isTranslatable("prose"), true);
  assert.equal(PR.isTranslatable("heading"), true);
  for (const t of ["furniture", "toc", "code", "other", "empty"]) assert.equal(PR.isTranslatable(t), false, t);
});

test("unwrap: 折り返しの改行を 1 つの文章に戻す", () => {
  assert.equal(
    PR.unwrap("   The Hypertext Transfer Protocol (HTTP) is an application-\n   level protocol for distributed systems.\n"),
    "The Hypertext Transfer Protocol (HTTP) is an application-level protocol for distributed systems."
  );
  // タブは空白として扱い、連続する空白は 1 つにする
  assert.equal(PR.unwrap("\tFirst  part\n\tsecond   part."), "First part second part.");
  assert.equal(PR.unwrap(" \n "), "");
});

test("unwrap: 箇条書き・定義（字下げが深くなる行）・引用の深さの変化では改行を残す", () => {
  assert.equal(
    PR.unwrap("   The cache MUST check:\n      o  the request method,\n      o  the response status code."),
    "The cache MUST check:\no the request method,\no the response status code."
  );
  assert.equal(
    PR.unwrap(
      "   Request-URI\n      The Request-URI is a Uniform Resource Identifier and identifies\n      the resource upon which to apply the request."
    ),
    "Request-URI\nThe Request-URI is a Uniform Resource Identifier and identifies the resource upon which to apply the request."
  );
  // 全行が引用なら > を外して 1 つの文章に、引用の深さが変わる所では改行
  assert.equal(PR.unwrap("> This is a quoted\n> paragraph of text."), "This is a quoted paragraph of text.");
  assert.equal(PR.unwrap("He wrote:\n> quoted text here"), "He wrote:\n> quoted text here");
});

test("continues: 改ページで分かれた段落の続きか", () => {
  assert.equal(PR.continues("   The server MUST respond with the\n", "   requested entity."), true);
  // 前の段落が文の終わりで終わる・次が大文字や箇条書きで始まる場合は続きではない
  assert.equal(PR.continues("   The server MUST respond.\n", "   requested entity."), false);
  assert.equal(PR.continues("   The server MUST respond with the entity\n", "   Requested entity."), false);
  assert.equal(PR.continues("   The list contains\n", "   o  first item"), false);
  // 前が冠詞・前置詞やカンマで終わっていれば、次が大文字（固有名詞・略語）で始まっても続き
  assert.equal(PR.continues("   MUST be returned as appropriate.  The\n", "   SMTP server MUST stay in the same state."), true);
  assert.equal(PR.continues("   such as the mail transfer agents,\n", "   Relays and gateways."), true);
  assert.equal(PR.continues("   This is the end of the section\n", "   Another paragraph starts here."), false);
  assert.equal(PR.continues("", "   text"), false);
});

test("isProseDocument: 文章が中心の <pre> だけを翻訳する", () => {
  const prose = (letters, words = 20, lines = 3) => ({ type: "prose", letters, words, lines });
  const code = (letters, lines) => ({ type: "code", letters, words: 5, lines });
  const furniture = { type: "furniture", letters: 500, words: 50, lines: 1 };
  assert.equal(PR.isProseDocument([prose(300), { type: "heading", letters: 20, words: 2, lines: 1 }, code(100, 2)]), true);
  // ページの飾り・目次は数えない
  assert.equal(PR.isProseDocument([prose(300), furniture, furniture, { type: "toc", letters: 900, words: 90, lines: 9 }]), true);
  // 12 語以上の段落が 1 つもない（見出しと短い文だけ）
  assert.equal(PR.isProseDocument([prose(60, 8, 1), { type: "heading", letters: 20, words: 2, lines: 1 }]), false);
  // コードの中のコメント 1 段落だけ（文章の文字が半分未満）
  assert.equal(PR.isProseDocument([prose(100), code(400, 20)]), false);
  // コードの行が 4 割を超える
  assert.equal(PR.isProseDocument([prose(400, 40, 5), code(100, 6)]), false);
  assert.equal(PR.isProseDocument([]), false);
});

test("実際の判定の流れ: 段落に分けて判定し、翻訳する段落だけを整形する", () => {
  const text = [
    "RFC 2616                        HTTP/1.1                       June 1999",
    "",
    "",
    "1 Introduction",
    "",
    "1.1 Purpose",
    "",
    "   The Hypertext Transfer Protocol (HTTP) is an application-level",
    "   protocol for distributed, collaborative, hypermedia information",
    "   systems. HTTP has been in use by the World-Wide Web global",
    "   information initiative since 1990.",
    "",
    "       HTTP-Version   = \"HTTP\" \"/\" 1*DIGIT \".\" 1*DIGIT",
    "",
    "Fielding, et al.            Standards Track                    [Page 7]",
    ""
  ].join("\n");
  const chunks = plain(PR.findChunks(text));
  const types = chunks.map((c) => type(text.slice(c.start, c.end)));
  assert.deepEqual(types, ["furniture", "heading", "heading", "prose", "code", "furniture"]);
  assert.equal(PR.isProseDocument(chunks.map((c) => PR.classify(text.slice(c.start, c.end)))), true);
  const para = chunks[3];
  assert.equal(
    PR.unwrap(text.slice(para.start, para.end)),
    "The Hypertext Transfer Protocol (HTTP) is an application-level protocol for distributed, collaborative, hypermedia information systems. HTTP has been in use by the World-Wide Web global information initiative since 1990."
  );
});
