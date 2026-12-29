import { commutePanel } from './commute.js';

const $ = (selector) => document.querySelector(selector);
let updateCommute;
const types = {
  office: 'Office',
  home: 'Work from home',
  casual: 'Casual leave',
  sick: 'Sick leave',
  vacation: 'Vacation',
  holiday: 'Public holiday',
};
const icons = { office: '🏢', home: '🏠', casual: '☕', sick: '🤒', vacation: '🏖️', holiday: '🎉' };
const codes = { office: 'WFO', home: 'WFH', casual: 'CL', sick: 'SL', vacation: 'VAC', holiday: 'PH' };
const fullDays = Object.keys(types).filter((kind) => kind !== 'holiday');
const halfDays = ['casual:office', 'casual:home', 'vacation:office', 'vacation:home'];
function options(values, selected) {
  return values
    .map((value) => {
      const text = value
        .split(':')
        .map((k) => `${icons[k]} ${types[k]}`)
        .join(' + ');
      return `<option value="${value}" ${value === selected ? 'selected' : ''}>${text}</option>`;
    })
    .join('');
}
const attendanceOptions = options(fullDays);
function dayDropdown(day, entry, fallback) {
  const current = entry.implicit ? '' : [entry.kind, entry.other].filter(Boolean).join(':');
  const future = day > today;
  const reset = entry.implicit
    ? 'Month default'
    : entry.planned
      ? 'Revert plan'
      : 'Clear day · Restore default';
  return `<select data-day="${day}" data-resource="${future ? 'plans' : 'attendance'}" aria-label="${future ? 'Plan' : 'Attendance'} for ${dateLabel(day)}">
    <option value="" ${entry.implicit ? 'selected' : ''}>${reset} (${types[fallback]})</option>
    <optgroup label="Full day">${options(fullDays, current)}</optgroup>
    <optgroup label="Half day each">${options(halfDays, current)}</optgroup>
  </select>`;
}
let admin,
  today,
  quarter,
  entries,
  setup,
  emailEnabled,
  revision = 0;
const current = () => Number(today.slice(0, 4)) * 4 + Math.floor((Number(today.slice(5, 7)) - 1) / 3);
const dateLabel = (day) =>
  new Date(day + 'T12:00:00').toLocaleDateString('en-US', { dateStyle: 'full' });
