require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { pool } = require('./config/database');
const { isValidToken } = require('./middleware/auth');
const rateLimit = require('express-rate-limit');

const attendanceRoutes = require('./routes/attendance');
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const leaveRoutes = require('./routes/leave');
const exportRoutes = require('./routes/export');
const analyticsRoutes = require('./routes/analytics');
const napsRoutes = require('./routes/naps');
const napCheckRoutes = require('./routes/napcheck');
const locationRoutes = require('./routes/location');
const workOrderImportRoutes = require('./routes/workOrderImport');
const workOrdersRoutes = require('./routes/workorders');
const dispatchRoutes = require('./routes/dispatch');
const dispositionRoutes = require('./routes/disposition');
const productivityRoutes = require('./routes/productivity');
const syncRoutes = require('./routes/sync');
const fieldCheckRoutes = require('./routes/fieldChecks');
const { createWorkOrderTables } = require('./config/migrateWorkOrders');
const { scheduleBackups } = require('./utils/backup');
const { schedulePurge } = require('./utils/purge');
const { scheduleAutoClockOut } = require('./utils/autoClockOut');
const { scheduleFsmSync } = require('./utils/fsmSync');

const app = express();
const PORT = process.env.PORT || 3001;

// Behind Render's load balancer: trust the first X-Forwarded-For entry so
// req.ip (used for rate limiting) is the real client, not the proxy.
// Without this every caller shares the proxy's IP and rate limits become a
// single global bucket.
app.set('trust proxy', 1);

// --- Security hardening ---
// Security headers (hand-rolled to avoid adding a helmet dependency).
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Attendance photo <img> tags are loaded cross-origin by the dashboard.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// CORS: only known first-party web origins get browser CORS access.
// Requests without an Origin header (mobile app, curl, server-to-server)
// are not subject to CORS and pass through unchanged.
const ALLOWED_ORIGINS = [
  'https://ewms.ebisudps.com',                   // EWMS dashboard (custom domain)
  'https://selfie-attendance-delta.vercel.app', // HR dashboard (Vercel default URL)
  'https://nap.ebisudps.com',                    // public NAP Checking web app
  'https://doc.ebisudps.com',                    // Dispatch work order console (production)
  'https://osp.ebisudps.com',                    // OSP Field Check console
  'http://localhost:3000',                       // dashboard dev server
  'http://localhost:4173',                       // OSP console local preview
  'http://localhost:5173'                        // dispatch dev server
];
// Extra origins via env, comma separated (e.g. additional dispatch origins).
(process.env.CORS_ORIGINS || '').split(',').forEach((origin) => {
  const trimmed = origin.trim();
  if (trimmed) ALLOWED_ORIGINS.push(trimmed);
});
const VERCEL_ORIGIN_RE = /^https:\/\/[a-z0-9-]+\.vercel\.app$/;

app.use(cors({
  credentials: true,
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const allowed = ALLOWED_ORIGINS.includes(origin) || VERCEL_ORIGIN_RE.test(origin);
    callback(null, allowed);
  }
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Rate limiting (express-rate-limit was already a dependency).
// Generous global cap absorbs abuse without breaking dashboard polling
// (calendar refresh = 12 req/min) or napcheck map panning (own 300/min cap).
const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === 'OPTIONS' || req.path === '/api/health'
});
// Stricter cap on write operations (attendance, leave, users, dispatch).
const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
});
app.use(generalLimiter);
app.use('/api', writeLimiter);

// Static files for uploaded photos (attendance selfies) — auth required.
// Legacy <img> tags cannot send an Authorization header, so a validated
// ?token= query parameter is also accepted (24h expiry still enforced).
app.use('/uploads', (req, res, next) => {
  const headerToken = req.headers.authorization && req.headers.authorization.split(' ')[1];
  const token = headerToken || req.query.token;
  if (!token || !isValidToken(token)) {
    return res.status(401).json({ error: 'Access token required' });
  }
  next();
}, express.static(path.join(__dirname, '../uploads')));

