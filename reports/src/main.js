import './styles.css';
import {
  parseCsv,
  parseBdeTargets,
  parseBspbTargets,
  parseAgentPool,
  computeDashboard,
  detectFeedType,
  groupByColumnLMonth,
  maxLastUpdate,
  monthLabel
} from './compute.js';
import { renderDashboard, PAGES } from './render.js';

const app = document.getElementById('app');
const FEEDS = [
  { url: 'data/validation.csv', required: true },
  // Optional second month (e.g. last month's export) — same routing, keyed by
  // its own data month; powers the Month-vs-Month page from files as well.
  { url: 'data/validation-previous.csv', required: false },
  // Pinned archive months (real files held locally under skip-worktree;
  // GitHub carries small placeholders). Add one line per archived month:
  { url: 'data/validation-october.csv', required: false },
  { url: 'data/bde-targets.csv', required: false },
  { url: 'data/bbsp-targets.csv', required: false },
  { url: 'data/agent-pool.csv', required: false },
  // Auto-normalized monitoring months (gitignored, generated from local Excel copy).
  // Each is a VALIDATION-shaped CSV; detectFeedType routes it automatically.
  { url: 'data/monitoring-jan-2026.csv', required: false },
  { url: 'data/monitoring-feb--2026.csv', required: false },
  { url: 'data/monitoring-mar-2026.csv', required: false },
  { url: 'data/monitoring-apr-2026.csv', required: false },
  { url: 'data/monitoring-may-2026.csv', required: false },
  { url: 'data/monitoring-june-2026.csv', required: false },
  { url: 'data/monitoring-july-2026.csv', required: false },
  { url: 'data/monitoring-august-2026.csv', required: false },
  { url: 'data/monitoring-september-2026.csv', required: false },
  { url: 'data/monitoring-october-2026.csv', required: false },
  { url: 'data/monitoring-november-2026.csv', required: false },
  { url: 'data/monitoring-december-2026.csv', required: false },
  // Work-order dashboard exports (gitignored, real customer data) — fills
  // Aug-Nov 2026 with actual dispatch/installation records.
  { url: 'data/workorders-apr-2026.csv', required: false },
  { url: 'data/workorders-may-2026.csv', required: false },
  { url: 'data/workorders-aug-2026.csv', required: false },
  { url: 'data/workorders-sep-2026.csv', required: false },
  { url: 'data/workorders-oct-2026.csv', required: false },
  { url: 'data/workorders-nov-2026.csv', required: false },
  { url: 'data/workorders-dec-2026.csv', required: false }
];

// ---- state ----
// VALIDATION months are keyed by their own data month (from LAST UPDATE), so
// any number of fed months can coexist; Target/pool feeds are single-slot.
const state = {
  validations: new Map(), // monthLabel -> { rows, asOf, fileName }
  bdeTargets: null,
  bspbTargets: null,
  agentPool: null,
  selectedMonth: null, // null = newest fed month
  activePage: (() => {
    const hash = String(window.location.hash || '').replace('#', '');
    return PAGES.some((p) => p.id === hash) ? hash : 'overview';
  })(),
  filters: { bde: '', bbsp: '', tech: '', search: '' }
};

function showEmptyState(message, hint) {
  app.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  empty.appendChild(Object.assign(document.createElement('div'), { className: 'empty-title', textContent: message }));
  empty.appendChild(Object.assign(document.createElement('div'), { className: 'empty-hint', textContent: hint }));
  app.appendChild(empty);
}