async function api(path, method = 'GET', data, background = false) {
  const res = await fetch('/api/gateway?route=' + encodeURIComponent(path), {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Daymark-Background': background ? '1' : '0' },
    body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
  });
  const result = await res.json();
  if (res.status === 401 && path !== 'login') location.reload();
  if (!res.ok) throw new Error(result.error);
  return result;
}
function report(error) {
  const target = $('dialog').open ? '#editor .error' : $('#auth').hidden ? '#error' : '#login .error';
  $(target).textContent = error.message;
}
function notice(target, message) {
  $(target).textContent = message;
}
function linkFromLocation() {
  const values = new URLSearchParams(location.hash.slice(1));
  if (values.has('signup')) history.replaceState(null, '', location.pathname + location.search);
  const kind = ['reset', 'link'].find((key) => values.has(key));
  if (!kind) {
    const key = sessionStorage.getItem('daymark-email-link');
    return key ? { kind: 'link', key } : null;
  }
  const key = values.get(kind);
  history.replaceState(null, '', location.pathname + location.search);
  if (kind === 'link') sessionStorage.setItem('daymark-email-link', key);
  return { kind, key };
}
function openPublicFlow(kind, key) {
  const flows = {
    reset: {
      title: 'Choose a new password',
      fields:
        '<label>New password (15–128 characters)<input name="password" type="password" autocomplete="new-password" minlength="15" maxlength="128" required></label>',
      submit: async (data) => {
        await api('reset', 'POST', { ...data, key });
        if (!$('#dashboard').hidden) sessionChanged();
        else notice('#authNotice', 'Password changed. You can now sign in.');
      },
    },
  };
  const flow = flows[kind];
  if (flow) modal('ACCOUNT', flow.title, flow.fields, 'Continue', flow.submit);
}
async function start() {
  const link = linkFromLocation();
  const session = await api('session');
  today = session.today;
  setup = session.setup;
  if (!session.user) {
    $('#auth').hidden = false;
    $('#welcome').textContent = setup ? 'Set up Daymark' : 'Welcome back';
    $('#intro').textContent = setup
      ? 'Create your personal account and a separate “admin” login. Use different passwords of at least 15 characters.'
      : 'Sign in to manage attendance.';
    $('#adminField').hidden = !setup;
    $('#adminField input').required = setup;
    $('#setupField').hidden = !session.requiresKey;
    $('#setupField input').disabled = !session.requiresKey;
    $('#authActions').hidden = setup;
    $('#forgot').hidden = !session.emailEnabled;
    if (setup) {
      $('#loginLabel').textContent = 'Username';
      $('#login [name=name]').maxLength = 32;
      $('#login [name=password]').autocomplete = 'new-password';
      $('#login [name=password]').minLength = 15;
    }
    $('#login button').textContent = setup ? 'Create accounts' : 'Sign in';
    if (link?.kind === 'link') notice('#authNotice', 'Sign in first to verify this email address.');
    else if (link) openPublicFlow(link.kind, link.key);
    return;
  }
  admin = session.user.role === 'admin';
  if (!admin) {
    updateCommute = commutePanel(session.user.name);
    $('#dashboard').classList.add('withCommute');
  }
  emailEnabled = session.emailEnabled;
  $('#identity').textContent = session.user.name;
  $('#settings').hidden = $('#add').hidden = !admin;
  $('#announce').hidden = $('#recovery').hidden = !admin;
  $('#email').hidden = admin || !emailEnabled;
  $('#reports').hidden = admin;
  $('#dashboard').hidden = false;
  $('#eyebrow').textContent = admin ? 'ADMINISTRATION' : 'QUARTERLY OVERVIEW';
  $('#title').textContent = admin ? 'Public holidays' : 'My attendance';
  $('#hint').textContent = admin
    ? 'Select a weekday to mark or remove a holiday for everyone.'
    : 'Actual WFO counts weekdays through today. Projections include future plans, holidays and monthly defaults. Plans expire on the day or when you select Revert plan.';
  $('#legend').innerHTML = Object.entries(types)
    .filter(([key]) => !admin || key === 'holiday')
    .map(([key, label]) => `<span><i class="${key}"></i>${icons[key]} ${codes[key]} · ${label}</span>`)
    .join('');
  if (!admin)
    $('#legend').insertAdjacentHTML('beforeend', '<span><i class="planned"></i>Planned</span>');
  if (admin && !session.hasKey)
    notice(
      '#accountStatus',
      'Generate a recovery key now using Recovery key. You will need it if you forget the admin password.',
    );
  if (link?.kind === 'link') {
    sessionStorage.removeItem('daymark-email-link');
    try {
      await api('confirm-email', 'POST', { key: link.key });
      notice('#accountStatus', 'Email verified. You can now enable report delivery and reminders.');
    } catch (error) {
      notice(
        '#accountStatus',
        `${error.message} Reopen the verification email while signed in to the correct account.`,
      );
    }
  } else if (link) openPublicFlow(link.kind, link.key);
  quarter = current();
  await Promise.all([refresh(), loadAnnouncements(), loadRegistrations()]);
}
const accounts = new BroadcastChannel('daymark-session');
accounts.onmessage = () => location.reload();
function sessionChanged() {
  accounts.postMessage('changed');
  location.reload();
}
$('#login').onsubmit = async (event) => {
  event.preventDefault();
  try {
    await api(setup ? 'setup' : 'login', 'POST', Object.fromEntries(new FormData(event.target)));
    sessionChanged();
  } catch (error) {
    report(error);
  }
};
$('#logout').onclick = () => api('logout', 'POST').then(sessionChanged).catch(report);
$('#signup').onclick = () =>
  modal(
    'ACCOUNT',
    'Sign up with email',
    '<label>Email address<input name="email" type="email" autocomplete="email" maxlength="254" required></label><p>An administrator must approve your request before you can sign in. No email will be sent.</p><label>Password (15–128 characters)<input name="password" type="password" autocomplete="new-password" minlength="15" maxlength="128" required></label>',
    'Request access',
    async (data) => {
      const { reference } = await api('signup', 'POST', data);
      $('#login .error').textContent = '';
      $('#login [name=name]').value = data.email.trim();
      $('#login [name=password]').value = '';
      notice(
        '#authNotice',
        `Pending admin approval. Share reference ${reference} with your administrator. Once approved, sign in with your email and password.`,
      );
    },
  );
