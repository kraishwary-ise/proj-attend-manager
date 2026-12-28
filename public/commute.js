const factors = { petrol: 2.35, diesel: 2.69 };
const format = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const amount = (value) => (value > 0 && value < 0.05 ? '<0.1' : format.format(value));

function workType({ kind, other }) {
  if (kind === 'office' || other === 'office') return 'office';
  if (kind === 'home' || other === 'home') return 'home';
}

// Shrink weekday rates towards the user's overall office rate with two prior observations.
function learn({ entries, today, defaults }) {
  const weekdays = Array.from({ length: 7 }, () => ({ office: 0, days: 0 }));
  let days = 0,
    trips = 0,
    configured = false;
  for (const [day, entry] of Object.entries(entries)) {
    const type = workType(entry);
    if (day > today || !type) continue;
    const weekday = weekdays[new Date(day).getUTCDay()];
    days++;
    weekday.days++;
    if (type === 'office') {
      trips++;
      weekday.office++;
    }
    if (!entry.implicit || defaults[day.slice(0, 7)]) configured = true;
  }
  if (days < 5 || !configured) return null;
  return weekdays.map(({ office, days: count }) => (office + (2 * trips) / days) / (count + 2));
}

export function commuteImpact(quarter, { distance, mileage, fuel }, full, history = quarter) {
  const rates = learn(history);
  let trips = 0,
    home = 0,
    fixed = 0,
    open = 0,
    expected = 0,
    future = 0;
  for (const [day, entry] of Object.entries(quarter.entries)) {
    const type = workType(entry);
    if (!type) continue;
    const upcoming = day > quarter.today;
    if (upcoming) future++;
    if (upcoming && entry.implicit && !quarter.defaults[day.slice(0, 7)]) {
      open++;
      if (rates) expected += rates[new Date(day).getUTCDay()];
    } else if (type === 'office') fixed++;
    if (upcoming && !full) continue;
    if (type === 'office') trips++;
    else home++;
  }
  const litres = distance / mileage;
  const carbon = litres * factors[fuel];
  const forecast = rates && open ? fixed + expected : null;
  return {
    trips,
    home,
    km: trips * distance,
    used: trips * litres,
    saved: home * litres,
    emitted: trips * carbon,
    avoided: home * carbon,
    carbon,
    open,
    future,
    forecast,
  };
}

function outlook({ carbon, forecast, future, open, trips }) {
  if (!carbon) return 'Set your daily round trip to estimate the impact of commuting.';
  if (forecast !== null) {
    const estimate = Math.round(forecast);
    return `Your weekday pattern suggests about ${estimate} office ${estimate === 1 ? 'trip' : 'trips'} this quarter (${amount(estimate * carbon)} kg CO₂). This includes estimates for ${open} unplanned ${open === 1 ? 'day' : 'days'}.`;
  }
  if (!future)
    return trips
      ? `Sharing all ${trips} round trips with one other solo driver could have cut your share by ${amount((trips * carbon) / 2)} kg CO₂.`
      : 'No office trips recorded for this quarter.';
  if (!open)
    return `Your remaining workdays are planned. Sharing one round trip with another driver could save ${amount(carbon / 2)} kg CO₂ per person.`;
  return `One remote day instead of a drive saves ${amount(carbon)} kg CO₂. Forecasts begin after five workdays with at least one saved entry or work default.`;
}

export function commutePanel(name) {
  const get = (id) => document.getElementById(id);
  const key = `daymark:commute:${name}`;
  const controls = ['distance', 'mileage', 'fuel'];
  let quarter,
    history,
    full = false;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    for (const id of controls) {
      const input = get(id);
      const initial = input.value;
      if (saved?.[id] !== undefined) input.value = saved[id];
      if (!input.value || !input.validity.valid) input.value = initial;
    }
  } catch {
    /* Storage can be disabled in private browsing. */
  }
  let mileage = get('mileage').valueAsNumber;
  function render(save = false) {
    if (!quarter) return;
    const distance = get('distance').valueAsNumber;
    const fuel = get('fuel').value;
    if (get('mileage').validity.valid) mileage = get('mileage').valueAsNumber;
    const settings = { distance, mileage, fuel };
    if (save) {
      try {
        localStorage.setItem(key, JSON.stringify(settings));
      } catch {
        /* Keep this session usable. */
      }
    }
    const result = commuteImpact(quarter, settings, full, history);
    const { trips, home, km, used, saved, emitted, avoided } = result;
    const share = trips + home ? Math.round((100 * home) / (trips + home)) : 0;
    get('distanceValue').textContent = `${distance} km`;
    get('distance').setAttribute('aria-valuetext', `${distance} kilometres round trip`);
    get('impactRing').setAttribute('stroke-dasharray', `${distance ? share : 0} 100`);
    get('emitted').textContent = `${amount(emitted)} kg`;
    get('avoidedPercent').textContent =
      trips + home && distance ? `${share}% less than driving daily` : 'No commute baseline';
    get('fuelSaved').textContent = `${amount(saved)} L`;
    get('avoided').textContent = `${amount(avoided)} kg`;
    get('trips').textContent = trips;
    get('remoteDays').textContent = home;
    get('tripSummary').textContent = `${format.format(km)} km driven · ${amount(used)} L used`;
    get('insightTitle').textContent =
      result.forecast !== null && distance ? '✦  AI OUTLOOK' : 'COMMUTE TIP';
    get('impactTip').textContent = outlook(result);
    get('impactToggle').textContent =
      `Commute · ${full ? 'Projected' : 'Actual'} ${amount(emitted)} kg CO₂ · ${amount(saved)} L saved`;
    get('actualImpact').setAttribute('aria-pressed', String(!full));
    get('plannedImpact').setAttribute('aria-pressed', String(full));
  }
  const toggle = get('impactToggle');
  toggle.hidden = false;
  toggle.onclick = () =>
    toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
  for (const id of controls) get(id).oninput = () => render(true);
  get('mileage').onchange = () => {
    get('mileage').value = mileage;
  };
  get('actualImpact').onclick = () => {
    full = false;
    render();
  };
  get('plannedImpact').onclick = () => {
    full = true;
    render();
  };
  return (data, training, label, upcoming) => {
    if (get('impactQuarter').textContent !== label) full = upcoming;
    get('impactQuarter').textContent = label;
    quarter = data;
    history = training;
    get('commute').hidden = false;
    render();
  };
}