function applyFeed(type, rows, fileName) {
  if (type === 'validation') {
    // Column L (LAST UPDATE) is the Month differentiator: one CSV may carry
    // Sept+Oct+Nov rows together, so split into per-month buckets and feed
    // each as its own month. Falls back to the whole file as one month when
    // Column L has no usable dates.
    const buckets = groupByColumnLMonth(rows);
    if (!buckets.length) {
      // fallback: single bucket keyed by max LAST UPDATE across the file
      const best = maxLastUpdate(rows);
      if (!best) throw new Error('no dates found in this VALIDATION export');
      const label = monthLabel(best);
      state.validations.set(label, { rows, asOf: best, fileName });
      return `VALIDATION for ${label}`;
    }
    let newestAsOf = null, newestLabel = '';
    for (const [key, bucket] of buckets) {
      const header = rows[0];
      const data = [header, ...bucket.rows];
      const label = monthLabel(bucket.asOf);
      state.validations.set(label, { rows: data, asOf: bucket.asOf, fileName });
      if (!newestAsOf || bucket.asOf > newestAsOf) {
        newestAsOf = bucket.asOf;
        newestLabel = label;
      }
    }
    // Newest fed month takes the view by default; a manually picked older
    // month only changes when a NEWER month arrives.
    const selected = state.selectedMonth && state.validations.get(state.selectedMonth);
    if (!selected || newestAsOf > selected.asOf) state.selectedMonth = newestLabel;
    const names = buckets.map(([k]) => k).join(', ');
    return `VALIDATION (${buckets.length} month(s): ${names})`;
  }
  if (type === 'bdeTargets') { state.bdeTargets = parseBdeTargets(rows); return 'TARGETS'; }
  if (type === 'bspbTargets') { state.bspbTargets = parseBspbTargets(rows); return 'BBSP TARGETS'; }
  if (type === 'agentPool') { state.agentPool = parseAgentPool(rows); return 'AGENT POOL'; }
  throw new Error('unknown feed type');
}

function sortedMonths() {
  return [...state.validations.entries()]
    .sort(([, a], [, b]) => b.asOf.getTime() - a.asOf.getTime());
}

function sourceNotes() {
  const notes = sortedMonths().map(([label, feed]) => `${feed.fileName} (${label})`);
  if (state.bdeTargets) notes.push('TARGETS');
  if (state.bspbTargets) notes.push('BBSP TARGETS');
  if (state.agentPool) notes.push('AGENT POOL');
  return notes;
}

function rebuild() {
  const months = sortedMonths(); // newest first

  state.filters = {
    ...state.filters,
    bde: state.agentPool?.bdes.includes(state.filters.bde) ? state.filters.bde : '',
    bbsp: state.agentPool?.bbsps.includes(state.filters.bbsp) ? state.filters.bbsp : ''
  };

  if (!months.length) {
    state.selectedMonth = null;
  }

  const extras = {
    bdeTargets: state.bdeTargets || undefined,
    bspbTargets: state.bspbTargets || undefined,
    agentPool: state.agentPool || undefined
  };

  let current, previous, currentLabel, previousLabel;
  let pastMonths = []; // previous months' results for the Month-on-Month table

  if (months.length) {
    currentLabel = state.selectedMonth && state.validations.has(state.selectedMonth)
      ? state.selectedMonth
      : months[0][0];
    const currentIndex = months.findIndex(([label]) => label === currentLabel);
    const currentEntry = months[currentIndex];

    // previous fed month powers DCOS trend + the vs-month comparison
    const prevEntry = currentIndex + 1 < months.length ? months[currentIndex + 1] : null;
    previous = prevEntry
      ? computeDashboard(prevEntry[1].rows, extras, state.filters)
      : null;
    previousLabel = prevEntry ? prevEntry[0] : null;

    // current month (label passed explicitly so Column L month wins)
    current = computeDashboard(
      currentEntry[1].rows,
      { ...extras, prev: previous },
      state.filters,
      currentLabel
    );

    // past months (up to 2 more) for the Month-on-Month progress table
    const pastEntries = months.slice(currentIndex + 1, currentIndex + 3);
    pastMonths = pastEntries.map(([label, feed]) => ({
      label,
      result: computeDashboard(feed.rows, extras, state.filters, label)
    }));
  } else {
    current = computeDashboard([]);
    previous = null;
    currentLabel = '';
    previousLabel = null;
  }

  const bundle = {
    current,
    previous,
    pastMonths,
    activePage: state.activePage,
    previousLabel
  };

  const handlers = {
    filters: state.filters,
    pool: state.agentPool || { bdes: [], bbsps: [] },
    meta: { monthOptions: months.map(([label]) => label) },
    onFilter: (key, value) => {
      state.filters[key] = value;
      rebuild();
    },
    onReset: () => {
      state.filters = { bde: '', bbsp: '', tech: '', search: '' };
      rebuild();
    },
    onPage: (page) => {
      state.activePage = page;
      rebuild();
    },
    onReload: () => {
      state.validations.clear();
      state.bdeTargets = null;
      state.bspbTargets = null;
      state.agentPool = null;
      state.selectedMonth = null;
      boot();
    },
    onFiles: async (fileList) => {
      await consumeFiles(Array.from(fileList || []));
    },
    onMonth: (label) => {
      if (state.validations.has(label)) {
        state.selectedMonth = label;
        rebuild();
      }
    }
  };

  app.innerHTML = '';
  renderDashboard(app, bundle, handlers);

  const bannerText = sourceNotes().join(' · ');
  const banner = document.createElement('div');
  banner.className = 'feed-banner';
  banner.textContent = bannerText
    ? `FED BY: ${bannerText}`
    : 'No data loaded — drag a VALIDATION CSV onto the page, or use Upload CSV (top right).';
  app.appendChild(banner);
}

