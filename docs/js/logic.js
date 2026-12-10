// Playbook Dashboard — pure business logic (no Firebase). Same day rules as the Playbook Google Sheet.
// Works in the browser and in Node (for tests).

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const BUCKET_ORDER = { 'Daily': 1, 'Weekly': 2, 'Fortnightly': 3, 'Monthly': 4, 'Quarterly / Yearly': 5, 'Triggered': 8 };
export const TRIGGER_BUCKET = 'Triggered';
const isTrig = (v) => ['trigger', 'triggered'].includes(norm(v));
/** Trigger task: Recurrence = Triggered (whatever the Target says), or Target = Triggered.
 *  Done only when something happens — shown last, never due, never FALSE, not counted in performance. */
export function isPureTrigger(t) { return isTrig(t.target) || isTrig(t.recurrence); }
/** Daily work: Target = Daily (sheet rule: it shows every working day) or Recurrence = Daily. */
export const isDailyTask = (t) => !isPureTrigger(t) && (norm(t.target) === 'daily' || norm(t.recurrence) === 'daily');
/** Weekly / Fortnightly / Monthly / Quarterly / Yearly: a missed one stays DELAYED until it is done (never FALSE). */
export const isDelayable = (t) => !isPureTrigger(t) && !isDailyTask(t);
export const taskKind = (t) => (isPureTrigger(t) ? 'trigger' : isDailyTask(t) ? 'daily' : 'periodic');
/** Records that are NOT counted in performance (ticked on a day not due, or trigger tasks). */
export const notCounted = (r) => ['extra', 'trigger'].includes(norm(r.source)) || !!r.trigger;

export const DEFAULT_SETTINGS = [
  ['APP_TITLE', 'Playbook Dashboard', 'Name shown at the top of the portal.'],
  ['FINE_MODE', 'BOTH', 'Fine: NONE = no fine · PERCENT = % of monthly salary by the performance score (slabs below) · TASK = fixed Rs per task not done (amounts below) · BOTH = salary % + per-task fine together.'],
  ['TASK_FINE_DAILY', '50', 'Per-task fine (Rs) for one Daily task left FALSE (not ticked by 11 PM).'],
  ['TASK_FINE_WEEKLY', '200', 'Per-task fine (Rs) for one Weekly task not done on its day (still Delayed, or set FALSE).'],
  ['TASK_FINE_FORTNIGHTLY', '300', 'Per-task fine (Rs) for one Fortnightly task not done on its date.'],
  ['TASK_FINE_MONTHLY', '500', 'Per-task fine (Rs) for one Monthly task not done on its date.'],
  ['TASK_FINE_QUARTERLY', '1000', 'Per-task fine (Rs) for one Quarterly / Yearly task not done on its date.'],
  ['TASK_FINE_LATE_PCT', '0', 'A Weekly / Monthly … task finished LATE from the Delayed tab pays this % of its fine (0 = no fine once done, 50 = half, 100 = full). Still pending = full fine.'],
  ['TASK_FINE_TRIGGERED', '0', 'Triggered tasks are never counted; keep 0.'],
  ['LATE_CUT_PER_DAY', '5', 'A Weekly / Monthly … task done late earns less: every late day cuts this % of that task\'s point (5 = 5% per day; 20 days late = 0 points).'],
  ['PENDING_POINTS', '0', 'Points (0–1) a still-pending delayed task gets in the score. 0 = counts like not done until it is finished.'],
  ['FINE_PCT_SLABS', '95:0,85:2,75:5,60:10,0:15', 'Salary cut by monthly performance %, highest first. 95:0 = 95% or more → 0% · 85:2 = 85–94.9% → 2% · 75:5 → 5% · 60:10 → 10% · 0:15 = below 60% → 15% of the user\'s monthly salary (set salary in Users).'],
  ['GRADE_SLABS', '95:A+,85:A,75:B,60:C,0:D', 'Grade by performance %: 95% or more = A+, 85% = A, 75% = B, 60% = C, below 60% = D.'],
  ['WEEKLY_OFF', 'Fri', 'Weekly off day — no tasks are due (same as the sheet formula).'],
  ['WORK_ON_OFF_DAY_COMPANIES', 'RCG,Modiano,Aero', 'Companies that still work on the off day (comma separated). Only RC is off on Friday; RCG, Modiano and Aero tasks are due on Friday too.'],
  ['HIDE_BRANCH_TABS', '', 'Branches that do NOT get their own "Branch:" tab on the Tasks page (comma separated), e.g. RC,RCG.'],
  ['UTC_OFFSET_HOURS', '5', 'Time zone: Pakistan = 5.'],
  ['DAY_CLOSE_HOUR', '23', 'Hour the day closes (23 = 11 PM): ticks are saved, unticked Daily tasks become FALSE, unticked Weekly / Monthly … tasks move to Delayed.'],
];

export const norm = (v) => (v == null ? '' : String(v)).trim().toLowerCase();
const pad = (n) => (n < 10 ? '0' : '') + n;

// ---------- dates (yyyy-mm-dd strings, calendar math in UTC) ----------
export function keyFromUTC(ms) {
  const d = new Date(ms);
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}
export function parseKey(k) { const [y, m, d] = k.split('-').map(Number); return { y, m, d }; }
export function addDays(k, n) { const p = parseKey(k); return keyFromUTC(Date.UTC(p.y, p.m - 1, p.d + n)); }
export function dayName(k) { const p = parseKey(k); return DAY_NAMES[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()]; }
export function todayKey(offsetHours = 5, nowMs = Date.now()) { return keyFromUTC(nowMs + offsetHours * 3600000); }
export function nowText(offsetHours = 5, nowMs = Date.now()) {
  const d = new Date(nowMs + offsetHours * 3600000);
  return keyFromUTC(nowMs + offsetHours * 3600000) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
}
export function monthBounds(ym) {
  const [y, m] = ym.split('-').map(Number);
  return { start: `${ym}-01`, end: keyFromUTC(Date.UTC(y, m, 0)) };
}

// ---------- schedule (old sheet column B / T) ----------
export function revisedTarget(t, dk, offDay = 'Fri') {
  if (!String(t.task ?? '').trim()) return null;
  const tg = t.target;
  let day;
  if (tg == null || String(tg).trim() === '') day = 0;
  else { day = Number(String(tg).trim()); if (Number.isNaN(day)) return null; day = Math.trunc(day); }
  const p = parseKey(dk);
  let month = p.m;
  if (needsMonth(t.recurrence)) month = monthNum(t.target_month);
  let ms = Date.UTC(p.y, month - 1, day);
  if (DAY_NAMES[new Date(ms).getUTCDay()] === offDay) ms -= 86400000;
  return keyFromUTC(ms);
}

