// 翻訳する文章かどうかの判定（翻訳先の言語＝日本語の文章・識別子・URL などを除外する）
(function (global) {
  "use strict";
  const SJT = (global.SJT = global.SJT || {});
  if (SJT.textFilter) return;

  // 一般的な略語だけを既定で除外する（特定分野の略語は設定ページの「翻訳しない語」で追加する）
  const DEFAULT_SKIP_TERMS = [
    "url", "id", "ok", "api", "faq", "html", "css", "json", "xml",
    "http", "https", "ssh", "gpg", "ai", "ui", "ux", "pc", "os", "npm",
    "db", "cli", "tls", "dns"
  ];

  const RE_HAS_LETTER = /\p{L}/u;
  const RE_LETTER = /\p{L}/gu;
  const RE_KANA = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/gu;
  const RE_HAN = /\p{Script=Han}/gu;
  const RE_COPYRIGHT = /^©\s*\d{4}/;
  const RE_URL = /^(?:https?:\/\/|www\.)\S+$/i;
  const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const RE_HANDLE = /^@[\w.-]+$/;
  const RE_ABBR_NUMBER = /^\d+(?:[.,]\d+)?[kmb]$/i;
  // 0x 付き、または「数字と a-f の両方を含む」7 文字以上の 16 進（defaced などの英単語は除外しない）
  const RE_HEX = /^(?:0x[0-9a-f]+|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64})$/i;

  function countMatches(re, text) {
    const m = text.match(re);
    return m ? m.length : 0;
  }

  function normalizeSpace(text) {
    return String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  }

  function baseLang(lang) {
    return String(lang || "").trim().toLowerCase().split(/[-_]/)[0];
  }

  function createContext({ skipTerms = [], pageLang = "", targetLang = "ja", pageLooksJapanese = false } = {}) {
    const terms = new Set(DEFAULT_SKIP_TERMS);
    for (const t of skipTerms) if (typeof t === "string" && t.trim()) terms.add(t.trim().toLowerCase());
    return {
      skipTerms: terms,
      pageLang: baseLang(pageLang),
      targetLang: baseLang(targetLang) || "ja",
      pageLooksJapanese: Boolean(pageLooksJapanese)
    };
  }

  // 日本語かどうか: 仮名が含まれ、仮名+漢字が他の文字以上なら日本語。
  // 漢字だけの短い語（設定・会社概要など）は要素/ページの lang とページ全体の仮名の多さで判断する
  function isJapanese(text, ctx, langHint) {
    const letters = countMatches(RE_LETTER, text);
    if (letters === 0) return false;
    const kana = countMatches(RE_KANA, text);
    const han = countMatches(RE_HAN, text);
    const other = letters - kana - han;
    if (kana > 0) return kana + han >= other;
    if (han === 0 || other > 0) return false;
    const lang = baseLang(langHint) || (ctx && ctx.pageLang) || "";
    if (lang === "zh") return false;
    if (lang === "ja") return true;
    return Boolean(ctx && ctx.pageLooksJapanese);
  }

  // 翻訳先の言語で書かれた文章か（v3.1 の翻訳先は日本語だけ。Phase 3 で言語ごとの判定を加える）
  function isTargetLanguage(text, ctx, langHint) {
    const target = (ctx && ctx.targetLang) || "ja";
    if (target === "ja") return isJapanese(text, ctx, langHint);
    return false;
  }

  // 仮名の割合からページが日本語中心かを推定する（漢字だけの語を中国語として訳すかの判断に使う）
  function looksJapanese(sample) {
    const letters = countMatches(RE_LETTER, sample);
    if (letters < 20) return false;
    return countMatches(RE_KANA, sample) / letters >= 0.08;
  }

  function shouldTranslateText(text, ctx, langHint) {
    const t = normalizeSpace(text);
    if (t.length < 2) return false;
    if (!RE_HAS_LETTER.test(t)) return false; // 文字（全言語）を含まないもの: 数字・記号だけ
    if (ctx && ctx.skipTerms.has(t.toLowerCase())) return false;
    if (isTargetLanguage(t, ctx, langHint)) return false;
    if (RE_COPYRIGHT.test(t) || RE_URL.test(t) || RE_EMAIL.test(t) || RE_HANDLE.test(t)) return false;
    if (RE_ABBR_NUMBER.test(t) || RE_HEX.test(t)) return false;

    // 空白を含まない 1 語の技術識別子（app_amd / say.c / ABC-123 / v22.8-rc1 / MessageSend 等）
    if (!/\s/.test(t)) {
      if (t.includes("_") && /^[A-Za-z0-9_.-]+$/.test(t)) return false;
      if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9]{1,6}$/.test(t)) return false;
      if (/^[A-Z][A-Z0-9]+-\d+$/.test(t)) return false;
      if (/^[A-Za-z0-9._-]*\d+\.\d+[A-Za-z0-9._-]*$/.test(t)) return false;
      if (/^[A-Za-z0-9]+$/.test(t) && /[a-z][A-Z]/.test(t)) return false;
    }
    return true;
  }

  SJT.textFilter = Object.freeze({
    DEFAULT_SKIP_TERMS,
    normalizeSpace,
    baseLang,
    createContext,
    isJapanese,
    isTargetLanguage,
    looksJapanese,
    shouldTranslateText
  });
})(globalThis);
