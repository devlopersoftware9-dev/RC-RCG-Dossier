// Playbook Dashboard — browser app (GitHub Pages + Firebase Auth + Firestore, free Spark plan). Built from the Audit Dossier Portal.
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, createUserWithEmailAndPassword as _createUser,
  updatePassword as _updatePassword, EmailAuthProvider, reauthenticateWithCredential,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore, doc, getDoc as _getDoc, getDocs as _getDocs, setDoc as _setDoc, updateDoc as _updateDoc, deleteDoc as _deleteDoc, collection, query, where,
  writeBatch as _writeBatch, addDoc as _addDoc, onSnapshot, orderBy, limit, runTransaction as _runTransaction, arrayUnion,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import * as L from './logic.js?v=7';
import { firebaseConfig, EMAIL_DOMAIN } from './firebase-config.js?v=7';

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);

// ------------------------------------------------------------------ button feedback while saving
// The button that was pressed shows "Saving…" and is locked until every database write it started has finished,
// then shows "✔ Saved" (or "✖ Not saved") for a moment and becomes active again — no double clicks.
const BUSY = { n: 0, btn: null, at: 0, active: null, err: false, timer: null };
const NO_BUSY = '#askModal button, [data-bs-dismiss], .btn-close, #btnTheme, #btnLogout, .link-btn, .iss-open, .ev-view, [data-df], .no-busy';
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) { if (!ev.target.closest('#askModal, input[type="file"]')) BUSY.btn = null; return; }
  if (b.matches(NO_BUSY) || b.closest('#askModal')) return;
  BUSY.btn = b; BUSY.at = Date.now();
}, true);
document.addEventListener('submit', (ev) => { if (ev.submitter && ev.submitter.tagName === 'BUTTON') { BUSY.btn = ev.submitter; BUSY.at = Date.now(); } }, true);
function opStart(isWrite) {
  BUSY.n++; clearTimeout(BUSY.timer);
  if (isWrite && !BUSY.active && BUSY.btn && BUSY.btn.isConnected && Date.now() - BUSY.at < 120000) {
    const b = BUSY.btn;
    BUSY.btn = null; BUSY.err = false;
    BUSY.active = { b, html: b.innerHTML, dis: b.disabled };
    b.style.minWidth = b.offsetWidth + 'px';
    b.disabled = true;
    b.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving…';
  }
}
function opEnd(failed) {
  BUSY.n = Math.max(0, BUSY.n - 1);
  if (failed) BUSY.err = true;
  if (BUSY.n || !BUSY.active) return;
  clearTimeout(BUSY.timer);
  BUSY.timer = setTimeout(() => { if (BUSY.n || !BUSY.active) return; const a = BUSY.active; BUSY.active = null; finishBtn(a, BUSY.err); }, 700);
}
function finishBtn(a, err) {
  const label = a.html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  if (!a.b.isConnected) { if (!err) toast(`✔ Saved — ${label}`); return; }
  a.b.innerHTML = err ? '✖ Not saved' : '✔ Saved';
  a.b.classList.add(err ? 'btn-flash-bad' : 'btn-flash-ok');
  setTimeout(() => {
    if (!a.b.isConnected) return;
    a.b.innerHTML = a.html; a.b.disabled = a.dis; a.b.style.minWidth = '';
    a.b.classList.remove('btn-flash-ok', 'btn-flash-bad');
  }, 1500);
}
const track = (fn, isWrite = true) => async (...args) => {
  opStart(isWrite); let bad = false;
  try { return await fn(...args); } catch (e) { bad = true; throw e; } finally { opEnd(bad); }
};
const setDoc = track(_setDoc), updateDoc = track(_updateDoc), addDoc = track(_addDoc), deleteDoc = track(_deleteDoc);
const runTransaction = track(_runTransaction), createUserWithEmailAndPassword = track(_createUser), updatePassword = track(_updatePassword);
const getDoc = track(_getDoc, false), getDocs = track(_getDocs, false);
const writeBatch = (d) => { const b = _writeBatch(d); b.commit = track(b.commit.bind(b)); return b; };

// ------------------------------------------------------------------ state & helpers
const S = { seq: 0, settingUp: false, prof: null, uid: null, isAdmin: false, isHead: false, isDept: false, isAuditor: false, issues: null, issueUnsub: null, onIssues: null, archive: { files: [], records: [], issues: [], pics: new Map() }, roles: L.rolesWithDefaults([]), pages: [], settings: L.settingsWithDefaults({}), tasks: [], groups: [], users: [], cache: new Map() };
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => Math.round(Number(v) || 0).toLocaleString('en-PK');
const tz = () => L.tzOffset(S.settings);
// Work day closes at DAY_CLOSE_HOUR (default 23 = 11 PM): after that the portal is already on the next day.
const closeShift = () => { const h = Number(S.settings.DAY_CLOSE_HOUR); return h > 0 && h < 24 ? 24 - h : 0; };
const today = () => L.todayKey(tz() + closeShift());
const nowText = () => L.nowText(tz());
const opts = () => L.schedOpts(S.settings);
const slug = (lc) => lc.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'user';
const emailFor = (lc, n = 0) => `${slug(lc)}${n ? '.' + n : ''}@${EMAIL_DOMAIN}`;

function toast(msg, type = 'success') {
  const t = $('toast');
  t.className = 'toast border-0 text-white bg-' + type;
  $('toastBody').textContent = msg;
  bootstrap.Toast.getOrCreateInstance(t, { delay: 2800 }).show();
}
function showModal(title, html) {
  $('detailTitle').textContent = title;
  $('detailBody').innerHTML = html;
  bootstrap.Modal.getOrCreateInstance($('detailModal')).show();
}
/** In-page Yes/No dialog (some browsers, e.g. the one inside the Claude app, block window.confirm). */
function askConfirm(message, okLabel = 'OK') {
  return new Promise((resolve) => {
    let box = $('askModal');
    if (!box) {
      document.body.insertAdjacentHTML('beforeend', `<div class="modal fade" id="askModal" tabindex="-1"><div class="modal-dialog modal-dialog-centered"><div class="modal-content">
        <div class="modal-body" id="askText"></div><div class="modal-footer"><button class="btn btn-secondary btn-sm" data-bs-dismiss="modal">Cancel</button>
        <button class="btn btn-primary btn-sm" id="askOk">OK</button></div></div></div></div>`);
      box = $('askModal');
    }
    $('askText').textContent = message;
    $('askOk').textContent = okLabel;
    const m = bootstrap.Modal.getOrCreateInstance(box);
    let answered = false;
    $('askOk').onclick = () => { answered = true; m.hide(); resolve(true); };
    box.addEventListener('hidden.bs.modal', () => { if (!answered) resolve(false); }, { once: true });
    m.show();
  });
}
function fail(e) { console.error(e); toast(friendly(e), 'danger'); }
function friendly(e) {
  const m = String((e && (e.code || e.message)) || e);
  if (m.includes('invalid-credential') || m.includes('wrong-password') || m.includes('user-not-found')) return 'Invalid username or password.';
  if (m.includes('permission-denied') || m.includes('insufficient permissions')) return 'Permission denied.';
  if (m.includes('failed-precondition') && m.includes('index')) return 'Database index is still being built — try again in a few minutes.';
  if (m.includes('weak-password')) return 'Password must be at least 6 characters.';
  if (m.includes('email-already-in-use')) return 'This username already has a login.';
  if (m.includes('too-many-requests')) return 'Too many attempts — wait a minute and try again.';
  return (e && e.message) || m;
}
function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  return { path: path || 'tasks', q: Object.fromEntries(new URLSearchParams(qs || '')) };
}
const go = (path, q = {}) => { const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v != null)).toString(); location.hash = '#/' + path + (s ? '?' + s : ''); };
const link = (path, q = {}) => { const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v != null)).toString(); return '#/' + path + (s ? '?' + s : ''); };

async function sha1(text) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const recordId = (r) => sha1(L.recordKey(r.date, r.user, r.branch, r.department, r.checklist, r.task_type));

// Excel library (SheetJS). Loaded on first use from the first site that answers, so one blocked or slow
// site (seen on some office networks / Edge) does not break import or export.
const XLSX_URLS = ['https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
  'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  'https://unpkg.com/xlsx@0.18.5/dist/xlsx.full.min.js'];
let xlsxLoading = null;
function ensureXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxLoading) {
    xlsxLoading = (async () => {
      for (const url of XLSX_URLS) {
        try {
          await new Promise((res, rej) => {
            const el = document.createElement('script');
            el.src = url; el.async = true;
            const t = setTimeout(() => { el.remove(); rej(new Error('timeout')); }, 15000);
            el.onload = () => { clearTimeout(t); res(); };
            el.onerror = () => { clearTimeout(t); el.remove(); rej(new Error('failed')); };
            document.head.appendChild(el);
          });
          if (window.XLSX) return window.XLSX;
        } catch (e) { console.warn('Excel library not loaded from', url); }
      }
      xlsxLoading = null;
      throw new Error('The Excel library could not be loaded. Check the internet connection and try again.');
    })();
  }
  return xlsxLoading;
}
async function exportXlsx(name, headers, rows) {
  try { await ensureXLSX(); } catch (e) { return fail(e); }
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!cols'] = headers.map((h, i) => ({ wch: Math.min(60, Math.max(String(h).length, ...rows.slice(0, 500).map((r) => String(r[i] ?? '').length)) + 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Report');
  XLSX.writeFile(wb, name + '.xlsx');
}
async function log(action, detail = '') {
  try { await addDoc(collection(db, 'logs'), { ts: nowText(), user: S.prof?.username || '', action, detail: String(detail).slice(0, 1500) }); } catch (e) { /* ignore */ }
}

// ------------------------------------------------------------------ data
async function loadSettings() {
  const [d, r] = await Promise.all([getDoc(doc(db, 'settings', 'app')), getDoc(doc(db, 'settings', 'roles')).catch(() => null)]);
  S.settings = L.settingsWithDefaults(d.exists() ? d.data().values : {});
  S.roles = L.rolesWithDefaults(r && r.exists() ? r.data().list : []);
  if (S.prof) S.pages = L.pagesFor(S.prof, S.roles);
}
/** Tasks are kept in this browser and re-read from the database only when the admin changed them
 *  (settings/tasks_meta.v changes) — 1 read per page load instead of ~600. changed=true after an admin edit. */
async function loadTasks(changed = false) {
  if (changed && S.isAdmin) await setDoc(doc(db, 'settings', 'tasks_meta'), { v: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), by: S.prof.username, at: nowText() });
  const m = await getDoc(doc(db, 'settings', 'tasks_meta')).catch(() => null);
  let v = m && m.exists() ? m.data().v : '';
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem('pbd_tasks') || 'null'); } catch (e) { cached = null; }
  if (v && cached && cached.v === v && Array.isArray(cached.tasks)) {
    S.tasks = cached.tasks;
  } else {
    const snap = await getDocs(collection(db, 'tasks'));
    S.tasks = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (!v && S.isAdmin) { v = Date.now().toString(36); await setDoc(doc(db, 'settings', 'tasks_meta'), { v, by: S.prof.username, at: nowText() }).catch(() => {}); }
    try { if (v) localStorage.setItem('pbd_tasks', JSON.stringify({ v, tasks: S.tasks })); } catch (e) { /* storage full: just read from the database next time */ }
  }
  S.groups = L.buildGroups(S.tasks);
}
async function loadUsers() {
  const snap = await getDocs(collection(db, 'users'));
  S.users = snap.docs.map((d) => ({ uid: d.id, ...d.data() })).sort((a, b) => (a.role + a.username).localeCompare(b.role + b.username));
}
/** Auditor / admin names once each (old login records left by a password reset are skipped). */
const auditorNames = (activeOnly = false) => (S.isHead ? headNames()
  : [...new Set(S.users.filter((u) => !u.replaced_by && (!activeOnly || u.active)).map((u) => u.username))]);