$('#forgot').onclick = () =>
  modal(
    'ACCOUNT',
    'Reset your password',
    '<label>Email address<input name="email" type="email" autocomplete="email" maxlength="254" required></label><p>Only verified user email addresses can receive a reset link.</p>',
    'Send reset link',
    async (data) => {
      await api('forgot', 'POST', data);
      notice('#authNotice', 'If that account exists, a password-reset link is on its way.');
    },
  );
$('#adminReset').onclick = () =>
  modal(
    'ADMINISTRATION',
    'Use an admin recovery key',
    '<label>Recovery key<input name="key" autocomplete="off" pattern="[a-fA-F0-9]{64}" minlength="64" maxlength="64" required></label><label>New admin password (15–128 characters)<input name="password" type="password" autocomplete="new-password" minlength="15" maxlength="128" required></label><p>Administrator recovery needs a key generated in advance by the administrator.</p>',
    'Reset admin password',
    async (data) => {
      await api('admin-reset', 'POST', data);
      notice('#authNotice', 'Administrator password changed. You can now sign in.');
    },
  );
function percentage(s) {
  return s.percent === null ? 'N/A' : Number(s.percent.toFixed(2)) + '%';
}
function targetStatus(s) {
  return s.met === null ? 'N/A' : s.met ? 'Target met' : 'Below target';
}
function projectionLine(actual, projected, period) {
  if (!projected || projected.eligible === actual.eligible) return '';
  return `<div class="projection row">
    <strong>Projected ${period} · ${percentage(projected)}</strong>
    <span>${projected.credited} of ${projected.eligible} days credited · ${targetStatus(projected)}</span>
  </div>`;
}
function predictionLine(prediction, period) {
  if (!prediction) return '';
  const day = prediction.needed === 1 ? 'day' : 'days';
  const text = !prediction.needed
    ? `Your projected ${period} reaches the 60% target.`
    : prediction.possible
      ? `Target outlook: add ${prediction.needed} credited ${day} to reach 60%.`
      : `Target outlook: ${prediction.needed} credited ${day} are needed, more than the remaining capacity.`;
  return `<div class="projection row"><span>${text}</span></div>`;
}
function monthlyTarget(s, projected, prediction) {
  if (!s) return '';
  return `<footer class="monthly">
    <div class="row"><strong>Actual WFO · 60% target</strong><strong>${percentage(s)}</strong></div>
    <progress aria-label="Monthly WFO percentage" max="100" value="${s.percent ?? 0}"></progress>
    <div class="row">${s.eligible ? `<span>${s.credited} of ${s.eligible} days credited</span><b>${targetStatus(s)}</b>` : 'No eligible weekdays yet'}</div>
    ${projectionLine(s, projected, 'month')}
    ${predictionLine(prediction, 'month')}
  </footer>`;
}
function monthCard(year, month, summary, defaults, projected, prediction) {
  const first = new Date(year, month, 1);
  const key = `${year}-${String(month + 1).padStart(2, '0')}`;
  const fallback = defaults[key] ?? 'home';
  const control = admin
    ? ''
    : `<button class="month-default" data-month="${key}" data-kind="${fallback}">Set month default · ${icons[fallback]} ${types[fallback]} ▾</button>`;
  const count = new Date(year, month + 1, 0).getDate();
  let days = '<span></span>'.repeat((first.getDay() + 6) % 7);
  for (let n = 1; n <= count; n++) {
    const day = `${key}-${String(n).padStart(2, '0')}`;
    const { kind, other, planned } = entries[day] || {};
    const weekend = [0, 6].includes(new Date(day).getUTCDay());
    const locked = weekend || (!admin && kind === 'holiday');
    const label = [dateLabel(day), planned && 'Planned', types[kind], types[other]]
      .filter(Boolean)
      .join(', ');
    const classes = ['date', kind, other, planned && 'planned', day === today && 'today']
      .filter(Boolean)
      .join(' ');
    const status = kind
      ? `<span aria-hidden="true">${icons[kind]}${other ? icons[other] : ''}</span><small>${codes[kind]}${other ? '/<wbr>' + codes[other] : ''}</small>`
      : '';
    if (locked || admin) {
      days += `<button data-day="${day}" title="${label}" aria-label="${label}" class="${classes}" ${locked ? 'disabled' : ''}>${n}${status}</button>`;
    } else {
      days += `<div class="${classes} editable" title="${label}">${n}${status}${dayDropdown(day, entries[day], fallback)}</div>`;
    }
  }
  return `<article><h2>${first.toLocaleString('en-US', { month: 'long' })}</h2><div class="grid">${'Mo Tu We Th Fr Sa Su'
    .split(' ')
    .map((d) => `<b>${d}</b>`)
    .join('')}${days}</div>${monthlyTarget(summary, projected, prediction)}${control}</article>`;
}
async function refresh(background = false) {
  const request = ++revision;
  const year = Math.floor(quarter / 4),
    q = quarter % 4;
  const upcoming = !admin && quarter > current();
  const [result, history] = await Promise.all([
    api(`quarter/${year}/${q + 1}`, 'GET', undefined, background),
    upcoming
      ? api(`quarter/${Math.floor(current() / 4)}/${(current() % 4) + 1}`, 'GET', undefined, true)
      : null,
  ]);
  if (request !== revision) return;
  ({ entries, today } = result);
  $('#error').textContent = '';
  $('#quarter').textContent = `Q${q + 1} ${year}`;
  updateCommute?.(result, history ?? result, $('#quarter').textContent, upcoming);
  $('#current').disabled = quarter === current();
  $('#prev').disabled = quarter === 4000;
  $('#next').disabled = quarter === 39999;
  const s = result.summary;
  $('#summary').innerHTML = admin
    ? `<div><small>SHARED HOLIDAYS</small><strong>${Object.keys(entries).length}</strong></div>`
    : `
    <div><small>ACTUAL WFO</small><strong>${percentage(s)}</strong></div>
    <div class="progress"><span>${targetStatus(s)}</span> 60% target<progress max="100" value="${s.percent || 0}"></progress></div>
    <div><small>CREDITED DAYS</small><strong>${s.credited}</strong></div><div><small>ELIGIBLE WEEKDAYS</small><strong>${s.eligible}</strong></div>`;
  $('#forecast').innerHTML =
    `${projectionLine(s, result.projection?.summary, 'quarter')}${predictionLine(result.prediction?.summary, 'quarter')}`;
  $('#months').innerHTML = [0, 1, 2]
    .map((i) =>
      monthCard(
        year,
        q * 3 + i,
        result.monthly?.[i],
        result.defaults,
        result.projection?.monthly[i],
        result.prediction?.monthly[i],
      ),
    )
    .join('');
}
for (const [selector, delta] of [
  ['#prev', -1],
  ['#next', 1],
  ['#current', 0],
]) {
  $(selector).onclick = () => {
    quarter = delta ? quarter + delta : current();
    refresh().catch(report);
  };
}
function modal(category, title, fields, action, submit) {
  $('#category').textContent = category;
  $('dialog h2').textContent = title;
  $('#fields').innerHTML = fields;
  $('#save').textContent = action;
  $('#editor .error').textContent = '';
  $('#editor').onsubmit = async (event) => {
    event.preventDefault();
    $('#save').disabled = true;
    try {
      const done = await submit(Object.fromEntries(new FormData($('#editor'))));
      if (done === false) return;
      $('dialog').close();
      if (!$('#dashboard').hidden) await refresh();
    } catch (error) {
      report(error);
    } finally {
      $('#save').disabled = false;
    }
  };
  $('dialog').showModal();
}
$('dialog').onclose = () => {
  if (!$('dialog').open) {
    $('#fields').replaceChildren();
    $('#editor').onsubmit = null;
  }
};
$('#close').onclick = () => $('dialog').close();
function importSummary(counts) {
  const count = (n, label) => `${n} ${label}${n === 1 ? '' : 's'}`;
  return `${count(counts.attendance, 'attendance day')}, ${count(counts.plans, 'future plan')} and ${count(counts.defaults, 'monthly default')}. ${count(counts.expired, 'expired plan')} skipped.`;
}
$('#reports').onclick = () => {
  $('#importStatus').textContent = '';
  const scope = `${Math.floor(quarter / 4)}-Q${(quarter % 4) + 1}`;
  let pending;
  modal(
    'MY ATTENDANCE',
    'Import & export',
    `
    <label>Export range<select id="range"><option value="${scope}">${$('#quarter').textContent}</option><option value="all">All saved records</option></select></label>
    <div class="row"><button type="button" id="json">Download JSON</button><button type="button" id="pdf">Download PDF</button>${emailEnabled ? '<button type="button" id="emailPdf">Email PDF</button>' : ''}</div>
    <p>Use JSON for migration. The PDF includes daily details and WFO totals. Keep both files private.</p>
    <label>Import a Daymark JSON file (up to 2 MB)<input name="upload" type="file" accept=".json,application/json" required></label>`,
    'Preview import',
    async ({ upload }) => {
      if (pending) {
        const saved = await api('import', 'POST', { report: pending, confirm: true });
        $('#importStatus').textContent = `Imported ${importSummary(saved)}`;
        return;
      }
      if (!upload || !/\.json$/i.test(upload.name) || upload.size > 2 * 1024 * 1024)
        throw new Error('Select a JSON file up to 2 MB.');
      let parsed;
      try {
        parsed = JSON.parse(await upload.text());
      } catch {
        throw new Error('Invalid JSON file.');
      }
      const counts = await api('import', 'POST', { report: parsed, confirm: false });
      pending = parsed;
      $('#fields').innerHTML = `<p>${importSummary(counts)}</p>
      <p>Replace matching dates and defaults in your account? Other records stay unchanged. Shared holidays still take priority. This cannot be undone.</p>`;
      $('#save').textContent = 'Confirm import';
      return false;
    },
  );
  for (const format of ['json', 'pdf']) {
    $('#' + format).onclick = async (event) => {
      const button = event.currentTarget;
      const range = $('#range').value;
      button.disabled = true;
      try {
        const response = await fetch(
          '/api/gateway?route=' + encodeURIComponent(`export/${format}/${range}`),
        );
        if (response.status === 401) return location.reload();
        if (!response.ok) throw new Error((await response.json()).error);
        const link = document.createElement('a');
        link.href = URL.createObjectURL(await response.blob());
        link.download = `daymark-${range}.${format}`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      } catch (error) {
        report(error);
      } finally {
        button.disabled = false;
      }
    };
  }
  if (emailEnabled)
    $('#emailPdf').onclick = async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api('email-report', 'POST', { scope: $('#range').value });
        notice('#accountStatus', 'Your PDF report was emailed to your verified address.');
        $('dialog').close();
      } catch (error) {
        report(error);
      } finally {
        button.disabled = false;
      }
    };
};
$('#months').onclick = (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const { day, month, kind: defaultKind } = button.dataset;
  if (month) {
    modal(
      'MONTH DEFAULT',
      new Date(`${month}-01T12:00:00`).toLocaleString('en-US', { month: 'long', year: 'numeric' }),
      `<label>Full-day attendance<select name="kind">${attendanceOptions}</select></label>
       <p>Applies to unsaved weekdays in this month, including future dates. Saved attendance and public holidays stay unchanged.</p>`,
      'Apply default',
      ({ kind }) => api('month-default/' + month, 'PUT', { kind }),
    );
    $('#editor').elements.kind.value = defaultKind;
    return;
  }
  if (!day) return;
  const entry = entries[day];
  if (admin) {
    modal(
      'PUBLIC HOLIDAY',
      dateLabel(day),
      `<p>${entry ? 'Restore any saved personal entries' : 'Override personal attendance'} for everyone on this date.</p>`,
      entry ? 'Remove holiday' : 'Mark holiday',
      () => api('holidays/' + day, entry ? 'DELETE' : 'PUT'),
    );
    return;
  }
};
$('#months').onchange = async ({ target }) => {
  const day = target.dataset.day;
  if (!day) return;
  const [kind, other] = target.value.split(':');
  target.disabled = true;
  try {
    await api(
      `${target.dataset.resource}/${day}`,
      kind ? 'PUT' : 'DELETE',
      kind ? { kind, other } : undefined,
    );
    await refresh();
  } catch (error) {
    target.selectedIndex = Array.from(target.options).findIndex((option) => option.defaultSelected);
    target.disabled = false;
    report(error);
  }
};
$('#settings').onclick = async () => {
  try {
    const credits = await api('settings');
    modal(
      'ADMINISTRATION',
      'Credit settings',
      '<p>Each selected type earns one day of WFO credit per full day. Changes apply immediately to all quarters.</p>' +
        Object.entries(credits)
          .map(
            ([kind, value]) =>
              `<label class="toggle">${types[kind]}<input type="checkbox" name="${kind}" ${value ? 'checked' : ''}></label>`,
          )
          .join(''),
      'Done',
      () => {},
    );
    for (const input of document.querySelectorAll('.toggle input'))
      input.onchange = async () => {
        input.disabled = true;
        try {
          await api('settings', 'PUT', { kind: input.name, value: input.checked });
        } catch (error) {
          input.checked = !input.checked;
          report(error);
        } finally {
          input.disabled = false;
        }
      };
  } catch (error) {
    report(error);
  }
};
$('#password').onclick = () =>
  modal(
    'ACCOUNT',
    'Change password',
    '<label>Current password<input name="current" type="password" autocomplete="current-password" required></label><label>New password (15–128 characters)<input name="password" type="password" autocomplete="new-password" minlength="15" maxlength="128" required></label><p>This signs you out on all devices.</p>',
    'Change and sign out',
    async (data) => {
      await api('password', 'POST', data);
      sessionChanged();
    },
  );
