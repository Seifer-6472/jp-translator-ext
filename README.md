# Simple JP Translator (`jp-translator-ext`)

Web ページを高速・低コスト・安全に日本語へ翻訳する Chrome 拡張機能（Manifest V3 / `v3.0.1`）です。  
**Chrome 内蔵 Translator API / Google Gemini API / DeepL API** の 3 種類の翻訳エンジンに対応し、レイアウトを崩しにくい「ハイブリッド対訳モード」、インラインタグを保った置換翻訳、モーダルやスクロールへの自動追従、厳格なプライバシー保護（オンデマンド注入・API キー隔離・送信同意・除外サイト・上限ガード）を備えています。

---

## 主な特徴

- **3 つの翻訳エンジンに対応（自動フォールバック可）**
  - **Chrome 内蔵 AI（Translator / LanguageDetector API）**: API キー不要・端末内完結で外部へ文章を送信せず翻訳（Chrome 138 以降対応）
  - **Google Gemini API**: 5 種類の翻訳スタイル＋追加指示（最大 500 文字）に対応。モデル別の思考（推論）最小化、インライン番号付き出力・エラー時並列分割リカバリ、トークン内訳表示を実装
  - **DeepL API**: API キー末尾（`:fx`）から Free / Pro エンドポイントを自動判別。XML タグ処理（`<c>` 保護）と課金文字数（`billed_characters`）表示に対応
- **2 つの表示モード**
  - **対訳モード（既定・ハイブリッド対訳）**: 本文は原文の近くへ青い左線付きで日本語訳を追加表示（ライト／ダーク両対応、Flex / Grid 配置調整）し、ヘッダー・ナビゲーション・ボタン等の UI 領域はレイアウト非破壊のため置換（ホバー時 `title` で原文確認可）
  - **置換モード**: インラインリンク・強調・`<code>` を番号付きタグで保護し、日本語の語順に合わせた並べ替えにも対応しつつページを直接日本語化（置換したブロックへ `lang="ja"` を付与）
- **セキュリティ・プライバシー保護**
  - **オンデマンド注入**: 全サイト常時注入を行わず、`activeTab` + `scripting` により操作したタブの権限あるフレームと開いた Shadow DOM のみにスクリプトを読み込み
  - **API キーの完全隔離**: キーは Service Worker（`background.js`）のみが扱い、`chrome.storage.local` へのアクセスも拡張機能ページと Service Worker（`TRUSTED_CONTEXTS`）に限定
  - **送信同意とサイト除外**: 外部エンジン（Gemini / DeepL）は初回送信前の同意が必要。除外サイト登録（日本語ドメイン IDN・IPv6・サブドメイン対応）と Service Worker 側での二重検証を実施
  - **編集保護・フォーム送信値維持**: `contenteditable` や `role="textbox"` 等は収集・変更対象外。`<option>` は `label` 属性で表示のみ変更して送信値を維持し、`name` 付き `<input type="submit">` の値も保護
- **コスト最適化・動的追従・IndexedDB キャッシュ**
  - **画面内優先＋遅延翻訳**: 画面近くから優先翻訳し、画面から遠い部分は `IntersectionObserver` でスクロール接近時に翻訳
  - **自動翻訳の上限とサーキットブレーカー**: タブ共通の 1 分間（30,000 文字）・1 回あたり（150,000 文字）上限、1 日あたり送信上限（既定 200,000 文字）、連続失敗停止を装備
  - **`<select>` オンデマンド翻訳**: 選択中オプションのみ先行翻訳し、ドロップダウン操作時に残りを追加翻訳（動的追加選択肢にも対応）
  - **IndexedDB キャッシュ**: Gemini / DeepL の訳文を SHA-256 キー（原文非保存）・固定 TTL 30 日・合計約 8MB 上限で保存（シークレットウィンドウでは新規保存しない）
- **キーボードショートカット・一括中止／復元**
  - `Alt+Shift+K` で翻訳と原文復元をトグル可能。実行中の中止、部分失敗時の復元、ポップアップ再オープン時の進捗・状態同期にも対応

---

