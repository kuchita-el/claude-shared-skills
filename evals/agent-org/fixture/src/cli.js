#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { load, save } from './storage.js';
import { addEntry, filterByDate, balance, sortByDate } from './ledger.js';
import { formatAmount } from './money.js';
import { toCsv, fromCsv } from './csv.js';

function parseFlags(args) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      flags[args[i].slice(2)] = args[i + 1];
      i++;
    } else {
      rest.push(args[i]);
    }
  }
  return { flags, rest };
}

export function run(argv, out = (s) => process.stdout.write(s)) {
  const [command, ...args] = argv;
  const { flags, rest } = parseFlags(args);
  const data = load();
  switch (command) {
    case 'add': {
      const [date, category, amount, note] = rest;
      data.entries = addEntry(data.entries, { date, category, amount, note });
      save(data);
      out('ok\n');
      return 0;
    }
    case 'list': {
      const entries = sortByDate(filterByDate(data.entries, flags));
      for (const e of entries) {
        out(`${e.date}  ${e.category.padEnd(12)} ${formatAmount(e.amount).padStart(10)}  ${e.note}\n`);
      }
      return 0;
    }
    case 'balance': {
      out(formatAmount(balance(filterByDate(data.entries, flags))) + '\n');
      return 0;
    }
    case 'export': {
      out(toCsv(sortByDate(data.entries)));
      return 0;
    }
    case 'import': {
      const rows = fromCsv(readFileSync(rest[0], 'utf8'));
      for (const row of rows) data.entries = addEntry(data.entries, row);
      save(data);
      out(`imported ${rows.length}\n`);
      return 0;
    }
    default:
      out(`unknown command: ${command}\n`);
      return 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = run(process.argv.slice(2));
}
