import {
  audit,
  check,
  credentials,
  digest,
  limit,
  newUser,
  statement,
  token,
  verify,
} from './security.js';

export const accountSchema = `
CREATE TABLE IF NOT EXISTS contacts(name TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,weekly INTEGER DEFAULT 0,monthly INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY,purpose TEXT,email TEXT,name TEXT,expires INTEGER);
CREATE INDEX IF NOT EXISTS link_expiry ON links(expires);
CREATE TABLE IF NOT EXISTS recovery(name TEXT PRIMARY KEY,id TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS announcements(id INTEGER PRIMARY KEY,created INTEGER,title TEXT,body TEXT);
CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY,created INTEGER,state TEXT);
`;

function emailAddress(value) {
  check(
    typeof value === 'string' &&
      value.length <= 254 &&
      /^[a-z0-9_+.-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value.trim()),
    'Enter a valid email address.',
  );
  return value.trim().toLowerCase();
}
const invalid = 'This link or recovery key is invalid, expired or already used.';
async function sendLink(db, purpose, email, name, config) {
  const { send, base } = config;
  check(send, 'Email is not configured.', 503);
  const key = token();
  const action = {
    signup: 'Finish signing up',
    reset: 'Reset your password',
    link: 'Verify your email',
  }[purpose];
  const now = Date.now();
  await db.batch(
    [
      statement('DELETE FROM links WHERE expires<=?', now),
      statement(
        'INSERT INTO links VALUES (?,?,?,?,?)',
        digest(key),
        purpose,
        email,
        name,
        now + 1800000,
      ),
    ],
    'write',
  );
  try {
    await send({
      to: [email],
      subject: `Daymark | ${action}`,
      text: `${action}${purpose === 'link' ? ` for ${name}` : ''} using this private link within 30 minutes.\n\n${base}/#${purpose}=${key}\n\nIf you did not request this, ignore this email.`,
    });
  } catch (error) {
    await db.execute(statement('DELETE FROM links WHERE id=?', digest(key)));
    throw error;
  }
}

export async function publicAccount(db, route, data, config, ip) {
  const now = Date.now();
  await limit(db, 'mail-ip:' + ip, 30, now);
  const action = route.slice('POST /api/'.length);
  if (action === 'signup' || action === 'forgot') {
    check(config.send, 'Email is not configured.', 503);
    const email = emailAddress(data.email);
    check(!('role' in data), 'Public signup is for users only.');
    await limit(db, 'email:' + email, 4, now);
    check(
      (await db.execute("SELECT 1 FROM users WHERE role='admin'")).rows.length,
      'Complete first-time setup first.',
      403,
    );
    const contact = (
      await db.execute(
        statement(
          "SELECT contacts.name FROM contacts JOIN users USING(name) WHERE email=? AND role='user'",
          email,
        ),
      )
    ).rows[0];
    if (action === 'signup' && !contact) await sendLink(db, 'signup', email, null, config);
    if (action === 'forgot' && contact) await sendLink(db, 'reset', email, contact.name, config);
    return {};
  }
  check(typeof data.key === 'string' && /^[a-f0-9]{64}$/.test(data.key), invalid);
  const id = digest(data.key);
  if (action === 'admin-reset') {
    check(
      (await db.execute(statement("SELECT 1 FROM recovery WHERE name='admin' AND id=?", id))).rows
        .length,
      invalid,
    );
    const values = await credentials('admin', data.password);
    const [changed] = await db.batch(
      [
        statement(
          "UPDATE users SET salt=?,hash=? WHERE name='admin' AND role='admin' AND EXISTS(SELECT 1 FROM recovery WHERE id=?)",
          ...values,
          id,
        ),
        statement(
          "DELETE FROM sessions WHERE name='admin' AND EXISTS(SELECT 1 FROM recovery WHERE id=?)",
          id,
        ),
        statement(
          "INSERT INTO audit(at,actor,action) SELECT ?,'admin','admin_reset' WHERE EXISTS(SELECT 1 FROM recovery WHERE id=?)",
          now,
          id,
        ),
        statement('DELETE FROM recovery WHERE id=?', id),
      ],
      'write',
    );
    check(changed.rowsAffected, invalid);
    return {};
  }
  const link = (await db.execute(statement('SELECT * FROM links WHERE id=? AND expires>?', id, now)))
    .rows[0];
  check(link && link.purpose === (action === 'verify' ? 'signup' : action), invalid);

  if (action === 'reset') {
    const values = await credentials(link.name, data.password);
    const valid =
      "EXISTS(SELECT 1 FROM links JOIN contacts USING(name,email) WHERE id=? AND expires>? AND purpose='reset')";
    const params = [id, Date.now()];
    const [changed] = await db.batch(
      [
        statement(
          `UPDATE users SET salt=?,hash=? WHERE name=? AND role='user' AND ${valid}`,
          ...values,
          link.name,
          ...params,
        ),
        statement(`DELETE FROM sessions WHERE name=? AND ${valid}`, link.name, ...params),
        statement(
          `INSERT INTO audit(at,actor,action) SELECT ?,?,'email_reset' WHERE ${valid}`,
          now,
          link.name,
          ...params,
        ),
        statement(`DELETE FROM links WHERE name=? AND ${valid}`, link.name, ...params),
      ],
      'write',
    );
    check(changed.rowsAffected, invalid);
    return {};
  }
  check(action === 'verify' && !('role' in data), invalid);
  const user = await newUser(data.name, data.password, 'user');
  // Both inserts depend on the unconsumed link. A uniqueness failure rolls back the batch.
  const params = [id, Date.now()];
  const [created] = await db.batch(
    [
      statement(
        'INSERT INTO users(name,role,salt,hash) SELECT ?,?,?,? FROM links WHERE id=? AND expires>?',
        ...user.args,
        ...params,
      ),
      statement(
        'INSERT INTO contacts(name,email) SELECT ?,email FROM links WHERE id=? AND expires>?',
        data.name,
        ...params,
      ),
      statement(
        "INSERT INTO audit(at,actor,action) SELECT ?,?,'email_signup' FROM links WHERE id=? AND expires>?",
        now,
        data.name,
        ...params,
      ),
      statement("DELETE FROM links WHERE email=? AND purpose='signup'", link.email),
    ],
    'write',
  );
  check(created.rowsAffected, invalid);
  return { name: data.name };
}

