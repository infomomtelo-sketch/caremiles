// CareMiles — Log trip tab (Stage 4).
// Trip form (date, from, to, purpose, miles), route auto-fill,
// this month's trip list with edit + soft delete, commute warning.
//
// RLS is the enforcement, and the database is the lock:
//   trips insert/update .... own trips only, and only while the month is a draft
//   routes insert .......... any org member (first entry saves the pair)
//   routes update .......... managers and owners only
// A locked month is rejected by the database; the UI shows that plainly.
// Trip and route ids are generated here and inserted explicitly (see
// app.js createOrg): asking the database to hand a new row back can
// fail when a SELECT policy hides it, so nothing here uses .select()
// after an insert.
//
// Nothing here touches Title22, Tello, or any other app.

import { supabase, currentProfile, currentOrg } from './supabase.js';

const $ = (id) => document.getElementById(id);

const OTHER = '__other__';
const DEFAULT_PURPOSE = 'Between care homes';

let profile = null;
let org = null;
let homes = [];
let trips = [];
let matchedRouteId = null;
let matchedRouteMiles = null;
let editingTripId = null;

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function setNotice(el, message, isError = false) {
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
  el.classList.toggle('error', isError);
}

function toISODate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function todayISO() {
  return toISODate(new Date());
}

function monthBounds() {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return { first: toISODate(first), last: toISODate(last) };
}

