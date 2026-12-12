# #1106 統括と orgctl の信頼境界の引き直し

Issue #1106 の検討の覚え書き。設計の議論の段階であり、実装はまだ始めていない。成果物は、方式の比較を残す ADR と、`docs/development/agent-org/design.md` の更新、`orgctl` の改修である。

## 用語

- 統括: 作業を分けて他の AI に任せ、結果を検証させる AI のセッション（Claude Code か Codex）。
- `orgctl`: `plugins/agent-org/scripts/orgctl.mjs`。予算・試行回数・人間の承認が要るファイル等の上限を、AI の判断に任せず機械的に守らせる実行制御プログラム。
- 台帳: `orgctl` が統括の作業ツリーの `.agent-org/` に置く、タスクごとの記録（`state.json`・`task.json`・`events.jsonl`・`runs/.totals.json`）。
- 毎回の承認: 統括が `orgctl` の delegate・verify を呼ぶたびに、人間がサンドボックスの外での実行を承認している今の操作。

## 決定

### 判断1: 既にある抜け道を、この Issue の範囲に含める（2026-12-12、利用者が A を選択）

境界の定義: 統括は要求を渡すだけにする。強制に使う状態（ポリシー・台帳・人間の承認・エンジンの実体・計上）は、統括のサンドボックスから書けない場所に置き、サンドボックスの外で動く `orgctl` 側だけが書く。人間の承認は引数で受けず、人間の画面に出る確認でだけ受ける。`archive` は人間だけが実行できるようにする。CLI の引数と台帳の置き場が変わり、README・スキル・試験も変わる。

却下した選択肢:

- 承認をなくす手段の選定だけを決め、抜け道は別 Issue にする: 抜け道が塞がるまで承認なしの運用を始められず、同じ設計を2回に分けて行うことになる。
- 統括に悪意はない前提にし、改ざんは防がない: 上限到達のエラー文が `archive` を案内する経路は、悪意がなくても踏む。ホストの規則で `orgctl` を外に出す手段では、サンドボックスの中で書き換えた入力を外の `orgctl` が使い、サンドボックスの外へ抜ける経路になる。Issue が要件に挙げた「統括が `orgctl` のポリシーやゲートを弱められないこと」を取り下げることになる。

## 調べた事実（2026-12-12、main 9b177e5）

### 今の `orgctl` の抜け道（行番号は `plugins/agent-org/scripts/orgctl.mjs`）

1. ポリシーのコミット: `git show HEAD:agent-org.policy.json` から読む（127-128）。統括がポリシーを緩めてコミットすれば効く。Claude Code のサンドボックスの中でも `git commit` は通る（`.git/hooks` と `.git/config` 以外は書ける。公式文書 sandbox-reference）。後勝ちで上書きされるのは `max_*`・`timeout_sec`・`budget_usd`・`allow_unsandboxed_*`・`network_allow` 等。和集合で縮められないのは `protected_paths`・`require_human`・`required_checks` だけ（116-123）。
2. 台帳の書き換え: `state.json` の `policy`・試行回数・`phase`・`base`・`verified_target` を照合せずに信じる（164-167、625、731、793-798）。`base` を枝の先頭と同じにすると、人間の承認の判定対象のファイルが空になる。
3. 人間の承認: `integrate --human-approved` は値の検査がない（799）。
4. 環境変数: `AGENT_ORG_CLAUDE_BIN`・`AGENT_ORG_CODEX_BIN` でエンジンの実体を（318、379、389）、`AGENT_ORG_USER_POLICY` でホーム配下のポリシーの場所を（129）差し替えられる。`AGENT_ORG_WORKTREE_ROOT`・`XDG_CACHE_HOME` で置き場が変わる（152）。
5. 計上の作り直し: `archive` で `runs/` ごと退避し、起動回数と費用の計上が0に戻る（870-873）。`max_launches` の上限到達のエラー文が `archive` を案内する（183）。abandon の後の別 ID での再登録、または文面を少し変えた再登録でも試行回数が0に戻る。

そのほか:

