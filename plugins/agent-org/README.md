# agent-org

Claude Code と Codex CLI のどちらからでも使える、自律型エージェント組織の運用基盤。人間は、目標と判断基準と権限の範囲を渡す。統括エージェントは、受入基準を確定し、規模とリスクで運用モードを選ぶ。必要なら Claude Code や Codex の実行者へ委任し、実装者から独立した検証と修正を経て報告する。

LLM が担うのは判断だけである。隔離・起動・台帳・ゲート・合否の集約・委任の深さ・重複・試行回数・予算・人間承認の要るパスは、決定論的ディスパッチャ `orgctl` が強制する。

## 中身

| 資産 | 役割 |
|---|---|
| スキル `orchestrate` | 統括の手順。受入基準の確定 → モード選択（M0〜M3）→ 実装か委任 → 独立検証 → 修正 → 報告 |
| スキル `delegate` | 組織を組まずに、1つの作業の委任か、1つの変更の独立検証だけを行う入口 |
| `scripts/orgctl.mjs` | 決定論的ディスパッチャ。Node 20 以上、依存なし。git を要する |
| `schemas/` | タスク仕様・実行結果・検証の判定の JSON Schema |
| `references/task-spec.md` | タスク仕様と受入基準の書き方 |

スキル `delegate` は、組織を組まない単発の使い方（「この変更を Codex に検証させる」）の入口である。統括の手順の全体を経ずに起動できるよう、`orchestrate` と分けて置く。

## 前提

- git のリポジトリの中で使う。`orgctl` は、作業ツリーの根の `.agent-org/` に台帳を作り、`.git/info/exclude` で追跡から外す。worktree と検証の写しは、作業ツリーの外の `~/.cache/agent-org/`（`XDG_CACHE_HOME`・`AGENT_ORG_WORKTREE_ROOT` で変更可）に作る。
- 実行基盤として、`claude`（Claude Code）と `codex`（Codex CLI）のどちらか、または両方が `PATH` に在り、認証済みであること。
- Claude Code を実行者・検証者に使うには、Claude Code のサンドボックスが要る。Linux では `bubblewrap` と `socat` を入れる（macOS は不要）。使えない環境では、`orgctl` は Claude の起動を拒む（下の「保証の表」）。

```bash
node <プラグインの根>/scripts/orgctl.mjs doctor
```

`doctor` は、実行基盤の有無と版、必要なフラグの欠落、サンドボックスの可否、ポリシーの出所、`.git` へ書けるかを表示する。

## 導入

### Claude Code

```
/plugin marketplace add kuchita-el/claude-shared-skills
/plugin install agent-org@claude-shared-skills
```

`/agent-org:orchestrate <目標>` で統括を始める。ヘッドレスで回すときは、`claude -p` にスキルの起動を含めた目標を渡す。統括の Claude Code には、`node .../orgctl.mjs` の実行の許可が要る（スキルの `allowed-tools` が事前に許可する）。

### Codex CLI

配布元リポジトリを marketplace として登録し、`codex plugin add agent-org@claude-shared-skills` で導入する。配布元の作業ツリーから試すときは、配布元の `run-codex-local.sh` が全プラグインを開発用のホームへ導入する。

Codex を統括にするときの注意:

- Codex のサンドボックス（`workspace-write`）の中では、`.git` が読み取り専用で、外部への通信もできない（codex-cli 0.173.0 で実測）。`orgctl` は worktree を作り、コミットし、別プロセスの CLI を起動するので、サンドボックスの外で実行する必要がある。
- 対話の Codex では、`orgctl` の実行をサンドボックスの外で行う承認を、その都度与える。セッション全体のサンドボックスを外す（`danger-full-access`）より、権限の拡大が `orgctl` の実行に限られる。
- `codex exec`（ヘッドレス）は承認を求めない。統括をヘッドレスの Codex で回すには、利用者がサンドボックスを外して起動する判断が要る。これは統括のセッション全体の権限を広げるので、信頼できるリポジトリに限る。

## ポリシー

人間が書く。リポジトリの根の `agent-org.policy.json`（コミット済みのもの）と、利用者のホーム配下の `~/.config/agent-org/policy.json` を、この順で重ねる。作業ツリーで書き換えただけの内容は効かない（`orgctl status` が `policy_drift` で知らせる）。登録したタスクには、登録時のポリシーが固定される。

