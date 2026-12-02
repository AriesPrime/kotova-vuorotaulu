/**
 * Recommendation engine and state changes for the shift board.
 * Pure functions over plain data, no DOM, so everything here is testable in Node.
 *
 * Conventions: times are minutes from midnight (05:30 → 330), dates are ISO strings ("2026-12-09").
 *
 * @typedef {{ x: number, y: number }} Point  map position in km
 * @typedef {{ id: string, name: string, short: string, area: string, x: number, y: number,
 *   requires: string[], window: { start: string, end: string }, backups?: string[] }} Site
 * @typedef {{ id: string, name: string, avatar: 'f'|'m', home: Point, skills: string[], workDays: number[],
 *   maxWeekHours: number, rating: number, siteHistory: Record<string, number> }} Cleaner
 * @typedef {{ id: string, siteId: string, cleanerId: string, days: number[], start: string, end: string }} Contract
 * @typedef {{ id: string, siteId: string, date: string, start: number, end: number, cleanerId: string|null,
 *   status: 'assigned'|'open'|'unstaffed', sickFrom?: string, releasedFrom?: string, movedFrom?: number,
 *   movedFromDate?: string, overtime?: boolean, request?: boolean }} Job
 * @typedef {{ cleanerId: string, date: string, reason?: 'loma' }} Absence  sick day, or planned leave with reason 'loma'
 * @typedef {{ jobs: Job[], sick: Absence[], log: { at: string, text: string }[], today: string }} State
 * @typedef {{ key: string, text: string, tone: 'good'|'neutral'|'warn' }} Reason
 * @typedef {{ rule: string, msg: string }} Fail
 * @typedef {{ cleaner: Cleaner, ok: boolean, nearMiss: boolean, fails: Fail[], shift: number|null,
 *   overtime: number, score?: number, reasons?: Reason[] }} Evaluation
 */

/** Points of the 0–100 score per factor. */
export const WEIGHTS = { experience: 30, proximity: 25, gapFit: 10, hours: 15, backup: 10, rating: 10 };
const SPEED_KMH = 25, DETOUR = 1.3, BUFFER_MIN = 5, MAX_TRAVEL = 45, SHIFT_STEP = 15;

// ---------- small helpers ----------