- `gate` と、委任なしの `verify` は、bwrap が無いと `allow_unsandboxed_checks` に関わらず確認をサンドボックスなしで走らせる（549、555。`ensureCheckSandbox` を呼ぶのは 627 と 732 だけ）。
- 確認の bwrap は `--ro-bind / /` で全域を読める（544-545）。統括のサンドボックスが隠す認証情報も読める。Codex の実行者（`workspace-write`）も既定で全域を読める。
- 子へ環境変数を全て渡す（456、552）。
- 前後比較は、`gate` では行わず、delegate では実行者が失敗した経路で行わない（646、660-663、716）。

design.md と実装の食い違い: ポリシーは変えられない（design.md §3・§9・§12）、`state.json` がハッシュを持つ（§7）、確認は必ずサンドボックスで走る（§4.2）、前後比較の範囲（§4.2）、`gate` も `~/.cache` へ書く（§6.1 の記述に無い）。

### ホストの仕組み

| 仕組み | Claude Code | Codex（手元 0.162.1、ソースは main 640a5d9） |
|---|---|---|
| 規則で特定のコマンドをサンドボックスの外で承認なしに実行 | `sandbox.excludedCommands` と allow 規則。文書が「境界ではない。Claude はスクリプトを先に書き換えてから外で走らせられる」と明記（settings-reference、sandbox-setup）。プラグインから配る手段は文書に見当たらない | `~/.codex/rules/*.rules` の `prefix_rule`、`decision = "allow"` は外で承認なし（exec-policy の文書、`core/src/exec_policy.rs` の `bypass_sandbox`）。環境変数の前置や複合コマンドは一致しない。プラグインから配れない（`plugin/src/manifest.rs` に rules が無い） |
| プラグイン同梱の MCP サーバ（stdio） | サンドボックスの外で動く（sandboxing、sandbox-reference）。事前許可は allow 規則 `mcp__plugin_<plugin>_<server>__*`、スキルの `allowed-tools` にも書ける。時間上限は全体で約28時間、無応答・無進捗で30分（stdio）。対話では2分で背景へ移る | 本体の子プロセスとして、サンドボックスの外で動く（`rmcp-client/src/stdio_server_launcher.rs`）。注釈の無いツールは承認が要る。事前許可は利用者の設定 `[plugins."<plugin>@<marketplace>".mcp_servers.<server>]` の `default_tools_approval_mode = "approve"`（マニフェストで宣言できるかは未確認）。時間上限の既定は文書で60秒、ソースで300秒（`tool_timeout_sec` で変更） |
| 外で常駐するプロセスとの通信 | Linux では Unix ソケットを全開にする設定しかない。localhost はコマンドごとに分離 | 通信を遮断したままでは Unix ソケットも localhost も不可（実機で確認） |
| 人間にしか答えられない確認 | ツールの `_meta["anthropic/requiresUserInteraction"] = true` で毎回人間に確認。allow 規則や bypass でも飛ばせず、`claude -p` では拒否（mcp の文書） | 対話では MCP の elicitation で利用者に尋ねる。`codex exec` では自動で取り消す（`exec/src/lib.rs`） |
| `.git` | 書ける（hooks と config を除く） | 読み取り専用。権限プロファイルで `.git = "write"` を置けば書ける（実機で確認） |

未確認: `claude -p` でプラグイン同梱の MCP サーバが読み込まれる条件、Codex 0.162.1 での MCP の時間上限の実値と進捗通知による延長、Codex のプラグインのマニフェストで `approval_mode` を宣言できるか。

## 残りの判断（1件ずつ利用者に問う）

1. 方式: プラグイン同梱の MCP サーバ／ホストの規則で `orgctl` を外に出す／人間が起こす常駐プロセス（作業ツリーのファイルでやり取り）
2. ポリシーをどこから読むか（今は統括がコミットできる HEAD）
3. 人間の承認の受け口
4. 委任先の読み取り権限（確認の bwrap と Codex の実行者が、統括のサンドボックスが隠す認証情報を読める）
5. Issue に参考として載る3つの欠陥（`registered_with_changes` の誤計上、変更0件の合格、`doctor` の bwrap 判定）を同じ改修で扱うか

## 次の着手点

判断「方式」を利用者に提示する。
