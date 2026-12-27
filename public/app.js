const $ = (selector) => document.querySelector(selector);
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
async function start() {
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
    if (setup) {
      $('#login [name=password]').autocomplete = 'new-password';
      $('#login [name=password]').minLength = 15;
    }
    $('#login button').textContent = setup ? 'Create accounts' : 'Sign in';
    return;
  }
  admin = session.user.role === 'admin';
  $('#identity').textContent = session.user.name;
  $('#settings').hidden = $('#add').hidden = !admin;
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
  quarter = current();
  await refresh();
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
function monthlyTarget(s, projected) {
  if (!s) return '';
  return `<footer class="monthly">
    <div class="row"><strong>Actual WFO · 60% target</strong><strong>${percentage(s)}</strong></div>
    <progress aria-label="Monthly WFO percentage" max="100" value="${s.percent ?? 0}"></progress>
    <div class="row">${s.eligible ? `<span>${s.credited} of ${s.eligible} days credited</span><b>${targetStatus(s)}</b>` : 'No eligible weekdays yet'}</div>
    ${projectionLine(s, projected, 'month')}
  </footer>`;
}
function monthCard(year, month, summary, defaults, projected) {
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
    .join('')}${days}</div>${monthlyTarget(summary, projected)}${control}</article>`;
}
async function refresh(background = false) {
  const request = ++revision;
  const year = Math.floor(quarter / 4),
    q = quarter % 4;
  const result = await api(`quarter/${year}/${q + 1}`, 'GET', undefined, background);
  if (request !== revision) return;
  ({ entries, today } = result);
  $('#error').textContent = '';
  $('#quarter').textContent = `Q${q + 1} ${year}`;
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
  $('#forecast').innerHTML = projectionLine(s, result.projection?.summary, 'quarter');
  $('#months').innerHTML = [0, 1, 2]
    .map((i) =>
      monthCard(year, q * 3 + i, result.monthly?.[i], result.defaults, result.projection?.monthly[i]),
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
      await refresh();
    } catch (error) {
      report(error);
    } finally {
      $('#save').disabled = false;
    }
  };
  $('dialog').showModal();
}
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
    <div class="row"><button type="button" id="json">Download JSON</button><button type="button" id="pdf">Download PDF</button></div>
    <p>Use JSON for migration. The PDF includes daily details and WFO totals. Keep both files private.</p>
    <label>Import a Daymark JSON file (up to 2 MB)<input name="upload" type="file" accept=".json,application/json" required></label>`,
    'Preview import',
    async ({ upload }) => {
      if (pending) {
        const saved = await api('import', 'POST', { report: pending, confirm: true });
        $('#importStatus').textContent =
          `Imported ${importSummary(saved)}`;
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
      $('#fields').innerHTML =
        `<p>${importSummary(counts)}</p>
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
$('#add').onclick = () =>
  modal(
    'ADMINISTRATION',
    'Add user',
    '<label>Username<input name="name" maxlength="32" required></label><label>Password (15–128 characters)<input name="password" type="password" autocomplete="new-password" minlength="15" maxlength="128" required></label>',
    'Create user',
    (data) => api('users', 'POST', data),
  );
function sync() {
  if (!document.hidden && !$('#dashboard').hidden && !$('dialog').open && !$('.date select:focus')) {
    refresh(true).catch(report);
  }
}
window.addEventListener('focus', sync);
setInterval(sync, 30000);
start().catch((error) => {
  $('#auth').hidden = false;
  report(error);
});
