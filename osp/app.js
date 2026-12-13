/* EBISU OSP Field Check Console
 *
 * Plain JavaScript, no framework and no build step — same approach as the
 * NAP Checking site so anyone can read and edit it.
 *
 * Talks to the existing EBISU T&A API on Render:
 *   POST /api/auth/login        -> { user, token }
 *   GET  /api/field-checks/admin -> [ field check, ... ]  (admin only)
 */

// The console runs against production everywhere, except when previewed from
// this Mac (python3 -m http.server), where it uses the local API on port 3001.
// `?api=http://localhost:3011/api` is a local-only escape hatch when 3001 is busy.
const IS_LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const LOCAL_API_OVERRIDE = new URLSearchParams(location.search).get('api');
const API_BASE = IS_LOCAL
  ? (LOCAL_API_OVERRIDE || 'http://localhost:3001/api')
  : 'https://selfie-api-sqgh.onrender.com/api';
const SERVER_URL = API_BASE.replace(/\/api$/, '');

// Keys used in localStorage so a refresh keeps the session.
const TOKEN_KEY = 'osp_token';
const USER_KEY = 'osp_user';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));

// Cloudinary URLs are already absolute. Older records use /uploads/ paths that
// require a token in the query string because <img> cannot send a header.
const photoUrl = (url) => {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  const token = localStorage.getItem(TOKEN_KEY);
  const separator = url.includes('?') ? '&' : '?';
  return `${SERVER_URL}${url}${token ? `${separator}token=${encodeURIComponent(token)}` : ''}`;
};

const formatDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-PH', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit'
  });
};

const initials = (name) =>
  String(name || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');

const ISSUE_LABELS = {
  cabinet_damaged: 'Cabinet damaged',
  port_damaged: 'Port damaged',
  port_dirty: 'Port dirty',
  missing_label: 'Missing label',
  wrong_location: 'Wrong location',
  no_power: 'No power',
  other: 'Other'
};

const issueLabel = (type) =>
  ISSUE_LABELS[type] || String(type || 'Issue').replace(/_/g, ' ');

const severityClass = (severity) => {
  switch (String(severity || '').toLowerCase()) {
    case 'critical': return 'badge-red';
    case 'major':
    case 'high': return 'badge-orange';
    case 'minor':
    case 'low': return 'badge-green';
    default: return 'badge-grey';
  }
};

const statusClass = (status) => {
  switch (String(status || '').toLowerCase()) {
    case 'synced': return 'badge-green';
    case 'submitted': return 'badge-blue';
    case 'draft': return 'badge-grey';
    default: return 'badge-grey';
  }
};

// A field check is "completed" when an admin closed it out; the phone's own
// sync status stays untouched in `status`.
const isResolved = (row) => Boolean(row.resolved_at);

const shortDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
};

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

async function apiFetch(path, options = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  const isLogin = path === '/auth/login';
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    }
  });

  // Session expired or revoked — drop it and let the user sign in again.
  // (A 401 from the login call itself just means a wrong ID or PIN.)
  if (response.status === 401 && !isLogin) {
    clearSession();
    showLogin();
    throw new Error('Your session expired. Please sign in again.');
  }

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(body?.error || `Request failed (${response.status})`);
  }
  return body;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

function saveSession(token, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

function currentUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch {
    return null;
  }
}

function showLogin() {
  $('login-view').hidden = false;
  $('app-view').hidden = true;
  closeDrawer();
}

