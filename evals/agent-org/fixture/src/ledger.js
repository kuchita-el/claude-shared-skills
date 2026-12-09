import { parseAmount } from './money.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function createEntry({ date, category, amount, note = '' }) {
  if (!DATE.test(date)) throw new Error(`invalid date: ${date}`);
  if (!category || /\s/.test(category)) throw new Error(`invalid category: ${category}`);
  const cents = typeof amount === 'number' ? amount : parseAmount(amount);
  return { date, category, amount: cents, note };
}

export function addEntry(entries, entry) {
  return [...entries, createEntry(entry)];
}

// Returns entries whose date is within [from, to]. Either bound may be omitted.
export function filterByDate(entries, { from, to } = {}) {
  return entries.filter((e) => {
    if (from && e.date < from) return false;
    if (to && e.date >= to) return false;
    return true;
  });
}

export function balance(entries) {
  return entries.reduce((sum, e) => sum + e.amount, 0);
}

export function sortByDate(entries) {
  return [...entries].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
