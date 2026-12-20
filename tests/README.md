# テスト・Lint・パッケージ検証

開発用のツールをまとめたフォルダです。ここにあるものは拡張機能（ストアに出す ZIP）には含めません。

| 種類 | 内容 | コマンド（このフォルダで実行） |
|---|---|---|
| 構文チェック | すべての `.js` / `.mjs` を `node --check` | `npm run check` |
| ESLint | `eslint.config.mjs`（リポジトリのルートを対象に実行） | `npm run lint` |
| ユニットテスト | `unit/*.test.js`（`node --test`。拡張機能のファイルを `vm` で読み込む） | `npm run test:unit` |
| パッケージ検証 | `../scripts/package.mjs --check`（同梱ファイル・manifest・権限・リモートコードの検査） | `npm run package:check` |
| 上の 4 つをまとめて | | `npm test` |
| E2E テスト | 実際の Chrome（ヘッドレス）に拡張機能を読み込み、モックの AI・API で確認 | `npm run test:e2e` |
| ストア提出用 ZIP | `../dist/simple-jp-translator-v<version>.zip` を作る | `npm run package` |

## 必要なもの

- Node.js 22.12 以上（puppeteer-core 26 の要件）
- Google Chrome（E2E テストのみ。拡張機能を読み込めるバージョン）

```sh
cd tests
npm ci
npm test
npm run test:e2e
```

E2E テストで特定のシナリオだけ実行する場合は、シナリオ名を引数に付けます。

```sh
node e2e/run.js promptAi bilingualUx
```

## ユニットテスト（`unit/`）

拡張機能のファイルはビルドしない classic script（IIFE）なので、`helpers.js` の `load()` でテストごとに独立したグローバル（`vm` のコンテキスト）に読み込みます。`chrome.*`・`fetch`・`LanguageModel` などはスタブに置き換えます。

| ファイル | 主な確認内容（設計書 8.2） |
|---|---|
| `text-filter.test.js` | 各文字体系の判定、日本語（仮名・漢字だけの語と `lang`）、16 進数の誤検出防止、識別子・URL、除外語、`isTargetLanguage` |
| `markup.test.js` | `serialize`（短い形式・XML 形式）、`parse`、`unescapeXml`、`validatePair`（入れ子・重複・欠落・空・`x` の中身）、`splitForLength`（サロゲートペア・タグの外側）、`joinParts` |
| `settings.test.js` | `sanitize`（エンジン値の読み替え・不正なモデル・上限）、`normalizeHost`（IDN・IPv6・末尾ドット・ポート）、`isHostBlocked`、除外リストの解析、通信権限のオリジンと manifest の一致 |
| `provider-registry.test.js` | 実行計画（自動 × スタイル × 内蔵AI の状態 × 除外サイト × 同意・通信の許可）、登録時の契約の検証 |
| `gemini.test.js` | 思考設定の候補（2.5 Pro の判定順）、番号での突き合わせ（型強制の罠・重複・範囲外）、思考パートの除外、異常長、出力上限、欠けた要素の再要求と二分割 |
| `builtin-prompt.test.js` | `clone()` と `destroy()` の保証（失敗時も）、`responseConstraint` 非対応時の切り替え、`QuotaExceededError` の二分割、異常長の破棄、利用できない環境のエラー |
| `prose.test.js` | 文章の `<pre>`（古い RFC・プレーンテキスト）: 空行での段落分けと分けられない位置、段落の判定（文章・見出し・ページのヘッダー/フッター・目次・コード・ABNF・HTTP の例・URL やメールアドレスの行・文の切れ端・用語の定義）、折り返しの結合（箇条書き・定義・引用・行末のハイフン）、改ページの続きの判定、`<pre>` 全体が文章中心かの判定 |

## E2E テスト（`e2e/`）

### 環境変数

| 変数 | 既定値 | 内容 |
|---|---|---|
| `SJT_CHROME` | OS ごとの標準インストール先 | Chrome の実行ファイル |
| `SJT_CHROME_ARGS` | なし | 追加の Chrome 起動オプション（空白区切り。CI では `--no-sandbox`） |
| `SJT_REPO` | このフォルダの 1 つ上 | 読み込む拡張機能のフォルダ |
| `SJT_OUT_DIR` | `<OS の一時フォルダ>/sjt-e2e` | テスト用のコピーとスクリーンショットの出力先 |
| `SJT_DEBUG` | なし | 設定すると service worker とページのコンソール出力を表示 |
| `SJT_VERBOSE` | なし | 設定すると、成功した確認の値も表示（確認が空振りしていないかを見る） |
| `SJT_SHOT` | なし | 設定すると対訳表示のスクリーンショットを保存 |

### しくみ

1. モックサーバーを起動します。サーバーは `fixtures/` のページを配信し、Gemini と DeepL の応答を返します。英字をひらがなに置き換えた「訳」を返し、番号付きタグはそのまま残します。
2. 拡張機能を `SJT_OUT_DIR/ext-test` にコピーし、次の点だけを書き換えます。リポジトリ内のファイルは変更しません。
   - API の送信先をモックサーバーに変更
   - `host_permissions` に `http://127.0.0.1/*` を追加（本番は `optional_host_permissions` で同意時に求める）
   - テストを短くするため、自動翻訳の上限（`autoCharsPerRun`）を 4000 に変更
