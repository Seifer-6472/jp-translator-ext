# Chrome ウェブストア 掲載・審査用資料（v3.1.0）

設計書 9.2 / 9.3 の提出物です。ストアのデベロッパー ダッシュボードの各欄に、そのまま貼り付けられる形でまとめています。
掲載言語は日本語（既定）と英語の 2 つです（決定事項 6）。拡張機能の名前と短い説明は `_locales/ja` と `_locales/en` から自動で切り替わります。

- パッケージ: `node scripts/package.mjs` で `dist/simple-jp-translator-v3.1.0.zip` を作る（提出前に `node scripts/package.mjs --check` と E2E を実行）
- プライバシーポリシーの URL: https://seifer-6472.github.io/jp-translator-ext/privacy.html（`docs/privacy.html`。GitHub Pages の公開設定が必要）

---

## 1. ストアの掲載情報（Store listing）

| 欄 | 値 |
|---|---|
| 名前 | Simple JP Translator（`_locales/*/messages.json` の `extName`） |
| カテゴリ | 仕事効率化 › ツール（Productivity › Tools）。学習の訴求を強めるなら「教育（Education）」 |
| 言語 | 日本語・英語（`_locales/ja`・`_locales/en`。ストアでは閲覧者の言語に合わせて表示される） |
| 公式 URL / サポート | https://github.com/Seifer-6472/jp-translator-ext （サポートは Issues） |

### 1.1 短い説明（manifest の description・最大 132 文字）

- 日本語: Webページを原文と日本語の対訳（並記）で読める翻訳拡張機能。Chrome内蔵AIでAPIキー不要・無料。Gemini / DeepL APIにも対応。
- English: Read web pages in Japanese side by side with the original. Free on-device Chrome built-in AI (no API key); Gemini/DeepL optional.

### 1.2 詳しい説明（日本語）

```text
英語などのWebページを、原文の下に日本語訳を並べた「対訳」で読める翻訳拡張機能です。原文と訳文を見比べながら、情報収集と語学学習を同時に進められます。

■ APIキー不要・無料（Chrome内蔵AI）
Chrome に組み込まれた AI（Translator API・Gemini Nano）で、端末内で翻訳します。ページの文章を外部に送りません。初回だけ言語モデルのダウンロードが必要です（ポップアップの「翻訳する」を押すと、進み具合を表示しながら取得します）。

■ 読みやすい対訳表示
・原文の下に日本語訳を表示する「対訳モード」と、本文を日本語に置き換える「置換モード」
・訳文だけを一時的に隠す／表示する切り替え（再翻訳しません。ショートカットも割り当て可能）
・見出しの字間・大文字表示などサイトの装飾を引き継がず、レイアウト崩れを抑える表示
・対訳の見た目を 3 種類（標準・控えめ・カード）から選択

■ 文脈を考慮した翻訳
置換モードでは、リンクや強調を含む段落を Gemini Nano（端末内）がリンクの位置を保ったまま自然な語順で訳します。翻訳スタイル（IT技術文書・です・ます調・カジュアルなど）や追加指示を指定したときも Gemini Nano で訳します。

■ 必要に応じて Gemini / DeepL（任意・自分のAPIキー）
Chrome内蔵AIが使えない環境や、より高い精度が必要なときは、自分の Gemini API / DeepL API のキーを設定して使えます。送信の前に必ず同意を確認し、Chrome での通信の許可もそのときだけ求めます（インストール時には求めません）。1 日の送信上限や「外部APIに送信しないサイト」も設定できます。

■ プライバシー
・開発者のサーバーはなく、利用者のデータを集めません。広告・解析・トラッキングもありません。
・動作するのは、ツールバーのボタンかショートカット（Alt+Shift+K）を操作したタブだけです。
・入力中の文章やフォームの内容は翻訳・送信しません。

※ 画面の表示は日本語です。翻訳先は日本語です。
※ Chrome内蔵AIは、Chrome のバージョン・端末の性能・言語によって使えない場合があります。その場合はポップアップで原因と代わりの方法を案内します。
```

### 1.3 Detailed description (English)

