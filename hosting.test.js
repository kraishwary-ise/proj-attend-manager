import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { request } from 'node:http';
import { json } from 'node:stream/consumers';
import { createApp } from './server.js';
import { hostedConfig } from './api/gateway.js';

const origin = 'https://daymark.example';
const setupKey = randomUUID();
async function cluster(t) {
  const dir = mkdtempSync(join(tmpdir(), 'daymark-'));
  const servers = [0, 1].map(() =>
    createApp(join(dir, 'test.sqlite'), () => '2026-12-27', { origin, setupKey }),
  );
  t.after(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    rmSync(dir, { recursive: true });
  });
  for (const server of servers) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  return async function call(
    route,
    body,
    { index = 0, cookie = '', source = origin, status = 200 } = {},
  ) {
    const req = request(
      `http://127.0.0.1:${servers[index].address().port}/api/gateway?route=${encodeURIComponent(route)}`,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          host: new URL(origin).host,
          origin: source,
          cookie,
          'Content-Type': 'application/json',
        },
      },
    );
    req.end(body ? JSON.stringify(body) : undefined);
    const [response] = await once(req, 'response');
    const result = await json(response);
    if (status !== null) assert.equal(response.statusCode, status, `${route} ${JSON.stringify(result)}`);
    return { status: response.statusCode, result, cookie: response.headers['set-cookie']?.[0] };
  };
}

test('hosted configuration requires HTTPS and never falls back to a local database', () => {
  const env = {
    APP_ORIGIN: origin,
    TURSO_DATABASE_URL: 'libsql://example.turso.io',
    TURSO_AUTH_TOKEN: randomUUID(),
  };
  assert.equal(hostedConfig(env).database.url, 'https://example.turso.io');
  assert.throws(() => hostedConfig({ ...env, APP_ORIGIN: 'http://example.com' }));
  assert.throws(() => hostedConfig({ ...env, TURSO_DATABASE_URL: 'file:test.db' }));
  assert.throws(() => hostedConfig({}));
});

test('first-run key, origin checks, session revocation and logout work across instances', async (t) => {
  const call = await cluster(t);
  const account = { name: 'member', password: randomUUID(), adminPassword: randomUUID() };
  await call('setup', account, { status: 403 });
  await call('setup', { ...account, setupKey }, { source: 'https://elsewhere.example', status: 403 });
  const registered = await call('setup', { ...account, setupKey });
  assert.match(
    registered.cookie,
    /^__Host-daymark=.*HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200; Secure$/,
  );
  const cookie = registered.cookie.split(';')[0];
  await call('setup', { ...account, setupKey }, { index: 1, status: 403 });
  assert.equal((await call('session', null, { cookie, index: 1 })).result.user.name, account.name);
  await call('logout', {}, { cookie, index: 1, source: 'null', status: 403 });
  await call('quarter/2026/4', null, { cookie, index: 1 });
  await call('logout', {}, { cookie, index: 1 });
  await call('quarter/2026/4', null, { cookie, status: 401 });
  const login = await call('login', account);
  const next = randomUUID();
  await call(
    'password',
    { current: account.password, password: next },
    { cookie: login.cookie.split(';')[0], index: 1 },
  );
  await call('quarter/2026/4', null, { cookie: login.cookie.split(';')[0], status: 401 });
  await call('login', account, { status: 401 });
  await call('login', { name: account.name, password: next }, { index: 1 });
});

test('login throttling is shared between instances', async (t) => {
  const call = await cluster(t);
  for (let i = 0; i < 11; i++)
    await call(
      'login',
      { name: 'missing', password: randomUUID() },
      { index: i % 2, status: i === 10 ? 429 : 401 },
    );
});

test('registration survives instance changes and only one concurrent approval succeeds', async (t) => {
  const call = await cluster(t);
  const data = { email: 'member@example.test', password: randomUUID() };
  await call('signup', data, { status: 403 });
  const adminPassword = randomUUID();
  await call('setup', { name: 'first', password: randomUUID(), adminPassword, setupKey });
  await call('signup', data);
  const cookie = (await call('login', { name: 'admin', password: adminPassword })).cookie.split(';')[0];
  const [{ id }] = (await call('registrations', null, { cookie, index: 1 })).result;
  const statuses = await Promise.all(
    [0, 1].map(
      async (index) =>
        (await call('registrations', { id, decision: 'approve' }, { cookie, index, status: null }))
          .status,
    ),
  );
  assert.deepEqual(statuses.sort(), [200, 409]);
  await call('login', { name: data.email, password: data.password }, { index: 1 });
});