export async function accountSettings(db, user, route, data, config) {
  const admin = user.role === 'admin';
  const name = user.name;
  const now = Date.now();
  if (route === 'POST /api/recovery-key') {
    check(admin, 'Admin access required.', 403);
    await limit(db, 'recovery:' + name, 6, now);
    const row = (await db.execute(statement('SELECT * FROM users WHERE name=?', name))).rows[0];
    check(
      typeof data.current === 'string' && (await verify(row, data.current)),
      'Incorrect current password.',
      403,
    );
    const key = token();
    const [generated] = await db.batch(
      [
        statement(
          'INSERT OR REPLACE INTO recovery(name,id) SELECT name,? FROM users WHERE name=? AND salt=?',
          digest(key),
          name,
          row.salt,
        ),
        audit(name, 'recovery_key_generated'),
      ],
      'write',
    );
    check(generated.rowsAffected, invalid);
    return { key };
  }
  check(!admin, 'Users only.', 403);
  const contact = (
    await db.execute(statement('SELECT email,weekly,monthly FROM contacts WHERE name=?', name))
  ).rows[0];
  if (route === 'GET /api/email') return { contact: contact ?? null };
  if (route === 'POST /api/link-email') {
    check(!contact, 'Email already verified.');
    const email = emailAddress(data.email);
    await limit(db, 'email:' + email, 4, now);
    await limit(db, 'link:' + name, 5, now);
    const row = (await db.execute(statement('SELECT * FROM users WHERE name=?', name))).rows[0];
    check(
      typeof data.current === 'string' && (await verify(row, data.current)),
      'Incorrect current password.',
      403,
    );
    if (!(await db.execute(statement('SELECT 1 FROM contacts WHERE email=?', email))).rows.length)
      await sendLink(db, 'link', email, name, config);
    return {};
  }
  if (route === 'POST /api/confirm-email') {
    check(typeof data.key === 'string', invalid);
    const [result] = await db.batch(
      [
        statement(
          "INSERT OR IGNORE INTO contacts(name,email) SELECT name,email FROM links WHERE id=? AND name=? AND purpose='link' AND expires>?",
          digest(data.key),
          name,
          now,
        ),
        statement("DELETE FROM links WHERE name=? AND purpose='link' AND changes()>0", name),
      ],
      'write',
    );
    check(result.rowsAffected, invalid);
    return {};
  }
  check(
    contact && typeof data.weekly === 'boolean' && typeof data.monthly === 'boolean',
    'Verify an email and choose reminders first.',
  );
  await db.execute(
    statement(
      'UPDATE contacts SET weekly=?,monthly=? WHERE name=?',
      Number(data.weekly),
      Number(data.monthly),
      name,
    ),
  );
  return {};
}
