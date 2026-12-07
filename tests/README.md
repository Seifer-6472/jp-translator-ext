# E2E テスト

実際の Chrome（ヘッドレス）に拡張機能を読み込んで、REVIEW.md の各項目の修正を確認します。Gemini API と DeepL API はローカルのモックサーバーに置き換えるので、APIキーもネットワークも不要です。

## 必要なもの

- Node.js 18 以上
- Google Chrome（拡張機能を読み込めるバージョン）

## 実行方法

```sh
cd tests
npm install
npm run test:e2e
```

特定のシナリオだけ実行する場合は、シナリオ名を引数に付けます。

```sh
node e2e/run.js replaceGemini dynamic
```

## 環境変数

| 変数 | 既定値 | 内容 |
|---|---|---|
| `SJT_CHROME` | OS ごとの標準インストール先 | Chrome の実行ファイル |
| `SJT_REPO` | このフォルダの 1 つ上 | 読み込む拡張機能のフォルダ |
| `SJT_OUT_DIR` | `<OS の一時フォルダ>/sjt-e2e` | テスト用のコピーとスクリーンショットの出力先 |
| `SJT_DEBUG` | なし | 設定すると service worker とページのコンソール出力を表示 |
| `SJT_SHOT` | なし | 設定すると対訳表示のスクリーンショットを保存 |

## しくみ

1. モックサーバーを起動します。サーバーは `fixtures/` のページを配信し、Gemini と DeepL の応答を返します。英字をひらがなに置き換えた「訳」を返し、番号付きタグはそのまま残します。
2. 拡張機能を `SJT_OUT_DIR/ext-test` にコピーし、次の点だけを書き換えます。リポジトリ内のファイルは変更しません。
   - API の送信先をモックサーバーに変更
   - `host_permissions` に `http://127.0.0.1/*` を追加
   - テストを短くするため、自動翻訳の上限（`autoCharsPerRun`）を 4000 に変更
3. puppeteer-core で Chrome を起動し、service worker やページを操作して結果を確認します。

## シナリオ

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
| `popup` | ポップアップの表示と操作、URL 別の案内判定 |
| `iframe` | iframe 内の翻訳 |
| `geminiEdgeCases` | Gemini の `MAX_TOKENS` 分割、`SAFETY` 切り分け、思考設定 400 フォールバック、非思考 400 即時中断、`2.5-pro` 予算、異常長訳文の破棄 |
| `httpAndLongText` | 429 `Retry-After` の再試行・中断、単一長文の文境界分割と復元 |
| `filterAndForms` | `role="textbox"` 除外、明示 `value` 付き選択肢・`optgroup` のラベル置換、言語判定・カスタム除外語、キャッシュ全削除 |
| `v301Regressions` | `CR-01`〜`CR-16` の回帰検証（インライン禁止文字非送信、日次/並列予約と同意取消再送防止、キャッシュ期限・競合、構造検証） |

## 対象外

次の点はテストしていません。

- 実際の API との通信
- タイムアウトとネットワーク切断例外のリトライ
- 実在のサイトでの動作