3. puppeteer-core で Chrome を起動し、service worker やページを操作して結果を確かめます。
4. Chrome 内蔵 AI（`Translator`・`LanguageModel`・`LanguageDetector`）は、翻訳を実行する service worker の中でスタブに置き換えます。モデルのダウンロードの進み具合は、ポップアップの中の `Translator` を置き換えて模擬します。通信の許可（`chrome.permissions`）も必要なシナリオでだけ置き換えます。

### シナリオ

| 名前 | 主な確認内容 |
|---|---|
| `replaceGemini` | 置換モードの翻訳と復元（HTML が完全に元どおりになるか）、インラインタグ、`<code>`、Shadow DOM、フォーム要素 |
| `bilingual` | 対訳モードの表示位置と復元 |
| `dynamic` | ページの変化の追従、サイト側の書き換えへの対応 |
| `staleAndRace` | 翻訳中の復元・連打・中止で古い結果が混ざらないか |
| `cacheAndUsage` | キャッシュと利用量の記録 |
| `consentAndBlock` | 外部送信の同意と、送信しないサイト |
| `deepl` | DeepL の XML タグ処理 |
| `budget` | 自動翻訳の上限による停止 |
| `circuitBreaker` | 連続失敗による自動停止 |
| `lazy` | 画面から遠い部分の遅延翻訳 |
| `autoEngine` | 「自動」エンジンでの内蔵AI と外部 API の使い分け |
| `shortcutToggle` | ショートカットでの翻訳と復元の切り替え |
| `migration` | 旧バージョンの設定の移行 |
| `contentStorageBlocked` | ページ側のスクリプトから APIキーを読めないこと |
| `popup` | ポップアップの表示（操作だけ・APIキーの欄がない）、エンジンの保存で他の設定を上書きしない、設定ページへのリンク、URL 別の案内、保存失敗時の中断（CR-06）、準備中の中止（CR-12）、別操作の完了の反映（CR-17） |
| `iframe` | iframe 内の翻訳 |
| `geminiEdgeCases` | Gemini の `MAX_TOKENS` 分割、`SAFETY` 切り分け、思考設定 400 フォールバック、非思考 400 即時中断、`2.5-pro` 予算、異常長訳文の破棄 |
| `httpAndLongText` | 429 `Retry-After` の再試行・中断、単一長文の文境界分割と復元 |
| `filterAndForms` | `role="textbox"` 除外、明示 `value` 付き選択肢・`optgroup` のラベル置換、言語判定・カスタム除外語、キャッシュ全削除 |
| `v301Regressions` | `CR-01`〜`CR-16` の回帰検証（インライン禁止文字非送信、日次/並列予約と同意取消再送防止、キャッシュ期限・競合、構造検証） |
| `optionsPage` | 設定ページ: 選択肢、キーの読み込み、入力だけで保存、不正なモデル名・空の上限・無効な除外サイト、他のページでの変更の反映 |
| `promptAi` | Prompt API: リンクを含む段落の翻訳とタグの並べ替え、`clone`/`destroy`、構造化出力、`QuotaExceededError` の分割、異常長の破棄、キャッシュの再利用、シークレットで保存しない、スタイル指定時の優先 |
| `modelDownloadUi` | ポップアップの「翻訳する」でのモデル取得（進み具合 42% → 完了 → 自動で翻訳）、取得中の中止 |
| `envCheckAndFallback` | 内蔵AI が使えない環境の環境カードと APIキー設定への誘導、Translator API → Prompt API → 同意済み Gemini のフォールバックと送信の明示 |
| `optionalPermissions` | manifest の `optional_host_permissions`、通信の許可がないときの停止（service worker でも確認）、同意時にそのエンジンの送信先だけ求める、拒否時は同意を保存しない、ポップアップが閉じた後の同意の保存、取り消し時の返却 |
| `bilingualUx` | 訳を隠す / 表示（再翻訳なし・Shadow DOM も）、字間・大文字の非継承、カードの見た目、`flex-wrap: nowrap` と縦並び flex の中での配置 |
| `prosePre` | 文章の `<pre>`（`fixtures/prose.html`: rfc-editor 形式の `pre.newpage` のページ、`prose-long.html`: `.txt` の表示）: 段落・見出しの翻訳と訳文の位置・字下げ、改ページで分かれた段落の結合、図の多いページ、コード・ABNF・ヘッダー/フッターを送らない、コードの `<pre>`（`<code>` 入り・`lang-*`・`.highlight` の中・コードが中心）を変更しない、置換モード（原文を空にしてリンク先の要素は残す）、長い `<pre>` の段落ごとの遅延翻訳、両モードと遅延翻訳の復元（分けたテキストノードの結合を含めて HTML が完全に元どおり） |

### 対象外

次の点はテストしていません（設計書の付録の実機受入チェックリストで確認します）。

- 実際の Chrome 内蔵 AI のモデル（ダウンロード・翻訳の品質・端末の性能）
- 実際の API との通信
- タイムアウトとネットワーク切断例外のリトライ
- 実在のサイトでの動作
