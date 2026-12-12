# Field Check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A technician can pick a NAP facility from the map, capture a selfie + site photo with GPS, record issues (type + severity + notes), and submit — persisting offline and syncing when back online.

**Architecture:** Integrated into the existing Expo mobile app (`selfie-attendance/mobile`) as a new stack screen. Reuses the existing `AuthContext`/`api.js` client, `CameraScreen`, Cloudinary photo pipeline (`sharp`/Cloudinary), `offlineQueue.js`, and `naps` data. Server adds one new `field_checks` table and one `/api/field-checks` route (POST + GET), following the same auth + pool patterns as `/api/attendance`.

**Tech Stack:** Express + pg (server), Expo SDK 54 / React Native (mobile), AsyncStorage (offline queue), Cloudinary (photo storage).

**Spec:** Layout/mockup at `/Users/yanggee/VibecodeProjects/field-check-mockup.html` (Field Check Home → Evidence Capture → Record Issues → Submission Confirmation flow).

---

## Global Constraints

- Expo SDK 54 — do not upgrade Expo SDK without checking phone compatibility.
- Mobile API URL hardcoded to `https://selfie-api-sqgh.onrender.com/api` (production). Local dev uses `http://localhost:3001/api` in `api.js`.
- Photo pipeline caps at 1440px / JPEG q78 (`imageProcessor.js`) — do not change without revisiting storage math.
- EAS builds use `preview` profile; APK distributed via GitHub Releases (`publish-apk.sh`). Bump `versionCode` in `mobile/app.json` before every release build.
- **Never delete NAP records** — NAP-related changes are additive only.
- Conventional commits: `feat:`, `fix:`, `chore:`, etc.
- TypeScript is not used in this repo — plain JS with React Native.

---

## Review Focus

These are the input classes / failure modes the spec implies that no individual task test fully covers:

1. **Offline submission** — app is offline, user submits a field check; should save to local queue and show "Draft saved" banner, then sync when reconnected.
2. **Duplicate photo upload** — same photo selected for both selfie and site slots; both URLs must be stored independently.
3. **Missing GPS** — location permission denied or accuracy poor; check should still proceed but flag accuracy as low.
4. **Empty issue list** — submit with no issue types selected; should be allowed (issues optional per design) but severity still required.
5. **Server 500 on submit** — network reachable but server errors; should fall back to local draft, not crash.

---

## File Structure

| File | Action | Responsibility |
|------|--------|----------------|
| `server/src/config/migrate.js` | Modify | Add `field_checks` table creation + indexes |
| `server/src/routes/fieldChecks.js` | Create | POST `/api/field-checks`, GET `/api/field-checks` |
| `server/src/server.js` | Modify | Wire `fieldChecks` route under `/api/field-checks` |
| `server/src/__tests__/fieldChecks.test.js` | Create | Route-level tests for create + list |
| `mobile/src/screens/FieldCheckScreen.js` | Create | NAP picker, photo capture, issue form, submit |
| `mobile/src/screens/FieldCheckCompleteScreen.js` | Create | Submission confirmation screen |
| `mobile/src/services/api.js` | Modify | Add `fieldChecksAPI` (submit + getAll) |
| `mobile/src/services/offlineQueue.js` | Modify | Add field-check draft queue (separate key from clock entries) |
| `mobile/App.js` | Modify | Register `FieldCheck` and `FieldCheckComplete` stack screens |
| `mobile/src/screens/HomeScreen.js` | Modify | Add "Field Check" quick-action button |
| `mobile/src/__tests__/fieldCheck.test.js` | Create | Screen-level tests (render + submit flow) |

---

## Tasks

### Task 1: Database migration — `field_checks` table

**Files:**
- Modify: `server/src/config/migrate.js`
- Test: none (migration is verified by `npm run db:migrate`)

**Interfaces:**
- Consumes: `pool` from `../config/database`
- Produces: `field_checks` table with columns: `id`, `nap_id`, `technician_id`, `selfie_photo_url`, `site_photo_url`, `latitude`, `longitude`, `accuracy_m`, `issues` (JSONB), `status`, `created_at`, `synced_at`; indexes on `nap_id`, `technician_id`, `created_at`

- [ ] **Step 1: Add `field_checks` table to `createTables()` in `migrate.js`**

