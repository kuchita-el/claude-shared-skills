# software-factory

> **実験的なプラグインである。** 利用者が明示して入れない限り、何も起きない。
>
> - 手順は、1つの製品で3件の変更を下書き PR まで進めた経験から書いた。ほかの製品では試していない。
> - 出し手への聞き方の全体など、まだ試していない決まりには、本文で【未検証】と付けている。
> - Codex での動作は確かめていない。

Issue を1件受けて、人がマージするか判断できる下書き PR を出すまでの手順を提供する。人は業務の方針とマージを決め、AI はそれ以外を進める。

## 中身

| 資産 | 役割 |
|---|---|
| `skills/issue-to-pr/SKILL.md` | 手順の本体。受付、方針、書類、規則の書き起こし、実装、検査、別の AI の確かめ、下書き PR |
| `skills/issue-to-pr/references/asking.md` | 出し手への聞き方と例 |
| `skills/issue-to-pr/references/holes.md` | これまでに見つかった穴の一覧 |
| `skills/issue-to-pr/references/pr-body.md` | PR の本文に書くこと |
| `skills/issue-to-pr/references/product-settings.md` | 製品の設定に書く項目 |

## 導入

```
/plugin marketplace add kuchita-el/claude-shared-skills
/plugin install software-factory@claude-shared-skills
```

`/software-factory:issue-to-pr <Issue の番号>` で始める。

検査のコマンドや書類の置き場は製品ごとに違うので、製品のリポジトリに設定のファイルを1つ置き、`CLAUDE.md` か `AGENTS.md` から指す。書く項目は `skills/issue-to-pr/references/product-settings.md` にある。設定が無くても動くが、毎回リポジトリから調べ直す。

## 前提と権限

- 別の文脈の AI（サブエージェント）を起動できること。起動できなければ、手順は止まる
- push と PR の作成は、スキルの事前の許可に入れていない。利用者の許可の設定に従う
- 似た製品の決め方を調べるウェブ検索も、事前の許可に入れていない
- マージ、下書きの解除、既定のブランチへの push は行わない
