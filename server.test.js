import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createApp } from './server.js';

const password = () => randomBytes(16).toString('hex');
const quarter = 'quarter/2026/1';
const first = 'attendance/2026-01-01';
async function fixture(t, today = '2026-01-07', options = {}) {
  const server = createApp(
    ':memory:',
    typeof today === 'function' ? today : () => today,
    options,
  ).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body, status = 200) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
        method,
        headers: { cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (response.headers.get('content-type') === 'application/pdf') {
        assert.equal(response.status, status);
        return new Uint8Array(await response.arrayBuffer());
      }
      const result = await response.json();
      assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(result)}`);
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
      return result;
    };
  }
  const user = client(),
    admin = client(),
    adminPassword = password();
  const userPassword = password();
  await user('setup', 'POST', { name: 'first', password: userPassword, adminPassword });
  await admin('login', 'POST', { name: 'admin', password: adminPassword });
  return {
    user,
    admin,
    client,
    base: `http://127.0.0.1:${server.address().port}`,
    adminPassword,
    userPassword,
  };
}

test('five weekdays meet 60% until vacation credit is disabled, and holidays preserve underlying entries', async (t) => {
  const { user, admin } = await fixture(t);
  for (const [day, kind] of [
    ['01', 'office'],
    ['02', 'home'],
    ['05', 'vacation'],
    ['06', 'home'],
    ['07', 'sick'],
  ]) {
    await user(`attendance/2026-01-${day}`, 'PUT', { kind });
  }
  await admin('holidays/2026-01-06', 'PUT');
  assert.deepEqual((await user(quarter)).summary, { credited: 3, eligible: 5, percent: 60, met: true });
  await user('attendance/2026-01-06', 'DELETE', undefined, 409);
  await admin('settings', 'PUT', { kind: 'vacation', value: false });
  assert.deepEqual((await user(quarter)).summary, { credited: 2, eligible: 5, percent: 40, met: false });
  await admin('holidays/2026-01-06', 'DELETE');
  const restored = await user(quarter);
  assert.equal(restored.entries['2026-01-06'].kind, 'home');
  assert.equal(restored.summary.credited, 1);
});

test('weekdays default to home across quarters, including today and after clearing overrides', async (t) => {
  const { user, admin } = await fixture(t);
  const home = { kind: 'home', implicit: true };
  const { entries } = await user(quarter);
  for (const day of ['01', '07', '08']) assert.deepEqual(entries[`2026-01-${day}`], home);
  assert.equal(entries['2026-01-03'], undefined);
  assert.deepEqual((await admin(quarter)).entries, {});
  assert.deepEqual((await user('quarter/2026/2')).entries['2026-04-01'], home);
  await user(first, 'PUT', { kind: 'office' });
  assert.equal((await user(quarter)).entries['2026-01-01'].kind, 'office');
  await user(first, 'DELETE');
  assert.deepEqual((await user(quarter)).entries['2026-01-01'], home);
  await admin('holidays/2026-01-08', 'PUT');
  assert.equal((await user(quarter)).entries['2026-01-08'].kind, 'holiday');
  await admin('holidays/2026-01-08', 'DELETE');
  assert.deepEqual((await user(quarter)).entries['2026-01-08'], home);
});

test('only valid leave and work pairs can split a day, and editing replaces both halves', async (t) => {
  const { user } = await fixture(t);
  await user(first, 'PUT', { kind: 'casual', other: 'office' });
  for (const kind of ['sick', 'office', 'home'])
    await user(first, 'PUT', { kind, other: 'office' }, 400);
  await user(first, 'PUT', { kind: 'vacation', other: 'casual' }, 400);
  await user(first, 'PUT', { kind: 'casual', duration: 'half' }, 400);
  assert.equal((await user(quarter)).summary.credited, 0.5);
  await user(first, 'PUT', { kind: 'vacation', other: 'office' });
  assert.equal((await user(quarter)).summary.credited, 1);
  await user(first, 'DELETE');
  assert.deepEqual((await user(quarter)).summary, { credited: 0, eligible: 5, percent: 0, met: false });
  for (const day of ['03', '08'])
    await user(`attendance/2026-01-${day}`, 'PUT', { kind: 'office' }, 400);
  assert.deepEqual((await user('quarter/2026/2')).summary, {
    credited: 0,
    eligible: 0,
    percent: null,
    met: null,
  });
});