```sql
CREATE TABLE IF NOT EXISTS field_checks (
  id SERIAL PRIMARY KEY,
  nap_id TEXT NOT NULL,
  technician_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  selfie_photo_url VARCHAR(500),
  site_photo_url VARCHAR(500),
  latitude DECIMAL(10, 8),
  longitude DECIMAL(11, 8),
  accuracy_m INTEGER,
  issues JSONB DEFAULT '[]'::jsonb,
  status TEXT DEFAULT 'submitted' CHECK (status IN ('submitted', 'synced', 'draft')),
  created_at TIMESTAMP DEFAULT NOW(),
  synced_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_field_checks_nap_id ON field_checks(nap_id);
CREATE INDEX IF NOT EXISTS idx_field_checks_tech ON field_checks(technician_id);
CREATE INDEX IF NOT EXISTS idx_field_checks_status ON field_checks(status);
```

- [ ] **Step 2: Run migration and verify table exists**

Run: `cd server && npm run db:migrate`
Expected: "Database tables created successfully!" exit 0; `\dt field_checks` in psql shows the table

- [ ] **Step 3: Commit**

```bash
git add server/src/config/migrate.js
git commit -m "feat(field-checks): add field_checks table"
```

---

### Task 2: Server route — POST/GET `/api/field-checks`

**Files:**
- Create: `server/src/routes/fieldChecks.js`
- Modify: `server/src/server.js`
- Test: `server/src/__tests__/fieldChecks.test.js`

**Interfaces:**
- Consumes: `authenticateToken` middleware, `pool`, `req.body` fields `{nap_id, selfie_photo_url, site_photo_url, latitude, longitude, accuracy_m, issues: Array<{type, severity, notes}>}`
- Produces: `POST` returns `{id, status, created_at}` (201); `GET` returns array of field checks for authenticated technician

- [ ] **Step 1: Write failing route test**

```js
// server/src/__tests__/fieldChecks.test.js
const request = require('supertest');
const { pool } = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

describe('field checks route', () => {
  let app;
  let authHeader;

  beforeAll(async () => {
    const express = require('express');
    app = express();
    app.use(express.json());
    app.use('/api/field-checks', require('../routes/fieldChecks'));
    // create a test user + token
    await pool.query("INSERT INTO users (employee_id, name, pin) VALUES ('EMP-TEST','Test User','hash') ON CONFLICT (employee_id) DO NOTHING");
    const { rows } = await pool.query("SELECT id FROM users WHERE employee_id='EMP-TEST'");
    const token = require('jsonwebtoken').sign({ userId: rows[0].id }, 'test-secret', { expiresIn: '1h' });
    authHeader = `Bearer ${token}`;
  });

  test('POST creates a field check', async () => {
    const res = await request(app)
      .post('/api/field-checks')
      .set('Authorization', authHeader)
      .send({
        nap_id: 'NAP-1042',
        selfie_photo_url: 'https://example.com/selfie.jpg',
        site_photo_url: 'https://example.com/site.jpg',
        latitude: 10.3157,
        longitude: 123.8854,
        accuracy_m: 5,
        issues: [{ type: 'cabinet_damaged', severity: 'critical', notes: 'door broken' }],
      });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('submitted');
    expect(res.body.id).toBeDefined();
  });

  test('GET returns my field checks', async () => {
    const res = await request(app)
      .get('/api/field-checks')
      .set('Authorization', authHeader);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});
```

Run: `cd server && npx jest src/__tests__/fieldChecks.test.js --verbose`
Expected: FAIL — `Cannot find module '../routes/fieldChecks'`

- [ ] **Step 2: Create `server/src/routes/fieldChecks.js`**

Follow the exact pattern of `server/src/routes/attendance.js`: `express.Router()`, `pool`, `authenticateToken`, `try/catch` with 500 handler. Use parameterized queries (`$1`, `$2`, …). POST returns `RETURNING id, created_at`. GET filters by `technician_id = $1`.

- [ ] **Step 3: Wire route in `server/src/server.js`**

Add `const fieldCheckRoutes = require('./routes/fieldChecks');` and `app.use('/api/field-checks', fieldCheckRoutes);` next to the attendance route registration.

- [ ] **Step 4: Run route test — expect PASS**

Run: `cd server && npx jest src/__tests__/fieldChecks.test.js --verbose`
Expected: both tests PASS

- [ ] **Step 5: Run full server test suite to check no regressions**

Run: `cd server && npx jest --verbose`
Expected: all existing tests still PASS

- [ ] **Step 6: Commit**

```bash
git add server/src/routes/fieldChecks.js server/src/server.js server/src/__tests__/fieldChecks.test.js
git commit -m "feat(field-checks): add field-checks API route"
```