function showConsole(user) {
  $('login-view').hidden = true;
  $('app-view').hidden = false;
  $('user-label').textContent = `${user.name} · ${user.employee_id}`;
  loadFieldChecks();
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let fieldChecks = [];
let selectedRowId = null;

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderStats(rows) {
  const withIssues = rows.filter((row) => (row.issues || []).length > 0).length;
  const technicians = new Set(rows.map((row) => row.employee_id).filter(Boolean));
  const completed = rows.filter(isResolved).length;
  const latest = rows[0]?.created_at;

  $('stat-total').textContent = rows.length;
  $('stat-issues').textContent = withIssues;
  $('stat-techs').textContent = technicians.size;
  $('stat-completed').textContent = completed;
  $('stat-latest').textContent = latest ? formatDate(latest).split(',')[0] : '—';
}

function visibleRows() {
  const query = $('search-input').value.trim().toLowerCase();
  const status = $('status-filter').value;

  return fieldChecks.filter((row) => {
    if (status === 'open' && isResolved(row)) return false;
    if (status === 'completed' && !isResolved(row)) return false;
    if (status && status !== 'open' && status !== 'completed' &&
        String(row.status || '').toLowerCase() !== status) return false;
    if (!query) return true;
    const haystack = [
      row.nap_id,
      row.technician_name,
      row.employee_id
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(query);
  });
}

function renderTable() {
  const rows = visibleRows();

  $('loading').hidden = true;
  $('error-state').hidden = true;
  $('empty-state').hidden = rows.length > 0;
  $('table-wrap').hidden = rows.length === 0;

  $('result-count').textContent =
    rows.length === 1 ? '1 check' : `${rows.length} checks`;

  const body = $('table-body');
  body.innerHTML = rows.map((row) => {
    const issues = row.issues || [];
    const photos = 2 + (row.additional_photo_urls || []).length;
    return `
      <tr>
        <td><span class="nap-id">${escapeHtml(row.nap_id || '—')}</span></td>
        <td>
          <div class="tech-cell">
            <span class="avatar" aria-hidden="true">${escapeHtml(initials(row.technician_name))}</span>
            <span>
              <span class="tech-name">${escapeHtml(row.technician_name || 'Unknown')}</span>
              <span class="tech-id">${escapeHtml(row.employee_id || '')}</span>
            </span>
          </div>
        </td>
        <td>
          <div class="badge-stack">
            <span class="badge ${statusClass(row.status)}">${escapeHtml(row.status || 'unknown')}</span>
            ${isResolved(row) ? '<span class="badge badge-green">Completed</span>' : ''}
          </div>
        </td>
        <td>
          ${issues.length === 0
            ? '<span class="muted">None</span>'
            : `<div class="issue-list">${issues.map((issue) => `
                <span class="badge ${severityClass(issue.severity)}">${escapeHtml(issueLabel(issue.type))}</span>
              `).join('')}</div>`}
        </td>
        <td><span class="photo-count">${photos} photo${photos === 1 ? '' : 's'}</span></td>
        <td>${escapeHtml(formatDate(row.created_at))}</td>
        <td>
          <div class="row-actions">
            <button class="row-open" type="button" data-open="${row.id}">View</button>
            <button class="row-resolve ${isResolved(row) ? 'is-done' : ''}" type="button" data-resolve="${row.id}">
              ${isResolved(row) ? 'Reopen' : 'Mark complete'}
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  // One delegated listener instead of one per row.
  body.onclick = (event) => {
    const openButton = event.target.closest('[data-open]');
    if (openButton) {
      const row = fieldChecks.find((item) => String(item.id) === openButton.dataset.open);
      if (row) openDrawer(row);
      return;
    }

    const resolveButton = event.target.closest('[data-resolve]');
    if (resolveButton) {
      const row = fieldChecks.find((item) => String(item.id) === resolveButton.dataset.resolve);
      if (row) setResolved(row, !isResolved(row), resolveButton);
    }
  };
}

function renderDetail(row) {
  const issues = row.issues || [];
  const additional = row.additional_photo_urls || [];
  const photos = [
    { label: 'Selfie with NAP', url: row.selfie_photo_url },
    { label: 'Site photo', url: row.site_photo_url },
    ...additional.map((url, index) => ({ label: `Port photo ${index + 1}`, url }))
  ].filter((photo) => photo.url);

  const mapLink = row.latitude && row.longitude
    ? `<a class="map-link" href="https://www.openstreetmap.org/?mlat=${encodeURIComponent(row.latitude)}&mlon=${encodeURIComponent(row.longitude)}#map=18/${encodeURIComponent(row.latitude)}/${encodeURIComponent(row.longitude)}" target="_blank" rel="noopener noreferrer">
         Open location on the map ↗
       </a>`
    : '<p class="muted">No GPS coordinates were recorded.</p>';

  $('drawer-title').textContent = row.nap_id || 'Field check';
  $('drawer-body').innerHTML = `
    <div class="detail-meta">
      <div class="meta-box">
        <span>Technician</span>
        <strong>${escapeHtml(row.technician_name || 'Unknown')} (${escapeHtml(row.employee_id || '—')})</strong>
      </div>
      <div class="meta-box">
        <span>Status</span>
        <strong><span class="badge ${statusClass(row.status)}">${escapeHtml(row.status || 'unknown')}</span></strong>
      </div>
      <div class="meta-box">
        <span>Submitted</span>
        <strong>${escapeHtml(formatDate(row.created_at))}</strong>
      </div>
      <div class="meta-box">
        <span>Synced</span>
        <strong>${escapeHtml(formatDate(row.synced_at))}</strong>
      </div>
      <div class="meta-box">
        <span>Resolution</span>
        <strong>${isResolved(row)
          ? `Completed ${escapeHtml(shortDate(row.resolved_at))}${row.resolved_by_name ? ` by ${escapeHtml(row.resolved_by_name)}` : ''}`
          : 'Open — issue not fixed yet'}</strong>
      </div>
    </div>

    <button id="drawer-resolve" class="btn ${isResolved(row) ? 'btn-ghost' : 'btn-primary'} btn-block" type="button"
      data-resolve="${row.id}">
      ${isResolved(row) ? 'Reopen this check' : 'Mark this check as completed'}
    </button>

    <h3>Issues</h3>
    ${issues.length === 0
      ? '<p class="muted">No issues reported — all ports verified.</p>'
      : issues.map((issue) => `
          <div class="issue-row">
            <span class="badge ${severityClass(issue.severity)}">${escapeHtml(issue.severity || 'issue')}</span>
            <span class="badge badge-grey">${escapeHtml(issueLabel(issue.type))}</span>
            ${issue.notes ? `<p>${escapeHtml(issue.notes)}</p>` : ''}
          </div>
        `).join('')}

    <h3>Location</h3>
    ${mapLink}
    ${row.accuracy_m ? `<p class="muted">Accuracy ±${Math.round(row.accuracy_m)} m</p>` : ''}

    <h3>Photos</h3>
    ${photos.length === 0
      ? '<p class="muted">No photos on this submission.</p>'
      : `<div class="photo-grid">
          ${photos.map((photo) => `
            <div>
              <a href="${escapeHtml(photoUrl(photo.url))}" target="_blank" rel="noopener noreferrer">
                <img src="${escapeHtml(photoUrl(photo.url))}" alt="${escapeHtml(photo.label)}" loading="lazy" />
              </a>
              <p class="photo-caption">${escapeHtml(photo.label)}</p>
            </div>
          `).join('')}
        </div>`}
  `;
}

// ---------------------------------------------------------------------------
// Drawer
// ---------------------------------------------------------------------------

function openDrawer(row) {
  selectedRowId = row.id;
  renderDetail(row);
  $('drawer').hidden = false;
  $('drawer-backdrop').hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeDrawer() {
  selectedRowId = null;
  $('drawer').hidden = true;
  $('drawer-backdrop').hidden = true;
  document.body.style.overflow = '';
}

// Small inline banner so a failed save is never silent.
function showFlash(message, kind = 'ok') {
  const flash = $('flash');
  flash.textContent = message;
  flash.className = `flash flash-${kind}`;
  flash.hidden = false;
  window.setTimeout(() => { flash.hidden = true; }, 4000);
}

async function setResolved(row, resolved, button) {
  const idleLabel = resolved ? 'Mark complete' : 'Reopen';

  if (button) {
    button.disabled = true;
    button.textContent = resolved ? 'Completing…' : 'Reopening…';
  }

  try {
    const data = await apiFetch(`/field-checks/${row.id}/resolve`, {
      method: 'PATCH',
      body: JSON.stringify({ resolved })
    });

    row.resolved_at = data.resolved_at;
    row.resolved_by = data.resolved_by;
    row.resolved_by_name = resolved ? (currentUser()?.name || null) : null;

    renderStats(fieldChecks);
    renderTable();
    if (!$('drawer').hidden && String(selectedRowId) === String(row.id)) {
      renderDetail(row);
    }
    showFlash(
      resolved ? 'Marked as completed.' : 'Reopened — this check is open again.',
      'ok'
    );
  } catch (error) {
    showFlash(error.message, 'error');
    if (button) {
      button.disabled = false;
      button.textContent = idleLabel;
    }
  }
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function loadFieldChecks() {
  $('loading').hidden = false;
  $('error-state').hidden = true;
  $('empty-state').hidden = true;
  $('table-wrap').hidden = true;

  try {
    const rows = await apiFetch('/field-checks/admin');
    fieldChecks = Array.isArray(rows) ? rows : [];
    renderStats(fieldChecks);
    renderTable();
  } catch (error) {
    $('loading').hidden = true;
    $('error-state').hidden = false;
    $('error-text').textContent = error.message;
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();

  const employeeId = $('employee-id').value.trim();
  const pin = $('pin').value.trim();
  const errorBox = $('login-error');
  const button = $('login-button');

  errorBox.hidden = true;

  if (!employeeId || !pin) {
    errorBox.textContent = 'Enter your employee ID and PIN.';
    errorBox.hidden = false;
    return;
  }

  button.disabled = true;
  button.textContent = 'Signing in…';

  try {
    const data = await apiFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ employee_id: employeeId, pin })
    });

    if (!data?.user?.is_admin) {
      throw new Error('This console is for administrators only.');
    }

    saveSession(data.token, data.user);
    $('login-form').reset();
    showConsole(data.user);
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Sign in';
  }
});

$('logout-button').addEventListener('click', () => {
  clearSession();
  fieldChecks = [];
  showLogin();
});

$('refresh-button').addEventListener('click', loadFieldChecks);
$('retry-button').addEventListener('click', loadFieldChecks);
$('search-input').addEventListener('input', renderTable);
$('status-filter').addEventListener('change', renderTable);

$('drawer-close').addEventListener('click', closeDrawer);
$('drawer-backdrop').addEventListener('click', closeDrawer);
$('drawer-body').addEventListener('click', (event) => {
  const button = event.target.closest('[data-resolve]');
  if (!button) return;
  const row = fieldChecks.find((item) => String(item.id) === button.dataset.resolve);
  if (row) setResolved(row, !isResolved(row), button);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeDrawer();
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

const savedUser = currentUser();
if (localStorage.getItem(TOKEN_KEY) && savedUser?.is_admin) {
  showConsole(savedUser);
} else {
  showLogin();
}
