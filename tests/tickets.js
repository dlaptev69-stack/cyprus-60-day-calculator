// Stays from tickets: the rules on invented flights, then the page against the real server.
// Run with: npm test
const fs = require("fs"), os = require("os"), path = require("path");
const { JSDOM } = require("jsdom");
const ROOT = path.join(__dirname, "..");
process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tickets-")), "t.sqlite");
process.env.DB_PATH = process.env.DATABASE_PATH;
delete process.env.APP_ACCESS_PASSWORD;
process.env.API_RATE_LIMIT_DISABLED = "1";
const { app } = require(path.join(ROOT, "server.js"));
const T = require(path.join(ROOT, "public/tickets.js"));
const { airportCountry } = require(path.join(ROOT, "public/airports.js"));
const { mergeAdjacentTrips, calculateCyprusResidency, cyprusToday } = require(path.join(ROOT, "public/calc.js"));

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok  ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail !== undefined ? " — " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : ""}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Invented flights between real airports: "ZZ-1 SVO 2031-03-01T10:00 LCA 2031-03-01T14:00".
const fl = (line, status = "confirmed") => { const [no, from, dep, to, arr] = line.split(" "); return { no, from, to, dep, arr, status }; };
const ev = (id, start, end, ...flights) => ({ id, start, end, flights: flights.map((f) => (typeof f === "string" ? fl(f) : f)) });
const NOW = "2031-06-01"; // "today" of the rules below
const build = (...trips) => T.buildStays(trips, NOW);
const brief = (b) => b.stays.map((s) => `${s.country} ${s.arrival} ${s.departure}`).join("; ");
const row = (c, a, d, extra = {}) => ({ trip_country: c, date_arrival: a, date_departure: d, day_type: "stay", comment: "", ...extra });
const list = (trips) => trips.map((r) => `${r.trip_country} ${r.date_arrival} ${r.date_departure}${r.source === "ticket" ? " T" : ""}`).join("; ");
const OUT = "ZZ-1 SVO 2031-03-01T10:00 LCA 2031-03-01T14:00", BACK = "ZZ-2 LCA 2031-03-20T15:00 SVO 2031-03-20T19:00";

console.log("\nAirports:");
check("known codes", eq(["SVO", "LCA", "PFO", "TBS", "GIG", "JFK", "DXB"].map(airportCountry), ["Russia", "Cyprus", "Cyprus", "Georgia", "Brasil", "USA", "UAE"]));
check("unknown and disputed codes have no country", ["QQQ", "ECN", "SIP", "", null].every((c) => airportCountry(c) === null));

