/**
 * Vuorotaulu UI: renders the shift board and dialogs from `state`, and turns clicks into state changes.
 * All rules live in logic.js; this file only presents them. Every change goes through `log()` +
 * `render()`, which saves to localStorage and redraws, so the screen always matches the state.
 */
import * as L from './logic.js';

// ---------- constants and formatting ----------

/** Three working weeks (49–51) as one continuous board; weekends have no jobs, so they are left out. */
const DATES = Array.from({ length: 19 }, (_, i) => new Date(Date.UTC(2026, 10, 30 + i)).toISOString().slice(0, 10))
  .filter(d => L.weekday(d) >= 1 && L.weekday(d) <= 5);
const TODAY = '2026-12-09';      // the demo's fixed "today"
const NOW = 7 * 60 + 15;         // the demo's fixed "now" on TODAY (sick calls come in the morning)
const H0 = 5 * 60, H1 = 21 * 60; // timeline range 05–21
const DAY = ['Ma', 'Ti', 'Ke', 'To', 'Pe'];
const KEY = 'siivousdemo-v2', UI_KEY = 'siivousdemo-ui';
const UPCOMING = DATES.filter(d => d >= TODAY); // days that can still be planned

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = n => n.toLocaleString('fi-FI', { maximumFractionDigits: 1 });
const fmtRating = n => n.toLocaleString('fi-FI', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
/** Finnish count with the right noun form: count(1, 'työ', 'työtä') → "1 työ". */
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** "Ke 9.12." */
const dayLabel = d => `${DAY[L.weekday(d) - 1]} ${Number(d.slice(8))}.${Number(d.slice(5, 7))}.`;
/** "Ke 9.12.–Pe 11.12.", or one day label. */
const rangeLabel = dates => dates.length > 1 ? `${dayLabel(dates[0])}–${dayLabel(dates.at(-1))}` : dayLabel(dates[0]);
/** ISO week number (week 50 = 7.–11.12.2026). */
const weekNo = d => { const thu = new Date(L.weekOf(d) + 'T12:00:00Z'); thu.setUTCDate(thu.getUTCDate() + 3); return Math.ceil(((thu - Date.UTC(thu.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7); };
/** The board's working days in the same week as `d`. */
const weekDates = d => DATES.filter(x => L.weekOf(x) === L.weekOf(d));
/** "7.–11.12.2026", or "30.11.–4.12.2026" when the week spans two months. */
function weekRange(d, withYear = true) {
  const days = weekDates(d), a = days[0], b = days.at(-1);
  const dm = x => `${Number(x.slice(8))}.${x === a && a.slice(5, 7) === b.slice(5, 7) ? '' : Number(x.slice(5, 7)) + '.'}`;
  return `${dm(a)}–${dm(b)}${withYear ? b.slice(0, 4) : ''}`;
}
const span = j => `${L.toTime(j.start)}–${L.toTime(j.end)}`;
/** Sort key: date, then start time. */
const timeKey = j => j.date + L.toTime(j.start);
const isPast = d => d < TODAY;
const dayClass = d => d === TODAY ? 'today' : isPast(d) ? 'past' : '';

const svg = d => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  good: svg('<path d="M3 8.5l3 3 7-7"/>'),
  warn: svg('<path d="M8 2l6.5 11.5h-13z"/><path d="M8 6.5v3M8 11.8v.2"/>'),
  neutral: svg('<circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/>'),
  close: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
  next: svg('<path d="M6 3.5L10.5 8 6 12.5"/>'),
};
const STAR = on => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" class="${on ? 'on' : ''}"><path d="M8 1.5l1.9 4.1 4.5.5-3.4 3 1 4.4L8 11.3 4 13.5l1-4.4-3.4-3 4.5-.5z" fill="currentColor"/></svg>`;
/** Five stars, `n` of them filled, read out as "n / 5 tähteä". */
const stars = n => `<span class="stars" role="img" aria-label="${n} / 5 tähteä">${Array.from({ length: 5 }, (_, i) => STAR(i < n)).join('')}</span>`;

// ---------- state ----------

let cleaners, sites, contracts, state;
let selected = null;     // job id shown in the job dialog
let openCleaner = null;  // cleaner id shown in the profile dialog
let changed = [];        // job ids to highlight once on the next board render
let query = '';          // current search text, lowercased
let undoBase = null;     // jobs + sick as they were after the previous render
let pendingToast = null; // action logged since the last render, offered for undo
let ui = { view: 'week', day: TODAY, density: 'roomy' }; // view: 'week' or the date of a day view
try { Object.assign(ui, JSON.parse(localStorage.getItem(UI_KEY))); } catch { /* keep defaults */ }
const phone = matchMedia('(max-width: 640px)');
const wrap = $('.board-wrap'); // the board's scroll area

const byId = id => cleaners.find(c => c.id === id);
const jobById = id => state.jobs.find(j => j.id === id);
/** Jobs still to staff; past ones can't be filled anymore. */
const openJobs = () => state.jobs.filter(j => j.status === 'open' && !isPast(j.date));
const onLeave = (cleanerId, d) => L.absence(state, cleanerId, d)?.reason === 'loma';
const fresh = () => L.demoState(contracts, cleaners, sites, DATES, TODAY);
const save = () => localStorage.setItem(KEY, JSON.stringify(state));

/** Records a change in the event log; an undoable one is offered in the undo toast on the next render. */
function log(text, undoable = true) {
  hideToast(); // an older undo must never be applied on top of this newer change
  state.log.unshift({ at: new Date().toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' }), text });
  if (undoable) pendingToast = { text, base: undoBase };
  save();
}

// ---------- jobs on the board ----------

const matches = text => L.wordMatch(text, query);
const siteMatches = j => matches(sites[j.siteId].name) || matches(sites[j.siteId].short);
/** Today's job that has already started with nobody on it. */
const started = j => !j.cleanerId && j.status === 'open' && j.date === TODAY && j.start < NOW;
/** Will not be done: nobody on it and the customer was told, or the day is past. */
const skipped = j => !j.cleanerId && (j.status === 'unstaffed' || isPast(j.date));
/** The cleaner on the job's recurring contract (none for new requests). */
const regularOf = j => contracts.find(c => j.id.startsWith(c.id + '-'))?.cleanerId;

/** Everything that changed about a job compared with the plain plan; any flag earns the "Muutettu" dot. */
function jobFlags(j) {
  const regular = regularOf(j);
  return [
    j.status === 'unstaffed' && 'asiakas ilmoitettu',
    j.movedFrom != null && 'aika siirretty',
    j.movedFromDate && `siirretty päivältä ${dayLabel(j.movedFromDate)}`,
    j.overtime && 'ylityö',
    j.request && 'uusi',
    j.cleanerId && regular && j.cleanerId !== regular && `sijainen (vakituinen ${byId(regular).name})`,
    started(j) && `alkanut jo ${L.toTime(j.start)}`,
  ].filter(Boolean);
}
const jobClasses = j => [j.status, skipped(j) && j.status !== 'unstaffed' && 'unstaffed', changed.includes(j.id) && 'changed', query && siteMatches(j) && 'match', started(j) && 'started'].filter(Boolean).join(' ');
/** The full description a screen reader hears for a job card. */
function jobLabel(j) {
  const f = jobFlags(j);
  return `${sites[j.siteId].name}, ${dayLabel(j.date)} ${span(j)}, ${j.cleanerId ? byId(j.cleanerId).name : skipped(j) ? 'jää tekemättä' : 'ei tekijää'}${f.length ? ', ' + f.join(', ') : ''}`;
}
const dot = j => jobFlags(j).length && !skipped(j) ? '<span class="dot" aria-hidden="true"></span>' : '';

/** A job as a card: time, site and the "changed" dot. */
const jobChip = j => `<button class="chip ${jobClasses(j)}" data-job="${j.id}" aria-label="${esc(jobLabel(j))}">
    <span class="time">${L.toTime(j.start)}<span class="end">–${L.toTime(j.end)}</span></span> <span class="site">${esc(sites[j.siteId].short)}</span>${dot(j)}</button>`;

/**
 * Jobs drawn at their real times on a 05–21 line; overlapping jobs (only possible in the open row)
 * are stacked into lanes. `withText` = day view bars; without it, the slim bars of the Aikajana week.
 */
function track(jobs, withText, date) {
  const lanes = [];
  for (const j of [...jobs].sort((a, b) => a.start - b.start)) {
    const lane = lanes.find(l => l.at(-1).end <= j.start);
    lane ? lane.push(j) : lanes.push([j]);
  }
  const bars = lanes.flatMap((l, i) => l.map(j => {
    const pos = `left:${(j.start - H0) / (H1 - H0) * 100}%;width:${(j.end - j.start) / (H1 - H0) * 100}%;--lane:${i}`;
    return `<button class="bar ${jobClasses(j)}" data-job="${j.id}" style="${pos}" aria-label="${esc(jobLabel(j))}">${withText
      ? `<span class="time">${L.toTime(j.start)}</span> <span class="site">${esc(sites[j.siteId].short)}</span>${dot(j)}` : ''}</button>`;
  })).join('');
  return `<div class="track${withText ? '' : ' slim'}"${date === TODAY ? ' data-today' : ''} style="--lanes:${Math.max(lanes.length, 1)}">${bars}</div>`;
}

/** The line under a date: job count, hours, open jobs (red) and jobs that won't be done (amber). */
function dayStats(d) {
  const jobs = state.jobs.filter(j => j.date === d);
  const hours = jobs.reduce((h, j) => h + (j.end - j.start) / 60, 0);
  const open = jobs.filter(j => !j.cleanerId && !skipped(j)).length, missed = jobs.filter(skipped).length;
  return `<span class="day-stats">${count(jobs.length, 'työ', 'työtä')}<span class="hrs"> · ${fmt(hours)} h</span>${open
    ? ` · <b>${count(open, 'avoin', 'avointa')}</b>` : ''}${missed ? ` · <b class="history">${missed} tekemättä</b>` : ''}</span>`;
}

/** Weekly-hours state for colouring: amber from 90 %, red over the limit. */
const loadClass = load => load > 1 ? ' over' : load >= 0.9 ? ' near' : '';
const meter = (load, cls = 'meter') => `<span class="${cls}" aria-hidden="true"><span style="width:${Math.min(load, 1) * 100}%"></span></span>`;

/** A cleaner's hours for the week of `date`, as shown under their name. */
function hoursHtml(c, date) {
  const h = L.weekHours(state, c.id, date);
  return `<span class="hours${loadClass(h / c.maxWeekHours)}" data-hours="${c.id}" title="Viikon ${weekNo(date)} tunnit / sovittu enintään">
    ${meter(h / c.maxWeekHours)}
    <span class="meta">${fmt(h)} / ${fmt(c.maxWeekHours)} h<span class="sr-only"> viikolla ${weekNo(date)}</span></span></span>`;
}

// ---------- board ----------

/** Redraws the whole board table for the current view, search and state. */
function renderBoard() {
  query = $('#search').value.trim().toLowerCase(); // first: every row below highlights with it
  const dayView = ui.view !== 'week';
  const days = dayView ? [ui.view] : DATES;
  const focus = focusDate();
  const mode = dayView ? (phone.matches ? 'chips' : 'track') : ui.density === 'compact' ? 'strip' : 'chips';
  const cellJobs = (jobs, d) => mode === 'chips' ? jobs.map(jobChip).join('') : track(jobs, mode === 'track', d);

  // Week view: a gap column before each Monday, and a blank strip after the last day so the last
  // week can be centred like the others. `cols` lays out one row of day cells.
  const gapBefore = d => !dayView && d !== DATES[0] && L.weekday(d) === 1;
  const gaps = days.filter(gapBefore).length;
  const cols = (cell, tag = 'td') => days.map(d => (gapBefore(d) ? `<${tag} class="gap" aria-hidden="true"></${tag}>` : '') + cell(d)).join('')
    + (dayView ? '' : `<${tag} class="gap tail" aria-hidden="true"></${tag}>`);

  const hourCount = (H1 - H0) / 60;
  const scale = mode === 'track' ? `<div class="scale">${Array.from({ length: hourCount + 1 }, (_, i) =>
    `<span${ui.view === TODAY && H0 / 60 + i === Math.round(NOW / 60) ? ' class="cur" title="Nyt ' + L.toTime(NOW) + '"' : ''} style="left:${i / hourCount * 100}%">${String(H0 / 60 + i).padStart(2, '0')}</span>`).join('')}</div>` : '';
  const head = `<tr><th scope="col" class="who"><span class="col-title">Työntekijät</span><span class="day-stats" title="${cleaners.length} henkilöä. Tunnit näytetyllä viikolla / sovittu enintään."><span data-week-label>vk ${weekNo(focus)}</span> · tunnit / max</span></th>${cols(d => `<th scope="col" class="${dayClass(d)}" data-date="${d}">
    <span class="day-head">${dayView ? `<span class="day-title">${dayLabel(d)}</span>` : `<button class="day-link" data-view="${d}" title="Avaa päivänäkymä" aria-label="Avaa päivä ${dayLabel(d)}">${dayLabel(d)}</button>`}
    ${d === TODAY ? '<span class="today-tag">Tänään</span>' : ''}${mode === 'track' ? dayStats(d) : ''}${!dayView && L.weekday(d) === 1 ? `<span class="wk-tag">vk ${weekNo(d)}</span>` : ''}</span>${mode === 'track' ? scale : dayStats(d)}</th>`, 'th')}</tr>`;

  // The Avoimet row: the planner's to-do list (open jobs) plus jobs that won't be done.
  const unstaffed = state.jobs.filter(j => !j.cleanerId && days.includes(j.date) && !isPast(j.date));
  const openCount = unstaffed.filter(j => j.status === 'open').length, skipCount = unstaffed.length - openCount;
  const openMeta = [openCount && count(openCount, 'avoin', 'avointa'), skipCount && `${skipCount} jää tekemättä`].filter(Boolean).join(' · ');
  const openRow = unstaffed.length ? `<tr class="open-row${openCount ? '' : ' calm'}"><th scope="row" class="who">
      <span class="name">Avoimet</span><span class="meta">${openMeta}</span></th>
      ${cols(d => `<td class="${dayClass(d)}" data-date="${d}">${cellJobs(unstaffed.filter(j => j.date === d).sort((a, b) => a.start - b.start), d)}</td>`)}</tr>` : '';

  const shown = cleaners.filter(c => !query || matches(c.name) || state.jobs.some(j => j.cleanerId === c.id && siteMatches(j)));
  $('#result-count').textContent = query ? `${shown.length} / ${cleaners.length} työntekijää` : '';

  const rows = shown.length ? shown.map(c => {
    const cells = cols(d => {
      const cls = `${dayClass(d)}" data-date="${d}`; // every cell knows its day, for the past-column hover
      if (onLeave(c.id, d)) return `<td class="off leave ${cls}"><span>Loma</span></td>`;
      if (L.isSick(state, c.id, d)) return `<td class="sick ${cls}"><span>Sairas</span>${isPast(d)
        ? cellJobs(state.jobs.filter(j => j.sickFrom === c.id && j.date === d && !j.cleanerId), d) : `
        <button class="link" data-unsick="${c.id}|${d}" aria-label="Peru ${esc(c.name)} sairastuminen ${dayLabel(d)}">Peru</button>`}</td>`;
      if (!c.workDays.includes(L.weekday(d))) return `<td class="off ${cls}"><span>Vapaa</span></td>`; // a span, so the past-day fade applies to it
      const jobs = L.dayJobs(state, c.id, d);
      return `<td class="${cls}">${!jobs.length && mode === 'chips' ? '<span class="no-jobs">Ei töitä</span>' : cellJobs(jobs, d)}</td>`;
    });
    return `<tr><th scope="row" class="who"><div class="who-in">
      <span class="who-main">
        <button class="name name-link" data-cleaner="${c.id}" title="Avaa tiedot ja sairasilmoitus" aria-label="Avaa ${esc(c.name)}: tiedot ja sairasilmoitus">${esc(c.name)}</button>
        ${hoursHtml(c, focus)}
      </span>
    </div></th>${cells}</tr>`;
  }).join('') : `<tr><td colspan="${days.length + gaps + (dayView ? 1 : 2)}" class="empty">Ei osumia haulla ”${esc(query)}”.</td></tr>`;

  $('#board').className = `board ${mode}${dayView ? ' day' : ' week'}`;
  $('.board-frame').classList.toggle('week', !dayView);
  $('#board').innerHTML = `<table style="--days:${days.length};--gaps:${gaps}"><thead>${head}</thead><tbody>${openRow}${rows}</tbody></table>`;
  placeNow();
  // Show where a job landed, unless open jobs remain: then the board stays put so the Avoimet row,
  // the planner's to-do list, stays in view (the toast and the highlight tell where it went).
  if (changed.length) {
    if (!openJobs().length) $(`[data-job="${changed[0]}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    changed = [];
  }

  $('.seg.views [data-view="week"]').setAttribute('aria-pressed', !dayView);
  $('.seg.views [data-day-view]').setAttribute('aria-pressed', dayView);
  for (const b of document.querySelectorAll('[data-density]')) { b.setAttribute('aria-pressed', b.dataset.density === ui.density); b.disabled = dayView; }
  renderWeekInfo(true);
  updateNav();
  renderStatus();
}

// "All covered" is a moment of confirmation, not a resting state: after a few seconds the
// banner goes back to the how-to steps.
let lastOpenCount = 0, coveredUntil = 0, coveredTimer;
/** The banner above the board: open jobs and "Täytä avoimet", a short "all covered", or the how-to steps. */
function renderStatus() {
  const n = openJobs().length;
  if (lastOpenCount > 0 && n === 0) {
    coveredUntil = Date.now() + 4000;
    clearTimeout(coveredTimer);
    coveredTimer = setTimeout(() => { renderStatus(); $('#status-text').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' }); }, 4000);
  }
  lastOpenCount = n;
  $('#status-text').innerHTML = n
    ? `<b>${n === 1 ? '1 avoin työ' : `${n} avointa työtä`}.</b> Avaa työ nähdäksesi suositellut sijaiset, tai täytä kaikki kerralla.`
    : Date.now() < coveredUntil ? 'Kaikki työt on katettu.'
    : `<ol class="steps">
        <li><span class="n" aria-hidden="true">1</span><span>Avaa työntekijä nimestä ja tee <b>sairasilmoitus</b> tai vapauta yksittäinen työ</span></li>
        <li><span class="n" aria-hidden="true">2</span><span>Avaa punainen avoin työ</span></li>
        <li><span class="n" aria-hidden="true">3</span><span>Valitse sijainen ehdotuksista</span></li></ol>
      <p class="steps-short">Avaa työntekijä nimestä ja tee <b>sairasilmoitus</b>, sitten valitse sijaiset avoimiin töihin.</p>`;
  $('.status').classList.toggle('has-open', n > 0);
  $('[data-fill]').disabled = !n; // stays in place so the button never moves
  $('[data-fill]').title = n ? 'Ehdota tekijät kaikkiin avoimiin töihin' : 'Ei avoimia töitä täytettäväksi';
}

/**
 * One unbroken "now" line over today's timeline, from the first row to the last (per-row pieces
 * broke at every row border and skipped rows without a timeline).
 */
function placeNow() {
  const board = $('#board'), track = board.querySelector('.track[data-today]');
  board.querySelector('.now-rule')?.remove();
  if (!track) return;
  const b = board.getBoundingClientRect(), t = track.getBoundingClientRect(), body = board.querySelector('tbody').getBoundingClientRect();
  const x = t.left - b.left + (NOW - H0) / (H1 - H0) * t.width; // both rects move together when the board scrolls
  board.insertAdjacentHTML('beforeend', `<span class="now-rule" aria-hidden="true" style="left:${x}px;top:${body.top - b.top}px;height:${body.height}px"></span>`);
}

/** Changes view or density, remembers it, and keeps the same day in focus (a day view returns to its week). */
function setView(patch) {
  const from = focusDate();
  Object.assign(ui, patch);
  if (ui.view !== 'week') ui.day = ui.view;
  localStorage.setItem(UI_KEY, JSON.stringify(ui));
  renderBoard();
  wrap.scrollTo({ top: 0, left: ui.view === 'week' ? scrollFor(from) : 0, behavior: 'instant' });
  renderWeekInfo();
  refreshFades();
}

// ---------- week navigation ----------
// The week view is one long row of day columns (with gaps between weeks). "Centred" means in the
// middle of the whole board, like the "+N henkilöä alempana" button. Positions are measured from
// the header cells in board coordinates, so they don't depend on the current scroll.

/** Centre x of every day column in board coordinates. */
function dayCentres() {
  const base = wrap.getBoundingClientRect().left + wrap.clientLeft - wrap.scrollLeft;
  return [...wrap.querySelectorAll('thead th[data-date]')].map(th => { const r = th.getBoundingClientRect(); return { d: th.dataset.date, x: r.left - base + r.width / 2 }; });
}
/** The scroll position that puts `date` in the middle of the board. */
const scrollFor = date => Math.round((dayCentres().find(c => c.d === date)?.x ?? 0) - wrap.clientWidth / 2);
/** The day nearest the middle of the board at scroll position `left`. */
function dateAt(left = wrap.scrollLeft) {
  const mid = left + wrap.clientWidth / 2, cs = dayCentres();
  return cs.length ? cs.reduce((a, b) => Math.abs(b.x - mid) < Math.abs(a.x - mid) ? b : a).d : TODAY;
}
/** The day the planner is looking at: the open day, or the centred day of the week view. */
const focusDate = () => ui.view !== 'week' ? ui.view : $('#board table') ? dateAt() : TODAY;
const stepFrom = (d, step) => DATES[Math.max(0, Math.min(DATES.length - 1, DATES.indexOf(d) + step))];

// The board's ends can't be centred, so the arrows remember the day they aimed for and step on
// from it while the board sits there.
let aim = null;
const clampScroll = x => Math.max(0, Math.min(wrap.scrollWidth - wrap.clientWidth, x));
/**
 * The arrow buttons. Scrolling by hand is free; only the arrows line up on days: ±1 centres the
 * previous / next day, ±5 the Wednesday of the previous / next week (its whole Mon–Fri shows).
 */
function nav(step) {
  if (ui.view !== 'week') { const d = stepFrom(ui.view, step); if (d !== ui.view) setView({ view: d }); return; }
  const at = glides.get(wrap)?.left?.target ?? wrap.scrollLeft; // quick presses step on from where the glide is heading
  const from = aim && Math.abs(clampScroll(scrollFor(aim)) - at) < 2 ? aim : dateAt(at);
  aim = Math.abs(step) === 5 ? weekDates(stepFrom(from, step))[2] : stepFrom(from, step);
  glideTo(wrap, scrollFor(aim), 'left');
}
/** "Tänään": glide today back to the centre, or open today's day view. */
function goToday() {
  if (ui.view !== 'week') setView({ view: TODAY });
  else glideTo(wrap, scrollFor(TODAY), 'left');
}
/** Greys out the arrows that can't go further. */
function updateNav() {
  const max = wrap.scrollWidth - wrap.clientWidth, i = DATES.indexOf(ui.view);
  const atStart = ui.view === 'week' ? wrap.scrollLeft <= 1 : i <= 0, atEnd = ui.view === 'week' ? wrap.scrollLeft >= max - 1 : i >= DATES.length - 1;
  for (const b of document.querySelectorAll('[data-nav]')) b.disabled = Number(b.dataset.nav) < 0 ? atStart : atEnd;
}

let shownWeek = null;
/**
 * Keeps the subtitle and the hours under the names on the week in view.
 * `force` = the board was just drawn for this week, so only the subtitle needs updating.
 */
function renderWeekInfo(force = false) {
  const f = focusDate();
  if (!force && L.weekOf(f) === shownWeek) return;
  shownWeek = L.weekOf(f);
  $('#sub-range').textContent = `${weekRange(f)} (viikko ${weekNo(f)})`;
  $('#sub-short').textContent = `Viikko ${weekNo(f)} · ${weekRange(f, false)}`;
  if (force) return;
  for (const el of document.querySelectorAll('#board [data-hours]')) el.outerHTML = hoursHtml(byId(el.dataset.hours), f);
  const label = $('#board [data-week-label]');
  if (label) label.textContent = `vk ${weekNo(f)}`;
}

// Mouse drag pans the week sideways (not from the names column). A few pixels of slack keep a
// click a click, and a drag that ends on a job does not open it.
let drag = null, dragged = false;
wrap.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse' || e.button !== 0 || ui.view !== 'week' || e.target.closest('th.who')) return;
  drag = { x: e.clientX, left: wrap.scrollLeft, id: e.pointerId, moved: false };
});
wrap.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x;
  if (!drag.moved) {
    if (Math.abs(dx) < 6) return;
    drag.moved = true;
    stopGlides(); // a drag that starts on a job (a button) still takes over from a running glide
    wrap.setPointerCapture(e.pointerId);
    wrap.classList.add('dragging');
    hideTip();
  }
  wrap.scrollTo({ left: drag.left - dx, behavior: 'instant' });
});
function endDrag() {
  if (!drag) return;
  const { moved } = drag;
  drag = null;
  wrap.classList.remove('dragging');
  if (!moved) return;
  dragged = true;
  setTimeout(() => { dragged = false; }); // in case no click follows
}
wrap.addEventListener('pointerup', endDrag);
wrap.addEventListener('pointercancel', endDrag);
wrap.addEventListener('click', e => { if (dragged) { e.stopPropagation(); dragged = false; } }, true);

// ---------- scrolling and scroll cues ----------

// Mouse wheels move in coarse ~100px notches; each notch becomes a short glide, and quick notches
// add up. Trackpads, touch and keyboard already scroll smoothly and are left native.
const glides = new Map(); // scroll area -> { top?, left? }, each { pos, target, raf, last }
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const scrollPos = (el, axis) => axis === 'top' ? el.scrollTop : el.scrollLeft;
function stopGlides() { for (const gs of glides.values()) for (const g of Object.values(gs)) cancelAnimationFrame(g.raf); glides.clear(); }

/**
 * Scrolls `el` to `to` along `axis` ('top' or 'left') with the app's own easing; a new target
 * retargets a running glide. Used instead of the browser's smooth scrolling, which some browser
 * settings make jump or ignore.
 */
function glideTo(el, to, axis = 'top') {
  const max = axis === 'top' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
  to = Math.max(0, Math.min(max, to));
  if (reduceMotion.matches) { el.scrollTo({ [axis]: to, behavior: 'instant' }); return; }
  const gs = glides.get(el) ?? {};
  glides.set(el, gs);
  const g = gs[axis] ??= { pos: scrollPos(el, axis), raf: 0, last: 0 };
  g.target = to;
  if (g.raf) return;
  const step = now => {
    const dt = g.last ? now - g.last : 16.7;
    g.last = now;
    const d = g.target - g.pos;
    if (Math.abs(d) < 0.5) {
      delete gs[axis]; // first, so the scroll events below see the glide as finished
      el.scrollTo({ [axis]: g.target, behavior: 'instant' });
      return;
    }
    g.pos += d * (1 - Math.pow(1 - 0.16, dt / 16.7)); // same feel at 60 Hz and 120 Hz
    el.scrollTo({ [axis]: g.pos, behavior: 'instant' });
    g.raf = requestAnimationFrame(step);
  };
  g.raf = requestAnimationFrame(step);
}
/** Glides by `px`; repeated calls extend the same glide. */
const glideBy = (el, px, axis = 'top') => glideTo(el, (glides.get(el)?.[axis]?.target ?? scrollPos(el, axis)) + px, axis);

addEventListener('wheel', e => {
  const notch = e.deltaMode !== 0 || (Math.abs(e.deltaY) >= 40 && Number.isInteger(e.deltaY));
  if (!notch || e.ctrlKey || e.shiftKey || !e.deltaY || reduceMotion.matches) return;
  const el = e.target.closest('.board-wrap, .scroll');
  if (!el || el.scrollHeight <= el.clientHeight) return;
  e.preventDefault();
  glideBy(el, e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY);
}, { passive: false });
// Any other way of scrolling (drag, keys) takes over immediately; pressing a button (e.g. the
// day arrows again) does not, so quick presses add up.
addEventListener('pointerdown', e => e.target.closest('button') || stopGlides());
addEventListener('keydown', e => e.target.closest?.('button') || stopGlides());

/**
 * Scrollbars are hidden, so each scroll area marks whether it is scrolled and whether more is hidden
 * below; CSS turns that into a shadow under the header and a fade at the bottom edge. The board also
 * gets side fades, the "+N" pill, the week info and the arrows' state.
 */
function updateFade(el) {
  const scrolled = String(el.scrollTop > 2), more = String(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
  if (el === wrap) {
    updateMoreBelow();
    const frame = el.parentElement, left = String(el.scrollLeft > 2), right = String(el.scrollLeft < el.scrollWidth - el.clientWidth - 2);
    if (frame.dataset.left !== left) frame.dataset.left = left;
    if (frame.dataset.right !== right) frame.dataset.right = right;
    if (ui.view === 'week' && $('#board table')) { centred = dateAt(); renderWeekInfo(); }
    updateNav();
  }
  // Write only on change: attribute writes during scroll make the browser re-check styles every frame.
  if (el.dataset.scrolled !== scrolled) el.dataset.scrolled = scrolled;
  if (el.dataset.more !== more) el.dataset.more = more;
}
/** With no scrollbar, says how many people are still below the visible part of the board. */
function updateMoreBelow() {
  const bottom = wrap.getBoundingClientRect().bottom;
  const hidden = [...wrap.querySelectorAll('tbody tr:not(.open-row)')].filter(tr => { const r = tr.getBoundingClientRect(); return r.top + r.height / 2 > bottom; }).length;
  const btn = $('#more-below'), text = hidden ? `+${count(hidden, 'henkilö', 'henkilöä')} alempana` : '';
  if (btn.textContent !== text) btn.textContent = text;
  btn.hidden = !hidden;
}
const refreshFades = () => document.querySelectorAll('.scroll, .board-wrap').forEach(updateFade);
document.addEventListener('scroll', e => e.target.matches?.('.scroll, .board-wrap') && updateFade(e.target), true);

// A resize changes the column width: redraw the now-line and keep the same day in the centre.
let centred = TODAY;
addEventListener('resize', () => {
  placeNow();
  if (ui.view === 'week') wrap.scrollTo({ left: scrollFor(centred), behavior: 'instant' });
  refreshFades();
});

// ---------- hover preview ----------

const tip = $('#tip');
let tipTimer, tipHiddenAt = 0;
/** The job's details in a small tooltip next to its card. */
function showTip(el) {
  const j = jobById(el.dataset.job);
  // The board behind an open dialog is not what the user is looking at; never preview it.
  if (!j || !el.isConnected || document.querySelector('dialog[open]')) return;
  const s = sites[j.siteId], f = jobFlags(j), o = isPast(j.date) && L.pastOutcome(j);
  tip.innerHTML = `<b>${esc(s.name)}</b>
    <span>${dayLabel(j.date)} · ${span(j)} (${L.fmtDur(j.end - j.start)})</span>
    <span>${esc(s.area)} · ${j.cleanerId ? esc(byId(j.cleanerId).name) : '<em>ei tekijää</em>'}</span>
    ${s.requires.length ? `<span class="muted">Vaatii: ${s.requires.map(L.skillLabel).map(esc).join(', ')}</span>` : ''}
    ${f.length ? `<span class="flag">${esc(f.join(' · '))}</span>` : ''}
    ${o ? `<span class="muted">${o.done ? 'Tehty' : 'Ei toteutunut'}${o.review ? ` · palaute ${o.review.rating}/5` : ''}</span>` : ''}`;
  tip.hidden = false;
  const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  tip.style.top = `${r.bottom + 8 + h > innerHeight - 8 ? r.top - h - 8 : r.bottom + 8}px`;
}
function hideTip() {
  clearTimeout(tipTimer);
  if (!tip.hidden) { tip.hidden = true; tipHiddenAt = Date.now(); }
}
// The first preview waits a moment so passing the mouse over the board doesn't flash tooltips;
// moving straight to the next job shows it instantly.
document.addEventListener('pointerover', e => {
  const el = e.target.closest('[data-job]');
  if (!el || e.pointerType === 'touch') return;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => showTip(el), !tip.hidden || Date.now() - tipHiddenAt < 400 ? 0 : 400);
});
document.addEventListener('pointerout', e => {
  const el = e.target.closest('[data-job]');
  if (el && !el.contains(e.relatedTarget)) hideTip();
});
document.addEventListener('focusin', e => { const el = e.target.closest?.('[data-job]'); el?.matches(':focus-visible') ? showTip(el) : hideTip(); });
document.addEventListener('scroll', hideTip, true);
document.addEventListener('pointerdown', hideTip);

// ---------- undo toast ----------

let toastTimer, toastData = null;
function showToast(data) {
  toastData = data;
  $('#toast [data-toast-text]').textContent = data.text;
  $('#toast').classList.add('show');
  armToast();
}
function armToast() { clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, 6000); }
function hideToast() { clearTimeout(toastTimer); $('#toast').classList.remove('show'); toastData = null; }
// The timer pauses while the pointer or focus is on the toast, so it never vanishes mid-click.
for (const ev of ['pointerenter', 'focusin']) $('#toast').addEventListener(ev, () => clearTimeout(toastTimer));
for (const ev of ['pointerleave', 'focusout']) $('#toast').addEventListener(ev, () => toastData && armToast());
/** "Kumoa": puts jobs and sick days back as they were before the toasted change. */
function undo() {
  if (!toastData) return;
  const { text, base } = toastData;
  state.jobs = base.jobs;
  state.sick = base.sick;
  hideToast();
  lastOpenCount = 0; // jobs reopening or closing by undo is not "all covered"
  log(`Kumottu: ${text}`, false);
  selected = null;
  render();
}

// ---------- cleaner profile ----------

// Neutral placeholder silhouettes (no real person), one per avatar type in the data.
const AVATAR = {
  m: '<path d="M10 64c1-13 10-20 22-20s21 7 22 20z" fill="#9aabc6"/><circle cx="32" cy="26" r="11" fill="#9aabc6"/>',
  f: '<path d="M19 33c-1-12 5-21 13-21s14 9 13 21l1 9c-4 3-9 4-14 4s-10-1-14-4z" fill="#7f93b3"/><path d="M10 64c1-13 10-20 22-20s21 7 22 20z" fill="#9aabc6"/><circle cx="32" cy="27" r="10" fill="#9aabc6"/>',
};
const avatar = (c, size) => `<svg class="avatar" viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true"><rect width="64" height="64" rx="32" fill="#e4ebf5"/>${AVATAR[c.avatar] || AVATAR.m}</svg>`;
/** The area of the site nearest the cleaner's home, as a privacy-friendly "lives near". */
const homeArea = c => Object.values(sites).reduce((a, b) => (L.distKm(b, c.home) < L.distKm(a, c.home) ? b : a)).area;
/** Work days as runs: [1,2,3,5] → "Ma–Ke, Pe". */
function dayNames(days) {
  const runs = [];
  for (const n of [...days].sort()) (runs.at(-1)?.at(-1) === n - 1 ? runs.at(-1) : runs[runs.length] = []).push(n);
  return runs.map(r => r.length > 1 ? `${DAY[r[0] - 1]}–${DAY[r.at(-1) - 1]}` : DAY[r[0] - 1]).join(', ');
}

/** The profile dialog of `openCleaner` for the week in view (closes it when nobody is selected). */
function renderCleaner() {
  const dlg = $('#dlg-cleaner'), c = openCleaner && byId(openCleaner);
  if (!c) { if (dlg.open) dlg.close(); return; }
  const f = focusDate(), week = weekDates(f);
  const h = L.weekHours(state, c.id, f), cr = L.currentRating(c, state);
  const delta = Math.round((cr.rating - cr.base) * 10) / 10;
  const trend = delta ? `<span class="trend ${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '+' : '−'}${fmtRating(Math.abs(delta))}<span class="sr-only"> uusien arvioiden myötä</span></span>` : '';
  const sickDays = state.sick.filter(s => s.cleanerId === c.id && !s.reason && week.includes(s.date)).map(s => s.date).sort();
  const familiar = Object.entries(c.siteHistory).sort((a, b) => b[1] - a[1]);
  const feedback = state.jobs.filter(j => j.cleanerId === c.id && isPast(j.date)).map(j => ({ j, o: L.pastOutcome(j) })).filter(x => x.o.review);
  const dayNote = d => onLeave(c.id, d) ? '<span class="wl-note">Loma</span>'
    : L.isSick(state, c.id, d) ? '<span class="wl-note bad">Sairas</span>'
    : !c.workDays.includes(L.weekday(d)) ? '<span class="wl-note">Vapaa</span>'
    : L.dayJobs(state, c.id, d).map(jobChip).join('') || '<span class="wl-note">Ei töitä</span>';
  const keepScroll = dlg.open ? dlg.querySelector('.scroll')?.scrollTop : 0;

  $('#cleaner-body').innerHTML = `
    <header class="dlg-head">
      <div class="person">
        ${avatar(c, 64)}
        <div>
          <h2 id="cleaner-title">${esc(c.name)}</h2>
          <p class="muted">${esc(homeArea(c))} · työpäivät ${dayNames(c.workDays)}</p>
          <p class="rating"><span class="sr-only">Asiakaspalaute </span>${STAR(true)}<b>${fmtRating(cr.rating)}</b><span class="sr-only"> / 5</span></p>
        </div>
      </div>
      <button class="icon" data-close-dialog aria-label="Sulje">${ICON.close}</button>
    </header>
    <div class="scroll">
      <h3>Viikko ${weekNo(f)}${week.includes(TODAY) ? ' (tämä viikko)' : ''}</h3>
      <div class="stats">
        <div><span class="muted">Tunnit</span><b>${fmt(h)} / ${fmt(c.maxWeekHours)} h</b>
          <span class="hours${loadClass(h / c.maxWeekHours)}">${meter(h / c.maxWeekHours, 'meter wide')}</span></div>
        <div><span class="muted">Työt</span><b>${state.jobs.filter(j => j.cleanerId === c.id && week.includes(j.date)).length}</b></div>
        <div><span class="muted">Sairauspäivät</span><b>${sickDays.length ? sickDays.map(dayLabel).join(', ') : 'ei'}</b></div>
      </div>
      <ul class="week-list">${week.map(d => `<li class="${dayClass(d)}"><span class="wl-day">${dayLabel(d)}</span><span class="wl-jobs">${dayNote(d)}</span></li>`).join('')}</ul>

      <h3>Pätevyydet</h3>
      <ul class="facts">${c.skills.map(s => `<li>${esc(L.skillLabel(s))}</li>`).join('') || '<li>Ei erityispätevyyksiä</li>'}</ul>

      <h3>Tutuimmat kohteet</h3>
      <ul class="familiar">${familiar.map(([id, n]) => `<li><span>${esc(sites[id].name)}</span><span class="muted">${n} käyntiä</span></li>`).join('')}</ul>

      <h3>Uusi asiakaspalaute</h3>
      ${cr.count ? `<p class="rating-change">Arvio ${fmtRating(cr.base)} → <b>${fmtRating(cr.rating)}</b>${trend}
        <span class="muted">${count(cr.count, 'uusi arvio', 'uutta arviota')}</span></p>` : ''}
      ${feedback.length ? `<ul class="feedback">${feedback.map(({ j, o }) => `<li>
          ${stars(o.review.rating)}
          <span>”${esc(o.review.text)}”</span>
          <span class="muted">${esc(sites[j.siteId].short)}, ${dayLabel(j.date)}</span></li>`).join('')}</ul>`
        : '<p class="muted">Ei uutta palautetta.</p>'}
    </div>
    <footer class="dlg-foot">
      ${L.isSick(state, c.id, TODAY) ? '<span class="muted">Sairaana tänään</span>' : `<button class="primary" data-sick="${c.id}">Tee sairasilmoitus</button>`}
      <button data-close-dialog>Sulje</button>
    </footer>`;
  if (!dlg.open) dlg.showModal();
  dlg.querySelector('.scroll').scrollTo({ top: keepScroll, behavior: 'instant' });
}

// ---------- job dialog ----------

/** The dialog of the `selected` job: recommendations for a live job, the outcome for a past one. */
function renderJob() {
  const dlg = $('#dlg-job');
  const j = selected && jobById(selected);
  if (!j) { if (dlg.open) dlg.close(); return; }
  const s = sites[j.siteId];
  // The assigned cleaner is shown in the body (current-cleaner card / outcome), so the header only
  // explains why a job has nobody.
  const who = j.cleanerId ? ''
    : j.sickFrom ? `${esc(byId(j.sickFrom).name)} on ${onLeave(j.sickFrom, j.date) ? 'lomalla' : 'sairaana'}`
    : j.releasedFrom ? `Vapautettu: ${esc(byId(j.releasedFrom).name)} ei pääse`
    : j.movedFromDate ? `Siirretty päivältä ${dayLabel(j.movedFromDate)}, odottaa tekijää`
    : j.request ? 'Uusi siivouspyyntö' : 'Ei tekijää';
  const facts = [`Sallittu aika ${s.window.start}–${s.window.end}`, ...s.requires.map(L.skillLabel)];
  const keepScroll = dlg.open && dlg.dataset.job === j.id ? dlg.querySelector('.scroll')?.scrollTop : 0;
  dlg.dataset.job = j.id;
  dlg.classList.toggle('fit', isPast(j.date)); // history is short; live jobs keep the fixed size

  $('#job-body').innerHTML = `
    <header class="dlg-head">
      <div>
        <h2 id="job-title">${esc(s.name)}</h2>
        <p>${dayLabel(j.date)} · ${span(j)} <span class="muted">(${L.fmtDur(j.end - j.start)})</span> · ${esc(s.area)}</p>
        ${who ? `<p class="who-line">${who}</p>` : ''}
        ${started(j) ? `<p class="started-note">Alkoi jo klo ${L.toTime(j.start)} (nyt ${L.toTime(NOW)}). Sijainen ehtii vain loppuosaan.</p>` : ''}
        <ul class="facts">${facts.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
      </div>
      <button class="icon" data-close-dialog aria-label="Sulje">${ICON.close}</button>
    </header>
    <div class="scroll">${isPast(j.date) ? pastBody(j) : liveBody(j)}</div>
    ${nextFoot(j)}`;
  if (!dlg.open) dlg.showModal();
  dlg.querySelector('.scroll').scrollTo({ top: keepScroll, behavior: 'instant' });
}

/** The open job after `j` in time order, wrapping around; what "Seuraava avoin" opens. */
function nextOpenAfter(j) {
  const rest = openJobs().filter(x => x.id !== j.id).sort((a, b) => timeKey(a).localeCompare(timeKey(b)));
  return { next: rest.find(x => timeKey(x) > timeKey(j)) ?? rest[0], left: rest.length };
}
/** The job dialog's footer: how many other open jobs remain, and a button to the next one. */
function nextFoot(j) {
  if (isPast(j.date)) return '';
  const { next, left } = nextOpenAfter(j);
  return next ? `<footer class="dlg-foot next-foot"><span class="muted">${count(left, 'muu avoin työ', 'muuta avointa työtä')}</span>
    <button data-next-open="${next.id}" title="${esc(sites[next.siteId].name)}, ${dayLabel(next.date)} ${span(next)}">Seuraava avoin ${ICON.next}</button></footer>` : '';
}

/** Past days are history: what happened and what the customer said, nothing to change. */
function pastBody(j) {
  const o = L.pastOutcome(j);
  return `
    <p class="past-note">Mennyt päivä. Työtä ei voi enää muuttaa.</p>
    <h3>Toteutuminen</h3>
    ${o.done
      ? `<p class="outcome done">${ICON.good}<span><b>Tehty</b> · ${esc(byId(j.cleanerId).name)}, ${span(j)}</span></p>`
      : `<p class="outcome missed">${ICON.warn}<span><b>Ei toteutunut</b> · työlle ei löytynyt tekijää${j.status === 'unstaffed' ? '. Asiakkaalle ilmoitettiin.' : ''}</span></p>`}
    <h3>Asiakaspalaute</h3>
    ${o.review
      ? `<figure class="review">
          ${stars(o.review.rating)}
          <blockquote>”${esc(o.review.text)}”</blockquote>
        </figure>`
      : `<p class="muted">${o.done ? 'Asiakas ei antanut palautetta tästä käynnistä.' : 'Ei palautetta, koska käyntiä ei tehty.'}</p>`}`;
}

/**
 * A live job: for a staffed one the current cleaner with swaps tucked away; for an open one the
 * recommended substitutes, the exceptions, and the other ways out (move, tell the customer, undo a release).
 */
function liveBody(j) {
  const { candidates, nearMisses, excluded } = L.recommend(j, state, cleaners, sites);
  const exceptions = swap => nearMisses.length ? `<h3>Mahdollinen poikkeuksella</h3>${nearMisses.slice(0, 3).map(r => candidateCard(r, true, false, swap)).join('')}` : '';
  // A staffed job is usually opened just to look: alternatives wait behind a disclosure and
  // read as a swap, so the loudest thing in the dialog never changes the plan.
  if (j.cleanerId) return `
    <h3>Nykyinen tekijä</h3>${currentCard(j)}
    ${candidates.length || nearMisses.length ? `<details class="alts"><summary>Näytä vaihtoehtoiset tekijät (${candidates.length + nearMisses.length})</summary>
      ${candidates.map(r => candidateCard(r, false, false, true)).join('')}
      ${exceptions(true)}
    </details>` : '<p class="muted">Muita sopivia tekijöitä ei ole tähän aikaan.</p>'}
    ${explainBlocks(excluded)}`;

  // A site is visited once at a time: days where it already has a visit then can't take this job.
  const moveDays = UPCOMING.filter(d => d !== j.date).map(d => ({ d, clash: L.siteClash(state, j.siteId, d, j.start, j.end, j.id) }));
  const canMove = moveDays.some(m => !m.clash);
  const canUnrelease = j.releasedFrom && L.canReturn(state, j, byId(j.releasedFrom), sites);
  const nothing = !candidates.length && !nearMisses.length;
  return `
    ${candidates.length ? `<h3>Suositellut tekijät</h3>
      <p class="score-help">Pisteet 0–100: tuttuus kohteeseen, matka edellisestä työstä, sopivuus päivään, viikkotunnit, varahenkilö ja asiakaspalaute.</p>
      ${candidates.slice(0, 3).map((r, i) => candidateCard(r, false, i === 0)).join('')}
      ${candidates.length > 3 ? `<details><summary>Näytä muut sopivat (${candidates.length - 3})</summary>${candidates.slice(3).map(r => candidateCard(r, false)).join('')}</details>` : ''}`
      : '<p class="notice">Kukaan ei täytä kaikkia ehtoja tähän aikaan.</p>'}

    ${exceptions(false)}

    <h3>${nothing ? 'Ei sopivaa tekijää' : canMove || canUnrelease ? 'Muut vaihtoehdot' : 'Muu vaihtoehto'}</h3>
      <ul class="act-list">
        ${canMove ? `<li>
          <span class="act-text"><b>Siirrä toiselle päivälle</b><span class="muted">${moveDays.some(m => m.clash)
            ? 'Osa päivistä ei käy: kohteessa on jo käynti samaan aikaan.' : 'Työ odottaa tekijää valitulla päivällä.'}</span></span>
          <span class="act-ctrl">
            <select data-move-date aria-label="Uusi päivä">${moveDays.map(({ d, clash }) =>
              `<option value="${d}"${clash ? ' disabled' : ''}>${dayLabel(d)}${clash ? ` · varattu ${span(clash)}` : ''}</option>`).join('')}</select>
            <button data-move>Siirrä</button>
          </span>
        </li>` : ''}
        <li>
          <span class="act-text"><b>Ilmoita asiakkaalle</b><span class="muted">${j.status === 'unstaffed' ? 'Asiakkaalle on kerrottu, ettei tekijää löydy.' : 'Kirjaa, että asiakkaalle on kerrottu tilanteesta.'}</span></span>
          <span class="act-ctrl">${j.status === 'unstaffed'
            ? `<span class="act-done">${ICON.good} Ilmoitettu</span>`
            : '<button data-notify>Kirjaa ilmoitus</button>'}</span>
        </li>
        ${canUnrelease ? `<li>
          <span class="act-text"><b>Peru vapautus</b><span class="muted">${esc(byId(j.releasedFrom).name)} tekee työn sittenkin.</span></span>
          <span class="act-ctrl"><button data-unrelease>Peru vapautus</button></span>
        </li>` : ''}
      </ul>
    ${explainBlocks(excluded)}`;
}

/** The collapsed "why not the others" and "how it's scored" sections at the bottom of a job. */
const explainBlocks = excluded => `
    <details><summary>Miksi muut eivät sovi (${excluded.length})</summary>
      <ul class="excluded">${excluded.map(r => `<li><b>${esc(r.cleaner.name)}</b>: ${r.fails.map(f => esc(f.msg)).join('; ')}</li>`).join('')}</ul>
    </details>
    <details><summary>Miten suositus lasketaan</summary>
      <p class="muted">Ensin karsitaan: sairaana, vapaapäivä, puuttuva avain tai osaaminen, päällekkäisyys (siirtymäaika mukaan) ja viikkotuntiraja.
      Ylityön ja aloitusajan siirron asiakkaan sallimassa ajassa voi hyväksyä poikkeuksena.
      Jäljelle jääneet pisteytetään 0–100: tuttu kohde ${L.WEIGHTS.experience}, läheinen työ samana päivänä ${L.WEIGHTS.proximity},
      viikkotunteja jäljellä ${L.WEIGHTS.hours}, sopii väliin ${L.WEIGHTS.gapFit}, asiakkaan varahenkilö ${L.WEIGHTS.backup}, asiakaspalaute ${L.WEIGHTS.rating}.</p>
    </details>`;

const reasonsList = r => `<ul class="reasons">${r.reasons.map(x => `<li class="${x.tone}">${ICON[x.tone] || ICON.neutral}<span>${esc(x.text)}</span></li>`).join('')}</ul>`;
const scoreBadge = r => r.score == null ? '' : `<span class="score"><span class="sr-only">Pisteet </span>${r.score}<span class="muted"> / 100</span></span>`;
const warnLine = r => `<p class="warn">${ICON.warn}<span>${r.fails.map(f => esc(f.msg)).join('. ')}.</span></p>`;

/** The assigned cleaner, scored with the same rules as the alternatives so the two compare directly. */
function currentCard(j) {
  const r = L.evaluate(j, byId(j.cleanerId), state, sites), first = esc(r.cleaner.name.split(' ')[0]);
  return `<article class="cand current">
    <div class="cand-head"><span><b>${esc(r.cleaner.name)}</b></span><span class="muted">Hoitaa tämän työn</span></div>
    ${r.fails.length ? warnLine(r) : ''}
    ${r.reasons ? reasonsList(r) : ''}
    <div class="cand-foot">
      <p><b>${first} ei pääse tähän työhön?</b> Vapauta vain tämä työ. Hänen muut työnsä pysyvät ennallaan.</p>
      <button data-release>Vapauta tämä työ</button>
    </div>
  </article>`;
}

/**
 * One possible substitute with score and reasons.
 * @param {boolean} isException overtime or a moved start time: shows what breaks and the proposed fix
 * @param {boolean} best the top pick ("Paras vaihtoehto")
 * @param {boolean} swap the job already has a cleaner, so picking replaces them
 */
function candidateCard(r, isException, best = false, swap = false) {
  const j = jobById(selected), dur = j.end - j.start, s = sites[j.siteId];
  const fixes = [];
  // Name the job being moved: the planner is looking at two jobs here (this one and the clashing one).
  if (r.shift !== null) fixes.push(`Tämän työn (${s.short}) aika siirretään ${span(j)} → ${L.toTime(r.shift)}–${L.toTime(r.shift + dur)}. Uusi aika mahtuu asiakkaan sallimaan aikaan ${s.window.start}–${s.window.end}`);
  if (r.overtime) fixes.push(`${fixes.length ? 'Lisäksi ' : ''}${fmt(r.overtime)} h kirjataan ylityöksi`);
  const verb = swap ? (isException ? 'Hyväksy ja vaihda:' : 'Vaihda:') : isException ? 'Hyväksy ja valitse' : 'Valitse';
  return `<article class="cand${isException ? ' exception' : ''}">
    <div class="cand-head"><span><b>${esc(r.cleaner.name)}</b>${best ? ' <span class="badge">Paras vaihtoehto</span>' : ''}</span>${scoreBadge(r)}</div>
    ${isException ? `${warnLine(r)}
      <p class="fix"><b>Ratkaisu:</b> ${esc(fixes.join('. '))}.</p>` : ''}
    ${reasonsList(r)}
    ${isException && r.overtime ? `<label class="field">Ylityön syy <input data-reason required></label>` : ''}
    <button class="${isException || swap ? '' : 'primary'}" data-pick="${r.cleaner.id}" data-shift="${r.shift ?? ''}" data-ot="${r.overtime ? 1 : ''}">
      ${verb} ${esc(r.cleaner.name.split(' ')[0])}</button>
  </article>`;
}

// ---------- actions ----------

/** "Valitse": gives the selected job to the cleaner on the button; overtime needs a written reason. */
function pick(btn) {
  const j = jobById(selected), c = byId(btn.dataset.pick);
  const shift = btn.dataset.shift ? Number(btn.dataset.shift) : null;
  const overtime = !!btn.dataset.ot;
  let reason = '';
  if (overtime) {
    const input = btn.parentElement.querySelector('[data-reason]');
    reason = input.value.trim();
    if (!reason) { input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
  }
  const before = j.cleanerId ? byId(j.cleanerId).name : null, was = span(j);
  L.assign(state, j.id, c.id, { shift, overtime });
  changed = [j.id];
  const extra = [shift !== null && `aika ${was} → ${span(j)}`, overtime && `ylityö, syy: ${reason}`].filter(Boolean).join(', ');
  log(`${sites[j.siteId].name} ${dayLabel(j.date)} → ${c.name}${before ? ` (aiemmin ${before})` : ''}${extra ? ` · ${extra}` : ''}`);
  selected = null;
  render();
}

/** The sick-notice dialog: pick the days, see how many jobs it frees, confirm. Ends on the board with an undo toast. */
function openSick(cleanerId) {
  const dlg = $('#dlg-sick'), f = dlg.querySelector('form');
  dlg.querySelector('[data-name]').textContent = byId(cleanerId).name;
  f.from.innerHTML = f.to.innerHTML = UPCOMING.map(d => `<option value="${d}"${d === TODAY ? ' selected' : ''}>${dayLabel(d)}${d === TODAY ? ' (tänään)' : ''}</option>`).join('');
  if (UPCOMING.includes(ui.view)) f.from.value = f.to.value = ui.view; // in a day view, default to that day
  const range = () => { const [a, b] = [f.from.value, f.to.value].sort(); return DATES.filter(d => d >= a && d <= b); };
  const impact = () => {
    const dates = range(), n = state.jobs.filter(j => j.cleanerId === cleanerId && dates.includes(j.date)).length;
    dlg.querySelector('[data-impact]').innerHTML = n ? `${rangeLabel(dates)}: <b>${count(n, 'työ vapautuu', 'työtä vapautuu')}</b> ja siirtyy avoimiin.` : `${rangeLabel(dates)}: ei töitä, joten mitään ei vapaudu.`;
  };
  f.from.onchange = f.to.onchange = impact;
  impact();
  dlg.onclose = () => {
    if (dlg.returnValue !== 'ok') return;
    const dates = range(), opened = L.markSick(state, cleanerId, dates);
    log(`${byId(cleanerId).name} sairaana ${rangeLabel(dates)} · ${count(opened.length, 'työ', 'työtä')} avoimiksi`);
    openCleaner = null; // back to the board, where the freed jobs are, with one undo for the whole period
    render();
    glideTo(wrap, 0); // the freed jobs are in the Avoimet row at the top
  };
  dlg.returnValue = '';
  dlg.showModal();
}

/** "Uusi siivouspyyntö": a one-off job at a listed site, offered only at times the customer allows and the site is free. */
function openRequest() {
  const dlg = $('#dlg-request'), f = dlg.querySelector('form');
  const siteLabel = s => `${s.name} (${s.area})`;
  // Typed text counts only once it is one of the listed sites (picked from the list or typed in full).
  const pickedSite = () => {
    const v = f.site.value.trim().toLowerCase();
    return Object.values(sites).find(s => siteLabel(s).toLowerCase() === v || s.name.toLowerCase() === v);
  };
  if (!$('#site-options').options.length) {
    $('#site-options').innerHTML = Object.values(sites).map(s => `<option value="${esc(siteLabel(s))}"></option>`).join('');
    f.date.innerHTML = UPCOMING.map(d => `<option value="${d}">${dayLabel(d)}</option>`).join('');
  }
  f.site.value = '';
  f.date.value = UPCOMING.includes(ui.view) ? ui.view : TODAY;
  const fillTimes = () => {
    const s = pickedSite(), dur = Number(f.dur.value), prev = f.start.value;
    const times = [];
    if (s) for (let t = L.toMin(s.window.start); t + dur <= L.toMin(s.window.end); t += 15) times.push(L.toTime(t));
    f.start.innerHTML = times.map(t => `<option${t === prev ? ' selected' : ''}>${t}</option>`).join('');
    f.start.disabled = !times.length;
    if (s) f.site.removeAttribute('aria-invalid');
    const start = times.length ? L.toMin(f.start.value) : 0;
    const clash = times.length && L.siteClash(state, s.id, f.date.value, start, start + dur);
    const hint = dlg.querySelector('[data-window]');
    hint.textContent = clash ? `Kohteessa on jo käynti ${dayLabel(clash.date)} klo ${span(clash)}. Valitse toinen aika tai päivä.`
      : s ? `Asiakkaan sallima aika ${s.window.start}–${s.window.end}`
      : f.site.value.trim() ? 'Valitse kohde listasta.' : 'Kirjoita kohteen nimi tai alue ja valitse listasta.';
    hint.classList.toggle('clash', !!clash);
    dlg.querySelector('button[value=ok]').disabled = !times.length || !!clash;
  };
  f.site.oninput = f.dur.onchange = f.date.onchange = f.start.onchange = fillTimes;
  fillTimes();
  // Flag a non-matching site only after the planner leaves the field, not mid-typing.
  f.site.onchange = () => f.site.setAttribute('aria-invalid', String(!!f.site.value.trim() && !pickedSite()));
  f.site.removeAttribute('aria-invalid');
  f.onsubmit = e => {
    if (e.submitter?.value !== 'ok') return;
    const s = pickedSite(), start = L.toMin(f.start.value), end = start + Number(f.dur.value);
    const job = { id: `req-${Date.now()}`, siteId: s.id, date: f.date.value, start, end, cleanerId: null, status: 'open', request: true };
    state.jobs.push(job);
    log(`Uusi siivouspyyntö: ${s.name} ${dayLabel(job.date)} klo ${span(job)}`);
    selected = job.id;
    setTimeout(render); // opening a modal from inside another modal's submit is unreliable; wait for this one to close
  };
  dlg.returnValue = '';
  dlg.showModal();
}

/** Short labels for the strong reasons shown in the fill preview. */
const WHY = { experience: 'tuttu kohde', proximity: 'lähellä', gapFit: 'sopii väliin', backup: 'varahenkilö' };

/** "Täytä avoimet": a preview of a cleaner for every open job; nothing changes until "Hyväksy ehdotus". */
function openFill() {
  const plan = L.fillAll(state, openJobs().map(j => j.id), cleaners, sites);
  const dlg = $('#dlg-fill');
  const solved = plan.filter(p => p.cleanerId);
  const rows = plan.map(p => ({ p, j: jobById(p.jobId) })).sort((a, b) => timeKey(a.j).localeCompare(timeKey(b.j))).map(({ p, j }) =>
    `<tr${p.cleanerId ? '' : ' class="unsolved"'}><td>${dayLabel(j.date)} ${span(j)}</td><td>${esc(sites[j.siteId].short)}</td>
      <td>${p.cleanerId ? `${esc(byId(p.cleanerId).name)}<span class="why">${esc(p.why.map(k => WHY[k]).filter(Boolean).join(' · '))}</span>`
        : `<button class="link" data-plan-job="${j.id}">Jää avoimeksi, avaa työ</button>`}</td></tr>`).join('');
  dlg.querySelector('[data-plan]').innerHTML = `<p><b>${solved.length}/${plan.length}</b> työlle löytyi tekijä.</p>
    <table class="plan"><thead><tr><th scope="col">Aika</th><th scope="col">Kohde</th><th scope="col">Ehdotettu tekijä</th></tr></thead><tbody>${rows}</tbody></table>`;
  dlg.querySelector('[data-accept]').disabled = !solved.length;
  dlg.onclose = () => {
    if (dlg.returnValue !== 'ok') return;
    for (const p of solved) L.assign(state, p.jobId, p.cleanerId);
    changed = solved.map(p => p.jobId);
    log(`Automaattinen täyttö: ${solved.length} työtä jaettu, ${plan.length - solved.length} jäi avoimeksi`);
    render();
  };
  dlg.returnValue = '';
  dlg.showModal();
  refreshFades();
}

/** Every button in the app is dispatched here by its data attribute. */
document.addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t) return;
  const d = t.dataset;
  if (d.job) { selected = d.job; render(); }
  else if (d.cleaner) { openCleaner = d.cleaner; renderCleaner(); refreshFades(); }
  else if (d.view) setView({ view: d.view });
  else if (d.dayView !== undefined) { if (ui.view === 'week') setView({ view: ui.day }); }
  else if (d.nav) nav(Number(d.nav));
  else if (d.today !== undefined) goToday();
  else if (d.density) setView({ density: d.density });
  else if (d.undo !== undefined) undo();
  else if (d.sick) openSick(d.sick);
  else if (d.unsick) {
    const [cid, date] = d.unsick.split('|');
    const back = L.unmarkSick(state, cid, date);
    log(`${byId(cid).name}: sairastuminen peruttu ${dayLabel(date)} · ${back.length} työtä palautui`);
    render();
  }
  else if (d.pick) pick(t);
  else if (d.fill !== undefined) openFill();
  else if (d.nextOpen) { selected = d.nextOpen; $('#dlg-job').dataset.job = ''; render(); }
  else if (d.planJob) { $('#dlg-fill').close(); selected = d.planJob; render(); }
  else if (d.closeDialog !== undefined) t.closest('dialog').close();
  else if (d.release !== undefined) {
    const j = jobById(selected), who = byId(j.cleanerId).name;
    L.release(state, j.id);
    log(`${who} vapautettu työstä ${sites[j.siteId].name} ${dayLabel(j.date)} klo ${span(j)}`);
    $('#dlg-job').dataset.job = ''; // new content: start from the top
    render();
  }
  else if (d.unrelease !== undefined) {
    const j = jobById(selected), cid = j.releasedFrom;
    if (!L.canReturn(state, j, byId(cid), sites)) return;
    L.assign(state, j.id, cid);
    delete j.releasedFrom;
    log(`Vapautus peruttu: ${sites[j.siteId].name} ${dayLabel(j.date)} → ${byId(cid).name}`);
    changed = [j.id];
    selected = null;
    render();
  }
  else if (d.notify !== undefined) {
    const j = jobById(selected);
    j.status = 'unstaffed';
    log(`${sites[j.siteId].name} ${dayLabel(j.date)} klo ${span(j)}: ei tekijää, asiakkaalle ilmoitettu`);
    render();
  }
  else if (d.move !== undefined) {
    const j = jobById(selected), to = $('[data-move-date]').value, from = j.date;
    if (!to || L.siteClash(state, j.siteId, to, j.start, j.end, j.id)) return;
    Object.assign(j, { date: to, status: 'open' });
    delete j.sickFrom; delete j.releasedFrom; // the planner's decision now; nobody gets it back automatically
    j.movedFromDate ??= from;
    log(`${sites[j.siteId].name} siirretty ${dayLabel(from)} → ${dayLabel(to)} klo ${span(j)}`);
    selected = null;
    render();
  }
});

// ---------- dialogs, focus and other wiring ----------

// Mouse users get focus back without a lingering ring; Escape doesn't count as switching to the keyboard.
let byPointer = false;
document.addEventListener('pointerdown', () => { byPointer = true; }, true);
document.addEventListener('keydown', e => { if (e.key !== 'Escape') byPointer = false; }, true);
for (const dlg of document.querySelectorAll('dialog')) {
  // Backdrop clicks land on the dialog element itself, outside its box; keyboard "clicks" never do.
  dlg.addEventListener('click', e => {
    const r = dlg.getBoundingClientRect();
    if (e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dlg.close();
  });
  // The browser hands focus back to the opener on close; keep it ring-free for mouse users
  // (re-focusing alone keeps the ring, so blur first).
  dlg.addEventListener('close', () => {
    const el = document.activeElement;
    if (byPointer && el !== document.body) { el.blur(); el.focus({ preventScroll: true, focusVisible: false }); }
  });
}
// The board is re-rendered while the job dialog is open, so the original trigger is gone; refocus its replacement.
$('#dlg-job').addEventListener('close', () => {
  const id = $('#dlg-job').dataset.job;
  if (selected) { selected = null; render(); }
  ($(`dialog[open] [data-job="${id}"]`) ?? $(`[data-job="${id}"]`))?.focus({ preventScroll: true, focusVisible: !byPointer });
});
$('#dlg-cleaner').addEventListener('close', () => { openCleaner = null; });
// An expanded section inside a dialog glides into view instead of opening below the fold.
for (const dlg of document.querySelectorAll('dialog.fixed')) dlg.addEventListener('toggle', e => {
  refreshFades();
  if (e.target.tagName === 'DETAILS' && e.target.open) e.target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}, true);
// The legend panel floats over the board; close it on an outside click or Esc like other popups.
document.addEventListener('click', e => { const t = $('.legend-toggle'); if (t.open && !t.contains(e.target)) t.open = false; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('.legend-toggle').open = false; });

// Hovering any cell of a past day brings that whole column back to full strength.
let hoverDate = null;
const clearColHover = () => document.querySelectorAll('#board .col-hover').forEach(el => el.classList.remove('col-hover'));
$('#board').addEventListener('pointerover', e => {
  const d = e.target.closest('[data-date]')?.dataset.date ?? null;
  if (d === hoverDate) return;
  hoverDate = d;
  clearColHover();
  if (d && isPast(d)) document.querySelectorAll(`#board [data-date="${d}"]`).forEach(el => el.classList.add('col-hover'));
});
$('#board').addEventListener('pointerleave', () => { hoverDate = null; clearColHover(); });

$('#search').addEventListener('input', () => { renderBoard(); wrap.scrollTo({ top: 0, behavior: 'instant' }); refreshFades(); });
$('#more-below').onclick = () => glideBy(wrap, wrap.clientHeight * 0.8);
$('#btn-log').onclick = () => { $('#dlg-log').showModal(); refreshFades(); };
$('#btn-request').onclick = openRequest;
$('#btn-reset').onclick = () => {
  if (!confirm('Palautetaanko demo alkutilaan? Kaikki muutokset poistuvat.')) return;
  state = fresh(); selected = null; hideToast(); save(); render();
};

// ---------- render and start ----------

/** Saves the state and redraws everything that depends on it; offers undo for the change just made. */
function render() {
  hideTip(); // the element it pointed at is about to be replaced
  save();
  renderBoard();
  renderJob();
  renderCleaner();
  $('#log-count').textContent = state.log.length;
  $('#log').innerHTML = state.log.map(l => `<li><time>${l.at}</time> ${esc(l.text)}</li>`).join('') || '<li class="muted">Ei vielä tapahtumia.</li>';
  // A toast under a modal backdrop can't be clicked, so only offer undo once no dialog is open.
  if (pendingToast?.base && !document.querySelector('dialog[open]')) showToast(pendingToast);
  pendingToast = null;
  undoBase = structuredClone({ jobs: state.jobs, sick: state.sick });
  refreshFades();
}

/** Loads the data and the saved demo (or a fresh one), then draws the board with today in the centre. */
async function init() {
  const [cleanerList, contractList, siteList] = await Promise.all(['cleaners', 'contracts', 'sites'].map(n => fetch(`data/${n}.json`).then(r => r.json())));
  cleaners = cleanerList; contracts = contractList;
  sites = Object.fromEntries(siteList.map(s => [s.id, s]));
  try { state = JSON.parse(localStorage.getItem(KEY)); } catch { state = null; }
  state ??= fresh();
  state.today = TODAY; // older saved demos predate this field
  const known = new Set(state.jobs.map(j => j.id)); // contracts added to the data later appear in saved demos too
  for (const j of L.generateWeek(contracts, DATES)) if (!known.has(j.id)) state.jobs.push(j);
  if (ui.view !== 'week' && !DATES.includes(ui.view)) ui.view = 'week';
  if (!DATES.includes(ui.day)) ui.day = TODAY;
  if (phone.matches && ui.view === 'week') ui.view = TODAY; // on a phone, start from today's list
  phone.addEventListener('change', () => renderBoard());
  render();
  if (ui.view === 'week') wrap.scrollTo({ left: scrollFor(TODAY), behavior: 'instant' });
  renderWeekInfo();
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('preload')));
}
init().catch(err => {
  document.body.insertAdjacentHTML('afterbegin', `<p class="notice">Datan lataus epäonnistui (${esc(err.message)}). Avaa sovellus paikallisen palvelimen kautta, esim. <code>npm start</code>.</p>`);
});
