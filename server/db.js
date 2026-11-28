// Database connection (SQLite, built into Node.js 22.13+ as node:sqlite)
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');

const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'zakattrack.db');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

const db = new DatabaseSync(DB_FILE);
const SCHEMA = fs.readFileSync(path.join(__dirname, 'database', 'schema.sql'), 'utf8');

// Run several statements as one unit: all succeed or none are saved
function transaction(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Activity 8: a database made by the Activity 7 version (schema version 0/1) is upgraded in place,
// so existing users, donations and beneficiaries are kept. SQLite cannot change a CHECK rule,
// so the three changed tables are rebuilt and their rows copied across inside one transaction.
function migrate() {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const hasTables = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  if (!hasTables || version >= 2) return;
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON;');
  try {
    transaction(() => {
      for (const i of ['idx_donations_donor', 'idx_donations_org', 'idx_benef_org']) db.exec(`DROP INDEX IF EXISTS ${i}`);
      for (const t of ['users', 'beneficiaries', 'donations']) db.exec(`ALTER TABLE ${t} RENAME TO ${t}_v1`);
      db.exec(SCHEMA);   // creates the new tables (and sets user_version = 2)
      db.exec(`INSERT INTO users (id, name, email, password_hash, role, org_id, created_at)
               SELECT id, name, email, password_hash, role, org_id, created_at FROM users_v1`);
      db.exec(`INSERT INTO beneficiaries (id, ref, org_id, name, cnic, city, need, reason, doc_original_name, doc_stored_name, status, created_by, created_at)
               SELECT id, ref, org_id, name, cnic, city, need, reason, doc_original_name, doc_stored_name, status, created_by, created_at FROM beneficiaries_v1`);
      db.exec(`INSERT INTO donations SELECT * FROM donations_v1`);
      for (const t of ['donations', 'beneficiaries', 'users']) db.exec(`DROP TABLE ${t}_v1`);
    });
    console.log('Database upgraded to the Activity 8 version (schema 2). Existing records were kept.');
  } finally {
    db.exec('PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON;');
  }
}

migrate();
db.exec(SCHEMA);
db.exec('PRAGMA foreign_keys = ON;');

// First start only: add sample organizations, users and records so the app can be demonstrated
function seedIfEmpty() {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
  if (n > 0) return;
  const hash = p => bcrypt.hashSync(p, 12);   // passwords are hashed before they reach the database

  transaction(() => {
    const org = db.prepare('INSERT INTO organizations (name, city, focus) VALUES (?, ?, ?)');
    const alk = org.run('Al-Khidmat Welfare', 'Lahore', 'Food and education aid').lastInsertRowid;
    const noor = org.run('Noor Zakat Committee', 'Faisalabad', 'Widow and orphan support').lastInsertRowid;
    const sehat = org.run('Sehat Care Trust', 'Karachi', 'Medical treatment help').lastInsertRowid;

    const user = db.prepare('INSERT INTO users (name, email, password_hash, role, org_id) VALUES (?, ?, ?, ?, ?)');
    const amna = user.run('Amna', 'amna@zakattrack.pk', hash('Donor@1234'), 'donor', null).lastInsertRowid;
    const usman = user.run('Usman', 'usman@zakattrack.pk', hash('Donor@5678'), 'donor', null).lastInsertRowid;
    const bilal = user.run('Bilal', 'bilal@zakattrack.pk', hash('Ngo@12345'), 'ngo', noor).lastInsertRowid;
    user.run('Hamza', 'hamza@zakattrack.pk', hash('Ngo@12345'), 'ngo', alk);
    user.run('Sara', 'sara@zakattrack.pk', hash('Ngo@12345'), 'ngo', sehat);
    user.run('Admin', 'admin@zakattrack.pk', hash('Admin@12345'), 'admin', null);   // Activity 8: verifies beneficiaries

    const ben = db.prepare(`INSERT INTO beneficiaries (ref, org_id, name, cnic, city, need, reason, status, created_by)
                            VALUES (?, ?, ?, ?, ?, ?, ?, 'Verified', ?)`);
    const zainab = ben.run('B-001', noor, 'Zainab Iqbal', '33100-1234567-2', 'Faisalabad', 'Food', 'Widow with three children, no income', bilal).lastInsertRowid;
    ben.run('B-002', noor, 'Imran Shah', '33100-7654321-5', 'Faisalabad', 'Medical', 'Needs kidney treatment costs', bilal);

    const don = db.prepare(`INSERT INTO donations (ref, donor_id, org_id, type, amount, status, beneficiary_id, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    don.run('D-1001', amna, noor, 'Zakat', 5000, 'Distributed', zainab, '2026-09-12 10:00:00', '2026-09-15 10:00:00');
    don.run('D-1002', amna, noor, 'Sadaqah', 1500, 'Received by NGO', null, '2026-09-20 10:00:00', '2026-09-21 10:00:00');
    don.run('D-1003', amna, alk, 'General charity', 2500, 'Payment confirmed', null, '2026-09-25 10:00:00', '2026-09-25 10:00:00');
    don.run('D-1004', amna, sehat, 'Zakat', 10000, 'Payment confirmed', null, '2026-10-01 10:00:00', '2026-10-01 10:00:00');
    don.run('D-1005', usman, noor, 'Zakat', 20000, 'Received by NGO', null, '2026-09-30 10:00:00', '2026-10-02 10:00:00');
  });
  console.log('Database created and sample data added.');
}
seedIfEmpty();

// Activity 8: a database upgraded from Activity 7 has no administrator yet, so add the demo one
if (!db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) {
  db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'admin@zakattrack.pk', ?, 'admin')")
    .run(bcrypt.hashSync('Admin@12345', 12));
  console.log('Administrator account added (admin@zakattrack.pk).');
}

module.exports = { db, transaction, DB_FILE };