console.log("\nStays from flights:");
{
  let b = build(ev("e", "2031-03-01", "2031-03-20", OUT, BACK));
  check("from the arrival to the next departure", b.stays[0].arrival === "2031-03-01" && b.stays[0].departure === "2031-03-20" && !b.stays[0].open, b.stays);
  check("home again without a next ticket is marked", b.stays[1].back && /следующего билета нет/.test(b.stays[1].comment), b.stays);
  b = build(ev("e", "2031-03-01", "2031-03-25", OUT));
  check("no return ticket: no departure date, a remark", b.stays[0].departure === "" && b.stays[0].open && b.stays[0].comment === "рейс ZZ-1; обратного билета нет", b.stays);
  b = build(ev("e", "2031-03-01", "2031-03-25", "ZZ-1 SVO 2031-03-01T10:00 TBS 2031-03-01T14:00", "ZZ-3 TBS 2031-03-01T20:00 LCA 2031-03-01T21:00"));
  check("a connection is not a stay, the origin is kept", brief(b) === "Cyprus 2031-03-01 " && b.stays[0].from === "Russia", b.stays);
  const stop = (dep) => brief(build(ev("e", "2031-03-01", "2031-03-25", "ZZ-1 SVO 2031-03-01T10:00 TBS 2031-03-01T14:00", `ZZ-3 TBS ${dep} LCA ${dep.slice(0, 11)}16:00`)));
  check("23:59 on the ground is a connection", stop("2031-03-02T13:59") === "Cyprus 2031-03-02 ", stop("2031-03-02T13:59"));
  check("24 hours on the ground is a stay", stop("2031-03-02T14:00") === "Georgia 2031-03-01 2031-03-02; Cyprus 2031-03-02 ");
  b = build(ev("e", "2031-03-01", "2031-03-20", "ZZ-1 SVO 2031-03-01T23:30 LCA 2031-03-02T03:00", "ZZ-2 LCA 2031-03-19T23:50 SVO 2031-03-20T04:00"));
  check("over midnight: local dates of each side", b.stays[0].arrival === "2031-03-02" && b.stays[0].left === "2031-03-01" && b.stays[0].departure === "2031-03-19", b.stays);
  b = build(ev("e", "2031-03-10", "2031-03-20", "ZZ-5 AKL 2031-03-10T12:00 HNL 2031-03-09T21:00", "ZZ-6 HNL 2031-03-09T23:00 YVR 2031-03-10T08:00"));
  check("across the date line the order of the chain is kept", brief(b) === "Canada 2031-03-10 " && b.stays[0].from === "New Zealand" && !b.notes.length, b);
  b = build(ev("e", "2031-03-01", "2031-03-25", "ZZ-0 LED 2031-03-01T06:00 SVO 2031-03-01T07:00", OUT, "ZZ-7 LCA 2031-03-05T10:00 PFO 2031-03-05T10:40", BACK));
  check("a domestic flight does not split or start a stay", b.stays[0].arrival === "2031-03-01" && b.stays[0].departure === "2031-03-20" && b.stays[0].from === "Russia", b.stays);
  b = build(ev("e", "2031-03-01", "2031-03-05", OUT), ev("f", "2031-03-18", "2031-03-20", BACK));
  check("the return in another event ends the stay", b.stays[0].departure === "2031-03-20" && !b.stays[0].open, b.stays);
  const later = (day) => `ZZ-5 LCA ${day}T15:00 IST ${day}T17:00`;
  b = build(ev("e", "2031-03-01", "2031-03-20", OUT), ev("n", "2031-05-10", "2031-05-15", later("2031-05-10")));
  check("a flight of a later event is not the end of this stay", b.stays[0].open && b.stays[0].departure === "" && /кончается 20\.03\.2031.*10\.05\.2031/.test(b.notes.join(" ")), [b.stays, b.notes]);
  b = T.buildStays([ev("e", "2031-03-01", "2031-03-20", OUT), ev("n", "2031-05-10", "2031-05-15", later("2031-05-10"))], "2031-03-05");
  check("the same before that flight has left", b.stays[0].open && b.stays[0].country === "Cyprus", b.stays);
  b = build(ev("e", "2031-03-01", "2031-03-20", OUT), ev("n", "2031-03-24", "2031-03-30", later("2031-03-24")));
  check("a flight of the next event within a week ends the stay", b.stays[0].departure === "2031-03-24" && !b.stays[0].open, b.stays);
  b = build(ev("e", "2031-03-01", "2031-03-20", OUT, BACK), ev("n", "2031-05-10", "2031-05-15", "ZZ-6 SVO 2031-05-10T10:00 IST 2031-05-10T14:00"));
  check("home lasts until the next departure from home", brief(b).includes("Russia 2031-03-20 2031-05-10"), brief(b));
  b = build(ev("e", "2031-03-01", "2031-03-05", OUT), ev("f", "2031-04-18", "2031-04-20", "ZZ-8 LCA 2031-04-18T10:00 IST 2031-04-18T12:00", "ZZ-9 IST 2031-04-18T15:00 SVO 2031-04-18T19:00"));
  check("a later way home with a connection ends the stay", b.stays[0].departure === "2031-04-18" && !b.stays[0].open, b.stays);
  b = build(ev("e", "2031-12-25", "2032-02-05", "ZZ-1 SVO 2031-12-25T10:00 LCA 2031-12-25T14:00", "ZZ-2 LCA 2032-02-05T10:00 SVO 2032-02-05T14:00"));
  check("a stay over New Year keeps its full dates", brief(b).startsWith("Cyprus 2031-12-25 2032-02-05;") && !b.stays[0].open);

  b = build(ev("e", "2031-03-01", "2031-03-25", "ZZ-1 SVO 2031-03-01T10:00 QQQ 2031-03-01T14:00"));
  check("an unknown airport gives a remark, not a guess", !b.stays.length && /QQQ/.test(b.notes.join()) && b.held.size === 1, b);
  b = build(ev("e", "2031-03-01", "2031-03-10", OUT), ev("f", "2031-04-01", "2031-04-09", "ZZ-8 IST 2031-04-01T10:00 SVO 2031-04-01T14:00"));
  check("a broken chain is remarked, a past departure is not guessed", !/Cyprus/.test(brief(b)) && b.held.has("e:ZZ-1:SVO-LCA") && /цепочка разорвана/.test(b.notes.join()), b);
  b = T.buildStays([ev("e", "2031-03-01", "2031-03-10", OUT), ev("f", "2031-04-01", "2031-04-09", "ZZ-8 IST 2031-04-01T10:00 SVO 2031-04-01T14:00")], "2031-03-15");
  check("a later flight from another country leaves the stay open while it is ahead", brief(b).startsWith("Cyprus 2031-03-01 ;") && /Не хватает рейса/.test(b.notes.join()), b);
  b = build(ev("e", "2031-03-01", "2031-03-25", OUT, { ...fl(BACK), dep: "2031-03-20" }));
  check("incomplete dates stop everything with a remark", b.incomplete && !b.stays.length && /неполные даты/.test(b.notes.join()), b);
  b = build(ev("e", "2031-03-01", "2031-03-25", "ZZ-1 SVO 2031-03-01T10:00 TBS 2031-03-01T14:00", fl("ZZ-3 TBS 2031-03-01T20:00 LCA 2031-03-01T21:00", "cancelled")));
  check("a cancelled second leg does not turn the connection into a stay", !b.stays.length && /ZZ-3 отменён/.test(b.notes.join()), b);
  b = build(ev("e", "2031-03-01", "2031-03-25", OUT), ev("copy", "2031-03-01", "2031-03-25", OUT));
  check("the same ticket in two events is one stay", b.stays.length === 1);
}

console.log("\nThe answer of life.schedule:");
{
  const good = { year: 2031, data: { year: 2031, trips: [ev("e", "2031-03-01", "2031-03-20", OUT)] } };
  check("a correct answer is read once for several years", T.readFeed([good, { year: 2032, data: { year: 2032, trips: good.data.trips } }]).length === 1);
  const bad = [null, {}, [], { year: 2030, trips: [] }, { year: 2031 }, { year: 2031, trips: [{}] }, { year: 2031, trips: [ev("e", "2031-03-20", "2031-03-01")] },
    { year: 2031, trips: [ev("e", "2031-03-01", "2031-03-20", { ...fl(OUT), to: "lca" })] }, { year: 2031, trips: [ev("e", "2031-03-01", "2031-03-20", { ...fl(OUT), status: "?" })] }];
  check("a wrong answer is refused as a whole", bad.every((data) => T.readFeed([good, { year: 2031, data }]) === null));
}

