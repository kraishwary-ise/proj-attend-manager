import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { emailSender } from './email.js';
import { hostedConfig } from './api/gateway.js';

const gmail = {
  EMAIL_PROVIDER: 'gmail',
  SMTP_USER: 'sender@example.test',
  SMTP_PASS: 'test only fake pass',
};
const message = { to: ['one@example.test'], subject: 'Report', text: 'Private', html: '<p>Private</p>' };

test('hosted Gmail sends private messages with TLS and decodes report bytes', async (t) => {
  const outgoing = [];
  const create = t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async (mail) => outgoing.push(mail),
    close() {},
  }));
  const { options } = hostedConfig({
    ...gmail,
    APP_ORIGIN: 'https://app.example.test',
    TURSO_DATABASE_URL: 'libsql://db.example.test',
    TURSO_AUTH_TOKEN: 'test',
  });
  const bytes = Buffer.from('%PDF-1.7');
  await options.send([
    { ...message, attachments: [{ filename: 'report.pdf', content: bytes.toString('base64') }] },
    { ...message, to: ['two@example.test'] },
  ]);
  const config = create.mock.calls[0].arguments[0];
  assert.equal(config.host, 'smtp.gmail.com');
  assert.equal(config.secure, true);
  assert.equal(config.auth.pass, 'testonlyfakepass');
  assert.deepEqual(
    outgoing.map((mail) => mail.to),
    [['one@example.test'], ['two@example.test']],
  );
  assert.equal(outgoing[0].from, 'Daymark <sender@example.test>');
  assert.equal(outgoing[0].html, message.html);
  assert.equal(outgoing[0].text, message.text);
  assert.deepEqual(outgoing[0].attachments[0].content, bytes);
});

test('Gmail reports partial delivery without exposing SMTP errors', async (t) => {
  let count = 0;
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail() {
      if (++count === 2) throw new Error('private SMTP details');
    },
    close() {},
  }));
  await assert.rejects(emailSender(gmail)([message, message, message]), (error) => {
    assert.equal(error.status, 502);
    assert.equal(error.sent, 1);
    assert.doesNotMatch(error.message, /private SMTP details/);
    return true;
  });
});

test('existing Resend configuration still works and incomplete Gmail never falls back', async (t) => {
  const env = { EMAIL_FROM: 'sender@example.test', RESEND_API_KEY: 'test' };
  assert.equal(emailSender({ ...env, EMAIL_PROVIDER: 'gmail' }), null);
  assert.equal(emailSender({ ...gmail, SMTP_HOST: 'untrusted.example.test' }), null);
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: '1' }] }));
  await emailSender(env)([message], 'batch-key');
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url, 'https://api.resend.com/emails/batch');
  assert.equal(options.headers['Idempotency-Key'], 'batch-key');
  assert.deepEqual(JSON.parse(options.body), [{ ...message, from: env.EMAIL_FROM }]);
});