/** Users a Department Head can look at: everyone with a task in the head's department (and the head). */
const headNames = () => [...new Set([S.prof.username, ...S.tasks.filter((t) => t.dept_lc === S.prof.dept_lc || L.norm(t.depart) === S.prof.dept_lc).map((t) => t.user)])].sort();
/** Pending (delayed) items: admin = all, head = department, officer = own. Equality filters only (no extra index). */
async function fetchDelayed() {
  const cons = [where('pending', '==', true)];
  if (S.isHead) cons.push(where('dept_lc', '==', S.prof.dept_lc || '-'));
  else if (!S.isAdmin) cons.push(where('user_lc', '==', S.prof.username_lc));
  const snap = await getDocs(query(collection(db, 'records'), ...cons));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
const salaries = () => new Map(S.users.map((u) => [u.username_lc, Number(u.salary) || 0]));

/** Records between two dates. Officers only ever read their own. */
async function fetchRecords(start, end, userLc = null, force = false) {
  // Admin: everybody (or one user) · Department Head: the whole department · Officer: only their own
  const head = S.isHead && !userLc;
  const lc = S.isAdmin || S.isHead ? (userLc || null) : S.prof.username_lc;
  const key = `${start}|${end}|${head ? 'dept:' + S.prof.dept_lc : lc || '*'}`;
  if (!force && S.cache.has(key)) return withArchive(S.cache.get(key), start, end, lc);
  const cons = [where('date', '>=', start), where('date', '<=', end)];
  if (head) cons.unshift(where('dept_lc', '==', S.prof.dept_lc || '-'));
  else if (lc) cons.unshift(where('user_lc', '==', lc));
  const snap = await getDocs(query(collection(db, 'records'), ...cons));
  const recs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  S.cache.set(key, recs);
  return withArchive(recs, start, end, lc);
}
/** Records from an opened archive file (admin) are added to the database records of the same dates. */
function withArchive(recs, start, end, lc) {
  if (!S.archive.records.length) return recs;
  const have = new Set(recs.map((r) => r.id));
  const extra = S.archive.records.filter((r) => r.date >= start && r.date <= end && (!lc || r.user_lc === lc) && !have.has(r.id));
  return extra.length ? [...recs, ...extra] : recs;
}
const clearCache = () => S.cache.clear();

// ------------------------------------------------------------------ daily jobs (auto FALSE + monthly snapshot)
// ------------------------------------------------------------------ today's ticks (shared live) -> database at 11 PM
// Like the old Google Sheet: ticks/remarks go to the shared "marks" list at once, so everybody using the same
// login on any computer sees them live. When the day closes (11 PM) every finished day's marks are copied into
// the "records" database in one go and cleared; tasks with no tick become FALSE; open pages reload.
const markKeyOf = (r) => L.recordKey(r.date, r.user, r.branch, r.department, r.checklist, r.task_type);
const marksQuery = (cons) => query(collection(db, 'marks'), ...cons);

async function fetchMarks(date, userLc) {
  const cons = [where('date', '==', date)];
  if (userLc) cons.push(where('user_lc', '==', userLc));
  const snap = await getDocs(marksQuery(cons));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** Copy all marks of finished days (date < today) into records, then delete those marks. */
async function saveMarksToDatabase() {
  const t = today();
  const snap = await getDocs(marksQuery(S.isAdmin ? [where('date', '<', t)] : [where('user_lc', '==', S.prof.username_lc)]));
  const marks = snap.docs.map((d) => ({ ref: d.ref, id: d.id, ...d.data() })).filter((m) => m.date < t);
  let saved = 0, skipped = 0;
  const days = [...new Set(marks.map((m) => m.date))].sort();
  for (const d of days) {
    const list = marks.filter((m) => m.date === d);
    const existing = await fetchRecords(d, d, S.isAdmin ? null : S.prof.username_lc, true);
    const locked = new Set(existing.filter((r) => !S.isAdmin && ['Auto-Closed', 'Admin', 'Delayed', 'Delayed-Done'].includes(r.source)).map((r) => r.id));
    for (let i = 0; i < list.length; i += 200) {
      const b = writeBatch(db);
      for (const m of list.slice(i, i + 200)) {
        const { ref, id, ...rec } = m;
        if (!S.isAdmin && rec.source === 'Admin') continue;   // ticks made by the admin are saved from the admin's login
        if (locked.has(id)) skipped++; else { b.set(doc(db, 'records', id), rec); saved++; }
        b.delete(ref);
      }
      await b.commit();
    }
  }
  if (days.length) { clearCache(); log('DAY_SAVE', `${days.join(',')}: ${saved} saved, ${skipped} skipped`); }
  return { saved, skipped, days: days.length };
}

/** Old version kept ticks in this browser — move any left-overs into the shared marks list once. */
async function migrateLocalDrafts() {
  const k = `pbd_draft_${S.uid}`;
  let dr = null;
  try { dr = JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { dr = null; }
  if (!dr) return;
  for (const recs of Object.values(dr)) {
    for (const r of Object.values(recs || {})) await setDoc(doc(db, 'marks', await recordId(r)), r).catch(() => {});
  }
  localStorage.removeItem(k);
}

/** Close finished days: marks -> records, unmarked -> FALSE, monthly snapshot. Safe to run from many PCs. */
async function closeDay() {
  await migrateLocalDrafts();
  const f = await saveMarksToDatabase();
  const n = await closePendingDays();
  await autoMonthly().catch(() => {});
  return { saved: f.saved, skipped: f.skipped, falses: n };
}

async function closePendingDays() {
  const yest = L.addDays(today(), -1);
  const ts = nowText();
  const people = S.isAdmin ? S.users.filter((u) => u.active && !u.replaced_by) : [{ ...S.prof, uid: S.uid }];
  const due = people.filter((u) => (u.closed_until || '') < yest);
  if (!due.length) return 0;
  let from = due.map((u) => u.closed_until || L.addDays(yest, -1)).sort()[0];
  if (from < L.addDays(yest, -62)) from = L.addDays(yest, -62);
  const start = L.addDays(from, 1);
  const recs = await fetchRecords(start, yest, S.isAdmin ? null : S.prof.username_lc, true);
  const out = [];
  for (let d = start; d <= yest; d = L.addDays(d, 1)) {
    const users = new Set(due.filter((u) => (u.closed_until || '') < d).map((u) => u.username_lc));
    if (!users.size) continue;
    out.push(...L.missingForDay(S.groups, recs.filter((r) => r.date === d), d, opts(), users, ts));
  }
  for (let i = 0; i < out.length; i += 400) {
    const b = writeBatch(db);
    for (const r of out.slice(i, i + 400)) b.set(doc(db, 'records', await recordId(r)), r);
    await b.commit();
  }
  for (const u of due) await updateDoc(doc(db, 'users', u.uid), { closed_until: yest });
  if (!S.isAdmin) S.prof.closed_until = yest; else due.forEach((u) => { u.closed_until = yest; });
  clearCache();
  return out.length;
}
async function autoMonthly() {
  if (!S.isAdmin) return;
  const t = today();
  const prev = L.addDays(t.slice(0, 8) + '01', -1).slice(0, 7);
  const ex = await getDoc(doc(db, 'monthly', prev));
  if (ex.exists()) return;
  const { start, end } = L.monthBounds(prev);
  const recs = await fetchRecords(start, end, null);
  if (recs.length) await saveMonthly(prev, recs);
}
async function saveMonthly(ym, recs) {
  const m = L.monthly(recs, ym, S.settings, salaries(), null, today());
  await setDoc(doc(db, 'monthly', ym), {
    month: ym, generated_at: nowText(),
    rows: m.rows.map((u) => ({ user: u.key, total: u.total, on_time: u.on_time, late: u.late, late_days: u.late_days, pending: u.pending,
      daily_done: u.daily_done, daily_missed: u.daily_missed, pct: u.pct, grade: u.grade, salary: u.salary, deduct_pct: u.deduct_pct, pct_fine: u.pct_fine, task_fine: u.task_fine, fine: u.fine })),
  });
  return m.rows.length;
}

// ------------------------------------------------------------------ layout
const homePath = () => { const p = S.pages[0] || 'tasks'; return p === 'admin' ? 'admin/tasks' : p; };
/** Logged-in user's department(s) and company(ies): Head = own department; Officer = from their tasks. */
function whoInfo() {
  if (S.isAdmin) return '';
  const mine = (S.tasks || []).filter((t) => L.norm(t.user) === S.prof.username_lc);
  const uniq = (a) => [...new Set(a.filter(Boolean))].sort().join(', ');
  const dept = S.isHead ? (S.prof.department || '') : uniq(mine.map((t) => t.depart));
  const co = uniq([S.prof.company, ...mine.map((t) => t.company)]);
  return [S.isHead ? 'Head' : 'Officer', dept && 'Dept: ' + dept, co && 'Company: ' + co].filter(Boolean).join(' · ');
}
function shell(active, inner) {
  const tab = (id, label, path) => `<li class="nav-item"><a class="nav-link ${active === id ? 'active' : ''}" href="#/${path}">${label}</a></li>`;
  return `<div class="container-fluid py-2">
    <div class="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-2">
      <a href="#/${homePath()}" class="app-title text-dark text-decoration-none">${esc(S.settings.APP_TITLE)}</a>
      <div class="d-flex align-items-center gap-2">
        <span class="muted small">${today()} · ${L.dayName(today())}</span>
        <span class="badge bg-success py-2 who-badge" title="${esc(whoInfo())}">👤 ${esc(S.prof.username)}${S.isAdmin ? ' · Admin' : ''}${whoInfo() ? ` <span class="fw-normal">· ${esc(whoInfo())}</span>` : ''}</span>
        <button class="btn btn-sm btn-outline-secondary" id="btnTheme" title="Light / Dark">${document.documentElement.dataset.bsTheme === 'dark' ? '☀️' : '🌙'}</button>
        <a class="btn btn-sm btn-outline-secondary" href="#/password">Password</a>
        <button class="btn btn-sm btn-outline-danger" id="btnLogout">Logout</button>
      </div>
    </div>
    <ul class="nav nav-tabs mb-2">
      ${L.PAGES.filter(([k]) => S.pages.includes(k)).map(([k, label]) => tab(k, k === 'delayed' ? 'Delayed <span class="badge rounded-pill bg-danger d-none" id="delayBadge"></span>' : esc(label), k === 'admin' ? 'admin/tasks' : k)).join('')}
    </ul>
    ${S.isAdmin && ['report', 'eff', 'monthly'].includes(active) ? archiveBar() : ''}
    <div id="main">${inner}</div></div>`;
}
function archiveBar() {
  const a = S.archive;
  const range = a.files.length ? `${a.files.map((f) => `${esc(f.from || '…')} → ${esc(f.cutoff)}`).join(', ')}` : '';
  return `<div class="archive-bar mb-2">🗄 <b>Archive:</b> ${a.files.length ? `<span class="badge bg-info text-dark">${a.files.length} file(s) open</span> ${range} · ${a.records.length} records, ${a.issues.length} issues — included in these reports` : '<span class="muted">none open — reports show only the live database</span>'}
    <button type="button" class="btn btn-sm btn-outline-info py-0 ms-2 no-busy" id="arcOpen">📂 Open archive file</button>${a.files.length ? '<button type="button" class="btn btn-sm btn-outline-secondary py-0 ms-1 no-busy" id="arcClose">Close archive</button>' : ''}
    <input type="file" accept=".json,application/json" class="d-none" id="arcIn" multiple></div>`;
}
const fakeDoc = (data) => ({ exists: () => true, data: () => data });
async function openArchiveFiles(files) {
  let added = 0;
  for (const f of files) {
    const j = JSON.parse(await f.text());
    if (j.app !== 'playbook-dashboard-archive') throw new Error(`${f.name} is not a Playbook Dashboard archive file.`);
    if (S.archive.files.some((x) => x.created_at === j.created_at && x.cutoff === j.cutoff)) continue;
    const haveR = new Set(S.archive.records.map((r) => r.id)), haveI = new Set(S.archive.issues.map((r) => r.id));
    (j.records || []).forEach((r) => { if (!haveR.has(r.id)) S.archive.records.push({ ...r, archived: true, source: r.source }); });
    (j.issues || []).forEach((i) => { if (!haveI.has(i.id)) S.archive.issues.push({ ...i, archived: true }); });
    (j.evidence || []).forEach((x) => S.archive.pics.set(x.id, x));
    S.archive.files.push({ name: f.name, cutoff: j.cutoff, from: j.from, created_at: j.created_at });
    added++;
  }
  mergeIssues();
  return added;
}
function mount(active, inner) {
  S.seq++;
  S.onIssues = null;
  if (S.unsub) { S.unsub(); S.unsub = null; }
  $('app').innerHTML = shell(active, inner);
  updateDelayBadge();
  if ($('arcOpen')) {
    $('arcOpen').onclick = () => $('arcIn').click();
    $('arcIn').onchange = async (ev) => {
      const files = [...ev.target.files]; ev.target.value = '';
      if (!files.length) return;
      try { toast('Opening archive…', 'info'); const n = await openArchiveFiles(files); toast(n ? `${n} archive file(s) opened — reports now include them` : 'That archive is already open'); route(); } catch (e) { fail(e); }
    };
    if ($('arcClose')) $('arcClose').onclick = () => { S.archive = { files: [], records: [], issues: [], pics: new Map() }; mergeIssues(); toast('Archive closed'); route(); };
  }
  $('btnLogout').onclick = () => { if (S.unsub) { S.unsub(); S.unsub = null; } stopIssueWatch(); signOut(auth); };
  $('btnTheme').onclick = () => {
    const next = document.documentElement.dataset.bsTheme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.bsTheme = next;
    try { localStorage.setItem('pbd_theme', next); } catch (e) { /* ignore */ }
    $('btnTheme').textContent = next === 'dark' ? '☀️' : '🌙';
  };
}
const loading = '<div class="text-center p-4 muted"><div class="spinner-border spinner-border-sm"></div> Loading…</div>';
function pctBar(p) {
  const c = p >= 85 ? '#198754' : p >= 70 ? '#0d6efd' : p >= 50 ? '#fd7e14' : '#dc3545';
  return `<div class="d-flex align-items-center gap-2"><div class="pct-bar"><div style="width:${Math.min(100, p)}%;background:${c}"></div></div><b style="color:${c}">${p}%</b></div>`;
}
const opt = (list, val, all) => (all ? `<option value="">${esc(all)}</option>` : '') + list.map((x) => `<option ${x === val ? 'selected' : ''}>${esc(x)}</option>`).join('');
const myTasksFilter = (lc) => (g) => !lc || L.norm(g.user) === lc;
function filterOptions() {
  const gs = S.isAdmin ? S.tasks : S.isHead ? S.tasks.filter((t) => L.norm(t.depart) === S.prof.dept_lc || t.user_lc === S.prof.username_lc)
    : S.tasks.filter((t) => t.user_lc === S.prof.username_lc);
  const col = (k) => [...new Set(gs.map((t) => t[k]).filter(Boolean))].sort();
  const companies = [...new Set([...L.SHEET_LISTS.company, ...col('company')])];
  return { users: S.isAdmin || S.isHead ? auditorNames() : [S.prof.username], departments: col('depart'), branches: col('branch'), task_types: col('task'),
    companies: S.isAdmin ? companies : col('company'), recurrences: col('recurrence') };
}
function readForm(form) {
  const o = {};
  form.querySelectorAll('[name]').forEach((el) => {
    if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; else if (!(el.name in o)) o[el.name] = ''; return; }
    if (el.type === 'checkbox') { o[el.name] = el.hasAttribute('value') ? (el.checked ? el.value : '') : el.checked; return; }
    o[el.name] = el.value;
  });
  return o;
}

// ------------------------------------------------------------------ public screens
async function renderLogin(msg = '') {
  const setup = await getDoc(doc(db, 'meta', 'setup')).catch(() => null);
  if (setup && !setup.exists()) return renderSetup();
  $('app').innerHTML = `<div class="login-box panel p-4">
    <h4 class="mb-1">Playbook Dashboard</h4><div class="muted mb-3">Sign in with your username</div>
    ${msg ? `<div class="alert alert-danger py-2">${esc(msg)}</div>` : ''}
    <form id="lf"><input name="u" class="form-control mb-2" placeholder="Username" autocomplete="username" required autofocus>
    <input name="p" type="password" class="form-control mb-3" placeholder="Password" autocomplete="current-password" required>
    <button class="btn btn-primary w-100" id="lb">Login</button></form></div>`;
  $('lf').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = readForm(ev.target);
    $('lb').disabled = true;
    try {
      const m = await getDoc(doc(db, 'usernames', L.norm(f.u)));
      if (!m.exists()) throw new Error('auth/invalid-credential');
      await signInWithEmailAndPassword(auth, m.data().email, f.p);
    } catch (e) { renderLogin(friendly(e)); }
  };
}
function renderSetup() {
  $('app').innerHTML = `<div class="login-box panel p-4" style="max-width:440px">
    <h4>First-time setup</h4><div class="muted mb-3">Create the <b>Admin</b> login for this portal. This page appears only once.</div>
    <form id="sf"><input name="u" class="form-control mb-2" placeholder="Admin username (e.g. admin)" required>
    <input name="p" type="password" class="form-control mb-2" placeholder="Password (min 6)" minlength="6" required>
    <input name="p2" type="password" class="form-control mb-3" placeholder="Repeat password" minlength="6" required>
    <button class="btn btn-primary w-100" id="sb">Create Admin</button><div id="se" class="text-danger small mt-2"></div></form></div>`;
  $('sf').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = readForm(ev.target);
    if (f.p !== f.p2) { $('se').textContent = 'Passwords do not match.'; return; }
    $('sb').disabled = true;
    S.settingUp = true;
    try {
      const lc = L.norm(f.u);
      const cred = await createUserWithEmailAndPassword(auth, emailFor(lc), f.p);
      const uid = cred.user.uid;
      await setDoc(doc(db, 'users', uid), { username: f.u.trim(), username_lc: lc, email: emailFor(lc), role: 'Admin', salary: 0,
        active: true, created_at: nowText(), last_login: '', closed_until: '', must_change: false });
      await setDoc(doc(db, 'usernames', lc), { email: emailFor(lc), uid });
      await setDoc(doc(db, 'meta', 'setup'), { done: true, at: nowText(), by: uid });
      await setDoc(doc(db, 'settings', 'app'), { values: Object.fromEntries(L.DEFAULT_SETTINGS.map(([k, v]) => [k, v])) });
      S.settingUp = false;
      location.hash = '#/settings';
      boot(cred.user);
    } catch (e) { S.settingUp = false; $('se').textContent = friendly(e); $('sb').disabled = false; }
  };
}

// ------------------------------------------------------------------ evidence pictures
// Firebase Storage is not free any more, so pictures are shrunk (max 1280 px, JPEG) and kept in Firestore.
const compressImage = track(compressImage0, false);
async function compressImage0(file, maxSide = 1280) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('This file is not a picture.')); i.src = url; });
    let side = maxSide, data = '', w = 0, h = 0;
    for (let tries = 0; tries < 4; tries++) {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      w = Math.round(img.naturalWidth * k); h = Math.round(img.naturalHeight * k);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      for (let q = 0.7; q >= 0.35; q -= 0.1) { data = c.toDataURL('image/jpeg', q); if (data.length < 450000) break; }
      if (data.length < 450000) break;
      side = Math.round(side * 0.75);
    }
    return { data, w, h };
  } finally { URL.revokeObjectURL(url); }
}
async function showEvidence(ids, title) {
  if (!ids.length) return;
  showModal(`Evidence — ${title}`, loading);
  const docs = await Promise.all(ids.map((id) => (S.archive.pics.has(id) ? Promise.resolve(fakeDoc(S.archive.pics.get(id))) : getDoc(doc(db, 'evidence', id)).catch(() => null))));
  $('detailBody').innerHTML = docs.filter((d) => d && d.exists()).map((d) => {
    const x = d.data();
    return `<figure class="mb-3"><img src="${x.data}" class="img-fluid rounded border" alt="evidence"><figcaption class="small muted mt-1">${esc(x.ts)} · by ${esc(x.by)}</figcaption></figure>`;
  }).join('') || '<div class="muted">Picture not found.</div>';
}