## 動作要件

- **ブラウザ**: Google Chrome 121 以降（Manifest V3 対応 / `minimum_chrome_version: "121"`）
  - ※ Chrome 内蔵 Translator API の利用には **Chrome 138 以降** の対応環境が必要です（非対応環境では同意済みの Gemini / DeepL を使用）。
- **ビルド環境**: 不要（外部依存ライブラリなし・Pure JavaScript 構成）
- **API キー（外部エンジンを使う場合）**:
  - **Chrome 内蔵 AI**: 不要
  - **Gemini API**: Google AI Studio 等で取得した Gemini API キー（`AIza...`）
  - **DeepL API**: DeepL API Free（末尾 `:fx`）または DeepL API Pro の認証キー

---

## セットアップ手順

ビルド工程は不要です。リポジトリを取得してブラウザに読み込むだけで利用できます。

1. **リポジトリを取得する**
   ```bash
   git clone https://github.com/Seifer-6472/jp-translator-ext.git
   cd jp-translator-ext
   ```
   （または ZIP でダウンロードして任意のフォルダに展開します）

2. **Chrome の拡張機能管理画面を開く**
   - ブラウザのアドレスバーに `chrome://extensions/` を入力して開きます。

3. **デベロッパー モードを有効化する**
   - 画面右上の「**デベロッパー モード**」トグルを ON にします。

4. **拡張機能を読み込む**
   - 左上の「**パッケージ化されていない拡張機能を読み込む**」をクリックし、`manifest.json` が含まれる本リポジトリのルートフォルダを選択します。

5. **ツールバーにピン留めする**
   - 拡張機能メニュー（パズルアイコン）から **Simple JP Translator** をツールバーに固定すると便利です。
   - ※ オンデマンド注入方式のため、インストール前から開いていた Web ページでも通常は再読み込み不要で翻訳できます。

---

## 使い方

### 基本操作

1. 翻訳したい Web ページ（`http://` / `https://`、または許可済みの `file://`）を開きます。
2. ツールバーの **Simple JP Translator** アイコンをクリックするか、ショートカット **`Alt+Shift+K`** を押します。
3. ポップアップから **表示モード**・**翻訳エンジン**・オプションを選択し、「**翻訳する**」をクリックします。
   - 初回に Gemini / DeepL を使う場合は「外部送信への確認パネル」が表示されるので、内容を確認して「**同意して翻訳**」をクリックします。
   - 処理中は「翻訳する」ボタンが「**中止**」に切り替わり、途中で中断できます。
   - 完了すると使用エンジン、翻訳箇所数、API コール数・トークン内訳／DeepL 課金文字数、キャッシュ再利用件数が表示されます。
4. 原文に戻したい場合は「**原文に戻す**」をクリック（または再度 `Alt+Shift+K`）します。動的監視も停止し、挿入要素・属性・語順を元へ戻します。
5. 「**詳細設定・利用状況**」アコーディオンを開くと、1 日の送信上限変更、除外サイト登録、翻訳しない語の指定、同意取り消し、今日／今月の利用量確認、キャッシュクリアを行えます。

### 設定項目一覧

