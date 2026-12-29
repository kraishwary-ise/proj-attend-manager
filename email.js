import nodemailer from 'nodemailer';

function deliveryError(provider, error, sent = 0) {
  const status = Number.isInteger(error.responseCode) ? error.responseCode : 0;
  let category = 'delivery';
  if (error.code === 'EAUTH' || [401, 403, 534, 535].includes(status)) category = 'authentication';
  else if (status === 429 || /quota|daily user sending limit|rate limit/i.test(error.response ?? ''))
    category = 'limit';
  else if (['ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'EDNS', 'ETLS'].includes(error.code))
    category = 'connection';
  else if (status >= 400) category = 'rejected';
  // Provider responses can contain addresses, server details or message content.
  console.error('Daymark mail failure', { provider, category, status });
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
    const connect = (smtpPort) =>
      nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: smtpPort,
        secure: smtpPort === 465,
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
    let transport = connect(port);
    let sent = 0;
    let triedAlternate = false;
    try {
      for (const { to, subject, text, html, attachments } of messages) {
        const mail = {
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
        };
        try {
          await transport.sendMail(mail);
        } catch (error) {
          // A socket timeout after DATA may mean Gmail already accepted the message.
          const beforeSubmission =
            ['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'].includes(error.timeoutType) ||
            error.errno === 'ECONNREFUSED';
          if (triedAlternate || !beforeSubmission) throw error;
          triedAlternate = true;
          transport.close();
          transport = connect(port === 465 ? 587 : 465);
          await transport.sendMail(mail);
        }
        sent++;
      }
    } catch (error) {
      throw deliveryError('gmail', error, sent);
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
      if (!response.ok) throw Object.assign(new Error(), { responseCode: response.status });
      const result = await response.json();
      if (batch ? result.data?.length !== payload.length : !result.id) throw new Error();
    } catch (error) {
      throw deliveryError('resend', error);
    }
  };
}
