# claude-shared-skills

Claude Code / Codex 向けの汎用スキル集です。プロジェクト固有の依存を排除し、どのプロジェクトでも利用できるようにしています。

## 導入方法

### Codex

Codex 用 marketplace の登録と、このリポジトリが提供する全プラグインのインストールを一度に行えます:

```bash
./run-codex-local.sh --model gpt-5.6
```

Claude Code 側で `superpowers@claude-plugins-official` を利用している場合は、Codex 公式 marketplace の対応版も併せて導入できます:

```bash
./run-codex-local.sh --model gpt-5.6
```

Claude Code と Codex はプラグインのインストール状態を別々に管理するため、Claude Code のキャッシュは直接共有しません。`superpowers` は必須で導入されます。

### Claude Code

### 方法1: プラグインとしてインストール（推奨）

マーケットプレイス経由でインストールできます:

```bash
# マーケットプレイスを登録
/plugin marketplace add kuchita-el/claude-shared-skills

# プラグインをインストール
/plugin install dev-workflow@claude-shared-skills
/plugin install adr@claude-shared-skills   # ADR運用機構（任意）
/plugin install domain-design@claude-shared-skills
/plugin install dependency-insight@claude-shared-skills
/plugin install living-spec@claude-shared-skills   # 生きた仕様。いまは要求の構造化・整合検査・可視化（任意）
/plugin install agent-org@claude-shared-skills   # 実験的。委任・独立検証・修正を自律で回すエージェント組織（任意）
/plugin install software-factory@claude-shared-skills   # 実験的。Issue から下書き PR までの手順（任意）
```

スコープを指定してインストール先を選択できます:

| スコープ | 保存先 | 共有範囲 |
|---|---|---|
| `--scope user` | `~/.claude/settings.json` | 全プロジェクト共通 |
| `--scope project` | `.claude/settings.json` | チーム全員（リポジトリにコミット） |
| `--scope local` | `.claude/settings.local.json` | 自分のみ |

### 方法2: スキルのコピー

使いたいスキルを `.claude/skills/` にコピーしてください:

```bash
# 例: 全スキルをコピー
cp -r plugins/dev-workflow/skills/* /path/to/your-project/.claude/skills/

# 例: 特定のスキルのみコピー
cp -r plugins/dev-workflow/skills/implementation /path/to/your-project/.claude/skills/
```

### DoR定義のカスタマイズ（オプション）

`/refine-issue` はDoR定義を参照します。スキル同梱のデフォルト定義（`plugins/dev-workflow/skills/refine-issue/references/dor-default.md`）がそのまま使われますが、プロジェクトに合わせてカスタマイズする場合は `.claude/dor/definition.md` を配置してください:

```bash
mkdir -p /path/to/your-project/.claude/dor
cp plugins/dev-workflow/skills/refine-issue/references/dor-default.md /path/to/your-project/.claude/dor/definition.md
# 必要に応じて編集
```

## スキル一覧

### Issue管理

| スキル | コマンド | 説明 |
|---|---|---|
| refine-issue | `/refine-issue 123` | Issueの準備状態を精査しレポート（1件精査・全件一括精査の両方に対応） |

### 計画

| スキル | コマンド | 説明 |
|---|---|---|
| plan-issue | `/plan-issue 123` | Issueから実装プランを作成し、独立レビュアーによるレビューと要確認事項の質問までを自動化 |

### 実装

| スキル | コマンド | 説明 |
|---|---|---|
| implementation | `/implementation 10` | Issue・計画・レビュー指摘を起点に、実装→セルフレビュー→修正→PR作成を自動化する汎用実装スキル |

### ドメイン設計

| スキル | コマンド | 説明 |
|---|---|---|
| event-storming | `/event-storming 注文` | ドメイン名を起点にイベントストーミングを対話的に実施し、集約・コマンド・イベント・状態遷移を洗い出す（引数なしでBig Pictureモード） |
| domain-modeling | `/domain-modeling 注文` | データ型・状態・コマンド・イベント・ワークフローを擬似言語で定義し、関数型ドメインモデル文書を生成（event-stormingの後続フェーズ） |

### エージェント組織（実験的）

実験的なプラグインです。品質の向上は未実証です。Claude Code と Codex を統括・実行者にした組合せは実モデルで動きますが、統括のサンドボックスの中では委任と検証が動かず、実行ごとの承認が要ります。

| スキル | コマンド | 説明 |
|---|---|---|
| orchestrate | `/agent-org:orchestrate <目標>` | 受入基準の確定・運用モードの選択・Claude Code / Codex への委任・独立検証・修正・報告を自律的に進める |
| delegate | `/agent-org:delegate <依頼>` | 組織を組まずに、1つの作業の委任か、1つの変更の別文脈・別ベンダーによる独立検証を行う |

導入の前提（サンドボックス、Codex を統括にするときの権限）と、実験的の表示を外す条件は `plugins/agent-org/README.md` を参照してください。

### ソフトウェアファクトリー（実験的）

実験的なプラグインです。1つの製品で使った手順を元にしており、ほかの製品では試していません。

| スキル | コマンド | 説明 |
|---|---|---|
| issue-to-pr | `/software-factory:issue-to-pr 123` | Issueを1件受けて、決まっていない業務の方針を場面で聞き、人がマージするか判断できる下書きPRを出す |

製品ごとの設定と前提は `plugins/software-factory/README.md` を参照してください。

### 依存関係

| スキル | コマンド | 説明 |
|---|---|---|
| dependency-check | `/dependency-check react` | 依存パッケージ更新のBreaking Changes・互換性・コード影響を自動分析 |

## カスタマイズポイント

### DoR定義

`/refine-issue` はDoR（Definition of Ready）定義を参照します。

**読み込み優先順位:**

1. `{プロジェクトルート}/.claude/dor/definition.md`（プロジェクト固有）
2. スキル同梱のデフォルト（`plugins/dev-workflow/skills/refine-issue/references/dor-default.md`）

プロジェクトに合わせたチェック項目にカスタマイズする場合は、`.claude/dor/definition.md` を作成してください。

## 開発者向け: このリポジトリでスキルを使う

このリポジトリ内で開発中のスキルを試すには、セットアップスクリプトを実行してください:

```bash
./run-claude-local.sh --model opus
```

`run-claude-local.sh` はmarketplaceから全plugin-dirを動的に読み込みます。各スキルは `/dev-workflow:{skill-name}`・`/domain-design:{skill-name}`・`/dependency-insight:{skill-name}` などのスコープ付き呼び出しで利用できます。

Codex では `./run-codex-local.sh --model gpt-5.6` を実行し、新しいセッションを開いてください。開発用のホーム `~/.codex-dev`（`CODEX_LOCAL_HOME` で変更可）に、作業ツリーの今の内容のプラグインと Superpowers が導入されます。日常の `~/.codex` は書き換えません。ログインは `~/.codex/auth.json` へのリンクで共有します。モデルなどの設定は引き継がないため、必要なら引数で渡してください。

テストと検査器は `bash scripts/run-tests.sh` で一括実行します（`mise trust && mise install` がチェックアウトごとに一度必要です。worktree も別のチェックアウトとして扱われます）。実行経路の詳細は [docs/development/test-execution.md](docs/development/test-execution.md) を参照してください。

## ライセンス

プロジェクト内で自由にご利用ください。