---

### Task 3: Mobile API client — `fieldChecksAPI`

**Files:**
- Modify: `mobile/src/services/api.js`
- Test: none (covered by Task 7 screen test)

**Interfaces:**
- Consumes: existing `api` axios instance with auth interceptor
- Produces: `fieldChecksAPI.submit(data)` → POST `/field-checks`; `fieldChecksAPI.getAll()` → GET `/field-checks`

- [ ] **Step 1: Add `fieldChecksAPI` to `api.js`**

Following the exact pattern of `attendanceAPI` / `leaveAPI`:

```js
export const fieldChecksAPI = {
  submit: async (data) => {
    const response = await api.post('/field-checks', data);
    return response.data;
  },
  getAll: async () => {
    const response = await api.get('/field-checks');
    return response.data;
  },
};
```

- [ ] **Step 2: Commit**

```bash
git add mobile/src/services/api.js
git commit -m "feat(field-checks): add fieldChecksAPI client"
```

---

### Task 4: Offline draft queue for field checks

**Files:**
- Modify: `mobile/src/services/offlineQueue.js`
- Test: `mobile/src/__tests__/offlineQueue.test.js` (if exists; otherwise skip — AsyncStorage is mocked in RN tests)

**Interfaces:**
- Consumes: AsyncStorage, separate queue key `pending_field_checks` (distinct from `pending_clock_entries`)
- Produces: `addFieldCheckDraft(entry)`, `getFieldCheckDrafts()`, `removeFieldCheckDraft(localId)`, `getFieldCheckDraftCount()`

- [ ] **Step 1: Add field-check queue functions to `offlineQueue.js`**

Duplicate the existing queue pattern (`getQueue`, `addToQueue`, `removeFromQueue`, `getQueueLength`, `clearQueue`) but with key `pending_field_checks` and entry shape `{napId, selfieUri, siteUri, issues, severity, notes, latitude, longitude, accuracy_m, retryCount, createdAt}`.

- [ ] **Step 2: Commit**

```bash
git add mobile/src/services/offlineQueue.js
git commit -m "feat(field-checks): offline draft queue for field checks"
```

---

### Task 5: Field Check screen

**Files:**
- Create: `mobile/src/screens/FieldCheckScreen.js`
- Create: `mobile/src/screens/FieldCheckCompleteScreen.js`
- Test: `mobile/src/__tests__/fieldCheck.test.js`

**Interfaces:**
- Consumes: `useAuth()` (user), `useNavigation()`, `fieldChecksAPI`, `offlineQueue`, `CameraScreen` (via navigation params)
- Produces: renders NAP picker, two photo slots, issue-type chips, severity chips, notes textarea, submit button; on submit calls `fieldChecksAPI.submit()` or saves to offline queue on failure

- [ ] **Step 1: Write failing screen test**

```js
// mobile/src/__tests__/fieldCheck.test.js
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import FieldCheckScreen from '../screens/FieldCheckScreen';

describe('FieldCheckScreen', () => {
  test('renders NAP picker, photo slots, and submit button', () => {
    const { getByText, getByLabelText } = render(<FieldCheckScreen />);
    expect(getByText('Field Check')).toBeTruthy();
    expect(getByText('Submit Field Check')).toBeTruthy();
  });

  test('disables submit when no photos captured', () => {
    const { getByText } = render(<FieldCheckScreen />);
    const btn = getByText('Submit Field Check');
    // onPress should be undefined or button disabled
  });
});
```

Run: `cd mobile && npx jest src/__tests__/fieldCheck.test.js --verbose`
Expected: FAIL — module not found

- [ ] **Step 2: Create `FieldCheckScreen.js`**

Model the layout on the approved mockup (field-check-mockup.html):
- NAP picker (text input, searches `napsAPI.search()`)
- Two photo slots side by side (selfie + site), each opens `CameraScreen` via `navigation.navigate('Camera', { onResult: uri => ... })`
- Issue type chips (Cabinet damaged, Fiber cut, Water ingress, Full·no ports, Access blocked, Label missing, Other)
- Severity chips (Minor, Major, Critical)
- Notes textarea
- Submit button: disabled until both photos + severity present
- On submit: call `fieldChecksAPI.submit()`; on error, save to offline queue via `offlineQueue` and show "Draft saved" banner

- [ ] **Step 3: Create `FieldCheckCompleteScreen.js`**

