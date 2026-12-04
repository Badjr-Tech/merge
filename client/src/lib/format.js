export function formatDate(d, opts) {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, opts || { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(d) {
  if (!d) return '';
  return new Date(d).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function daysUntil(d) {
  if (!d) return null;
  const ms = new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0);
  return Math.round(ms / 86400000);
}

export function dueLabel(d) {
  const n = daysUntil(d);
  if (n === null) return null;
  if (n < 0) return { text: `${Math.abs(n)}d overdue`, tone: 'danger' };
  if (n === 0) return { text: 'Due today', tone: 'gold' };
  if (n <= 7) return { text: `Due in ${n}d`, tone: 'gold' };
  return { text: `Due ${formatDate(d, { month: 'short', day: 'numeric' })}`, tone: 'gray' };
}

export const STATUS = {
  draft: { label: 'Draft', tone: 'gray' },
  pending_approval: { label: 'Awaiting approval', tone: 'gold' },
  approved: { label: 'Approved', tone: 'green' },
  rejected: { label: 'Needs changes', tone: 'danger' },
  completed: { label: 'Completed', tone: 'indigo' },
};

export function projectStatus(project) {
  if (project.isCompleted) return STATUS.completed;
  return STATUS[project.status] || STATUS.draft;
}

export const Q_STATUS = {
  pending: { label: 'Not started', tone: 'gray' },
  'in-progress': { label: 'In progress', tone: 'periwinkle' },
  'in-review': { label: 'In review', tone: 'gold' },
  completed: { label: 'Answered', tone: 'indigo' },
  submitted: { label: 'Submitted', tone: 'green' },
};

export function questionStatus(q) { return Q_STATUS[q.status] || Q_STATUS.pending; }

export function displayName(u) {
  if (!u) return 'Unassigned';
  return u.name || u.username || u.email || 'Unknown';
}

export function initials(u) {
  const n = displayName(u);
  return n.split(/\s+/).map(p => p[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '?';
}

export function wordCount(text) {
  if (!text) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function charCount(text) { return text ? text.length : 0; }

// ---- Number questions ----------------------------------------------------------------------
//
// Some funder questions want one figure: amount requested, total budget, people served, a
// percentage. The stored answer is always plain digits; the unit is how it reads back. Kept in
// step with server/utils/numbers.cjs, which enforces the same rule on the way in.

export const NUMBER_UNITS = {
  number: { label: 'Just a number', prefix: '', suffix: '', hint: 'e.g. 4200', asks: 'Asks for one number', short: 'A number' },
  dollars: { label: 'Dollars', prefix: '$', suffix: '', hint: 'e.g. 50000', asks: 'Asks for a dollar amount', short: 'A dollar amount' },
  percent: { label: 'Percent', prefix: '', suffix: '%', hint: 'e.g. 12.5', asks: 'Asks for a percentage', short: 'A percentage' },
};

export function numberUnit(unit) { return NUMBER_UNITS[unit] ? unit : 'number'; }

export function parseNumberAnswer(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { ok: true, empty: true, value: null, text: '' };
  const cleaned = s.replace(/[$,\s%]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return { ok: false, empty: false, value: null, text: s };
  return { ok: true, empty: false, value: Number(cleaned), text: cleaned };
}

// Anything that will not parse is shown as it was stored rather than hidden: an answer written
// before its question became a number question still has to be readable.
export function formatNumberAnswer(raw, unit) {
  const p = parseNumberAnswer(raw);
  if (!p.ok) return String(raw == null ? '' : raw);
  if (p.empty) return '';
  const u = NUMBER_UNITS[numberUnit(unit)];
  return `${u.prefix}${p.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}${u.suffix}`;
}

// What a question's answer looks like to a reader, whatever type it is.
export function answerText(q) {
  if (!q) return '';
  if (q.type === 'number') return formatNumberAnswer(q.answer, q.numberUnit);
  return String(q.answer == null ? '' : q.answer);
}

export function limitCheck(answer, maxLimit, limitUnit) {
  const limit = Number(maxLimit) || 0;
  const unit = (limitUnit || '').startsWith('char') ? 'characters' : 'words';
  const count = unit === 'characters' ? charCount(answer) : wordCount(answer);
  return { count, limit, unit, over: limit > 0 && count > limit };
}

export function projectProgress(project) {
  const qs = project.questions || [];
  const total = qs.length;
  // Past proposals land as 'completed' — they are written, just never routed through submit.
  const done = qs.filter(q => q.status === 'submitted' || q.status === 'completed').length;
  return { total, done, pct: total ? Math.round((done / total) * 100) : 0 };
}

// ---- Calendar export ----
function ymd(d) {
  const x = new Date(d);
  return `${x.getFullYear()}${String(x.getMonth() + 1).padStart(2, '0')}${String(x.getDate()).padStart(2, '0')}`;
}

export function googleCalendarUrl(project) {
  if (!project || !project.deadlineDate) return null;
  const start = new Date(project.deadlineDate);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  const link = `${window.location.origin}/app/projects/${project.id}`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `Grant due: ${project.name}`,
    dates: `${ymd(start)}/${ymd(end)}`,
    details: `Deadline for "${project.name}" in Merge.\n${link}`,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

// The kickoff is a meeting at a time, not an all-day deadline, so it needs timed stamps
// rather than the date-only ones the due date uses. An hour is the usual length.
function utcStamp(d) {
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}00Z`;
}

export function kickoffCalendarUrl(project, kickoffAt) {
  if (!project || !kickoffAt) return null;
  const start = new Date(kickoffAt);
  if (Number.isNaN(start.getTime())) return null;
  const end = new Date(start.getTime() + 3600000);
  const link = `${window.location.origin}/app/projects/${project.id}`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `Grant kickoff: ${project.name}`,
    dates: `${utcStamp(start)}/${utcStamp(end)}`,
    details: `Kickoff call for "${project.name}". Bring what you think this proposal should argue; notes go on the Kickoff tab.\n${link}`,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function kickoffIcsDataUrl(project, kickoffAt) {
  if (!project || !kickoffAt) return null;
  const start = new Date(kickoffAt);
  if (Number.isNaN(start.getTime())) return null;
  const end = new Date(start.getTime() + 3600000);
  const esc = (x) => String(x).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Merge//Grant kickoff//EN', 'BEGIN:VEVENT',
    `UID:merge-kickoff-${project.id}@merge`, `DTSTAMP:${utcStamp(new Date())}`, `DTSTART:${utcStamp(start)}`, `DTEND:${utcStamp(end)}`,
    `SUMMARY:${esc(`Grant kickoff: ${project.name}`)}`,
    `DESCRIPTION:${esc(`Kickoff call for ${project.name} in Merge. ${window.location.origin}/app/projects/${project.id}`)}`,
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`;
}

export function icsDataUrl(project) {
  if (!project || !project.deadlineDate) return null;
  const start = new Date(project.deadlineDate);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Merge//Grant deadlines//EN', 'BEGIN:VEVENT',
    `UID:merge-${project.id}@merge`, `DTSTAMP:${ymd(new Date())}T000000Z`, `DTSTART;VALUE=DATE:${ymd(start)}`, `DTEND;VALUE=DATE:${ymd(end)}`,
    `SUMMARY:${esc(`Grant due: ${project.name}`)}`, `DESCRIPTION:${esc(`Deadline for ${project.name} in Merge. ${window.location.origin}/app/projects/${project.id}`)}`,
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`;
}
