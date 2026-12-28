const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => String(value).replace(/[&<>"']/g, (ch) => entities[ch]);
const lines = (value) => escape(value).replace(/\r\n?|\n/g, '<br>');

function template({ subject, category, title, intro, details = [], action, url, note, privateLink }) {
  const text = [
    title,
    intro,
    ...details.map(([label, body]) => `${label}\n${body}`),
    action,
    url,
    note,
  ].join('\n\n');
  const cards = details
    .map(
      ([label, body]) => `
    <tr><td style="padding:0 0 12px"><div style="background:#eff7f3;border-left:4px solid #41a38b;border-radius:6px;padding:14px 16px;color:#314e4a;font-size:15px;line-height:23px">
      <strong style="color:#10584f">${escape(label)}</strong><br>${lines(body)}
    </div></td></tr>`,
    )
    .join('');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(subject)}</title></head>
<body style="margin:0;background:#eff4f1;font-family:Arial,Helvetica,sans-serif;color:#183738">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escape(intro.slice(0, 120))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#eff4f1"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="max-width:560px;border-radius:18px;table-layout:fixed;overflow-wrap:anywhere;word-wrap:break-word">
<tr><td bgcolor="#104c46" style="padding:22px 7%;border-radius:18px 18px 0 0;color:white">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="color:white;font-size:22px;font-weight:bold;letter-spacing:-.6px"><span style="color:#adf2cf">✓</span> Daymark</td>
<td align="right" aria-hidden="true" style="font-size:17px;color:#78c9af;letter-spacing:3px">▪▪<span style="color:#ffcf78">▪</span>▪▪</td>
</tr></table></td></tr>
<tr><td style="padding:32px 7% 24px">
<div style="font-size:11px;font-weight:bold;letter-spacing:1.7px;color:#157165;text-transform:uppercase">${escape(category)}</div>
<h1 style="font-size:28px;line-height:34px;letter-spacing:-.7px;margin:10px 0 14px;color:#173b37">${escape(title)}</h1>
<p style="margin:0 0 20px;color:#405c58;font-size:16px;line-height:25px">${lines(intro)}</p>
${cards ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed">${cards}</table>` : ''}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:10px"><tr><td bgcolor="#12665e" style="border-radius:9px;mso-padding-alt:14px 22px"><a href="${escape(url)}" style="display:inline-block;padding:14px 22px;color:#ffffff;text-decoration:none;font-size:16px;font-weight:bold">${escape(action)} &nbsp;→</a></td></tr></table>
${privateLink ? `<p style="font-size:13px;color:#526d68;margin:20px 0 0;line-height:20px">Button not working? Copy this link into your browser.<br><a style="color:#12665e;word-break:break-all" href="${escape(url)}">${escape(url)}</a></p>` : ''}
</td></tr>
<tr><td style="border-top:1px solid #e2ece7;padding:18px 7% 22px;font-size:13px;line-height:20px;color:#526d68">${escape(note)}</td></tr>
</table></td></tr></table></body></html>`;
  return { subject: `Daymark | ${subject}`, text, html };
}

export function accountEmail(purpose, name, url) {
  const copy = {
    signup: {
      title: 'Welcome to Daymark!',
      intro:
        'Plan your office days, track attendance and see how close you are to your 60% target. Verify your email to choose a username and password.',
      action: 'Finish signing up',
    },
    reset: {
      title: 'Reset your password',
      intro: `Hi ${name}, we received a request to reset your Daymark password. Choose a new password to sign back in.`,
      action: 'Choose a new password',
    },
    link: {
      title: 'Verify your email',
      intro: `Hi ${name}, confirm this address to recover your password, request PDF reports and opt in to attendance reminders. Sign in to the same Daymark account when prompted.`,
      action: 'Verify my email',
    },
  }[purpose];
  return template({
    ...copy,
    subject: copy.title,
    category: 'Your account',
    url,
    privateLink: true,
    details: [['One-time link', 'This link expires in 30 minutes. Keep it private.']],
    note: 'If you didn’t request this email, you can safely ignore it. No changes will be made.',
  });
}

export function reportEmail(name, scope, url) {
  const range = scope === 'all' ? 'All saved records' : scope.split('-').reverse().join(' ');
  return template({
    subject: `Attendance report · ${range}`,
    category: 'Attendance report',
    title: 'Your PDF is ready',
    intro: `Hi ${name}, your requested report is attached. Open the PDF to review your daily entries and monthly totals.`,
    details: [[range, `daymark-${scope}.pdf`]],
    action: 'View my calendar',
    url,
    note: 'This report contains your personal attendance data. Keep the attachment private.',
  });
}

export function announcementEmail(title, body, url) {
  return template({
    subject: title,
    category: 'Admin announcement',
    title,
    intro: body,
    action: 'Open Daymark',
    url,
    note: 'You received this update because your Daymark administrator shared it with all verified users.',
  });
}

export function reminderEmail(name, period, today, quarter, month, url) {
  const percent = ({ percent }) => (percent === null ? 'N/A' : `${Number(percent.toFixed(2))}%`);
  function outlook(label, actual, projected, { needed, possible }) {
    const advice = !needed
      ? 'Your plan meets the 60% target.'
      : possible
        ? `Add ${needed} credited ${needed === 1 ? 'day' : 'days'} to reach 60%.`
        : 'There aren’t enough weekdays left to reach 60%.';
    return [`${label} WFO`, `Actual ${percent(actual)}  ·  Projected ${percent(projected)}\n${advice}`];
  }
  const date = new Date(today).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
  return template({
    subject: `${period} attendance reminder`,
    category: `${period} reminder`,
    title: 'Your attendance outlook',
    intro: `Hi ${name}, here’s where you stand as of ${date}. Review your office days and adjust your plans for the weeks ahead.`,
    details: [
      outlook(
        'Month',
        quarter.monthly[month],
        quarter.projection.monthly[month],
        quarter.prediction.monthly[month],
      ),
      outlook('Quarter', quarter.summary, quarter.projection.summary, quarter.prediction.summary),
    ],
    action: 'Review my calendar',
    url,
    note: 'You turned on attendance reminders. Change their frequency or turn them off in Email settings.',
  });
}
