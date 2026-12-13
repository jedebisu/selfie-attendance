require('dotenv').config();
const { pool } = require('./database');

const createTables = async () => {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');

    // Users table
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        employee_id VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(100) NOT NULL,
        email VARCHAR(100) UNIQUE,
        pin VARCHAR(60) NOT NULL,
        is_active BOOLEAN DEFAULT true,
        is_admin BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Add is_admin column if it doesn't exist (for existing databases)
    await client.query(`
      DO $$ BEGIN
        ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN DEFAULT false;
      EXCEPTION WHEN duplicate_column THEN null;
      END $$;
    `);

    // Widen pin column to fit bcrypt hashes (was VARCHAR(10), needs VARCHAR(60))
    await client.query(`
      DO $$ BEGIN
        ALTER TABLE users ALTER COLUMN pin TYPE VARCHAR(60);
      EXCEPTION WHEN undefined_column THEN null;
            WHEN duplicate_column THEN null;
      END $$;
    `);

    // Attendance records table
    await client.query(`
      CREATE TABLE IF NOT EXISTS attendance (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        photo_url VARCHAR(500),
        original_photo_url VARCHAR(500),
        latitude DECIMAL(10, 8),
        longitude DECIMAL(11, 8),
        location_name VARCHAR(200),
        timestamp TIMESTAMP DEFAULT NOW(),
        status VARCHAR(20) DEFAULT 'clock_in' CHECK (status IN ('clock_in', 'clock_out')),
        device_info JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Allow NULL photo_url so old records with lost files can be cleared
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'attendance' AND column_name = 'photo_url'
            AND is_nullable = 'NO'
        ) THEN
          ALTER TABLE attendance ALTER COLUMN photo_url DROP NOT NULL;
        END IF;
      END $$;
    `);

    // Sessions table for JWT tracking
    await client.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        token VARCHAR(500) NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Indexes for better performance
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_attendance_user_id ON attendance(user_id);
      CREATE INDEX IF NOT EXISTS idx_attendance_timestamp ON attendance(timestamp);
      CREATE INDEX IF NOT EXISTS idx_attendance_status ON attendance(status);
      CREATE INDEX IF NOT EXISTS idx_users_employee_id ON users(employee_id);
    `);

    // Composite index for duplicate-check query (user_id, status, timestamp)
    // Optimizes: "WHERE user_id = ? AND status = ? AND timestamp > ?"
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_attendance_duplicate_check 
        ON attendance(user_id, status, timestamp DESC);
    `);

    // Leave requests table
    await client.query(`
      CREATE TABLE IF NOT EXISTS leave_requests (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        leave_date DATE NOT NULL,
        reason VARCHAR(500) NOT NULL,
        status VARCHAR(20) DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        approved_by INTEGER REFERENCES users(id),
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_leave_user_id ON leave_requests(user_id);
      CREATE INDEX IF NOT EXISTS idx_leave_date ON leave_requests(leave_date);
    `);

    // Composite index for leave balance/overlap queries
    // Optimizes: "WHERE user_id = ? AND status IN ('pending','approved')"
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_leave_balance_check
        ON leave_requests(user_id, status, leave_date);
    `);

    // Multi-day leaves: end_date (nullable = same day as leave_date)
    await client.query(`
      ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS end_date DATE;
    `);
    await client.query(`
      UPDATE leave_requests SET end_date = leave_date WHERE end_date IS NULL;
    `);

    // Leave balance per user (in days)
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS leave_balance INTEGER DEFAULT 4;
    `);
    await client.query(`
      ALTER TABLE users ALTER COLUMN leave_balance SET DEFAULT 4;
    `);

    // Role: employee | hr | ceo (is_admin stays for general admin features)
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) DEFAULT 'employee';
    `);

    // NAP Deployments table
    await client.query(`
      CREATE TABLE IF NOT EXISTS naps (
        id SERIAL PRIMARY KEY,
        nap_id VARCHAR(100) UNIQUE NOT NULL,
        cabinet VARCHAR(100),
        location_type VARCHAR(50),
        building_served VARCHAR(500),
        floors_served TEXT,
        working_lines INTEGER DEFAULT 0,
        vacant_lines INTEGER DEFAULT 0,
        total_capacity INTEGER DEFAULT 0,
        cfs_region VARCHAR(100),
        city_name VARCHAR(100),
        province_name VARCHAR(100),
        dp_nap_lat DECIMAL(10, 8),
        dp_nap_long DECIMAL(11, 8),
        naps_status VARCHAR(50),
        olt_id VARCHAR(100),
        sell_status VARCHAR(50),
        barangay_name VARCHAR(100),
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Add barangay_name column if it doesn't exist (for existing databases)
    await client.query(`
      DO $$ BEGIN
        ALTER TABLE naps ADD COLUMN IF NOT EXISTS barangay_name VARCHAR(100);
      EXCEPTION WHEN duplicate_column THEN null;
      END $$;
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_naps_location ON naps(dp_nap_lat, dp_nap_long);
      CREATE INDEX IF NOT EXISTS idx_naps_city ON naps(city_name);
      CREATE INDEX IF NOT EXISTS idx_naps_status ON naps(naps_status);
      CREATE INDEX IF NOT EXISTS idx_naps_updated_at ON naps(updated_at);
    `);

    // Field checks table (technician on-site NAP checks)
    await client.query(`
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
        additional_photo_urls JSONB DEFAULT '[]'::jsonb,
        status TEXT DEFAULT 'submitted' CHECK (status IN ('submitted', 'synced', 'draft')),
        created_at TIMESTAMP DEFAULT NOW(),
        synced_at TIMESTAMP
      )
    `);

    // Added later: extra port/site photos captured in the mobile Field Check form.
    await client.query(`
      ALTER TABLE field_checks
        ADD COLUMN IF NOT EXISTS additional_photo_urls JSONB DEFAULT '[]'::jsonb;
    `);

    // Added later: an admin can close a field check once the issue is fixed.
    // Kept separate from `status` so the phone's sync state is never overwritten.
    await client.query(`
      ALTER TABLE field_checks
        ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_field_checks_nap_id ON field_checks(nap_id);
      CREATE INDEX IF NOT EXISTS idx_field_checks_tech ON field_checks(technician_id);
      CREATE INDEX IF NOT EXISTS idx_field_checks_status ON field_checks(status);
    `);

    // Location pings table (GPS tracking while clocked in)
    await client.query(`
      CREATE TABLE IF NOT EXISTS location_pings (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        attendance_id INTEGER REFERENCES attendance(id) ON DELETE CASCADE,
        latitude DECIMAL(10, 8) NOT NULL,
        longitude DECIMAL(11, 8) NOT NULL,
        accuracy_m REAL,
        speed_mps REAL,
        battery_pct SMALLINT,
        pinged_at TIMESTAMP NOT NULL DEFAULT NOW(),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_pings_user_time ON location_pings(user_id, pinged_at);
      CREATE INDEX IF NOT EXISTS idx_pings_shift ON location_pings(attendance_id);
    `);

    await client.query('COMMIT');
    console.log('Database tables created successfully!');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Migration failed:', error);
    throw error;
  } finally {
    client.release();
  }
};

// Run migration
createTables()
  .then(() => {
    console.log('Migration completed');
    process.exit(0);
  })
  .catch((error) => {
    console.error('Migration failed:', error);
    process.exit(1);
  });
