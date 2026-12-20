# Simple JP Translator (`jp-translator-ext`)

Web ページを原文と日本語の対訳（並記）で読める Chrome 拡張機能です（Manifest V3 / `v3.1.0`）。
既定では **Chrome 内蔵 AI（Translator API・Prompt API / Gemini Nano）** を使い、APIキー不要・無料で、ページの文章を端末の外に送らずに翻訳します。
より高い精度が必要なときや内蔵 AI が使えない環境では、自分の APIキーで **Gemini API / DeepL API** も使えます（任意）。

---

## 主な特徴

- **APIキー不要の Chrome 内蔵 AI（既定）**
  - **Translator API**: 端末内で高速に翻訳します（Chrome 138 以降）。
  - **Prompt API（Gemini Nano）**: 置換モードでリンクや強調を含む段落を、タグの位置を保ったまま自然な語順で訳します。翻訳スタイル・追加指示を指定したときも使います。
  - 初回だけ言語モデルのダウンロードが必要です。ポップアップの「翻訳する」で、進み具合を表示しながら取得してから翻訳します（中止もできます）。
  - 使えない環境では、ポップアップの環境カードが原因（Chrome のバージョン・言語の組み合わせ・端末の対応など）と代わりの方法（Gemini APIキーの設定など）を案内します。
- **任意の外部 API（BYOK）**
  - **Gemini API**: 5 種類の翻訳スタイル＋追加指示（最大 500 文字）。モデル別の思考（推論）の最小化、番号付き出力・分割リカバリ、トークン内訳の表示。
  - **DeepL API**: キー末尾（`:fx`）で Free / Pro の送信先を自動判別。XML タグ処理と課金文字数の表示。
  - 「自動」では内蔵 AI を優先し、内蔵 AI で訳せなかった部分だけを、同意と通信の許可がそろった Gemini / DeepL に送ります（送った場合は結果に表示します）。
- **読みやすい対訳表示**
  - **対訳モード（既定）**: 原文の下に日本語訳を表示します。見た目は「標準・控えめ・カード」から選べます。サイトの字間・大文字表示などは引き継ぎません。
  - **訳を隠す / 訳を表示**: 再翻訳せずに訳文だけを一時的に隠せます（ポップアップのボタン・ショートカット。開いた Shadow DOM 内も対象）。
  - **置換モード**: インラインのリンク・強調・`<code>` を番号付きタグで保護し、日本語の語順に合わせて並べ替えて置き換えます。
  - **整形済みテキストの文書**: 古い形式の RFC（rfc-editor.org・datatracker の HTML 版）や `.txt` のように本文が `<pre>` にある文書も、空行で段落に分けて段落ごとに訳します。折り返しの改行をつなげて訳し、改ページで分かれた段落は 1 つにまとめます。ページのヘッダー・フッター・目次・図・コード・ABNF は訳しません。
- **セキュリティ・プライバシー**
  - **オンデマンド注入**: `activeTab` + `scripting` で、操作したタブ（権限のあるフレームと開いた Shadow DOM）にだけスクリプトを読み込みます。
  - **インストール時に外部通信の権限を求めない**: Gemini / DeepL の送信先は `optional_host_permissions` で、送信に同意したときにそのエンジンの分だけ Chrome に許可を求めます。同意を取り消すと返却します。
  - **APIキーの隔離**: キーは service worker だけが扱い、`chrome.storage.local` へのアクセスを拡張機能自身（`TRUSTED_CONTEXTS`）に限定します。
  - **送信の制限**: 外部APIに送信しないサイト（IDN・IPv6・サブドメイン対応）、1 日の送信上限、自動翻訳の上限、連続失敗での停止。送信の直前に毎回、同意・通信の許可・キー・除外サイトを確認します。
  - **編集中の内容を守る**: `contenteditable` や入力欄は翻訳・送信しません。`<option>` やボタンの送信値も変えません。
- **費用と待ち時間の節約**
  - 画面の近くから先に翻訳し、遠い部分はスクロールで近づいたときに翻訳します。最初のバッチを小さくして、最初の訳が出るまでの時間を縮めます。
  - IndexedDB の翻訳キャッシュ（Gemini / DeepL / 内蔵 AI・文脈重視。SHA-256 キーで原文は保存しない・最大 30 日・シークレットウィンドウでは保存しない）。

---

## 動作要件

