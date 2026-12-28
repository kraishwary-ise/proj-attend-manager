import { emailSender } from './email.js';
import { createServer } from 'node:http';
import { createClient } from '@libsql/client';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createHandler } from './daymark.js';
const assets = new Map(
  Object.entries({
    '/': 'index.html',
    '/app.js': 'app.js',
    '/commute.js': 'commute.js',
    '/style.css': 'style.css',
    '/city.svg': 'city.svg',
  }).map(([url, file]) => [
    url,
    [
      { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[
        file.split('.')[1]
      ],
      readFileSync(new URL(`./public/${file}`, import.meta.url)),
    ],
  ]),
);
export function createApp(file, clock, options = {}) {
  const db = createClient({ url: 'file:' + file });
  const handler = createHandler(db, { clock, ...options });
  const server = createServer((req, res) => {
    if (!options.origin && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && assets.has(req.url)) {
      const [type, body] = assets.get(req.url);
      res.setHeader('Content-Type', type);
      return res.end(body);
    }
    return handler(req, res);
  });
  server.on('close', () => db.close());
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  try {
    process.loadEnvFile('.env.local');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const port = Number(process.env.PORT || 3000);
  const send = emailSender(process.env);
  if (process.env.EMAIL_PROVIDER && !send)
    console.warn('Email disabled. Check the email provider settings.');
  createApp('daymark.sqlite', undefined, {
    send,
    cronSecret: process.env.CRON_SECRET,
    mailOrigin: `http://127.0.0.1:${port}`,
  }).listen(port, '127.0.0.1', () => console.log(`Daymark running at http://127.0.0.1:${port}`));
}
