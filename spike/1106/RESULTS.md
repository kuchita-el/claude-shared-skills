# 試作の結果（使い捨て。main へ入れない）

検証計画は `feature/1106-orgctl-trust-boundary` の `docs/memory/tasks/feature-1106-orgctl-trust-boundary.md`。

環境: 2026-12-12。Claude Code 2.1.346、codex-cli 0.162.1、node 24.16.0（サーバの実行に使った版）。統括のモデルは Claude Sonnet と Codex の既定（推論 low）。試験用リポジトリは `evals/agent-org/fixture` の写し。

## 項目1 起動と事前許可

- Claude Code（`claude -p --plugin-dir`）: 同梱サーバは `connected`。事前許可なしでは、道具の呼び出しが `haven't granted it yet` で拒否される（c1-noallow）。`--allowedTools mcp__plugin_orgspike_orgctl__probe` で呼べた（c1-allow）。
- Codex（`codex exec`、プラグインはローカルのマーケットプレイスから導入）: 読み取り専用の注記（`readOnlyHint`）がある道具は、設定なしで呼べた（x1）。注記のない道具は `MCP tool call requires approval, but approval policy is never` で拒否された（x2-noapprove）。
- Codex の事前許可は、利用者の設定（x2-approve）でも、プラグイン側の MCP 設定の `default_tools_approval_mode = "approve"`（x3-plugin-declared、利用者の設定なし）でも通った。プラグインだけで宣言できる。
- Codex はプラグインを導入時に `CODEX_HOME/plugins/cache/<マーケットプレイス>/<プラグイン>/local/` へ複写する。サーバを直したら導入し直す必要がある（x4 で修正前のサーバが動いた）。

## 項目2 外での動作

probe の結果（c1-allow、x1）:

| | Claude Code | Codex |
|---|---|---|
| サーバのプロセスの seccomp・NoNewPrivs | 0・0（サンドボックスの外） | 0・0（サンドボックスの外） |
| 外の状態置き場（`~/.local/state/agent-org-spike`）への書き込み | 可 | 可 |
| bwrap の起動 | 可 | 可 |
| `claude auth status`・`codex login status` | 可・可 | 可・可 |
| サーバの作業ディレクトリ | 統括のプロジェクト | プラグインの置き場（cache） |
| 統括のプロジェクトを示す情報 | `CLAUDE_PROJECT_DIR`、`roots` の能力あり | 無し（環境変数も `roots` の能力も無い） |
| サーバへ渡る環境変数 | 親の環境のほぼ全て | 最小限（設定の `env` と HOME 等）。`CODEX_HOME` も渡らない |
| elicitation の能力の宣言 | form・url | form・url |
| 合意した MCP の版 | 2025-11-25 | 2025-06-18 |

既存の `orgctl`（変更なし）の register → delegate → verify を、統括から MCP の道具だけで通した。

- Claude Code の統括（サンドボックス有効、`allowUnsandboxedCommands: false`）: 委任は Claude で gate_passed、検証は Codex で pass（c2-flow）。承認の要求は0件。
- Codex の統括（`workspace-write`、`codex exec`）: 委任は Codex で gate_passed、検証は Claude で pass（x4-flow）。承認の要求は0件。

判定: 方式は両ホストで成り立つ。

見つけたこと: Codex はサーバへ統括のプロジェクトを伝えない。サーバは、対象のリポジトリを統括の入力から受けるしかなく、それが統括のプロジェクトかを確かめられない（項目9へ）。