// Option C fast-path: versioned NAP snapshot, served from disk and CDN/edge
// cached. The frontend paints the first load from this, not the slow DB
// /map endpoint. Generated by emit-nap-snapshot.js on every naps:sync; if the
// build can't persist the file (Render free tier), the route falls back to
// building it in-memory on first request and serving that.
const NAP_SNAPSHOT = path.join(__dirname, '../public/nap-snapshot.json');
let memorySnapshot = null; // { json: string, etag: string } fallback

async function buildMemorySnapshot() {
  const { REGION_WHERE, COORD_SAFE, LOW_AVAILABILITY_THRESHOLD, napReportDate } = require('./routes/napcheck');
  const rows = await pool.query(
    `SELECT id, nap_id, dp_nap_lat, dp_nap_long, vacant_lines
     FROM naps WHERE ${REGION_WHERE} AND ${COORD_SAFE}`
  );
  const s = await pool.query(
    `SELECT
       COUNT(*)::int AS total,
       SUM(CASE WHEN vacant_lines IS NULL THEN 1 ELSE 0 END)::int AS unknown,
       SUM(CASE WHEN vacant_lines = 0 THEN 1 ELSE 0 END)::int AS full,
       SUM(CASE WHEN vacant_lines > 0 AND vacant_lines <= ${LOW_AVAILABILITY_THRESHOLD} THEN 1 ELSE 0 END)::int AS warning,
       SUM(CASE WHEN vacant_lines > ${LOW_AVAILABILITY_THRESHOLD} THEN 1 ELSE 0 END)::int AS available
     FROM naps WHERE ${REGION_WHERE} AND ${COORD_SAFE}`
  );
  const sr = s.rows[0];
  const json = JSON.stringify({
    schema: 1,
    generated_at: new Date().toISOString(),
    report_date: napReportDate,
    region: 'visayas',
    total: Number(sr.total),
    summary: { available: Number(sr.available), warning: Number(sr.warning), full: Number(sr.full), unknown: Number(sr.unknown) },
    low_availability_threshold: LOW_AVAILABILITY_THRESHOLD,
    cols: 'min',
    rows: rows.rows.map((r) => [r.id, r.nap_id, r.dp_nap_lat, r.dp_nap_long, r.vacant_lines]),
  });
  memorySnapshot = json;
  console.log('[nap-snapshot] built in-memory:', rows.rows.length, 'rows,', Buffer.byteLength(json), 'bytes');
  return json;
}

// Warm the snapshot at boot: the first visitor after a cold start should
// never pay the ~20-30 s build. Fire-and-forget; the route lazy-builds on
// demand if this hasn't finished yet.
setImmediate(() => {
  buildMemorySnapshot().catch((e) => console.error('[nap-snapshot] boot warm-up failed (route will retry on demand):', e.message));
});

