import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
export const token = () => randomBytes(32).toString('hex');
export const digest = (value) => createHash('sha256').update(value).digest('hex');
const namePattern = /^[a-zA-Z0-9_.-]{1,32}$/;
const lifetime = 12 * 60 * 60 * 1000;
const idle = 30 * 60 * 1000;
export function check(condition, message = 'Invalid request', status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
export const statement = (sql, ...args) => ({ sql, args });
export function audit(actor, action, subject = null) {
  return statement(
    'INSERT INTO audit(at,actor,action,subject) VALUES (?,?,?,?)',
    Date.now(),
    actor,
    action,
    subject,
  );
}
async function passwordHash(password, salt) {
  // Existing local accounts use the original unprefixed scrypt salt.
  const options = salt.startsWith('v2:') ? { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 } : {};
  return derive(password, salt, 64, options);
}
export async function credentials(password) {
  check(
    typeof password === 'string' && password.length >= 15 && password.length <= 128,
    'Use 15–128 characters for the password.',
  );
  const salt = 'v2:' + token();
  return [salt, await passwordHash(password, salt)];
}
export async function newUser(name, password, role) {
  check(
    typeof name === 'string' && namePattern.test(name),
    'Use 1–32 letters, numbers, dots, underscores or hyphens.',
  );
  return statement(
    'INSERT INTO users(name,role,salt,hash) VALUES (?,?,?,?)',
    name,
    role,
    ...(await credentials(password)),
  );
}
export async function verify(row, password) {
  const hash = await passwordHash(password, row?.salt ?? 'v2:unknown');
  return row && timingSafeEqual(Buffer.from(row.hash), hash);
}
export async function limit(db, bucket, max, now) {
  const window = 900000;
  const until = now + window;
  const result = await db.execute(
    statement(
      `INSERT INTO attempts(bucket,until,count) VALUES (?,?,1)
    ON CONFLICT(bucket) DO UPDATE SET count=CASE WHEN until<=? THEN 1 ELSE count+1 END,
      until=CASE WHEN until<=? THEN excluded.until ELSE until END
    RETURNING count`,
      digest(bucket),
      until,
      now,
      now,
    ),
  );
  check(result.rows[0].count <= max, 'Too many attempts. Try again in 15 minutes.', 429);
}
export async function authenticate(db, req, res, route, data, { origin, setupKey, clock }) {
  const secure = Boolean(origin);
  const now = Date.now();
  const cookie = secure ? '__Host-daymark' : 'session';
  const raw = req.headers.cookie
    ?.split(/;\s*/)
    .find((x) => x.startsWith(cookie + '='))
    ?.slice(cookie.length + 1);
  const id = raw && /^[a-f0-9]{64}$/.test(raw) ? digest(raw) : null;
  const setCookie = (key = '') =>
    res.setHeader(
      'Set-Cookie',
      `${cookie}=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${key ? lifetime / 1000 : 0}${secure ? '; Secure' : ''}`,
    );
  const forget = statement('DELETE FROM sessions WHERE id=?', id);
  if (route === 'POST /api/logout') {
    if (id) await db.execute(forget);
    setCookie();
    return { response: {} };
  }
  if (route === 'POST /api/setup' || route === 'POST /api/login') {
    let { name, password } = data;
    check(
      typeof name === 'string' &&
        (namePattern.test(name) ||
          (route === 'POST /api/login' && name.includes('@') && name.length <= 254)) &&
        typeof password === 'string' &&
        password.length <= 128,
    );
    const ip = secure
      ? (req.headers['x-vercel-forwarded-for']?.split(',')[0] ?? req.socket?.remoteAddress)
      : req.socket?.remoteAddress;
    await limit(db, 'ip:' + ip, 40, now);
    const setup = route === 'POST /api/setup';
    let verifiedSalt;
    if (setup) {
      if (secure)
        check(
          setupKey?.length >= 32 &&
            typeof data.setupKey === 'string' &&
            timingSafeEqual(Buffer.from(digest(setupKey)), Buffer.from(digest(data.setupKey))),
          'Setup is locked or the setup key is invalid.',
          403,
        );
      check(
        !(await db.execute('SELECT 1 FROM users LIMIT 1')).rows.length,
        'Setup already completed.',
        403,
      );
      check(
        name !== 'admin' && password !== data.adminPassword,
        'Use a separate username and password for your personal account.',
      );
      await db.batch(
        [
          await newUser('admin', data.adminPassword, 'admin'),
          await newUser(name, password, 'user'),
          audit('admin', 'setup', name),
        ],
        'write',
      );
    } else {
      if (name.includes('@'))
        name =
          (
            await db.execute(
              statement('SELECT name FROM contacts WHERE email=?', name.trim().toLowerCase()),
            )
          ).rows[0]?.name ?? name.trim().toLowerCase();
      await limit(db, 'login:' + name, 10, now);
      const row = (
        await db.execute(
          statement(
            `SELECT salt,hash,NULL AS pending FROM users WHERE name=?
             UNION ALL SELECT salt,hash,id FROM registrations WHERE email=? LIMIT 1`,
            name,
            name,
          ),
        )
      ).rows[0];
      if (!(await verify(row, password))) {
        await db.execute(audit(null, 'login_failed', digest(name)));
        check(false, 'Incorrect username or password.', 401);
      }
      if (row.pending)
        check(false, `Pending admin approval. Your reference is ${row.pending.slice(0, 10)}.`, 403);
      verifiedSalt = row.salt;
    }
    const key = token();
    const results = await db.batch(
      [
        forget,
        statement('DELETE FROM sessions WHERE expires<=? OR active<=?', now, now - idle),
        statement('DELETE FROM attempts WHERE until<=? OR bucket=?', now, digest('login:' + name)),
        statement('DELETE FROM audit WHERE at<?', now - 90 * 86400000),
        statement('DELETE FROM plans WHERE name=? AND day<=?', name, clock()),
        statement(
          'INSERT INTO sessions(id,name,expires,active) SELECT ?,name,?,? FROM users WHERE name=? AND (? IS NULL OR salt=?)',
          digest(key),
          now + lifetime,
          now,
          name,
          verifiedSalt ?? null,
          verifiedSalt ?? null,
        ),
        audit(name, 'login'),
      ],
      'write',
    );
    check(results.at(-2).rowsAffected, 'Sign in again.', 401);
    setCookie(key);
    return { response: {} };
  }
  const user = id
    ? (
        await db.execute(
          statement(
            `SELECT users.name,users.role FROM sessions JOIN users USING(name)
    WHERE id=? AND expires>? AND active>?`,
            id,
            now,
            now - idle,
          ),
        )
      ).rows[0]
    : null;
  if (route === 'GET /api/session') {
    const setup = !user && !(await db.execute('SELECT 1 FROM users LIMIT 1')).rows.length;
    return { response: { user: user ?? null, setup, requiresKey: secure && setup, today: clock() } };
  }
  check(user, 'Please sign in again.', 401);
  if (req.headers['x-daymark-background'] !== '1')
    await db.execute(statement('UPDATE sessions SET active=? WHERE id=?', now, id));
  if (route === 'POST /api/password') {
    check(
      typeof data.current === 'string' && data.current !== data.password,
      'Enter your current password and a different new password.',
    );
    await limit(db, 'change:' + user.name, 8, now);
    const row = (await db.execute(statement('SELECT * FROM users WHERE name=?', user.name))).rows[0];
    check(await verify(row, data.current), 'Incorrect current password.', 403);
    const values = await credentials(data.password);
    await db.batch(
      [
        statement('UPDATE users SET salt=?,hash=? WHERE name=?', ...values, user.name),
        statement('DELETE FROM sessions WHERE name=?', user.name),
        statement('DELETE FROM links WHERE name=?', user.name),
        audit(user.name, 'password_changed'),
      ],
      'write',
    );
    setCookie();
    return { response: {} };
  }
  return { user };
}
