// Stays from the flights saved in life.schedule, and how they enter the journal.
// Pure logic, no DOM and no network: the same input always gives the same rows.
(function (root) {
"use strict";
const node = typeof module !== "undefined" && module.exports;
const { normalizeCountry, sortTripsByDate, cyprusToday, isOpenTicket } = node ? require("./calc.js") : root.CyprusCalc;
const lookup = node ? require("./airports.js").airportCountry : root.CyprusAirports.airportCountry;

const LAYOVER = 24 * 60; // minutes; a shorter stop between two flights is not a stay
const JOIN_DAYS = 7;
const NO_RETURN = "обратного билета нет";
const NO_NEXT = "следующего билета нет";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s) => typeof s === "string" && DATE.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const minutes = (s) => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(s) || !isDate(s.slice(0, 10))) return null;
  return Date.parse(s + "Z") / 60000;
};
const day = (s) => s.slice(0, 10);
const ru = (s) => s.split("-").reverse().join(".");
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;
const same = (a, b) => normalizeCountry(a) === normalizeCountry(b);

// The answers of /api/ticket-flights for several years as one list of events, or null when any of them is not
// exactly what was agreed. Null means "change nothing".
function readFeed(answers) {
  const trips = new Map();
  for (const { year, data } of answers) {
    if (!data || typeof data !== "object" || data.year !== year || !Array.isArray(data.trips)) return null;
    for (const t of data.trips) {
      if (!t || typeof t.id !== "string" || !/^[\w-]{1,80}$/.test(t.id) || !isDate(t.start) || !isDate(t.end) || t.end < t.start) return null;
      if (!Array.isArray(t.flights) || t.flights.length > 50) return null;
      for (const f of t.flights) {
        if (!f || !/^[A-Z0-9]{2}-\d{1,4}[A-Z]?$/.test(f.no) || !/^[A-Z]{3}$/.test(f.from) || !/^[A-Z]{3}$/.test(f.to) ||
          !["confirmed", "cancelled"].includes(f.status)) return null;
      }
      trips.set(t.id, { id: t.id, start: t.start, end: t.end, flights: t.flights });
    }
  }
  return [...trips.values()].sort((a, b) => (a.start + a.id < b.start + b.id ? -1 : 1));
}

// Local clocks of two airports cannot be compared directly, so a connection (arrival and departure on the clock of
// one airport) decides the order first and the departure time only after it. This is what keeps a flight across
// the date line before its continuation.
function inOrder(legs) {
  const left = [...legs].sort((a, b) => a.depAt - b.depAt || a.arrAt - b.arrAt), out = [];
  const leads = (a, b) => a !== b && a.to === b.from && b.depAt >= a.arrAt && b.depAt - a.arrAt < LAYOVER;
  while (left.length) {
    let i = left.findIndex((leg) => !left.some((other) => leads(other, leg)));
    if (i < 0) i = 0;
    out.push(left.splice(i, 1)[0]);
  }
  return out;
}