console.log("\nJournal rules:");
{
  const trip = ev("e", "2031-03-01", "2031-03-25", OUT), b = build(trip), run = (rows, state, x = b, year = 2031) => T.reconcile(rows, state, x, year, NOW);
  let r = run([row("Russia", "2031-01-01", "2031-03-01")]);
  check("the stay is added next to the row before it", list(r.trips) === "Russia 2031-01-01 2031-03-01; Cyprus 2031-03-01  T" && r.added === 1, r.trips);
  check("again: nothing to do", run(r.trips).ops.length === 0);
  const own = r.trips, id = "e:ZZ-1:SVO-LCA";
  let moved = run(own, {}, build(ev("e", "2031-03-02", "2031-03-25", "ZZ-1 SVO 2031-03-02T10:00 LCA 2031-03-02T14:00")));
  check("a rescheduled flight moves its own row", moved.updated === 1 && moved.added === 0 && /Cyprus 2031-03-02  T/.test(list(moved.trips)), moved);
  check("and the lost day before it is shown", moved.conflicts.length === 1 && moved.conflicts[0].kind === "join" && moved.conflicts[0].after[0].date_departure === "2031-03-02", moved.conflicts);
  r = run(own, {}, build(ev("e", "2031-03-01", "2031-03-25", fl(OUT, "cancelled"))));
  check("a cancelled flight removes only its row", r.removed === 1 && list(r.trips) === "Russia 2031-01-01 2031-03-01", r);
  r = run(own, {}, build(ev("e", "2031-03-01", "2031-03-25", "ZZ-1 SVO 2031-03-01T10:00 QQQ 2031-03-01T14:00")));
  check("a flight that became unclear in another way removes the old stay but guesses nothing", r.added === 0);
  r = run(own, {}, { ...b, stays: [], held: new Set([id]) });
  check("a held flight keeps its saved row", r.ops.length === 0);
  r = run(own, {}, build(ev("e", "2031-03-01", "2031-03-25", OUT, BACK)));
  check("a return ticket fills the departure in", /Cyprus 2031-03-01 2031-03-20 T/.test(list(r.trips)) && r.updated === 1 && r.added === 1, list(r.trips));

  const both = build(ev("e", "2031-03-01", "2031-03-25", OUT, "ZZ-2 LCA 2031-03-25T15:00 SVO 2031-03-25T19:00")), home = row("Russia", "2031-03-25", "2031-05-01");
  const later = build(ev("e", "2031-03-02", "2031-03-25", "ZZ-1 SVO 2031-03-02T10:00 LCA 2031-03-02T14:00", "ZZ-2 LCA 2031-03-25T15:00 SVO 2031-03-25T19:00"));
  const pair = (rows, state = {}, x = both) => run([...rows, home], state, x);
  r = pair([row("Кипр", "2031-03-01", "2031-03-25", { comment: "сам" })]);
  check("the same country and dates by hand: no double", r.ops.length === 0 && r.conflicts.length === 0, r);
  const mine = [row("Cyprus", "2031-03-01", "2031-03-22", { comment: "сам" })];
  r = pair(mine);
  check("another departure by hand is asked, not changed", r.ops.length === 0 && r.conflicts[0].kind === "departure" && eq(r.trips, [...mine, home]), r);
  check("take: the manual row becomes the ticket row", list(T.replaceRows(mine, r.conflicts[0].before, r.conflicts[0].after)) === "Cyprus 2031-03-01 2031-03-25 T");
  check("keep: not asked again", pair(mine, { skip: r.conflicts[0].skip }).conflicts.length === 0);
  check("asked again when the flight moves", pair(mine, { skip: r.conflicts[0].skip }, later).conflicts.length === 1);
  const over = [row("Russia", "2031-01-01", "2031-12-31")];
  r = run(over, {}, { ...both, stays: both.stays.slice(0, 1) });
  check("a manual row of another country over the stay is asked", r.ops.length === 0 && r.conflicts[0].kind === "overlap" && eq(r.trips, over), r);
  const cut = T.replaceRows(over, r.conflicts[0].before, r.conflicts[0].after);
  check("take: the days are cut out, none is doubled", list(cut) === "Russia 2031-01-01 2031-03-01; Cyprus 2031-03-01 2031-03-25 T; Russia 2031-03-25 2031-12-31" && run(cut, {}, both).conflicts.length === 0, list(cut));
  r = pair([row("Cyprus", "2031-02-28", "2031-03-25")]);
  check("the same stay with an earlier arrival by hand is asked", r.conflicts.length === 1 && r.conflicts[0].after.length === 1, r.conflicts);
  r = run([row("Russia", "2031-03-20", "2031-04-20")], {}, build(ev("e", "2031-03-01", "2031-03-20", OUT, BACK)));
  check("home by hand after the return: the open end does not argue", r.conflicts.length === 0 && r.added === 1, r);

  // No return ticket against rows written by hand. "Today" moves around the planned departure.
  const plan = [row("Russia", "2031-02-10", "2031-03-01", { comment: "план" }), row("Cyprus", "2031-03-01", "2031-03-22", { comment: "план" })];
  const on = (today, rows = plan, state = {}, x = b) => T.reconcile(rows, state, x, 2031, today);
  r = on("2031-03-02");
  check("open: a planned departure by hand is asked", r.ops.length === 0 && r.conflicts.length === 1 && /в журнале выезд 22\.03\.2031, обратного билета нет\.$/.test(r.conflicts[0].text), r.conflicts);
  check("open: take empties the departure", list(T.replaceRows(plan, r.conflicts[0].before, r.conflicts[0].after)) === "Russia 2031-02-10 2031-03-01; Cyprus 2031-03-01  T");
  check("open: keep is remembered until the return ticket", on("2031-03-02", plan, { skip: r.conflicts[0].skip }).conflicts.length === 0 && on("2031-03-02", plan, { skip: r.conflicts[0].skip }, both).conflicts.length === 1);
  check("open: on the day of the departure it is still asked, the day after it is not", on("2031-03-22").conflicts.length === 1 && on("2031-03-23").conflicts.length === 0 && on("2031-03-23").ops.length === 0);
  const ahead = [row("Greece", "2031-03-10", "2031-03-15"), row("Cyprus", "2031-03-15", "2031-03-22")];
  r = on("2031-03-02", ahead);
  check("open: rows that begin later are not touched and not asked about", r.conflicts.length === 0 && list(r.trips) === "Cyprus 2031-03-01  T; Greece 2031-03-10 2031-03-15; Cyprus 2031-03-15 2031-03-22", r);
  r = on("2031-03-02", over);
  check("open: a row of another country over the arrival is cut before it", r.conflicts.length === 1 && list(T.replaceRows(over, r.conflicts[0].before, r.conflicts[0].after)) === "Russia 2031-01-01 2031-03-01; Cyprus 2031-03-01  T", r.conflicts);

  const skip = { skip: { [id]: b.stays[0].sig } };
  check("a deleted row stays deleted", run([], skip).ops.length === 0);
  check("an edited end of the event changes nothing", run([], skip, build(ev("e", "2031-03-01", "2031-03-27", OUT))).ops.length === 0);
  check("a moved flight brings it back", run([], skip, build(ev("e", "2031-03-02", "2031-03-25", "ZZ-1 SVO 2031-03-02T10:00 LCA 2031-03-02T14:00"))).added === 1);

  r = run([row("Russia", "2031-01-01", "2031-03-01")]);
  let state = T.remember({}, r, "2031-01-01T00:00:00Z"), u = T.undo(r.trips, state);
  check("undo removes the added row and it does not return", list(u.trips) === "Russia 2031-01-01 2031-03-01" && run(u.trips, u.state).ops.length === 0 && !u.state.last, u);
  r = run(own, {}, build(ev("e", "2031-03-01", "2031-03-25", fl(OUT, "cancelled"))));
  u = T.undo(r.trips, T.remember({}, r, "x"));
  check("undo of a removal keeps the row", list(u.trips) === list(own) && run(u.trips, u.state, build(ev("e", "2031-03-01", "2031-03-25", fl(OUT, "cancelled")))).ops.length === 0);
  u = T.undo([row("Cyprus", "2031-03-01", "2031-03-24")], state);
  check("undo leaves a row edited since", u.missed === 1 && list(u.trips) === "Cyprus 2031-03-01 2031-03-24");

  const w = build(ev("w", "2031-12-25", "2032-02-05", "ZZ-1 SVO 2031-12-25T10:00 LCA 2031-12-25T14:00"));
  const at = (year, today, x = w, rows = []) => T.reconcile(rows, {}, x, year, today);
  check("open: on 31.12 only the year of arrival, from 01.01 the new year too", at(2031, "2031-12-31").added === 1 && at(2032, "2031-12-31").added === 0 && at(2032, "2032-01-01").added === 1 && at(2033, "2032-01-01").added === 0 && at(2030, "2032-01-01").added === 0);
  check("open: a flight still ahead is in the journal of its year", at(2031, "2030-05-01").added === 1 && at(2032, "2030-05-01").added === 0);
  const w2 = build(ev("w", "2031-12-25", "2032-02-05", "ZZ-1 SVO 2031-12-25T10:00 LCA 2031-12-25T14:00", "ZZ-2 LCA 2032-02-05T10:00 SVO 2032-02-05T14:00"));
  check("with a return ticket: both years at once, not a third", at(2031, "2031-12-26", w2).added === 1 && /Cyprus 2031-12-25 2032-02-05 T/.test(list(at(2032, "2031-12-26", w2).trips)) && !/Cyprus/.test(list(at(2033, "2031-12-26", w2).trips)));
  check("a cancelled return empties the departure and leaves the year that has not begun", list(at(2031, "2031-12-26", w, at(2031, "2031-12-26", w2).trips).trips) === "Cyprus 2031-12-25  T" && at(2032, "2031-12-26", w, at(2032, "2031-12-26", w2).trips).trips.length === 0);

  // Greece: two Cyprus rows meeting on one day are a separate old rule (left and returned the same day).
  const t = { ...own.find(T.isTicket), trip_country: "Greece", date_departure: "2031-03-25" }, next = row("Greece", "2031-03-25", "2031-03-30");
  const merged = mergeAdjacentTrips([t, next, row("Greece", "2031-03-30", "2031-04-02")], { tax_year: 2031, settings: {} });
  check("joining keeps the ticket row apart and joins manual ones", list(merged) === "Greece 2031-03-01 2031-03-25 T; Greece 2031-03-25 2031-04-02" && merged[0].source_id === id, list(merged));
  const count = (trips) => JSON.stringify(calculateCyprusResidency({ tax_year: 2031, settings: {}, trips, has_cyprus_home: "yes", has_cyprus_business_or_employment_or_directorship: "yes", possible_tax_resident_elsewhere: "no" }).country_day_breakdown.map((e) => [e.country, e.days]));
  check("a shared day is not counted twice", count([t, next]) === count([row("Greece", "2031-03-01", "2031-03-30")]), [count([t, next]), count([row("Greece", "2031-03-01", "2031-03-30")])]);
  const shared = JSON.parse(count([row("Russia", "2031-01-01", "2031-03-01"), { ...own.find(T.isTicket), date_departure: "2031-03-25" }, row("Russia", "2031-03-25", "2031-12-31")]));
  check("the days of all countries never exceed the year", shared.reduce((n, [, d]) => n + d, 0) <= 365, shared);
}

