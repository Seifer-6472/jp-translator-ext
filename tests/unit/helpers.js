// ユニットテスト共通: 拡張機能の classic script（IIFE）を、テストごとに独立したグローバル（vm のコンテキスト）で読み込む
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const REPO = path.resolve(__dirname, "..", "..");

// テストの終了を待たせないよう、タイマーは unref する（内蔵AI の解放タイマー 60 秒など）
function unrefTimer(fn, ms, ...args) {
  const t = setTimeout(fn, ms, ...args);
  if (t && typeof t.unref === "function") t.unref();
  return t;
}

// files: リポジトリからの相対パス（読み込む順）/ globals: 追加のグローバル（chrome のスタブなど）
function load(files, globals = {}) {
  const sandbox = {
    console,
    URL,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    DOMException,
    EventTarget,
    Event,
    structuredClone,
    queueMicrotask,
    setTimeout: unrefTimer,
    clearTimeout,
    ...globals
  };
  const ctx = vm.createContext(sandbox);
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(REPO, file), "utf8"), ctx, { filename: file });
  }
  return ctx;
}

// vm の中で作られた配列・オブジェクトは別の realm のものなので、比較する前に普通の値にする
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function domError(name, message = name) {
  return new DOMException(message, name);
}

module.exports = { REPO, load, plain, domError };