/** "05:30" → 330. */
export const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
/** 330 → "05:30". */
export const toTime = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Day of the week, 1 = Monday … 5 = Friday (0 = Sunday). */
export const weekday = date => new Date(date + 'T12:00:00').getDay();
/** Monday of the date's week as an ISO date; weekly hour limits are counted per week. */
export const weekOf = date => {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return d.toISOString().slice(0, 10);
};
/** Straight-line distance in km between two map points. */
export const distKm = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
/** Travel time in minutes: distance × detour factor at city speed, plus a fixed buffer (0 for the same place). */
export const travelMin = (a, b) => {
  const d = distKm(a, b);
  return d === 0 ? 0 : Math.round(BUFFER_MIN + d * DETOUR / SPEED_KMH * 60);
};
/** True when some word in `text` starts with `query` ("tori" finds Torikulma, not Pankkikonttori). */
export const wordMatch = (text, query) =>
  new RegExp('(^|[^a-zåäö0-9])' + query.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'), 'i').test(text);
/** 82 → "1 h 22 min". */
export const fmtDur = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
const clamp01 = v => Math.max(0, Math.min(1, v));
const fmt = n => n.toLocaleString('fi-FI', { maximumFractionDigits: 1 });
const span = j => `${toTime(j.start)}–${toTime(j.end)}`;

/** Readable names for the skill and key codes in the data. */
export const SKILL_LABELS = {
  'hygienia': 'hygieniakoulutus', 'ikkunat': 'ikkunanpesu', 'lattiahoito': 'lattiahoito',
  'turvaperehdytys': 'turvallisuusperehdytys', 'avain-10': 'avain (Torikulma)', 'avain-60': 'avain (Virta & Co)',
};
export const skillLabel = s => SKILL_LABELS[s] || s;

// ---------- reading the state ----------

/**
 * Expands the recurring contracts into one job per contract and working day.
 * Job ids are `<contract>-<date>`, so the regular cleaner can always be found from the id.
 * @returns {Job[]}
 */
export const generateWeek = (contracts, dates) => dates.flatMap(date => contracts
  .filter(c => c.days.includes(weekday(date)))
  .map(c => ({ id: `${c.id}-${date}`, siteId: c.siteId, date, start: toMin(c.start), end: toMin(c.end), cleanerId: c.cleanerId, status: 'assigned' })));

/** The cleaner's sick day or leave on that date, if any. */
export const absence = (state, cleanerId, date) => state.sick.find(s => s.cleanerId === cleanerId && s.date === date);
export const isSick = (state, cleanerId, date) => !!absence(state, cleanerId, date);
/** The cleaner's jobs on one day, earliest first. */
export const dayJobs = (state, cleanerId, date) =>
  state.jobs.filter(j => j.cleanerId === cleanerId && j.date === date).sort((a, b) => a.start - b.start);
/** Hours booked for the cleaner in the week of `date`, optionally leaving one job out. */
export const weekHours = (state, cleanerId, date, exceptJobId) => state.jobs
  .filter(j => j.cleanerId === cleanerId && j.id !== exceptJobId && weekOf(j.date) === weekOf(date))
  .reduce((h, j) => h + (j.end - j.start) / 60, 0);
/** Another visit to the same site overlapping [start, end) that day; a customer is cleaned once at a time. */
export const siteClash = (state, siteId, date, start, end, exceptId = null) =>
  state.jobs.find(j => j.id !== exceptId && j.siteId === siteId && j.date === date && j.start < end && start < j.end) ?? null;

// ---------- recommendation ----------

/**
 * Does [start, end) at `site` fit between the cleaner's other jobs that day, travel included?
 * @param {Job[]} others the cleaner's other jobs that day
 * @returns {{ ok: true, prev: Job|null, next: Job|null } | { ok: false, msg: string }}
 */
export function checkFit(others, start, end, site, sites) {
  let prev = null, next = null;
  for (const o of others) {
    if (o.end <= start) { if (!prev || o.end > prev.end) prev = o; }
    else if (o.start >= end) { if (!next || o.start < next.start) next = o; }
    else return { ok: false, msg: `On jo toisessa työssä samaan aikaan: ${sites[o.siteId].name} ${span(o)}` };
  }
  if (prev) {
    const t = travelMin(sites[prev.siteId], site);
    if (prev.end + t > start) return { ok: false, msg: `Ei ehdi ajoissa: edellinen työ (${sites[prev.siteId].name}) päättyy ${toTime(prev.end)} ja siirtymä vie ${t} min, joten hän olisi paikalla vasta ${toTime(prev.end + t)}` };
  }
  if (next) {
    const t = travelMin(site, sites[next.siteId]);
    if (end + t > next.start) return { ok: false, msg: `Ei ehdi seuraavaan työhön: ${sites[next.siteId].name} alkaa ${toTime(next.start)} ja siirtymä vie ${t} min, joten tämän pitäisi päättyä viimeistään ${toTime(next.start - t)}` };
  }
  return { ok: true, prev, next };
}

/** The start time nearest the original, inside the customer's window, where the job fits and the site is free; null if none. */
function findShift(others, job, site, sites, state) {
  const dur = job.end - job.start;
  let best = null;
  for (let s = toMin(site.window.start); s + dur <= toMin(site.window.end); s += SHIFT_STEP) {
    if (s === job.start || !checkFit(others, s, s + dur, site, sites).ok) continue;
    if (siteClash(state, job.siteId, job.date, s, s + dur, job.id)) continue;
    if (best === null || Math.abs(s - job.start) < Math.abs(best - job.start)) best = s;
  }
  return best;
}

/**
 * Soft score 0–100 with one human-readable reason per factor.
 * @param {number} start the start time actually used (the original, or the moved one)
 * @param {{ prev: Job|null, next: Job|null }} fit the neighbouring jobs that day
 * @param {number} booked hours already booked that week
 * @returns {{ score: number, reasons: Reason[] }}
 */
function score(job, start, cleaner, site, fit, booked, sites, rating) {
  const dur = job.end - job.start, end = start + dur;
  const reasons = [];
  let total = 0;
  const add = (key, f, text, tone) => { total += WEIGHTS[key] * clamp01(f); if (text) reasons.push({ key, text, tone }); };

  const visits = cleaner.siteHistory[site.id] || 0;
  add('experience', visits / 10, visits ? `Käynyt kohteessa ${visits} kertaa` : 'Ei ole käynyt kohteessa aiemmin', visits >= 5 ? 'good' : 'neutral');

  // The jobs right before and after: how far away they are, and how much waiting they leave.
  const near = [
    fit.prev && { j: fit.prev, s: sites[fit.prev.siteId], t: travelMin(sites[fit.prev.siteId], site), label: 'Edellinen työ' },
    fit.next && { j: fit.next, s: sites[fit.next.siteId], t: travelMin(site, sites[fit.next.siteId]), label: 'Seuraava työ' },
  ].filter(Boolean);
  if (near.length) {
    const n = near.reduce((a, b) => (b.t < a.t ? b : a));
    const where = n.s === site ? 'samassa kohteessa' : `${n.s.name}, ${fmt(distKm(n.s, site))} km päässä (siirtymä ${n.t} min)`;
    add('proximity', 1 - n.t / MAX_TRAVEL, `${n.label} ${span(n.j)} ${where}`, n.t <= 15 ? 'good' : 'neutral');
    const idle = Math.min(...near.map(x => x.j === fit.prev ? start - x.j.end - x.t : x.j.start - end - x.t));
    add('gapFit', idle <= 30 ? 1 : idle <= 90 ? 0.5 : 0.15, idle <= 90 ? (idle <= 5 ? 'Sopii töiden väliin ilman odottelua' : `Töiden väliin jää ${fmtDur(idle)} odottelua`) : null, idle <= 30 ? 'good' : 'neutral');
  } else {
    const t = travelMin(cleaner.home, site);
    add('proximity', 0.6 * (1 - t / MAX_TRAVEL), `Ei muita töitä tänä päivänä, kotoa ${fmt(distKm(cleaner.home, site))} km`, 'neutral');
  }

  const left = cleaner.maxWeekHours - booked - dur / 60;
  add('hours', left / 8, left < 0 ? `Menisi ylitöiksi ${fmt(-left)} h`
    : left < 0.05 ? `Viikkotunnit täyttyvät (${fmt(cleaner.maxWeekHours)} / ${fmt(cleaner.maxWeekHours)} h)`
    : `Viikkotunteja jää tämän jälkeen ${fmt(left)} h`, left < 0 ? 'warn' : 'neutral');

  if (site.backups?.includes(cleaner.id)) add('backup', 1, 'Asiakkaan varahenkilö', 'good');
  add('rating', rating / 5, `Asiakaspalaute ${rating.toLocaleString('fi-FI', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}/5`, 'neutral');

  return { score: Math.round(total), reasons };
}

/**
 * Checks one cleaner for one job: hard rules first, then the soft score.
 * Sickness, a day off and missing skills or keys rule a cleaner out. Overtime and a start time
 * moved within the customer's window are allowed as exceptions (a "near miss") the planner must accept.
 * @returns {Evaluation}
 */
export function evaluate(job, cleaner, state, sites) {
  const site = sites[job.siteId];
  const fails = [];
  const away = absence(state, cleaner.id, job.date);
  if (away) fails.push({ rule: 'sick', msg: away.reason === 'loma' ? 'Lomalla tänä päivänä' : 'Sairaana tänä päivänä' });
  if (!cleaner.workDays.includes(weekday(job.date))) fails.push({ rule: 'dayOff', msg: 'Vapaapäivä tänä päivänä' });
  const missing = (site.requires || []).filter(r => !cleaner.skills.includes(r));
  if (missing.length) fails.push({ rule: 'skill', msg: 'Kohde vaatii, mutta häneltä puuttuu: ' + missing.map(skillLabel).join(', ') });

  const others = dayJobs(state, cleaner.id, job.date).filter(j => j.id !== job.id);
  let fit = checkFit(others, job.start, job.end, site, sites);
  let shift = null;
  if (!fit.ok) {
    fails.push({ rule: 'fit', msg: fit.msg });
    shift = findShift(others, job, site, sites, state);
    if (shift !== null) fit = checkFit(others, shift, shift + job.end - job.start, site, sites);
  }

  const booked = weekHours(state, cleaner.id, job.date, job.id);
  const over = booked + (job.end - job.start) / 60 - cleaner.maxWeekHours;
  if (over > 0) fails.push({ rule: 'hours', msg: `Viikkotunnit ylittyisivät ${fmt(over)} h (sovittu enintään ${fmt(cleaner.maxWeekHours)} h)` });

  const ok = fails.length === 0;
  const nearMiss = !ok && fails.every(f => f.rule === 'hours' || (f.rule === 'fit' && shift !== null));
  const result = { cleaner, ok, nearMiss, fails, shift: nearMiss ? shift : null, overtime: over > 0 ? over : 0 };
  if (ok || nearMiss) Object.assign(result, score(job, result.shift ?? job.start, cleaner, site, fit, booked, sites, currentRating(cleaner, state).rating));
  return result;
}

/**
 * All cleaners for a job, split into suitable (best first), possible as an exception, and ruled out.
 * The job's current cleaner and the one released from it are left out: neither is a substitute.
 */
export function recommend(job, state, cleaners, sites) {
  const all = cleaners.filter(c => c.id !== job.cleanerId && c.id !== job.releasedFrom).map(c => evaluate(job, c, state, sites));
  const byScore = (a, b) => b.score - a.score;
  return {
    candidates: all.filter(r => r.ok).sort(byScore),
    nearMisses: all.filter(r => r.nearMiss).sort(byScore),
    excluded: all.filter(r => !r.ok && !r.nearMiss),
  };
}

/**
 * Proposes a cleaner for every listed job without changing `state`.
 * Greedy: always solves the job with the fewest options next (earliest first on ties), so the best
 * people are not used up on jobs that had plenty of alternatives. Only clean picks, no exceptions.
 * @returns {{ jobId: string, cleanerId: string|null, score: number|null, why: string[] }[]} `why` = keys of the strong reasons
 */
export function fillAll(state, jobIds, cleaners, sites) {
  const sim = structuredClone(state);
  const left = new Set(jobIds);
  const plan = [];
  while (left.size) {
    let pick = null;
    for (const id of left) {
      const job = sim.jobs.find(j => j.id === id);
      const r = recommend(job, sim, cleaners, sites);
      const n = r.candidates.length, key = job.date + toTime(job.start);
      if (!pick || n < pick.n || (n === pick.n && key < pick.key)) pick = { job, r, n, key };
    }
    left.delete(pick.job.id);
    const best = pick.r.candidates[0];
    if (best) pick.job.cleanerId = best.cleaner.id;
    plan.push({ jobId: pick.job.id, cleanerId: best?.cleaner.id ?? null, score: best?.score ?? null,
      why: best ? best.reasons.filter(r => r.tone === 'good').map(r => r.key) : [] });
  }
  return plan;
}

// ---------- past days ----------

const REVIEWS = [
  { rating: 5, text: 'Todella siistiä, kiitos!' },
  { rating: 5, text: 'Hyvää työtä, kuten aina.' },
  { rating: 4, text: 'Siisti lopputulos, ikkunalaudat jäivät hieman pölyisiksi.' },
  { rating: 4, text: 'Kaikki kunnossa.' },
  { rating: 5, text: 'Keittiö oli erityisen puhdas.' },
  { rating: 3, text: 'Roska-astiat jäivät tyhjentämättä.' },
  { rating: 2, text: 'Lattiat jäivät osin pesemättä.' },
];
const hash = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/**
 * Demo stand-in for what a real system records after a visit: done if someone was assigned, and
 * about every other done job has customer feedback. Derived from the job id, so it never changes on reload.
 * @returns {{ done: boolean, review: { rating: number, text: string } | null }}
 */
export function pastOutcome(job) {
  if (!job.cleanerId) return { done: false, review: null };
  const h = hash(job.id);
  return { done: true, review: h % 100 < 50 ? REVIEWS[(h >>> 8) % REVIEWS.length] : null };
}

/** The stored rating stands for a long history, weighted like this many reviews, so one new review only nudges it. */
const HISTORY_WEIGHT = 20;

/**
 * The cleaner's stored rating blended with the reviews of jobs they did before `state.today`.
 * @returns {{ rating: number, base: number, count: number }} count = number of new reviews
 */
export function currentRating(cleaner, state) {
  const reviews = state.jobs.filter(j => j.cleanerId === cleaner.id && j.date < state.today).map(j => pastOutcome(j).review).filter(Boolean);
  const sum = cleaner.rating * HISTORY_WEIGHT + reviews.reduce((s, r) => s + r.rating, 0);
  return { rating: Math.round(sum / (HISTORY_WEIGHT + reviews.length) * 100) / 100, base: cleaner.rating, count: reviews.length };
}

// ---------- changing the state ----------

/**
 * Marks the cleaner absent on the given days and frees their jobs (status 'open', remembering who was away).
 * @param {'loma'} [reason] planned leave instead of sickness
 * @returns {Job[]} the jobs that were freed
 */
export function markSick(state, cleanerId, dates, reason) {
  const opened = [];
  for (const date of dates) {
    if (!isSick(state, cleanerId, date)) state.sick.push({ cleanerId, date, ...(reason && { reason }) });
    for (const j of state.jobs) if (j.cleanerId === cleanerId && j.date === date) {
      Object.assign(j, { cleanerId: null, status: 'open', sickFrom: cleanerId });
      opened.push(j);
    }
  }
  return opened;
}

/** Cancels one sick day and gives back the jobs still open; jobs already covered by someone else stay with them. */
export function unmarkSick(state, cleanerId, date) {
  state.sick = state.sick.filter(s => !(s.cleanerId === cleanerId && s.date === date));
  const back = state.jobs.filter(j => j.sickFrom === cleanerId && j.date === date && !j.cleanerId);
  for (const j of back) { Object.assign(j, { cleanerId, status: 'assigned' }); delete j.sickFrom; }
  return back;
}

/** Frees one job without touching the cleaner's other jobs that day. */
export function release(state, jobId) {
  const j = state.jobs.find(x => x.id === jobId);
  Object.assign(j, { releasedFrom: j.cleanerId, cleanerId: null, status: 'open' });
  return j;
}

/**
 * Whether the released cleaner can take the job back: only while it still fits their day (it may have
 * been moved, or they may have been given something else at that time meanwhile).
 */
export function canReturn(state, job, cleaner, sites) {
  return job.releasedFrom === cleaner.id && !job.cleanerId &&
    evaluate(job, cleaner, state, sites).fails.every(f => f.rule === 'hours');
}

/**
 * Gives the job to the cleaner. A shift moves the start time (the original is kept in `movedFrom`).
 * @param {{ shift?: number|null, overtime?: boolean }} [options]
 */
export function assign(state, jobId, cleanerId, { shift = null, overtime = false } = {}) {
  const j = state.jobs.find(x => x.id === jobId);
  if (shift !== null && shift !== j.start) {
    j.movedFrom ??= j.start;
    j.end = shift + (j.end - j.start);
    j.start = shift;
  }
  Object.assign(j, { cleanerId, status: 'assigned' });
  if (overtime) j.overtime = true;
  return j;
}

// ---------- demo starting state ----------

/**
 * The weeks as the demo opens: the recurring jobs plus a little history and one planned absence.
 * @returns {State}
 */
export function demoState(contracts, cleaners, sites, dates, today) {
  const st = { jobs: generateWeek(contracts, dates), sick: [], log: [], today };
  // Jari was sick last Thursday and substitutes covered his day ...
  coverAbsence(st, 'c2', ['2026-12-03'], cleaners, sites);
  // ... and Hanna was sick this Monday; her job could not be covered.
  markSick(st, 'c9', ['2026-12-07']);
  st.jobs.find(j => j.id === 'k24-2026-12-07').status = 'unstaffed';
  // Next week Sanna is on holiday, with substitutes already arranged.
  coverAbsence(st, 'c7', dates.filter(d => weekOf(d) === '2026-12-14'), cleaners, sites, 'loma');
  return st;
}

/** Frees the cleaner's jobs on those days and staffs them the way "Täytä avoimet" would; the rest won't be done. */
function coverAbsence(st, cleanerId, dates, cleaners, sites, reason) {
  const opened = markSick(st, cleanerId, dates, reason).map(j => j.id);
  for (const p of fillAll(st, opened, cleaners, sites)) {
    if (p.cleanerId) assign(st, p.jobId, p.cleanerId);
    else st.jobs.find(j => j.id === p.jobId).status = 'unstaffed';
  }
}