$('#email').onclick = async () => {
  try {
    const { contact } = await api('email');
    if (!contact) {
      modal(
        'EMAIL SETTINGS',
        'Verify your email',
        '<label>Email address<input name="email" type="email" autocomplete="email" maxlength="254" required></label><label>Current password<input name="current" type="password" autocomplete="current-password" required></label><p>We use this address for password recovery, requested PDF reports and optional reminders.</p>',
        'Send verification link',
        async (data) => {
          await api('link-email', 'POST', data);
          notice('#accountStatus', 'If the address is available, a verification link is on its way.');
        },
      );
      const identity = $('#identity').textContent;
      if (identity.includes('@')) {
        const field = $('#fields [name=email]');
        field.value = identity;
        field.readOnly = true;
      }
      return;
    }
    modal(
      'EMAIL SETTINGS',
      'Report and reminder email',
      `<p>Verified address: <strong>${contact.email}</strong></p><label class="toggle">Weekly Monday reminder<input name="weekly" type="checkbox" ${contact.weekly ? 'checked' : ''}></label><label class="toggle">Monthly first-day reminder<input name="monthly" type="checkbox" ${contact.monthly ? 'checked' : ''}></label>`,
      'Save preferences',
      (data) =>
        api('preferences', 'POST', { weekly: Boolean(data.weekly), monthly: Boolean(data.monthly) }),
    );
  } catch (error) {
    report(error);
  }
};
$('#add').onclick = () =>
  modal(
    'ADMINISTRATION',
    'Add user',
    '<label>Username<input name="name" maxlength="32" required></label><label>Password (15–128 characters)<input name="password" type="password" autocomplete="new-password" minlength="15" maxlength="128" required></label>',
    'Create user',
    (data) => api('users', 'POST', data),
  );
