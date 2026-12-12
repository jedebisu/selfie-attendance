const express = require('express');
const router = express.Router();
const { pool } = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

// POST /api/field-checks
// Body: { nap_id, selfie_photo_url, site_photo_url, latitude, longitude,
//         accuracy_m, issues: [{type, severity, notes}] }
router.post('/', authenticateToken, async (req, res) => {
  const {
    nap_id,
    selfie_photo_url,
    site_photo_url,
    latitude,
    longitude,
    accuracy_m,
    issues,
  } = req.body;

  if (!nap_id) {
    return res.status(400).json({ error: 'nap_id is required' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO field_checks
        (nap_id, technician_id, selfie_photo_url, site_photo_url,
         latitude, longitude, accuracy_m, issues, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'submitted')
       RETURNING id, created_at`,
      [
        nap_id,
        req.user.id,
        selfie_photo_url || null,
        site_photo_url || null,
        latitude || null,
        longitude || null,
        accuracy_m || null,
        JSON.stringify(issues || []),
      ]
    );
    res.status(201).json({
      id: result.rows[0].id,
      status: 'submitted',
      created_at: result.rows[0].created_at,
    });
  } catch (err) {
    console.error('field-check insert failed:', err);
    res.status(500).json({ error: 'could not save field check' });
  }
});

// GET /api/field-checks — my field checks
router.get('/', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, nap_id, status, issues, created_at, synced_at
       FROM field_checks
       WHERE technician_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('field-check list failed:', err);
    res.status(500).json({ error: 'could not load field checks' });
  }
});

module.exports = router;
