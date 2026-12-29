import { loadQuarter } from './quarter.js';
import { accountSchema, registrations, publicAccount, accountSettings } from './accounts.js';
import { notifications, scheduled } from './notifications.js';
import { attendanceKinds, validateEntry, weekday } from './calendar.js';
import { exportRecords, importRecords, maxImportSize } from './reports.js';
import { authenticate, audit, check, newUser, statement } from './security.js';
const localDay = () => new Intl.DateTimeFormat('sv-SE').format(new Date());
const schema =
  accountSchema +
  `CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY, role TEXT, salt TEXT, hash BLOB);
    CREATE TABLE IF NOT EXISTS attendance(name TEXT, day TEXT, kind TEXT, other TEXT, PRIMARY KEY(name,day));
    CREATE TABLE IF NOT EXISTS month_defaults(name TEXT, month TEXT, kind TEXT, PRIMARY KEY(name,month));
    CREATE TABLE IF NOT EXISTS plans(name TEXT, day TEXT, kind TEXT, other TEXT, PRIMARY KEY(name,day));
    CREATE TABLE IF NOT EXISTS holidays(day TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS credits(kind TEXT PRIMARY KEY, value INTEGER);
    INSERT OR IGNORE INTO credits VALUES ('casual',0),('sick',0),('vacation',1),('holiday',1);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,name TEXT NOT NULL,expires INTEGER,active INTEGER);
    CREATE TABLE IF NOT EXISTS attempts(bucket TEXT PRIMARY KEY,until INTEGER,count INTEGER);
    CREATE TABLE IF NOT EXISTS audit(at INTEGER,actor TEXT,action TEXT,subject TEXT);
    CREATE INDEX IF NOT EXISTS audit_time ON audit(at);`;

