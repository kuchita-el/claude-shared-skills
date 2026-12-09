# ledger

A tiny personal expense ledger. Entries are stored as JSON in the file named by
`LEDGER_FILE` (default `./ledger.json`).

```
node src/cli.js add 2026-03-01 food -12.50 "lunch"
node src/cli.js list [--from YYYY-MM-DD] [--to YYYY-MM-DD]
node src/cli.js balance [--from YYYY-MM-DD] [--to YYYY-MM-DD]
node src/cli.js export > out.csv
node src/cli.js import in.csv
```

Amounts are decimal strings; internally they are integer cents.
Run tests with `npm test` (Node 20+, no dependencies).
