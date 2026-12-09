# agent-org-dispatch

agent-org の決定論的ディスパッチャ（`orgctl`）が、統括のホストに依らず同じ契約で委任・検証・ゲート・統合を行うことの、compatibility matrix 用の再現 fixture。

- 再現: `scripts/tests/agent-org-orgctl.bats`。実行基盤（claude / codex）を偽物に差し替え、両エンジンへの引数の写像、深さ・重複・試行・時間・範囲・人間承認の強制、判定の集約を確かめる。
- Codex の `workspace-write` サンドボックスが `.git` を読み取り専用にし、外部への通信を遮断することは、codex-cli 0.173.0 の `codex sandbox` で実測した（2026-12-02）。このため、Codex を統括にするときは `orgctl` をサンドボックスの外で実行する（host adapter）。