// Returns {stays, notes, held, incomplete}. held: ids that could not be worked out, their saved rows stay as they are.
// A stay without the next ticket is open: its departure is an empty string until that ticket appears.
function buildStays(trips, today = cyprusToday(), countryOf = lookup) {
  const notes = [], held = new Set(), legs = [], seen = new Set();
  let incomplete = false;
  for (const t of trips) {
    const own = [];
    for (const f of t.flights) {
      const depAt = minutes(f.dep), arrAt = minutes(f.arr);
      if (depAt === null || arrAt === null) { incomplete = true; notes.push(`Рейс ${f.no}: неполные даты, журнал не менялся.`); continue; }
      own.push({ ...f, depAt, arrAt, trip: t });
    }
    // The id does not contain dates, so a rescheduled flight keeps its row. A repeated flight gets its number.
    const count = {};
    for (const leg of own.sort((a, b) => a.depAt - b.depAt)) {
      const key = `${t.id}:${leg.no}:${leg.from}-${leg.to}`;
      count[key] = (count[key] || 0) + 1;
      leg.id = count[key] > 1 ? `${key}:${count[key]}` : key;
      const twin = [leg.no, leg.from, leg.to, leg.dep, leg.status].join();
      if (seen.has(twin)) continue; // the same ticket is written in two events
      seen.add(twin);
      leg.a = countryOf(leg.from); leg.b = countryOf(leg.to);
      legs.push(leg);
    }
  }
  if (incomplete) return { stays: [], notes, held, incomplete };
  const live = inOrder(legs.filter((l) => l.status === "confirmed"));
  const off = legs.filter((l) => l.status === "cancelled");
  const unknown = new Set(live.flatMap((l) => [l.a ? null : l.from, l.b ? null : l.to]).filter(Boolean));
  for (const code of unknown) notes.push(`Аэропорт ${code}: страна неизвестна, период с ним не добавлен.`);

  const stays = [];
  let home = null, left = null; // where the current journey left from and on which local date
  for (let i = 0; i < live.length; i++) {
    const entry = live[i], before = live[i - 1];
    const connected = before && before.b && before.b === entry.a && entry.depAt - before.arrAt < LAYOVER && before.a !== null && home;
    if (!connected) home = entry.a;
    if (!connected || entry.a === home) left = day(entry.dep);
    if (!entry.b || !entry.a) { held.add(entry.id); continue; }
    if (entry.a === entry.b) continue; // a domestic flight is not an arrival in the country
    let j = i + 1;
    while (j < live.length && live[j].a === entry.b && live[j].b === entry.b) j++;
    const next = live[j], route = `${entry.no} ${entry.from} → ${entry.to} ${ru(day(entry.arr))}`;
    const arrived = day(entry.arr);
    const stay = { id: entry.id, country: entry.b, arrival: arrived, from: home, left };
    // Back where the event began: the next ticket is not a return.
    const first = live.find((l) => l.trip === entry.trip), back = Boolean(first && first !== entry && first.a === entry.b);
    // A flight of another event long after this one has ended, and not a way home, says nothing about when this stay ended.
    let k = j;
    while (live[k + 1] && live[k + 1].a === live[k].b && live[k + 1].depAt - live[k].arrAt < LAYOVER) k++;
    const far = Boolean(next && !back && next.a === entry.b && next.trip !== entry.trip && live[k].b !== home && days(entry.trip.end, day(next.dep)) > JOIN_DAYS);
    if (next && next.a === entry.b && next.b === null) { held.add(entry.id); continue; }
    if (next && next.a === entry.b && !far) {
      if (next.depAt < entry.arrAt) { held.add(entry.id); notes.push(`${route}: следующий рейс ${next.no} вылетает раньше прилёта, проверь даты.`); continue; }
      if (next.depAt - entry.arrAt < LAYOVER) continue;
      stay.departure = day(next.dep);
      stay.comment = `рейсы ${entry.no}, ${next.no}`;
      stay.sig = [stay.arrival, left, stay.departure].join("|");
    } else {
      const lost = off.find((l) => l.from === entry.to && l.depAt >= entry.arrAt && l.depAt - entry.arrAt < LAYOVER);
      if (lost) { held.add(entry.id); notes.push(`${route}: рейс ${lost.no} отменён, пересадка осталась без продолжения.`); continue; }
      if (next && next.a === null) { held.add(entry.id); continue; }
      if (far) notes.push(`${route}: поездка кончается ${ru(entry.trip.end)}, а следующий вылет ${next.no} только ${ru(day(next.dep))}. Дата выезда не поставлена, нужен билет.`);
      else if (next) notes.push(`${route}: цепочка разорвана, следующий вылет ${next.no} уже из другой страны (${next.a}). Не хватает рейса.`);
      // The next flight has already left from another country: the stay ended before it, nobody knows when.
      if (next && !far && day(next.dep) <= today) {
        held.add(entry.id);
        notes.push(`${route}: дату выезда определить нельзя, период по билету не добавлен.`);
        continue;
      }
      stay.back = back;
      stay.open = true;
      stay.departure = "";
      stay.comment = `рейс ${entry.no}; ${stay.back ? NO_NEXT : NO_RETURN}`;
      stay.sig = [stay.arrival, left, "-"].join("|");
    }
    stays.push(stay);
  }
  return { stays, notes, held, incomplete };
}