// Mounted at /api/nap-snapshot.json to match the frontend's API_BASE prefix.
app.get('/api/nap-snapshot.json', async (req, res) => {
  try {
    // 1) Disk artifact (preferred — written at build time)
    const st = await fs.promises.stat(NAP_SNAPSHOT).catch(() => null);
    if (st) {
      res.set('Content-Type', 'application/json');
      res.set('Content-Length', st.size);
      res.set('Cache-Control', 'public, max-age=3600, s-maxage=3600');
      fs.createReadStream(NAP_SNAPSHOT).pipe(res);
      return;
    }
    // 2) In-memory fallback: build once from the DB, serve cached. The
    //    frontend cross-checks report_date against the live summary, so
    //    staleness is self-correcting even if this is old.
    const body = memorySnapshot || await buildMemorySnapshot();
    res.set('Content-Type', 'application/json');
    res.set('Content-Length', Buffer.byteLength(body));
    res.set('Cache-Control', 'public, max-age=3600, s-maxage=3600');
    res.send(body);
  } catch (err) {
    console.error('nap-snapshot build failed:', err.message);
    res.status(404).json({ error: 'NAP snapshot unavailable' });
  }
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/leave', leaveRoutes);
app.use('/api/export', exportRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/naps', napsRoutes);
app.use('/api/napcheck', napCheckRoutes);
app.use('/api/location', locationRoutes);
// Work order dispatch system. The import router (static paths) is mounted
// before the main router so /import/* and /export are not captured by /:id.
app.use('/api/workorders', workOrderImportRoutes);
app.use('/api/workorders', workOrdersRoutes);
app.use('/api/dispatch', dispatchRoutes);
app.use('/api/disposition', dispositionRoutes);
app.use('/api/productivity', productivityRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/field-checks', fieldCheckRoutes);

// Health check
app.get('/api/health', async (req, res) => {
  try {
    const dbCheck = await pool.query('SELECT NOW()');
    res.json({
      status: 'ok',
      timestamp: new Date(),
      dbTime: dbCheck.rows[0].now,
      build: process.env.RENDER_GIT_COMMIT ? String(process.env.RENDER_GIT_COMMIT).slice(0, 7) : 'local'
    });
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ 
    error: 'Something went wrong!',
    message: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

// Auto-import NAPs from committed CSV if table is empty
const importNapsIfNeeded = async () => {
  try {
    const countResult = await pool.query('SELECT COUNT(*) FROM naps');
    if (parseInt(countResult.rows[0].count) > 0) {
      console.log('NAPs table has data. Skipping import.');
      return;
    }

    console.log('NAPs table empty. Starting auto-import...');
    const { execSync } = require('child_process');
    const fs = require('fs');
    const path = require('path');
    const readline = require('readline');

    const csvGzPath = path.join(__dirname, 'config/naps_export.csv.gz');
    if (!fs.existsSync(csvGzPath)) {
      console.log('NAP export CSV not found. Skipping import.');
      return;
    }

    const csvPath = csvGzPath.replace('.gz', '');
    execSync(`gunzip -c "${csvGzPath}" > "${csvPath}"`);

    const fileStream = fs.createReadStream(csvPath);
    const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

    const BATCH_SIZE = 2000;
    let imported = 0;
    let batch = [];
    let headerSkipped = false;
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      for await (const line of rl) {
        if (!headerSkipped) { headerSkipped = true; continue; }

        const fields = parseCSVLine(line);
        if (fields.length < 17) continue;

        batch.push(fields);

        if (batch.length >= BATCH_SIZE) {
          await insertBatch(client, batch);
          imported += batch.length;
          batch = [];
          console.log(`NAP import: ${imported} rows...`);
        }
      }

      if (batch.length > 0) {
        await insertBatch(client, batch);
        imported += batch.length;
      }

      await client.query('COMMIT');
      console.log(`NAP import complete: ${imported} rows.`);

      await client.query('CREATE INDEX IF NOT EXISTS idx_naps_coords ON naps(dp_nap_lat, dp_nap_long)');
      await client.query('CREATE INDEX IF NOT EXISTS idx_naps_nap_id ON naps(nap_id)');
      console.log('NAP indexes created.');

      fs.unlinkSync(csvPath);
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('NAP import failed:', err.message);
    } finally {
      client.release();
      if (fs.existsSync(csvPath)) fs.unlinkSync(csvPath);
    }
  } catch (error) {
    console.error('NAP import check failed:', error.message);
  }
};

function parseCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') { inQuotes = !inQuotes; }
    else if (char === ',' && !inQuotes) { result.push(current); current = ''; }
    else { current += char; }
  }
  result.push(current);
  return result;
}

async function insertBatch(client, batch) {
  const values = [];
  const placeholders = [];
  batch.forEach((fields, i) => {
    const offset = i * 17;
    placeholders.push(`(${Array.from({ length: 17 }, (_, j) => `$${offset + j + 1}`).join(',')})`);
    values.push(
      fields[0] || null, fields[1] || null, fields[2] || null,
      fields[3] || null, fields[4] || null,
      parseInt(fields[5]) || 0, parseInt(fields[6]) || 0, parseInt(fields[7]) || 0,
      fields[8] || null, fields[9] || null, fields[10] || null,
      parseFloat(fields[11]) || null, parseFloat(fields[12]) || null,
      fields[13] || null, fields[14] || null, fields[15] || null,
      fields[16] || null
    );
  });
  await client.query(`
    INSERT INTO naps (nap_id, cabinet, location_type, building_served, floors_served,
      working_lines, vacant_lines, total_capacity, cfs_region, city_name, province_name,
      dp_nap_lat, dp_nap_long, naps_status, olt_id, sell_status, barangay_name)
    VALUES ${placeholders.join(',')}
    ON CONFLICT (nap_id) DO NOTHING
  `, values);
}

// Session cleanup: delete expired tokens
const cleanupSessions = async () => {
  try {
    const result = await pool.query('DELETE FROM sessions WHERE expires_at < NOW()');
    if (result.rowCount > 0) {
      console.log(`Cleaned up ${result.rowCount} expired sessions`);
    }
  } catch (error) {
    console.error('Session cleanup error:', error.message);
  }
};

// Ensure test users exist with correct bcrypt hashes (runs on every startup)
const ensureTestUsers = async () => {
  try {
    const bcrypt = require('bcryptjs');
    const salt = await bcrypt.genSalt(10);
    const users = [
      { employee_id: 'EMP001', name: 'John Doe', email: 'john@example.com', pin: '123456', is_admin: true },
      { employee_id: 'EMP002', name: 'Jane Smith', email: 'jane@example.com', pin: '5678', is_admin: false },
      { employee_id: 'EMP003', name: 'Mike Johnson', email: 'mike@example.com', pin: '9012', is_admin: false },
    ];

    for (const user of users) {
      const hashedPin = await bcrypt.hash(user.pin, salt);
      const result = await pool.query(
        `INSERT INTO users (employee_id, name, email, pin, is_admin)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (employee_id) DO UPDATE SET pin = $4, name = $2, is_admin = $5, is_active = true
         RETURNING id, employee_id, LENGTH(pin) as pin_len`,
        [user.employee_id, user.name, user.email, hashedPin, user.is_admin]
      );
      if (result.rows[0]) {
        console.log(`User ${user.employee_id}: pin hash length=${result.rows[0].pin_len}`);
      }
    }

    // Verify one user can authenticate
    const testUser = await pool.query("SELECT pin FROM users WHERE employee_id = 'EMP002'");
    if (testUser.rows.length > 0) {
      const valid = await bcrypt.compare('5678', testUser.rows[0].pin);
      console.log(`Auth verify EMP002/5678: ${valid}`);
    }
    
    console.log('Test users verified.');
  } catch (error) {
    console.error('Ensure users FAILED:', error.message, error.stack);
  }
};

// Start server
const server = app.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);
  
  // Startup tasks
  await cleanupSessions();
  await ensureTestUsers();
  try {
    await createWorkOrderTables();
  } catch (error) {
    console.error('Work order table init failed:', error.message);
  }
  importNapsIfNeeded(); // fire-and-forget, runs in background
  
  // Periodic session cleanup every hour
  setInterval(cleanupSessions, 60 * 60 * 1000);

  // Nightly database backup (runs ~2min after boot if last backup is stale,
  // then re-checked every 6 hours)
  scheduleBackups();

  // Daily purge of GPS pings older than 90 days (keeps DB size bounded;
  // attendance records and photos are never purged)
  schedulePurge();

  // Auto clock-out employees who exceeded MAX_HOURS without clocking out
  scheduleAutoClockOut();

  // Globe FSM ingestion (folder / SFTP / HTTP export pickup). No-op unless
  // FSM_SYNC_ENABLED=true, so deployments without FSM credentials stay inert.
  scheduleFsmSync();
});

// Graceful shutdown
const shutdown = async (signal) => {
  console.log(`\n${signal} received. Shutting down gracefully...`);
  server.close(async () => {
    console.log('HTTP server closed.');
    await pool.end();
    console.log('Database pool closed.');
    process.exit(0);
  });
  
  // Force exit after 10 seconds if graceful shutdown hangs
  setTimeout(() => {
    console.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = app;
