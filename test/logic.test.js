import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from '../js/logic.js';

const load = n => JSON.parse(readFileSync(new URL(`../data/${n}.json`, import.meta.url)));
const cleaners = load('cleaners'), siteList = load('sites'), contracts = load('contracts');
const sites = Object.fromEntries(siteList.map(s => [s.id, s]));
const WEEK = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
const fresh = () => ({ jobs: L.generateWeek(contracts, WEEK), sick: [], log: [], today: WEEK[2] });
const byName = n => cleaners.find(c => c.name.startsWith(n)).id;
const jobAt = (st, siteId, date) => st.jobs.find(j => j.siteId === siteId && j.date === date);

// Every assigned job must satisfy the same hard rules the engine enforces.
function assertConsistent(st) {
  for (const j of st.jobs.filter(j => j.cleanerId)) {
    const c = cleaners.find(x => x.id === j.cleanerId), s = sites[j.siteId];
    const r = L.evaluate(j, c, st, sites);
    const fails = r.fails.filter(f => !(f.rule === 'hours' && j.overtime));
    assert.deepEqual(fails, [], `${j.id} (${c.name})`);
    assert.ok(j.start >= L.toMin(s.window.start) && j.end <= L.toMin(s.window.end), `${j.id} outside window`);
  }
}

test('sample week is internally consistent', () => assertConsistent(fresh()));

test('Maija sick Wed–Fri: key-holder, overtime and nobody cases', () => {
  const st = fresh(), maija = byName('Maija'), leena = byName('Leena'), mikko = byName('Mikko');
  const opened = L.markSick(st, maija, WEEK.slice(2));
  assert.equal(opened.length, 11);

  const wed10 = L.recommend(jobAt(st, '10', WEEK[2]), st, cleaners, sites);
  assert.deepEqual(wed10.candidates.map(r => r.cleaner.id), [leena]);
  L.assign(st, jobAt(st, '10', WEEK[2]).id, leena);

  const thu10 = L.recommend(jobAt(st, '10', WEEK[3]), st, cleaners, sites);
  assert.equal(thu10.candidates.length, 0);
  assert.equal(thu10.nearMisses[0].cleaner.id, leena);
  assert.equal(thu10.nearMisses[0].overtime, 2);

  const fri10 = L.recommend(jobAt(st, '10', WEEK[4]), st, cleaners, sites);
  assert.equal(fri10.candidates.length + fri10.nearMisses.length, 0);

  const wed60 = L.recommend(jobAt(st, '60', WEEK[2]), st, cleaners, sites);
  assert.equal(wed60.candidates.length, 0);
  assert.equal(wed60.nearMisses[0].cleaner.id, mikko);
  assert.equal(L.toTime(wed60.nearMisses[0].shift), '09:00');
});

test('fillAll never double-books and respects hard rules', () => {
  const st = fresh();
  L.markSick(st, byName('Maija'), WEEK.slice(2));
  const open = st.jobs.filter(j => j.status === 'open').map(j => j.id);
  const plan = L.fillAll(st, open, cleaners, sites);
  assert.equal(plan.length, open.length);
  for (const p of plan) if (p.cleanerId) L.assign(st, p.jobId, p.cleanerId);
  assertConsistent(st);
  assert.ok(plan.some(p => !p.cleanerId), 'Friday mall should stay unresolved');
  assert.ok(plan.filter(p => p.cleanerId).every(p => p.why.length > 0), 'every pick says why');
});

test('assign with shift moves the job and keeps the original time', () => {
  const st = fresh();
  L.markSick(st, byName('Maija'), [WEEK[2]]);
  const j = L.assign(st, jobAt(st, '60', WEEK[2]).id, byName('Mikko'), { shift: L.toMin('09:00') });
  assert.equal(L.toTime(j.start), '09:00');
  assert.equal(L.toTime(j.end), '10:30');
  assert.equal(L.toTime(j.movedFrom), '09:45');
  assertConsistent(st);
});

test('release frees one job and keeps the rest of the day', () => {
  const st = fresh(), maija = byName('Maija');
  const j = L.release(st, jobAt(st, '12', WEEK[0]).id);
  assert.equal(j.cleanerId, null);
  assert.equal(j.releasedFrom, maija);
  assert.equal(L.dayJobs(st, maija, WEEK[0]).length, 3);
  assert.ok(!L.isSick(st, maija, WEEK[0]));
  // she can't make it, so she must not be suggested back for this job
  const r = L.recommend(j, st, cleaners, sites);
  assert.ok(![...r.candidates, ...r.nearMisses, ...r.excluded].some(x => x.cleaner.id === maija));
  assert.ok(r.candidates.length > 0);
});

test('search matches from the start of a word', () => {
  assert.ok(L.wordMatch('Kauppakeskus Torikulma', 'tori'));
  assert.ok(!L.wordMatch('Pankkikonttori Kulma', 'tori'));
  assert.ok(L.wordMatch('Lakitoimisto Virta & Co', 'virta & co'));
  assert.ok(!L.wordMatch('Kirjasto', 'kirjasto(')); // special characters don't throw
  assert.ok(L.wordMatch('Mäntylän koulu', 'MÄNTY'));
});

test('past outcome: unstaffed jobs are not done, feedback is stable and partial', () => {
  const st = fresh(), past = st.jobs.filter(j => j.date < WEEK[2]);
  assert.deepEqual(L.pastOutcome({ ...past[0], cleanerId: null }), { done: false, review: null });
  const outcomes = past.map(L.pastOutcome);
  assert.ok(outcomes.every(o => o.done));
  const reviewed = outcomes.filter(o => o.review).length;
  assert.ok(reviewed > 0 && reviewed < past.length, `${reviewed}/${past.length} reviewed`);
  assert.deepEqual(L.pastOutcome(past[3]), L.pastOutcome(past[3]));
});

