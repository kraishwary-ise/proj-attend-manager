import { summarize, weekday } from './calendar.js';
import { statement } from './security.js';
export async function loadQuarter(db, name, today, year, q, admin = false) {
  const month = (q - 1) * 3;
  const iso = (m) => new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
  const start = iso(month),
    end = year === 9999 && month === 9 ? '9999-12-32' : iso(month + 3);
  const entries = {};
  const defaults = {};
  const [holidays, rules, months, attendance, plans] = await db.batch(
    [
      statement('SELECT day FROM holidays WHERE day>=? AND day<?', start, end),
      statement('SELECT * FROM credits'),
      ...(admin
        ? []
        : [
            statement(
              'SELECT month,kind FROM month_defaults WHERE name=? AND month BETWEEN ? AND ?',
              name,
              start.slice(0, 7),
              iso(month + 2).slice(0, 7),
            ),
            statement('SELECT * FROM attendance WHERE name=? AND day>=? AND day<?', name, start, end),
            statement(
              'SELECT * FROM plans WHERE name=? AND day>=? AND day<? AND day>?',
              name,
              start,
              end,
              today,
            ),
          ]),
    ],
    'read',
  );
  if (!admin) {
    for (const row of months.rows) defaults[row.month] = row.kind;
    const until = Date.UTC(year, month + 3, 1);
    for (const date = new Date(start); date < until; date.setUTCDate(date.getUTCDate() + 1)) {
      const day = date.toISOString().slice(0, 10);
      if (weekday(day)) entries[day] = { kind: defaults[day.slice(0, 7)] ?? 'home', implicit: true };
    }
    for (const { day, kind, other } of attendance.rows) entries[day] = { kind, other };
    for (const { day, kind, other } of plans.rows) entries[day] = { kind, other, planned: true };
  }
  for (const { day } of holidays.rows) entries[day] = { kind: 'holiday' };
  const credits = { office: 1, home: 0 };
  for (const row of rules.rows) credits[row.kind] = row.value;
  const boundaries = [start, iso(month + 1), iso(month + 2), end];
  if (admin) return { entries, defaults, today, monthly: null, summary: null, projection: null };
  const totals = (cutoff) => ({
    summary: summarize(start, end, cutoff, entries, credits),
    monthly: [0, 1, 2].map((i) => summarize(boundaries[i], boundaries[i + 1], cutoff, entries, credits)),
  });
  const projection = totals(end);
  function predict(first, last, total) {
    const needed = Math.max(0, Math.ceil(total.eligible * 1.2) / 2 - total.credited);
    let available = 0;
    for (const [day, entry] of Object.entries(entries)) {
      if (day <= today || day < first || day >= last || entry.kind === 'holiday') continue;
      const earned = entry.other
        ? (credits[entry.kind] + credits[entry.other]) / 2
        : credits[entry.kind];
      available += 1 - earned;
    }
    return { needed, available, possible: needed <= available };
  }
  const prediction = {
    summary: predict(start, end, projection.summary),
    monthly: projection.monthly.map((s, i) => predict(boundaries[i], boundaries[i + 1], s)),
  };
  return { entries, defaults, today, ...totals(today), projection, prediction };
}
