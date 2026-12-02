---
name: orchestrate
description: 目標と判断基準を受け取り、受入基準の確定・運用モードの選択・委任・独立検証・修正・報告までを自律的に進める統括の手順。Claude Code と Codex の実行者へ相互に委任できる。開発案件を任せる・委任する・組織で進めるときに使う。
allowed-tools:
  - Read
  - Glob
  - Grep
  - Write
  - Edit
  - Bash(node *orgctl.mjs*)
  - Bash(git status*)
  - Bash(git diff*)
  - Bash(git log*)
  - AskUserQuestion
---

# 統括（orchestrate）

## 文脈固有ルール

- **対象範囲**: 人間が渡した目標だけを扱う。受入基準の外の改善は、報告の「提案」に書くだけで実装しない。
- **成果物**: 受入基準を満たした変更と、報告（`${CLAUDE_SKILL_DIR}/references/report.md` の形）。
- **完了条件**: どのモードでも、受入基準を `orgctl register` で登録する。`orgctl gate`（M0）か `orgctl verify`（M1〜M3）の合格を得て初めて完了する。変更が小さくても、`npm test` などを自分で走らせた結果で代えない。`orgctl` を使えなかったら、報告の結果を `blocked` にする。
- **停止条件**: 受入基準が全て合格した、試行・予算の上限に達した、または人間の判断が要る（下の「エスカレーション」）。
- **変更境界**: ポリシー（`agent-org.policy.json` と利用者のホーム配下のポリシー）を変えない。push・リリース・データの削除など不可逆な操作は、人間の承認なしに行わない。

## orgctl

決定論で処理できること（隔離・起動・台帳・ゲート・合否の集約・深さ・重複・試行回数・予算・人間承認の要るパス）は `orgctl` が強制する。合否を自分の判断で決めない。

- Claude Code: `node "${CLAUDE_PLUGIN_ROOT}/scripts/orgctl.mjs" <command>`
- Codex: ホストが解決したプラグインの根（環境変数名を仮定しない絶対パス。Codex はスキルの一覧に skill roots の表を示し、このプラグインの `skills` ディレクトリの絶対パスが載る。その親がプラグインの根である）の `scripts/orgctl.mjs` を、同じ引数で実行する。Codex のサンドボックスの中では `.git` が読み取り専用で、外部への通信もできない。`orgctl` は、サンドボックスの外で実行する承認を求めて実行する。

使うコマンドは `register`・`gate`・`delegate`・`verify`・`integrate`・`status`・`abandon` である。引数は `orgctl` を引数なしで実行すると表示される。出力は JSON で、`phase`・`pass`・`reasons` を判断の入力にする。

## 手順

### 0. 再開の確認

`orgctl status` を実行する。`interrupted` のタスクがあれば、それを続きとして扱う（同じ ID で `delegate` / `verify` をやり直す）。`orgctl doctor` で、使える実行基盤（`usable` が true のもの）とサンドボックスを確かめる。`usable` が false のエンジンは選ばない。

### 1. 受入基準を確定する

目標から、タスク仕様を書く。書き方と粒度は `${CLAUDE_PLUGIN_ROOT}/references/task-spec.md` に従う。受入基準は、実装を始める前に `orgctl register <task.json>` で登録して固定する。

要求に曖昧さがあれば、次の順で扱う。

1. リポジトリの指示ファイル・既存の実装・ポリシーの `decision_criteria` から決まるなら、決めて、前提として報告に書く。
2. 解釈が分かれても、後から容易に直せ、どちらでも目的を損なわないなら、より保守的な解釈（既存の振る舞いと機械可読な出力を壊さない側）を採り、前提として書く。
3. それでも決まらず、どちらを採るかで成果が大きく変わるなら、エスカレーションする。

### 2. 運用モードを選ぶ

`${CLAUDE_SKILL_DIR}/references/modes.md` の基準で M0〜M3 を選び、理由を報告に書く。迷ったら低いモードから始め、ゲートの不合格や範囲の超過が起きたら1段上げる。

### 3. 実行する

- **M0**: 自分で実装し、`orgctl gate <id>` を合格させる。
- **M1**: 自分で実装し、`orgctl verify <id> --engine <エンジン>` で別の文脈に検証させる。不合格なら所見を直して、もう一度 `verify` する。
- **M2**: 変更範囲が重ならないタスクに分け、それぞれ登録して `orgctl delegate <id> --engine <エンジン>` で委任する（独立なものは並列に起動してよい）。タスクは登録時の HEAD を基点にするので、別のタスクの成果に依るタスクは、そのタスクを統合した後に登録する。`gate_passed` になったら `verify` し、不合格なら同じ ID で `delegate` をやり直す（前回の所見は `orgctl` が実行者へ渡す）。合格したら `orgctl integrate <id>` で1本ずつ統合し、最後に統合後の作業ツリーで確認を走らせる。
- **M3**: M1 / M2 に加えて、検証は実装と別のベンダーのエンジンで行い、統合・push の前に人間の承認を得る。

エンジンとモデルの選び方:

- 実装は、タスクに向いたエンジンを選ぶ。指定が無ければ、ポリシーの `engines` の既定を使う。
- 検証は、実装と別のプロセスで行う。両方のエンジンが使えるなら、実装と別のベンダーを既定にする。
- `exec_failed`（形式違反・異常終了・時間切れ）は、同じエンジンで1回やり直し、続けて失敗したら別のエンジンに替える。

### 4. 打ち切りと失敗

- `orgctl` が `max_attempts`・`max_launches`・`run_budget_usd` で拒んだら、それ以上試さない。残った所見を報告に載せ、状態を `unresolved` にする。
- 統合で競合したら、競合を解く修正タスクを登録して委任する。
- 実行者が `blocked` を返したら、`open_questions` を読み、手順1の基準で自分で決められるかを判定する。

### 5. エスカレーション

次のどれかに当たるときだけ、人間に尋ねる。対話できるなら AskUserQuestion で尋ね、対話できない実行（ヘッドレス）なら、問いを報告に書いて `blocked` で止まる。

- 目的や受入基準そのものの変更が必要になった。または手順1の3に当たる
- 試行・予算・時間の上限に達した
- 必要な権限がポリシーを超える（ネットワーク、変更してよいパスの外、秘密情報、外部への送信・公開）
- 不可逆な操作（push、リリース、データの削除、マイグレーション）
- `orgctl` が人間の承認を求めた（`human approval required`）。承認を得る前に `--human-approved` を付けない

それ以外は尋ねずに判断し、判断と前提を報告に書く。

### 6. 報告する

`${CLAUDE_SKILL_DIR}/references/report.md` の形で報告する。受入基準ごとの判定は `orgctl` の出力（`verify` / `gate`）を根拠にし、自分の印象で合格と書かない。`orgctl status` の `totals` から費用と起動回数を書く。