function monthLabel() {
  return new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function formatDay(isoDate) {
  return new Date(`${isoDate}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

function formatMiles(value) {
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : '0';
}

// ------------------------------------------------------------ locations
// From/To are home dropdowns plus "Other" with a typed location.
// The saved label is the home name, or the typed text.
function homeById(id) {
  return homes.find((h) => h.id === id) || null;
}

function homeByName(name) {
  return homes.find((h) => h.name === name) || null;
}

function selectedValue(which) {
  const select = $(which === 'from' ? 'trip-from' : 'trip-to');
  return select ? select.value : '';
}

function selectedLabel(which) {
  const value = selectedValue(which);
  if (!value) return '';
  if (value === OTHER) {
    const custom = $(which === 'from' ? 'trip-from-custom' : 'trip-to-custom');
    return custom ? custom.value.trim() : '';
  }
  const home = homeById(value);
  return home ? home.name : '';
}

function selectedIsPersonal(which) {
  const value = selectedValue(which);
  if (!value || value === OTHER) return false;
  const home = homeById(value);
  return !!home && !!home.is_personal_home;
}

function fillLocationSelects() {
  for (const which of ['from', 'to']) {
    const select = $(which === 'from' ? 'trip-from' : 'trip-to');
    if (!select) continue;
    const previous = select.value;
    select.innerHTML =
      '<option value="">Choose a home…</option>' +
      homes
        .map((home) => `<option value="${esc(home.id)}">${esc(home.name)}</option>`)
        .join('') +
      `<option value="${OTHER}">Other (type a location)…</option>`;
    if (previous && select.querySelector(`option[value="${esc(previous)}"]`)) {
      select.value = previous;
    }
  }
  syncCustomInputs();
}

function syncCustomInputs() {
  for (const which of ['from', 'to']) {
    const custom = $(which === 'from' ? 'trip-from-custom' : 'trip-to-custom');
    if (custom) custom.hidden = selectedValue(which) !== OTHER;
  }
}

// ------------------------------------------------------------ route lookup
async function onFromToChange() {
  syncCustomInputs();
  updateWarning();
  const from = selectedLabel('from');
  const to = selectedLabel('to');
  matchedRouteId = null;
  matchedRouteMiles = null;
  setRouteHint('');
  if (!from || !to || from === to) return;
  try {
    const { data, error } = await supabase
      .from('routes')
      .select('id, miles')
      .eq('org_id', org.id)
      .eq('from_label', from)
      .eq('to_label', to)
      .maybeSingle();
    if (error || !data) return;
    matchedRouteId = data.id;
    matchedRouteMiles = Number(data.miles);
    const milesInput = $('trip-miles');
    if (milesInput) milesInput.value = String(data.miles);
    setRouteHint(`Saved route: ${formatMiles(data.miles)} miles — edit if different.`);
  } catch (err) {
    // A failed lookup never blocks logging the trip; the miles stay typed.
  }
}

function setRouteHint(message) {
  const hint = $('trip-route-hint');
  if (!hint) return;
  hint.textContent = message;
  hint.hidden = !message;
}

function updateWarning() {
  const warn = $('trip-warn');
  if (!warn) return;
  warn.hidden = !(selectedIsPersonal('from') || selectedIsPersonal('to'));
}

// ------------------------------------------------------------ loading
async function loadHomes() {
  const { data, error } = await supabase
    .from('homes')
    .select('id, name, address, is_personal_home, active')
    .eq('org_id', org.id)
    .eq('active', true)
    .order('name');
  if (error) throw error;
  homes = data || [];
  fillLocationSelects();
}

async function loadTrips() {
  const { first, last } = monthBounds();
  const { data, error } = await supabase
    .from('trips')
    .select('id, trip_date, from_label, to_label, purpose, miles, route_id')
    .eq('org_id', org.id)
    .eq('user_id', profile.id)
    .gte('trip_date', first)
    .lte('trip_date', last)
    .is('deleted_at', null)
    .order('trip_date', { ascending: false })
    .order('created_at', { ascending: false });
  if (error) throw error;
  trips = data || [];
  renderList();
}

function renderList() {
  const total = $('trips-total');
  if (total) {
    const miles = trips.reduce((sum, t) => sum + Number(t.miles || 0), 0);
    total.textContent =
      trips.length === 0
        ? `No trips yet in ${monthLabel()}.`
        : `${trips.length} trip${trips.length === 1 ? '' : 's'} · ${formatMiles(miles.toFixed(2))} miles in ${monthLabel()}.`;
  }
  const list = $('trips-list');
  if (!list) return;
  if (trips.length === 0) {
    list.innerHTML = '<p class="empty">Nothing logged yet this month.</p>';
    return;
  }
  list.innerHTML = trips
    .map(
      (trip) => `
      <div class="row">
        <div class="main">
          <div class="name">${esc(formatDay(trip.trip_date))} · ${esc(formatMiles(trip.miles))} mi</div>
          <div class="sub">${esc(trip.from_label)} → ${esc(trip.to_label)}</div>
          ${trip.purpose ? `<div class="sub">${esc(trip.purpose)}</div>` : ''}
        </div>
        <span>
          <button type="button" class="secondary small" data-edit-trip="${esc(trip.id)}">Edit</button>
          <button type="button" class="secondary small" data-delete-trip="${esc(trip.id)}">Delete</button>
        </span>
      </div>`,
    )
    .join('');
}

// ------------------------------------------------------------ save
function readForm() {
  const date = $('trip-date').value;
  const from = selectedLabel('from');
  const to = selectedLabel('to');
  const purpose = $('trip-purpose').value.trim() || DEFAULT_PURPOSE;
  const milesRaw = $('trip-miles').value;
  const miles = Number(milesRaw);
  return { date, from, to, purpose, miles };
}

function lockMessage(err) {
  if (/row-level security|policy|permission denied/i.test(err.message)) {
    return 'That month is locked (signed). Trips can’t be changed once the month is signed.';
  }
  return err.message;
}

async function saveRouteForTrip(from, to, miles) {
  if (!from || !to || from === to) return;
  try {
    if (matchedRouteId === null) {
      // First entry for this pair saves the route.
      const { error } = await supabase.from('routes').insert({
        id: crypto.randomUUID(),
        org_id: org.id,
        from_label: from,
        to_label: to,
        miles,
        created_by: profile.id,
        updated_by: profile.id,
      });
      if (error) throw error;
    } else if (Number(miles) !== Number(matchedRouteMiles)) {
      // The miles changed: update the saved route (managers/owners only).
      if (profile.role === 'manager' || profile.role === 'owner') {
        const { error } = await supabase
          .from('routes')
          .update({ miles, updated_by: profile.id })
          .eq('id', matchedRouteId);
        if (error) throw error;
      }
    }
  } catch (err) {
    // The trip is already saved; a route that fails to save never
    // blocks logging. The next trip for this pair just won't auto-fill.
  }
}

async function saveTrip(event) {
  event.preventDefault();
  const notice = $('trips-notice');
  const { date, from, to, purpose, miles } = readForm();
  if (!date || !from || !to || !(miles >= 0) || $('trip-miles').value === '') {
    setNotice(notice, 'Enter a date, a from and to location, and miles of zero or more.', true);
    return;
  }
  const button = $('trip-submit');
  button.disabled = true;
  setNotice(notice, editingTripId ? 'Saving changes…' : 'Saving trip…');
  try {
    if (editingTripId) {
      const { error } = await supabase
        .from('trips')
        .update({
          trip_date: date,
          from_label: from,
          to_label: to,
          purpose,
          miles,
          route_id: matchedRouteId,
        })
        .eq('id', editingTripId);
      if (error) throw error;
      await saveRouteForTrip(from, to, miles);
      setNotice(notice, 'Trip updated.');
    } else {
      const tripId = crypto.randomUUID();
      const { error } = await supabase.from('trips').insert({
        id: tripId,
        org_id: org.id,
        user_id: profile.id,
        trip_date: date,
        from_label: from,
        to_label: to,
        purpose,
        miles,
        route_id: matchedRouteId,
      });
      if (error) throw error;
      await saveRouteForTrip(from, to, miles);
      setNotice(notice, 'Trip saved.');
    }
    // Next trip usually continues from where this one ended.
    const nextFrom = to;
    const nextFromHome = homeByName(nextFrom);
    resetForm();
    if (nextFromHome) {
      $('trip-from').value = nextFromHome.id;
    } else if (nextFrom) {
      $('trip-from').value = OTHER;
      $('trip-from-custom').value = nextFrom;
    }
    onFromToChange();
    await loadTrips();
  } catch (err) {
    setNotice(notice, `Could not save the trip: ${lockMessage(err)}`, true);
  } finally {
    button.disabled = false;
  }
}

function resetForm() {
  editingTripId = null;
  matchedRouteId = null;
  matchedRouteMiles = null;
  const date = $('trip-date');
  if (date) date.value = todayISO();
  const from = $('trip-from');
  if (from) from.value = '';
  const fromCustom = $('trip-from-custom');
  if (fromCustom) fromCustom.value = '';
  const to = $('trip-to');
  if (to) to.value = '';
  const toCustom = $('trip-to-custom');
  if (toCustom) toCustom.value = '';
  const purpose = $('trip-purpose');
  if (purpose) purpose.value = '';
  const miles = $('trip-miles');
  if (miles) miles.value = '';
  setRouteHint('');
  updateWarning();
  const submit = $('trip-submit');
  if (submit) submit.textContent = 'Save trip';
  const cancel = $('trip-cancel');
  if (cancel) cancel.hidden = true;
}

// ------------------------------------------------------------ edit / delete
function fillEditForm(trip) {
  editingTripId = trip.id;
  $('trip-date').value = trip.trip_date;
  const fromHome = homeByName(trip.from_label);
  if (fromHome) {
    $('trip-from').value = fromHome.id;
    $('trip-from-custom').value = '';
  } else {
    $('trip-from').value = OTHER;
    $('trip-from-custom').value = trip.from_label;
  }
  const toHome = homeByName(trip.to_label);
  if (toHome) {
    $('trip-to').value = toHome.id;
    $('trip-to-custom').value = '';
  } else {
    $('trip-to').value = OTHER;
    $('trip-to-custom').value = trip.to_label;
  }
  $('trip-purpose').value = trip.purpose === DEFAULT_PURPOSE ? '' : trip.purpose;
  $('trip-miles').value = String(trip.miles);
  $('trip-submit').textContent = 'Save changes';
  $('trip-cancel').hidden = false;
  // Look up the pair's saved route (it fills the miles and the hint),
  // then put the trip's own miles back if they differ.
  onFromToChange().then(() => {
    $('trip-miles').value = String(trip.miles);
  });
  $('trip-form').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function deleteTrip(tripId) {
  const trip = trips.find((t) => t.id === tripId);
  if (!trip) return;
  if (
    !window.confirm(
      `Delete this trip? ${formatDay(trip.trip_date)} · ${trip.from_label} → ${trip.to_label} · ${formatMiles(trip.miles)} mi. It will be removed from this month's list.`,
    )
  ) {
    return;
  }
  const notice = $('trips-notice');
  try {
    const { error } = await supabase
      .from('trips')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', tripId);
    if (error) throw error;
    setNotice(notice, 'Trip deleted.');
    await loadTrips();
  } catch (err) {
    setNotice(notice, `Could not delete the trip: ${lockMessage(err)}`, true);
  }
}