```json
{
  "max_attempts": 3,
  "max_parallel": 3,
  "max_launches": 40,
  "timeout_sec": 1800,
  "budget_usd": 5,
  "run_budget_usd": 50,
  "engines": { "claude": { "model": "sonnet", "effort": "medium" }, "codex": { "model": "", "effort": "medium" } },
  "required_checks": ["npm test"],
  "decision_criteria": ["既存の公開 API と機械可読な出力の形式を壊さない", "迷ったら変更を小さくする"],
  "network_allow": [],
  "protected_paths": ["agent-org.policy.json"],
  "require_human": [".github/", "agent-org.policy.json", "migrations/"]
}
```

| 項目 | 既定 | 意味 |
|---|---|---|
| `max_depth` | 1 | 委任の深さの上限（統括→実行の2層） |
| `max_attempts` | 3 | 1タスクの実行と検証の、それぞれの試行の上限 |
| `max_parallel` | 3 | 同時に実行中にできるタスク数 |
| `max_launches` / `run_budget_usd` | 40 / 50 | 台帳全体の起動回数と費用の上限。`orgctl archive` で計上を新しく始める |
| `timeout_sec` / `budget_usd` | 1800 / 5 | 1回の起動の時間と費用の上限（費用は Claude だけが強制できる） |
| `engines` | 空 | エンジンごとの既定のモデルと推論の強さ |
| `required_checks` | なし | 全タスクの客観ゲートに必ず足すコマンド |
| `decision_criteria` | なし | 人間が定めた判断基準。統括・実行者・検証者のプロンプトに渡る |
| `network_allow` | なし | 実行者の Bash に許す通信先（Claude はドメイン単位、Codex は有無だけ） |
| `allow_unsandboxed_claude` | false | Claude のサンドボックスが使えない環境で、Claude の起動を許すか |
| `protected_paths` | ポリシーファイル | 実行者が変えてはならないパス |
| `require_human` | `.github/`、ポリシーファイル | 統合に人間の承認を要するパス |

## 保証の表

| 保証 | Claude Code（実行・検証） | Codex CLI（実行・検証） |
|---|---|---|
| 書き込みを worktree に閉じる | サンドボックス（Bash）と acceptEdits（編集の道具）。サンドボックスが無ければ起動を拒む | `workspace-write` のサンドボックス |
| `.git` と台帳を守る | worktree の外なのでサンドボックスが拒む | `.git` は読み取り専用 |
| ネットワーク | `network_allow` のドメインだけ | 既定で遮断。`network_allow` が空でなければ全面許可 |
| 入れ子の委任の禁止 | 深さの環境変数、`orgctl` の拒否、PATH の代役、権限指定、ネットワークの遮断 | 深さの環境変数、`orgctl` の拒否、PATH の代役、ネットワークの遮断 |
| 1回の起動の費用の上限 | `--max-budget-usd` | 無し（時間の上限で打ち切る） |
| 統括の作業ツリーへの書き込みの検知 | 実行の前後の比較 | 同左 |

## 台帳

`.agent-org/runs/<タスクID>/` に、登録時の仕様（`task.json`）、状態（`state.json`）、出来事（`events.jsonl`）を置く。試行ごとに、プロンプト・生の出力・結果・ゲートのログ・判定も置く。統括が止まっても、`orgctl status` が中断を検知し、再開した統括が同じ ID でやり直す。

## 人格設定

人格・口調の設定は、このプラグインに含めない。置くなら、利用者のホーム配下の指示ファイルに置き、統括の対話セッションにだけ効かせる。`orgctl` は委任先へのプロンプトをタスク仕様とポリシーの判断基準だけから組み立てるので、人格の設定は実行者・検証者に届かない。

## 既知の制約

- Claude Code の実行者は、サンドボックスの書き込み許可に含まれる一時領域へは書ける。統括の作業ツリーへの書き込みは前後比較で検知するが、それ以外の場所への書き込みは、サンドボックスの設定の範囲で防がれるだけである。
- Codex を実行基盤にした委任は、この環境の評価では実モデルで動かしていない（認証情報が無かった）。`orgctl` のアダプタの引数と出力の扱いは試験で確かめ、サンドボックスの挙動は実測した。
- 組織化は、単一エージェントで足りる小さなタスクでは品質を上げず、費用と時間を増やす。委任（M2）は特に高い。小さな変更には M0（自ら実装し、`orgctl gate` だけを通す）を使う。
- 中断したタスクは、エンジンのセッションを再開せず、worktree のコミット済みの状態から新しい試行として走り直す。