test('monthly targets separate completed, current and future months and reflect credit changes', async (t) => {
  const { user, admin } = await fixture(t, '2026-02-06');
  await user('attendance/2026-01-30', 'PUT', { kind: 'casual', other: 'office' });
  await user('attendance/2026-02-02', 'PUT', { kind: 'office' });
  await user('attendance/2026-02-03', 'PUT', { kind: 'vacation' });
  await admin('holidays/2026-02-06', 'PUT');
  const { monthly, summary } = await user(quarter);
  assert.deepEqual(monthly, [
    { credited: 0.5, eligible: 22, percent: 50 / 22, met: false },
    { credited: 3, eligible: 5, percent: 60, met: true },
    { credited: 0, eligible: 0, percent: null, met: null },
  ]);
  assert.equal(summary.credited, 3.5);
  await admin('settings', 'PUT', { kind: 'vacation', value: false });
  assert.deepEqual((await user(quarter)).monthly[1], {
    credited: 2,
    eligible: 5,
    percent: 40,
    met: false,
  });
});

test('monthly defaults affect only the signed-in user’s unsaved weekdays, including future dates', async (t) => {
  const { user, admin, client } = await fixture(t);
  const second = client();
  const credentials = { name: 'second', password: password() };
  await admin('users', 'POST', credentials);
  await second('login', 'POST', credentials);
  const path = 'month-default/2026-01';
  await admin(path, 'PUT', { kind: 'office' }, 403);
  await user(path, 'PUT', { kind: 'holiday' }, 400);
  await user(path, 'PUT', { kind: 'office', name: 'second' }, 400);
  await user(first, 'PUT', { kind: 'home' });
  await user('attendance/2026-01-02', 'PUT', { kind: 'casual', other: 'office' });
  await admin('holidays/2026-01-05', 'PUT');
  await user(path, 'PUT', { kind: 'office' });
  const { entries, monthly, summary } = await user(quarter);
  assert.equal(entries['2026-01-01'].kind, 'home');
  assert.equal(entries['2026-01-02'].other, 'office');
  assert.equal(entries['2026-01-03'], undefined);
  assert.equal(entries['2026-01-05'].kind, 'holiday');
  assert.equal(entries['2026-01-08'].kind, 'office');
  assert.equal(entries['2026-02-02'].kind, 'home');
  assert.equal((await second(quarter)).entries['2026-01-08'].kind, 'home');
  assert.deepEqual(monthly[0], { credited: 3.5, eligible: 5, percent: 70, met: true });
  assert.deepEqual(summary, monthly[0]);
  await user(path, 'PUT', { kind: 'vacation' });
  await user(first, 'DELETE');
  assert.equal((await user(quarter)).entries['2026-01-01'].kind, 'vacation');
});

