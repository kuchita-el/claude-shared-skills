# agent-org の評価ハーネス

`agent-org` の組織化を、単独の Claude Code・単独の Codex と比べるための道具である。評価の設計と結果は `docs/development/agent-org/evaluation.md` が持つ。

## 中身

| 資産 | 役割 |
|---|---|
| `run-eval.mjs` | 構成ごとにタスクを実行し、隠しテストで受入を判定して集計する |
| `fixture/` | 題材。依存の無い小さな台帳アプリと、Node の組み込みのテスト |
| `tasks/<名前>/` | タスクの依頼文（`prompt.md`）と、エージェントから見えない隠しテスト（`hidden/`） |

## 回し方

```bash
node evals/agent-org/run-eval.mjs run --tasks t9-recurring,t10-import-dedupe --arms single,org,org-m2 --reps 1 --out <結果の置き場>
node evals/agent-org/run-eval.mjs report --out <結果の置き場>
```

`--model`・`--effort` で統括の実行条件を、`--exec-model` で委任先のモデルを変える。いまは Claude Code の構成だけを回せる。単独の Codex を比べる構成は、まだ無い。

## 保守の方針

- CI では動かさず、保証もしない。実モデルを呼ぶため、費用と認証情報が要る。
- 評価を回すときに、動かなければ直す。`orgctl` やスキルの変更に、同じ変更で追随させることは求めない。
- 生の記録（各実行の `record.json`・最終報告・差分）は、リポジトリに残さない。
