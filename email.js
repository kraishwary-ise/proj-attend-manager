import nodemailer from 'nodemailer';

function deliveryError(sent = 0) {
  return Object.assign(
    new Error(
      'Email delivery could not be confirmed. Check the sender configuration and sending quota.',
    ),
    { status: 502, sent },
  );
}

export function emailSender(env) {
  const provider = env.EMAIL_PROVIDER?.trim().toLowerCase() || 'resend';
  if (provider === 'resend') return resend(env);
  if (provider !== 'gmail') return null;

  const user = env.SMTP_USER?.trim();
  const pass = env.SMTP_PASS?.replace(/\s/g, '');
  if (!user || !pass) return null;
  const port = Number(env.SMTP_PORT || 465);
  const secure = (env.SMTP_SECURE || String(port === 465)) === 'true';
  if (
    (env.SMTP_HOST || 'smtp.gmail.com') !== 'smtp.gmail.com' ||
    !((port === 465 && secure) || (port === 587 && !secure))
  )
    return null;

  const from = env.EMAIL_FROM?.trim() || `Daymark <${user}>`;
  return async (message) => {
    const messages = Array.isArray(message) ? message : [message];
    const transport = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port,
      secure,
      requireTLS: true,
      auth: { user, pass },
      pool: messages.length > 1,
      maxConnections: 1,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    let sent = 0;
    try {
      for (const { to, subject, text, html, attachments } of messages) {
        await transport.sendMail({
          from,
          to,
          subject,
          text,
          html,
          attachments: attachments?.map(({ filename, content }) => ({
            filename,
            content: Buffer.from(content, 'base64'),
            contentType: 'application/pdf',
          })),
        });
        sent++;
      }
    } catch {
      throw deliveryError(sent);
    } finally {
      transport.close();
    }
  };
}

function resend(env) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return null;
  return async (message, key) => {
    const batch = Array.isArray(message);
    const payload = [message].flat().map((item) => ({ ...item, from: env.EMAIL_FROM }));
    try {
      const response = await fetch('https://api.resend.com/emails' + (batch ? '/batch' : ''), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify(batch ? payload : payload[0]),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (batch ? result.data?.length !== payload.length : !result.id) throw new Error();
    } catch {
      throw deliveryError();
    }
  };
}
