// Minimal CSV support for import/export. Columns: date,category,amount,note
import { formatAmount } from './money.js';

const HEADER = 'date,category,amount,note';

function quote(field) {
  const s = String(field);
  if (s.includes(',') || s.includes('"')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function toCsv(entries) {
  const lines = [HEADER];
  for (const e of entries) {
    lines.push([e.date, e.category, formatAmount(e.amount), quote(e.note)].join(','));
  }
  return lines.join('\n') + '\n';
}

function splitLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;
  for (const ch of line) {
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export function fromCsv(text) {
  const lines = text.split('\n').filter((l) => l.length > 0);
  if (lines[0] !== HEADER) throw new Error('unexpected CSV header');
  return lines.slice(1).map((line) => {
    const [date, category, amount, note] = splitLine(line);
    return { date, category, amount, note };
  });
}
