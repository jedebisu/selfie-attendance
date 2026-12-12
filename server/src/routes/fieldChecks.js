const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/database');
const { processAttendancePhoto } = require('../utils/imageProcessor');
const { isConfigured: isCloudinaryConfigured, uploadPhoto } = require('../config/cloudinary');
const { authenticateToken } = require('../middleware/auth');

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Configure multer for photo uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, path.join(__dirname, '../../uploads'));
  },
  filename: (req, file, cb) => {
    const uniqueName = `${uuidv4()}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  },
});

const fileFilter = (req, file, cb) => {
  if (file.mimetype.startsWith('image/')) {
    cb(null, true);
  } else {
    cb(new Error('Only image files are allowed'), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
});

// POST /api/field-checks/upload-photo
// Uploads a single photo, processes it (resize + timestamp/GPS overlay),
// uploads to Cloudinary, returns the secure URL.
// Body (multipart): photo (file), latitude, longitude, timestamp
router.post('/upload-photo', authenticateToken, upload.single('photo'), async (req, res) => {
  try {
    const photoFile = req.file;
    if (!photoFile) {
      return res.status(400).json({ error: 'photo is required' });
    }

    const { latitude, longitude, timestamp } = req.body;
    const inputPath = photoFile.path;
    const outputPath = path.join(uploadsDir, `processed_${uuidv4()}.jpg`);

    const ts = timestamp ? new Date(timestamp) : new Date();
    const lat = latitude ? parseFloat(latitude) : null;
    const lng = longitude ? parseFloat(longitude) : null;

    await processAttendancePhoto({ inputPath, outputPath, timestamp: ts, latitude: lat, longitude: lng });

    // Clean up the raw upload
    try { fs.unlinkSync(inputPath); } catch (_) {}

    let photoUrl;
    if (isCloudinaryConfigured) {
      photoUrl = await uploadPhoto(outputPath);
    } else {
      // Fallback: serve from local /uploads/ path (ephemeral on Render)
      photoUrl = `/uploads/${path.basename(outputPath)}`;
    }

    // Clean up processed file after upload
    try { fs.unlinkSync(outputPath); } catch (_) {}

    res.json({ photo_url: photoUrl });
  } catch (err) {
    console.error('field-check photo upload failed:', err);
    res.status(500).json({ error: 'could not upload photo' });
  }
});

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