// ------------------------------------------------------------------ tasks portal
async function renderTasks(q) {
  mount('tasks', loading);
  const my = S.seq;
  const tab = q.tab || 'today', val = q.v || '';
  const viewLc = S.isAdmin ? L.norm(q.user || '') : S.prof.username_lc;
  const t = today();
  const [dbToday, marks] = await Promise.all([fetchRecords(t, t, viewLc || null, true), fetchMarks(t, viewLc || null)]);
  const mk = new Map(marks.map((r) => [markKeyOf(r), r]));
  const recsToday = [...dbToday.filter((r) => !mk.has(markKeyOf(r))), ...mk.values()];
  const who = viewLc ? S.groups.find((g) => L.norm(g.user) === viewLc)?.user || q.user || S.prof.username : null;
  let rows = tab === 'today' ? L.todayTasks(S.groups, recsToday, t, opts(), who, true)
    : L.categoryTasks(S.groups, recsToday, t, opts(), tab, val, who);
  if (!who && tab === 'today') rows = L.todayTasks(S.groups, recsToday, t, opts(), null, true);
  const st = L.stats(L.todayTasks(S.groups, recsToday, t, opts(), who));   // trigger tasks are not counted
  let mtd = '–', fine = '–';
  if (viewLc && t.slice(8) !== '01') {
    const recs = await fetchRecords(t.slice(0, 8) + '01', L.addDays(t, -1), viewLc);
    const e = L.efficiency(recs, { start: t.slice(0, 8) + '01', end: L.addDays(t, -1), group_by: 'user' }, S.settings, salaries(), null, t);
    if (e.totals.total) { mtd = e.totals.pct + '%'; fine = e.rows[0] ? money(e.rows[0].fine) : '0'; }
  }
  const delayedList = await fetchDelayed().catch(() => []);
  const myDelayed = viewLc ? delayedList.filter((r) => r.user_lc === viewLc) : delayedList;
  S.delayCount = (S.isAdmin || S.isHead ? delayedList.filter((r) => r.user_lc === S.prof.username_lc) : delayedList).length;
  if (my !== S.seq) return;            // user already moved to another page
  const { depts, branches } = L.tabs(S.groups, S.settings, S.isAdmin ? null : S.prof.username);
  const qs = S.isAdmin && q.user ? { user: q.user } : {};
  const pill = (k, v, label, cls) => `<a class="btn btn-sm ${tab === k && val === v ? 'btn-' + cls + (cls === 'info' ? ' text-white' : '') : 'btn-outline-' + cls}" href="${link('tasks', { tab: k === 'today' ? '' : k, v, ...qs })}">${esc(label)}</a>`;
  const isAll = S.isAdmin && !viewLc;
  const ACT = ['Done (TRUE)', 'Remarks', 'Evidence'];
  const head = tab === 'today'
    ? ['Company', 'Branch', 'Depart', 'Sub-Depart', 'To-Do', 'SOP / Check List', 'Target Day / Date', 'Recurrence', ...(S.isAdmin ? ['User'] : []), ...ACT]
    : ['Depart', 'Sub-Depart', 'To-Do', 'Recurrence', 'Target Day / Date', 'Company', 'Branch', 'SOP / Check List', ...(S.isAdmin ? ['User'] : []), 'Due Today', 'Today'];   // view only: ticks are given in Todays Task
  let body = '';
  rows.forEach((r, i) => {
    if (i === 0 || r.bucket !== rows[i - 1].bucket) {
      const n = rows.filter((x) => x.bucket === r.bucket).length;
      body += r.trigger
        ? `<tr class="grp-row grp-trigger" data-bucket="${esc(r.bucket)}"><td colspan="${head.length}">⚡ Triggered tasks (${n}) — click to collapse / expand · <span class="fw-normal">tick only when it happened; not counted in performance, never FALSE</span></td></tr>`
        : `<tr class="grp-row" data-bucket="${esc(r.bucket)}"><td colspan="${head.length}">📋 ${esc(r.bucket)} tasks (${n}) ↕ <span class="fw-normal">(click to collapse / expand)</span></td></tr>`;
    }
    const cl = `<button type="button" class="link-btn" data-i="${i}">${esc(r.checklist)}</button>`;
    const sop = [r.sop_url ? `<a href="${esc(r.sop_url)}" target="_blank" rel="noopener">📄 ${esc(r.sop_name || 'SOP')}</a>` : esc(r.sop_name),
      r.checklist_url ? `<a href="${esc(r.checklist_url)}" target="_blank" rel="noopener">☑ Check List</a>` : ''].filter(Boolean).join(' · ');
    const td = (label, html, cls = '') => `<td data-label="${label}" class="${cls}">${html}</td>`;
    const nEv = (r.evidence_ids || []).length;
    const mark = td('Done (TRUE)', `<input type="checkbox" class="form-check-input mark-box" ${r.status ? 'checked' : ''} title="${esc(r.marked_at ? 'Ticked ' + r.marked_at + (r.by ? ' by ' + r.by : '') : 'Not ticked yet')}">`, 'text-center td-mark')
      + td('Remarks', `<input class="form-control form-control-sm remarks-in" value="${esc(r.remarks)}" placeholder="Enter remarks…">`)
      + td('Evidence', `<div class="d-flex gap-1 align-items-center"><button type="button" class="btn btn-sm btn-outline-secondary ev-add" title="Take / attach a picture">📷</button>
          <button type="button" class="btn btn-sm btn-outline-info ev-view ${nEv ? '' : 'd-none'}" title="View pictures">🖼 <span class="ev-n">${nEv}</span></button>
          <input type="file" accept="image/*" capture="environment" class="d-none ev-file"></div>`);
    const cls = 'b-' + r.bucket.replace(/[ /]/g, '') + (r.status ? ' row-done' : '') + '';
    body += tab === 'today'
      ? `<tr class="${cls}" data-i="${i}">${td('Company', esc(r.company))}${td('Branch', esc(r.branch))}${td('Depart', esc(r.depart))}${td('Sub-Depart', `<span class="task-badge">${esc(r.task)}</span>`)}${td('To-Do', cl, 'm-title')}${td('SOP / Check List', sop || '<span class="muted">—</span>')}${td('Target', esc(r.target), 'm-hide')}${td('Recurrence', esc(r.recurrence), 'm-hide')}${S.isAdmin ? td('User', esc(r.user)) : ''}${mark}</tr>`
      : `<tr class="${cls}" data-i="${i}">${td('Depart', esc(r.depart))}${td('Sub-Depart', esc(r.task))}${td('To-Do', cl, 'm-title')}${td('Recurrence', esc(r.recurrence))}${td('Target', esc(r.target))}${td('Company', esc(r.company))}${td('Branch', esc(r.branch))}${td('SOP / Check List', sop || '<span class="muted">—</span>')}${S.isAdmin ? td('User', esc(r.user)) : ''}${td('Due Today', r.due_today ? '<span class="badge bg-primary">Y</span>' : '<span class="muted">N</span>')}${td('Today', r.status ? '<span class="badge bg-success">✔ Done</span>' : '<span class="muted">—</span>')}</tr>`;
  });
  const trigRows = tab === 'today' ? rows.filter((x) => x.trigger) : [];
  const trigTxt = () => { const n = trigRows.filter((x) => x.status).length; return trigRows.length ? `⚡ Triggered: ${n} / ${trigRows.length} ticked` : ''; };
  const card = (cls, lbl, v, id = '', sub = '') => `<div class="col-6 col-md-2"><div class="stat-card ${cls}"><div class="lbl">${lbl}</div><div class="val" ${id ? `id="${id}"` : ''}>${v}</div>${sub}</div></div>`;
  const subLine = (id) => (trigRows.length ? `<div class="sub" id="${id}">${trigTxt()}</div>` : '');
  /** Cards update live on every tick (here and from other computers). Triggered ticks are shown apart: they never count in performance. */
  const updCards = () => {
    if (!$('cDone')) return;
    const s2 = L.stats(rows.filter((x) => !x.trigger));
    $('cTotal').textContent = s2.total; $('cDone').textContent = s2.done; $('cPending').textContent = s2.pending; $('cPct').textContent = s2.pct + '%';
    ['cTrigA', 'cTrigB'].forEach((k) => { if ($(k)) $(k).textContent = trigTxt(); });
  };
  $('main').innerHTML = `<div class="row g-2 mb-2">${card('bg-blue', 'Total Tasks (Today)', st.total, 'cTotal', subLine('cTrigA'))}${card('bg-teal', 'Completed', st.done, 'cDone', subLine('cTrigB'))}${card('bg-amber', 'Pending', st.pending, 'cPending')}${card('bg-green', 'Completion Progress', st.pct + '%', 'cPct')}${card('bg-slate', 'This Month Performance', mtd)}<div class="col-6 col-md-2"><a class="text-decoration-none" href="${link('delayed', S.isAdmin && q.user ? { user: q.user } : {})}"><div class="stat-card bg-red"><div class="lbl">Delayed (pending) ↗</div><div class="val">${myDelayed.length}</div></div></a></div></div>
    <div class="night-note mb-2">🔄 Ticks are saved live (<b><span id="pendBox">${marks.length}</span></b> ticked today). At <b>${esc(closeLabel())}</b> the day closes: unticked <b>Daily</b> tasks become FALSE, unticked <b>Weekly / Fortnightly / Monthly / Quarterly / Yearly</b> tasks move to the <b>Delayed</b> tab (with days late) until they are done, and the next day's tasks load. This month's fine: <b>Rs ${fine}</b>.</div>
    <div class="d-flex flex-wrap justify-content-between align-items-start">
      <div class="pill-bar">${pill('today', '', 'Todays Task', 'success')}${pill('all', '', S.isAdmin && !viewLc ? 'Full Dossier' : 'My Full Dossier', 'warning')}${depts.map((d) => pill('dept', d, d, 'primary')).join('')}${branches.map((b) => pill('branch', b, 'Branch: ' + b, 'info')).join('')}</div>
      <div class="d-flex gap-2 mb-2">${S.isAdmin ? `<select id="viewAs" class="form-select form-select-sm" title="View as"><option value="">All users</option>${opt(auditorNames(true), q.user || '')}</select>` : ''}
        <button class="btn btn-sm btn-success text-nowrap" id="btnExp">⬇ Export Excel</button></div>
    </div>
    <div class="panel"><div class="table-wrap">${rows.length ? `<table class="table table-bordered table-striped table-hover table-sm tbl tbl-cards mb-0"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>`
      : `<div class="text-center p-4 muted">${tab === 'today' ? 'No task due today 🎉' : 'No tasks in this tab.'}</div>`}</div></div>${tab !== 'today' ? '<div class="small muted mt-1">👁 View only — tick your tasks in <b>Todays Task</b>.</div>' : ''}`;
  if ($('viewAs')) $('viewAs').onchange = (e) => go('tasks', { tab: tab === 'today' ? '' : tab, v: val, user: e.target.value });
  $('btnExp').onclick = () => exportXlsx(tab === 'today' ? 'Todays_Task_' + t : (tab === 'all' ? 'Full_Dossier' : val) + '_Tasks',
    ['Group', 'Company', 'Branch', 'Depart', 'Sub-Depart', 'To-Do', 'Details', 'Recurrence', 'Target Day / Date', 'SOP Link', 'Check List Link', 'User', 'Status', 'Remarks'],
    rows.map((r) => [r.bucket, r.company, r.branch, r.depart, r.task, r.checklist, r.details.map((d, k) => `${k + 1}. ${d}`).join('\n'), r.recurrence, r.target, r.sop_url, r.checklist_url, r.user, r.status == null ? '' : (r.status ? 'TRUE' : 'FALSE'), r.remarks]));
  const main = $('main');
  main.onclick = (ev) => {
    const b = ev.target.closest('.link-btn');
    if (b) {
      const r = rows[+b.dataset.i];
      showModal(r.checklist, `<div class="small muted mb-2">${esc(`${r.depart} · ${r.task} · ${r.recurrence} (${r.target}) · ${r.company} / ${r.branch} · User: ${r.user}${r.user2 ? ' · 2nd: ' + r.user2 : ''}${r.start_time ? ` · ${r.start_time} – ${r.end_time}` : ''}`)}</div>`
        + (r.details.length ? r.details.map((d, k) => `<div class="detail-item"><b>${k + 1}.</b> ${esc(d)}</div>`).join('') : '<div class="muted">No detail written.</div>')
        + (r.sop_url ? `<div class="mt-2">SOP: <a target="_blank" rel="noopener" href="${esc(r.sop_url)}">${esc(r.sop_name || r.sop_url)}</a></div>` : r.sop_name ? `<div class="mt-2">SOP: ${esc(r.sop_name)}</div>` : '')
        + (r.checklist_url ? `<div class="mt-1"><a target="_blank" rel="noopener" href="${esc(r.checklist_url)}>Open Check List</a></div>` : ''));
      return;
    }
    const grp = ev.target.closest('.grp-row');
    if (grp) main.querySelectorAll('tr.b-' + grp.dataset.bucket.replace(/[ /]/g, '')).forEach((tr) => tr.classList.toggle('d-none'));
  };
  const saveRow = async (tr, r, note) => {
    const box = tr.querySelector('.mark-box'), rem = tr.querySelector('.remarks-in');
    const due = L.isScheduled(r, t, opts());
    const source = !due && L.isPureTrigger(r) ? 'Trigger' : S.isAdmin && L.norm(r.user) !== S.prof.username_lc ? 'Admin' : (due ? 'Portal' : 'Extra');
    const rec = L.makeRecord(r, t, r.user, box.checked, rem.value, source, nowText(), r.evidence_ids || []);
    rec.by = S.prof.username;
    await setDoc(doc(db, 'marks', await recordId(rec)), rec);
    r.status = box.checked; r.remarks = rem.value;
    tr.classList.toggle('row-done', box.checked);
    box.title = 'Ticked ' + rec.timestamp + ' — saved to the database at ' + closeLabel();
    if (note) toast(note + (source === 'Extra' ? ' (not due today)' : source === 'Trigger' ? ' (trigger task — not counted in performance)' : ''), box.checked ? 'success' : 'secondary');
    return rec;
  };
  main.addEventListener('click', async (ev) => {
    const add = ev.target.closest('.ev-add'), view = ev.target.closest('.ev-view');
    if (!add && !view) return;
    const tr = ev.target.closest('tr[data-i]');
    const r = rows[+tr.dataset.i];
    if (add) { tr.querySelector('.ev-file').click(); return; }
    showEvidence(r.evidence_ids || [], r.checklist);
  });
  main.onchange = async (ev) => {
    const tr = ev.target.closest('tr[data-i]');
    if (!tr) return;
    const r = rows[+tr.dataset.i];
    const box = tr.querySelector('.mark-box');
    const fromBox = ev.target === box;
    tr.classList.add('saving');
    try {
      if (ev.target.classList.contains('ev-file')) {
        const file = ev.target.files[0];
        ev.target.value = '';
        if (!file) return;
        if ((r.evidence_ids || []).length >= 5) throw new Error('Maximum 5 pictures per task.');
        toast('Uploading picture…', 'info');
        const img = await compressImage(file);
        const ref = await addDoc(collection(db, 'evidence'), { date: t, user: r.user, user_lc: L.norm(r.user), department: r.depart,
          checklist: r.checklist, task_type: r.task, data: img.data, w: img.w, h: img.h, by: S.prof.username, ts: nowText() });
        r.evidence_ids = [...(r.evidence_ids || []), ref.id];
        await saveRow(tr, r, '📷 Picture attached');
        tr.querySelector('.ev-n').textContent = r.evidence_ids.length;
        tr.querySelector('.ev-view').classList.remove('d-none');
        return;
      }
      await saveRow(tr, r, null);
      toast((box.checked ? '✔ Done' : '✖ Not done') + ` — saved; the day closes at ${closeLabel()}`, box.checked ? 'success' : 'secondary');
      if (tab === 'today') {
        updCards();
      }
      clearCache();
    } catch (e) { if (fromBox) box.checked = !box.checked; fail(e); } finally { tr.classList.remove('saving'); }
  };
  // live: ticks made on other computers appear here within a second
  const cons = [where('date', '==', t)];
  if (viewLc) cons.push(where('user_lc', '==', viewLc));
  S.unsub = onSnapshot(marksQuery(cons), (snap) => {
    if (my !== S.seq) return;
    const live = new Map(snap.docs.map((d) => { const x = d.data(); return [markKeyOf(x), x]; }));
    rows.forEach((r, i) => {
      const m = live.get(L.groupRecordKey(r, t));
      if (!m) return;
      const tr = main.querySelector(`tr[data-i="${i}"]`);
      if (!tr) return;
      const box = tr.querySelector('.mark-box'), rem = tr.querySelector('.remarks-in');
      r.status = !!m.status; r.remarks = m.remarks || '';
      box.checked = r.status;
      if (document.activeElement !== rem) rem.value = r.remarks;
      tr.classList.toggle('row-done', r.status);
      box.title = `Ticked ${m.timestamp}${m.by ? ' by ' + m.by : ''}`;
      r.evidence_ids = m.evidence_ids || [];
      tr.querySelector('.ev-n').textContent = r.evidence_ids.length;
      tr.querySelector('.ev-view').classList.toggle('d-none', !r.evidence_ids.length);
    });
    if ($('pendBox')) $('pendBox').textContent = snap.size;
    if (tab === 'today' && $('cDone')) {
      updCards();
    }
  }, (e) => console.warn('live', e));
}
const closeLabel = () => { const h = Number(S.settings.DAY_CLOSE_HOUR); return h > 0 && h < 24 ? `${h > 12 ? h - 12 : h}:00 ${h >= 12 ? 'PM' : 'AM'}` : '12:00 midnight'; };

// ------------------------------------------------------------------ reports
function filterBar(f, extra = '') {
  const o = filterOptions();
  const sel = (name, label, list, all, cols = 2) => `<div class="col-md-${cols} col-6"><label class="form-label small fw-bold">${label}</label><select name="${name}" class="form-select form-select-sm">${opt(list, f[name], all)}</select></div>`;
  return `<div class="col-md-2 col-6"><label class="form-label small fw-bold">Start Date</label><input type="date" name="start" value="${f.start}" class="form-control form-control-sm"></div>
    <div class="col-md-2 col-6"><label class="form-label small fw-bold">End Date</label><input type="date" name="end" value="${f.end}" class="form-control form-control-sm"></div>
    ${sel('company', 'Company', o.companies, 'All companies')}${sel('branch', 'Branch', o.branches, 'All branches')}
    ${sel('department', 'Department', o.departments, 'All departments')}${sel('task_type', 'Sub-Depart', o.task_types, 'All sub-departs')}
    ${S.isAdmin || S.isHead ? sel('user', 'User', o.users, 'All users') : ''}${sel('recurrence', 'Recurrence', o.recurrences, 'All')}${extra}`;
}
const defF = (q, start) => ({ start: q.start || start || today(), end: q.end || today(), status: q.status || 'ALL', user: q.user || '', company: q.company || '',
  department: q.department || '', branch: q.branch || '', task_type: q.task_type || '', recurrence: q.recurrence || '', checklist: q.checklist || '', source: q.source || '',
  state: q.state || '', group_by: q.group_by || 'company', sub_group: q.sub_group ?? (q.group_by ? '' : 'branch') });