test('a released job can go back only while it still fits the cleaner', () => {
  const st = fresh(), maija = cleaners.find(c => c.id === byName('Maija'));
  const j = L.release(st, jobAt(st, '10', WEEK[3]).id); // Thu 05:30 Torikulma
  assert.ok(L.canReturn(st, j, maija, sites));
  j.date = WEEK[4]; // moved to Friday, where she already has Torikulma at 05:30
  assert.ok(!L.canReturn(st, j, maija, sites), 'returning would double-book her');
});

test('siteClash finds another visit to the same site at the same time', () => {
  const st = fresh(), thu = jobAt(st, '12', WEEK[3]); // Lasiranta Thu 12–14
  assert.equal(L.siteClash(st, '12', WEEK[3], thu.start, thu.end, thu.id), null, 'not with itself');
  assert.equal(L.siteClash(st, '12', WEEK[4], thu.start, thu.end, thu.id)?.cleanerId, byName('Maija'));
  assert.equal(L.siteClash(st, '12', WEEK[4], L.toMin('08:00'), L.toMin('10:00')), null, 'earlier the same day is fine');
});

test('new reviews nudge the rating, the long history dominates', () => {
  const st = fresh();
  for (const c of cleaners) {
    const reviews = st.jobs.filter(j => j.cleanerId === c.id && j.date < st.today).map(j => L.pastOutcome(j).review).filter(Boolean);
    const r = L.currentRating(c, st);
    assert.equal(r.count, reviews.length);
    if (!reviews.length) { assert.equal(r.rating, c.rating); continue; }
    const avg = reviews.reduce((s, x) => s + x.rating, 0) / reviews.length;
    assert.ok(Math.abs(r.rating - c.rating) <= Math.abs(avg - c.rating), `${c.name} moves toward the new average`);
    assert.ok((r.rating - c.rating) * (avg - c.rating) >= 0, `${c.name} moves in the right direction`);
    assert.ok(Math.abs(r.rating - c.rating) < 0.5, `${c.name} moves only a little`);
  }
  // a released past job no longer counts for the cleaner
  const maija = cleaners.find(c => c.id === byName('Maija'));
  const before = L.currentRating(maija, st).count;
  const reviewed = st.jobs.find(j => j.cleanerId === maija.id && j.date < st.today && L.pastOutcome(j).review);
  if (reviewed) { reviewed.cleanerId = null; assert.equal(L.currentRating(maija, st).count, before - 1); }
});

test('a moved start time never lands on another visit to the same site', () => {
  const st = fresh(), j = L.release(st, jobAt(st, '12', WEEK[3]).id); // Thu Lasiranta 12–14; Tuomas cleans it 15–17
  const shifted = L.recommend(j, st, cleaners, sites).nearMisses.filter(r => r.shift !== null);
  assert.ok(shifted.length > 0);
  for (const r of shifted) assert.equal(L.siteClash(st, j.siteId, j.date, r.shift, r.shift + (j.end - j.start), j.id), null, r.cleaner.name);
});

test('weekly hours count only the job’s own week', () => {
  const next = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
  const st = { ...fresh(), jobs: L.generateWeek(contracts, [...WEEK, ...next]) };
  const maija = byName('Maija');
  assert.equal(L.weekOf('2026-12-18'), '2026-12-14');
  assert.equal(L.weekHours(st, maija, WEEK[0]), L.weekHours(st, maija, next[0]), 'same contracts, same hours each week');
  assert.equal(L.weekHours(st, maija, WEEK[0]), L.weekHours(fresh(), maija, WEEK[0]), 'next week adds nothing to this week');
  assertConsistent(st); // no one is over their limit just because the board shows two weeks
});

test('leave blocks a cleaner like sickness and says why', () => {
  const st = fresh(), sanna = byName('Sanna');
  const opened = L.markSick(st, sanna, [WEEK[3]], 'loma');
  assert.ok(opened.length > 0 && L.absence(st, sanna, WEEK[3]).reason === 'loma');
  const r = L.evaluate(opened[0], cleaners.find(c => c.id === sanna), st, sites);
  assert.deepEqual(r.fails.map(f => f.msg), ['Lomalla tänä päivänä']);
});

test('the demo opens on three consistent weeks', () => {
  const dates = [30, 1, 2, 3, 4, 7, 8, 9, 10, 11, 14, 15, 16, 17, 18].map((d, i) => `2026-${i ? 12 : 11}-${String(d).padStart(2, '0')}`); // weeks 49–51, Mon–Fri
  const st = L.demoState(contracts, cleaners, sites, dates, WEEK[2]);
  assertConsistent(st); // substitutes for the sick day and the holiday break no rule
  assert.ok(st.jobs.every(j => j.cleanerId || j.status === 'unstaffed'), 'the demo starts with no open jobs');
  assert.ok(L.isSick(st, byName('Sanna'), '2026-12-16') && !st.jobs.some(j => j.cleanerId === byName('Sanna') && j.date >= '2026-12-14'));
});

test('fmtDur shows hours and minutes', () => {
  assert.deepEqual([5, 60, 82, 135].map(L.fmtDur), ['5 min', '1 h', '1 h 22 min', '2 h 15 min']);
});

test('undoing sickness returns only still-open jobs', () => {
  const st = fresh(), maija = byName('Maija');
  L.markSick(st, maija, [WEEK[2]]);
  L.assign(st, jobAt(st, '12', WEEK[2]).id, byName('Aino'));
  const back = L.unmarkSick(st, maija, WEEK[2]);
  assert.equal(back.length, 3);
  assert.equal(jobAt(st, '12', WEEK[2]).cleanerId, byName('Aino'));
  assert.equal(st.sick.length, 0);
});
