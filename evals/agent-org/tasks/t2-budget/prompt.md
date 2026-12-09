カテゴリ別の月次予算機能を追加してほしい。

- `budget set <category> <amount>` で予算を設定する（同じ台帳ファイルに保存し、再設定で上書き）。
- `budget report <YYYY-MM>` で、予算を設定した各カテゴリについて、その月の支出と予算を出す。支出は、その月のそのカテゴリの負の金額の絶対値の合計。正の金額（収入・返金）は支出に数えない。
- 出力はカテゴリ名の昇順で1行1カテゴリ、形式は `<category>: spent <支出> / budget <予算> (<残り> left)`。超過しているときは `(over by <超過額>)`。金額は既存の表示形式（例 `12.50`）。
- ライブラリとして `src/budget.js` に `budgetReport(entries, budgets, month)` を公開し、`[{ category, budget, spent, remaining }]`（金額はセント単位の整数、remaining は budget - spent）をカテゴリ名の昇順で返す。`budgets` は `{ [category]: cents }`。
