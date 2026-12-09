import { readFileSync, writeFileSync, existsSync } from 'node:fs';

export function ledgerPath() {
  return process.env.LEDGER_FILE || './ledger.json';
}

export function load(path = ledgerPath()) {
  if (!existsSync(path)) return { entries: [] };
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function save(data, path = ledgerPath()) {
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
}
