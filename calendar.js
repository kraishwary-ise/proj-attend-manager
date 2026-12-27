import { check } from './security.js';
export const attendanceKinds = ['office', 'home', 'casual', 'sick', 'vacation'];
export function weekday(day) {
  if (typeof day !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(day)) return false;
  const date = new Date(day);
  return date.getUTCDay() >= 1 && date.getUTCDay() <= 5 && date.toISOString().startsWith(day);
}
function periods(entry) {
  if (!entry) return [];
  return entry.other ? [entry.kind, entry.other] : [entry.kind];
}
export function summarize(start, end, today, entries, credits) {
  let eligible = 0,
    credited = 0;
  const date = new Date(start);
  for (
    let day = start;
    date.getUTCFullYear() <= 9999 && day < end && day <= today;
    day = date.toISOString().slice(0, 10)
  ) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (!weekday(day)) continue;
    eligible++;
    const parts = periods(entries[day]);
    for (const kind of parts) credited += credits[kind] / parts.length;
  }
  const percent = eligible ? (100 * credited) / eligible : null;
  return { eligible, credited, percent, met: eligible ? percent >= 60 : null };
}

export function validateEntry(kind, other) {
  check(attendanceKinds.includes(kind));
  check(
    other === null || (['casual', 'vacation'].includes(kind) && ['office', 'home'].includes(other)),
    'Invalid half-day combination.',
  );
}