const groupSel = (name, val, list, none) => `<select name="${name}" class="form-select form-select-sm">${none ? `<option value="">${none}</option>` : ''}${list.map(([v, l]) => `<option value="${v}" ${val === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
const stateBadge = (r) => {
  const st = L.recState(r);
  const cls = { on_time: 'bg-success', daily_done: 'bg-success', late: 'bg-warning text-dark', pending: 'bg-danger', missed: 'bg-danger', daily_missed: 'bg-danger' }[st];
  return `<span class="badge ${cls}">${esc(L.STATE_LABEL[st])}</span>`;
};
const recUserLc = (f) => (S.isAdmin ? L.norm(f.user) : null);

async function renderReport(q) {
  const f = defF(q);
  mount('report', `<form id="rf" class="panel"><div class="d-flex justify-content-between align-items-center mb-2"><h5 class="m-0">Reporting (task by task)</h5><button type="button" class="btn btn-success btn-sm" id="btnExp">⬇ Export Excel</button></div>
    <div class="row g-2">${filterBar(f, `<div class="col-md-2 col-6"><label class="form-label small fw-bold">Status</label><select name="state" class="form-select form-select-sm">
      <option value="">All</option>${Object.entries(L.STATE_LABEL).map(([v, l]) => `<option value="${v}" ${f.state === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="col-md-2 col-6"><label class="form-label small fw-bold">To-Do contains</label><input name="checklist" value="${esc(f.checklist)}" class="form-control form-control-sm"></div>`)}</div>
    <button class="btn btn-primary w-100 mt-2 btn-sm">Generate Report</button></form><div class="panel" id="out">${q.start ? loading : '<div class="muted p-3">Choose filters and press Generate Report.</div>'}</div>`);
  $('rf').onsubmit = (ev) => { ev.preventDefault(); go('report', readForm(ev.target)); };
  let rows = [];
  const t = today();
  $('btnExp').onclick = () => exportXlsx(`Report_${f.start}_to_${f.end}`, ['Due Date', 'User', 'Company', 'Branch', 'Department', 'Sub-Depart', 'To-Do', 'Recurrence', 'Status', 'Done Date', 'Days Late', 'Pictures', 'Remarks', 'Timestamp', 'Ticked by', 'Source'],
    rows.map((r) => [r.date, r.user, r.company, r.branch, r.department, r.task_type, r.checklist, r.recurrence || '', L.STATE_LABEL[L.recState(r)], r.done_date || '', L.lateDays(r, t), (r.evidence_ids || []).length, r.remarks, r.timestamp, r.by || '', r.source]));
  if (!q.start) return;
  const my = S.seq;
  const recs = await fetchRecords(f.start, f.end, recUserLc(f), true);
  if (my !== S.seq) return;
  rows = L.filterRecords(recs, f, S.isAdmin || S.isHead ? null : S.prof.username).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.user.localeCompare(b.user)));
  const cnt = {}; rows.forEach((r) => { const s2 = L.recState(r); cnt[s2] = (cnt[s2] || 0) + 1; });
  $('out').innerHTML = `<div class="mb-2"><span class="badge bg-secondary">Records: ${rows.length}</span> ${Object.entries(L.STATE_LABEL).filter(([k]) => cnt[k]).map(([k, l]) => `<span class="badge bg-dark">${l}: ${cnt[k]}</span>`).join(' ')}</div>
    <div class="table-wrap">${rows.length ? `<table class="table table-sm table-striped table-bordered tbl mb-0"><thead><tr><th>Due Date</th><th>User</th><th>Company</th><th>Branch</th><th>Department</th><th>Sub-Depart</th><th>To-Do</th><th>Recurrence</th><th>Status</th><th>Done Date</th><th>Days Late</th><th>Pictures</th><th>Remarks</th><th>Source</th>${S.isAdmin ? '<th>Edit</th>' : ''}</tr></thead><tbody>
    ${rows.slice(0, 3000).map((r, i) => `<tr><td class="text-nowrap">${r.date}</td><td>${esc(r.user)}</td><td>${esc(r.company)}</td><td>${esc(r.branch)}</td><td>${esc(r.department)}</td><td>${esc(r.task_type)}</td><td title="${esc(r.todo)}">${esc(r.checklist)}</td><td>${esc(r.recurrence || '')}</td>
      <td>${stateBadge(r)}</td><td class="text-nowrap">${esc(r.done_date || '')}</td><td>${L.lateDays(r, t) || ''}</td>
      <td>${(r.evidence_ids || []).length ? `<button class="btn btn-sm btn-outline-info py-0 evv" data-ev="${i}">🖼 ${(r.evidence_ids || []).length}</button>` : ''}</td><td>${esc(r.remarks)}</td><td class="small">${esc(r.source)}</td>
      ${S.isAdmin && r.archived ? '<td><span class="badge bg-secondary">archive</span></td>' : ''}${S.isAdmin && !r.archived ? `<td><div class="d-flex gap-1" data-i="${i}"><select class="form-select form-select-sm py-0 es" style="width:80px"><option value="1" ${r.status ? 'selected' : ''}>TRUE</option><option value="0" ${r.status ? '' : 'selected'}>FALSE</option></select><input class="form-control form-control-sm py-0 er" style="width:120px" value="${esc(r.remarks)}"><button class="btn btn-sm btn-outline-secondary py-0 eb">Save</button></div></td>` : ''}</tr>`).join('')}
    </tbody></table>${rows.length > 3000 ? '<div class="small muted p-2">Showing first 3000 rows — Export Excel has all of them.</div>' : ''}` : '<div class="text-center p-4 muted">No records for this filter.</div>'}</div>`;
  $('out').onclick = async (ev) => {
    const v = ev.target.closest('.evv');
    if (v) { const r = rows[+v.dataset.ev]; showEvidence(r.evidence_ids || [], `${r.checklist} (${r.date})`); return; }
    const b = ev.target.closest('.eb'); if (!b) return;
    const box = b.closest('[data-i]'); const r = rows[+box.dataset.i];
    const st = +box.querySelector('.es').value;
    try {
      // admin: TRUE = done on the due date (or keeps its done date); FALSE on a delayed item = not done (leaves Delayed)
      await updateDoc(doc(db, 'records', r.id), { status: st, remarks: box.querySelector('.er').value, source: 'Admin', timestamp: nowText(), pending: false,
        done_date: st ? (r.done_date || r.date) : '', delay_days: st ? (Number(r.delay_days) || 0) : 0 });
      log('EDIT_RECORD', r.id); clearCache(); toast('Record updated');
    } catch (e) { fail(e); }
  };
}

/** Company / Branch report — same layout as the Audit Dossier efficiency report: Group by + Sub group, group total row then its sub rows. */
async function renderEff(q) {
  const t = today();
  const f = defF(q, t.slice(0, 8) + '01');
  const y = L.addDays(t, -1), ms = t.slice(0, 8) + '01', lme = L.addDays(ms, -1);
  const quick = (l, s, e) => `<a class="btn btn-outline-secondary btn-sm" href="${link('eff', { ...f, start: s, end: e, sub_group: f.sub_group || '-' })}">${l}</a>`;
  const preset = ([l, g, sg]) => `<a class="btn btn-sm ${f.group_by === g && (f.sub_group || '') === sg ? 'btn-primary' : 'btn-outline-primary'}" href="${link('eff', { ...f, group_by: g, sub_group: sg || '-' })}">${esc(l)}</a>`;
  mount('eff', `<form id="ef" class="panel"><div class="d-flex justify-content-between align-items-center mb-2 flex-wrap gap-2"><h5 class="m-0">Company / Branch Report</h5>
    <div class="d-flex gap-1 flex-wrap">${quick('Yesterday', y, y)}${quick('Last 7 days', L.addDays(t, -7), y)}${quick('This month', ms, t)}${quick('Last month', lme.slice(0, 8) + '01', lme)}<button type="button" class="btn btn-success btn-sm" id="btnExp">⬇ Export Excel</button></div></div>
    <div class="d-flex gap-1 flex-wrap mb-2">${L.REPORT_PRESETS.map(preset).join('')}</div>
    <div class="row g-2">${filterBar(f, `<div class="col-md-2 col-6"><label class="form-label small fw-bold">Group by</label>${groupSel('group_by', f.group_by, L.GROUP_BY)}</div>
      <div class="col-md-2 col-6"><label class="form-label small fw-bold">Sub group</label>${groupSel('sub_group', f.sub_group, L.GROUP_BY, '— none —')}</div>`)}</div>
    <button class="btn btn-primary w-100 mt-2 btn-sm">Generate</button>
    <div class="small muted mt-1">Performance % = points ÷ tasks due. Done on time / Daily done = 1 point · Done late = 1 − ${esc(S.settings.LATE_CUT_PER_DAY)}% per late day · Still delayed = ${esc(S.settings.PENDING_POINTS)} · Daily missed = 0. Triggered tasks and ticks on a day not due are not counted. Fine (salary %) shows when Group by or Sub group is User.</div></form>
    <div class="panel" id="out">${loading}</div>`);
  $('ef').onsubmit = (ev) => { ev.preventDefault(); const v = readForm(ev.target); go('eff', { ...v, sub_group: v.sub_group || '-' }); };
  const my = S.seq;
  const recs = await fetchRecords(f.start, f.end, recUserLc(f));
  if (my !== S.seq) return;
  const d = L.efficiency(recs, { ...f, sub_group: f.sub_group === '-' ? '' : f.sub_group }, S.settings, salaries(), S.isAdmin || S.isHead ? null : S.prof.username, t);
  const gLabel = (k) => (L.GROUP_BY.find(([v]) => v === k) || [k, k])[1];
  const xrow = (r, sub) => [r.key, sub, r.total, r.on_time, r.late, r.late_days, r.avg_late, r.pending, r.pending_days, r.daily_done, r.daily_missed, r.pct, r.grade, ...(d.salary_cols ? [r.salary || '', r.deduct_pct || '', r.pct_fine || 0] : []), ...(d.task_cols ? [r.task_fine || 0] : []), ...(d.show_fine ? [r.fine || 0] : [])];
  $('btnExp').onclick = () => exportXlsx(`Company_Branch_Report_${f.start}_to_${f.end}`, [gLabel(d.group_by), d.sub_group ? gLabel(d.sub_group) : 'Sub group', 'Tasks due', 'Done on time', 'Done late', 'Late days (total)', 'Avg late days', 'Still delayed', 'Delayed days so far', 'Daily done', 'Daily missed', 'Performance %', 'Grade', ...(d.salary_cols ? ['Salary', 'Deduct %', 'Salary fine (Rs)'] : []), ...(d.task_cols ? ['Task fine (Rs)'] : []), ...(d.show_fine ? ['Total fine (Rs)'] : [])],
    [...d.rows.flatMap((r) => [xrow(r, d.sub_group ? 'ALL' : ''), ...(r.children || []).map((c) => xrow(c, c.sub))]), xrow(d.totals, 'TOTAL')]);
  const effRow = (g, isSub) => `<tr class="${isSub ? 'sub-row' : d.sub_group ? 'grp-total' : ''}"><td>${isSub ? '' : `<b>${esc(g.key)}</b>`}</td>${d.sub_group ? `<td>${isSub ? esc(g.sub) : '<span class="muted">All</span>'}</td>` : ''}
    <td>${g.total}</td><td class="text-success">${g.on_time}</td><td class="text-warning">${g.late}${g.late ? ` <span class="small muted">(${g.late_days} d, avg ${g.avg_late})</span>` : ''}</td>
    <td class="text-danger">${g.pending}${g.pending ? ` <span class="small muted">(${g.pending_days} d)</span>` : ''}</td><td class="text-success">${g.daily_done}</td><td class="text-danger">${g.daily_missed}</td>
    <td>${pctBar(g.pct)}</td><td class="grade">${esc(g.grade)}</td>${d.salary_cols ? `<td>${g.salary ? money(g.salary) : ''}</td><td>${g.deduct_pct ? g.deduct_pct + '%' : ''}</td><td>${money(g.pct_fine)}</td>` : ''}${d.task_cols ? `<td>${money(g.task_fine)}</td>` : ''}${d.show_fine ? `<td><b>${money(g.fine)}</b></td>` : ''}</tr>`;
  const T = d.totals;
  $('out').innerHTML = `<div class="mb-2"><span class="badge bg-secondary">Tasks due: ${T.total}</span> <span class="badge bg-success">On time: ${T.on_time}</span> <span class="badge bg-warning text-dark">Late: ${T.late} (${T.late_days} days)</span> <span class="badge bg-danger">Still delayed: ${T.pending}</span> <span class="badge bg-success">Daily done: ${T.daily_done}</span> <span class="badge bg-danger">Daily missed: ${T.daily_missed}</span> <span class="badge bg-primary">Performance: ${T.pct}%</span>${d.show_fine ? ` <span class="badge bg-dark">Fine: Rs ${money(T.fine)}</span>` : ''}</div>
    <div class="table-wrap">${d.rows.length ? `<table class="table table-sm table-bordered table-hover tbl mb-0"><thead><tr><th>${esc(gLabel(d.group_by))}</th>${d.sub_group ? `<th>${esc(gLabel(d.sub_group))}</th>` : ''}<th>Tasks due</th><th>On time</th><th>Done late</th><th>Still delayed</th><th>Daily done</th><th>Daily missed</th><th style="min-width:170px">Performance</th><th>Grade</th>${d.salary_cols ? '<th>Salary</th><th>Deduct %</th><th>Salary fine</th>' : ''}${d.task_cols ? '<th title="Daily FALSE + Weekly / Monthly … not done">Task fine</th>' : ''}${d.show_fine ? '<th>Total fine (Rs)</th>' : ''}</tr></thead><tbody>
    ${d.rows.map((g) => effRow(g, false) + (g.children || []).map((c) => effRow(c, true)).join('')).join('')}
    ${effRow({ ...T, key: 'TOTAL' }, false).replace('<tr class="', '<tr class="table-active ')}
    </tbody></table>` : '<div class="text-center p-4 muted">No records in this range.</div>'}</div>`;
}

async function renderMonthly(q) {
  const t0 = today();
  const start = q.start || t0.slice(0, 8) + '01', end = q.end || t0;
  const ym = start.slice(0, 7);
  const label = `${start} → ${end}`;
  const ms0 = t0.slice(0, 8) + '01', lme0 = L.addDays(ms0, -1);
  const quickM = (l, s, e) => `<a class="btn btn-outline-secondary btn-sm" href="${link('monthly', { ...q, start: s, end: e })}">${l}</a>`;
  const viewLc = S.isAdmin || S.isHead ? L.norm(q.user || '') : S.prof.username_lc;
  mount('monthly', `<div class="panel"><div class="d-flex justify-content-between align-items-center mb-2 flex-wrap gap-2"><h5 class="m-0">Performance &amp; Fine</h5>
    <div class="d-flex gap-1 flex-wrap">${quickM('This month', ms0, t0)}${quickM('Last month', lme0.slice(0, 8) + '01', lme0)}${S.isAdmin ? `<button class="btn btn-outline-secondary btn-sm" id="btnSave" title="Saves the full month of the start date">💾 Save snapshot of ${ym}</button>` : ''}<button class="btn btn-success btn-sm" id="btnExp">⬇ Export Excel</button></div></div>
    <form id="mf" class="row g-2 align-items-end"><div class="col-md-2"><label class="form-label small fw-bold">Start Date</label><input type="date" name="start" value="${start}" class="form-control form-control-sm"></div>
    <div class="col-md-2"><label class="form-label small fw-bold">End Date</label><input type="date" name="end" value="${end}" class="form-control form-control-sm"></div>
    ${S.isAdmin || S.isHead ? `<div class="col-md-2"><label class="form-label small fw-bold">User</label><select name="user" class="form-select form-select-sm">${opt(auditorNames(), q.user || '', 'All users')}</select></div>` : ''}
    <div class="col-md-2"><button class="btn btn-primary btn-sm w-100">Show</button></div><div class="col-md-4 small muted" id="mInfo"></div></form></div>
    <div class="panel"><div class="table-wrap" id="out">${loading}</div></div>`);
  $('mf').onsubmit = (ev) => { ev.preventDefault(); go('monthly', readForm(ev.target)); };
  const my = S.seq;
  if (start > end) { $('out').innerHTML = '<div class="text-center p-4 text-danger">Start date is after the end date.</div>'; return; }
  const recs = await fetchRecords(start, end, S.isAdmin ? (viewLc || null) : S.isHead ? null : viewLc);
  const who = viewLc ? (S.users.find((u) => u.username_lc === viewLc)?.username || auditorNames().find((n) => L.norm(n) === viewLc) || S.prof.username) : null;
  const m = L.monthly(recs, { start, end }, S.settings, salaries(), who, t0);
  const snap = await getDoc(doc(db, 'monthly', ym)).catch(() => null);
  if (my !== S.seq) return;
  $('mInfo').innerHTML = `Fine mode: <b>${esc(m.mode)}</b> · ${snap && snap.exists() ? 'Month-end snapshot saved on ' + esc(snap.data().generated_at) : 'Snapshot saves automatically on the 1st of next month'}`;
  if ($('btnSave')) $('btnSave').onclick = async () => {
    if (!await askConfirm(`Save / overwrite the month-end snapshot of the full month ${ym}?`)) return;
    const mb = L.monthBounds(ym);
    try { const all = await fetchRecords(mb.start, mb.end, null, true); const n = await saveMonthly(ym, all); log('SAVE_MONTHLY', ym); toast(`Saved ${n} users`); renderMonthly(q); } catch (e) { fail(e); }
  };
  $('btnExp').onclick = () => {
    const rows = [];
    m.rows.forEach((u) => {
      rows.push([label, u.key, 'ALL', u.total, u.on_time, u.late, u.late_days, u.pending, u.pending_days, u.daily_done, u.daily_missed, u.pct, u.grade, u.salary, u.deduct_pct, u.pct_fine, u.task_fine, u.fine]);
      u.departments.forEach((d) => rows.push([label, u.key, d.sub, d.total, d.on_time, d.late, d.late_days, d.pending, d.pending_days, d.daily_done, d.daily_missed, d.pct, d.grade, '', '', '', d.task_fine, '']));
    });
    exportXlsx(`Performance_${start}_to_${end}`, ['Period', 'User', 'Department', 'Tasks due', 'On time', 'Late', 'Late days', 'Still delayed', 'Delayed days', 'Daily done', 'Daily missed', 'Performance %', 'Grade', 'Salary', 'Deduct %', 'Salary fine (Rs)', 'Task fine (Rs)', 'Total fine (Rs)'], rows);
  };
  $('out').innerHTML = m.rows.length ? `<table class="table table-sm table-bordered table-hover tbl mb-0"><thead><tr><th>#</th><th>User</th><th>Tasks due</th><th>On time</th><th>Late (days)</th><th>Still delayed (days)</th><th>Daily done</th><th>Daily missed</th><th style="min-width:170px">Performance</th><th>Grade</th><th>Salary</th><th>Deduct %</th><th>Salary fine</th><th>Task fine</th><th>Total fine (Rs)</th><th></th></tr></thead><tbody>
    ${m.rows.map((u, i) => `<tr><td>${i + 1}</td><td><b>${esc(u.key)}</b></td><td>${u.total}</td><td class="text-success">${u.on_time}</td><td class="text-warning">${u.late} (${u.late_days})</td><td class="text-danger">${u.pending} (${u.pending_days})</td><td>${u.daily_done}</td><td class="text-danger">${u.daily_missed}</td><td>${pctBar(u.pct)}</td><td class="grade">${esc(u.grade)}</td><td>${money(u.salary)}</td><td>${u.deduct_pct}%</td><td>${money(u.pct_fine)}</td><td>${money(u.task_fine)}</td><td><b>${money(u.fine)}</b></td><td><button class="btn btn-sm btn-outline-primary py-0" data-i="${i}">Details</button></td></tr>`).join('')}
    </tbody></table>` : '<div class="text-center p-4 muted">No records in this date range.</div>';
  $('out').onclick = (ev) => {
    const b = ev.target.closest('[data-i]'); if (!b) return;
    const u = m.rows[+b.dataset.i];
    showModal(`${u.key} — ${label}`, `<h6>Department wise</h6><table class="table table-sm table-bordered"><thead><tr><th>Department</th><th>Due</th><th>On time</th><th>Late</th><th>Delayed</th><th>Daily missed</th><th>Performance</th><th>Task fine</th></tr></thead><tbody>
      ${u.departments.map((d) => `<tr><td>${esc(d.sub)}</td><td>${d.total}</td><td>${d.on_time}</td><td>${d.late}</td><td>${d.pending}</td><td>${d.daily_missed}</td><td>${pctBar(d.pct)}</td><td>${money(d.task_fine)}</td></tr>`).join('')}</tbody></table>
      <h6>Late / delayed / missed (${u.problems.length})</h6><table class="table table-sm table-striped"><thead><tr><th>Due date</th><th>Status</th><th>Days</th><th>Done on</th><th>Company · Branch</th><th>Department</th><th>To-Do</th><th>Task fine</th><th>Remarks</th></tr></thead><tbody>
      ${u.problems.map((x) => `<tr><td class="text-nowrap">${x.date}</td><td>${esc(x.state)}</td><td>${x.days || ''}</td><td class="text-nowrap">${esc(x.done_date)}</td><td>${esc(x.company)} · ${esc(x.branch)}</td><td>${esc(x.department)}</td><td>${esc(x.checklist)}</td><td>${x.fine ? money(x.fine) : ''}</td><td>${esc(x.remarks)}</td></tr>`).join('')}</tbody></table>`);
  };
}

/** Delayed tab: Weekly / Fortnightly / Monthly / Quarterly / Yearly tasks not done on their due date stay here, with days late, until done. */
async function renderDelayed(q) {
  mount('delayed', loading);
  const my = S.seq;
  const t = today();
  let list = await fetchDelayed();
  if (my !== S.seq) return;
  const all = list;
  if ((S.isAdmin || S.isHead) && q.user) list = list.filter((r) => r.user_lc === L.norm(q.user));
  for (const k of ['company', 'branch', 'department']) if (q[k]) list = list.filter((r) => L.norm(r[k]) === L.norm(q[k]));
  list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.user.localeCompare(b.user)));
  S.delayCount = all.filter((r) => r.user_lc === S.prof.username_lc).length;
  const canDo = (r) => S.isAdmin || r.user_lc === S.prof.username_lc;
  const uniq = (k) => [...new Set(all.map((r) => r[k]).filter(Boolean))].sort();
  const td = (label, html, cls = '') => `<td data-label="${label}" class="${cls}">${html}</td>`;
  const days = list.map((r) => L.lateDays(r, t));
  mount('delayed', `<div class="row g-2 mb-2"><div class="col-6 col-md-3"><div class="stat-card bg-red"><div class="lbl">Delayed items</div><div class="val">${list.length}</div></div></div>
      <div class="col-6 col-md-3"><div class="stat-card bg-amber"><div class="lbl">Oldest (days late)</div><div class="val">${days.length ? Math.max(...days) : 0}</div></div></div>
      <div class="col-6 col-md-3"><div class="stat-card bg-slate"><div class="lbl">Average days late</div><div class="val">${days.length ? Math.round(days.reduce((a, b) => a + b, 0) * 10 / days.length) / 10 : 0}</div></div></div></div>
    <div class="panel"><form id="df" class="d-flex flex-wrap gap-2 align-items-center">
      ${S.isAdmin || S.isHead ? `<select name="user" class="form-select form-select-sm" style="width:auto">${opt(uniq('user'), q.user || '', 'All users')}</select>` : ''}
      <select name="company" class="form-select form-select-sm" style="width:auto">${opt(uniq('company'), q.company || '', 'All companies')}</select>
      <select name="branch" class="form-select form-select-sm" style="width:auto">${opt(uniq('branch'), q.branch || '', 'All branches')}</select>
      <select name="department" class="form-select form-select-sm" style="width:auto">${opt(uniq('department'), q.department || '', 'All departments')}</select>
      <button class="btn btn-outline-primary btn-sm">Filter</button><button type="button" class="btn btn-success btn-sm" id="btnExp">⬇ Export Excel</button></form>
      <div class="small muted mt-1">A Weekly / Fortnightly / Monthly / Quarterly / Yearly task that was not ticked on its due date comes here (it is <b>not</b> FALSE). Do the work, write remarks and press <b>Done</b>: the done date and the days late are saved and the item leaves this list. Each missed date is its own item.</div></div>
    <div class="panel"><div class="table-wrap">${list.length ? `<table class="table table-bordered table-striped table-hover table-sm tbl tbl-cards mb-0"><thead><tr><th>Due date</th><th>Days late</th>${S.isAdmin || S.isHead ? '<th>User</th>' : ''}<th>Company</th><th>Branch</th><th>Depart</th><th>Sub-Depart</th><th>To-Do</th><th>Recurrence</th><th>Remarks</th><th></th></tr></thead><tbody>
      ${list.map((r, i) => `<tr data-i="${i}">${td('Due date', `<b>${r.date}</b> <span class="small muted">${L.dayName(r.date)}</span>`)}${td('Days late', `<span class="badge ${days[i] > 7 ? 'bg-danger' : 'bg-warning text-dark'}">${days[i]} day(s)</span>`)}
        ${S.isAdmin || S.isHead ? td('User', esc(r.user)) : ''}${td('Company', esc(r.company))}${td('Branch', esc(r.branch))}${td('Depart', esc(r.department))}${td('Sub-Depart', esc(r.task_type))}${td('To-Do', esc(r.checklist), 'm-title')}${td('Recurrence', esc(r.recurrence || ''))}
        ${td('Remarks', canDo(r) ? `<input class="form-control form-control-sm d-rem" placeholder="What was done…">` : esc(r.remarks))}${td('', canDo(r) ? '<button class="btn btn-sm btn-success d-done">✔ Done</button>' : '<span class="muted small">follow up</span>')}</tr>`).join('')}
      </tbody></table>` : '<div class="text-center p-4 muted">Nothing delayed 🎉</div>'}</div></div>`);
  updateDelayBadge();
  $('df').onsubmit = (ev) => { ev.preventDefault(); go('delayed', readForm(ev.target)); };
  $('btnExp').onclick = () => exportXlsx(`Delayed_${t}`, ['Due Date', 'Days Late', 'User', 'Company', 'Branch', 'Department', 'Sub-Depart', 'To-Do', 'Recurrence', 'Remarks'],
    list.map((r, i) => [r.date, days[i], r.user, r.company, r.branch, r.department, r.task_type, r.checklist, r.recurrence || '', r.remarks]));
  $('main').onclick = async (ev) => {
    const b = ev.target.closest('.d-done'); if (!b) return;
    const tr = b.closest('tr[data-i]'); const r = list[+tr.dataset.i];
    const rem = tr.querySelector('.d-rem').value.trim();
    try {
      const upd = L.completeDelayed(r, t, rem || `Done late (${L.lateDays(r, t)} day(s))`, nowText(), S.prof.username);
      await updateDoc(doc(db, 'records', r.id), upd);
      log('DELAYED_DONE', `${r.id} ${r.checklist} ${upd.delay_days}d`);
      clearCache();
      toast(`✔ Done — ${upd.delay_days} day(s) late`);
      renderDelayed(q);
    } catch (e) { fail(e); }
  };
}

// ------------------------------------------------------------------ badges (Audit Issues module is not used in the Playbook Dashboard)
function updateDelayBadge() {
  const b = $('delayBadge'), n = S.delayCount || 0;
  if (b) { b.textContent = n || ''; b.classList.toggle('d-none', !n); }
  document.title = (n ? `(${n}) ` : '') + S.settings.APP_TITLE;
}
function stopIssueWatch() { /* no audit issues here */ }
function mergeIssues() { /* no audit issues here */ }

function renderAdminTasks(q) {
  const show = q.show || 'active';
  const t = today();
  const Ls = L.listings(S.tasks, S.users.map((u) => u.username));
  const mine = (x) => S.isAdmin || x.user_lc === S.prof.username_lc;
  const list = [...S.tasks].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)).filter((x) => {
    if (!mine(x) || (!S.isAdmin && x.hidden)) return false;
    const due = L.isScheduled(x, t, opts());
    if (show === 'active' && x.hidden) return false;
    if (show === 'hidden' && !x.hidden) return false;
    if (show === 'today' && (x.hidden || !due)) return false;
    if (q.dept && x.depart !== q.dept) return false;
    if (q.branch && x.branch !== q.branch) return false;
    if (q.user && L.norm(x.user) !== L.norm(q.user)) return false;
    if (q.q && !L.norm([x.checklist, x.detail, x.task, x.user, x.depart, x.sop_name].join(' ')).includes(L.norm(q.q))) return false;
    return true;
  });
  mount('admin', `<div class="panel"><form id="tf" class="d-flex flex-wrap gap-2 align-items-center">
      <a class="btn btn-primary btn-sm" href="#/admin/task">＋ Add New Task</a> <a class="btn btn-outline-info btn-sm" href="#/admin/log">📜 Change log</a>
      <input name="q" value="${esc(q.q || '')}" class="form-control form-control-sm" style="max-width:240px" placeholder="Search To-Do / detail / user…">
      <select name="dept" class="form-select form-select-sm" style="width:auto">${opt(Ls.depart, q.dept || '', 'All departments')}</select>
      <select name="branch" class="form-select form-select-sm" style="width:auto">${opt(Ls.branch, q.branch || '', 'All branches')}</select>
      ${S.isAdmin ? `<select name="user" class="form-select form-select-sm" style="width:auto">${opt(Ls.user, q.user || '', 'All users')}</select>` : ''}
      <select name="show" class="form-select form-select-sm" style="width:auto">${(S.isAdmin ? [['active', 'Active tasks'], ['hidden', 'Hidden tasks'], ['today', 'Due today (Y)'], ['all', 'All']] : [['active', 'All my tasks'], ['today', 'Due today (Y)']]).map(([v, l]) => `<option value="${v}" ${show === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn btn-outline-primary btn-sm">Filter</button><span class="muted small">${list.length} of ${S.tasks.filter(mine).length} rows</span></form>
      <div class="small muted mt-1">One row = one check-list point. Rows with the same Check List, Task, Branch and User show as one line in the portal. Use <b>＋ Point</b> to add another point to the same check list.</div></div>
    ${S.isAdmin ? '' : '<div class="small muted mb-1 px-1">You can add your own tasks and change Recurrence, Target, SOP etc. Every change is saved in the 📜 Change log (old → new). Only the admin can hide or delete a task.</div>'}
    <div class="panel">${S.isAdmin ? `<div class="d-flex gap-2 mb-2"><button class="btn btn-sm btn-outline-warning" data-act="hide">Hide selected</button><button class="btn btn-sm btn-outline-success" data-act="unhide">Unhide selected</button><button class="btn btn-sm btn-outline-danger" data-act="delete">Delete selected</button>
      <span class="ms-2 d-inline-flex gap-1 align-items-center"><b class="small">Give selected to:</b><input id="giveTo" list="giveList" class="form-control form-control-sm" style="width:180px" placeholder="New user name"><datalist id="giveList">${S.users.filter((u) => u.active && !u.replaced_by && u.role !== 'Admin').map((u) => `<option value="${esc(u.username)}">`).join('')}</datalist>
      <select id="giveAs" class="form-select form-select-sm" style="width:auto" title="Which column gets the new name"><option value="user">as 1st (main)</option><option value="user2">as 2nd</option><option value="user3">as 3rd</option></select><button class="btn btn-sm btn-primary" id="btnGive">Give</button></span></div>
      <div class="small muted mb-2">New employee: make the login in <b>Users</b> → filter here by the old user → tick the box at the top (select all) → write the new name → <b>Give</b>. Old TRUE/FALSE history stays under the old name; new days go to the new user.</div>` : ''}
    <div class="table-wrap"><table class="table table-sm table-bordered table-hover tbl mb-0"><thead><tr>${S.isAdmin ? '<th><input type="checkbox" id="selAll" class="form-check-input"></th>' : ''}<th>Today</th><th>Depart</th><th>To-Do</th><th>Detail</th><th>Sub-Depart</th><th>User</th><th>Recurrence</th><th>Target</th><th>Companation</th><th>Branch</th><th>SOP</th><th>Status</th><th style="min-width:120px"></th></tr></thead><tbody>
    ${list.slice(0, 2000).map((x) => `<tr class="${x.hidden ? 'hidden-row' : ''}">${S.isAdmin ? `<td><input type="checkbox" class="form-check-input sel" value="${x.id}"></td>` : ''}<td>${L.isScheduled(x, t, opts()) && !x.hidden ? '<span class="badge bg-primary">Y</span>' : 'N'}</td>
      <td>${esc(x.depart)}</td><td>${esc(x.checklist)}</td><td class="small">${esc(x.detail)}</td><td>${esc(x.task)}</td><td>${esc(x.user)}</td><td>${esc(x.recurrence)}</td><td>${esc(x.target)}${x.target_month ? ' / M' + esc(x.target_month) : ''}</td><td>${esc(x.company)}</td><td>${esc(x.branch)}</td>
      <td>${x.sop_url ? `<a href="${esc(x.sop_url)}" target="_blank" rel="noopener">${esc(x.sop_name || 'Link')}</a>` : esc(x.sop_name)}</td>
      <td>${x.hidden ? '<span class="badge bg-secondary">Hidden</span>' : '<span class="badge bg-success">Active</span>'}</td>
      <td class="text-nowrap"><a class="btn btn-sm btn-outline-primary py-0" href="#/admin/task?id=${x.id}">Edit</a> <a class="btn btn-sm btn-outline-secondary py-0" href="#/admin/task?copy=${x.id}" title="Add another point to this check list">＋ Point</a></td></tr>`).join('')}
    </tbody></table></div></div>`);
  $('tf').onsubmit = (ev) => { ev.preventDefault(); go('admin/tasks', readForm(ev.target)); };
  if ($('selAll')) $('selAll').onchange = (e) => document.querySelectorAll('.sel').forEach((c) => { c.checked = e.target.checked; });
  if ($('btnGive')) $('btnGive').onclick = async () => {
    const ids = [...document.querySelectorAll('.sel:checked')].map((c) => c.value);
    const name = ($('giveTo').value || '').trim().replace(/\s+/g, ' '), col = $('giveAs').value;
    if (!ids.length) return toast('Select task rows first', 'warning');
    if (!name) return toast('Write the new user name', 'warning');
    const login = S.users.find((u) => u.username_lc === L.norm(name) && !u.replaced_by);
    const nice = login ? login.username : name;
    const label = { user: '1st', user2: '2nd', user3: '3rd' }[col];
    if (!await askConfirm(`Give ${ids.length} task row(s) to "${nice}" (${label})?${login ? '' : ' Note: no login with this name yet — make it in Users, or the tasks will show for nobody.'}`, 'Give')) return;
    try {
      const ts = nowText();
      for (let i = 0; i < ids.length; i += 200) {
        const b = writeBatch(db), lb = writeBatch(db);
        ids.slice(i, i + 200).forEach((id) => {
          const x = S.tasks.find((k) => k.id === id) || {};
          const upd = col === 'user' ? { user: nice, user_lc: L.norm(nice) } : { [col]: nice };
          b.update(doc(db, 'tasks', id), upd);
          lb.set(doc(collection(db, 'task_log')), logEntry(x, 'EDIT', id, ts, [{ field: col, label: label + ' user', from: x[col] || '', to: nice }]));
        });
        await b.commit(); await lb.commit().catch(() => {});
      }
      log('GIVE_TASKS', `${ids.length} row(s) → ${nice} (${label})`);
      await loadTasks(true);
      toast(`✔ ${ids.length} row(s) given to ${nice}`, 'success');
      renderAdminTasks({ ...q, user: col === 'user' ? nice : q.user });
    } catch (e) { fail(e); }
  };
  document.querySelectorAll('[data-act]').forEach((b) => {
    b.onclick = async () => {
      const ids = [...document.querySelectorAll('.sel:checked')].map((c) => c.value);
      if (!ids.length) return toast('Select task rows first', 'warning');
      const act = b.dataset.act;
      if (act === 'delete' && !await askConfirm(`Delete ${ids.length} task row(s) permanently? (Saved TRUE/FALSE history stays.)`)) return;
      try {
        const bt = writeBatch(db);
        ids.forEach((id) => (act === 'delete' ? bt.delete(doc(db, 'tasks', id)) : bt.update(doc(db, 'tasks', id), { hidden: act === 'hide' })));
        await bt.commit();
        log(act.toUpperCase() + '_TASK', ids.join(','));
        const ts = nowText();
        const lb = writeBatch(db);
        ids.forEach((id) => {
          const x = S.tasks.find((k) => k.id === id) || {};
          lb.set(doc(collection(db, 'task_log')), logEntry(x, act === 'delete' ? 'DELETE' : act === 'hide' ? 'HIDE' : 'UNHIDE', id, ts,
            act === 'delete' ? [] : [{ field: 'hidden', label: 'Hidden', from: act === 'hide' ? 'No' : 'Yes', to: act === 'hide' ? 'Yes' : 'No' }]));
        });
        await lb.commit().catch(() => {});
        await loadTasks(true);
        toast(`${ids.length} row(s): ${act}`);
        renderAdminTasks(q);
      } catch (e) { fail(e); }
    };
  });
}

async function renderTaskForm(q) {
  const own = (x) => x && (S.isAdmin || x.user_lc === S.prof.username_lc);
  const edit = q.id ? S.tasks.find((x) => x.id === q.id) : null;
  if (q.id && (!edit || !own(edit) || (!S.isAdmin && edit.hidden))) { toast('You can only change your own tasks.', 'warning'); return go('admin/tasks'); }
  const src = edit || (q.copy ? S.tasks.find((x) => x.id === q.copy) : null);
  const t = src ? { ...src, detail: edit ? src.detail : '' } : { company: 'RC', branch: 'RC', recurrence: 'Daily', target: 'Daily', audit_type: 'Daily' };
  if (!S.isAdmin) t.user = S.prof.username;   // an officer's tasks are always his own
  const Ls = L.listings(S.tasks, S.users.filter((u) => !u.replaced_by).map((u) => u.username));
  if (!S.isAdmin) Ls.user = [S.prof.username];
  const lab = (label, req) => `<label class="form-label small fw-semibold">${label}${req ? ' <span class="text-danger">*</span>' : ''}</label>`;
  // text box
  const field = (name, label, cols = 3, type = 'text', req = false, ph = '', list = '') => `<div class="col-md-${cols}">${lab(label, req)}
    <input name="${name}" type="${type}" value="${esc(t[name] ?? '')}" class="form-control form-control-sm" ${list ? `list="dl_${list}"` : ''} ${req ? 'required' : ''} placeholder="${esc(ph)}" autocomplete="off"></div>`;
  // dropdown (like the sheet) + "Other" to type a new value
  const dd = (name, label, cols, options, req = false) => {
    const cur = String(t[name] ?? '');
    const all = [...new Set([...options, ...(cur ? [cur] : [])])];
    return `<div class="col-md-${cols}">${lab(label, req)}
      <select name="${name}" class="form-select form-select-sm dd" ${req ? 'required' : ''}><option value="">— select —</option>
      ${all.map((o) => `<option ${o === cur ? 'selected' : ''}>${esc(o)}</option>`).join('')}<option value="__other">➕ Other (type new)…</option></select>
      <input class="form-control form-control-sm mt-1 d-none other" data-for="${name}" placeholder="Type new ${esc(label)}"></div>`;
  };
  mount('admin', `<form id="tf" class="panel"><div class="d-flex justify-content-between align-items-center mb-2"><h5 class="m-0">${edit ? 'Edit Task' : 'Add New Task'}</h5><a class="btn btn-sm btn-outline-secondary" href="#/admin/tasks">← Back</a></div>
    <div class="section-title">1. Task</div><div class="row g-2">
      ${dd('depart', 'Depart', 3, Ls.depart, true)}
      ${dd('task', 'Sub-Depart', 3, Ls.sub_depart)}
      ${field('checklist', 'To-Do', 6, 'text', true, 'What has to be done', 'checklist')}
      <div class="col-12">${lab('Detail (optional)')}<textarea name="detail" rows="2" class="form-control form-control-sm" placeholder="What exactly has to be checked">${esc(t.detail || '')}</textarea></div>
    </div>
    <div class="section-title">2. Who &amp; where</div><div class="row g-2">
      ${dd('user', '1st — User (assigned to)', 3, Ls.user, true)}
      ${dd('company', 'Company', 3, Ls.company, true)}
      ${dd('branch', 'Branch Name', 3, Ls.branch, true)}
      ${dd('audit_type', 'Triggered / Daily Work', 3, Ls.audit_type)}
    </div>
    <div class="section-title">3. When (decides the Y in Todays Task)</div><div class="row g-2">
      ${dd('recurrence', 'Recurrence', 3, Ls.recurrence, true)}
      <div class="col-md-3">${lab('Target Day / Date', true)}<select name="target" id="tgt" class="form-select form-select-sm" required></select></div>
      <div class="col-md-2" id="tmWrap">${lab('Target Month')}<select name="target_month" id="tm" class="form-select form-select-sm"><option value="">—</option>${L.SHEET_LISTS.months.map((m) => `<option ${String(t.target_month) === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
      ${field('start_time', 'Start Time', 2, 'time')}${field('end_time', 'End Time', 2, 'time')}
      <div class="col-12"><div class="due-box" id="due"></div></div>
    </div>
    <div class="section-title">4. SOP / links <span class="muted fw-normal small">(optional — leave blank if there is no SOP)</span></div><div class="row g-2">
      ${field('sop_name', 'SOP name', 4, 'text', false, 'e.g. Bilty receiving (WH / Receipt room)')}${field('sop_url', 'SOP link', 4, 'text', false, 'https://docs.google.com/…')}${field('checklist_url', 'Check List link', 4, 'text', false, 'optional')}
      ${field('user2', '2nd (backup)', 4)}${field('user3', '3rd (backup)', 4)}
      ${field('ordered_by', 'Ordered By', 4)}${field('remarks', 'Remarks', 8)}
    </div>
    <div class="form-check mt-2"><input class="form-check-input" type="checkbox" name="sop_all" id="sopAll" checked><label class="form-check-label small" for="sopAll">Use this SOP / link for the same check list in <b>every company</b> (RC, RCG … — same SOP, different team)</label></div>
    ${S.isAdmin ? `<div class="form-check mt-3"><input class="form-check-input" type="checkbox" name="hidden" id="hid" ${t.hidden ? 'checked' : ''}><label class="form-check-label" for="hid">Hide this task (it disappears from every tab; history is kept)</label></div>` : '<div class="small muted mt-3">Every change you save is written to the 📜 Change log (old value → new value). Hiding or deleting a task is done by the admin.</div>'}
    <div id="terr" class="text-danger small mt-2"></div>
    <div class="d-flex gap-2 mt-3"><button class="btn btn-primary btn-sm px-4" name="go" value="save">Save</button>${edit ? '' : '<button class="btn btn-outline-primary btn-sm" name="go" value="again">Save &amp; add another point</button>'}<a class="btn btn-secondary btn-sm" href="#/admin/tasks">Cancel</a></div></form>
    <datalist id="dl_checklist">${Ls.checklist.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
    ${edit ? '<div class="panel"><h6>📜 Changes to this task</h6><div id="tlog" class="small muted">Loading…</div></div>' : ''}`);

  const form = $('tf');
  if (!S.isAdmin) {   // user is fixed: no "Other" choice
    const us = form.querySelector('select[name="user"]');
    us.querySelectorAll('option').forEach((o) => { if (o.value !== S.prof.username) o.remove(); });
    us.value = S.prof.username;
  }
  if (edit) {
    fetchTaskLog({ taskId: edit.id }).then((rows) => { if ($('tlog')) $('tlog').innerHTML = rows.length ? logTable(rows, false) : 'No changes yet.'; })
      .catch((e) => { if ($('tlog')) $('tlog').textContent = friendly(e); });
  }
  const val = (name) => {
    const el = form.querySelector(`[name="${name}"]`);
    if (el && el.value === '__other') return form.querySelector(`.other[data-for="${name}"]`).value.trim();
    return el ? el.value : '';
  };
  // Target Day/Date list follows Recurrence (Daily / Mon-Sun / 1-31 / Triggered), like the sheet
  const fillTargets = (keep) => {
    const opts = L.targetsFor(val('recurrence'));
    // first load keeps the saved value; after a Recurrence change only a value that fits the new list is kept
    const cur = keep ?? (opts.includes($('tgt').value) ? $('tgt').value : '');
    const list = [...new Set([...opts, ...(cur && !opts.includes(cur) ? [cur] : [])])];
    $('tgt').innerHTML = `<option value="">— select —</option>` + list.map((o) => `<option ${o === cur ? 'selected' : ''}>${o}</option>`).join('');
    if (list.length === 1 && !cur) $('tgt').value = list[0];
    $('tmWrap').classList.toggle('opacity-50', !L.needsMonth(val('recurrence')));
    $('tm').disabled = !L.needsMonth(val('recurrence'));
  };
  // live preview: is it Y today, and the next due dates
  const preview = () => {
    const x = { checklist: val('checklist') || 'x', task: val('task') || 'x', recurrence: val('recurrence'), target: $('tgt').value,
      target_month: $('tm').value, company: val('company') };
    if (!x.target) { $('due').innerHTML = '<span class="muted">Choose Recurrence and Target to see when this task will appear.</span>'; return; }
    const tk = today();
    const y = L.isScheduled(x, tk, opts());
    const next = L.nextDueDates(x, tk, opts(), 6);
    $('due').innerHTML = `<b>Today (${tk}, ${L.dayName(tk)}):</b> ${y ? '<span class="badge bg-success">Y — shows in Todays Task</span>' : '<span class="badge bg-secondary">N</span>'}
      &nbsp; <b>Next due:</b> ${next.length ? next.map((d) => `<span class="badge text-bg-light border">${d} ${L.dayName(d)}</span>`).join(' ') : '<span class="muted">never in Todays Task (Triggered — use its department tab)</span>'}`;
  };
  fillTargets(String(t.target ?? ''));
  preview();
  form.addEventListener('change', (ev) => {
    if (ev.target.classList.contains('dd')) {
      const o = form.querySelector(`.other[data-for="${ev.target.name}"]`);
      o.classList.toggle('d-none', ev.target.value !== '__other');
      if (ev.target.value === '__other') o.focus();
    }
    if (ev.target.name === 'recurrence' || ev.target.dataset.for === 'recurrence') fillTargets();
    preview();
  });
  form.addEventListener('input', (ev) => { if (ev.target.classList.contains('other')) preview(); });

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const again = ev.submitter && ev.submitter.value === 'again';
    try {
      const data = readForm(form);
      form.querySelectorAll('select.dd').forEach((s) => { data[s.name] = val(s.name); });
      if (!L.needsMonth(data.recurrence)) data.target_month = '';
      if (!S.isAdmin) { data.user = S.prof.username; data.hidden = edit ? !!edit.hidden : false; }
      const c = L.cleanTask(data);
      const ts = nowText();
      let id = edit?.id;
      if (edit) {
        const changes = L.taskDiff(edit, c);
        if (!changes.length && !data.sop_all) { toast('Nothing changed', 'warning'); return; }
        if (changes.length) {
          await updateDoc(doc(db, 'tasks', id), { ...c, updated_by: S.prof.username, updated_at: ts });
          await addDoc(collection(db, 'task_log'), logEntry(c, 'EDIT', id, ts, changes));
          log('EDIT_TASK', `${id} ${c.checklist}`);
        }
      } else {
        const order = Math.max(0, ...S.tasks.map((x) => x.sort_order || 0)) + 1;
        const ref = await addDoc(collection(db, 'tasks'), { ...c, sort_order: order, created_by: S.prof.username, created_at: ts, updated_by: S.prof.username, updated_at: ts });
        id = ref.id;
        await addDoc(collection(db, 'task_log'), logEntry(c, 'ADD', id, ts, L.taskDiff({}, c).filter((d) => d.field !== 'hidden')));
        log('ADD_TASK', `${id} ${c.checklist}`);
      }
      if (data.sop_all && (c.sop_name || c.sop_url || c.checklist_url)) {
        // an officer can only update his own rows; the admin updates every company
        const same = S.tasks.filter((x) => x.id !== id && L.norm(x.depart) === L.norm(c.depart) && L.norm(x.checklist) === L.norm(c.checklist)
          && (S.isAdmin || x.user_lc === S.prof.username_lc)
          && (x.sop_name !== c.sop_name || x.sop_url !== c.sop_url || x.checklist_url !== c.checklist_url));
        for (let i = 0; i < same.length; i += 400) {
          const b = writeBatch(db);
          same.slice(i, i + 400).forEach((x) => b.update(doc(db, 'tasks', x.id), { sop_name: c.sop_name, sop_url: c.sop_url, checklist_url: c.checklist_url }));
          await b.commit();
        }
      }
      await loadTasks(true);
      toast('Task saved');
      if (again) { location.hash = '#/admin/task?copy=' + id + '&n=' + Date.now(); } else go('admin/tasks');
    } catch (e) { $('terr').textContent = friendly(e); }
  };
}

// ------------------------------------------------------------------ task change log
function logEntry(task, action, taskId, ts, changes) {
  return { action, task_id: taskId, ts, date: today(), by: S.prof.username, by_lc: S.prof.username_lc, by_role: S.prof.role,
    user: task.user || '', user_lc: L.norm(task.user || ''), depart: task.depart || '', checklist: task.checklist || '', task: task.task || '',
    company: task.company || '', branch: task.branch || '', changes };
}
async function fetchTaskLog({ taskId = '', userLc = '' } = {}) {
  let qy;
  if (taskId) qy = S.isAdmin ? query(collection(db, 'task_log'), where('task_id', '==', taskId))
    : query(collection(db, 'task_log'), where('user_lc', '==', S.prof.username_lc), where('task_id', '==', taskId));
  else if (!S.isAdmin) qy = query(collection(db, 'task_log'), where('user_lc', '==', S.prof.username_lc));
  else if (userLc) qy = query(collection(db, 'task_log'), where('user_lc', '==', userLc));
  else qy = query(collection(db, 'task_log'), orderBy('ts', 'desc'), limit(2000));
  const snap = await getDocs(qy);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
}
const ACT_BADGE = { ADD: 'success', EDIT: 'primary', HIDE: 'secondary', UNHIDE: 'info', DELETE: 'danger' };
function logTable(rows, withTask = true) {
  return `<div class="table-wrap"><table class="table table-sm table-bordered tbl mb-0"><thead><tr><th>When</th><th>Changed by</th><th>Action</th>${withTask ? '<th>Task</th>' : ''}<th>What changed (old → new)</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td class="text-nowrap small">${esc(r.ts)}</td><td>${esc(r.by)}${r.by_role === 'Admin' ? ' <span class="badge bg-dark">Admin</span>' : ''}</td>
      <td><span class="badge bg-${ACT_BADGE[r.action] || 'secondary'}">${esc(r.action)}</span></td>
      ${withTask ? `<td class="small"><b>${esc(r.checklist)}</b><br>${esc(r.task)} · ${esc(r.branch)} · ${esc(r.user)}${r.task_id && S.tasks.some((x) => x.id === r.task_id) ? ` <a href="#/admin/task?id=${r.task_id}">open</a>` : ''}</td>` : ''}
      <td class="small">${(r.changes || []).length ? r.changes.map((c) => r.action === 'ADD' ? `<div><b>${esc(c.label)}:</b> ${esc(c.to)}</div>`
        : `<div><b>${esc(c.label)}:</b> <span class="text-danger text-decoration-line-through">${esc(c.from) || '(blank)'}</span> → <span class="text-success">${esc(c.to) || '(blank)'}</span></div>`).join('') : (r.action === 'DELETE' ? 'Task deleted' : '')}</td></tr>`).join('')}
    </tbody></table></div>`;
}
async function renderTaskLog(q) {
  mount('admin', '<div class="panel">Loading change log…</div>');
  const seq = S.seq;
  const rows = (await fetchTaskLog({ userLc: S.isAdmin ? L.norm(q.user || '') : '' })).filter((r) => (!q.action || r.action === q.action)
    && (!q.q || L.norm([r.checklist, r.task, r.depart, r.branch, r.by, ...(r.changes || []).map((c) => c.label + ' ' + c.from + ' ' + c.to)].join(' ')).includes(L.norm(q.q))));
  if (seq !== S.seq) return;
  mount('admin', `<div class="panel"><form id="lf" class="d-flex flex-wrap gap-2 align-items-center">
      <a class="btn btn-sm btn-outline-secondary" href="#/admin/tasks">← Tasks</a>
      <input name="q" value="${esc(q.q || '')}" class="form-control form-control-sm" style="max-width:240px" placeholder="Search check list / field / value…">
      ${S.isAdmin ? `<select name="user" class="form-select form-select-sm" style="width:auto">${opt(S.users.filter((u) => !u.replaced_by).map((u) => u.username), q.user || '', 'All users')}</select>` : ''}
      <select name="action" class="form-select form-select-sm" style="width:auto">${opt(['ADD', 'EDIT', 'HIDE', 'UNHIDE', 'DELETE'], q.action || '', 'All actions')}</select>
      <button class="btn btn-outline-primary btn-sm">Filter</button><button type="button" class="btn btn-success btn-sm" id="lx">⬇ Export Excel</button>
      <span class="muted small">${rows.length} change(s)</span></form></div>
    <div class="panel">${rows.length ? logTable(rows) : '<div class="text-center p-4 muted">No task changes yet.</div>'}</div>`);
  $('lf').onsubmit = (ev) => { ev.preventDefault(); go('admin/log', readForm(ev.target)); };
  $('lx').onclick = () => exportXlsx('Task_Change_Log', ['When', 'Changed by', 'Role', 'Action', 'User (1st)', 'Department', 'Check List', 'Task', 'Organization', 'Branch', 'Field', 'Old', 'New'],
    rows.flatMap((r) => ((r.changes || []).length ? r.changes : [{ label: '', from: '', to: '' }]).map((c) => [r.ts, r.by, r.by_role, r.action, r.user, r.depart, r.checklist, r.task, r.company, r.branch, c.label, c.from, c.to])));
}

// ------------------------------------------------------------------ admin: users
async function createLogin(username, password, extra = {}) {
  const lc = L.norm(username);
  const existing = await getDoc(doc(db, 'usernames', lc));
  const n = existing.exists() ? (Number(existing.data().n) || 0) + 1 : 0;
  const email = emailFor(lc, n);
  const tmp = initializeApp(firebaseConfig, 'tmp' + Date.now());
  try {
    const cred = await createUserWithEmailAndPassword(getAuth(tmp), email, password);
    const uid = cred.user.uid;
    await signOut(getAuth(tmp));
    const prev = existing.exists() ? existing.data().uid : null;
    const old = prev ? (await getDoc(doc(db, 'users', prev))).data() || {} : {};
    await setDoc(doc(db, 'users', uid), {
      username: old.username || username.trim(), username_lc: lc, email, role: old.role || extra.role || 'Officer',
      salary: old.salary ?? (Number(extra.salary) || 0), active: true, created_at: nowText(), last_login: '',
      closed_until: old.closed_until || extra.closed_until || L.addDays(today(), -1), must_change: extra.must_change ?? true,
      role_name: old.role_name || extra.role_name || '',
      department: old.department || extra.department || '', dept_lc: L.norm(old.department || extra.department || ''),
    });
    await setDoc(doc(db, 'usernames', lc), { email, uid, n });
    if (prev) await updateDoc(doc(db, 'users', prev), { active: false, replaced_by: uid });
    return uid;
  } finally { await deleteApp(tmp); }
}

/** Rename a user everywhere: login name, tasks (column 1st), saved history, today's ticks. */
async function renameUser(u, newName) {
  const oldLc = u.username_lc, newLc = L.norm(newName);
  if (newLc !== oldLc) {
    const taken = await getDoc(doc(db, 'usernames', newLc));
    if (taken.exists()) throw new Error(`The name "${newName}" is already used by another login.`);
  }
  const map = await getDoc(doc(db, 'usernames', oldLc));
  const upd = async (col) => {
    const snap = await getDocs(query(collection(db, col), where('user_lc', '==', oldLc)));
    for (let i = 0; i < snap.docs.length; i += 400) {
      const b = writeBatch(db);
      snap.docs.slice(i, i + 400).forEach((d) => b.update(d.ref, { user: newName, user_lc: newLc }));
      await b.commit();
    }
    return snap.size;
  };
  const tasks = await upd('tasks');
  const records = await upd('records');
  await upd('marks');
  await upd('evidence');
  await upd('task_log');
  await updateDoc(doc(db, 'users', u.uid), { username: newName, username_lc: newLc });
  if (newLc !== oldLc) {
    await setDoc(doc(db, 'usernames', newLc), map.exists() ? map.data() : { email: u.email, uid: u.uid, n: 0 });
    await deleteDoc(doc(db, 'usernames', oldLc));
  }
  log('RENAME_USER', `${u.username} -> ${newName}`);
  await Promise.all([loadTasks(true), loadUsers()]);
  clearCache();
  return { tasks, records };
}

async function renderUsers() {
  await loadUsers();
  const known = new Set(S.users.map((u) => u.username_lc));
  const missing = [...new Set(S.tasks.map((t) => t.user).filter((u) => u && !known.has(L.norm(u))))];
  const cnt = (lc) => S.tasks.filter((t) => t.user_lc === lc && !t.hidden).length;
  const live = S.users.filter((u) => !u.replaced_by);
  mount('users', `<div class="row g-2"><div class="col-lg-8"><div class="panel"><h6>Users</h6>
    ${missing.length ? `<div class="alert alert-warning py-2 small">Names in column 1st that have no login yet (${missing.length}): <b>${esc(missing.join(', '))}</b>. Add them on the right (pick from the Username list) — or give their tasks to another user in Task Manager.</div>` : ''}
    <div class="table-wrap"><table class="table table-sm table-bordered tbl mb-0"><thead><tr><th>Username</th><th>Role</th><th>Head of</th><th>Monthly Salary</th><th>Active</th><th>Active tasks</th><th>Last login</th><th></th></tr></thead><tbody>
    ${live.map((u, i) => `<tr class="${u.active ? '' : 'hidden-row'}"><td><b>${esc(u.username)}</b></td><td>${esc(L.roleNameOf(u))}<div class="small muted">${esc(L.pagesFor(u, S.roles).map((k) => (L.PAGES.find(([p]) => p === k) || [k, k])[1]).join(', '))}</div></td><td>${u.role === 'Head' ? esc(u.department) : ''}</td><td>${money(u.salary)}</td><td>${u.active ? 'Y' : 'N'}</td><td>${cnt(u.username_lc)}</td><td class="small">${esc(u.last_login || '')}</td><td><button class="btn btn-sm btn-outline-primary py-0" data-i="${i}">Edit</button></td></tr>`).join('')}
    </tbody></table></div></div></div>
    <div class="col-lg-4"><form class="panel" id="uf"><h6 id="ufT">Add User</h6>
      <label class="form-label small fw-bold">Username (same name as column 1st of the tasks — can be renamed)</label><input name="username" list="dlNames" class="form-control form-control-sm mb-2" required autocomplete="off">
      <datalist id="dlNames">${missing.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
      <label class="form-label small fw-bold">Role <span class="muted fw-normal">(decides which pages the user sees — Settings → Roles &amp; pages)</span></label><select name="role_name" id="ufRole" class="form-select form-select-sm mb-1">${S.roles.map((r) => `<option value="${esc(r.name)}">${esc(r.name)} — ${esc(L.BASE_LABEL[r.base].split(' (')[0])}</option>`).join('')}</select>
      <div class="small muted mb-2" id="ufPages"></div>
      <div id="ufDept" class="d-none"><label class="form-label small fw-bold">Head of department <span class="muted fw-normal">(sees every officer of this department)</span></label><select name="department" class="form-select form-select-sm mb-2">${opt(L.listings(S.tasks).depart, '', '— select —')}</select></div>
      <label class="form-label small fw-bold">Monthly Salary (for % fine)</label><input name="salary" type="number" min="0" class="form-control form-control-sm mb-2">
      <label class="form-label small fw-bold">Password <span class="muted" id="pwHint">(min 6 — user changes it at first login)</span></label><input name="password" class="form-control form-control-sm mb-2" minlength="6">
      <div class="form-check mb-2"><input class="form-check-input" type="checkbox" name="active" id="ufA" checked><label for="ufA" class="form-check-label">Active</label></div>
      <button class="btn btn-primary btn-sm">Save User</button> <button type="button" class="btn btn-outline-secondary btn-sm" id="ufNew">New</button>
      <div id="uerr" class="text-danger small mt-2"></div></form></div></div>`);
  let editing = null;   // eslint-disable-line prefer-const
  const f = $('uf');
  const roleOf = (name) => S.roles.find((r) => r.name === name) || S.roles[1];
  const deptBox = () => {
    const r = roleOf(f.role_name.value);
    $('ufDept').classList.toggle('d-none', r.base !== 'Head');
    $('ufPages').textContent = 'Pages: ' + r.pages.map((k) => (L.PAGES.find(([p]) => p === k) || [k, k])[1]).join(', ');
  };
  f.role_name.onchange = deptBox;
  f.role_name.value = 'Officer';
  deptBox();
  $('main').onclick = (ev) => {
    const b = ev.target.closest('[data-i]'); if (!b) return;
    editing = live[+b.dataset.i];
    f.username.value = editing.username; f.username.readOnly = false; f.role_name.value = L.roleNameOf(editing); f.salary.value = editing.salary || 0; f.active.checked = !!editing.active; f.password.value = '';
    f.department.value = editing.department || ''; deptBox();
    $('ufT').textContent = 'Edit ' + editing.username; $('pwHint').textContent = '(blank = keep; filled = reset password)';
  };
  $('ufNew').onclick = () => renderUsers();
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const v = readForm(f);
    v.role = roleOf(v.role_name).base;
    try {
      if (editing) {
        if (editing.uid === S.uid && (v.role !== 'Admin' || !v.active)) throw new Error('You cannot remove your own Admin access.');
        const newName = String(v.username || '').trim();
        if (!newName) throw new Error('Username is required.');
        if (newName !== editing.username) {
          if (!(await askConfirm(`Rename "${editing.username}" to "${newName}"? The new name is used for login, all tasks and all saved history.`, 'Rename'))) return;
          const n = await renameUser(editing, newName);
          toast(`Renamed to ${newName}: ${n.tasks} task(s), ${n.records} history record(s) updated`);
          editing = { ...editing, username: newName, username_lc: L.norm(newName) };
        }
        if (v.role === 'Head' && !v.department) throw new Error('Choose the department this head looks after.');
        await updateDoc(doc(db, 'users', editing.uid), { role: v.role, role_name: v.role_name, salary: Number(v.salary) || 0, active: !!v.active,
          department: v.role === 'Head' ? v.department : '', dept_lc: v.role === 'Head' ? L.norm(v.department) : '' });
        if (v.password) {
          const self = editing.uid === S.uid;
          if (self && !(await askConfirm(`Set a new password for your own login "${editing.username}"? You will be logged out and must log in again with the new password.`, 'Set password'))) return;
          await createLogin(editing.username, v.password, { must_change: !self });
          if (self) { await log('RESET_OWN_PASSWORD', editing.username); toast('Password changed. Please log in again with the new password.'); await signOut(auth); return; }
        }
        log('SAVE_USER', editing.username);
        toast(v.password ? 'User updated and password reset' : 'User updated');
      } else {
        if (!v.password || v.password.length < 6) throw new Error('Password (min 6) is required for a new user.');
        if (known.has(L.norm(v.username))) throw new Error('This username already exists — click Edit instead.');
        if (v.role === 'Head' && !v.department) throw new Error('Choose the department this head looks after.');
        await createLogin(v.username, v.password, { role: v.role, role_name: v.role_name, salary: v.salary, must_change: true,
          ...(v.role === 'Head' ? { department: v.department } : {}) });
        log('ADD_USER', v.username);
        toast('User created');
      }
      renderUsers();
    } catch (e) { $('uerr').textContent = friendly(e); }
  };
}

// ------------------------------------------------------------------ admin: settings, import, backup
function renderSettings() {
  mount('settings', `<div class="row g-2"><div class="col-lg-8">
    <div class="panel"><h6>📘 How performance and the fine are worked out</h6><div class="small" style="line-height:1.7">
      <b>Daily tasks</b> (Target = Daily): ticked = done; not ticked by ${esc(closeLabel())} = <b>FALSE</b> (daily missed).<br>
      <b>Weekly / Fortnightly / Monthly / Quarterly / Yearly</b>: due on the day they show as Y. Not ticked that day → they are <b>not</b> FALSE: they move to the <b>Delayed</b> tab with the days late, until the user marks them Done. Then the done date and days late are saved.<br>
      <b>Triggered</b> (Recurrence = Triggered): shown last on Tasks, tick only when it happens; never due, never FALSE, not counted.<br>
      <b>Points</b>: on time / daily done = 1 · done late = 1 − <code>LATE_CUT_PER_DAY</code>% for every late day (never below 0) · still delayed = <code>PENDING_POINTS</code> · daily missed = 0.<br>
      <b>Performance %</b> = points ÷ tasks due × 100 for the chosen dates.<br>
      <b>Fine</b> — FINE_MODE: <b>PERCENT</b> = monthly salary × the % from <code>FINE_PCT_SLABS</code> for the month's performance (set salary in <b>Users</b>; 0 = none) · <b>TASK</b> = fixed Rs per task not done: <code>TASK_FINE_DAILY</code> for each Daily FALSE, bigger amounts for Weekly / Fortnightly / Monthly / Quarterly-Yearly tasks not done (Delayed or FALSE); done late from the Delayed tab = <code>TASK_FINE_LATE_PCT</code> % of it · <b>BOTH</b> = the two added together. Triggered tasks never get a fine.<br>
      <b>Friday</b>: only <b>RC</b> is off. Companies in <code>WORK_ON_OFF_DAY_COMPANIES</code> (RCG, Modiano, Aero) work on Friday.<br>
      <b>Department Head</b> (Users → role Department Head + department): sees the Tasks, Delayed list and every report of all officers of that department, for follow-up.<br>
      <span class="muted"><b>Example:</b> a month with 200 daily tasks (190 done) and 20 monthly tasks (15 on time, 3 done 4 days late, 2 still delayed): points = 190 + 15 + 3×0.8 + 0 = 207.4 → 207.4 ÷ 220 = 94.3% → grade A → 2% of Rs 50,000 = Rs 1,000 fine.</span>
    </div></div>
    <div class="panel"><h6>👥 Roles &amp; pages <span class="muted fw-normal small">— tick the pages each role can see; give the role to users in <b>Users</b></span></h6>
      <div class="table-wrap"><table class="table table-sm table-bordered tbl mb-2" id="rolesT"><thead><tr><th>Role</th><th>Type</th>${L.PAGES.map(([, l]) => `<th class="text-center small">${esc(l)}</th>`).join('')}<th></th></tr></thead><tbody></tbody></table></div>
      <div class="d-flex gap-2 flex-wrap align-items-center"><input id="rnName" class="form-control form-control-sm" style="max-width:180px" placeholder="New role name">
        <select id="rnBase" class="form-select form-select-sm" style="max-width:260px">${['Officer', 'Head'].map((b) => `<option value="${b}">${esc(L.BASE_LABEL[b])}</option>`).join('')}</select>
        <button type="button" class="btn btn-outline-primary btn-sm no-busy" id="rnAdd">＋ Add role</button><button type="button" class="btn btn-primary btn-sm" id="rSave">Save roles</button></div>
      <div class="small muted mt-1">Admin always sees every page. "Type" decides what the role is allowed to do in the database: Officer-type roles see only their own data; Head-type roles see their whole department. Users see the change after they refresh.</div></div>
    <form class="panel" id="sf"><h6>Performance, fine &amp; day rules</h6>
    <table class="table table-sm table-bordered mb-2"><thead><tr><th>Setting</th><th style="width:38%">Value</th><th>Help</th></tr></thead><tbody>
    ${L.DEFAULT_SETTINGS.map(([k, , note]) => `<tr><td class="small fw-bold">${k}</td><td>${k === 'FINE_MODE' ? `<select name="${k}" class="form-select form-select-sm">${['NONE', 'PERCENT', 'TASK', 'BOTH'].map((m) => `<option ${m === String(S.settings[k]).toUpperCase() ? 'selected' : ''}>${m}</option>`).join('')}</select>` : `<input name="${k}" value="${esc(S.settings[k])}" class="form-control form-control-sm">`}</td><td class="small muted">${esc(note)}</td></tr>`).join('')}
    </tbody></table><button class="btn btn-primary btn-sm">Save Settings</button></form></div>
    <div class="col-lg-4">
      <div class="panel"><h6>Import / update from Google Sheet (.xlsx)</h6><div class="small muted mb-2">Google Sheets → File → Download → Microsoft Excel (.xlsx). The task sheet can have any name (Sort_List, Sheet1 …); it is found by its headers (<b>To-Do</b>, <b>1st</b> …) — the Playbook sheet <b>Sort_List</b> works as it is. Column <b>1st (G)</b> = the user of the task; logins are made by you in <b>Users</b> (the import lists names that have no login yet).<br>Tasks now in database: <b>${S.tasks.length}</b>.</div>
        <div class="d-flex gap-1 mb-2"><button type="button" class="btn btn-outline-success btn-sm flex-fill no-busy" id="btnTplCur">⬇ Template + current tasks</button><button type="button" class="btn btn-outline-secondary btn-sm flex-fill no-busy" id="btnTplNew">⬇ Empty template</button></div>
        <input type="file" id="xf" accept=".xlsx" class="form-control form-control-sm mb-2">
        <div class="form-check small"><input class="form-check-input" type="radio" name="imode" id="im0" value="add" checked><label class="form-check-label" for="im0"><b>Add new tasks only</b> — rows from the file are added; tasks already in the portal stay as they are (same rows are skipped).</label></div>
        <div class="form-check small"><input class="form-check-input" type="radio" name="imode" id="im1" value="tasks"><label class="form-check-label" for="im1"><b>Replace task list</b> — the file becomes the full task list (use "Template + current tasks", edit it, import). Saved history and today's ticks are kept.</label></div>
        <div class="form-check small mb-2"><input class="form-check-input" type="radio" name="imode" id="im2" value="all"><label class="form-check-label" for="im2"><b>Replace everything</b> — delete all tasks AND all saved TRUE/FALSE history, then load the file.</label></div>
        <button class="btn btn-primary btn-sm w-100" id="btnImp">Import</button><div class="progress-log mt-2 d-none" id="ilog"></div></div>
      <div class="panel"><h6>Close a past day</h6><div class="small muted mb-2">For every task due on that date that has no record: Daily → FALSE, Weekly / Monthly … → Delayed. This also happens automatically every night.</div>
        <input type="date" id="cd" class="form-control form-control-sm mb-2"><button class="btn btn-outline-danger btn-sm w-100" id="btnClose">Close this date</button></div>
      <div class="panel"><h6>Duplicate history check</h6><div class="small muted mb-2">Finds TRUE/FALSE records saved twice for the same day, user and check list (e.g. from an import whose Branch column had #REF!). The copy with the real branch is kept.</div>
        <button class="btn btn-outline-secondary btn-sm w-100" id="btnDup">Check for duplicates</button><div class="small mt-2" id="dupOut"></div></div>
      <div class="panel"><h6>Backup</h6><button class="btn btn-outline-success btn-sm w-100" id="btnBak">⬇ Download full backup (Excel)</button></div>
      <div class="panel"><h6>🗄 Archive old data (keeps the database light)</h6>
        <div class="small muted mb-2">Moves everything up to a date out of the database into <b>one archive file</b> on your computer: TRUE/FALSE history, task pictures, <b>Verified</b> audit issues with their pictures, and old logs. Open issues, tasks, users and settings stay. Later, <b>📂 Open archive file</b> on any report page brings it back into the reports.</div>
        <label class="form-label small fw-bold">Archive everything up to and including</label>
        <input type="date" id="arcDate" class="form-control form-control-sm mb-2" value="${L.addDays(L.addDays(today().slice(0, 8) + '01', -1).slice(0, 8) + '01', -1)}" max="${L.addDays(today(), -1)}">
        <button type="button" class="btn btn-outline-primary btn-sm w-100 mb-1 no-busy" id="arcDl">1. ⬇ Download archive file</button>
        <button type="button" class="btn btn-danger btn-sm w-100 no-busy" id="arcDel" disabled>2. 🗑 Delete archived data from the database</button>
        <div class="small mt-2" id="arcOut"></div>
        <div class="small muted mt-1">Keep the file safe (PC + Google Drive / USB). After step 2 that data exists <b>only</b> in the file. Tip: archive month by month, and keep the last 2–3 months in the database.</div></div></div></div>`);
  let roles = S.roles.map((r) => ({ ...r, pages: [...r.pages] }));
  const drawRoles = () => {
    $('rolesT').querySelector('tbody').innerHTML = roles.map((r, i) => `<tr><td><b>${esc(r.name)}</b>${r.builtin ? ' <span class="badge bg-secondary">built-in</span>' : ''}</td><td class="small">${esc(L.BASE_LABEL[r.base].split(' (')[0])}</td>
      ${L.PAGES.map(([k]) => { const ok = L.BASE_PAGES[r.base].includes(k); return `<td class="text-center">${ok ? `<input type="checkbox" class="form-check-input rp" data-r="${i}" data-p="${k}" ${r.pages.includes(k) ? 'checked' : ''} ${r.base === 'Admin' ? 'disabled' : ''}>` : '<span class="muted">—</span>'}</td>`; }).join('')}
      <td>${r.builtin ? '' : `<button type="button" class="btn btn-sm btn-outline-danger py-0 no-busy rdel" data-r="${i}">✕</button>`}</td></tr>`).join('');
  };
  drawRoles();
  $('rolesT').onchange = (ev) => {
    const c = ev.target.closest('.rp'); if (!c) return;
    const r = roles[+c.dataset.r];
    r.pages = c.checked ? [...new Set([...r.pages, c.dataset.p])] : r.pages.filter((p) => p !== c.dataset.p);
  };
  $('rolesT').onclick = (ev) => { const d = ev.target.closest('.rdel'); if (d) { roles.splice(+d.dataset.r, 1); drawRoles(); } };
  $('rnAdd').onclick = () => {
    const name = $('rnName').value.trim();
    if (!name) return toast('Type a role name', 'warning');
    if (roles.some((r) => L.norm(r.name) === L.norm(name))) return toast('This role already exists', 'warning');
    const base = $('rnBase').value;
    roles.push({ name, base, pages: [...L.BASE_PAGES[base]] }); $('rnName').value = ''; drawRoles();
  };
  $('rSave').onclick = async () => {
    const empty = roles.find((r) => !r.pages.length);
    if (empty) return toast(`Role "${empty.name}" has no page ticked.`, 'warning');
    const inUse = S.users.filter((u) => !u.replaced_by && u.role_name && !roles.some((r) => r.name === u.role_name)).map((u) => u.username);
    if (inUse.length) return toast(`Removed role is still given to: ${inUse.join(', ')}. Change them in Users first.`, 'warning');
    try {
      await setDoc(doc(db, 'settings', 'roles'), { list: roles.filter((r) => r.base !== 'Admin').map(({ name, base, pages }) => ({ name, base, pages })), at: nowText(), by: S.prof.username });
      await loadSettings(); log('SAVE_ROLES'); toast('Roles saved — users see the change after a refresh');
    } catch (e) { fail(e); }
  };
  $('sf').onsubmit = async (ev) => {
    ev.preventDefault();
    try { await setDoc(doc(db, 'settings', 'app'), { values: readForm(ev.target) }); await loadSettings(); log('SAVE_SETTINGS'); toast('Settings saved'); } catch (e) { fail(e); }
  };
  $('btnClose').onclick = async () => {
    const d = $('cd').value;
    if (!d) return toast('Pick a date', 'warning');
    if (d >= today()) return toast('Only past dates can be closed.', 'warning');
    if (!await askConfirm(`Close ${d}? Unticked Daily tasks become FALSE, unticked Weekly / Monthly … tasks go to Delayed.`)) return;
    try {
      const recs = await fetchRecords(d, d, null, true);
      const active = new Set(S.users.filter((u) => u.active && !u.replaced_by).map((u) => u.username_lc));
      const out = L.missingForDay(S.groups, recs, d, opts(), active, nowText());
      const b = writeBatch(db);
      for (const r of out) b.set(doc(db, 'records', await recordId(r)), r);
      await b.commit(); clearCache(); log('CLOSE_DAY', `${d} ${out.length}`);
      toast(`${out.length} record(s) added for ${d} (FALSE / Delayed)`);
    } catch (e) { fail(e); }
  };
  // ---- archive: 1) download file  2) delete exactly what is in the file
  let arc = null;
  $('arcDate').onchange = () => { arc = null; $('arcDel').disabled = true; $('arcOut').textContent = ''; };
  $('arcDl').onclick = async () => {
    const cut = $('arcDate').value;
    if (!cut) return toast('Pick a date', 'warning');
    if (cut >= today()) return toast('Only past dates can be archived.', 'warning');
    const btn = $('arcDl'); btn.disabled = true; $('arcDel').disabled = true; arc = null;
    const say = (m) => { $('arcOut').innerHTML = m; };
    try {
      const q = async (col, ...c) => (await getDocs(query(collection(db, col), ...c))).docs.map((d) => ({ id: d.id, ...d.data() }));
      say('Reading history…');
      const records = await q('records', where('date', '<=', cut));
      say(`Reading task pictures… (${records.length} records)`);
      const evidence = await q('evidence', where('date', '<=', cut));
      say('Reading verified audit issues…');
      const issues = (await q('issues', where('status', '==', 'Verified'))).filter((i) => (i.verified_date || '9999') <= cut);
      const fids = [...new Set(issues.flatMap((i) => [...(i.evidence_ids || []), ...(i.dept_evidence_ids || [])]))];
      const issueFiles = [];
      for (let k = 0; k < fids.length; k += 20) {
        say(`Reading issue pictures… ${k}/${fids.length}`);
        const ds = await Promise.all(fids.slice(k, k + 20).map((id) => getDoc(doc(db, 'issue_files', id)).catch(() => null)));
        ds.forEach((d) => { if (d && d.exists()) issueFiles.push({ id: d.id, ...d.data() }); });
      }
      const logs = await q('logs', where('ts', '<=', cut + ' 23:59:59'));
      const taskLog = await q('task_log', where('ts', '<=', cut + ' 23:59:59'));
      const from = records.reduce((m, r) => (!m || r.date < m ? r.date : m), '') || cut;
      const meta = { app: 'playbook-dashboard-archive', version: 1, created_at: nowText(), created_by: S.prof.username, cutoff: cut, from,
        counts: { records: records.length, evidence: evidence.length, issues: issues.length, issue_files: issueFiles.length, logs: logs.length, task_log: taskLog.length } };
      if (!Object.values(meta.counts).some((n) => n)) { say('<span class="text-warning">Nothing to archive up to this date.</span>'); return; }
      // built in parts so large files do not make one huge string
      const arr = (name, list, last) => [`"${name}":[`, list.map((x) => JSON.stringify(x)).join(','), last ? ']' : '],'];
      const head = JSON.stringify(meta).slice(0, -1) + ',';
      const blob = new Blob([head, ...arr('records', records), ...arr('evidence', evidence), ...arr('issues', issues), ...arr('issue_files', issueFiles), ...arr('logs', logs), ...arr('task_log', taskLog, true), '}'], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `playbook_archive_${from}_to_${cut}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      arc = { cut, ids: { records: records.map((x) => x.id), evidence: evidence.map((x) => x.id), issues: issues.map((x) => x.id), issue_files: issueFiles.map((x) => x.id), logs: logs.map((x) => x.id), task_log: taskLog.map((x) => x.id) } };
      const mb = (blob.size / 1048576).toFixed(1);
      log('ARCHIVE_DOWNLOAD', `${from}..${cut} ${JSON.stringify(meta.counts)}`);
      say(`<span class="text-success">✔ Archive file downloaded (${mb} MB): ${records.length} records, ${evidence.length} task pictures, ${issues.length} verified issues, ${issueFiles.length} issue pictures, ${logs.length + taskLog.length} log lines.</span><br>Check that the file is in your Downloads folder, keep a copy, then press step 2.`);
      $('arcDel').disabled = false;
    } catch (e) { say(''); fail(e); } finally { btn.disabled = false; }
  };
  $('arcDel').onclick = async () => {
    if (!arc) return toast('Download the archive file first (step 1).', 'warning');
    const total = Object.values(arc.ids).reduce((n, l) => n + l.length, 0);
    if (!(await askConfirm(`Delete ${total} item(s) up to ${arc.cut} from the database? They will exist ONLY in the archive file you downloaded. This cannot be undone.`, 'Delete from database'))) return;
    const LIMIT = 18000;   // free plan: 20,000 deletes a day
    let done = 0;
    try {
      for (const col of ['issue_files', 'evidence', 'issues', 'records', 'logs', 'task_log']) {
        const ids = arc.ids[col];
        while (ids.length && done < LIMIT) {
          const part = ids.splice(0, Math.min(400, LIMIT - done));
          const b = writeBatch(db); part.forEach((id) => b.delete(doc(db, col, id))); await b.commit();
          done += part.length;
          $('arcOut').innerHTML = `Deleting… ${done} / ${total}`;
        }
      }
      clearCache(); S.closedIssues = null; S.closedLoading = null;
      await log('ARCHIVE_DELETE', `up to ${arc.cut}: ${done} items`);
      const left = Object.values(arc.ids).reduce((n, l) => n + l.length, 0);
      $('arcOut').innerHTML = left ? `<span class="text-warning">${done} deleted. ${left} left because of the free daily limit — press step 2 again tomorrow (keep this page open) or archive the same date again.</span>`
        : `<span class="text-success">✔ ${done} item(s) removed from the database. Open the file with 📂 Open archive file on a report page whenever you need it.</span>`;
      if (!left) { arc = null; $('arcDel').disabled = true; }
    } catch (e) { fail(e); $('arcOut').innerHTML = `<span class="text-danger">Stopped after ${done} deletes: ${esc(friendly(e))}. Press step 2 again to continue.</span>`; }
  };
  $('btnBak').onclick = async () => {
    try {
      await ensureXLSX();
      const wb = XLSX.utils.book_new();
      for (const name of ['tasks', 'records', 'users', 'monthly', 'logs']) {
        const snap = await getDocs(collection(db, name));
        const rows = snap.docs.map((d) => { const x = { id: d.id, ...d.data() }; if (x.rows) x.rows = JSON.stringify(x.rows); return x; });
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ empty: '' }]), name);
      }
      XLSX.writeFile(wb, `playbook_backup_${today()}.xlsx`);
    } catch (e) { fail(e); }
  };
  $('btnDup').onclick = async () => {
    try {
      $('dupOut').textContent = 'Checking…';
      const all = (await getDocs(collection(db, 'records'))).docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }));
      const dupes = L.findDuplicateRecords(all, new Set(S.tasks.map((t) => t.branch)));
      if (!dupes.length) { $('dupOut').innerHTML = '<span class="text-success">No duplicates found ✔</span>'; return; }
      const by = {};
      dupes.forEach((r) => { const k = `${r.user} · branch "${r.branch}"`; by[k] = (by[k] || 0) + 1; });
      $('dupOut').innerHTML = `<div class="text-warning mb-1">${dupes.length} duplicate record(s): ${Object.entries(by).map(([k, n]) => `${esc(k)} = ${n}`).join(', ')}</div>
        <button class="btn btn-danger btn-sm w-100" id="btnDupDel">Delete these ${dupes.length} duplicates</button>`;
      $('btnDupDel').onclick = async () => {
        if (!(await askConfirm(`Delete ${dupes.length} duplicate history record(s)? The original records stay.`, 'Delete'))) return;
        for (let i = 0; i < dupes.length; i += 400) { const b = writeBatch(db); dupes.slice(i, i + 400).forEach((r) => b.delete(r.ref)); await b.commit(); }
        log('DELETE_DUPLICATES', dupes.length); clearCache();
        $('dupOut').innerHTML = `<span class="text-success">${dupes.length} duplicate(s) deleted ✔</span>`;
      };
    } catch (e) { fail(e); }
  };
  $('btnTplCur').onclick = () => downloadTemplate(true);
  $('btnTplNew').onclick = () => downloadTemplate(false);
  $('btnImp').onclick = () => importWorkbook($('xf').files[0], document.querySelector('input[name=imode]:checked').value);
}

/** Excel template in exactly the format the import reads: Tasks (+ current tasks), Lists, Instructions. */
async function downloadTemplate(withCurrent) {
  try { await ensureXLSX(); } catch (e) { return fail(e); }
  const wb = XLSX.utils.book_new();
  // the empty template has no rows (examples are on the Instructions sheet, so they are never imported by mistake)
  const rows = withCurrent ? [...S.tasks].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)).map(L.taskToTemplateRow) : [];
  const ws = XLSX.utils.aoa_to_sheet([L.TEMPLATE_HEADERS, ...rows]);
  ws['!cols'] = [14, 14, 40, 30, 18, 14, 14, 16, 13, 16, 12, 11, 13, 10, 10, 30, 30, 18, 14, 9].map((w) => ({ wch: w }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: L.TEMPLATE_HEADERS.length - 1 } }) };
  XLSX.utils.book_append_sheet(wb, ws, 'Tasks');
  const Ls = L.listings(S.tasks, auditorNames(true));
  const lists = { Depart: Ls.depart, 'Sub-Depart': Ls.sub_depart, 'Triggered /Daily Work': Ls.audit_type, Recurrence: L.SHEET_LISTS.recurrence, 'Target (Weekly)': L.SHEET_LISTS.days,
    'Target (date)': L.SHEET_LISTS.dates, 'Target Month': L.SHEET_LISTS.months, Company: Ls.company, 'Branch Name': Ls.branch, '1st (user)': Ls.user };
  const keys = Object.keys(lists), n = Math.max(...keys.map((k) => lists[k].length));
  const lw = XLSX.utils.aoa_to_sheet([keys, ...Array.from({ length: n }, (_, i) => keys.map((k) => lists[k][i] ?? ''))]);
  lw['!cols'] = keys.map(() => ({ wch: 20 }));
  XLSX.utils.book_append_sheet(wb, lw, 'Lists');
  const help = [['How to fill the Tasks sheet'], [''],
    ['• One row = one task (To-Do). Keep row 1 (the headers) exactly as it is; do not rename header cells. The Playbook sheet "Sort_List" can also be imported directly.'],
    ['• Depart, To-Do, 1st, Recurrence, Target Day / Date, Company and Branch Name are needed on every row.'],
    ['• 1st = the user login name (exactly as in Users). 2nd / 3rd = backup names (shown in the task detail).'],
    ['• Recurrence → Target Day / Date:  Daily → Daily   |   Weekly → Sat … Fri   |   Fortnightly / Monthly → date 1–31'],
    ['   Quarterly / Yearly / Seasonal → date 1–31 AND Target Month (1–12 or Jan … Dec)   |   Triggered → any (never due, not counted)'],
    ['• Company: RC, RCG, Modiano, Aero. Branch Name: RC, RCG, Zioso, Modiano, Aero. Only RC is off on Friday.'],
    ['• SOP and Check List: paste the full link (https://…). Hide (Y): Y hides the task.'],
    ['• Allowed values are in the "Lists" sheet.'], [''],
    ['Importing: Dashboard → Settings → Import'],
    ['• Only NEW tasks: fill the Empty template → choose "Add new tasks only". Rows already in the dashboard are skipped.'],
    ['• Change existing tasks: download "Template + current tasks", edit, choose "Replace task list".'],
    ['• Before saving, the import lists any row with a problem (empty user, wrong day/date …) and asks you first.'], [''],
    ['Examples (NOT imported from this sheet):'],
    [L.TEMPLATE_HEADERS.join('  |  ')],
    [['HR', 'Officer_01', 'Attendance sheet check', '', 'Maryam', '', '', 'Daily', 'Daily', 'Daily', '', 'RC', 'RC', '09:10', '19:00', 'https://docs.google.com/…', '', '', '', ''].join('  |  ')],
    [['Accounts', 'Accounts', 'Bank reconciliation', '', 'Aqsa Imran', 'Ali', '', 'Monthly', 'Monthly', '10', '', 'RCG', 'RCG', '', '', 'https://docs.google.com/…', 'https://docs.google.com/…', '', '', ''].join('  |  ')]];
  const hw = XLSX.utils.aoa_to_sheet(help); hw['!cols'] = [{ wch: 120 }];
  XLSX.utils.book_append_sheet(wb, hw, 'Instructions');
  XLSX.writeFile(wb, withCurrent ? `Playbook_Tasks_${today()}.xlsx` : 'Playbook_Tasks_Template.xlsx');
}

async function importWorkbook(file, mode = 'add') {
  const lg = $('ilog'), btn = $('btnImp');      // kept even if the user opens another page meanwhile
  const say = (m) => { lg.classList.remove('d-none'); lg.textContent += m + '\n'; lg.scrollTop = lg.scrollHeight; };
  if (!file) return toast('Choose the .xlsx file first', 'warning');
  const all = mode === 'all', add = mode === 'add';
  if (!await askConfirm(all ? 'REPLACE EVERYTHING: all tasks and all saved TRUE/FALSE history will be deleted and loaded again from the file. Continue?'
    : add ? 'Add the new tasks from this file? Tasks already in the portal stay as they are. Please stay on this page until it says "Done".'
      : 'Replace the task list with this file? Saved history and today\'s ticks are kept. Please stay on this page until it says "Done".')) return;
  btn.disabled = true;
  try {
    say('Reading file…');
    await ensureXLSX();
    const wb = XLSX.read(await file.arrayBuffer(), { cellDates: false });
    const res = L.parseOldWorkbook(
      (s, r, c) => wb.Sheets[s][XLSX.utils.encode_cell({ r: r - 1, c: c - 1 })],
      (s) => (wb.Sheets[s]['!ref'] ? XLSX.utils.decode_range(wb.Sheets[s]['!ref']).e.r + 1 : 0),
      (s) => !!wb.Sheets[s], wb.SheetNames);
    const per = {};
    res.tasks.forEach((t) => { per[t.user] = (per[t.user] || 0) + 1; });
    say(`Sheet "${res.sheet}": ${res.tasks.length} task rows (${Object.entries(per).map(([u, n]) => `${u} ${n}`).join(', ')}), ${res.records.length} history records`);
    if (!res.tasks.length) throw new Error('No task rows found in the file.');
    res.users = res.users.filter((u) => u !== 'Unassigned');
    const probs = L.checkTaskRows(res.tasks);
    if (probs.length) {
      say(`⚠ ${probs.length} problem(s) in the file:\n  ` + probs.slice(0, 40).join('\n  ') + (probs.length > 40 ? `\n  … and ${probs.length - 40} more` : ''));
      if (!await askConfirm(`${probs.length} row problem(s) found (see the list under the Import button). Such tasks may never show in Todays Task. Import anyway?`, 'Import anyway')) { say('Stopped — fix the rows and import again.'); return; }
    }
    const kept = L.carryLinks(res.tasks, S.tasks);
    if (kept) say(`Kept ${kept} SOP / check-list link(s) from the current tasks`);

    if (add) {
      // only rows that are not in the portal yet
      const have = new Set(S.tasks.map(L.taskSig));
      const fresh = res.tasks.filter((t) => { const k = L.taskSig(t); if (have.has(k)) return false; have.add(k); return true; });
      const base = Math.max(0, ...S.tasks.map((x) => x.sort_order || 0));
      fresh.forEach((t, i) => { t.sort_order = base + i + 1; t.created_at = nowText(); t.created_by = S.prof.username + ' (import)'; });
      for (let i = 0; i < fresh.length; i += 450) {
        const b = writeBatch(db); fresh.slice(i, i + 450).forEach((t) => b.set(doc(collection(db, 'tasks')), t)); await b.commit();
      }
      say(`Task list: ${fresh.length} new task(s) added, ${res.tasks.length - fresh.length} already in the portal (skipped). Total now ${S.tasks.length + fresh.length}.`);
    } else {
      // tasks: replaced by the file
      const oldTasks = await getDocs(collection(db, 'tasks'));
      for (let i = 0; i < oldTasks.docs.length; i += 450) {
        const b = writeBatch(db); oldTasks.docs.slice(i, i + 450).forEach((d) => b.delete(d.ref)); await b.commit();
      }
      for (let i = 0; i < res.tasks.length; i += 450) {
        const b = writeBatch(db);
        res.tasks.slice(i, i + 450).forEach((t) => b.set(doc(collection(db, 'tasks')), t));
        await b.commit();
      }
      say(`Task list: ${oldTasks.size} old rows replaced by ${res.tasks.length}`);
    }

    // history
    let existing = new Set();
    if (all) {
      const snap = await getDocs(collection(db, 'records'));
      for (let i = 0; i < snap.docs.length; i += 450) {
        const b = writeBatch(db); snap.docs.slice(i, i + 450).forEach((d) => b.delete(d.ref)); await b.commit();
      }
      say(`Deleted ${snap.size} saved records`);
    } else {
      existing = new Set((await getDocs(collection(db, 'records'))).docs.map((d) => d.id));
    }
    const toAdd = [];
    for (const r of res.records) { const id = await recordId(r); if (!existing.has(id)) toAdd.push([id, r]); }
    for (let i = 0; i < toAdd.length; i += 450) {
      const b = writeBatch(db);
      toAdd.slice(i, i + 450).forEach(([id, r]) => b.set(doc(db, 'records', id), r));
      await b.commit();
    }
    say(`History: ${toAdd.length} record(s) added${all ? '' : `, ${res.records.length - toAdd.length} already there (kept as they are)`}`);

    // users: made by the admin in Users (no automatic logins)
    await loadUsers();
    const noLogin = res.users.filter((n) => !S.users.some((x) => x.username_lc === L.norm(n) && !x.replaced_by));
    say(noLogin.length ? `Names with no login yet (${noLogin.length}): ${noLogin.join(', ')} — create them in Users.` : 'Every name already has a login.');
    await Promise.all([loadTasks(true), loadUsers()]);
    clearCache();
    log('IMPORT', `${mode}: ${res.tasks.length} tasks, +${toAdd.length} records, users ${res.users.join(', ')}`);
    say('Done ✔');
    toast(`Import finished: ${res.tasks.length} tasks, users: ${res.users.join(', ')}`);
    route();                                       // refresh whatever page is open now
  } catch (e) { say('ERROR: ' + friendly(e)); fail(e); } finally { btn.disabled = false; }
}

// ------------------------------------------------------------------ password
function renderPassword(force = false) {
  const html = `<div class="panel" style="max-width:400px"><h5>${force ? 'Set your own password' : 'Change Password'}</h5>
    ${force ? '<div class="alert alert-warning py-2 small">You are using a password given by the admin. Please set your own password to continue.</div>' : ''}
    <form id="pf"><input name="old" type="password" class="form-control form-control-sm mb-2" placeholder="Current password" required>
    <input name="n1" type="password" class="form-control form-control-sm mb-2" placeholder="New password (min 6)" minlength="6" required>
    <input name="n2" type="password" class="form-control form-control-sm mb-2" placeholder="Repeat new password" minlength="6" required>
    <button class="btn btn-primary btn-sm">Change</button>${force ? ' <button type="button" class="btn btn-outline-danger btn-sm" id="pfOut">Logout</button>' : ''}<div id="perr" class="text-danger small mt-2"></div></form></div>`;
  if (force) { $('app').innerHTML = `<div class="container py-4">${html}</div>`; $('pfOut').onclick = () => signOut(auth); } else mount('', html);
  $('pf').onsubmit = async (ev) => {
    ev.preventDefault();
    const v = readForm(ev.target);
    try {
      if (v.n1 !== v.n2) throw new Error('New passwords do not match.');
      if (['Audit@123', 'Playbook@123', '123456', 'admin123'].includes(v.n1)) throw new Error('Choose a stronger password.');
      const u = auth.currentUser;
      await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, v.old));
      await updatePassword(u, v.n1);
      if (S.prof.must_change) { await updateDoc(doc(db, 'users', S.uid), { must_change: false }); S.prof.must_change = false; }
      toast('Password changed');
      go('tasks'); if (force) route();
    } catch (e) { $('perr').textContent = friendly(e); }
  };
}

// ------------------------------------------------------------------ router & boot
async function route() {
  if (!S.prof) return;
  if (S.prof.must_change) return renderPassword(true);
  const { path, q } = parseHash();
  const adminOnly = ['admin/tasks', 'admin/task', 'admin/log', 'users', 'settings'];
  try {
    if (path !== 'password' && !S.pages.includes(L.pageOfPath(path))) return go(homePath());
    if (adminOnly.includes(path) && !S.isAdmin) return go(homePath());
    if (path === 'delayed') return await renderDelayed(q);
    if (path === 'report') return await renderReport(q);
    if (path === 'eff') return await renderEff(q);
    if (path === 'monthly') return await renderMonthly(q);
    if (path === 'admin/tasks') return renderAdminTasks(q);
    if (path === 'admin/task') return await renderTaskForm(q);
    if (path === 'admin/log') return await renderTaskLog(q);
    if (path === 'users') return await renderUsers();
    if (path === 'settings') return renderSettings();
    if (path === 'password') return renderPassword(false);
    return await renderTasks(q);
  } catch (e) {
    fail(e);
    if ($('main')) $('main').innerHTML = `<div class="alert alert-danger">${esc(friendly(e))}</div>`;
  }
}
window.addEventListener('hashchange', route);

// New day while the page is open (11 PM, or a computer waking up the next morning):
// 1) the page switches to the new day's tasks at once (nothing from yesterday stays ticked on screen);
// 2) yesterday is saved (ticks -> database, unmarked -> FALSE). If that fails — e.g. the computer just woke
//    up and has no internet yet — it is tried again every minute and as soon as the internet is back.
// The nightly GitHub job (tools/close-day.mjs, 11:05 PM) does the same on the server even when no PC is on.
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
async function checkNewDay() {
  if (!S.prof || !S.day || S.rolling) return;
  const t = today();
  if (t !== S.day) {
    S.day = t;
    clearCache();
    if (S.isDept) { route(); return; }              // department logins have no daily tasks
    S.needClose = true;
    route();                                         // show the new day's tasks straight away
  }
  if (!S.needClose || S.isDept) return;
  if (navigator.onLine === false) return;            // wait for the 'online' event
  S.rolling = true;
  try {
    await withTimeout(Promise.all([loadSettings(), loadTasks(), S.isAdmin ? loadUsers() : Promise.resolve()]), 60000);
    await new Promise((res) => setTimeout(res, Math.random() * 8000));   // spread the load when many PCs are open
    const c = await withTimeout(closeDay(), 180000);
    S.needClose = false;
    if (c.saved || c.falses) toast(`Day closed: ${c.saved} tick(s) saved${c.falses ? `, ${c.falses} unticked task(s) as FALSE / Delayed` : ''}. Tasks of ${t} (${L.dayName(t)}) loaded.`, 'info');
    clearCache();
    if (L.pageOfPath(parseHash().path) !== 'settings') route();
  } catch (e) { console.warn('day close — will retry', e); } finally { S.rolling = false; }
}
setInterval(checkNewDay, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkNewDay(); });
window.addEventListener('online', () => setTimeout(checkNewDay, 3000));
window.addEventListener('focus', () => checkNewDay());
/** New version on the site? (an open tab keeps old code) — reload by itself, at most once per version. */
const APP_V = (new URL(import.meta.url)).searchParams.get('v') || '';
async function checkNewVersion() {
  try {
    const html = await (await fetch('./?nv=' + Date.now(), { cache: 'no-store' })).text();
    const v = (html.match(/app\.js\?v=([\w.]+)/) || [])[1];
    if (v && APP_V && v !== APP_V && sessionStorage.getItem('pbd_reloaded') !== v) { sessionStorage.setItem('pbd_reloaded', v); location.reload(); }
  } catch (e) { /* offline: try later */ }
}
setInterval(checkNewVersion, 5 * 60000);
window.addEventListener('focus', () => checkNewVersion());
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkNewVersion(); });

async function boot(user) {
  try {
    const p = await getDoc(doc(db, 'users', user.uid));
    if (!p.exists() || !p.data().active) { await signOut(auth); return renderLogin('This login is not active. Ask the admin.'); }
    S.uid = user.uid; S.prof = p.data(); S.isAdmin = S.prof.role === 'Admin';
    S.isHead = S.prof.role === 'Head'; S.isDept = false; S.isAuditor = true;
    S.pages = L.pagesFor(S.prof, S.roles);
    $('app').innerHTML = loading;
    await Promise.all([loadSettings(), S.isDept ? Promise.resolve() : loadTasks(), S.isAdmin ? loadUsers() : Promise.resolve()]);
    S.pages = L.pagesFor(S.prof, S.roles);
    if (!S.isAdmin) S.users = [{ uid: S.uid, ...S.prof }];
    updateDoc(doc(db, 'users', S.uid), { last_login: nowText() }).catch(() => {});
    document.title = S.settings.APP_TITLE;
    if (S.isDept) { S.day = today(); route(); return; }
    S.day = today();
    try {
      const c = await withTimeout(closeDay(), 180000);
      if (c.saved || c.falses) toast(`Previous day saved: ${c.saved} tick(s)${c.falses ? `, ${c.falses} unticked task(s) as FALSE / Delayed` : ''}`, 'info');
    } catch (e) { console.warn('day close — will retry', e); S.needClose = true; }
    route();
  } catch (e) { fail(e); renderLogin(friendly(e)); }
}

onAuthStateChanged(auth, (user) => {
  if (S.settingUp) return;          // first-admin setup is still writing the profile
  stopIssueWatch();
  S.prof = null; S.uid = null; S.isAdmin = false; S.isHead = false; S.isDept = false; S.isAuditor = false; clearCache();
  if (user) boot(user); else renderLogin();
});