| 項目 | 設定値 / 選択肢 | 説明 |
| :--- | :--- | :--- |
| **表示モード** | `対訳モード`（既定） / `置換モード` | 本文を原文＋訳文の対訳にするか、完全置換するかを選択します。対訳モードでも UI 領域は置換されます。 |
| **翻訳エンジン** | `自動`（既定） / `Chrome内蔵AI` / `Gemini API` / `DeepL API` | `自動` では「内蔵 AI → 同意済みの Gemini / DeepL」の順でフォールバックします。 |
| **元の言語（内蔵AI用）** | `自動判別`（既定） / `英語` / `中国語` / `韓国語` / `フランス語` / `ドイツ語` / `スペイン語` / `ロシア語` | 内蔵 AI の原文言語を指定します。`自動判別` は LanguageDetector API、要素の `lang` 属性、ページの言語を順に参照します。 |
| **翻訳スタイル（Gemini）** | `標準` / `IT技術文書` / `です・ます調` / `カジュアル` / `原文重視` | Gemini API 使用時のトーン・専門用語の扱いを選択します。 |
| **追加指示（任意・Gemini）** | 自由テキスト（最大 500 文字） | 例：`Rust用語は英語のまま / 箇条書きは簡潔に` など追加指示を指定できます。 |
| **Gemini APIキー** | API キー文字列 | `x-goog-api-key` ヘッダで送信します。 |
| **Gemini モデル** | 既定: `gemini-3.5-flash-lite`（候補選択・自由入力可） | 使用するモデル ID（英数字と `. _ -`）を指定します。 |
| **DeepL APIキー** | API キー文字列 | `:fx` 末尾で Free API、それ以外は Pro API へ自動接続します。 |
| **ページの変化を自動で翻訳** | ON（既定） / OFF | モーダル・追加要素・テキスト更新・`<select>` 操作を検知して自動翻訳します。 |
| **画面から遠い部分はスクロールで近づいたときに翻訳** | ON（既定） / OFF | ビューポート周辺のみ先行翻訳し、遠い要素はスクロール時に翻訳します。 |
| **翻訳キャッシュを使う** | ON（既定） / OFF | Gemini / DeepL の訳文を IndexedDB に最大 30 日保存し再利用します（内蔵 AI は対象外）。 |
| **外部APIへの送信上限（詳細設定）** | 数値（既定: `200000` 文字/日、`0` で無制限） | Gemini / DeepL への 1 日あたり送信文字数が上限に達すると送信を停止します。 |
| **外部APIに送信しないサイト（詳細設定）** | 1 行またはカンマ区切り | 登録したサイトとそのサブドメインでは外部 API に送信しません（自動時は内蔵 AI のみ）。 |
| **翻訳しない語（詳細設定）** | 1 行またはカンマ区切り | 完全一致した短い略語・製品名等を翻訳対象から除外します。 |

---

## ディレクトリ構成

```text
jp-translator-ext/
├── manifest.json              # Chrome 拡張機能マニフェスト（Manifest V3 / v3.0.1）
├── background.js              # Service Worker（メッセージ検証・API統括・ショートカット制御）
├── popup.html                 # ポップアップ UI（設定・同意パネル・詳細設定・利用状況）
├── popup.js                   # ポップアップ制御（設定保存・進捗ポート・中止/復元・利用量表示）
├── icons/                     # 拡張機能アイコン（16 / 32 / 48 / 128 px）
├── src/
│   ├── shared/
│   │   ├── config.js          # 定数・既定値・上限・エンドポイント一元定義
│   │   ├── settings.js        # 設定バリデーション・ホスト正規化・除外語解析
│   │   └── tab-flow.js        # オンデマンド注入・セッション構築・フレーム集約
│   ├── background/
│   │   ├── cache.js           # IndexedDB キャッシュ（SHA-256キー・固定TTL・LRU上限）
│   │   ├── deepl.js           # DeepL API クライアント（XMLタグ処理・課金文字数）
│   │   ├── gemini.js          # Gemini API クライアント（番号付き出力・思考制御・分割再試行）
│   │   ├── http.js            # タイムアウト・リトライ・Retry-After・送信前ゲート
│   │   └── usage.js           # 日次/月次利用量・原子予約・タブ共通自動予算
│   └── content/
│       ├── text-filter.js     # 多言語文字判定・日本語判定・識別子/URL除外
│       ├── dom-collect.js     # DOM走査・インラインラン収集・Shadow DOM/フォーム抽出
│       ├── markup.js          # 番号付きインラインタグ直列化・解析・構造検証・長文分割
│       ├── dom-apply.js       # 適用前検証・ノード並べ替え・対訳挿入・WeakRef復元
│       ├── engines.js         # エンジン計画・内蔵AI管理・SWメッセージ送信
│       ├── pipeline.js        # 重複排除・UI/本文分離バッチ・並列実行・フォールバック
│       ├── watch.js           # MutationObserver（差分走査）・IntersectionObserver・select監視
│       └── main.js            # Content Script 状態/世代管理・キュー制御・ポート配信
├── tests/                     # 実 Chrome + モック API による E2E テスト一式
│   ├── package.json
│   ├── README.md
│   └── e2e/
│       ├── run.js             # E2E テストランナー（20シナリオ）
│       └── fixtures/          # テスト用 HTML フィクスチャ
├── PRIVACY.md                 # プライバシーとデータの取り扱い開示
├── README.md                  # 本ドキュメント
└── LICENSE                    # MIT ライセンス
```

