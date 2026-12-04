// A question whose answer is one figure: an amount requested, a budget, people served, a
// percentage. Funders ask plenty of these, and a textarea is the wrong box for them -- it
// invites "approximately $50,000 (see budget)" where the form wanted 50000.
//
// What is stored is always plain digits. Dollar signs, commas and percent signs are display,
// so they are stripped on the way in and put back on the way out. That keeps a figure
// comparable, exportable and searchable no matter how the person typed it.

const UNITS = {
  number: { label: 'Just a number', prefix: '', suffix: '', hint: 'e.g. 4200' },
  dollars: { label: 'Dollars', prefix: '$', suffix: '', hint: 'e.g. 50000' },
  percent: { label: 'Percent', prefix: '', suffix: '%', hint: 'e.g. 12.5' },
};

function numberUnit(unit) {
  return UNITS[unit] ? unit : 'number';
}

// Accepts what people actually type -- "$1,250,000", "12.5%", " 4200 " -- and reports whether it
// is one figure. `ok` with a null value means the box was left empty, which is not an error:
// an unanswered question is allowed to stay unanswered.
function parseNumberAnswer(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { ok: true, empty: true, value: null, text: '' };
  const cleaned = s.replace(/[$,\s%]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return { ok: false, empty: false, value: null, text: s };
  return { ok: true, empty: false, value: Number(cleaned), text: cleaned };
}

// For reading: the figure with its grouping and its unit back on. Anything that does not parse
// is handed back untouched rather than hidden -- answers written before a question became a
// number question still have to show up somewhere.
function formatNumberAnswer(raw, unit) {
  const p = parseNumberAnswer(raw);
  if (!p.ok) return String(raw == null ? '' : raw);
  if (p.empty) return '';
  const u = UNITS[numberUnit(unit)];
  return `${u.prefix}${p.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}${u.suffix}`;
}

module.exports = { UNITS, numberUnit, parseNumberAnswer, formatNumberAnswer };

// The question types, in one place, so a bad or missing value from a client falls back to a
// written answer rather than creating a question nothing knows how to render.
const TYPES = ['text', 'upload', 'number'];
function questionType(t) {
  return TYPES.includes(t) ? t : 'text';
}

module.exports.TYPES = TYPES;
module.exports.questionType = questionType;