export function isScheduled(t, dk, opts = {}) {
  const offDay = opts.offDay || 'Fri';
  const work = (opts.workOnOffDay || ['RCG']).map(norm);
  if (!String(t.checklist ?? '').trim()) return false;
  if (isPureTrigger(t)) return false;
  const dn = dayName(dk);
  if (dn === offDay && !work.includes(norm(t.company))) return false;
  const target = norm(t.target);
  if (target === 'daily') return true;
  if (target === norm(dn)) return true;
  return revisedTarget(t, dk, offDay) === dk;
}

export function bucket(t) {
  const r = norm(t.recurrence);
  if (isPureTrigger(t)) return TRIGGER_BUCKET;
  if (r === 'daily' || norm(t.target) === 'daily') return 'Daily';
  if (r === 'weekly') return 'Weekly';
  if (r.startsWith('fort') || r.startsWith('forn')) return 'Fortnightly';
  if (r === 'monthly') return 'Monthly';
  if (needsMonth(r)) return 'Quarterly / Yearly';
  return 'Daily';
}

// ---------- settings ----------
export function settingsWithDefaults(s = {}) {
  const out = {};
  DEFAULT_SETTINGS.forEach(([k, v]) => { out[k] = v; });
  Object.keys(s || {}).forEach((k) => { if (s[k] != null) out[k] = String(s[k]); });
  return out;
}
export const settingList = (s, key) => String(s[key] || '').split(',').map((x) => x.trim()).filter(Boolean);
export const schedOpts = (s) => ({ offDay: (s.WEEKLY_OFF || 'Fri').trim(), workOnOffDay: settingList(s, 'WORK_ON_OFF_DAY_COMPANIES') });
export const tzOffset = (s) => { const h = Number(s.UTC_OFFSET_HOURS); return Number.isNaN(h) ? 5 : h; };

export function parseSlabs(text) {
  return String(text || '').split(',').map((p) => {
    const i = p.indexOf(':'); if (i < 0) return null;
    const min = Number(p.slice(0, i)); return Number.isNaN(min) ? null : { min, val: p.slice(i + 1).trim() };
  }).filter(Boolean).sort((a, b) => b.min - a.min);
}
export function slabFor(slabs, pct) {
  for (const s of slabs) if (pct >= s.min) return s.val;
  return slabs.length ? slabs[slabs.length - 1].val : '';
}

// ---------- groups ----------
const GROUP_FIELDS = ['company', 'branch', 'depart', 'checklist', 'task', 'recurrence', 'target', 'user'];
export const groupKey = (t) => GROUP_FIELDS.map((k) => norm(t[k])).join('|');

/** tasks: array of task docs {id, ...}. Returns check-list groups (one portal line each). */
export function buildGroups(tasks, includeHidden = false) {
  const map = new Map();
  const list = [...tasks].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || String(a.id).localeCompare(String(b.id)));
  for (const t of list) {
    if (t.hidden && !includeHidden) continue;
    const k = groupKey(t);
    let g = map.get(k);
    if (!g) {
      g = { key: k, company: t.company, branch: t.branch, depart: t.depart, checklist: t.checklist,
        checklist_url: t.checklist_url || '', task: t.task, user: t.user, recurrence: t.recurrence, target: t.target,
        target_month: t.target_month || '', audit_type: t.audit_type || '', bucket: bucket(t),
        sop_name: t.sop_name || '', sop_url: t.sop_url || '', start_time: t.start_time || '', end_time: t.end_time || '',
        details: [], ids: [], since: (t.created_at || '').slice(0, 10) };
      map.set(k, g);
    }
    if (t.detail) g.details.push(t.detail);
    g.ids.push(t.id);
    if (!g.sop_url && t.sop_url) g.sop_url = t.sop_url;
    if (!g.sop_name && t.sop_name) g.sop_name = t.sop_name;
    if (!g.checklist_url && t.checklist_url) g.checklist_url = t.checklist_url;
    const c = (t.created_at || '').slice(0, 10);
    g.since = (!c || !g.since) ? '' : (c < g.since ? c : g.since);
  }
  // Same check list = same SOP in every company (RC, RCG …): fill missing SOP / links from the other teams
  const share = new Map();
  for (const t of list) {
    const k = norm(t.depart) + '|' + norm(t.checklist);
    const x = share.get(k) || {};
    if (t.sop_url && !x.sop_url) { x.sop_url = t.sop_url; x.sop_name = t.sop_name || x.sop_name; }
    if (t.sop_name && !x.sop_name) x.sop_name = t.sop_name;
    if (t.checklist_url && !x.checklist_url) x.checklist_url = t.checklist_url;
    share.set(k, x);
  }
  for (const g of map.values()) {
    const x = share.get(norm(g.depart) + '|' + norm(g.checklist)) || {};
    if (!g.sop_name && x.sop_name) g.sop_name = x.sop_name;
    if (!g.sop_url && x.sop_url) g.sop_url = x.sop_url;
    if (!g.checklist_url && x.checklist_url) g.checklist_url = x.checklist_url;
  }
  return [...map.values()];
}