async function consumeFile(text, fileName) {
  const rows = parseCsv(text);
  const type = detectFeedType(rows[0]);
  if (!type) throw new Error('unrecognized header row');
  applyFeed(type, rows, fileName);
  rebuild();
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

async function consumeFiles(files) {
  if (!files.length) return;
  const unapplied = [];
  let applied = 0;
  for (const file of files) {
    try {
      await consumeFile(await readFile(file), file.name);
      applied++;
    } catch (error) {
      console.error(`Could not use ${file.name}:`, error);
      unapplied.push(file.name);
    }
  }
  // A refused file must NOT wipe the dashboard when other files in the
  // same batch loaded fine — only nag with a dismissible banner.
  if (applied === 0) {
    showEmptyState(
      'Some files could not be used',
      `Not recognized as a VALIDATION, TARGETS, BBSP TARGETS, or AGENT POOL export: ${unapplied.join(', ')}. Export each tab with File ▸ Download ▸ Comma-separated values.`
    );
  } else if (unapplied.length) {
    const note = document.createElement('div');
    note.className = 'upload-warning';
    note.appendChild(Object.assign(document.createElement('span'), {
      textContent: `Skipped (not a VALIDATION/TARGETS/BBSP TARGETS/AGENT POOL export): ${unapplied.join(', ')}`
    }));
    const close = document.createElement('button');
    close.className = 'upload-warning-close';
    close.setAttribute('aria-label', 'Dismiss');
    close.textContent = '×';
    close.addEventListener('click', () => note.remove());
    note.appendChild(close);
    app.appendChild(note);
  }
}

async function boot() {
  try {
    for (const feed of FEEDS) {
      let response;
      try {
        response = await fetch(feed.url);
      } catch (networkError) {
        continue; // feed not present — that is fine; the shell stays open
      }
      if (!response.ok) continue;
      const rows = parseCsv(await response.text());
      // Route every file by its header shape; the filename is only a hint.
      const type = detectFeedType(rows[0]);
      if (!type) {
        console.warn(`Skipping unrecognized default feed: ${feed.url}`);
        continue;
      }
      applyFeed(type, rows, feed.url.replace('data/', ''));
    }
  } catch (error) {
    console.error('Boot failed:', error);
  }
  rebuild();
}

// Initial load + 15-second auto-refresh
boot();
setInterval(boot, 15000);

// ---- drag & drop: one or many files, each routed by its header shape ----

let dragDepth = 0;
let overlay = null;

function ensureOverlay() {
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.className = 'drop-overlay';
  overlay.textContent = 'Drop your CSV exports (VALIDATION, TARGETS, BBSP TARGETS, AGENT POOL)';
  document.body.appendChild(overlay);
  return overlay;
}

window.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
  event.preventDefault();
  dragDepth += 1;
  ensureOverlay().classList.add('visible');
});

window.addEventListener('dragover', (event) => event.preventDefault());

window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0 && overlay) overlay.classList.remove('visible');
});

window.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  if (overlay) overlay.classList.remove('visible');
  const files = Array.from(event.dataTransfer?.files || []);
  if (files.length) consumeFiles(files);
});