- **ブラウザ**: Google Chrome 121 以降（`minimum_chrome_version: "121"`）
  - Chrome 内蔵 AI（Translator API）は **Chrome 138 以降**のデスクトップ版で使えます。Prompt API（Gemini Nano）は端末の性能などの条件を満たす場合に使えます。
  - 内蔵 AI が使えない環境でも、Gemini / DeepL の APIキーを設定すれば翻訳できます。
- **ビルド**: 不要（ビルドツール・実行時の依存ライブラリなしの Pure JavaScript）
- **APIキー（任意）**
  - **Gemini API**: Google AI Studio で取得した APIキー（`AIza...`）
  - **DeepL API**: DeepL API Free（末尾 `:fx`）または Pro の認証キー

---

## セットアップ（開発版の読み込み）

1. リポジトリを取得します。
   ```bash
   git clone https://github.com/Seifer-6472/jp-translator-ext.git
   ```
2. Chrome で `chrome://extensions/` を開き、右上の「**デベロッパー モード**」を ON にします。
3. 「**パッケージ化されていない拡張機能を読み込む**」で、`manifest.json` のあるリポジトリのルートフォルダを選びます。
4. 拡張機能メニュー（パズルのアイコン）から **Simple JP Translator** をツールバーに固定すると便利です。

---

## 使い方

### ポップアップ（ツールバーのボタン）

1. 翻訳したいページ（`http://` / `https://`、または許可済みの `file://`）を開き、ツールバーのボタンを押します（ショートカット `Alt+Shift+K` でも翻訳・原文に戻すを切り替えられます）。
2. 必要なら **表示モード**（対訳 / 置換）と **翻訳エンジン**（自動 / Chrome内蔵AI / Gemini / DeepL）を選び、「**翻訳する**」を押します。
   - 内蔵 AI の言語モデルが未取得なら、ダウンロードしてから翻訳します（進み具合を表示。「中止」で取り消せます）。
   - 初めて Gemini / DeepL に送るときは、送信内容の説明を表示します。「**同意して翻訳**」を押すと、Chrome がその API への通信の許可を確認してから翻訳します。
   - 翻訳中は「翻訳する」が「**中止**」に変わります。完了すると、使ったエンジン・翻訳した箇所の数・API の利用量・キャッシュの再利用件数を表示します。
3. 対訳モードでは「**訳を隠す / 訳を表示**」で訳文の表示を切り替えられます。
4. 「**原文に戻す**」でページを元に戻し、自動翻訳も止めます。

環境カードには、内蔵 AI の準備状況（準備完了・取得が必要・使えない理由）と、必要な操作（Gemini Nano の取得・APIキーの設定・このサイトを外部APIに送信しない）を表示します。

### 設定ページ

ポップアップの「設定（APIキー・詳細）」、または `chrome://extensions/` の「詳細」→「拡張機能のオプション」から開きます。変更は自動で保存されます。

| 区分 | 項目 | 説明 |
| :--- | :--- | :--- |
| 翻訳 | 表示モード / 対訳の見た目 | 対訳（既定）・置換 / 標準・控えめ・カード |
| 翻訳 | 翻訳エンジン | 自動（既定）・Chrome内蔵AI・Gemini API・DeepL API |
| 翻訳 | 元の言語 | 自動判別（既定）・英語・中国語・韓国語・フランス語・ドイツ語・スペイン語・ロシア語 |
| 翻訳 | 翻訳スタイル / 追加指示 | 標準・IT技術文書・です・ます調・カジュアル・原文重視 / 自由入力（最大 500 文字）。内蔵 AI（文脈重視）と Gemini で反映 |
| Chrome内蔵AI | 状態 / Gemini Nano を取得 | 翻訳・文脈重視・言語判定の準備状況と、Gemini Nano のダウンロード |
| 外部API | Gemini APIキー・モデル / DeepL APIキー | キーはこの端末の Chrome にだけ保存。エンジンごとに「同意して通信を許可」「同意を取り消す」 |
| 動作 | ページの変化を自動で翻訳 / 遅延翻訳 / 翻訳キャッシュ | モーダル・追加読み込み・選択肢への追従、スクロールに合わせた翻訳、訳文の再利用 |
| 送信の制限 | 1 日の送信上限 / 外部APIに送信しないサイト / 翻訳しない語 | 既定 200,000 文字（0 で無制限・非推奨）/ 1 行に 1 サイト（サブドメインも対象）/ 完全一致の短い語 |
| 利用状況 | 今日・今月の利用量 / 翻訳キャッシュをクリア | 外部 API の送信量・トークン数・課金文字数と、内蔵 AI で処理した文字数 |

### キーボードショートカット