console.log("\nCounting a stay without a departure:");
{
  const open = (c, a) => row(c, a, "", { source: "ticket", source_id: "e:ZZ-1:SVO-LCA", source_sig: "s" });
  const calc = (today, trips, tax_year = 2031, settings = {}) => calculateCyprusResidency({ tax_year, today, trips, settings, has_cyprus_home: "yes", has_cyprus_business_or_employment_or_directorship: "yes", possible_tax_resident_elsewhere: "no" });
  const days = (r, c = "Cyprus") => (r.country_day_breakdown.find((x) => x.country === c) || { days: 0 }).days;
  const X = open("Cyprus", "2031-12-25");
  let r = calc("2031-12-26", [X]);
  check("from the arrival through today", days(r) === 2 && r.trips_table[0].open_until === "today" && r.trips_table[0].counted_to === "2031-12-26", r.trips_table);
  check("not an error and not an incomplete period", !r.errors.length && !r.disputed_or_incomplete_periods.length && r.trips_table[0].valid && !r.warnings.some((w) => w.type === "incomplete_cyprus_data"), r);
  check("on the day of arrival: one day", days(calc("2031-12-25", [X])) === 1);
  r = calc("2031-12-24", [X]);
  check("an arrival ahead: no days", days(r) === 0 && !r.errors.length && r.trips_table[0].open_until === "future" && r.trips_table[0].counted_to === null, r.trips_table);
  check("31.12: the whole day counts, the new year has none", days(calc("2031-12-31", [X])) === 7 && days(calc("2031-12-31", [X], 2032)) === 0);
  r = calc("2032-01-01", [X]);
  check("01.01: the old year stops at 31.12, the new one has a day", days(r) === 7 && r.trips_table[0].open_until === "year_end" && r.trips_table[0].counted_to === "2031-12-31" && days(calc("2032-01-01", [X], 2032)) === 1, r.trips_table);
  r = calc("2031-04-01", [open("Cyprus", "2031-03-01"), row("Greece", "2031-03-10", "2031-03-15")]);
  check("it ends when the next row begins, without a double day", days(r) === 9 && days(r, "Greece") === 5 && !r.errors.length && r.trips_table[0].open_until === "next", r.country_day_breakdown);
  check("the setting for the day of departure is respected", days(calc("2031-04-01", [open("Cyprus", "2031-03-01"), row("Georgia", "2031-03-10", "2031-03-15")], 2031, { departure_day_counts_for_cyprus: true })) === 10);
  check("a next row still ahead does not cut today", days(calc("2031-03-05", [open("Cyprus", "2031-03-01"), row("Greece", "2031-03-10", "2031-03-15")])) === 5);
  r = calc("2031-03-10", [open("Cyprus", "2031-03-01"), row("Cyprus", "2031-03-05", "2031-03-08")]);
  check("continued by a Cyprus row by hand: nobody left that day", days(r) === 7 && !r.disputed_or_incomplete_periods.length, r);
  check("a short stop on the day of arrival does not end it", days(calc("2031-03-05", [row("Georgia", "2031-03-01", "2031-03-01"), open("Cyprus", "2031-03-01")])) === 5);
  check("another country is counted the same way", days(calc("2031-03-05", [open("Russia", "2031-03-01")]), "Russia") === 5);
  r = calc("2031-12-26", [row("Cyprus", "2031-12-25", "")]);
  check("an empty departure by hand is an error as before", days(r) === 0 && r.errors.some((e) => e.type === "missing_required_field" && e.field === "date_departure") && !r.trips_table[0].valid && !("open_until" in r.trips_table[0]), r.errors);
  check("today does not matter for ordinary rows", eq(calc("2031-01-01", plan2()), calc("2031-12-31", plan2())));
  check("the date is the date in Cyprus", cyprusToday(new Date("2031-12-31T21:59:00Z")) === "2031-12-31" && cyprusToday(new Date("2031-12-31T22:00:00Z")) === "2032-01-01" && cyprusToday(new Date("2031-07-01T21:00:00Z")) === "2031-07-02");
  const sorted = mergeAdjacentTrips([X, row("Cyprus", "2031-12-20", "2031-12-25"), row("Cyprus", "2031-12-28", "2031-12-30")], { tax_year: 2031, settings: {} });
  check("sorting and joining keep the open row in its place", list(sorted) === "Cyprus 2031-12-20 2031-12-25; Cyprus 2031-12-25  T; Cyprus 2031-12-28 2031-12-30", list(sorted));
}
function plan2() { return [row("Cyprus", "2031-03-01", "2031-03-22"), row("Greece", "2031-05-01", "2031-05-09")]; }