$('#recovery').onclick = () =>
  modal(
    'ADMINISTRATION',
    'Generate recovery key',
    '<label>Current admin password<input name="current" type="password" autocomplete="current-password" required></label><p>Store the key in a password manager. Generating another key immediately invalidates the prior one.</p>',
    'Generate key',
    async (data) => {
      const { key } = await api('recovery-key', 'POST', data);
      $('#fields').innerHTML =
        '<p>This one-time recovery key is shown only now. Keep it private.</p><code id="recoveryKey"></code><div class="row"><button type="button" id="copyRecovery">Copy key</button></div>';
      $('#recoveryKey').textContent = key;
      $('#save').textContent = 'Done';
      $('#editor').onsubmit = (event) => {
        event.preventDefault();
        $('dialog').close();
      };
      notice('#accountStatus', 'Recovery key generated. Keep it in your password manager.');
      $('#copyRecovery').onclick = async () => {
        try {
          await navigator.clipboard.writeText(key);
          $('#copyRecovery').textContent = 'Copied';
        } catch {
          $('#copyRecovery').textContent = 'Copy unavailable';
        }
      };
      return false;
    },
  );
$('#announce').onclick = () =>
  modal(
    'ADMINISTRATION',
    'Post announcement',
    `<label>Title<input name="title" maxlength="100" required></label><label>Message<textarea name="body" maxlength="1500" rows="6" required></textarea></label>${emailEnabled ? '<label class="toggle">Also email all verified users<input name="email" type="checkbox"></label>' : ''}`,
    'Publish announcement',
    async (data) => {
      if (data.email && !confirm('Publish this announcement and email every verified user?'))
        return false;
      const result = await api('announcements', 'POST', { ...data, email: Boolean(data.email) });
      notice(
        '#accountStatus',
        result.partial
          ? `Announcement posted; delivery stopped after ${result.sent} email(s).`
          : `Announcement posted${data.email ? ` and emailed to ${result.sent} user(s)` : ''}.`,
      );
      await loadAnnouncements();
    },
  );
