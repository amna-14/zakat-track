// Automated security and functionality tests for Activity 7 (backend) and Activity 8 (final testing).
// Run with:  npm test   (from the server folder)
// It starts its own copy of the server on port 3999 with a temporary database,
// so your real data is not touched.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = 3999;
const BASE = `http://localhost:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'zakattrack-test-'));
const DB_FILE = path.join(TMP, 'test.db');

let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log('  PASS  ' + name); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  ->  ' + detail : '')); }
}

async function call(method, url, { token, body, form, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = typeof body === 'string' ? body : JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, headers: res.headers };
}
const login = async (email, password) => (await call('POST', '/api/auth/login', { body: { email, password } }));
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');

async function main() {
  const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_FILE, UPLOAD_DIR: path.join(TMP, 'uploads'), JWT_SECRET: 'test-secret-'.padEnd(64, 'x') },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  server.stdout.on('data', d => serverLog += d); server.stderr.on('data', d => serverLog += d);
  for (let i = 0; i < 50; i++) {   // wait for the server to start
    try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }

  try {
    console.log('\n1. Login and JWT generation');
    const a = await login('amna@zakattrack.pk', 'Donor@1234');
    const donor = a.data && a.data.token;
    check('Donor login succeeds (200) and returns a JWT', a.status === 200 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(donor || ''), a.status);
    check('Login response does not contain the password or its hash', !/Donor@1234|password_hash|\$2[aby]\$/.test(a.text));
    const ngo = (await login('bilal@zakattrack.pk', 'Ngo@12345')).data.token;
    const ngo2 = (await login('hamza@zakattrack.pk', 'Ngo@12345')).data.token;
    const usman = (await login('usman@zakattrack.pk', 'Donor@5678')).data.token;
    const wrong = await login('amna@zakattrack.pk', 'Wrong@1234');
    check('Wrong password is rejected (401)', wrong.status === 401, wrong.status);
    const ghost = await login('nobody@zakattrack.pk', 'Wrong@1234');
    check('Unknown email gets the same message as a wrong password', ghost.status === 401 && ghost.data.error === wrong.data.error);

    console.log('\n2. Protected endpoint with a valid token');
    const me = await call('GET', '/api/auth/me', { token: donor });
    check('GET /api/auth/me with valid token (200)', me.status === 200 && me.data.user.email === 'amna@zakattrack.pk', me.status);

    console.log('\n3. Missing, invalid or modified tokens are rejected');
    check('No token (401)', (await call('GET', '/api/auth/me')).status === 401);
    check('Random text as token (401)', (await call('GET', '/api/auth/me', { token: 'abc.def.ghi' })).status === 401);
    const [h, , sig] = donor.split('.');
    const payload = JSON.parse(Buffer.from(donor.split('.')[1], 'base64url').toString());
    const tampered = [h, b64({ ...payload, role: 'ngo' }), sig].join('.');
    check('Modified token (role changed to ngo, old signature) (401)', (await call('GET', '/api/beneficiaries', { token: tampered })).status === 401);
    const none = [b64({ alg: 'none', typ: 'JWT' }), b64({ ...payload, role: 'ngo' }), ''].join('.');
    check('Unsigned token with "alg: none" (401)', (await call('GET', '/api/beneficiaries', { token: none + 'x' })).status === 401);
    const expired = require('jsonwebtoken').sign({ role: 'donor' }, 'test-secret-'.padEnd(64, 'x'),
      { algorithm: 'HS256', subject: '1', issuer: 'zakattrack', audience: 'zakattrack-web', jwtid: 'e1', expiresIn: -10 });
    check('Expired token (401)', (await call('GET', '/api/auth/me', { token: expired })).status === 401);
    const otherKey = require('jsonwebtoken').sign({ role: 'ngo' }, 'some-other-secret-key-of-the-attacker-0000000',
      { algorithm: 'HS256', subject: '3', issuer: 'zakattrack', audience: 'zakattrack-web', jwtid: 'e2', expiresIn: 600 });
    check('Token signed with a different secret (401)', (await call('GET', '/api/beneficiaries', { token: otherKey })).status === 401);

    console.log('\n4. Role-based access restrictions');
    check('Donor cannot list beneficiaries (403)', (await call('GET', '/api/beneficiaries', { token: donor })).status === 403);
    const fdDenied = new FormData(); fdDenied.append('name', 'Test Person');
    check('Donor cannot register a beneficiary (403)', (await call('POST', '/api/beneficiaries', { token: donor, form: fdDenied })).status === 403);
    check('NGO cannot view donor history (403)', (await call('GET', '/api/donations/mine', { token: ngo })).status === 403);
    check('NGO cannot make a donation (403)', (await call('POST', '/api/donations', { token: ngo, body: { orgId: 1, type: 'Zakat', amount: 500 } })).status === 403);
    check('Donor cannot change a donation status (403)', (await call('PATCH', '/api/donations/D-1002/status', { token: donor, body: { status: 'Distributed' } })).status === 403);
    check("NGO cannot change another organization's donation (404)", (await call('PATCH', '/api/donations/D-1002/status', { token: ngo2, body: { status: 'Distributed', beneficiaryRef: 'B-001' } })).status === 404);
    const ngo2List = await call('GET', '/api/beneficiaries', { token: ngo2 });
    check("NGO cannot see another organization's beneficiaries", ngo2List.status === 200 && ngo2List.data.beneficiaries.length === 0);

    console.log('\n5a. Module 2 (Donations): submit and retrieve');
    const orgs = (await call('GET', '/api/organizations')).data.organizations;
    const noor = orgs.find(o => o.name === 'Noor Zakat Committee');
    const xss = '<img src=x onerror=alert(1)>';
    const d = await call('POST', '/api/donations', { token: donor, body: { orgId: noor.id, type: 'Zakat', amount: 2500, note: xss, anonymous: true } });
    check('Donor makes a donation (201)', d.status === 201 && /^D-\d+$/.test(d.data.donation.ref), d.status + ' ' + d.text);
    const mine = await call('GET', '/api/donations/mine', { token: donor });
    const saved = mine.data.donations.find(x => x.ref === d.data.donation.ref);
    check('New donation is retrieved from the database', !!saved && saved.amount === 2500);
    check('Script text is stored as plain data (shown with textContent on the page)', saved && saved.note === xss);
    check("Donor sees only their own donations (Usman's D-1005 is hidden)", !mine.data.donations.some(x => x.ref === 'D-1005'));
    check('Usman sees his own donation', (await call('GET', '/api/donations/mine', { token: usman })).data.donations.some(x => x.ref === 'D-1005'));
    check('Amount below 100 rejected (400)', (await call('POST', '/api/donations', { token: donor, body: { orgId: noor.id, type: 'Zakat', amount: 50 } })).status === 400);
    check('Amount as decimal rejected (400)', (await call('POST', '/api/donations', { token: donor, body: { orgId: noor.id, type: 'Zakat', amount: 150.5 } })).status === 400);
    check('Unknown donation type rejected (400)', (await call('POST', '/api/donations', { token: donor, body: { orgId: noor.id, type: 'Bitcoin', amount: 500 } })).status === 400);
    check('Unknown organization rejected (400)', (await call('POST', '/api/donations', { token: donor, body: { orgId: 999, type: 'Zakat', amount: 500 } })).status === 400);
    check('Message over 100 characters rejected (400)', (await call('POST', '/api/donations', { token: donor, body: { orgId: noor.id, type: 'Zakat', amount: 500, note: 'a'.repeat(101) } })).status === 400);
    const recv = await call('GET', '/api/donations/received', { token: ngo });
    const rd = recv.data.donations.find(x => x.ref === d.data.donation.ref);
    check('NGO receives the donation; anonymous donor name hidden', rd && rd.donor === 'Anonymous');
    check('NGO marks donation as received (200)', (await call('PATCH', `/api/donations/${rd.ref}/status`, { token: ngo, body: { status: 'Received by NGO' } })).status === 200);
    check('NGO distributes it to a verified beneficiary (200)', (await call('PATCH', `/api/donations/${rd.ref}/status`, { token: ngo, body: { status: 'Distributed', beneficiaryRef: 'B-002' } })).status === 200);
    const after = (await call('GET', '/api/donations/mine', { token: donor })).data.donations.find(x => x.ref === rd.ref);
    check('Donor sees "Distributed" with beneficiary initials only (I. S.)', after.status === 'Distributed' && after.beneficiary === 'I. S.');
    check('Cannot distribute the same donation twice (409)', (await call('PATCH', `/api/donations/${rd.ref}/status`, { token: ngo, body: { status: 'Distributed', beneficiaryRef: 'B-001' } })).status === 409);

    console.log('\n5b. Module 1 (Beneficiaries): submit and retrieve');
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex');
    const fd = new FormData();
    fd.append('name', 'Ayesha Noor'); fd.append('cnic', '35202-1111111-3'); fd.append('city', 'Lahore');
    fd.append('need', 'Education'); fd.append('reason', 'School fees for two children');
    fd.append('doc', new Blob([png], { type: 'image/png' }), 'fees.png');
    const nb = await call('POST', '/api/beneficiaries', { token: ngo, form: fd });
    check('NGO registers a beneficiary with a PNG document (201)', nb.status === 201 && /^B-\d+$/.test(nb.data.ref), nb.status + ' ' + nb.text);
    const list = await call('GET', '/api/beneficiaries', { token: ngo });
    const row = list.data.beneficiaries.find(x => x.ref === nb.data.ref);
    check('New beneficiary is retrieved from the database', !!row && row.status === 'Pending verification');
    check('CNIC is masked in the list', row && row.cnic === '35202-*******-3');
    const full = await call('GET', `/api/beneficiaries/${nb.data.ref}/cnic`, { token: ngo });
    check('Full CNIC available on request to the same organization', full.data && full.data.cnic === '35202-1111111-3');
    check('Uploaded document can be downloaded by the NGO', (await call('GET', `/api/beneficiaries/${nb.data.ref}/document`, { token: ngo })).status === 200);

    const dup = new FormData();
    for (const [k, v] of [['name', 'Other Person'], ['cnic', '35202-1111111-3'], ['city', 'Lahore'], ['need', 'Food'], ['reason', 'Another reason here']]) dup.append(k, v);
    check('Duplicate CNIC rejected (409)', (await call('POST', '/api/beneficiaries', { token: ngo, form: dup })).status === 409);
    const badf = new FormData();
    for (const [k, v] of [['name', '<script>'], ['cnic', '123'], ['city', 'Paris'], ['need', 'Cars'], ['reason', 'short']]) badf.append(k, v);
    const badr = await call('POST', '/api/beneficiaries', { token: ngo, form: badf });
    check('Invalid name, CNIC, city, need and reason all rejected (400)', badr.status === 400 && ['name', 'cnic', 'city', 'need', 'reason'].every(k => badr.data.fields[k]));
    const fake = new FormData();
    for (const [k, v] of [['name', 'Fake File'], ['cnic', '35202-2222222-4'], ['city', 'Lahore'], ['need', 'Food'], ['reason', 'Testing a fake file']]) fake.append(k, v);
    fake.append('doc', new Blob([Buffer.from('MZ this is really a program')]), 'report.pdf');
    check('Program renamed to .pdf is rejected (400)', (await call('POST', '/api/beneficiaries', { token: ngo, form: fake })).status === 400);
    const exe = new FormData();
    for (const [k, v] of [['name', 'Exe File'], ['cnic', '35202-3333333-5'], ['city', 'Lahore'], ['need', 'Food'], ['reason', 'Testing an exe file']]) exe.append(k, v);
    exe.append('doc', new Blob([Buffer.from('MZ')]), 'virus.exe');
    check('.exe file is rejected (400)', (await call('POST', '/api/beneficiaries', { token: ngo, form: exe })).status === 400);
    const big = new FormData();
    for (const [k, v] of [['name', 'Big File'], ['cnic', '35202-4444444-6'], ['city', 'Lahore'], ['need', 'Food'], ['reason', 'Testing a big file']]) big.append(k, v);
    big.append('doc', new Blob([Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2 * 1024 * 1024 + 10)])]), 'big.pdf');
    check('File over 2 MB is rejected (400)', (await call('POST', '/api/beneficiaries', { token: ngo, form: big })).status === 400);

    console.log('\n6. Registration, password hashing and SQL injection');
    const reg = await call('POST', '/api/auth/register', { body: { name: 'Test Donor', email: 'test.donor@example.com', password: 'Strong@Pass2026' } });
    check('New donor registers (201)', reg.status === 201, reg.status + ' ' + reg.text);
    check('Duplicate email rejected (409)', (await call('POST', '/api/auth/register', { body: { name: 'Test Donor', email: 'test.donor@example.com', password: 'Strong@Pass2026' } })).status === 409);
    check('Weak password rejected by the server (400)', (await call('POST', '/api/auth/register', { body: { name: 'Weak Pass', email: 'weak@example.com', password: 'password' } })).status === 400);
    check('Role cannot be chosen at registration (extra "role":"ngo" ignored)',
      (await call('POST', '/api/auth/register', { body: { name: 'Sneaky User', email: 'sneaky@example.com', password: 'Strong@Pass2026', role: 'ngo' } })).status === 201 &&
      (await login('sneaky@example.com', 'Strong@Pass2026')).data.user.role === 'donor');
    check('New donor can log in', (await login('test.donor@example.com', 'Strong@Pass2026')).status === 200);
    const db = new DatabaseSync(DB_FILE, { readOnly: true });
    const stored = db.prepare('SELECT password_hash FROM users WHERE email = ?').get('test.donor@example.com').password_hash;
    check('Password stored as a bcrypt hash, not plain text', /^\$2[aby]\$12\$/.test(stored) && !stored.includes('Strong@Pass2026'));
    const inj = await login("' OR '1'='1' --@x.com", "' OR '1'='1");
    check("SQL injection in login (' OR '1'='1) does not log in", inj.status !== 200);
    const injDon = await call('POST', '/api/donations', { token: donor, body: { orgId: noor.id, type: 'Zakat', amount: 500, note: "x'); DROP TABLE donations; --" } });
    check('SQL text in a message is saved as plain text; table still exists', injDon.status === 201 && db.prepare('SELECT COUNT(*) AS n FROM donations').get().n > 0);
    db.close();

    console.log('\n7. Safe error messages and logout');
    const badJson = await call('POST', '/api/auth/login', { body: '{"email": broken' });
    check('Broken JSON gives a short message without technical details (400)', badJson.status === 400 && !/at |stack|node_modules|SyntaxError/i.test(badJson.text));
    check('Unknown API route gives JSON 404', (await call('GET', '/api/does-not-exist')).status === 404);
    check('Server files cannot be downloaded (.env.example)', (await call('GET', '/server/.env.example')).status === 404);
    check('Database cannot be downloaded', (await call('GET', '/server/data/zakattrack.db')).status === 404);
    check('Logout succeeds (200)', (await call('POST', '/api/auth/logout', { token: usman })).status === 200);
    check('Token no longer works after logout (401)', (await call('GET', '/api/auth/me', { token: usman })).status === 401);

    // =====================================================================================
    // ACTIVITY 8
    // =====================================================================================
    const db8 = new DatabaseSync(DB_FILE, { readOnly: true });
    const adminLogin = await login('admin@zakattrack.pk', 'Admin@12345');
    const admin = adminLogin.data && adminLogin.data.token;
    const ok = r => (r.data && (r.data.message || r.data.error)) || r.status;

    console.log('\n8a. Activity 8 - Module 1 (Amna): verification, update and delete');
    check('Administrator logs in (200) with role admin', adminLogin.status === 200 && adminLogin.data.user.role === 'admin');
    check('No token cannot open the admin list (401)', (await call('GET', '/api/admin/beneficiaries')).status === 401);
    check('NGO cannot open the admin list (403)', (await call('GET', '/api/admin/beneficiaries', { token: ngo })).status === 403);
    check('Donor cannot open the admin list (403)', (await call('GET', '/api/admin/beneficiaries', { token: donor })).status === 403);
    check('NGO cannot verify its own beneficiary (403)', (await call('PATCH', `/api/admin/beneficiaries/${nb.data.ref}/review`, { token: ngo, body: { decision: 'Verified' } })).status === 403);
    const pend = await call('GET', '/api/admin/beneficiaries?status=pending', { token: admin });
    const prow = pend.data.beneficiaries.find(x => x.ref === nb.data.ref);
    check('Admin sees the new pending beneficiary with masked CNIC and organization', !!prow && prow.cnic === '35202-*******-3' && prow.organization === 'Noor Zakat Committee');
    check('Invalid admin filter rejected (400)', (await call('GET', '/api/admin/beneficiaries?status=<script>', { token: admin })).status === 400);
    const recv8 = (await call('GET', '/api/donations/received', { token: ngo })).data.donations.find(x => x.status === 'Received by NGO');
    check('Aid cannot go to a beneficiary that is still pending (400)',
      (await call('PATCH', `/api/donations/${recv8.ref}/status`, { token: ngo, body: { status: 'Distributed', beneficiaryRef: nb.data.ref } })).status === 400);

    const edited = { name: 'Ayesha Noor Khan', cnic: '35202-1111111-3', city: 'Lahore', need: 'Education', reason: 'School fees for two children, updated' };
    const ed = await call('PATCH', `/api/beneficiaries/${nb.data.ref}`, { token: ngo, body: edited });
    check('NGO edits its pending beneficiary (200)', ed.status === 200, ok(ed));
    const afterEd = (await call('GET', '/api/beneficiaries', { token: ngo })).data.beneficiaries.find(x => x.ref === nb.data.ref);
    check('Edit is saved in the database', afterEd.name === 'Ayesha Noor Khan' && afterEd.status === 'Pending verification');
    const edBad = await call('PATCH', `/api/beneficiaries/${nb.data.ref}`, { token: ngo, body: { ...edited, name: '<img src=x>', cnic: '1' } });
    check('Edit with invalid name and CNIC rejected (400)', edBad.status === 400 && edBad.data.fields.name && edBad.data.fields.cnic);
    check('Edit to a CNIC used by another beneficiary rejected (409)', (await call('PATCH', `/api/beneficiaries/${nb.data.ref}`, { token: ngo, body: { ...edited, cnic: '33100-1234567-2' } })).status === 409);
    check("Other organization's NGO cannot edit it (404)", (await call('PATCH', `/api/beneficiaries/${nb.data.ref}`, { token: ngo2, body: edited })).status === 404);
    check("Other organization's NGO cannot delete it (404)", (await call('DELETE', `/api/beneficiaries/${nb.data.ref}`, { token: ngo2 })).status === 404);
    check('Donor cannot delete a beneficiary (403)', (await call('DELETE', `/api/beneficiaries/${nb.data.ref}`, { token: donor })).status === 403);

    check('Reject without a reason is refused (400)', (await call('PATCH', `/api/admin/beneficiaries/${nb.data.ref}/review`, { token: admin, body: { decision: 'Rejected' } })).status === 400);
    check('Reject reason with HTML is refused (400)', (await call('PATCH', `/api/admin/beneficiaries/${nb.data.ref}/review`, { token: admin, body: { decision: 'Rejected', note: '<script>alert(1)</script>' } })).status === 400);
    check('Unknown decision refused (400)', (await call('PATCH', `/api/admin/beneficiaries/${nb.data.ref}/review`, { token: admin, body: { decision: 'Approved' } })).status === 400);
    const rej = await call('PATCH', `/api/admin/beneficiaries/${nb.data.ref}/review`, { token: admin, body: { decision: 'Rejected', note: 'CNIC on document is not readable' } });
    check('Admin rejects with a reason (200)', rej.status === 200, ok(rej));
    const ngoSees = (await call('GET', '/api/beneficiaries', { token: ngo })).data.beneficiaries.find(x => x.ref === nb.data.ref);
    check('NGO sees "Rejected" and the reason', ngoSees.status === 'Rejected' && ngoSees.review_note === 'CNIC on document is not readable');
    await call('PATCH', `/api/beneficiaries/${nb.data.ref}`, { token: ngo, body: edited });
    check('Editing a rejected record sends it back for verification',
      (await call('GET', '/api/beneficiaries', { token: ngo })).data.beneficiaries.find(x => x.ref === nb.data.ref).status === 'Pending verification');
    check('Admin can download the supporting document (200)', (await call('GET', `/api/admin/beneficiaries/${nb.data.ref}/document`, { token: admin })).status === 200);
    check('Admin verifies the beneficiary (200)', (await call('PATCH', `/api/admin/beneficiaries/${nb.data.ref}/review`, { token: admin, body: { decision: 'Verified' } })).status === 200);
    check('Reviewing it again is refused (409)', (await call('PATCH', `/api/admin/beneficiaries/${nb.data.ref}/review`, { token: admin, body: { decision: 'Rejected', note: 'second try' } })).status === 409);
    check('Verified beneficiary cannot be edited (409)', (await call('PATCH', `/api/beneficiaries/${nb.data.ref}`, { token: ngo, body: edited })).status === 409);
    check('Verified beneficiary cannot be deleted (409)', (await call('DELETE', `/api/beneficiaries/${nb.data.ref}`, { token: ngo })).status === 409);
    check('Newly verified beneficiary can now receive aid (200)',
      (await call('PATCH', `/api/donations/${recv8.ref}/status`, { token: ngo, body: { status: 'Distributed', beneficiaryRef: nb.data.ref } })).status === 200);

    const mk = (name, cnic, file) => { const f = new FormData(); for (const [k, v] of [['name', name], ['cnic', cnic], ['city', 'Multan'], ['need', 'Shelter'], ['reason', 'House damaged in flood']]) f.append(k, v); if (file) f.append('doc', new Blob([Buffer.from('%PDF-1.4 x')]), 'proof.pdf'); return f; };
    const t1 = await call('POST', '/api/beneficiaries', { token: ngo, form: mk('Temp Person', '36302-5555555-1', true) });
    const storedName = db8.prepare('SELECT doc_stored_name FROM beneficiaries WHERE ref = ?').get(t1.data.ref).doc_stored_name;
    const del = await call('DELETE', `/api/beneficiaries/${t1.data.ref}`, { token: ngo });
    check('NGO deletes a pending beneficiary (200)', del.status === 200, ok(del));
    check('Deleted record is gone from the database', !db8.prepare('SELECT 1 FROM beneficiaries WHERE ref = ?').get(t1.data.ref));
    check('Its uploaded file is also removed from disk', !fs.existsSync(path.join(TMP, 'uploads', storedName)));
    check('Deleting it again gives 404', (await call('DELETE', `/api/beneficiaries/${t1.data.ref}`, { token: ngo })).status === 404);
    const t2 = await call('POST', '/api/beneficiaries', { token: ngo, form: mk('Next Person', '36302-6666666-2') });
    check('A deleted reference is never given out again', t2.status === 201 && t2.data.ref !== t1.data.ref, t1.data.ref + ' / ' + t2.data.ref);
    const t3 = await call('POST', '/api/beneficiaries', { token: ngo, form: mk('File Gone', '36302-7777777-3', true) });
    const gone = db8.prepare('SELECT doc_stored_name FROM beneficiaries WHERE ref = ?').get(t3.data.ref).doc_stored_name;
    fs.rmSync(path.join(TMP, 'uploads', gone));
    const dl = await call('GET', `/api/beneficiaries/${t3.data.ref}/document`, { token: ngo });
    check('Missing document file gives 404, not a 500 error', dl.status === 404, dl.status);

    console.log('\n8b. Activity 8 - Module 2 (Bilal): cancel donation and strict input types');
    const nd = await call('POST', '/api/donations', { token: donor, body: { orgId: noor.id, type: 'Sadaqah', amount: 700 } });
    const cancel = await call('PATCH', `/api/donations/${nd.data.donation.ref}/cancel`, { token: donor });
    check('Donor cancels own new donation (200)', cancel.status === 200, ok(cancel));
    check('Status saved as "Cancelled" (record kept, not deleted)', db8.prepare('SELECT status FROM donations WHERE ref = ?').get(nd.data.donation.ref).status === 'Cancelled');
    check('Cancelling twice is refused (409)', (await call('PATCH', `/api/donations/${nd.data.donation.ref}/cancel`, { token: donor })).status === 409);
    check("Donor cannot cancel another donor's donation D-1005 (404)", (await call('PATCH', '/api/donations/D-1005/cancel', { token: donor })).status === 404);
    check('Donation already received by the NGO cannot be cancelled (409)', (await call('PATCH', '/api/donations/D-1002/cancel', { token: donor })).status === 409);
    check('NGO cannot use the donor cancel action (403)', (await call('PATCH', `/api/donations/D-1003/cancel`, { token: ngo })).status === 403);
    check('Cancel without a token (401)', (await call('PATCH', `/api/donations/D-1003/cancel`)).status === 401);
    check('Invalid reference format rejected (400)', (await call('PATCH', `/api/donations/1;DROP TABLE donations/cancel`, { token: donor })).status === 400);
    check('NGO cannot mark a cancelled donation as received (409)', (await call('PATCH', `/api/donations/${nd.data.donation.ref}/status`, { token: ngo, body: { status: 'Received by NGO' } })).status === 409);
    for (const v of [true, [noor.id], String(noor.id) + 'e0', ' ' + noor.id + ' ', { id: noor.id }]) {
      check('orgId of unexpected type ' + JSON.stringify(v) + ' rejected (400)', (await call('POST', '/api/donations', { token: donor, body: { orgId: v, type: 'Zakat', amount: 500 } })).status === 400);
    }
    check('orgId as digit string still works (201)', (await call('POST', '/api/donations', { token: donor, body: { orgId: String(noor.id), type: 'Zakat', amount: 500 } })).status === 201);

    console.log('\n9. Activity 8 - Final security checks (both members)');
    const stores = await call('GET', '/api/donations/mine', { token: donor });
    check('Donor responses contain no CNIC, password hash or email of others', !/\d{5}-\d{7}-\d|password_hash|\$2[aby]\$|usman@/.test(stores.text));
    const hdr = await fetch(BASE + '/dashboard.html');
    check('Pages are sent with Content-Security-Policy and X-Frame-Options', /script-src 'self'/.test(hdr.headers.get('content-security-policy') || '') && hdr.headers.get('x-frame-options') === 'DENY');
    check('Admin token cannot be used after logout (401)', (await call('POST', '/api/auth/logout', { token: admin })).status === 200 &&
      (await call('GET', '/api/admin/beneficiaries', { token: admin })).status === 401);
    check('Very long email is rejected without a server error (400)', (await login('a'.repeat(5000) + '@x.com', 'Donor@1234')).status === 400);
    check('Request body over 10 KB is rejected (413)', (await call('POST', '/api/donations', { token: donor, body: { orgId: 1, type: 'Zakat', amount: 500, note: 'a'.repeat(20000) } })).status === 413);

    // Rate limits last, because they block this IP address for the rest of the run
    let regBlocked = null;
    for (let i = 0; i < 6 && !regBlocked; i++) {
      const r = await call('POST', '/api/auth/register', { body: { name: 'Bot User', email: `bot${i}@spam.pk`, password: 'Bot@123456' } });
      if (r.status === 429) regBlocked = r;
    }
    check('Mass registration from one IP is stopped with 429', !!regBlocked);
    let spray = null, tries = 0;
    for (let i = 0; i < 30 && !spray; i++) { tries++; const r = await login(`victim${i}@zakattrack.pk`, 'Guess@1234'); if (r.status === 429) spray = r; }
    check(`Password spraying across many emails is stopped with 429 (after ${tries} tries)`, !!spray && tries <= 21);
    check('Blocked response tells the client when to retry (Retry-After header)', spray && Number(spray.headers.get('retry-after')) > 0);
    check('While blocked, even the correct password is refused (429)', (await login('amna@zakattrack.pk', 'Donor@1234')).status === 429);
    db8.close();
  } finally {
    server.kill();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  if (failed) { console.log('Server output:\n' + serverLog); process.exitCode = 1; }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