### コンポーネント間の処理フロー

```mermaid
flowchart LR
    Popup["popup.html / popup.js\n(設定UI・同意・進捗表示)"]
    Shortcut["chrome.commands\n(Alt+Shift+K)"]
    Flow["src/shared/tab-flow.js\n(オンデマンド注入・集約)"]
    Content["src/content/*\n(収集・タグ保護・バッチ・適用/復元\n差分監視・遅延翻訳)"]
    BG["background.js + src/background/*\n(Service Worker・検証・予約/予算)"]
    Storage[("chrome.storage.local / session\n設定・キー・利用量")]
    IDB[("IndexedDB\n翻訳キャッシュ (SHA-256)")]
    BuiltIn["Chrome Built-in\nTranslator / LanguageDetector"]
    Gemini["Google Gemini API"]
    DeepL["DeepL API"]

    Popup -->|設定保存/読込| Storage
    Popup --> Flow
    Shortcut --> Flow
    Flow -->|scripting.executeScript| Content
    Content -->|内蔵AI選択時| BuiltIn
    Content -->|TRANSLATE_BATCH| BG
    BG <-->|キー読込・利用量| Storage
    BG <-->|キャッシュ読込/保存| IDB
    BG -->|POST :generateContent| Gemini
    BG -->|POST /v2/translate| DeepL
```

---

## 権限とプライバシー

要求している権限とデータ取り扱いの詳細は [PRIVACY.md](PRIVACY.md) にまとめています。概要は以下の通りです。

- **`activeTab` / `scripting`**: ユーザーが翻訳操作を行ったタブのフレームにのみ翻訳用スクリプトを一時注入します。
- **`storage`**: 設定、API キー（Service Worker と拡張機能ページのみアクセス可能な `TRUSTED_CONTEXTS` 制限付き）、利用状況、セッション中の思考設定をローカル保存します。
- **`host_permissions`**: `generativelanguage.googleapis.com`、`api-free.deepl.com`、`api.deepl.com` の 3 ドメインのみへ制限しています。

---

## E2E テストの実行方法

Node.js 18 以上と Google Chrome があれば、API キーやネットワーク接続なしでローカルモックを用いたヘッドレス Chrome E2E テストを実行できます（詳細は [tests/README.md](tests/README.md) を参照）。

```bash
cd tests
npm install
npm run test:e2e
```

---

## トラブルシューティング・制限事項

- **翻訳できないページがある**
  - `chrome://`、Chrome Web Store、ブラウザ内蔵 PDF ビューアは Chrome の仕様上スクリプトを注入できません。
  - ローカルファイル（`file://`）を翻訳する場合は、`chrome://extensions/` の「詳細」から「**ファイルの URL へのアクセスを許可する**」を ON にしてください。
  - 閉じた Shadow DOM やアクセス権のないクロスオリジン `iframe` は対象外です。
- **一部が翻訳されない**
  - `<code>` 内のテキスト、`<pre>`、`<svg>`、`translate="no"` / `.notranslate`、編集可能領域（`contenteditable` / `<textarea>` / `<input>` / `role="textbox"`）、URL・メールアドレス・識別子・非表示要素は仕様上スキップまたは保護されます。
- **`flex-wrap: nowrap` な行フレックス要素の対訳表示**
  - 直後に挿入できない行方向 flex コンテナでは内部に `flex-basis: 100%` で挿入するため、親が `flex-wrap: nowrap` の場合は改行されず横並びになります。

---

## ライセンス

MIT License — 詳細は [LICENSE](LICENSE) を参照してください（Copyright (c) 2026 Seifer）。