test('future plans are private, reversible and expire without becoming attendance', async (t) => {
  let today = '2026-01-07';
  const { user, admin, client } = await fixture(t, () => today);
  const path = 'plans/2026-01-08';
  const office = { kind: 'office' };
  await admin(path, 'PUT', office, 403);
  await user('plans/2026-01-07', 'PUT', office, 400);
  await user('plans/2026-01-10', 'PUT', office, 400);
  await user(path, 'PUT', { kind: 'sick', other: 'home' }, 400);
  await user(path, 'PUT', { kind: 'casual', other: 'office' });
  const planned = await user(quarter);
  assert.deepEqual(planned.entries['2026-01-08'], { kind: 'casual', other: 'office', planned: true });
  assert.equal(planned.summary.credited, 0);
  assert.equal(planned.monthly[0].eligible, 5);
  assert.deepEqual(planned.prediction.monthly[0], { needed: 13, available: 16.5, possible: true });
  const second = client();
  const credentials = { name: 'second', password: password() };
  await admin('users', 'POST', credentials);
  await second('login', 'POST', credentials);
  assert.equal((await second(quarter)).entries['2026-01-08'].kind, 'home');
  await admin('holidays/2026-01-08', 'PUT');
  await user(path, 'PUT', office, 409);
  await admin('holidays/2026-01-08', 'DELETE');
  assert.equal((await user(quarter)).entries['2026-01-08'].planned, true);
  await user('month-default/2026-02', 'PUT', office);
  await user('plans/2026-02-02', 'PUT', { kind: 'home' });
  await user('plans/2026-02-02', 'DELETE');
  assert.deepEqual((await user(quarter)).entries['2026-02-02'], { kind: 'office', implicit: true });
  today = '2026-01-08';
  await user(path, 'DELETE', undefined, 400);
  const actual = await user(quarter);
  assert.deepEqual(actual.entries[today], { kind: 'home', implicit: true });
  assert.equal(actual.summary.credited, 0);
  await user('attendance/' + today, 'PUT', office);
  assert.equal((await user(quarter)).summary.credited, 1);
});

test('December plans update both projections without changing actual totals', async (t) => {
  const { user, admin } = await fixture(t, '2026-12-27');
  const q4 = 'quarter/2026/4';
  await user('month-default/2026-10', 'PUT', { kind: 'office' });
  await user('month-default/2026-12', 'PUT', { kind: 'office' });
  for (const day of [1, 2]) await user(`attendance/2026-12-0${day}`, 'PUT', { kind: 'home' });
  for (const day of [28, 29, 30, 31]) await user(`plans/2026-12-${day}`, 'PUT', { kind: 'office' });
  const result = await user(q4);
  assert.equal(result.summary.credited, 39);
  assert.equal(result.summary.eligible, 62);
  assert.equal(result.projection.summary.percent, 4300 / 66);
  assert.equal(result.projection.monthly[2].percent, 2100 / 23);
  await user('plans/2026-12-31', 'PUT', { kind: 'casual', other: 'office' });
  const edited = await user(q4);
  assert.equal(edited.projection.summary.credited, 42.5);
  assert.equal(edited.projection.monthly[2].credited, 20.5);
  assert.deepEqual(edited.summary, result.summary);
  await admin('holidays/2026-12-31', 'PUT');
  assert.equal((await user(q4)).projection.summary.credited, 43);
  await admin('holidays/2026-12-31', 'DELETE');
  await user('plans/2026-12-31', 'DELETE');
  assert.deepEqual((await user(q4)).projection, result.projection);
});

