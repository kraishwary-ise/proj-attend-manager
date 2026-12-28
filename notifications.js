import { timingSafeEqual } from 'node:crypto';
import { audit, check, digest, limit, statement } from './security.js';
import { exportRecords } from './reports.js';
import { loadQuarter } from './quarter.js';

export async function notifications(db, user, route, data, today, { send, base }) {
  if (route === 'GET /api/announcements')
    return (
      await db.execute('SELECT id,created,title,body FROM announcements ORDER BY id DESC LIMIT 10')
    ).rows;
  if (route === 'POST /api/email-report') {
    check(user.role === 'user', 'Users only.', 403);
    check(send, 'Configure email delivery first.', 503);
    const contact = (await db.execute(statement('SELECT email FROM contacts WHERE name=?', user.name)))
      .rows[0];
    check(contact, 'Verify your email under Email settings first.');
    await limit(db, 'pdf:' + user.name, 5, Date.now());
    const pdf = await exportRecords(db, user.name, today, data.scope, true);
    await send({
      to: [contact.email],
      subject: `Daymark | Attendance report ${data.scope}`,
      text: 'Your requested attendance report is attached. Keep this file private.',
      attachments: [{ filename: `daymark-${data.scope}.pdf`, content: pdf.toString('base64') }],
    });
    await db.execute(audit(user.name, 'email_report', data.scope));
    return {};
  }
  check(user.role === 'admin', 'Admin access required.', 403);
  const { title, body, email } = data;
  check(
    typeof title === 'string' &&
      title.trim() &&
      title.length <= 100 &&
      !/[\r\n]/.test(title) &&
      typeof body === 'string' &&
      body.trim() &&
      body.length <= 1500 &&
      typeof email === 'boolean',
    'Enter a title and message.',
  );
  check(!email || send, 'Email delivery is not configured.', 503);
  await limit(db, 'announcements', 5, Date.now());
  const [post] = await db.batch(
    [
      statement(
        'INSERT INTO announcements(created,title,body) VALUES (?,?,?) RETURNING id',
        Date.now(),
        title,
        body,
      ),
      audit(user.name, 'announcement'),
    ],
    'write',
  );
  let sent = 0;
  if (email) {
    const contacts = (await db.execute('SELECT email FROM contacts ORDER BY name')).rows;
    for (let i = 0; i < contacts.length; i += 100) {
      const batch = contacts
        .slice(i, i + 100)
        .map((c) => ({ to: [c.email], subject: `Daymark | ${title}`, text: `${body}\n\n${base}` }));
      try {
        await send(batch, `announcement-${post.rows[0].id}-${i}`);
        sent += batch.length;
      } catch {
        return { sent, partial: true };
      }
    }
  }
  return { sent };
}
function forecast(label, actual, projected, prediction) {
  const percent = (s) => (s.percent === null ? 'N/A' : s.percent.toFixed(2) + '%');
  const advice = !prediction.needed
    ? 'On track for 60%.'
    : prediction.possible
      ? `Add ${prediction.needed} credited day(s) to your plan to reach 60%.`
      : 'The remaining weekdays cannot cover the shortfall.';
  return `${label} WFO through today ${percent(actual)}. Projected ${percent(projected)}. ${advice}`;
}
export async function scheduled(db, today, { send, base }, secret, auth) {
  check(
    secret?.length >= 32 &&
      typeof auth === 'string' &&
      timingSafeEqual(Buffer.from(digest(auth)), Buffer.from(digest('Bearer ' + secret))),
    'Unauthorized.',
    401,
  );
  const weekly = new Date(today).getUTCDay() === 1,
    monthly = today.endsWith('-01');
  if (!weekly && !monthly) return { sent: 0 };
  check(send, 'Email is not configured.', 503);
  const month = Number(today.slice(5, 7)) - 1;
  const contacts = (
    await db.execute(
      statement(
        'SELECT * FROM contacts WHERE (weekly=1 AND ?=1) OR (monthly=1 AND ?=1) ORDER BY name',
        Number(weekly),
        Number(monthly),
      ),
    )
  ).rows;
  let sent = 0;
  for (let i = 0; i < contacts.length; i += 20) {
    const messages = await Promise.all(
      contacts.slice(i, i + 20).map(async (c) => {
        const id = digest(`reminder:${today}:${c.name}`);
        const period = [weekly && c.weekly && 'Weekly', monthly && c.monthly && 'Monthly']
          .filter(Boolean)
          .join(' + ');
        const q = await loadQuarter(
          db,
          c.name,
          today,
          Number(today.slice(0, 4)),
          Math.floor(month / 3) + 1,
        );
        const text = [
          `Review your attendance and plans for ${today}.`,
          forecast(
            'Month',
            q.monthly[month % 3],
            q.projection.monthly[month % 3],
            q.prediction.monthly[month % 3],
          ),
          forecast('Quarter', q.summary, q.projection.summary, q.prediction.summary),
          `Open Daymark to update attendance or turn off reminders in Email settings. ${base}`,
        ].join('\n\n');
        return { id, mail: { to: [c.email], subject: `Daymark | ${period} attendance reminder`, text } };
      }),
    );
    // A stopped function may leave a claim behind. Allow retries after the function timeout.
    const now = Date.now();
    const claimed = await db.batch(
      messages.map(({ id }) =>
        statement(
          `INSERT INTO deliveries VALUES (?,?,'pending')
      ON CONFLICT(id) DO UPDATE SET created=excluded.created
      WHERE deliveries.state='pending' AND deliveries.created<?`,
          id,
          now,
          now - 120000,
        ),
      ),
      'write',
    );
    const batch = messages.filter((_, index) => claimed[index].rowsAffected);
    if (!batch.length) continue;
    try {
      await send(
        batch.map((m) => m.mail),
        digest(batch.map((m) => m.id).join(':')),
      );
    } catch (error) {
      await db.batch(
        batch.map((m) => statement("DELETE FROM deliveries WHERE id=? AND state='pending'", m.id)),
        'write',
      );
      throw error;
    }
    await db.batch(
      batch.map((m) => statement("UPDATE deliveries SET state='sent' WHERE id=?", m.id)),
      'write',
    );
    sent += batch.length;
  }
  await db.execute(statement('DELETE FROM deliveries WHERE created<?', Date.now() - 90 * 86400000));
  return { sent };
}