```text
Read English (and other) web pages in Japanese, with the Japanese translation shown right under the original text. Compare the original and the translation as you read, and learn the language while you gather information.

The interface is in Japanese, and pages are translated into Japanese.

■ Free, no API key: Chrome built-in AI
Translation runs on your device with Chrome's built-in AI (Translator API and Gemini Nano). Page text is never sent anywhere. A one-time language model download is needed; the popup shows its progress.

■ Bilingual reading made comfortable
- Bilingual mode (translation under the original) or replace mode (text replaced with Japanese)
- Hide or show all translations instantly without translating again (a keyboard shortcut can be assigned)
- Translations ignore the site's letter-spacing and all-caps styling, and are placed to avoid breaking layouts
- Three bilingual styles: standard, subtle, and card

■ Context-aware translation
In replace mode, paragraphs with links or emphasis are translated by Gemini Nano on your device, keeping the links in place in natural Japanese word order. Gemini Nano is also used when you choose a translation style (technical documents, polite, casual, and more) or add your own instruction.

■ Optional: Gemini or DeepL with your own API key
If Chrome's built-in AI is not available or you want higher accuracy, you can use your own Gemini API or DeepL API key. The extension always asks for your consent before sending text, and asks Chrome for the connection permission only at that moment (not at install time). You can set a daily character limit and a list of sites that are never sent to external APIs.

■ Privacy
- No developer servers and no data collection. No ads, analytics, or tracking.
- Runs only in the tab where you click the toolbar button or press the shortcut (Alt+Shift+K).
- Text you are typing and form contents are never translated or sent.

Note: Chrome's built-in AI may be unavailable depending on your Chrome version, device, or language. In that case the popup explains why and suggests alternatives.
```

---

## 2. プライバシーへの取り組み（Privacy practices）

### 2.1 単一用途（Single purpose）

- 日本語: Webページ上の外国語の文章を日本語に翻訳し、原文と並べて（または置き換えて）表示することで、利用者がページを読み・学べるようにする、単一用途の翻訳拡張機能です。
- English: This extension has a single purpose: translating foreign-language text on web pages into Japanese and showing it alongside (or in place of) the original, so users can read and learn from the page.

### 2.2 権限の理由（Permission justification）

| 権限 | 日本語 | English |
|---|---|---|
| `activeTab` | 利用者がツールバーのボタンかショートカットを操作したタブにだけ、一時的にアクセスしてページの文章を読み取り、訳文を表示するためです。常にページへスクリプトを読み込むことはしません。 | To temporarily access only the tab where the user clicks the toolbar button or presses the shortcut, so the extension can read the page text and display translations. No scripts are injected into pages automatically. |
| `scripting` | 利用者が操作したタブ（とそのフレーム）にだけ、翻訳用のスクリプトをその場で読み込むためです。 | To inject the translation scripts on demand, only into the tab (and its frames) the user acted on. |
| `storage` | 表示モード・翻訳エンジン・除外サイト・送信上限などの設定、利用者が任意で入力した APIキー、利用量を端末内に保存するためです。APIキーはページ側のスクリプトから読めないよう、アクセスを拡張機能自身に限定しています。 | To store settings (display mode, engine, excluded sites, limits), the API keys the user optionally enters, and usage counts on the device. API keys are restricted to the extension's own contexts and cannot be read by page scripts. |
| ホスト権限（`optional_host_permissions`: `generativelanguage.googleapis.com` / `api-free.deepl.com` / `api.deepl.com`） | 利用者が自分の APIキーで Gemini API または DeepL API を使うことを選び、送信に同意した場合にだけ、そのエンジンの送信先への通信を求めます。インストール時には求めず、同意を取り消すと返却します。既定の Chrome内蔵AI は外部と通信しません。 | Requested only when the user chooses to use the Gemini API or DeepL API with their own key and consents to sending text, and only for that engine's endpoint. Not requested at install time, and returned when consent is revoked. The default Chrome built-in AI does not connect to any server. |

### 2.3 リモートコード（Remote code）

- 回答: **いいえ、リモートコードを使用していません**（No, I am not using remote code）
- 理由（日本語）: すべての実行コードはパッケージに含まれています。外部の JavaScript や WebAssembly を読み込まず、`eval` などで文字列をコードとして実行しません。外部 API の応答は翻訳結果のデータとしてだけ扱い、DOM にはテキストとして挿入します。
- Justification (English): All executable code is included in the package. The extension loads no external JavaScript or WebAssembly and never evaluates strings as code. Responses from external APIs are treated only as translation data and inserted into the page as text.