test('quarter and all-record reports migrate personal data only after confirmation', async (t) => {
  const { user, admin, client } = await fixture(t);
  const target = client();
  const credentials = { name: 'target', password: password() };
  await admin('users', 'POST', credentials);
  await target('login', 'POST', credentials);
  await user(first, 'PUT', { kind: 'casual', other: 'office' });
  await user('month-default/2026-01', 'PUT', { kind: 'office' });
  await user('plans/2026-01-08', 'PUT', { kind: 'vacation' });
  await user('plans/2026-04-01', 'PUT', { kind: 'home' });
  await admin('holidays/2026-01-01', 'PUT');
  const report = await user('export/json/2026-Q1');
  assert.equal(report.plans.length, 1);
  assert.equal((await user('export/json/all')).plans.length, 2);
  assert.deepEqual(report.attendance, [{ day: '2026-01-01', kind: 'casual', other: 'office' }]);
  await admin('export/json/all', 'GET', undefined, 403);
  await target('attendance/2026-01-02', 'PUT', { kind: 'sick' });
  await target('month-default/2026-01', 'PUT', { kind: 'home' });
  const original = await target('export/json/all');
  await target('import', 'POST', { report, confirm: false });
  assert.deepEqual(await target('export/json/all'), original);
  for (const invalid of [
    { ...report, attendance: [...report.attendance, ...report.attendance] },
    { ...report, plans: [{ day: '2026-01-08', kind: 'sick', other: 'office' }] },
    { ...report, defaults: [{ month: '2026-01', kind: 'holiday' }] },
    { ...report, name: 'first' },
  ]) {
    await target('import', 'POST', { report: invalid, confirm: true }, 400);
  }
  assert.deepEqual(await target('export/json/all'), original);
  await target('import', 'POST', { report, confirm: true });
  const q = await target(quarter);
  assert.equal(q.entries['2026-01-01'].kind, 'holiday');
  assert.equal(q.entries['2026-01-02'].kind, 'sick');
  assert.equal(q.entries['2026-01-08'].planned, true);
  assert.equal(q.defaults['2026-01'], 'office');
  await admin('holidays/2026-01-01', 'DELETE');
  assert.equal((await target(quarter)).summary.credited, 3.5);
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.load(await user('export/pdf/2026-Q1'));
  assert.equal(pdf.getPageCount(), 3);
  assert.equal((await PDFDocument.load(await user('export/pdf/all'))).getPageCount(), 2);
});

test('direct API calls enforce roles, ownership and logout', async (t) => {
  const { user, admin, client } = await fixture(t);
  const second = client(),
    credentials = { name: 'second', password: password() };
  await admin('users', 'POST', credentials);
  await second('login', 'POST', credentials);
  await second(first, 'PUT', { kind: 'office' });
  assert.deepEqual((await user(quarter)).entries['2026-01-01'], { kind: 'home', implicit: true });
  await user(quarter + '?name=second', 'GET', undefined, 404);
  await user(first, 'PUT', { name: 'second', kind: 'sick' }, 400);
  await user(first, 'DELETE');
  assert.equal((await second(quarter)).summary.credited, 1);
  await user('settings', 'GET', undefined, 403);
  await user('settings', 'PUT', { kind: 'sick', value: true }, 403);
  await user('holidays/2026-01-01', 'PUT', undefined, 403);
  await user('users', 'POST', credentials, 403);
  await user('logout', 'POST');
  await user(quarter, 'GET', undefined, 401);
});

test('signup requires manual approval without a sender and never replaces existing credentials', async (t) => {
  const { admin, user, client } = await fixture(t);
  const visitor = client(),
    email = 'new@example.test',
    pass = password();
  const login = { name: email.toUpperCase(), password: pass };
  await visitor('signup', 'POST', { email: 'invalid', password: pass }, 400);
  await visitor('signup', 'POST', { email, password: 'short' }, 400);
  await visitor('signup', 'POST', { email, password: pass, role: 'admin' }, 400);
  const { reference } = await visitor('signup', 'POST', { email: login.name, password: pass });
  await visitor('signup', 'POST', { email, password: password() }, 409);
  const wrong = await visitor('login', 'POST', { ...login, password: password() }, 401);
  assert.doesNotMatch(wrong.error, /pending/i);
  const pending = await visitor('login', 'POST', login, 403);
  assert.ok(pending.error.includes(reference));
  await visitor('registrations', 'GET', undefined, 401);
  await user('registrations', 'GET', undefined, 403);
  const [request] = await admin('registrations');
  assert.deepEqual(Object.keys(request).sort(), ['created', 'email', 'id']);
  assert.equal(request.email, email);
  assert.equal(reference, request.id.slice(0, 10));
  const decision = { id: request.id, decision: 'approve' };
  await user('registrations', 'POST', decision, 403);
  await user('registrations', 'POST', { ...decision, decision: 'reject' }, 403);
  await admin('registrations', 'POST', decision);
  await admin('registrations', 'POST', decision, 409);
  await visitor('login', 'POST', login);
  assert.equal((await visitor('session')).user.role, 'user');
  assert.equal((await visitor('email')).contact, null);
  await visitor('signup', 'POST', { email, password: password() }, 409);
  await visitor('password', 'POST', { current: pass, password: password() });
  assert.deepEqual(await admin('registrations'), []);
});

