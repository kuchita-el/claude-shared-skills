---
name: delegate
description: 組織を組まずに、1つの作業を Claude Code か Codex の別プロセスへ委任する、または既存の変更を別の文脈・別ベンダーに独立検証させる。別のエージェントに任せる・Codex に検証させる・セカンドオピニオンを取るときに使う。
allowed-tools:
  - Read
  - Write
  - Bash(node *orgctl.mjs*)
  - Bash(git status*)
  - Bash(git diff*)
---

# 単発の委任・独立検証（delegate）

## 文脈固有ルール

- **対象範囲**: 依頼された1つの作業か、1つの変更の検証だけを扱う。分解や複数タスクの統合が要るなら、スキル `orchestrate` を使う。
- **成果物**: `orgctl` の出力に基づく結果の要約（合否・所見・費用）。
- **停止条件**: 委任または検証が1回終わった。`orgctl` が拒んだ。
- **変更境界**: ポリシーを変えない。`--human-approved` は、人間の承認を得たときだけ付ける。

## orgctl

- Claude Code: `node "${CLAUDE_PLUGIN_ROOT}/scripts/orgctl.mjs" <command>`
- Codex: ホストが解決したプラグインの根（環境変数名を仮定しない絶対パス。Codex はスキルの一覧に skill roots の表を示し、このプラグインの `skills` ディレクトリの絶対パスが載る。その親がプラグインの根である）の `scripts/orgctl.mjs` を、同じ引数で、サンドボックスの外で実行する承認を求めて実行する。

## 手順

1. 依頼から、タスク仕様（JSON）を書く。項目と受入基準の書き方は、`${CLAUDE_PLUGIN_ROOT}/references/task-spec.md` に従う。必須の項目は `id`・`goal`・`acceptance`・`allowed_paths`・`checks` である。
2. `orgctl register <task.json>` で登録する。
3. 依頼に応じて1つを実行する。
   - **作業の委任**: `orgctl delegate <id> --engine claude|codex [--model M] [--effort E]`。`gate_passed` なら、続けて `orgctl verify <id> --engine <別のエンジン>` で検証する。合格したら `orgctl integrate <id>` で取り込む。
   - **既存の変更の検証**: 作業ツリーの変更（未コミットを含む）を、`orgctl verify <id> --engine claude|codex` で検証する。変更を始める前に登録していなければ、出力の `registered_with_changes` が true になる。その旨を結果に書く。
4. `orgctl` の出力の `phase`・`pass`・`reasons`・`issues` をそのまま根拠にして、結果を返す。不合格の所見を直すかは、依頼者に任せる（依頼が修正まで含むときだけ直す）。
