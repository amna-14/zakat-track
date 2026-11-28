// Activity 8 before/after security probe (W1-W5 in the report).
// Usage from the server folder:  node tests/security-probe.js . 3998
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const dir = process.argv[2], PORT = Number(process.argv[3] || 3998), BASE = `http://localhost:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-probe-'));
async function call(method, url, { token, body, form } = {}) {
  const h = {}; if (token) h.Authorization = 'Bearer ' + token;
  let p; if (form) p = form; else if (body !== undefined) { h['Content-Type'] = 'application/json'; p = JSON.stringify(body); }
  const r = await fetch(BASE + url, { method, headers: h, body: p }); const t = await r.text();
  let d = null; try { d = JSON.parse(t); } catch {} return { status: r.status, data: d, text: t };
}
(async () => {
  const s = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(dir, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_FILE: path.join(TMP, 'p.db'), UPLOAD_DIR: path.join(TMP, 'up'), JWT_SECRET: 'x'.repeat(64) }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
  try {
    const login = (e, p) => call('POST', '/api/auth/login', { body: { email: e, password: p } });
    const donor = (await login('amna@zakattrack.pk', 'Donor@1234')).data.token;
    const ngo = (await login('bilal@zakattrack.pk', 'Ngo@12345')).data.token;

    console.log('W1 orgId type confusion');
    for (const v of [true, [1], '1e0', ' 1 ']) {
      const r = await call('POST', '/api/donations', { token: donor, body: { orgId: v, type: 'Zakat', amount: 500 } });
      console.log('   orgId=' + JSON.stringify(v), '->', r.status, r.data.error || r.data.message);
    }

    console.log('W3 new beneficiary can never be verified / edited / deleted');
    const fd = new FormData(); Object.entries({ name: 'Ayesha Noor', cnic: '33100-1111111-1', city: 'Faisalabad', need: 'Food', reason: 'Lost job, needs food support' }).forEach(([k, v]) => fd.append(k, v));
    const nb = await call('POST', '/api/beneficiaries', { token: ngo, form: fd });
    console.log('   register ->', nb.status, nb.data.ref);
    const adm = (await login('admin@zakattrack.pk', 'Admin@12345')).data;
    console.log('   admin login            ->', adm && adm.token ? 'token received' : 'login failed: ' + adm.error);
    const rv = await call('PATCH', `/api/admin/beneficiaries/${nb.data.ref}/review`, { token: adm && adm.token, body: { decision: 'Verified' } });
    console.log('   admin verifies         ->', rv.status, (rv.data && (rv.data.message || rv.data.error)) || '');
    const fd3 = new FormData(); Object.entries({ name: 'Bilal Test', cnic: '33100-3333333-3', city: 'Lahore', need: 'Food', reason: 'Second test beneficiary' }).forEach(([k, v]) => fd3.append(k, v));
    const nb3 = await call('POST', '/api/beneficiaries', { token: ngo, form: fd3 });
    const ed = await call('PATCH', `/api/beneficiaries/${nb3.data.ref}`, { token: ngo, body: { name: 'Bilal Tested', cnic: '33100-3333333-3', city: 'Lahore', need: 'Food', reason: 'Second test beneficiary' } });
    console.log('   NGO edits pending      ->', ed.status, (ed.data && (ed.data.message || ed.data.error)) || '');
    const de = await call('DELETE', `/api/beneficiaries/${nb3.data.ref}`, { token: ngo });
    console.log('   NGO deletes pending    ->', de.status, (de.data && (de.data.message || de.data.error)) || '');
    console.log('W4 donor cannot cancel a mistaken donation');
    const cc = await call('PATCH', '/api/donations/D-1004/cancel', { token: donor });
    console.log('   PATCH cancel  ->', cc.status, (cc.data && (cc.data.message || cc.data.error)) || '');

    console.log('W5 missing document file on disk');
    const fd2 = new FormData(); Object.entries({ name: 'Kamran Ali', cnic: '33100-2222222-2', city: 'Lahore', need: 'Medical', reason: 'Needs help for surgery costs' }).forEach(([k, v]) => fd2.append(k, v));
    fd2.append('doc', new Blob([Buffer.from('%PDF-1.4 test')], { type: 'application/pdf' }), 'proof.pdf');
    const r2 = await call('POST', '/api/beneficiaries', { token: ngo, form: fd2 });
    for (const f of fs.readdirSync(path.join(TMP, 'up'))) fs.rmSync(path.join(TMP, 'up', f));
    const dl = await call('GET', `/api/beneficiaries/${r2.data.ref}/document`, { token: ngo });
    console.log('   download after file removed ->', dl.status, dl.text.slice(0, 80));
    console.log('W2 password spraying from one IP (1 wrong password on each of 30 different emails)');
    let blocked = 0;
    for (let i = 0; i < 30; i++) { const r = await login(`user${i}@zakattrack.pk`, 'Guess@1234'); if (r.status === 429) blocked++; }
    console.log('   requests blocked with 429:', blocked, 'of 30');
    const t0 = Date.now(); let reg429 = 0;
    for (let i = 0; i < 15; i++) { const r = await call('POST', '/api/auth/register', { body: { name: 'Bot User', email: `bot${i}@spam.pk`, password: 'Bot@123456' } }); if (r.status === 429) reg429++; }
    console.log('   mass registration: 15 accounts attempted, blocked:', reg429, '(' + (Date.now() - t0) + ' ms of bcrypt work)');

  } finally { s.kill(); }
})();