test('a rejected request cannot be approved after reapplication', async (t) => {
  const { admin, client } = await fixture(t),
    guest = client();
  const data = { email: 'reapply@example.test', password: password() };
  await guest('signup', 'POST', data);
  const [{ id }] = await admin('registrations');
  await admin('registrations', 'POST', { id, decision: 'reject' });
  await guest('login', 'POST', { name: data.email, password: data.password }, 401);
  await guest('signup', 'POST', data);
  await admin('registrations', 'POST', { id, decision: 'approve' }, 409);
  assert.equal((await admin('registrations')).length, 1);
});

async function approvedMember(admin, member, email, pass, sent) {
  await member('signup', 'POST', { email, password: pass });
  const [{ id }] = await admin('registrations');
  await admin('registrations', 'POST', { id, decision: 'approve' });
  await member('login', 'POST', { name: email, password: pass });
  await member('link-email', 'POST', { email, current: pass });
  const key = sent.at(-1).text.match(/#link=([a-f0-9]{64})/)[1];
  await member('confirm-email', 'POST', { key });
}

test('email signup, recovery, reports, reminders and announcements are available to users only', async (t) => {
  const sent = [];
  const secret = randomBytes(32).toString('hex');
  const send = async (message) => sent.push(...[message].flat());
  const { admin, client, base, adminPassword } = await fixture(t, '2026-06-01', {
    send,
    cronSecret: secret,
    mailOrigin: 'https://daymark.example',
  });
  const visitor = client();
  const email = 'member@example.test';
  const member = client();
  const memberPassword = password();
  await approvedMember(admin, member, email, memberPassword, sent);
  assert.equal(sent.length, 1);
  await member('preferences', 'POST', { weekly: true, monthly: true });
  await member('email-report', 'POST', { scope: '2026-Q2', to: 'other@example.test' });
  assert.deepEqual(sent.at(-1).to, [email]);
  assert.equal(
    Buffer.from(sent.at(-1).attachments[0].content, 'base64').subarray(0, 5).toString(),
    '%PDF-',
  );
  await member('announcements', 'POST', { title: 'Hi', body: 'Hello', email: true }, 403);
  await member('recovery-key', 'POST', { current: memberPassword }, 403);
  assert.equal(sent.at(-1).attachments[0].filename, 'daymark-2026-Q2.pdf');
  await visitor('forgot', 'POST', { email });
  const resetKey = sent.at(-1).text.match(/#reset=([a-f0-9]{64})/)[1];
  const replacement = password();
  await visitor('reset', 'POST', { key: resetKey, password: replacement });
  await member('quarter/2026/2', 'GET', undefined, 401);
  await member('login', 'POST', { name: email, password: replacement });
  const announcement = await admin('announcements', 'POST', {
    title: 'Office notice',
    body: 'Review Friday plans.\n<em>Team A & B</em>',
    email: true,
  });
  assert.equal(announcement.sent, 1);
  assert.ok(sent.at(-1).html.includes('Review Friday plans.<br>&lt;em&gt;Team A &amp; B&lt;/em&gt;'));
  assert.ok(sent.at(-1).text.includes('<em>Team A & B</em>'));
  assert.equal((await member('announcements'))[0].title, 'Office notice');
  assert.equal((await fetch(base + '/api/cron')).status, 401);
  const cron = await fetch(base + '/api/cron', { headers: { authorization: `Bearer ${secret}` } });
  assert.deepEqual(await cron.json(), { sent: 1 });
  assert.match(sent.at(-1).subject, /Weekly \+ Monthly/);
  assert.match(sent.at(-1).text, /Quarter WFO/);
  const repeated = await fetch(base + '/api/cron', { headers: { authorization: `Bearer ${secret}` } });
  assert.deepEqual(await repeated.json(), { sent: 0 });
  const old = await admin('recovery-key', 'POST', { current: adminPassword });
  const recovery = await admin('recovery-key', 'POST', { current: adminPassword });
  const newAdminPassword = password();
  await visitor('admin-reset', 'POST', { key: old.key, password: password() }, 400);
  await visitor('admin-reset', 'POST', { key: recovery.key, password: newAdminPassword });
  await visitor('admin-reset', 'POST', { key: recovery.key, password: password() }, 400);
  await admin('announcements', 'GET', undefined, 401);
  await visitor('reset', 'POST', { key: resetKey, password: password() }, 400);
  const newAdmin = client();
  await newAdmin('login', 'POST', { name: 'admin', password: newAdminPassword });
});

test('retrying a partial reminder batch skips recipients already accepted by the sender', async (t) => {
  const secret = password();
  const batches = [];
  const sent = [];
  const send = async (message) => {
    if (!Array.isArray(message)) {
      sent.push(message);
      return;
    }
    batches.push(message.map((mail) => mail.to[0]));
    if (batches.length === 1)
      throw Object.assign(new Error('Delivery failed'), { status: 502, sent: 1 });
  };
  const { admin, client, base } = await fixture(t, '2026-06-01', { send, cronSecret: secret });
  for (const name of ['one', 'two']) {
    const member = client();
    await approvedMember(admin, member, `${name}@example.test`, password(), sent);
    await member('preferences', 'POST', { weekly: true, monthly: false });
  }
  const run = () => fetch(base + '/api/cron', { headers: { authorization: `Bearer ${secret}` } });
  assert.equal((await run()).status, 502);
  assert.deepEqual(await (await run()).json(), { sent: 1 });
  assert.deepEqual(batches, [['one@example.test', 'two@example.test'], ['two@example.test']]);
});

test('existing accounts verify their own address and invalidate reset links on password change', async (t) => {
  const sent = [];
  const { user, admin, client, userPassword } = await fixture(t, '2026-01-29', {
    send: async (message) => sent.push(message),
  });
  const visitor = client();
  const email = 'long-existing-member-address@example.test';
  await visitor('forgot', 'POST', { email });
  assert.equal(sent.length, 0);
  await visitor('signup', 'POST', { email, role: 'admin' }, 400);
  await admin('link-email', 'POST', { email, current: userPassword }, 403);
  await user('link-email', 'POST', { email, current: userPassword });
  const key = sent[0].text.match(/#link=([a-f0-9]{64})/)[1];
  await visitor('confirm-email', 'POST', { key }, 401);
  await visitor('verify', 'POST', { key, name: 'wrong', password: password() }, 401);
  await user('confirm-email', 'POST', { key });
  await user('confirm-email', 'POST', { key }, 400);
  assert.deepEqual((await user('email')).contact, { email, weekly: 0, monthly: 0 });
  await visitor('signup', 'POST', { email, password: password() }, 409);
  await visitor('login', 'POST', { name: email.toUpperCase(), password: userPassword });
  await admin('holidays/2026-01-30', 'PUT');
  assert.deepEqual((await user(quarter)).prediction.monthly[0], {
    needed: 12.5,
    available: 0,
    possible: false,
  });
  await visitor('forgot', 'POST', { email });
  const reset = sent.at(-1).text.match(/#reset=([a-f0-9]{64})/)[1];
  await user('password', 'POST', { current: userPassword, password: password() });
  await visitor('reset', 'POST', { key: reset, password: password() }, 400);
});
