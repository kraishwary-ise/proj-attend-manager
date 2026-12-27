import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { summarize, weekday } from './calendar.js';
import { check } from './security.js';

const labels = {
  office: 'Office',
  home: 'Work from home',
  casual: 'Casual leave',
  vacation: 'Vacation',
  sick: 'Sick leave',
  holiday: 'Public holiday',
};
const teal = rgb(0.07, 0.31, 0.29),
  ink = rgb(0.1, 0.21, 0.22),
  muted = rgb(0.32, 0.42, 0.42),
  pale = rgb(0.93, 0.97, 0.95);
function score(s) {
  return s.eligible
    ? `${s.percent.toFixed(2)}%   |   ${s.credited}/${s.eligible} days   |   ${s.met ? 'Target met' : 'Below target'}`
    : 'N/A';
}
export async function renderPdf(file, name, start, holidays, rules) {
  const { scope, exportedOn: today } = file;
  const defaults = new Map(file.defaults.map((r) => [r.month, r.kind]));
  const saved = new Map([...file.attendance, ...file.plans].map((r) => [r.day, r]));
  const shared = new Set(holidays.map((r) => r.day));
  const credits = { office: 1, home: 0, ...Object.fromEntries(rules.map((r) => [r.kind, r.value])) };
  const months = new Set([...defaults.keys(), ...[...saved.keys()].map((d) => d.slice(0, 7))]);
  if (scope !== 'all')
    for (let i = 0; i < 3; i++)
      months.add(start.slice(0, 5) + String(Number(start.slice(5)) + i).padStart(2, '0'));
  if (!months.size) months.add(today.slice(0, 7));
  check(months.size <= 240, 'PDF exceeds 240 months. Choose a quarter or download JSON.', 413);
  const pdf = await PDFDocument.create();
  pdf.setTitle('Daymark attendance | ' + scope);
  const regular = await pdf.embedFont(StandardFonts.Helvetica),
    bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const allMonths = [...months].sort();
  const entries = {};
  const reports = allMonths.map((month) => {
    const days = [];
    for (let i = 1; i <= 31; i++) {
      const day = month + '-' + String(i).padStart(2, '0');
      if (!weekday(day)) continue;
      days.push(day);
      entries[day] = shared.has(day)
        ? { kind: 'holiday' }
        : (saved.get(day) ?? { kind: defaults.get(month) ?? 'home' });
    }
    const from = month + '-01',
      until = month + '-32';
    const actual = summarize(from, until, today, entries, credits);
    const projected = summarize(from, until, until, entries, credits);
    return { month, days, actual, projected };
  });
  const total = (key) => {
    let eligible = 0,
      credited = 0;
    for (const report of reports) {
      eligible += report[key].eligible;
      credited += report[key].credited;
    }
    const percent = eligible ? (credited * 100) / eligible : null;
    return score({ eligible, credited, percent, met: percent >= 60 });
  };
  const overall = total('actual'),
    forecast = total('projected');
  for (const { month, days, actual, projected } of reports) {
    const page = pdf.addPage([595, 842]);
    const text = (value, x, y, size = 10, font = regular, color = ink) =>
      page.drawText(value, { x, y, size, font, color });
    const band = (y, height, color) => page.drawRectangle({ x: 32, y, width: 531, height, color });
    text('DAYMARK    /    ATTENDANCE', 34, 800, 12, bold, teal);
    text('Exported ' + today, 448, 800, 10, regular, muted);
    text(
      new Date(month + '-01').toLocaleDateString('en-US', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }),
      34,
      761,
      24,
      bold,
    );
    text(
      `${name}    /    ${scope === 'all' ? 'All saved months' : scope}    /    60% WFO target`,
      34,
      741,
      10,
      regular,
      muted,
    );
    band(643, 82, pale);
    for (const [i, [title, value]] of [
      ['Report actual', overall],
      ['Report projected', forecast],
      ['Month actual', score(actual)],
      ['Month projected', score(projected)],
    ].entries()) {
      text(title, 44, 708 - i * 18, 10, bold, teal);
      text(value, 180, 708 - i * 18);
    }
    text('DATE', 43, 619, 9, bold, teal);
    text('ATTENDANCE', 157, 619, 9, bold, teal);
    text('SOURCE', 414, 619, 9, bold, teal);
    days.forEach((day, i) => {
      const { kind, other } = entries[day];
      const y = 595 - i * 22;
      if (i % 2 === 0) band(y - 6, 22, pale);
      text(day, 43, y);
      text(other ? `1/2 ${labels[kind]} + 1/2 ${labels[other]}` : labels[kind], 157, y);
      text(
        shared.has(day)
          ? 'Shared holiday'
          : saved.has(day)
            ? day > today
              ? 'Planned'
              : 'Saved'
            : day > today
              ? 'Future default'
              : 'Default',
        414,
        y,
        10,
        regular,
        muted,
      );
    });
    text(
      'Actuals run through the export date. Projections include future plans and defaults.',
      34,
      64,
      9,
      regular,
      muted,
    );
    text(`Month default: ${labels[defaults.get(month) ?? 'home']}`, 34, 44, 9, bold, teal);
    text(`${pdf.getPageCount()} / ${reports.length}`, 493, 44, 9, regular, muted);
  }
  return Buffer.from(await pdf.save());
}