const isTicket = (r) => Boolean(r && r.source === "ticket" && r.source_id);
const toRow = (s) => ({ trip_country: s.country, date_arrival: s.arrival, date_departure: s.departure, day_type: "stay", comment: s.comment,
  source: "ticket", source_id: s.id, source_sig: s.sig });
const FIELDS = ["trip_country", "date_arrival", "date_departure", "day_type", "comment"];
const plain = (r) => {
  const row = Object.fromEntries(FIELDS.map((k) => [k, r[k] || (k === "day_type" ? "stay" : "")]));
  return isTicket(r) ? { ...row, source: "ticket", source_id: r.source_id, source_sig: r.source_sig || "" } : row;
};
const key = (r) => JSON.stringify(plain(r));
const valid = (r) => isDate(r.date_arrival) && (isOpenTicket(r) || (isDate(r.date_departure) && r.date_departure >= r.date_arrival));
const label = (r) => (isOpenTicket(r) ? `${r.trip_country} с ${ru(r.date_arrival)}, билета на выезд нет`
  : `${r.trip_country} ${ru(r.date_arrival || "") || "?"} – ${ru(r.date_departure || "") || "?"}`);
// An open stay (no departure) belongs to the year of arrival and to every following year that has already begun.
const touches = (from, to, year, today = cyprusToday()) => from <= `${year}-12-31` &&
  (to ? to >= `${year}-01-01` : Number(from.slice(0, 4)) === year || year <= Number(today.slice(0, 4)));
const inYear = (r, year, today) => valid(r) && touches(r.date_arrival, r.date_departure, year, today);
// More than the shared day of departure and arrival.
// An open stay takes only the row that covers its arrival: rows that begin later end it by themselves.
const overlaps = (r, s) => valid(r) && r.date_departure > s.arrival && (s.open ? r.date_arrival <= s.arrival : r.date_arrival < s.departure);

// Cuts the days of the stay out of a manual row: the row keeps what lies before and after. The same country a few
// days off is the same stay with other dates, the ticket replaces it as a whole.
function cut(r, s) {
  const parts = [], own = same(r.trip_country, s.country), near = (a, b) => own && days(a, b) <= JOIN_DAYS;
  const until = same(r.trip_country, s.from) && r.date_arrival <= s.left ? s.left : s.arrival;
  if (r.date_arrival < s.arrival && !near(r.date_arrival, s.arrival)) parts.push({ ...r, date_departure: until });
  if (!s.open && r.date_departure > s.departure && !near(s.departure, r.date_departure)) parts.push({ ...r, date_arrival: s.departure });
  return parts;
}