| 操作 | 既定のキー |
| :--- | :--- |
| このページを翻訳する / 原文に戻す | `Alt+Shift+K` |
| 対訳の訳文を隠す / 表示する | 未設定（`chrome://extensions/shortcuts` で割り当て） |

---

## ディレクトリ構成

```text
jp-translator-ext/
├── manifest.json              # Manifest V3 / v3.1.0（optional_host_permissions・_locales・options_ui）
├── background.js              # service worker（メッセージ検証・プロバイダー呼び出し・権限確認・ショートカット）
├── popup.html / popup.js      # ポップアップ（翻訳・中止・原文に戻す・訳の表示切り替え・モデル取得・同意・環境カード）
├── options.html / options.js  # 設定ページ（APIキー・詳細設定・利用状況）
├── _locales/{ja,en}/          # 拡張機能の名前・説明・ショートカット名（日本語・英語）
├── icons/                     # アイコン（16 / 32 / 48 / 128 px）
├── src/
│   ├── shared/
│   │   ├── config.js          # 定数・既定値・プロバイダー定義・上限・送信先
│   │   ├── settings.js        # 設定の検証・ホスト名の正規化・通信権限（optional_host_permissions）
│   │   ├── tab-flow.js        # オンデマンド注入・セッション構築・フレーム集約・訳の表示切り替え
│   │   └── llm-codec.js       # LLM 共通の入出力（番号付き JSON・指示文・異常長の判定）
│   ├── ui/
│   │   ├── common.js          # ポップアップと設定ページの共通処理（設定フォーム・モデル取得・同意・環境の説明）
│   │   └── ui.css             # 共通スタイル（ライト / ダーク）
│   ├── background/
│   │   ├── capabilities.js    # 環境診断（GET_CAPABILITIES）と実行計画（PLAN_PROVIDERS）
│   │   ├── cache.js           # IndexedDB キャッシュ（SHA-256 キー・固定 TTL・容量上限）
│   │   ├── http.js            # タイムアウト・リトライ・Retry-After・送信前ゲート
│   │   ├── usage.js           # 日次・月次の利用量・直列予約・タブ共通の自動翻訳予算
│   │   └── providers/
│   │       ├── registry.js            # プロバイダーの登録と実行計画（段の並び）
│   │       ├── builtin-translator.js  # Chrome Translator API + LanguageDetector
│   │       ├── builtin-prompt.js      # Chrome Prompt API（Gemini Nano）
│   │       ├── gemini.js              # Gemini API
│   │       └── deepl.js               # DeepL API
│   └── content/
│       ├── text-filter.js     # 翻訳対象の判定（翻訳先の言語・識別子・URL などを除外）
│       ├── prose.js           # 整形済みテキスト（<pre>）の段落分け・文章判定・折り返し結合
│       ├── dom-collect.js     # DOM の走査・インラインの収集・Shadow DOM・フォーム
│       ├── markup.js          # 番号付きタグの直列化・解析・構造の検証・長文の分割
│       ├── dom-apply.js       # 適用前の検証・並べ替え・対訳の挿入と表示切り替え・復元
│       ├── engines.js         # service worker のプロバイダーを呼ぶ薄いクライアント
│       ├── pipeline.js        # 段ごとのバッチ・並列実行・次の段へのフォールバック
│       ├── watch.js           # MutationObserver・IntersectionObserver・select の監視
│       └── main.js            # content script の状態・世代管理・キュー・状態の配信
├── docs/
│   ├── .nojekyll              # GitHub Pages 静的配信用
│   └── privacy.html           # 公開プライバシーポリシー（日本語・英語。GitHub Pages）
├── notes/
│   ├── store-listing.md       # Chrome ウェブストアの掲載文・審査用の説明（日本語・英語）
│   └── translation-test-sites.md  # 手動チェック用の英語サイト一覧
├── scripts/
│   ├── package.mjs            # ストア提出用 ZIP の作成と検証（許可リスト方式）
│   └── check-syntax.mjs       # 全 .js / .mjs の構文チェック
├── tests/                     # 開発用（拡張機能には含めない）
│   ├── package.json           # E2E・ユニットテスト・ESLint の依存とスクリプト
│   ├── eslint.config.mjs      # ESLint の設定
│   ├── unit/                  # node --test のユニットテスト
│   └── e2e/                   # 実 Chrome + モックの E2E テスト（27 シナリオ）
├── .github/workflows/ci.yml   # CI（構文・ESLint・ユニット・パッケージ検証・E2E）
├── PRIVACY.md                 # プライバシーとデータの取り扱い
└── LICENSE                    # MIT ライセンス
```

