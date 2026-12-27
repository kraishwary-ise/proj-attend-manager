import { audit, check, statement } from './security.js';
import { attendanceKinds, validateEntry, weekday } from './calendar.js';

export const maxImportSize = 2 * 1024 * 1024;
const version = 'daymark/1';
const monthPattern = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;
function range(scope) {
  if (scope === 'all') return ['1000-01', '9999-12'];
  const parts = typeof scope === 'string' && scope.match(/^([1-9]\d{3})-Q([1-4])$/);
  check(parts, 'Invalid report range.');
  const last = Number(parts[2]) * 3;
  return [last - 2, last].map((m) => `${parts[1]}-${String(m).padStart(2, '0')}`);
}

export async function exportRecords(db, name, today, scope, pdf) {
  const [start, end] = range(scope);
  const dates = [start + '-01', end + '-31'];
  const [days, plans, months, holidays, credits] = await db.batch(
    [
      statement(
        'SELECT day,kind,other FROM attendance WHERE name=? AND day BETWEEN ? AND ? ORDER BY day',
        name,
        ...dates,
      ),
      statement(
        'SELECT day,kind,other FROM plans WHERE name=? AND day BETWEEN ? AND ? AND day>? ORDER BY day',
        name,
        ...dates,
        today,
      ),
      statement(
        'SELECT month,kind FROM month_defaults WHERE name=? AND month BETWEEN ? AND ? ORDER BY month',
        name,
        start,
        end,
      ),
      ...(pdf
        ? [
            statement('SELECT day FROM holidays WHERE day BETWEEN ? AND ?', ...dates),
            statement('SELECT * FROM credits'),
          ]
        : []),
    ],
    'read',
  );
  const backup = {
    version,
    scope,
    exportedOn: today,
    attendance: days.rows,
    plans: plans.rows,
    defaults: months.rows,
  };
  if (!pdf) {
    check(
      Buffer.byteLength(JSON.stringify(backup)) <= maxImportSize,
      'Export one quarter at a time for files larger than 2 MB.',
      413,
    );
    return backup;
  }
  const { renderPdf } = await import('./report-pdf.js');
  return renderPdf(backup, name, start, holidays.rows, credits.rows);
}

function exactFields(value, fields) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((k) => Object.hasOwn(value, k))
  );
}
export async function importRecords(db, name, today, data) {
  check(
    exactFields(data, ['report', 'confirm']) && typeof data.confirm === 'boolean',
    'Invalid import request.',
  );
  const file = data.report;
  check(
    exactFields(file, ['version', 'scope', 'exportedOn', 'attendance', 'plans', 'defaults']) &&
      file.version === version,
    'Choose a Daymark JSON export.',
  );
  const [start, end] = range(file.scope);
  const date = file.exportedOn;
  check(
    typeof date === 'string' &&
      /^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date),
    'Invalid export date.',
  );
  const seen = new Set();
  for (const key of ['attendance', 'plans', 'defaults']) {
    check(Array.isArray(file[key]), 'Missing attendance, plans or monthly defaults.');
    for (const row of file[key]) {
      const monthly = key === 'defaults';
      check(
        exactFields(row, monthly ? ['month', 'kind'] : ['day', 'kind', 'other']),
        'Unexpected record fields.',
      );
      if (monthly) {
        check(
          typeof row.month === 'string' &&
            monthPattern.test(row.month) &&
            attendanceKinds.includes(row.kind),
          'Invalid monthly default.',
        );
      } else {
        check(weekday(row.day), 'Attendance and plans require valid weekdays.');
        check(
          key === 'plans' ? row.day > date : row.day <= date && row.day <= today,
          'Invalid attendance or plan date.',
        );
        validateEntry(row.kind, row.other);
      }
      const id = monthly ? row.month : row.day;
      check(
        id.slice(0, 7) >= start && id.slice(0, 7) <= end && !seen.has(id),
        'Duplicate or out-of-range record.',
      );
      seen.add(id);
    }
  }
  const plans = file.plans.filter((r) => r.day > today);
  const counts = {
    attendance: file.attendance.length,
    plans: plans.length,
    defaults: file.defaults.length,
    expired: file.plans.length - plans.length,
  };
  check(counts.attendance + counts.plans + counts.defaults > 0, 'No active records to import.');
  if (!data.confirm) return counts;
  // One statement per collection keeps the whole import atomic, even for large backups.
  const changes = [
    ['attendance', file.attendance],
    ['plans', plans],
  ].map(([table, rows]) =>
    statement(
      `INSERT OR REPLACE INTO ${table}(name,day,kind,other)
     SELECT ?,json_extract(value,'$.day'),json_extract(value,'$.kind'),json_extract(value,'$.other') FROM json_each(?)`,
      name,
      JSON.stringify(rows),
    ),
  );
  changes.push(
    statement(
      `INSERT OR REPLACE INTO month_defaults(name,month,kind)
    SELECT ?,json_extract(value,'$.month'),json_extract(value,'$.kind') FROM json_each(?)`,
      name,
      JSON.stringify(file.defaults),
    ),
  );
  await db.batch([...changes, audit(name, 'import', JSON.stringify(counts))], 'write');
  return counts;
}