async function loadAnnouncements(background = false) {
  const announcements = await api('announcements', 'GET', undefined, background);
  const section = $('#announcements');
  const list = section.querySelector('div');
  list.replaceChildren();
  for (const item of announcements) {
    const card = document.createElement('article');
    const title = document.createElement('h2');
    const body = document.createElement('p');
    const date = document.createElement('time');
    title.textContent = item.title;
    body.textContent = item.body;
    date.dateTime = new Date(item.created).toISOString();
    date.textContent = new Date(item.created).toLocaleDateString(undefined, { dateStyle: 'medium' });
    card.append(title, body, date);
    list.append(card);
  }
  section.hidden = !announcements.length;
}
async function loadRegistrations(background = false) {
  if (!admin) return;
  const requests = await api('registrations', 'GET', undefined, background);
  const section = $('#registrations');
  section.hidden = false;
  $('#pendingCount').textContent = requests.length;
  const list = section.querySelector('div');
  list.replaceChildren();
  if (!requests.length) list.textContent = 'No requests awaiting review.';
  for (const { email, created, id } of requests) {
    const row = document.createElement('article');
    row.className = 'row';
    const info = document.createElement('div');
    const address = document.createElement('strong');
    address.textContent = email;
    info.append(
      address,
      document.createElement('br'),
      `${new Date(created).toLocaleString()} · Ref ${id.slice(0, 10)}`,
    );
    const actions = document.createElement('div');
    actions.className = 'row';
    for (const decision of ['approve', 'reject']) {
      const button = document.createElement('button');
      button.textContent = decision === 'approve' ? 'Approve' : 'Reject';
      if (decision === 'approve') button.className = 'primary';
      button.onclick = async () => {
        if (decision === 'reject' && !confirm(`Reject ${email}? They can apply again.`)) return;
        for (const item of actions.children) item.disabled = true;
        try {
          await api('registrations', 'POST', { id, decision });
          notice('#accountStatus', `${email} ${decision === 'approve' ? 'approved' : 'rejected'}.`);
          await loadRegistrations();
        } catch (error) {
          report(error);
          for (const item of actions.children) item.disabled = false;
        }
      };
      actions.append(button);
    }
    row.append(info, actions);
    list.append(row);
  }
}
function sync() {
  if (!document.hidden && !$('#dashboard').hidden && !$('dialog').open && !$('.date select:focus')) {
    Promise.all([refresh(true), loadAnnouncements(true), loadRegistrations(true)]).catch(report);
  }
}
window.addEventListener('focus', sync);
setInterval(sync, 30000);
start().catch((error) => {
  $('#auth').hidden = false;
  report(error);
});