### 処理の流れ

```mermaid
flowchart LR
    Popup["popup / options\n(操作・設定・モデル取得・同意)"]
    Shortcut["chrome.commands\n(Alt+Shift+K など)"]
    Flow["tab-flow.js\n(オンデマンド注入・集約)"]
    Content["src/content/*\n(収集・タグ保護・段ごとのバッチ・適用/復元)"]
    BG["background.js + src/background/*\n(service worker・検証・予約/予算・計画)"]
    Providers["providers/*\nTranslator / Prompt API / Gemini / DeepL"]
    Storage[("chrome.storage\n設定・キー・利用量")]
    IDB[("IndexedDB\n翻訳キャッシュ")]

    Popup -->|設定| Storage
    Popup -->|モデルのダウンロード（クリック時）| Providers
    Popup --> Flow
    Shortcut --> Flow
    Flow -->|scripting.executeScript| Content
    Content -->|PLAN_PROVIDERS / TRANSLATE_BATCH| BG
    BG --> Providers
    BG <--> Storage
    BG <--> IDB
```

内蔵 AI を含むすべての翻訳は service worker のプロバイダーで実行します。言語モデルのダウンロードだけは、ユーザーの操作が必要なため、ポップアップか設定ページのクリックで始めます（設計書 ADR-01）。

---

## 権限とプライバシー

詳しくは [PRIVACY.md](PRIVACY.md)（公開版: https://seifer-6472.github.io/jp-translator-ext/privacy.html ）を参照してください。

- **`activeTab` / `scripting`**: 操作したタブのフレームにだけ、翻訳用のスクリプトを一時的に読み込みます。
- **`storage`**: 設定・APIキー（拡張機能自身からだけ読める）・利用量を保存します。
- **`optional_host_permissions`**: `generativelanguage.googleapis.com`・`api-free.deepl.com`・`api.deepl.com`。インストール時には求めず、送信に同意したときにそのエンジンの分だけ求めます。

---

## 開発: テスト・Lint・パッケージ

Node.js 22.12 以上と Google Chrome が必要です。開発用の依存はすべて `tests/` にあります（拡張機能そのものには依存ライブラリがありません）。

```bash
cd tests
npm ci
npm test            # 構文チェック・ESLint・ユニットテスト・ストア用パッケージの検証
npm run test:e2e    # 実 Chrome + モックの E2E（APIキー・ネットワーク接続は不要）
npm run package     # dist/simple-jp-translator-v<version>.zip を作る
```

詳しくは [tests/README.md](tests/README.md) を参照してください。

---

## トラブルシューティング・制限事項

- **翻訳できないページがある**
  - `chrome://`、Chrome ウェブストア、ブラウザ内蔵の PDF ビューアには、Chrome の仕様でスクリプトを読み込めません。
  - ローカルファイル（`file://`）は、`chrome://extensions/` の「詳細」で「**ファイルの URL へのアクセスを許可する**」を ON にしてください。
  - 閉じた Shadow DOM や、アクセス権のないクロスオリジンの `iframe` は対象外です。
- **Chrome 内蔵 AI が使えない**
  - ポップアップの環境カードに理由を表示します（Chrome 138 未満、管理者のポリシーによる無効化、言語の組み合わせが未対応など）。
  - 言語モデルのダウンロードにはクリック操作が必要です。ショートカットで未取得のときは、ツールバーのボタンに「DL」と表示されるので、ポップアップの「翻訳する」から取得してください。
- **一部が翻訳されない**
  - `<code>`・コードの `<pre>`（`<code>` を含むもの、`lang-*`・`highlight` などコード用の class が付いたもの、中身がコード中心のもの）・`<svg>`・`translate="no"` / `.notranslate`・編集可能な領域・URL・メールアドレス・識別子・非表示の要素は、仕様で翻訳しません。
  - 整形済みテキストの文書（古い RFC など）は段落ごとに文章かどうかを判定するため、表や図の中の文、名前だけの短い箇条書きは訳しません。置換モードでは段落の中のリンクの文字も訳文に置き換わります（リンク先の要素は残るので、ページ内リンクは動きます）。
- **対訳の位置**
  - 横並びの flex / grid の中では、訳文をブロックの直後か内部に置いてレイアウトを保ちます。横並びの flex の中にさらに横並びの flex がある場合は、訳文が横に並ぶことがあります。

---

## ライセンス

MIT License — 詳細は [LICENSE](LICENSE) を参照してください（Copyright (c) 2026 Seifer）。
