import test from 'node:test';
import assert from 'node:assert/strict';
import { emailSender } from './email.js';
const message = { to: ['one@example.test'], subject: 'Report', text: 'Private', html: '<p>Private</p>' };

test('Resend requires sender settings and forwards batch idempotency keys', async (t) => {
  const env = { EMAIL_FROM: 'sender@example.test', RESEND_API_KEY: 'test' };
  assert.equal(emailSender({ EMAIL_FROM: env.EMAIL_FROM }), null);
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: '1' }] }));
  await emailSender(env)([message], 'batch-key');
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url, 'https://api.resend.com/emails/batch');
  assert.equal(options.headers['Idempotency-Key'], 'batch-key');
  assert.deepEqual(JSON.parse(options.body), [{ ...message, from: env.EMAIL_FROM }]);
});
