const request = require('supertest');
const { pool } = require('../config/database');

describe('field checks route', () => {
  let app;
  let authHeader;

  beforeAll(async () => {
    const express = require('express');
    app = express();
    app.use(express.json());
    app.use('/api/field-checks', require('../routes/fieldChecks'));

    // create a test user
    await pool.query(
      "INSERT INTO users (employee_id, name, pin) VALUES ('EMP-TEST','Test User','hash') ON CONFLICT (employee_id) DO NOTHING"
    );
    const { rows } = await pool.query("SELECT id FROM users WHERE employee_id='EMP-TEST'");
    const jwt = require('jsonwebtoken');
    const token = jwt.sign({ userId: rows[0].id }, 'dev-only-insecure-secret', { expiresIn: '1h' });
    authHeader = `Bearer ${token}`;
    // create a session record so authenticateToken passes
    await pool.query(
      'INSERT INTO sessions (user_id, token, expires_at) VALUES ($1, $2, NOW() + INTERVAL \'1 hour\')',
      [rows[0].id, token]
    );
  });

  afterAll(async () => {
    const token = authHeader.replace('Bearer ', '');
    await pool.query('DELETE FROM sessions WHERE token = $1', [token]);
    await pool.query("DELETE FROM users WHERE employee_id='EMP-TEST'");
    await pool.end();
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
    expect(res.body.created_at).toBeDefined();
  });

  test('GET returns my field checks', async () => {
    const res = await request(app)
      .get('/api/field-checks')
      .set('Authorization', authHeader);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThanOrEqual(1);
  });
});