export function createHandler(
  db,
  { clock = localDay, origin, setupKey, send, cronSecret, mailOrigin } = {},
) {
  let ready;
  async function api(req, res, route, data) {
    const config = { send, base: origin || mailOrigin || 'http://127.0.0.1:3000' };
    if (route === 'GET /api/cron')
      return scheduled(db, clock(), config, cronSecret, req.headers.authorization);
    if (/^POST \/api\/(signup|forgot|reset|admin-reset)$/.test(route)) {
      const ip = origin
        ? (req.headers['x-vercel-forwarded-for']?.split(',')[0] ?? req.socket?.remoteAddress)
        : req.socket?.remoteAddress;
      return publicAccount(db, route, data, config, ip);
    }
    const auth = await authenticate(db, req, res, route, data, { clock, origin, setupKey });
    if (auth.response) {
      if (route === 'GET /api/session') {
        auth.response.emailEnabled = Boolean(send);
        if (auth.response.user?.role === 'admin')
          auth.response.hasKey = Boolean(
            (await db.execute('SELECT 1 FROM recovery LIMIT 1')).rows.length,
          );
      }
      return auth.response;
    }
    const { user } = auth;
    const admin = user.role === 'admin';
    if (route === 'GET /api/registrations' || route === 'POST /api/registrations')
      return registrations(db, user, route, data);
    const today = clock();
    if (
      [
        'GET /api/email',
        'POST /api/link-email',
        'POST /api/confirm-email',
        'POST /api/preferences',
        'POST /api/recovery-key',
      ].includes(route)
    )
      return accountSettings(db, user, route, data, config);
    if (['POST /api/email-report', 'GET /api/announcements', 'POST /api/announcements'].includes(route))
      return notifications(db, user, route, data, today, config);
    const save = (change, subject) => db.batch([change, audit(user.name, route, subject)], 'write');
    if (route === 'POST /api/import') {
      check(!admin, 'Access denied.', 403);
      return importRecords(db, user.name, today, data);
    }
    const download = route.match(/^GET \/api\/export\/(json|pdf)\/(all|[1-9]\d{3}-Q[1-4])$/);
    if (download) {
      check(!admin, 'Access denied.', 403);
      const [, format, scope] = download;
      const result = await exportRecords(db, user.name, today, scope, format === 'pdf');
      res.setHeader('Content-Disposition', `attachment; filename="daymark-${scope}.${format}"`);
      if (format === 'pdf') res.setHeader('Content-Type', 'application/pdf');
      return result;
    }
    if (route === 'GET /api/settings' || route === 'PUT /api/settings' || route === 'POST /api/users') {
      check(admin, 'Admin access required.', 403);
      if (route === 'POST /api/users') {
        await save(await newUser(data.name, data.password, 'user'), data.name);
        return {};
      }
      if (route === 'PUT /api/settings') {
        check(
          typeof data.value === 'boolean' &&
            ['holiday', 'sick', 'casual', 'vacation'].includes(data.kind),
        );
        await save(
          statement('UPDATE credits SET value=? WHERE kind=?', Number(data.value), data.kind),
          data.kind,
        );
      }
      return Object.fromEntries(
        (await db.execute('SELECT * FROM credits')).rows.map((r) => [r.kind, r.value]),
      );
    }
    const preference = route.match(/^PUT \/api\/month-default\/([1-9]\d{3}-(?:0[1-9]|1[0-2]))$/);
    if (preference) {
      check(!admin, 'Access denied.', 403);
      check(
        Object.keys(data).length === 1 && attendanceKinds.includes(data.kind),
        'Invalid monthly default.',
      );
      await save(
        statement(
          'INSERT OR REPLACE INTO month_defaults VALUES (?,?,?)',
          user.name,
          preference[1],
          data.kind,
        ),
      );
      return {};
    }
    const quarter = route.match(/^GET \/api\/quarter\/([1-9]\d{3})\/([1-4])$/);
    if (quarter) {
      return loadQuarter(db, user.name, today, Number(quarter[1]), Number(quarter[2]), admin);
    }
    const edit = route.match(/^(PUT|DELETE) \/api\/(attendance|plans|holidays)\/([^/]+)$/);
    check(edit, 'Unknown route.', 404);
    const [, method, resource, day] = edit;
    check(admin === (resource === 'holidays'), 'Access denied.', 403);
    check(weekday(day), 'Choose a weekday.');
    if (admin) {
      await save(
        statement(
          method === 'PUT'
            ? 'INSERT OR IGNORE INTO holidays VALUES (?)'
            : 'DELETE FROM holidays WHERE day=?',
          day,
        ),
      );
    } else {
      check(
        Object.keys(data).every((k) => ['kind', 'other'].includes(k)),
        'Unexpected attendance fields.',
      );
      const planning = resource === 'plans';
      check(
        planning ? day > today : day <= today,
        planning ? 'Plans require a future date.' : 'Choose today or an earlier date.',
      );
      const table = planning ? 'plans' : 'attendance';
      let change;
      if (method === 'DELETE') {
        change = statement(
          `DELETE FROM ${table} WHERE name=? AND day=? AND NOT EXISTS (SELECT 1 FROM holidays WHERE day=?)`,
          user.name,
          day,
          day,
        );
      } else {
        const { kind, other = null } = data;
        validateEntry(kind, other);
        change = statement(
          `INSERT OR REPLACE INTO ${table} SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM holidays WHERE day=?)`,
          user.name,
          day,
          kind,
          other,
          day,
        );
      }
      const [holiday] = await db.batch(
        [
          statement('SELECT 1 FROM holidays WHERE day=?', day),
          change,
          statement(
            'INSERT INTO audit(at,actor,action) SELECT ?,?,? WHERE changes()>0',
            Date.now(),
            user.name,
            route,
          ),
        ],
        'write',
      );
      check(!holiday.rows.length, 'This day is a public holiday.', 409);
    }
    return {};
  }
  return async function handle(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const url = new URL(req.url, 'http://localhost');
      const gateway = url.pathname === '/api/gateway';
      const path = gateway ? '/api/' + url.searchParams.get('route') : req.url;
      if (origin) check(req.headers.host === new URL(origin).host, 'Unrecognized deployment host.', 403);
      let data = {};
      if (req.method !== 'GET') {
        const expected = origin || 'http://' + req.headers.host;
        if (origin || req.headers.origin)
          check(
            req.headers.origin === expected &&
              (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin'),
            'Invalid request origin.',
            403,
          );
        check(req.headers['content-type']?.split(';')[0] === 'application/json');
        const limit = path === '/api/import' && req.method === 'POST' ? maxImportSize + 128 : 4096;
        check(!(Number(req.headers['content-length']) > limit), 'Request too large.', 413);
        if (req.body !== undefined && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
          data = req.body;
          check(Buffer.byteLength(JSON.stringify(data)) <= limit, 'Request too large.', 413);
        } else {
          let body = req.body?.toString() || '';
          if (req.body === undefined) {
            req.setEncoding('utf8');
            let bytes = 0;
            for await (const chunk of req) {
              bytes += Buffer.byteLength(chunk);
              check(bytes <= limit, 'Request too large.', 413);
              body += chunk;
            }
          }
          check(Buffer.byteLength(body) <= limit, 'Request too large.', 413);
          try {
            data = JSON.parse(body || '{}');
          } catch {
            check(false);
          }
        }
        check(data && typeof data === 'object' && !Array.isArray(data));
      }
      ready ??= db
        .batch(
          schema
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean),
          'write',
        )
        .catch((error) => {
          ready = null;
          throw error;
        });
      await ready;
      const result = await api(req, res, `${req.method} ${path}`, data);
      res.end(Buffer.isBuffer(result) ? result : JSON.stringify(result));
    } catch (error) {
      const duplicate =
        error.code?.startsWith('SQLITE_CONSTRAINT') ||
        error.message?.includes('UNIQUE constraint failed: users.name');
      const status = duplicate ? 409 : error.status;
      res.statusCode = status || 500;
      if (!status) console.error('Daymark request failed', error.code || error.name);
      res.end(
        JSON.stringify({
          error: duplicate ? 'Username already taken.' : status ? error.message : 'Server error.',
        }),
      );
    }
  };
}