/** Records that exist twice for the same day / user / check list / task (keeps the one with a known branch). */
export function findDuplicateRecords(recs, knownBranches) {
  const known = new Set([...knownBranches].map(norm));
  const by = new Map();
  for (const r of recs) {
    const k = [r.date, r.user, r.department, r.checklist, r.task_type].map(norm).join('|');
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const extra = [];
  for (const list of by.values()) {
    if (list.length < 2) continue;
    const keep = list.find((r) => known.has(norm(r.branch))) || list[0];
    list.forEach((r) => { if (r !== keep && !known.has(norm(r.branch))) extra.push(r); });
  }
  return extra;
}
export const sortGroups = (l) => [...l].sort((a, b) => (BUCKET_ORDER[a.bucket] || 9) - (BUCKET_ORDER[b.bucket] || 9));

export const recordKey = (d, user, branch, dept, checklist, taskType) =>
  [d, user, branch, dept, checklist, taskType].map(norm).join('|');
export const groupRecordKey = (g, d) => recordKey(d, g.user, g.branch, g.depart, g.checklist, g.task);

export function attach(g, recIndex, d) {
  const r = recIndex.get(groupRecordKey(g, d));
  return { ...g, status: r ? !!r.status : null, remarks: r ? (r.remarks || '') : '', marked_at: r ? (r.timestamp || '') : '', source: r ? r.source : '',
    evidence_ids: r ? (r.evidence_ids || []) : [], by: r ? (r.by || '') : '' };
}
export const indexRecords = (recs) => new Map(recs.map((r) => [recordKey(r.date, r.user, r.branch, r.department, r.checklist, r.task_type), r]));

/** Tasks due today; with withTriggers the pure trigger tasks are added at the end (bucket "Triggered"). */
export function todayTasks(groups, recs, d, opts, user = null, withTriggers = false) {
  const idx = indexRecords(recs.filter((r) => r.date === d));
  const mine = (g) => user == null || norm(g.user) === norm(user);
  const due = sortGroups(groups.filter((g) => mine(g) && isScheduled(g, d, opts)).map((g) => attach(g, idx, d)));
  if (!withTriggers) return due;
  const trig = groups.filter((g) => mine(g) && isPureTrigger(g) && !isScheduled(g, d, opts))
    .map((g) => ({ ...attach(g, idx, d), bucket: TRIGGER_BUCKET, trigger: true }));
  return [...due, ...trig];
}

export function categoryTasks(groups, recs, d, opts, kind, value, user = null) {
  const idx = indexRecords(recs.filter((r) => r.date === d));
  return sortGroups(groups.filter((g) => (kind === 'all' || norm(kind === 'branch' ? g.branch : g.depart) === norm(value))
    && (user == null || norm(g.user) === norm(user)))
    .map((g) => ({ ...attach(g, idx, d), due_today: isScheduled(g, d, opts) })));
}

export function tabs(groups, s, user = null) {
  const hide = settingList(s, 'HIDE_BRANCH_TABS').map(norm);
  const gs = groups.filter((g) => user == null || norm(g.user) === norm(user));
  const depts = [...new Set(gs.map((g) => g.depart).filter(Boolean))].sort();
  const branches = [...new Set(gs.map((g) => g.branch).filter((b) => b && !hide.includes(norm(b))))].sort();
  return { depts, branches };
}

export function stats(rows) {
  const done = rows.filter((r) => r.status === true).length;
  return { total: rows.length, done, pending: rows.length - done, pct: rows.length ? Math.round(done * 100 / rows.length) : 0 };
}

/** One record = one task on its due date (date). task_type holds the Sub-Depart.
 *  Weekly / Monthly … tasks: due_date = date; done_date and delay_days are filled when done (0 = on time). */
export function makeRecord(g, d, user, status, remarks, source, ts, evidenceIds = []) {
  const kind = taskKind(g);
  return { date: d, user, user_lc: norm(user), company: g.company || '', branch: g.branch || '', department: g.depart || '', dept_lc: norm(g.depart),
    checklist: g.checklist, todo: (g.details || []).join(', '), task_type: g.task || '', recurrence: g.recurrence || '', kind, status: status ? 1 : 0,
    remarks: (remarks || '').slice(0, 1000), source, timestamp: ts, evidence_ids: (evidenceIds || []).slice(0, 5),
    due_date: d, done_date: status ? d : '', delay_days: 0, pending: false,
    ...(kind === 'trigger' ? { trigger: true } : {}) };
}

/** Records for every task due on day d (for the given users) that has no record:
 *  Daily → FALSE (Auto-Closed) · Weekly / Monthly … → Pending (source "Delayed"), shown in the Delayed tab until done. */
export function missingForDay(groups, recsOfDay, d, opts, activeUsersLc, ts) {
  const idx = indexRecords(recsOfDay);
  const out = [];
  for (const g of groups) {
    if (!isScheduled(g, d, opts) || !activeUsersLc.has(norm(g.user))) continue;
    if (g.since && g.since > d) continue;
    const k = groupRecordKey(g, d);
    if (idx.has(k)) continue;
    idx.set(k, true);
    if (isDelayable(g)) out.push({ ...makeRecord(g, d, g.user, false, 'Not done on the due date (delayed)', 'Delayed', ts), pending: true });
    else out.push(makeRecord(g, d, g.user, false, 'Not marked (auto-closed)', 'Auto-Closed', ts));
  }
  return out;
}

/** Fields that turn a pending (delayed) record into done on doneDate. */
export function completeDelayed(rec, doneDate, remarks, ts, by) {
  return { status: 1, pending: false, done_date: doneDate, delay_days: Math.max(0, daysBetween(rec.due_date || rec.date, doneDate)),
    remarks: String(remarks ?? rec.remarks ?? '').slice(0, 1000), source: 'Delayed-Done', timestamp: ts, by: by || '' };
}
/** Days late so far (pending) or in total (done late). */
export const lateDays = (r, today) => (r.pending ? Math.max(0, daysBetween(r.due_date || r.date, today)) : (Number(r.delay_days) || 0));

// ---------- reports ----------
export function filterRecords(recs, f, userLock = null) {
  const user = norm(userLock || f.user);
  const st = String(f.status || 'ALL').toUpperCase();
  return recs.filter((r) => {
    if (r.date < f.start || r.date > f.end) return false;
    if (user && norm(r.user) !== user) return false;
    if (st === 'TRUE' && !r.status) return false;
    if (st === 'FALSE' && r.status) return false;
    for (const [k, col] of [['department', 'department'], ['branch', 'branch'], ['task_type', 'task_type'], ['sub_depart', 'task_type'], ['source', 'source'], ['company', 'company'], ['recurrence', 'recurrence'], ['kind', 'kind']]) {
      if (f[k] && norm(r[col]) !== norm(f[k])) return false;
    }
    if (f.checklist && !norm(r.checklist).includes(norm(f.checklist))) return false;
    if (f.state && recState(r) !== f.state) return false;
    return true;
  });
}

export function fineCtx(s) {
  const mode = String(s.FINE_MODE || 'PERCENT').toUpperCase();
  const cut = Number(s.LATE_CUT_PER_DAY);
  const pend = Number(s.PENDING_POINTS);
  const num = (k, d) => { const n = Number(s[k]); return Number.isNaN(n) ? d : Math.max(0, n); };
  const taskFine = { 'Daily': num('TASK_FINE_DAILY', 50), 'Weekly': num('TASK_FINE_WEEKLY', 200), 'Fortnightly': num('TASK_FINE_FORTNIGHTLY', 300),
    'Monthly': num('TASK_FINE_MONTHLY', 500), 'Quarterly / Yearly': num('TASK_FINE_QUARTERLY', 1000) };
  return { mode, pctOn: mode === 'PERCENT' || mode === 'BOTH', taskOn: mode === 'TASK' || mode === 'BOTH', taskFine, latePct: Math.min(100, num('TASK_FINE_LATE_PCT', 0)),
    slabs: parseSlabs(s.FINE_PCT_SLABS), grades: parseSlabs(s.GRADE_SLABS),
    cut: Number.isNaN(cut) ? 5 : Math.max(0, cut), pend: Number.isNaN(pend) ? 0 : Math.min(1, Math.max(0, pend)) };
}

/** State of one record: daily_done · daily_missed · on_time · late · pending · missed (a non-daily task set FALSE by the admin). */
export function recState(r) {
  const daily = r.kind ? r.kind === 'daily' : !r.pending && !r.due_date;
  if (daily) return r.status ? 'daily_done' : 'daily_missed';
  if (r.status) return (Number(r.delay_days) || 0) > 0 ? 'late' : 'on_time';
  return r.pending ? 'pending' : 'missed';
}
export const STATE_LABEL = { on_time: 'Done on time', late: 'Done late', pending: 'Delayed (pending)', missed: 'Not done', daily_done: 'Daily done', daily_missed: 'Daily missed' };
/** Points (0–1) a record earns in the performance score. */
export function recPoints(r, fc, today) {
  const st = recState(r);
  if (st === 'on_time' || st === 'daily_done') return 1;
  if (st === 'late') return Math.max(0, 1 - (fc.cut / 100) * (Number(r.delay_days) || 0));
  if (st === 'pending') return fc.pend;
  return 0;
}

/** Per-task fine (Rs) of one record: Daily FALSE → daily fine; Weekly / Monthly … not done (pending or FALSE) → its bigger fine; done late → TASK_FINE_LATE_PCT % of it. */
export function recFine(r, fc) {
  if (!fc.taskOn) return 0;
  const st = recState(r);
  const b = st.startsWith('daily') ? 'Daily' : bucket({ recurrence: r.recurrence, target: '' });
  const amt = fc.taskFine[b] ?? fc.taskFine.Daily;
  if (st === 'daily_missed' || st === 'pending' || st === 'missed') return amt;
  if (st === 'late') return Math.round(amt * fc.latePct / 100);
  return 0;
}

const round1 = (x) => Math.round(x * 10) / 10;
const KEY_OF = {
  company: (r) => r.company, branch: (r) => r.branch, department: (r) => r.department, sub_depart: (r) => r.task_type, user: (r) => r.user,
  recurrence: (r) => r.recurrence || (r.kind === 'daily' ? 'Daily' : ''), checklist: (r) => `${r.department} › ${r.checklist}`,
  date: (r) => r.date, month: (r) => String(r.date || '').slice(0, 7),
};
/** Group by / Sub group choices (same idea as the Audit Dossier reports: Company → Branch → Department → User). */
export const GROUP_BY = [['company', 'Company'], ['branch', 'Branch'], ['department', 'Department'], ['sub_depart', 'Sub-Depart'], ['user', 'User'],
  ['recurrence', 'Recurrence'], ['checklist', 'To-Do'], ['date', 'Date'], ['month', 'Month']];
export const REPORT_PRESETS = [['Company → Branch', 'company', 'branch'], ['Branch → Department', 'branch', 'department'],
  ['Company → Department', 'company', 'department'], ['Department → User', 'department', 'user'], ['Company → User', 'company', 'user'], ['User', 'user', '']];

/** Performance report. f.group_by + optional f.sub_group. salaries: Map(username_lc -> salary). today = yyyy-mm-dd (for pending days). */
export function efficiency(recs, f, s, salaries = new Map(), userLock = null, today = '') {
  const by = KEY_OF[f.group_by] ? f.group_by : 'company';
  const sub = KEY_OF[f.sub_group] && f.sub_group !== by ? f.sub_group : '';
  const rows0 = filterRecords(recs, { ...f, status: 'ALL' }, userLock).filter((r) => !notCounted(r));
  const fc = fineCtx(s);
  const blank = (key, subKey = '') => ({ key, sub: subKey, total: 0, points: 0, on_time: 0, late: 0, late_days: 0, pending: 0, pending_days: 0,
    missed: 0, daily_done: 0, daily_missed: 0, task_fine: 0, users: new Set() });
  const add = (g, r) => {
    const st = recState(r);
    g.total++; g.points += recPoints(r, fc, today); g.task_fine += recFine(r, fc); g.users.add(norm(r.user));
    if (st === 'late') { g.late++; g.late_days += Number(r.delay_days) || 0; } else if (st === 'pending') { g.pending++; g.pending_days += lateDays(r, today || r.date); } else g[st]++;
  };
  const agg = new Map(), subs = new Map();
  for (const r of rows0) {
    const k = KEY_OF[by](r) || '(blank)';
    if (!agg.has(k)) agg.set(k, blank(k));
    add(agg.get(k), r);
    if (sub) {
      const sk = KEY_OF[sub](r) || '(blank)';
      const id = k + '\u0000' + sk;
      if (!subs.has(id)) subs.set(id, blank(k, sk));
      add(subs.get(id), r);
    }
  }
  const finish = (g, userKey) => {
    g.done = g.on_time + g.late + g.daily_done;
    g.not_done = g.pending + g.missed + g.daily_missed;
    g.avg_late = g.late ? round1(g.late_days / g.late) : 0;
    g.pct = g.total ? round1(g.points * 100 / g.total) : 0;
    g.grade = slabFor(fc.grades, g.pct);
    g.n_users = g.users.size; delete g.users;
    g.salary = userKey ? (salaries.get(norm(userKey)) || 0) : 0;
    g.deduct_pct = (fc.pctOn && userKey) ? (Number(slabFor(fc.slabs, g.pct)) || 0) : 0;
    g.pct_fine = Math.round(g.salary * g.deduct_pct / 100);
    g.fine = g.pct_fine + g.task_fine;     // salary % fine (users only) + per-task fines
    return g;
  };
  const timeLike = (k) => k === 'date' || k === 'month';
  const sorter = (k, f2) => (timeLike(k) ? ((a, b) => (a[f2] < b[f2] ? -1 : 1)) : ((a, b) => (a.pct - b.pct) || (b.pending - a.pending)));
  const rows = [...agg.values()].map((g) => finish(g, by === 'user' ? g.key : ''));
  rows.sort(sorter(by, 'key'));
  if (sub) {
    const all = [...subs.values()].map((g) => finish(g, sub === 'user' ? g.sub : ''));
    rows.forEach((g) => {
      g.children = all.filter((c) => c.key === g.key).sort(sorter(sub, 'sub'));
      if (sub === 'user') { g.pct_fine = g.children.reduce((n, c) => n + c.pct_fine, 0); g.fine = g.pct_fine + g.task_fine; }   // department / company fine = its users' fines
    });
  }
  const tot = blank('Total');
  for (const r of rows0) add(tot, r);
  finish(tot, '');
  tot.pct_fine = rows.reduce((n, g) => n + (g.pct_fine || 0), 0);
  tot.fine = tot.pct_fine + tot.task_fine;
  const salaryCols = fc.pctOn && (by === 'user' || sub === 'user');
  return { rows, totals: tot, group_by: by, sub_group: sub, mode: fc.mode, show_fine: salaryCols || fc.taskOn, salary_cols: salaryCols, task_cols: fc.taskOn };
}

/** Performance per user for a month ("2026-11") or a date range ({start, end}), with department split and the late / pending list. */
export function monthly(recs, ym, s, salaries = new Map(), user = null, today = '') {
  const { start, end } = typeof ym === 'string' ? monthBounds(ym) : ym;
  const eff = efficiency(recs, { start, end, user: user || '', group_by: 'user', sub_group: 'department' }, s, salaries, null, today);
  const fc = fineCtx(s);
  const inRange = recs.filter((r) => r.date >= start && r.date <= end && (!user || norm(r.user) === norm(user)) && !notCounted(r));
  const rows = [...eff.rows].sort((a, b) => b.pct - a.pct).map((u) => {
    const mine = inRange.filter((r) => norm(r.user) === norm(u.key));
    const problems = mine.filter((r) => ['late', 'pending', 'missed', 'daily_missed'].includes(recState(r))).sort((a, b) => (a.date < b.date ? -1 : 1))
      .map((r) => ({ date: r.date, state: STATE_LABEL[recState(r)], days: lateDays(r, today || end), done_date: r.done_date || '', company: r.company, branch: r.branch,
        department: r.department, sub_depart: r.task_type, checklist: r.checklist, recurrence: r.recurrence, remarks: r.remarks, fine: recFine(r, fc) }));
    return { ...u, departments: u.children || [], problems };
  });
  return { month: typeof ym === 'string' ? ym : `${start} → ${end}`, start, end, rows, mode: eff.mode, totals: eff.totals };
}

// ---------- task form ----------
// Field names are kept from the Audit Dossier code: checklist = To-Do (task text), task = Sub-Depart, checklist_url = Check List link.
export const TASK_FIELDS = ['depart', 'task', 'checklist', 'checklist_url', 'detail', 'user', 'user2', 'user3', 'audit_type', 'recurrence', 'target',
  'target_month', 'company', 'branch', 'start_time', 'end_time', 'sop_name', 'sop_url', 'remarks', 'ordered_by'];
const REQUIRED = { depart: 'Depart', checklist: 'To-Do', user: 'User (1st)', recurrence: 'Recurrence',
  target: 'Target Day / Date', company: 'Company', branch: 'Branch' };

export function cleanTask(form) {
  const t = {};
  TASK_FIELDS.forEach((k) => { t[k] = String(form[k] ?? '').trim(); });
  for (const [k, label] of Object.entries(REQUIRED)) if (!t[k]) throw new Error(`${label} is required.`);
  if (/^\d+$/.test(t.target) && (Number(t.target) < 1 || Number(t.target) > 31)) throw new Error('Target date must be 1 – 31.');
  if (needsMonth(t.recurrence) && /^\d+$/.test(t.target) && !monthNum(t.target_month)) {
    throw new Error('Quarterly / Yearly / Seasonal tasks need a Target Month (1 – 12).');
  }
  for (const k of ['sop_url', 'checklist_url']) if (t[k] && !/^https?:\/\//i.test(t[k])) t[k] = 'https://' + t[k];
  t.hidden = !!form.hidden;
  t.user_lc = norm(t.user);
  return t;
}

// ---------- Excel import helpers (old Google Sheet layout) ----------
const XL_EPOCH = Date.UTC(1899, 11, 30);
export function serialToKey(v) { return keyFromUTC(XL_EPOCH + Math.floor(Number(v)) * 86400000); }
export function serialToTime(v) {
  const mins = Math.round((Number(v) % 1) * 1440);
  return pad(Math.floor(mins / 60) % 24) + ':' + pad(mins % 60);
}
export function serialToStamp(v) {
  const ms = XL_EPOCH + Math.round(Number(v) * 86400000);
  const d = new Date(ms);
  return keyFromUTC(ms) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
}
export function cellText(c) {
  if (!c || c.v == null) return '';
  if (c.t === 'e') return '';                                   // Excel error cells (#REF!, #N/A …) count as blank
  if (typeof c.v === 'string' && /^#(REF!|N\/A|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!|ERROR!)$/i.test(c.v.trim())) return '';
  if (c.t === 'n' && Number.isInteger(c.v)) return String(c.v);
  return String(c.v).trim();
}

/**
 * Parse the old sheet. getCell(sheetName, row1, col1) -> SheetJS cell or undefined. maxRow(sheetName) -> number.
 * Returns { tasks, records, users, lastDate }.
 */
// Header names of the Playbook sheet (Sort_List) -> task fields. Read by name, never by position.
const TASK_HEADERS = {
  'depart': 'depart', 'department': 'depart', 'sub-depart': 'task', 'sub depart': 'task', 'sub-department': 'task', 'sub department': 'task',
  'to-do': 'checklist', 'to do': 'checklist', 'todo': 'checklist', 'detail': 'detail', 'check list detail': 'detail',
  '1st': 'user', '2nd': 'user2', '3rd': 'user3', 'triggered /daily work': 'audit_type', 'triggered / daily work': 'audit_type',
  'recurrence': 'recurrence', 'target day / date': 'target', 'target month': 'target_month', 'company': 'company', 'organization': 'company',
  'branch name': 'branch', 'branch': 'branch', 'starttime': 'start_time', 'start time': 'start_time', 'endtime': 'end_time', 'end time': 'end_time',
  'remarks': 'remarks', 'ordered by': 'ordered_by', 'sop': 'sop', 'sop name': 'sop', 'sop link': 'sop_link',
  'check list': 'checklist_link', 'checklist': 'checklist_link', 'check list link': 'checklist_link', 'hide (y)': 'hide', 'hide': 'hide',
};
/** Column order of the import template (Settings → Import → template). Same names as the Playbook sheet. */
export const TEMPLATE_HEADERS = ['Depart', 'Sub-Depart', 'To-Do', 'Detail', '1st', '2nd', '3rd', 'Triggered /Daily Work', 'Recurrence',
  'Target Day / Date', 'Target Month', 'Company', 'Branch Name', 'StartTime', 'EndTime', 'SOP', 'Check List', 'Remarks', 'Ordered By', 'Hide (Y)'];
export const taskToTemplateRow = (t) => [t.depart, t.task, t.checklist, t.detail, t.user, t.user2, t.user3, t.audit_type, t.recurrence,
  t.target, t.target_month, t.company, t.branch, t.start_time, t.end_time, t.sop_url || t.sop_name, t.checklist_url, t.remarks, t.ordered_by, t.hidden ? 'Y' : ''].map((v) => v ?? '');
/** Same task (used by "Add new tasks only" to skip rows that are already in the database). */
export const taskSig = (t) => [t.depart, t.task, t.checklist, t.detail, t.user, t.branch, t.company, t.recurrence, t.target, t.target_month]
  .map((v) => norm(String(v ?? '').replace(/\s+/g, ' '))).join('|');   // line breaks / double spaces do not make a row "new"
/** Problems in imported rows that would stop a task from ever showing in Todays Task. Row numbers = sheet rows. */
export function checkTaskRows(tasks) {
  const out = [];
  const recs = SHEET_LISTS.recurrence.map(norm).concat(['fornightly', 'trigger', 'twice a year']);
  for (const t of tasks) {
    const row = t.sort_order;
    const r = norm(t.recurrence), tg = norm(t.target);
    if (t.user === 'Unassigned') out.push(`Row ${row}: column "1st" (user) is empty`);
    if (!r) out.push(`Row ${row}: Recurrence is empty`);
    else if (!recs.includes(r)) out.push(`Row ${row}: Recurrence "${t.recurrence}" is not in the list (${SHEET_LISTS.recurrence.join(', ')})`);
    if (isTrig(r)) { /* trigger: any target is fine */ } else if (!tg) out.push(`Row ${row}: Target Day / Date is empty`);
    else if (r === 'weekly' && tg !== 'daily' && !isTrig(tg) && !SHEET_LISTS.days.map(norm).includes(tg)) out.push(`Row ${row}: Weekly needs a day (Sat … Fri), found "${t.target}"`);
    else if (['monthly', 'fornightly', 'fortnightly'].includes(r) && tg !== 'daily' && !isTrig(tg) && !/^\d{1,2}$/.test(tg)) out.push(`Row ${row}: ${t.recurrence} needs a date 1–31 in Target Day / Date, found "${t.target}"`);
    if (needsMonth(r) && /^\d{1,2}$/.test(tg) && !monthNum(t.target_month)) out.push(`Row ${row}: ${t.recurrence} needs Target Month (1–12 or Jan … Dec)`);
    if (!t.company) out.push(`Row ${row}: Company is empty`);
    if (!t.branch) out.push(`Row ${row}: Branch Name is empty`);
    if (!t.depart) out.push(`Row ${row}: Depart is empty`);
  }
  return out;
}

/** Find the tasks sheet (any name) and its header row: the row that has "To-Do" and "1st". */
export function findTaskSheet(getCell, maxRow, sheetNames) {
  const order = [...sheetNames].sort((a, b) => (a === 'Sort_List' ? -1 : b === 'Sort_List' ? 1 : 0));
  for (const sh of order) {
    if (sh === 'Listings') continue;
    for (let r = 1; r <= Math.min(15, maxRow(sh)); r++) {
      const cols = {};
      for (let c = 1; c <= 40; c++) {
        const h = norm(cellText(getCell(sh, r, c))).replace(/\s+/g, ' ');
        const f = TASK_HEADERS[h];
        if (f && !cols[f]) cols[f] = c;
      }
      if (cols.checklist && cols.user) return { sheet: sh, headerRow: r, cols };
    }
  }
  return null;
}

/**
 * Parse the old sheet (or a copy of it with another sheet name / header row).
 * getCell(sheetName, row1, col1) -> SheetJS cell or undefined. maxRow(sheetName) -> number. has(name) -> bool.
 * Returns { tasks, records, users, lastDate, sheet }.
 */
/** "Thursday", "thu", "THURSDAY" -> "Thu" (the portal compares days as Sat … Fri). Anything else is kept. */
const DAY_FULL = { saturday: 'Sat', sunday: 'Sun', monday: 'Mon', tuesday: 'Tue', wednesday: 'Wed', thursday: 'Thu', friday: 'Fri',
  sat: 'Sat', sun: 'Sun', mon: 'Mon', tue: 'Tue', tues: 'Tue', wed: 'Wed', thu: 'Thu', thur: 'Thu', thurs: 'Thu', fri: 'Fri' };
export const fixTarget = (v) => DAY_FULL[norm(v)] || v;
/** "Nafees+Shahzaib" -> ['Nafees', 'Shahzaib']; '-' / blank -> []. */
export const splitNames = (v) => String(v ?? '').split(/[+&,]/).map((x) => x.trim().replace(/\s+/g, ' ')).filter((x) => x && x !== '-');
export function parseOldWorkbook(getCell, maxRow, has, sheetNames = ['Sort_List']) {
  const found = findTaskSheet(getCell, maxRow, sheetNames);
  if (!found) throw new Error('No task sheet found: the file needs a sheet with the headers "To-Do" and "1st".');
  const { sheet, headerRow, cols } = found;
  const tasks = [], names = new Map();
  const canon = (n) => { const k = norm(n); if (!names.has(k)) names.set(k, n); return names.get(k); };   // "azher" = "Azher"
  for (let r = headerRow + 1; r <= maxRow(sheet); r++) {
    const c = (f) => (cols[f] ? getCell(sheet, r, cols[f]) : undefined);
    const checklist = cellText(c('checklist'));
    if (!checklist) continue;
    const time = (f) => { const x = c(f); if (!x || x.v == null || x.v === '') return ''; return x.t === 'n' ? serialToTime(x.v) : cellText(x); };
    const link = (x) => (x && x.l && x.l.Target) || '';
    const urlOf = (f) => { const v = cellText(c(f)); return /^https?:\/\//i.test(v) ? v : link(c(f)); };
    let sopName = cellText(c('sop')); let sopUrl = link(c('sop')) || urlOf('sop_link');
    if (/^https?:/i.test(sopName)) { if (!sopUrl) sopUrl = sopName; sopName = 'SOP'; }
    const u1 = cellText(c('user')).replace(/\s+/g, ' ');
    const user = !u1 || u1 === '-' ? 'Unassigned' : canon(u1);   // names kept exactly as in the sheet ("Nafees+Shahzaib" = one login)
    const backup = (f) => { const v = cellText(c(f)).replace(/\s+/g, ' '); return v === '-' ? '' : (names.get(norm(v)) || v); };
    const base = { depart: cellText(c('depart')), task: cellText(c('task')), checklist, checklist_url: urlOf('checklist_link') || link(c('checklist')),
      detail: cellText(c('detail')), user2: backup('user2'), user3: backup('user3'), audit_type: cellText(c('audit_type')), recurrence: cellText(c('recurrence')),
      target: fixTarget(cellText(c('target'))), target_month: cellText(c('target_month')), company: cellText(c('company')), branch: cellText(c('branch')),
      start_time: time('start_time'), end_time: time('end_time'), sop_name: sopName, sop_url: sopUrl,
      remarks: cellText(c('remarks')), ordered_by: cellText(c('ordered_by')),
      hidden: ['y', 'yes', 'true', '1'].includes(norm(cellText(c('hide')))), sort_order: r, created_at: '', created_by: 'import' };
    if (!base.branch) base.branch = base.company;

    tasks.push({ ...base, user, user_lc: norm(user) });
  }
  const users = [...new Set(tasks.map((t) => t.user))];
  return { tasks, records: [], users, lastDate: '', sheet };
}

// Dropdown values — same lists as the old sheet's "Listings" tab, plus whatever is already used in tasks.
export const SHEET_LISTS = {
  depart: ['Accounts', 'Admin', 'Audit', 'Cafe', 'GST&IncomTax', 'GST&IncomTax_PTM', 'HR', 'INV-WH', 'IT', 'MiniStore', 'MIS', 'Online&Marketing', 'QA', 'Retail'],
  sub_depart: ['Accounts', 'Admin', 'Audit', 'Cafe', 'Cashier', 'Delivery', 'HR', 'Inventory', 'IT', 'Marketing', 'MIS', 'Modiano', 'Officer_01', 'QA', 'R&R', 'RCG', 'Retail', 'Security', 'Warehouse'],
  audit_type: ['Triggered', 'Daily', 'Weekly', 'Fortnightly', 'Monthly', 'Yearly'],
  recurrence: ['Triggered', 'Daily', 'Weekly', 'Fortnightly', 'Monthly', 'Quarterly', 'Seasonal', 'Yearly'],
  company: ['RC', 'RCG', 'Modiano', 'Aero'],
  branch: ['RC', 'RCG', 'Zioso', 'Modiano', 'Aero'],
  days: ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
  dates: Array.from({ length: 31 }, (_, i) => String(i + 1)),
  months: Array.from({ length: 12 }, (_, i) => String(i + 1)),
};
const uniqSorted = (a) => [...new Set(a.filter(Boolean))].sort((x, y) => String(x).toLowerCase().localeCompare(String(y).toLowerCase()));

/** Keep SOP / check-list links that a newer file lost (match by SOP name, then by department + check list). */
export function carryLinks(newTasks, oldTasks) {
  const sop = new Map(), cl = new Map();
  for (const t of oldTasks) {
    if (t.sop_url && t.sop_name) sop.set(norm(t.sop_name), t.sop_url);
    if (t.checklist_url) cl.set(norm(t.depart) + '|' + norm(t.checklist), t.checklist_url);
  }
  const sopByCl = new Map();   // department + check list -> the SOP already linked in the portal
  for (const t of oldTasks) {
    const k = norm(t.depart) + '|' + norm(t.checklist);
    if (t.sop_url && !sopByCl.has(k)) sopByCl.set(k, { sop_name: t.sop_name || '', sop_url: t.sop_url });
  }
  let n = 0;
  for (const t of newTasks) {
    if (!t.sop_url && t.sop_name && sop.has(norm(t.sop_name))) { t.sop_url = sop.get(norm(t.sop_name)); n++; }
    const ck = norm(t.depart) + '|' + norm(t.checklist);
    if (!t.sop_url && !t.sop_name && sopByCl.has(ck)) { Object.assign(t, sopByCl.get(ck)); n++; }
    const k = norm(t.depart) + '|' + norm(t.checklist);
    if (!t.checklist_url && cl.has(k)) { t.checklist_url = cl.get(k); n++; }
  }
  return n;
}

export function listings(tasks, userNames = []) {
  const col = (k) => tasks.map((t) => t[k]).filter(Boolean);
  return {
    depart: uniqSorted([...SHEET_LISTS.depart, ...col('depart')]),
    sub_depart: uniqSorted([...SHEET_LISTS.sub_depart, ...col('task')]),
    checklist: uniqSorted(col('checklist')),
    task: uniqSorted(col('task')),
    audit_type: uniqSorted([...SHEET_LISTS.audit_type, ...col('audit_type')]),
    company: uniqSorted([...SHEET_LISTS.company, ...col('company')]),
    branch: uniqSorted([...SHEET_LISTS.branch, ...col('branch')]),
    user: uniqSorted([...col('user'), ...userNames]),
    recurrence: [...new Set([...SHEET_LISTS.recurrence, ...col('recurrence')])],
    target: ['Daily', 'Triggered', ...SHEET_LISTS.days, ...SHEET_LISTS.dates],
  };
}

/** Target Day / Date choices that make sense for a Recurrence (column M depends on column L). */
export function targetsFor(recurrence) {
  const r = norm(recurrence);
  if (r === 'daily') return ['Daily'];
  if (r === 'weekly') return [...SHEET_LISTS.days, 'Daily'];
  if (r === 'trigger' || r === 'triggered') return ['Triggered', 'Daily'];
  if (r === 'monthly' || r.startsWith('forn') || r.startsWith('fort')) return [...SHEET_LISTS.dates, 'Daily'];
  if (needsMonth(r)) return SHEET_LISTS.dates;
  return ['Daily', 'Triggered', ...SHEET_LISTS.days, ...SHEET_LISTS.dates];
}
export const needsMonth = (recurrence) => ['quarterly', 'twice a year', 'yearly', 'seasonal'].includes(norm(recurrence));
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** 7, "7", "Jul", "July" -> 7 (0 when unknown). */
export function monthNum(v) {
  const t = norm(v);
  if (/^\d{1,2}$/.test(t)) return Number(t);
  const i = MONTHS.indexOf(t.slice(0, 3));
  return i >= 0 ? i + 1 : 0;
}

/** Next dates (yyyy-mm-dd) on which a task will be "Y", looking ahead `days` days. */
export function nextDueDates(t, fromKey, opts, count = 5, days = 400) {
  const out = [];
  for (let i = 0, d = fromKey; i < days && out.length < count; i++, d = addDays(d, 1)) if (isScheduled(t, d, opts)) out.push(d);
  return out;
}

// ---------- task change log ----------
export const TASK_LABELS = {
  depart: 'Depart', checklist: 'To-Do', checklist_url: 'Check List link', detail: 'Detail', task: 'Sub-Depart', user: 'User (1st)', user2: '2nd', user3: '3rd',
  audit_type: 'Triggered / Daily', recurrence: 'Recurrence', target: 'Target Day / Date', target_month: 'Target Month',
  start_time: 'Start Time', end_time: 'End Time', company: 'Company', branch: 'Branch', sop_name: 'SOP name', sop_url: 'SOP link',
  ordered_by: 'Ordered By', remarks: 'Remarks', hidden: 'Hidden',
};
/** Field-by-field difference between a task before and after a change: [{field, label, from, to}]. */
export function taskDiff(before = {}, after = {}) {
  const keys = [...new Set([...TASK_FIELDS, 'hidden'])];
  const show = (k, v) => (k === 'hidden' ? (v ? 'Yes' : 'No') : String(v ?? '').trim());
  return keys.filter((k) => k in after).map((k) => ({ field: k, label: TASK_LABELS[k] || k, from: show(k, before[k]), to: show(k, after[k]) }))
    .filter((d) => d.from !== d.to);
}

// ---------- audit issues (observations raised by the auditor, cleared by the department) ----------
export const ISSUE_TYPES = ['Minor', 'Major'];
export const ISSUE_STATUSES = ['Open', 'Reopened', 'Done', 'Verified'];
export const ISSUE_PENDING = ['Open', 'Reopened'];
export function daysBetween(a, b) {
  if (!a || !b) return 0;
  const p = parseKey(a.slice(0, 10)), q = parseKey(b.slice(0, 10));
  return Math.round((Date.UTC(q.y, q.m - 1, q.d) - Date.UTC(p.y, p.m - 1, p.d)) / 86400000);
}
/** Ages of an issue on day `today`. */
export function issueAge(i, today) {
  const raised = i.created_date || '';
  const cleared = i.status === 'Done' || i.status === 'Verified' ? (i.done_date || '') : '';
  const pending = ISSUE_PENDING.includes(i.status);
  const age = { raised, cleared, verified: i.status === 'Verified' ? (i.verified_date || '') : '',
    days_open: daysBetween(raised, cleared || today),            // raised -> cleared by department (or today)
    days_to_verify: i.status === 'Verified' ? daysBetween(raised, i.verified_date) : null,
    overdue_days: 0, late: false, pending };
  if (i.due_date) {
    if (pending && today > i.due_date) age.overdue_days = daysBetween(i.due_date, today);
    if (cleared && cleared > i.due_date) { age.late = true; age.overdue_days = daysBetween(i.due_date, cleared); }
  }
  return age;
}
const ISSUE_KEY = {
  department: (i) => i.department, company: (i) => i.company, type: (i) => i.type, status: (i) => i.status,
  raised_by: (i) => i.created_by, branch: (i) => i.branch || '(no branch)', month: (i) => String(i.created_date || '').slice(0, 7),
  date: (i) => i.created_date,
};
export const ISSUE_GROUP_BY = [['department', 'Department'], ['company', 'Organization'], ['type', 'Issue Type'], ['status', 'Status'],
  ['raised_by', 'Raised by (Auditor)'], ['branch', 'Branch'], ['month', 'Month'], ['date', 'Date']];
export function filterIssues(list, f, today) {
  return list.filter((i) => {
    if (f.start && i.created_date < f.start) return false;
    if (f.end && i.created_date > f.end) return false;
    for (const k of ['company', 'department', 'type', 'branch']) if (f[k] && norm(i[k]) !== norm(f[k])) return false;
    if (f.raised_by && norm(i.created_by) !== norm(f.raised_by)) return false;
    if (f.status === 'Pending' ? !ISSUE_PENDING.includes(i.status) : (f.status && i.status !== f.status)) return false;
    if (f.overdue === '1' && !issueAge(i, today).overdue_days) return false;
    if (f.q && !norm([i.no, i.detail, i.recommendation, i.dept_remarks, i.verify_remarks].join(' ')).includes(norm(f.q))) return false;
    return true;
  });
}
/** Summary rows grouped by f.group_by (+ optional f.sub_group). */
export function issueReport(list, f, today) {
  const by = ISSUE_KEY[f.group_by] ? f.group_by : 'department';
  const sub = ISSUE_KEY[f.sub_group] && f.sub_group !== by ? f.sub_group : '';
  const items = filterIssues(list, f, today);
  const blank = (key, s = '') => ({ key, sub: s, total: 0, major: 0, minor: 0, pending: 0, done: 0, verified: 0, overdue: 0,
    no_due: 0, cleared: 0, on_time: 0, days_sum: 0 });
  const add = (g, i) => {
    const a = issueAge(i, today);
    g.total++; if (i.type === 'Major') g.major++; else g.minor++;
    if (a.pending) g.pending++; if (i.status === 'Done') g.done++; if (i.status === 'Verified') g.verified++;
    if (a.overdue_days && a.pending) g.overdue++;
    if (a.pending && !i.due_date) g.no_due++;
    if (a.cleared) { g.cleared++; g.days_sum += a.days_open; if (!a.late) g.on_time++; }
  };
  const fin = (g) => ({ ...g, avg_days: g.cleared ? round1(g.days_sum / g.cleared) : 0,
    on_time_pct: g.cleared ? round1(g.on_time * 100 / g.cleared) : 0, close_pct: g.total ? round1(g.verified * 100 / g.total) : 0 });
  const agg = new Map(), subs = new Map(), tot = blank('Total');
  for (const i of items) {
    const k = ISSUE_KEY[by](i) || '(blank)';
    if (!agg.has(k)) agg.set(k, blank(k));
    add(agg.get(k), i); add(tot, i);
    if (sub) { const sk = ISSUE_KEY[sub](i) || '(blank)'; const id = k + '\u0000' + sk; if (!subs.has(id)) subs.set(id, blank(k, sk)); add(subs.get(id), i); }
  }
  const timeLike = (k) => k === 'date' || k === 'month';
  const sorter = (k, fld) => (timeLike(k) ? ((a, b) => (a[fld] < b[fld] ? -1 : 1)) : ((a, b) => b.pending - a.pending || b.total - a.total));
  const rows = [...agg.values()].map(fin).sort(sorter(by, 'key'));
  if (sub) { const all = [...subs.values()].map(fin); rows.forEach((g) => { g.children = all.filter((c) => c.key === g.key).sort(sorter(sub, 'sub')); }); }
  return { rows, totals: fin(tot), items, group_by: by, sub_group: sub };
}

// ---------- roles: which pages a login can open ----------
export const PAGES = [['tasks', 'Tasks'], ['delayed', 'Delayed'], ['report', 'Reporting'], ['eff', 'Company / Branch Report'], ['monthly', 'Performance & Fine'],
  ['admin', 'Task Manager'], ['users', 'Users'], ['settings', 'Settings']];
/** Pages each base type is technically allowed to use (the database rules follow the base type). */
export const BASE_PAGES = {
  Admin: PAGES.map(([k]) => k),
  Officer: ['tasks', 'delayed', 'report', 'eff', 'monthly'],
  Head: ['tasks', 'delayed', 'report', 'eff', 'monthly'],
};
export const BASE_LABEL = { Admin: 'Admin (everything)', Officer: 'Officer (own tasks and own reports)', Head: 'Department Head (own tasks + reports of the whole department)' };
export const DEFAULT_ROLES = [
  { name: 'Admin', base: 'Admin', pages: BASE_PAGES.Admin, builtin: true },
  { name: 'Officer', base: 'Officer', pages: BASE_PAGES.Officer, builtin: true },
  { name: 'Department Head', base: 'Head', pages: BASE_PAGES.Head, builtin: true },
];
const DEFAULT_ROLE_OF = { Admin: 'Admin', Officer: 'Officer', Head: 'Department Head' };
export function rolesWithDefaults(list = []) {
  const out = DEFAULT_ROLES.map((r) => ({ ...r }));
  for (const r of list || []) {
    if (!r || !r.name || !BASE_PAGES[r.base]) continue;
    const pages = (r.pages || []).filter((p) => BASE_PAGES[r.base].includes(p));
    const i = out.findIndex((x) => norm(x.name) === norm(r.name));
    if (i >= 0) { if (out[i].base !== 'Admin') out[i].pages = pages; } else out.push({ name: String(r.name).trim(), base: r.base, pages });
  }
  return out;
}
export const roleNameOf = (prof) => (prof && prof.role_name) || DEFAULT_ROLE_OF[prof && prof.role] || 'Officer';
/** Pages this login may open. Admin always keeps every page so nobody can lock the admin out. */
export function pagesFor(prof, roles) {
  const base = prof && prof.role;
  if (base === 'Admin') return [...BASE_PAGES.Admin];
  const allowed = BASE_PAGES[base] || BASE_PAGES.Officer;
  const r = (roles || []).find((x) => norm(x.name) === norm(roleNameOf(prof)) && x.base === base)
    || (roles || []).find((x) => x.name === DEFAULT_ROLE_OF[base]);
  const pages = (r ? r.pages : allowed).filter((p) => allowed.includes(p));
  return pages.length ? pages : [allowed[0]];
}
export function pageOfPath(path) {
  if (!path || path === 'tasks') return 'tasks';
  if (path.startsWith('admin')) return 'admin';
  return path;
}
