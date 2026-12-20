# 翻訳拡張の手動チェックに使える英語サイト100選

技術系90件と、科学・歴史・文学など一般の読み物10件。各サイトから1ページずつ選び、リンクは確認したい本文に直接つないだ。「見るところ」は、そのページで翻訳と原文復元を試すときの着眼点。

**最初に試すなら**、普段の Asterisk（031）を基準に、W3C WAI（023）で表の見出しとセルの対応、Bootstrap（030）で翻訳後に開いたパネル、pandas（072）でコードと出力表を見比べるとよい。長文のスクロールと対話文には『不思議の国のアリス』（095）、JavaScript で本文を描画するページには Swift（016）が使える。★ はこの6件。

リンク確認日：2026-12-09。全100件で英語ページの取得を確認し、Swift は Chrome で描画後の本文も確認した。各ページでの拡張機能の動作・翻訳品質は未検証。

## 001–010　開発ツールと共同開発

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 001 | GitHub | [GitHub CLI リポジトリの README](https://github.com/cli/cli) | ファイル一覧から README へスクロールし、見出し・バッジ・インストール例を見比べる。 |
| 002 | GitLab Docs | [Merge requests](https://docs.gitlab.com/user/project/merge_requests/) | マージリクエストを説明する本文と、機能名が並ぶサイドバーを見比べる。 |
| 003 | Git | [Pro Git のブランチ入門](https://git-scm.com/book/en/v2/Git-Branching-Branches-in-a-Nutshell) | コミットの図と、図を参照する段落の順序を確認する。 |
| 004 | Mercurial | [作業のクイックスタート](https://www.mercurial-scm.org/quickstart) | 短い説明と hg コマンドを交互に追う。 |
| 005 | Subversion Book | [基本的なバージョン管理の考え方](https://svnbook.red-bean.com/en/1.7/svn.basic.version-control-basics.html) | ロック方式とコピー方式の違いを、図の前後の説明で読み比べる。 |
| 006 | CMake | [最初のプロジェクト](https://cmake.org/cmake/help/latest/guide/tutorial/Getting%20Started%20with%20CMake.html) | 手順と CMakeLists.txt の例を対応させて読む。 |
| 007 | GNU Make | [簡単な Makefile の例](https://www.gnu.org/software/make/manual/html_node/Simple-Makefile.html) | ターゲット・依存関係の説明と、字下げを含む記述例を見る。 |
| 008 | Bazel | [ビルドの基本用語](https://bazel.build/concepts/build-ref) | ラベルやターゲットの表記が本文中で保持されるかを見る。 |
| 009 | Gradle | [ビルドのライフサイクル](https://docs.gradle.org/current/userguide/build_lifecycle.html) | 初期化・設定・実行の各段階を、見出しと図から追う。 |
| 010 | Visual Studio Code | [コード編集の基本](https://code.visualstudio.com/docs/editing/codebasics) | キーボード操作の表記と、操作を説明する文章を読み比べる。 |

## 011–020　プログラミング言語

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 011 | Python | [データ構造](https://docs.python.org/3/tutorial/datastructures.html) | リスト操作の説明と対話形式の入出力例を見比べる。 |
| 012 | The Rust Programming Language | [所有権の仕組み](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html) | 所有権の説明を段落で読み、コードとメモリの図が元の場所に残るかを見る。 |
| 013 | Go | [Effective Go](https://go.dev/doc/effective_go) | 目次から任意の節へ移り、短い規則と Go の例を読み比べる。 |
| 014 | TypeScript | [型の絞り込み](https://www.typescriptlang.org/docs/handbook/2/narrowing.html) | 型の説明、インライン型名、長いサンプルの境界を確認する。 |
| 015 | Kotlin | [Null safety](https://kotlinlang.org/docs/null-safety.html) | 疑問符や二重感嘆符の演算子が説明文中でも区別できるかを見る。 |
| 016 ★ | Swift | [クロージャ](https://docs.swift.org/latest/documentation/the-swift-programming-language/closures/) | 同じ処理を短く書き換える一連の例を、訳文と順番に追う。 |
| 017 | Julia | [関数](https://docs.julialang.org/en/v1/manual/functions/) | 数式に近い記法、関数名、REPL の例を見比べる。 |
| 018 | Dart | [パターン](https://dart.dev/language/patterns) | 分類ごとの見出しと、パターンの構文例を対応させる。 |
| 019 | Elixir | [パターンマッチング](https://elixir.hexdocs.pm/pattern-matching.html) | iex のプロンプト、戻り値、例外メッセージを含む例を読む。 |
| 020 | Lua | [Lua 5.4 リファレンスマニュアル](https://www.lua.org/manual/5.4/manual.html) | 番号付きの節を移動しながら、予約語・文法・標準関数を確認する。 |

## 021–030　Web・ブラウザー・UI

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 021 | MDN Web Docs | [details 要素](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/details) | 開閉できる例、属性の説明、ブラウザー互換性の欄を試す。 |
| 022 | WHATWG | [HTML のフォーム仕様](https://html.spec.whatwg.org/multipage/forms.html) | フォーム部品名、属性、相互参照が密集した仕様を読む。 |
| 023 ★ | W3C WAI | [アクセシブルなデータ表](https://www.w3.org/WAI/tutorials/tables/one-header/) | 実例の表で、見出しとデータセルの対応を確認する。 |
| 024 | web.dev | [レスポンシブ画像](https://web.dev/learn/images/descriptive) | 説明文と画像の例を追い、srcset や sizes の表記を見る。 |
| 025 | Chrome for Developers | [Translator API](https://developer.chrome.com/docs/ai/translator-api?hl=en) | 対応状況・モデル取得の説明と JavaScript のサンプルを読み比べる。 |
| 026 | React | [Thinking in React](https://react.dev/learn/thinking-in-react) | 製品表の例とコンポーネントの説明を追い、操作できる例も試す。 |
| 027 | Vue.js | [算出プロパティ](https://vuejs.org/guide/essentials/computed.html) | API スタイルの切り替え前後で、例と説明の対応を見る。 |
| 028 | Svelte | [リアクティブな状態](https://svelte.dev/docs/svelte/$state) | ドル記号を含む記法と、コード間に挟まる説明を読む。 |
| 029 | Tailwind CSS | [レスポンシブデザイン](https://tailwindcss.com/docs/responsive-design) | ブレークポイントの表と、接頭辞を含むクラス名を確認する。 |
| 030 ★ | Bootstrap | [アコーディオン](https://getbootstrap.com/docs/5.3/components/accordion/) | 翻訳してから見本を開閉し、新しく表示された本文を確認する。 |

## 031–040　通信・標準規格・サーバー

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 031 ★ | Asterisk Documentation | [Contexts, Extensions, and Priorities](https://docs.asterisk.org/Configuration/Dialplan/Contexts-Extensions-and-Priorities/) | ダイヤルプランの設定例、処理順のリスト、注意書きを見比べる。 |
| 032 | RFC Editor | [RFC 9110 の HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html) | 目次から第9節のメソッド定義へ移り、規範文と節番号を読み比べる。 |
| 033 | BIND 9 | [DNS と BIND の基礎](https://bind9.readthedocs.io/en/stable/chapter1.html) | ゾーン、権威サーバー、名前解決の専門用語が続く節を読む。 |
| 034 | nginx | [Beginner’s Guide](https://nginx.org/en/docs/beginners_guide.html) | 設定ファイルのブロックと、その前後の運用説明を読む。 |
| 035 | Apache HTTP Server | [設定ファイル](https://httpd.apache.org/docs/2.4/en/configuring.html) | ディレクティブへのリンクを含む文と、設定例を見比べる。 |
| 036 | Caddy | [Caddyfile の概念](https://caddyserver.com/docs/caddyfile/concepts) | サイトアドレスやディレクティブが入った設定例を見る。 |
| 037 | gRPC | [コア概念と RPC のライフサイクル](https://grpc.io/docs/what-is-grpc/core-concepts/) | 通信方式ごとの分類と、要求・応答の順序を説明する文を追う。 |
| 038 | Protocol Buffers | [Proto3 言語ガイド](https://protobuf.dev/programming-guides/proto3/) | フィールド番号、型の対応表、定義例を確認する。 |
| 039 | everything curl | [HTTP リクエスト](https://everything.curl.dev/http/modify/method.html) | HTTP の用語と、コマンド名・メソッド名が混じる解説を読む。 |
| 040 | Wireshark | [画面の構成](https://www.wireshark.org/docs/wsug_html_chunked/ChUseMainWindowSection.html) | パケット一覧などのペイン名と、スクリーンショット内の英語を対応させる。 |

## 041–050　OS・シェル・エディター

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 041 | Linux Kernel Documentation | [カーネル開発の進め方](https://docs.kernel.org/process/2.Process.html) | 開発サイクルを説明する長い散文と節間リンクを読む。 |
| 042 | ArchWiki | [パッケージ管理ツール pacman](https://wiki.archlinux.org/title/Pacman) | 多数の小見出しや注意書き、端末コマンドの混在を見る。 |
| 043 | FreeBSD Handbook | [UNIX の基礎](https://docs.freebsd.org/en/books/handbook/basics/) | 番号付きの深い見出し、用語、端末例が続く章を試す。 |
| 044 | OpenBSD Manual Pages | [doas のマニュアル](https://man.openbsd.org/doas) | 用途・構文・オプション一覧が並ぶ man ページを確認する。 |
| 045 | Debian Administrator’s Handbook | [APT の使い方](https://www.debian.org/doc/manuals/debian-handbook/sect.apt-get.en.html) | 本文、パッケージ名、コマンド出力の見分けやすさを確認する。 |
| 046 | fish shell | [対話型チュートリアルの解説](https://fishshell.com/docs/current/tutorial.html) | プロンプト、パイプ、変数展開の例と、操作説明を読む。 |
| 047 | PowerShell | [パイプライン](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_pipelines) | コマンドレット名やプロパティ名を含む解説を読む。 |
| 048 | Neovim | [ユーザーマニュアルの最初の操作](https://neovim.io/doc/user/usr_02/) | キー入力とコマンドを含むヘルプの段落を読む。 |
| 049 | systemd | [サービスユニット](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html) | 設定項目名、値、長い定義文が続くリファレンスを試す。 |
| 050 | The Open Group | [POSIX シェルの仕様](https://pubs.opengroup.org/onlinepubs/9799919799/utilities/V3_chap02.html) | クォート・展開・リダイレクトについて、規範文と構文記号を読み比べる。 |

## 051–060　データベース・検索・ストレージ

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 051 | PostgreSQL | [テーブル結合のチュートリアル](https://www.postgresql.org/docs/current/tutorial-join.html) | SQL と実行結果の等幅表を、本文と交互に確認する。 |
| 052 | SQLite | [クエリープランナー](https://www.sqlite.org/queryplanner.html) | 検索方法とインデックスの図を、図番号を頼りに読み進める。 |
| 053 | Redis | [データ型](https://redis.io/docs/latest/develop/data-types/) | データ型ごとの短い説明から、関連トピックへのリンクをたどる。 |
| 054 | MongoDB | [ドキュメントの構造](https://www.mongodb.com/docs/manual/core/document/) | フィールド・値の用語と、入れ子のドキュメント例を読む。 |
| 055 | DuckDB | [ウィンドウ関数](https://duckdb.org/docs/2.0/sql/functions/window_functions) | 関数の表と SQL 例を行き来し、引数名の保持を見る。 |
| 056 | ClickHouse | [主キーとインデックス](https://clickhouse.com/docs/concepts/core-concepts/primary-indexes) | 列指向データベースの説明と例を、文脈を保って読めるか見る。 |
| 057 | MariaDB | [SELECT の構文](https://mariadb.com/docs/server/reference/sql-statements/data-manipulation/selecting-data/select) | 長い構文ブロックの後で、個々の句の説明を探す。 |
| 058 | Elasticsearch | [全文検索の match クエリー](https://www.elastic.co/docs/reference/query-languages/query-dsl/query-dsl-match-query) | JSON のリクエスト例と、各パラメーターの説明を交互に読む。 |
| 059 | Apache Solr | [Solr チュートリアル](https://solr.apache.org/guide/solr/latest/getting-started/tutorial-five-minutes.html) | 段階的な検索手順の中で、コマンド例と実行結果を追う。 |
| 060 | Ceph | [ストレージアーキテクチャ](https://docs.ceph.com/en/latest/architecture/) | 構成図と、OSD や CRUSH などの略称が混じる文を読む。 |

## 061–070　インフラ・コンテナ・運用

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 061 | Docker Docs | [コンテナとは](https://docs.docker.com/learn/content/what-is-a-container/) | 導入記事の短い段落からコンテナと仮想マシンの違いを読む。 |
| 062 | Kubernetes | [Pod の概念](https://kubernetes.io/docs/concepts/workloads/pods/) | 解説から YAML の例・補足へと目を移して配置を確かめる。 |
| 063 | Helm | [チャートの構成](https://helm.sh/docs/topics/charts/) | ディレクトリツリーや Chart.yaml のフィールドを本文と見比べる。 |
| 064 | Terraform | [リソースブロック](https://developer.hashicorp.com/terraform/language/block/resource) | 宣言の構文と、リソース名や引数を説明する文を見比べる。 |
| 065 | Ansible | [Playbook の概要](https://docs.ansible.com/projects/ansible/latest/playbook_guide/playbooks_intro.html) | YAML を挟む運用手順と、タスクの実行順を追う。 |
| 066 | Prometheus | [データモデル](https://prometheus.io/docs/concepts/data_model/) | メトリクス名、ラベル、時系列の具体例を読む。 |
| 067 | Grafana | [ダッシュボード](https://grafana.com/docs/grafana/latest/visualizations/dashboards/) | ダッシュボード、パネルなどの画面用語をナビゲーションと見比べる。 |
| 068 | OpenTelemetry | [シグナルの概念](https://opentelemetry.io/docs/concepts/signals/) | トレース・メトリクス・ログへ分かれる分類とリンクを見る。 |
| 069 | Jenkins | [Pipeline の構文](https://www.jenkins.io/doc/book/pipeline/syntax/) | 長いページで節を移動し、Jenkinsfile の宣言例を確認する。 |
| 070 | CircleCI | [設定ファイルのリファレンス](https://circleci.com/docs/reference/configuration-reference/) | YAML のキー名、必須項目、説明を行ごとに読み比べる。 |

## 071–080　科学計算・機械学習・可視化

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 071 | NumPy | [ブロードキャスト](https://numpy.org/doc/stable/user/basics.broadcasting.html) | 配列の形状を示す図と、次元を説明する段落を見比べる。 |
| 072 ★ | pandas | [10 minutes to pandas](https://pandas.pydata.org/docs/user_guide/10min.html) | 短いコード片と表形式の出力を順に追う。 |
| 073 | SciPy | [数値積分](https://docs.scipy.org/doc/scipy/tutorial/integrate.html) | 数式、関数名、数値例を含む説明を読む。 |
| 074 | Matplotlib | [Quick start guide](https://matplotlib.org/stable/users/explain/quick_start.html) | グラフのすぐ前後にある説明と、描画コードの位置を見る。 |
| 075 | scikit-learn | [決定木](https://scikit-learn.org/stable/modules/tree.html) | モデルの長文解説に挟まる図・数式・パラメーター名を確認する。 |
| 076 | PyTorch | [テンソルの基礎](https://docs.pytorch.org/tutorials/beginner/basics/tensorqs_tutorial.html) | テンソルの形状やデータ型を示す出力と解説を見比べる。 |
| 077 | TensorFlow | [テンソルの解説](https://www.tensorflow.org/guide/tensor?hl=en) | ランクや軸の図と、対応する配列を読む。 |
| 078 | JAX | [自動微分](https://docs.jax.dev/en/latest/automatic-differentiation.html) | 勾配の数式と関数変換のコードを読み比べる。 |
| 079 | D3 | [線形スケール](https://d3js.org/d3-scale/linear) | メソッド名を手がかりに、入力範囲と出力範囲の解説を読む。 |
| 080 | seaborn | [統計的な関係の可視化](https://seaborn.pydata.org/tutorial/relational.html) | 複数のグラフで、図とそれぞれの説明の対応を確認する。 |

## 081–090　ドキュメント・記法・テスト・設計

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 081 | CommonMark | [Markdown 仕様と入出力例](https://spec.commonmark.org/0.31.2/) | Markdown と HTML の対になった例を見比べる。 |
| 082 | Sphinx | [reStructuredText 入門](https://www.sphinx-doc.org/en/master/usage/restructuredtext/basics.html) | マークアップの入力例とレンダリングされた説明を見る。 |
| 083 | MkDocs | [最初のドキュメントサイト](https://www.mkdocs.org/getting-started/) | 手順の本文、ディレクトリ構造、設定例を読む。 |
| 084 | AsciiDoc | [表の構文](https://docs.asciidoctor.org/asciidoc/latest/tables/build-a-basic-table/) | 区切り文字の多い記述例と表示結果を見比べる。 |
| 085 | Mermaid | [フローチャート記法](https://mermaid.js.org/syntax/flowchart.html) | ノードや矢印の定義と描画例を見比べる。 |
| 086 | Playwright | [Locators](https://playwright.dev/docs/locators) | 要素の選び方と、言語別のテストコードを読み比べる。 |
| 087 | pytest | [フィクスチャの使い方](https://docs.pytest.org/en/stable/how-to/fixtures.html) | チュートリアル内に並ぶテストコード・端末出力・説明を追う。 |
| 088 | The Twelve-Factor App | [設定を環境に保存する](https://12factor.net/config) | 短い散文を原文と訳文で一段落ずつ読み比べる。 |
| 089 | Google Testing Blog | [テストピラミッド](https://testing.googleblog.com/2015/04/just-say-no-to-more-end-to-end-tests.html) | 実務記事の見出しと図をたどり、仕様書とは異なる口調を比べる。 |
| 090 | Martin Fowler | [Feature Toggles](https://martinfowler.com/articles/feature-toggles.html) | 長い設計記事を目次から移動し、分類と具体例を追う。 |

## 091–100　技術書以外の読み比べ

| No. | サイト | 英語ページ | 見るところ |
| --- | --- | --- | --- |
| 091 | NASA Science | [月の基礎知識](https://science.nasa.gov/moon/facts/) | 天文記事の数値・単位と、小見出しごとの段落を読み比べる。 |
| 092 | NOAA Ocean Service | [海が青く見える理由](https://oceanservice.noaa.gov/facts/oceanblue.html) | 短い質問と回答、画像を含む科学解説で対訳を確認する。 |
| 093 | Nobel Prize | [アインシュタインの受賞資料](https://www.nobelprize.org/prizes/physics/1921/einstein/facts/) | 氏名・年号・受賞理由の引用と、その後の人物紹介を読み比べる。 |
| 094 | National Park Service | [グランドキャニオンの地層](https://www.nps.gov/grca/learn/nature/grca-geology.htm) | 岩石名や地質年代が出てくる一般向けの記事を読む。 |
| 095 ★ | Project Gutenberg | [Alice’s Adventures in Wonderland](https://www.gutenberg.org/files/11/11-h/11-h.htm) | 章見出し、台詞、引用符を含む文学作品で長文スクロールを試す。 |
| 096 | Standard Ebooks | [The Time Machine の本文](https://standardebooks.org/ebooks/h-g-wells/the-time-machine/text/single-page) | 章ごとに、字下げや会話文を含む小説の段落を読み比べる。 |
| 097 | English Wikipedia | [作家ジェイン・オースティンの伝記](https://en.wikipedia.org/wiki/Jane_Austen) | 脚注、内部リンク、人物の概要表が混在する百科事典記事を試す。 |
| 098 | OpenStax | [経済学の入門章](https://openstax.org/books/principles-economics-3e/pages/1-1-what-is-economics-and-why-is-it-important) | 教科書の学習目標と、本文・図の参照関係を確認する。 |
| 099 | Folger Shakespeare Library | [Hamlet の第1幕第1場](https://www.folger.edu/explore/shakespeares-works/hamlet/read/1/1/) | 台詞とト書きが並ぶ戯曲で、話者名と訳文の位置を見比べる。 |
| 100 | Our World in Data | [平均寿命](https://ourworldindata.org/life-expectancy) | 統計グラフのタイトルと周辺の解説を見比べる。 |