// ------------------------------------------------------------ boot
export function initTrips() {
  const form = $('trip-form');
  if (form) form.addEventListener('submit', saveTrip);
  const cancel = $('trip-cancel');
  if (cancel) {
    cancel.addEventListener('click', () => {
      resetForm();
      setNotice($('trips-notice'), '');
    });
  }
  for (const which of ['from', 'to']) {
    const select = $(which === 'from' ? 'trip-from' : 'trip-to');
    if (select) select.addEventListener('change', onFromToChange);
    const custom = $(which === 'from' ? 'trip-from-custom' : 'trip-to-custom');
    if (custom) custom.addEventListener('input', onFromToChange);
  }
  const list = $('trips-list');
  if (list) {
    list.addEventListener('click', (event) => {
      const editButton = event.target.closest('button[data-edit-trip]');
      if (editButton) {
        const trip = trips.find((t) => t.id === editButton.dataset.editTrip);
        if (trip) fillEditForm(trip);
        return;
      }
      const deleteButton = event.target.closest('button[data-delete-trip]');
      if (deleteButton) deleteTrip(deleteButton.dataset.deleteTrip);
    });
  }
  const date = $('trip-date');
  if (date && !date.value) date.value = todayISO();
}

export async function renderTrips() {
  if (!supabase) return;
  const panel = $('panel-log');
  if (!panel) return;
  try {
    profile = await currentProfile();
    org = await currentOrg();
  } catch (err) {
    setNotice($('trips-notice'), `Could not load trips: ${err.message}`, true);
    return;
  }
  if (!profile || !org) {
    setNotice($('trips-notice'), 'Sign in and create or join an organization first.', true);
    return;
  }
  setNotice($('trips-notice'), '');
  try {
    await loadHomes();
  } catch (err) {
    setNotice($('trips-notice'), `Could not load homes: ${err.message}`, true);
    return;
  }
  if (homes.length === 0) {
    setNotice(
      $('trips-notice'),
      'No homes yet — add them in Setup, or type a location below.',
    );
  }
  try {
    await loadTrips();
  } catch (err) {
    setNotice($('trips-notice'), `Could not load trips: ${err.message}`, true);
  }
}
