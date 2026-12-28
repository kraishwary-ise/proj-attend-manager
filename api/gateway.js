import { emailSender } from '../email.js';
import { createClient } from '@libsql/client/web';
import { createHandler } from '../daymark.js';

let handler;
export function hostedConfig(env) {
  const { APP_ORIGIN: origin, TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: authToken } = env;
  if (
    !origin ||
    !url ||
    !authToken ||
    new URL(origin).origin !== origin ||
    !origin.startsWith('https://')
  ) {
    throw new Error('Invalid deployment configuration');
  }
  const database = new URL(url);
  if (
    !['https:', 'libsql:'].includes(database.protocol) ||
    database.search ||
    database.username ||
    database.password
  ) {
    throw new Error('Invalid database configuration');
  }
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: env.APP_TIMEZONE || 'Asia/Kolkata' });
  return {
    database: { url: `https://${database.host}`, authToken },
    options: {
      origin,
      send: emailSender(env),
      cronSecret: env.CRON_SECRET,
      setupKey: env.DAYMARK_SETUP_KEY,
      clock: () => format.format(new Date()),
    },
  };
}

export default async function gateway(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!handler) {
    try {
      const config = hostedConfig(process.env);
      handler = createHandler(createClient(config.database), config.options);
    } catch {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ error: 'Daymark hosting configuration is incomplete.' }));
    }
  }
  return handler(req, res);
}