// ------------------------------------------------------------------ page
const html = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
const src = (f) => fs.readFileSync(path.join(ROOT, "public", f), "utf8");
const Y = 2031;
(async () => {
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`, api = `${base}/api/default-draft`;
  let clock = "2032-01-10", trips = [], mode = "ok", hold = null, posts = [], asked = [];
  const answer = (year) => ({ year, trips: trips.filter((t) => t.start.slice(0, 4) <= year && year <= t.end.slice(0, 4)) });
  async function open(where = "/cyprus-denis/", draftFails = false) {
    const dom = new JSDOM(html, { url: base + where, runScripts: "outside-only", pretendToBeVisual: true }), win = dom.window;
    win.fetch = async (input, init = {}) => {
      const url = new URL(input, base);
      if (url.pathname.startsWith("/life-schedule/")) {
        asked.push(url.search);
        if (hold) await hold;
        if (mode === "network") throw new Error("offline");
        const reply = (status, body) => ({ status, ok: status < 400, json: async () => { if (body === undefined) throw new Error("html"); return body; } });
        const year = Number(url.searchParams.get("year"));
        if (mode === "401") return reply(401, { error: "x" });
        if (mode === "403") return reply(403, { error: "x" });
        if (mode === "404") return reply(404, {});
        if (mode === "html") return reply(200, undefined);
        if (mode === "partial" && year === Y + 1) return reply(500, {});
        if (mode === "wrong") return reply(200, { year, trips: "x" });
        return reply(200, { year, trips: trips.filter((t) => Number(t.start.slice(0, 4)) <= year && year <= Number(t.end.slice(0, 4))) });
      }
      if (draftFails && url.pathname.includes("default-draft")) return { status: 500, ok: false, json: async () => ({ ok: false, error: "x" }) };
      if (init.method === "POST" && url.pathname.endsWith("/default-draft")) posts.push(JSON.parse(init.body).payload);
      return fetch(url, init);
    };
    const at = Date.parse(clock + "T09:00:00Z") - Date.now(), Real = win.Date;
    win.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + at); } };
    win.confirm = () => true;
    win.Element.prototype.scrollIntoView = function () {};
    win.document.querySelector("#tax_year").setAttribute("value", String(Y));
    for (const f of ["calc.js", "airports.js", "tickets.js", "app.js"]) win.eval(src(f));
    await sleep(450);
    const $ = (s) => win.document.querySelector(s), $$ = (s) => [...win.document.querySelectorAll(s)];
    const fire = (el, type) => el.dispatchEvent(new win.Event(type, { bubbles: true }));
    return { win, $, $$, fire, set: (el, v) => { el.value = v; fire(el, "input"); fire(el, "change"); },
      rows: () => $$("#trips-body tr").map((tr) => [tr.querySelector(".trip-country").value, tr.querySelector(".trip-arrival").value, tr.querySelector(".trip-departure").value].join(" ") + (tr.querySelector(".ticket-badge") ? " T" : "")).join("; "),
      line: () => ($("#ticket-panel").hidden ? "" : $("#ticket-line").textContent) };
  }
  const stored = async (year = Y) => { const d = await (await fetch(`${api}?tax_year=${year}`)).json(); return d.found ? d.payload : null; };
  const versions = async (year = Y) => (await (await fetch(`${api}/versions?tax_year=${year}`)).json()).total_versions;
  const save = async (year, rows, extra = {}) => { const r = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ payload: { tax_year: year, trips: rows, ...extra } }) }); return r.status; };
  const RU = row("Russia", "2031-01-01", "2031-12-25", { comment: "вручную" });
  const FLY = "ZZ-1 SVO 2031-12-25T10:00 LCA 2031-12-25T14:00", winter = () => [ev("w", "2031-12-25", "2032-02-05", FLY)];
  const clean = async () => { posts = []; asked = []; mode = "ok"; };

  console.log("\nPage: opening fills the journal:");
  trips = winter();
  await save(Y, [RU]);
  let a = await open();
  check("the stay is in the table with a mark, no presses", a.rows() === "Russia 2031-01-01 2031-12-25; Cyprus 2031-12-25  T", a.rows());
  check("the row says there is no departure ticket yet", a.$(".ticket-approx")?.textContent === "выезд: билета пока нет");
  check("a short line stands above the journal", /^Из билетов: добавлено 1, обновлено 0/.test(a.line()) && !a.$("#ticket-undo").hidden, a.line());
  check("saved with the mark by the normal autosave, the manual row is untouched", list((await stored()).trips) === "Russia 2031-01-01 2031-12-25; Cyprus 2031-12-25  T" && (await stored()).trips[0].comment === "вручную");
  check("the list before it is in the archive", (await versions()) === 1);
  check("the new year, already begun, has it too", list((await stored(Y + 1)).trips) === "Cyprus 2031-12-25  T", await stored(Y + 1));
  check("the calculation includes it", /Cyprus/.test(a.$("#inline-country-chips").textContent));
  await clean();
  a = await open(); await sleep(1200);
  check("opening again writes nothing", posts.length === 0 && (await versions()) === 1 && /добавлено 1/.test(a.line()), posts);

  console.log("\nPage: moved and cancelled:");
  await clean();
  trips = [ev("w", "2031-12-24", "2032-02-05", FLY, "ZZ-2 LCA 2032-02-03T15:00 SVO 2032-02-03T19:00")];
  a = await open();
  check("a return ticket updates the row in both years", /Cyprus 2031-12-25 2032-02-03 T/.test(a.rows()) && /Cyprus 2031-12-25 2032-02-03 T; Russia 2032-02-03  T/.test(list((await stored(Y + 1)).trips)) && /обновлено 1/.test(a.line()), [a.rows(), a.line(), list((await stored(Y + 1)).trips)]);
  trips = [ev("w", "2031-12-25", "2032-02-05", fl(FLY, "cancelled"))];
  a = await open();
  check("a cancelled flight removes it in both years", a.rows() === "Russia 2031-01-01 2031-12-25" && (await stored(Y + 1)).trips.length === 0 && /убрано 1/.test(a.line()), [a.rows(), a.line(), await stored(Y + 1)]);

  console.log("\nPage: undo, delete, edit:");
  trips = winter();
  a = await open();
  a.$("#ticket-undo").click(); await sleep(300);
  check("undo restores the list and saves", a.rows() === "Russia 2031-01-01 2031-12-25" && (await stored()).trips.length === 1, a.rows());
  await clean(); a = await open(); await sleep(300);
  check("an undone change does not come back", a.rows() === "Russia 2031-01-01 2031-12-25" && posts.filter((p) => p.tax_year === Y).length === 0, a.rows());

  await save(Y, [RU]); await save(Y + 1, []);
  a = await open();
  a.$$("#trips-body tr")[1].querySelector(".remove-trip").click(); await sleep(1300);
  check("deleting the row is saved", (await stored()).trips.length === 1);
  await clean(); a = await open();
  check("a deleted row does not come back", a.rows() === "Russia 2031-01-01 2031-12-25" && posts.length === 0, a.rows());
  trips = [ev("w", "2031-12-26", "2032-02-05", FLY.replaceAll("-25T", "-26T"))];
  a = await open();
  check("it comes back when the flight moves", /Cyprus 2031-12-26  T/.test(a.rows()), a.rows());
  check("the lost day of the manual row is shown with a choice", a.$$(".ticket-conflict").length === 1 && /кончается раньше вылета/.test(a.$(".ticket-conflict").textContent));
  a.$(".ticket-conflict .ticket-btn").click(); await sleep(300);
  check("take from the ticket stretches the row", /Russia 2031-01-01 2031-12-26; Cyprus/.test(a.rows()) && !a.$$(".ticket-conflict").length && (await stored()).trips[0].date_departure === "2031-12-26", a.rows());

  await save(Y, [RU]); await save(Y + 1, []); trips = winter();
  a = await open();
  a.set(a.$$("#trips-body tr")[1].querySelector(".trip-departure"), "2032-01-20"); await sleep(1300);
  check("editing by hand makes the row manual", a.rows().endsWith("Cyprus 2031-12-25 2032-01-20") && !(await stored()).trips[1].source, a.rows());
  await clean(); a = await open();
  check("the edited row is not touched and not asked about", a.rows().endsWith("Cyprus 2031-12-25 2032-01-20") && !a.$$(".ticket-conflict").length && !posts.length, a.rows());

  console.log("\nPage: rows written by hand:");
  await save(Y, [RU, row("Cyprus", "2031-12-25", "2032-02-01")]); await save(Y + 1, []);
  await clean(); a = await open();
  check("another departure: shown, nothing written", a.$$(".ticket-conflict").length === 1 && a.rows().endsWith("Cyprus 2031-12-25 2032-02-01") && !posts.some((p) => p.tax_year === Y), a.rows());
  a.$$(".ticket-conflict .ticket-btn")[1].click(); await sleep(300);
  a = await open();
  check("keep is remembered", !a.$$(".ticket-conflict").length && a.rows().endsWith("Cyprus 2031-12-25 2032-02-01"));
  await save(Y, [{ ...RU, date_departure: "2031-12-31" }]);
  a = await open();
  check("a row of another country over the ticket: shown, days not doubled", a.$$(".ticket-conflict").length === 1 && a.rows() === "Russia 2031-01-01 2031-12-31", a.rows());
  a.$(".ticket-conflict .ticket-btn").click(); await sleep(300);
  check("take cuts the manual row", a.rows() === "Russia 2031-01-01 2031-12-25; Cyprus 2031-12-25  T", a.rows());
  a.$("#ticket-undo").click(); await sleep(300);
  check("and can be undone", a.rows() === "Russia 2031-01-01 2031-12-31", a.rows());

  console.log("\nPage: failures change nothing:");
  await save(Y, [RU]); await save(Y + 1, []); trips = winter();
  const before = [await versions(), JSON.stringify(await stored())];
  for (const m of ["network", "401", "403", "404", "html", "wrong", "partial"]) {
    await clean(); mode = m; a = await open(); await sleep(m === "wrong" ? 1200 : 0);
    check(`${m}: journal and archive as they were, with a remark`, !posts.length && a.rows() === "Russia 2031-01-01 2031-12-25" && /Журнал не изменён/.test(a.line()), [a.rows(), a.line()]);
  }
  await clean(); a = await open("/cyprus-denis/", true);
  check("an unloaded journal: tickets are not even read", !posts.length && !asked.length && a.line() === "");
  check("the stored list is the same", eq(before, [await versions(), JSON.stringify(await stored())]));
  await clean(); a = await open("/cyprus-other/");
  check("another calculator with this code has no automation", !asked.length && !posts.length && a.line() === "");

  console.log("\nPage: typing and other years:");
  let go; hold = new Promise((r) => { go = r; });
  await clean(); a = await open();
  a.$(".trip-comment").focus(); go(); hold = null; await sleep(200);
  check("a row is not replaced while a field is being edited", a.rows() === "Russia 2031-01-01 2031-12-25" && a.win.document.activeElement.className === "trip-comment");
  a.set(a.$(".trip-comment"), "правлю"); a.$(".trip-comment").blur(); await sleep(300);
  check("it is added after the field is left, the edit is kept", /Cyprus.* T$/.test(a.rows()) && (await stored()).trips[0].comment === "правлю", a.rows());
  const year = a.$("#tax_year");
  await clean(); a.set(year, String(Y + 1)); await sleep(500);
  check("choosing the next year opens its own list", a.rows() === "Cyprus 2031-12-25  T" && list((await stored()).trips).startsWith("Russia"), a.rows());
  a.$(".trip-comment"); a.$("#add-trip").click();
  const fresh = a.$$("#trips-body tr").pop();
  a.set(fresh.querySelector(".trip-country"), "Greece"); a.set(fresh.querySelector(".trip-arrival"), "2032-05-01"); a.set(fresh.querySelector(".trip-departure"), "2032-05-09");
  a.set(year, String(Y)); await sleep(500);
  check("unsaved edits go to the year they were made in", /Greece/.test(list((await stored(Y + 1)).trips)) && !/Greece/.test(list((await stored()).trips)) && /^Russia/.test(a.rows()), a.rows());
  await clean(); a.set(year, "2040"); await sleep(1400);
  check("a year without rows is only looked at", (await stored(2040)) === null && !posts.length, posts);

  console.log("\nPage: no departure ticket:");
  clock = "2031-12-26"; trips = winter();
  await save(Y, [row("Russia", "2031-12-03", "2031-12-25"), row("Cyprus", "2031-12-25", "2032-01-19", { comment: "план" })]); await save(Y + 1, []);
  await clean(); a = await open();
  check("a planned departure by hand: shown with a choice, nothing written", a.$$(".ticket-conflict").length === 1 && /в журнале выезд 19\.01\.2032, обратного билета нет/.test(a.$(".ticket-conflict").textContent) && !posts.length, a.$("#ticket-panel").textContent);
  a.$(".ticket-conflict .ticket-btn").click(); await sleep(300);
  check("take: the departure is empty here and on the server", a.rows() === "Russia 2031-12-03 2031-12-25; Cyprus 2031-12-25  T" && (await stored()).trips[1].date_departure === "", a.rows());
  check("the table says how far it is counted", a.$$(".trip-counted-days")[1].textContent === "2 дн. по сегодня" && /Cyprus2 дн\. по сегодня/.test(a.$("#inline-country-chips").textContent), a.$("#inline-country-chips").textContent);
  check("so do the result and the country table", /^по сегодня · /.test(a.$("[data-testid=kpi-cyprus-days-sub]").textContent) && /по сегодня \(26\.12\.2031\), билета на выезд нет/.test(a.$("#country-body").textContent));
  check("no input errors are shown", !/не заполнено/.test(a.$("#results").textContent));
  const report = a.$("#consultant-report").textContent;
  check("the report says it too", /- Cyprus: 2 дн\. по сегодня/.test(report) && /- Дней на Кипре: 2 по сегодня/.test(report) && /2031-12-25 -> по сегодня \(26\.12\.2031\), билета на выезд нет/.test(report), report.slice(0, 300));
  check("the year that has not begun does not get the row", (await stored(Y + 1)).trips.length === 0);
  a.set(a.$("#tax_year"), String(Y + 1)); await sleep(500);
  check("nor when it is opened", !/Cyprus/.test(a.rows()), a.rows());
  a = await open(); await sleep(300);
  const calm = [await versions(), await versions(Y + 1)];
  clock = "2031-12-31"; await clean(); a = await open(); await sleep(1200);
  check("the next day counts more and writes nothing", a.$$(".trip-counted-days")[1].textContent === "7 дн. по сегодня" && !posts.length && eq(calm, [await versions(), await versions(Y + 1)]), posts);
  clock = "2032-01-01"; a = await open(); await sleep(300);
  check("on 1 January the new year gets it by itself", list((await stored(Y + 1)).trips) === "Cyprus 2031-12-25  T" && a.$$(".trip-counted-days")[1].textContent === "7 дн.", list((await stored(Y + 1)).trips));
  a.set(a.$("#tax_year"), String(Y + 1)); await sleep(500);
  check("and counts from 1 January", a.$(".trip-counted-days").textContent === "1 дн. по сегодня", a.$(".trip-counted-days").textContent);
  clock = "2031-12-26"; trips = [ev("w", "2031-12-25", "2032-02-05", FLY, "ZZ-2 LCA 2032-01-20T15:00 SVO 2032-01-20T19:00")];
  a = await open();
  check("the return ticket fills the departure in", /Cyprus 2031-12-25 2032-01-20 T/.test(a.rows()) && !a.$(".ticket-approx") && /обновлено 1/.test(a.line()), a.rows());
  await save(Y, [row("Cyprus", "2031-12-25", "2032-01-19", { comment: "план" })]); await save(Y + 1, []); trips = winter();
  a = await open(); a.$$(".ticket-conflict .ticket-btn")[1].click(); await sleep(300); a = await open();
  check("keep: the planned date stays, no more questions", a.rows() === "Cyprus 2031-12-25 2032-01-19" && !a.$$(".ticket-conflict").length, a.rows());
  clock = "2032-01-10";

  console.log("\nServer and old data:");
  await save(2035, [row("Greece", "2035-05-01", "2035-05-09")]);
  check("an old list is read without migration", eq(Object.keys(await stored(2035)).sort(), ["tax_year", "trips"]));
  const good = { ...row("Cyprus", "2035-06-01", "2035-06-09"), source: "ticket", source_id: "x:ZZ-1:SVO-LCA", source_sig: "s" };
  check("the server keeps the mark", (await save(2035, [good], { tickets: { skip: { a: "b" } } })) === 200 && (await stored(2035)).trips[0].source_id === good.source_id && (await stored(2035)).tickets.skip.a === "b");
  const refused = [[{ ...good, source: "other" }], [{ ...good, source_id: "" }], [{ ...good, source_sig: 5 }]];
  let bad = 0; for (const x of refused) bad += (await save(2035, x)) === 400;
  for (const t of [[], { skip: [] }, { skip: { a: 1 } }, { last: { ops: 1 } }]) bad += (await save(2035, [good], { tickets: t })) === 400;
  check("wrong marks are refused", bad === 7, bad);

  await save(Y, [RU]); await save(Y + 1, []); trips = winter(); a = await open();
  const id = (await (await fetch(`${api}/versions?tax_year=${Y}`)).json()).versions[0].version_id;
  a.$("#cloud-history-toggle").click(); await sleep(200);
  a.$(`[data-version-id="${id}"] button, button[data-version-id="${id}"]`).click(); await sleep(500);
  const restored = a.rows(); a = await open();
  check("a restored version is not refilled at once", restored === "Russia 2031-01-01 2031-12-25" && a.rows() === restored, [restored, a.rows()]);
  await save(Y, [RU]); a = await open();
  a.$("#cloud-clear-trips")?.click(); await sleep(500);
  if (a.$("#cloud-clear-trips")) { a = await open(); check("a cleared list stays empty", !/Cyprus/.test(a.rows()), a.rows()); }

  console.log(failures ? `\n${failures} ticket check(s) failed` : "\nticket checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