### 2.4 データの使用（Data usage）の回答案

開発者は利用者のデータを受け取りません。ただし、利用者が任意で Gemini / DeepL を使う場合、ページの文章と利用者自身の APIキーがその送信先に送られます。ストアの定義では端末外への送信が「収集」に当たるため、透明性を優先して次の 2 つを申告する案とします（最終判断は提出者が行ってください）。

| データの種類 | 申告 | 説明 |
|---|---|---|
| ウェブサイトのコンテンツ（Website content） | する | 利用者が Gemini / DeepL を選んで同意した場合に限り、翻訳する文章をその API に送ります。既定の Chrome内蔵AI では送りません。 |
| 認証情報（Authentication information） | する | 利用者が入力した自分の APIキーを端末内に保存し、その API への送信にだけ使います。 |
| 個人を特定できる情報・健康・金融・個人的な通信・位置情報・ウェブ履歴・ユーザーの操作 | しない | 収集も送信もしません（ページの URL・閲覧履歴・入力中の内容は送りません）。 |

次の 3 つの宣誓（Certifications）にはすべてチェックします。
- 承認されている用途以外で、ユーザーデータを第三者に販売・転送しない（I do not sell or transfer user data to third parties, outside of the approved use cases）
- アイテムの単一用途と関係のない目的で、ユーザーデータを使用・転送しない（I do not use or transfer user data for purposes that are unrelated to my item's single purpose）
- 信用力の判断や融資の目的で、ユーザーデータを使用・転送しない（I do not use or transfer user data to determine creditworthiness or for lending purposes）

プライバシーポリシーの URL: https://seifer-6472.github.io/jp-translator-ext/privacy.html

### 2.5 審査担当者向けのテスト手順（Test instructions・任意）

```text
No account or API key is required.
1. Open an English article (for example https://developer.chrome.com/docs/ai/built-in) in Chrome 138 or later.
2. Click the extension's toolbar button and press "翻訳する" (Translate). On first use, Chrome downloads the on-device language model; progress is shown in the popup.
3. The Japanese translation appears under each paragraph. "訳を隠す" (Hide translations) toggles them without translating again; "原文に戻す" (Restore) removes them.
4. Optional external APIs (Gemini/DeepL) are configured on the options page with the reviewer's own key; the extension asks for consent and the host permission before sending any text.
```

---

## 3. 掲載アセット（設計 9.3）

| アセット | 規格 | 内容 | 状態 |
|---|---|---|---|
| アイコン | 128×128 PNG（16 / 32 / 48 も同梱） | `icons/` の既存アイコン | 用意済み（ストアの一覧での見え方は要確認） |
| スクリーンショット 1（必須） | 1280×800 PNG | 英語の技術記事を対訳モードで表示（ライトモード） | 未作成 |
| スクリーンショット 2 | 1280×800 PNG | ダークモードの対訳表示と「訳を隠す / 訳を表示」 | 未作成 |
| スクリーンショット 3 | 1280×800 PNG | ポップアップ（Chrome内蔵AI 準備完了・APIキー不要） | 未作成 |
| スクリーンショット 4 | 1280×800 PNG | 設定ページ（Gemini / DeepL の任意設定・除外サイト・送信上限） | 未作成 |
| スモール プロモーション タイル | 440×280 PNG | 名前と「対訳で読む・学ぶ」の訴求 | 未作成 |

スクリーンショットの注意:
- 実在のサイトを写す場合は、ロゴや個人情報が目立たないページを選ぶ（Chrome の公式ドキュメントなど）。
- 英語の掲載情報には、同じ画面の英語の説明文を付ける（画面の UI は日本語のまま）。

---

## 4. 提出前の確認

- [ ] `cd tests && npm ci && npm test`（構文・ESLint・ユニットテスト・パッケージ検証）と `npm run test:e2e` がすべて成功する
- [ ] `node scripts/package.mjs` で作った ZIP を展開し、`chrome://extensions` に単体で読み込んで主な機能が動く
- [ ] GitHub Pages を有効にし（Settings › Pages › Branch: `main` / `/docs`）、プライバシーポリシーの URL が開ける
- [ ] 実機の受入確認（設計書の付録のチェックリスト）を終えている
- [ ] スクリーンショット・プロモーション タイルを用意した
- [ ] デベロッパー登録（登録料の支払い・連絡先メールの確認）を終えている