// Compares the journal of one year with the stays. Nothing written by hand is changed here: such cases come back as
// conflicts, each with ready `before` and `after` rows for the button «взять из билета».
// state.skip: id -> flight dates at the moment Denis deleted, edited or kept the row; it holds until they change.
function reconcile(trips, state, built, year, today = cyprusToday()) {
  let rows = (trips || []).map((r) => ({ ...r }));
  const skip = (state && state.skip) || {}, ops = [], conflicts = [], count = { added: 0, updated: 0, removed: 0 };
  if (built.incomplete) return { trips: rows, ops, conflicts, ...count };
  const stays = built.stays.filter((s) => touches(s.arrival, s.departure, year, today));
  const swap = (before, after) => {
    const gone = before.map(key);
    rows = rows.filter((r) => { const i = gone.indexOf(key(r)); if (i >= 0) gone.splice(i, 1); return i < 0; }).concat(after);
  };
  const apply = (kind, before, after, mark) => { count[kind]++; ops.push({ before: before.map(plain), after: after.map(plain), skip: mark }); swap(before, after); };

  const byId = new Map(stays.map((s) => [s.id, s]));
  for (const r of rows.filter(isTicket)) {
    if (byId.has(r.source_id) || built.held.has(r.source_id) || skip[r.source_id] === "gone") continue;
    apply("removed", [r], [], { [r.source_id]: "gone" });
  }
  for (const s of stays) {
    const now = rows.find((r) => isTicket(r) && r.source_id === s.id), next = toRow(s), mark = { [s.id]: s.sig };
    if (now && key(now) === key(next)) continue;
    if (skip[s.id] === s.sig) continue;
    const manual = rows.filter((r) => !isTicket(r));
    const start = manual.find((r) => same(r.trip_country, s.country) && r.date_arrival === s.arrival);
    if (start && s.departure && start.date_departure === s.departure && !now) continue;
    // Already home, no next ticket yet: the row written by hand knows more than the end of the event.
    if (start && s.back && !now) continue;
    const hit = manual.filter((r) => r === start || overlaps(r, s));
    // The stay written by hand is already over: a ticket without a return knows less than it does.
    if (s.open && !now && hit.length && hit.every((r) => valid(r) && same(r.trip_country, s.country) && r.date_departure < today)) continue;
    if (hit.length) {
      const after = [...hit.flatMap((r) => (r === start ? [] : cut(r, s))), next];
      conflicts.push({ kind: start ? "departure" : "overlap", id: s.id, sig: s.sig, skip: mark, before: [...hit, ...(now ? [now] : [])].map(plain), after: after.map(plain),
        text: start
          ? `${s.country}, прилёт ${ru(s.arrival)}: в журнале выезд ${ru(start.date_departure || "") || "не указан"}, ${s.open ? (s.back ? NO_NEXT : NO_RETURN) : `по билету ${ru(s.departure)}`}.`
          : `По билету ${label(next)}, а эти дни в журнале заняты строкой ${hit.map(label).join("; ")}.` });
      continue;
    }
    apply(now ? "updated" : "added", now ? [now] : [], [next], mark);
  }
  // The row before a flight was written by hand and ends earlier than the ticket says: the days between are lost.
  for (const s of stays) {
    if (!s.from || !rows.some((r) => isTicket(r) && r.source_id === s.id && r.date_arrival === s.arrival)) continue;
    const id = `join:${s.id}`, prev = sortTripsByDate(rows.filter((r) => valid(r) && !(isTicket(r) && r.source_id === s.id) && r.date_arrival <= s.left)).pop();
    if (!prev || isTicket(prev) || skip[id] === s.sig || !same(prev.trip_country, s.from)) continue;
    if (prev.date_departure >= s.left || days(prev.date_departure, s.left) > JOIN_DAYS) continue;
    if (conflicts.some((c) => c.before.some((r) => key(r) === key(prev)))) continue; // one question about one row
    conflicts.push({ kind: "join", id, sig: s.sig, skip: { [id]: s.sig }, before: [plain(prev)], after: [plain({ ...prev, date_departure: s.left })],
      text: `Строка ${label(prev)} кончается раньше вылета по билету ${ru(s.left)}, дни между ними не посчитаны.` });
  }
  return { trips: sortTripsByDate(rows), ops, conflicts, ...count };
}

// Replaces exact rows. Null when the rows are no longer the same: someone edited them, so they are left alone.
function replaceRows(trips, before, after) {
  const rows = [...trips];
  for (const r of before) {
    const i = rows.findIndex((x) => key(x) === key(r));
    if (i < 0) return null;
    rows.splice(i, 1);
  }
  return sortTripsByDate(rows.concat(after.map((r) => ({ ...r }))));
}

function undo(trips, state) {
  let rows = trips, missed = 0;
  const skip = { ...((state && state.skip) || {}) };
  for (const op of [...((state && state.last && state.last.ops) || [])].reverse()) {
    const next = replaceRows(rows, op.after, op.before);
    if (!next) { missed++; continue; }
    rows = next;
    Object.assign(skip, op.skip);
  }
  return { trips: rows, state: { skip }, missed };
}

// Writes the automatic change down next to the rows, so it can be undone later and on another device.
function remember(state, result, at) {
  if (!result.ops.length) return state || {};
  return { skip: { ...((state && state.skip) || {}) }, last: { at, added: result.added, updated: result.updated, removed: result.removed, ops: result.ops } };
}

const api = { readFeed, buildStays, reconcile, replaceRows, undo, remember, isTicket, label, inYear, touches, plain };
if (node) module.exports = api; else root.CyprusTickets = api;
})(typeof window !== "undefined" ? window : globalThis);