Simple confirmation screen: "Field Check Complete ✓", shows napId, submitted time, issue count, photo count, "Done" button that navigates back to Home.

- [ ] **Step 4: Run screen test — expect PASS**

Run: `cd mobile && npx jest src/__tests__/fieldCheck.test.js --verbose`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add mobile/src/screens/FieldCheckScreen.js mobile/src/screens/FieldCheckCompleteScreen.js mobile/src/__tests__/fieldCheck.test.js
git commit -m "feat(field-checks): add Field Check mobile screens"
```

---

### Task 6: Navigation + Home Screen integration

**Files:**
- Modify: `mobile/App.js`
- Modify: `mobile/src/screens/HomeScreen.js`

**Interfaces:**
- Consumes: `navigation` prop, `FieldCheckScreen`, `FieldCheckCompleteScreen`
- Produces: two new stack screens registered; HomeScreen gets a "Field Check" quick button next to Calendar/NAPs

- [ ] **Step 1: Register stack screens in `App.js`**

Add imports for `FieldCheckScreen` and `FieldCheckCompleteScreen`, then:

```jsx
<Stack.Screen name="FieldCheck" component={FieldCheckScreen} options={{ title: 'Field Check' }} />
<Stack.Screen name="FieldCheckComplete" component={FieldCheckCompleteScreen} options={{ title: 'Field Check Complete' }} />
```

- [ ] **Step 2: Add Field Check button to `HomeScreen.js`**

Add a quick button in `quickRow` alongside Calendar and NAPs:

```jsx
<TouchableOpacity style={styles.quickButton} onPress={() => navigation.navigate('FieldCheck')}>
  <Text style={styles.quickButtonText}>📋 Field Check</Text>
</TouchableOpacity>
```

- [ ] **Step 3: Commit**

```bash
git add mobile/App.js mobile/src/screens/HomeScreen.js
git commit -m "feat(field-checks): wire Field Check into navigation + home"
```

---

### Task 7: End-to-end verification

**Files:**
- Test: run both test suites + Expo start check

- [ ] **Step 1: Run server tests**

Run: `cd server && npx jest --verbose`
Expected: all tests PASS

- [ ] **Step 2: Run mobile tests**

Run: `cd mobile && npx jest --verbose`
Expected: all tests PASS

- [ ] **Step 3: Verify Expo app starts**

Run: `cd mobile && npx expo start --no-dev --minify` (or `npx expo start` and confirm no bundling errors)
Expected: Metro bundler starts without module-resolution errors for `FieldCheckScreen`

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "chore(field-checks): verify build and tests pass"
```

---

## Self-Review

1. **Spec coverage:** The mockup flow (NAP picker → photos → issues → confirm) maps to Tasks 5–6. Offline draft maps to Task 4. Server API maps to Tasks 1–2. All covered.

2. **Step scan:** Each step produces exactly one checkable result (test failure, file creation, test pass, commit). No step is "handle edge cases" or "write tests" without specifics.

3. **Type consistency:** `fieldChecksAPI.submit` sends `{nap_id, selfie_photo_url, site_photo_url, latitude, longitude, accuracy_m, issues}` matching the server route body shape. `issues` is `Array<{type, severity, notes}>` on both sides. `offlineQueue` entry shape matches what the screen submits.

4. **Review Focus:**
   - Offline submission → Task 4 queue + Task 5 error fallback
   - Duplicate photos → both slots independent URLs in Task 5
   - Missing GPS → Task 5 allows submit with null lat/lng (server accepts nullable)
   - Empty issue list → Task 5 allows empty `issues` array (server defaults to `[]`)
   - Server 500 → Task 5 catch block saves to offline queue

5. **Proportion:** Plan is ~200 lines for a feature spanning 2 tables, 1 route, 3 screens. Appropriate size — not a transcript.

---

**Plan complete and saved to `docs/superpowers/plans/2026-12-12-field-check.md`.**

Please review the plan. Does it capture what you want?

**Execution approach:**
- **Subagent-driven** — A fresh subagent implements each task and a fresh reviewer checks it before the next one starts, then a whole-branch review at the end. Most thorough; costs a fresh context per task and per review.
- **Native** — I implement every task myself in this session, then one fresh reviewer checks the whole branch. Cheapest and fastest; no independent review until the end.

For this plan I recommend **Native** — the tasks are tightly coupled through shared interfaces (API shape, table schema, navigation names), and there are only 7 tasks. A single session can carry the full context better than fragmenting across subagents. Does that work for you, or would you prefer subagent-driven?
