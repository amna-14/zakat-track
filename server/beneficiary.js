// Module 1: Register Beneficiary (NGO Representative only)
// Activity 6: records are saved to and loaded from the backend (POST/GET /api/beneficiaries).
// The server checks the JWT, the NGO role, every field and the uploaded file again.
const $ = s => document.querySelector(s);
const user = ZT.requireLogin();
$('#logout').onclick = () => { $('#bf').reset(); $('#cancelEdit').hidden = true; $('#rows').textContent = ''; $('#app').hidden = true; ZT.logout(); };

// Role check for the screen (the server also refuses non-NGO users with 403)
if (user && user.role === 'ngo') {
  $('#app').hidden = false;
  start();
} else if (user) {
  $('#denied').hidden = false;
}

function start() {
  let list = [];   // filled from the server

  // Security rules (Activity 5, Task 1)
  const ALLOWED_CITIES = ['Faisalabad', 'Lahore', 'Karachi', 'Multan'];
  const ALLOWED_NEEDS = ['Food', 'Medical', 'Education', 'Shelter'];
  const NAME_MIN = 3, NAME_MAX = 60;
  const REASON_MIN = 10, REASON_MAX = 200;
  const NAME_OK = /^[A-Za-z][A-Za-z .'-]*$/;
  const REASON_OK = /^[A-Za-z0-9 .,'()\-:;!?\/]+$/;   // no < > { } " ` & etc.

  // File rules (Activity 5, Task 3)
  const DOC_EXT = ['pdf', 'jpg', 'jpeg', 'png'];
  const DOC_MAX = 2 * 1024 * 1024;   // 2 MB
  const DOC_NOTE = 'Allowed: PDF, JPG, JPEG, PNG. Maximum size: 2 MB.';

  // Remove hidden control characters, turn any run of spaces/tabs/new lines into one space, trim both ends
  const clean = s => String(s).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();

  // Returns an error message, or an empty string if the file is acceptable
  function checkDoc(file) {
    if (!file) return '';
    const dot = file.name.lastIndexOf('.');
    const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';
    if (!DOC_EXT.includes(ext)) return 'Unsupported file type. Please choose a PDF, JPG, JPEG or PNG file.';
    if (file.size === 0) return 'This file is empty. Please choose another file.';
    if (file.size > DOC_MAX) return 'File is too large (' + (file.size / 1048576).toFixed(1) + ' MB). The maximum size is 2 MB.';
    return '';
  }

  function cell(tr, text) { const td = document.createElement('td'); td.textContent = text; tr.appendChild(td); return td; }

  // Load the organization's beneficiaries from the server and show them (text only, never HTML)
  async function load() {
    const r = await ZT.request('/api/beneficiaries');
    if (!r.ok) { const m = $('#bmsg'); m.className = 'msg'; m.textContent = r.data.error; return; }
    list = r.data.beneficiaries;
    render();
  }

  function render() {
    const body = $('#rows');
    body.textContent = '';
    list.forEach(p => {
      const tr = document.createElement('tr');
      cell(tr, p.ref); cell(tr, p.name);
      const td = cell(tr, '');
      const span = document.createElement('span'); span.textContent = p.cnic;   // masked by the server
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn alt small'; b.textContent = 'Show';
      b.onclick = async () => {
        if (b.textContent === 'Hide') { span.textContent = p.cnic; b.textContent = 'Show'; return; }
        const r = await ZT.request('/api/beneficiaries/' + encodeURIComponent(p.ref) + '/cnic');   // full CNIC only on request
        if (r.ok) { span.textContent = r.data.cnic; b.textContent = 'Hide'; }
      };
      span.className = 'nowrap';
      const box = document.createElement('div'); box.className = 'cell-row';
      box.append(span, b); td.appendChild(box);
      cell(tr, p.city); cell(tr, p.need);
      const st = cell(tr, p.status);
      if (p.status === 'Rejected' && p.review_note) {
        const n = document.createElement('div'); n.className = 'err'; n.textContent = 'Reason: ' + p.review_note;   // plain text only
        st.appendChild(n);
      }
      const dtd = cell(tr, p.has_document ? '' : '-');
      if (p.has_document) {
        const v = document.createElement('button');
        v.type = 'button'; v.className = 'btn alt small'; v.textContent = 'Download';
        v.onclick = () => download(p.ref);
        dtd.appendChild(v);
      }
      // Activity 8 (Amna): edit and delete, only for records that are not verified yet (the server enforces this too)
      const atd = cell(tr, p.status === 'Verified' ? 'Locked' : '');
      if (p.status !== 'Verified') {
        const e = document.createElement('button');
        e.type = 'button'; e.className = 'btn alt small'; e.textContent = 'Edit';
        e.onclick = () => startEdit(p);
        const d = document.createElement('button');
        d.type = 'button'; d.className = 'btn alt small'; d.textContent = 'Delete';
        d.onclick = () => removeBeneficiary(p, d);
        const box = document.createElement('div'); box.className = 'cell-row';
        box.append(e, d); atd.appendChild(box);
      }
      body.appendChild(tr);
    });
    $('#total').textContent = list.length;
  }

  // ---------- Activity 8 (Amna): edit and delete ----------
  let editing = null;   // reference of the record being edited, or null when registering a new one

  async function startEdit(p) {
    const r = await ZT.request('/api/beneficiaries/' + encodeURIComponent(p.ref) + '/cnic');   // the form needs the full CNIC
    if (!r.ok) { const m = $('#bmsg'); m.className = 'msg'; m.textContent = r.data.error; return; }
    editing = p.ref;
    fields.forEach(f => setErr(f, ''));
    $('#name').value = p.name; $('#cnic').value = r.data.cnic; $('#city').value = p.city; $('#need').value = p.need;
    $('#reason').value = p.reason || ''; $('#count').textContent = $('#reason').value.length;
    $('#docBox').hidden = true;           // the document is not changed when editing
    $('#formTitle').textContent = 'Edit Beneficiary ' + p.ref;
    $('#saveBtn').textContent = 'Save Changes';
    $('#cancelEdit').hidden = false;
    $('#bmsg').className = 'msg ok'; $('#bmsg').textContent = 'Editing ' + p.ref + '. After saving it will be checked again by the administrator.';
    $('#bf').scrollIntoView({ behavior: 'smooth' });
  }

  function stopEdit() {
    editing = null;
    $('#bf').reset(); fields.forEach(f => setErr(f, '')); setErr('doc', '');
    $('#count').textContent = '0'; $('#docinfo').textContent = DOC_NOTE; $('#docBox').hidden = false;
    $('#formTitle').textContent = 'Register Beneficiary';
    $('#saveBtn').textContent = 'Register Beneficiary';
    $('#cancelEdit').hidden = true;
  }
  $('#cancelEdit').onclick = () => { stopEdit(); $('#bmsg').textContent = ''; };

  // First click asks for confirmation on the button itself, second click deletes
  async function removeBeneficiary(p, btn) {
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1'; btn.textContent = 'Confirm delete';
      setTimeout(() => { if (btn.isConnected) { btn.dataset.confirm = ''; btn.textContent = 'Delete'; } }, 4000);
      return;
    }
    btn.disabled = true;
    const r = await ZT.request('/api/beneficiaries/' + encodeURIComponent(p.ref), { method: 'DELETE' });
    const m = $('#bmsg');
    m.className = r.ok ? 'msg ok' : 'msg';
    m.textContent = r.ok ? r.data.message : r.data.error;
    if (editing === p.ref) stopEdit();
    load();
  }

  // The document link needs the JWT, so it is fetched with the token and then saved
  async function download(ref) {
    const r = await ZT.request('/api/beneficiaries/' + encodeURIComponent(ref) + '/document', { raw: true });
    if (!r.ok) { const m = $('#bmsg'); m.className = 'msg'; m.textContent = r.data.error; return; }
    const url = URL.createObjectURL(r.blob);
    const a = document.createElement('a');
    const ext = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg' }[r.blob.type] || '';
    a.href = url; a.download = ref + '-document' + ext;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Interaction 1: CNIC is formatted automatically as the user types
  $('#cnic').addEventListener('input', e => {
    const d = e.target.value.replace(/\D/g, '').slice(0, 13);
    e.target.value = d.slice(0, 5) + (d.length > 5 ? '-' + d.slice(5, 12) : '') + (d.length > 12 ? '-' + d.slice(12) : '');
  });
  // Interaction 2: live character counter for the reason box
  $('#reason').addEventListener('input', e => { $('#count').textContent = e.target.value.length; });

  const fields = ['name', 'cnic', 'city', 'need', 'reason'];
  // Show or clear an error under a field and mark the field with a red border
  function setErr(id, text) {
    $('#e-' + id).textContent = text;
    $('#' + id).style.borderColor = text ? '#b42318' : '';
    $('#' + id).setAttribute('aria-invalid', text ? 'true' : 'false');
  }
  fields.forEach(f => $('#' + f).addEventListener('input', () => setErr(f, '')));
  fields.forEach(f => $('#' + f).addEventListener('change', () => setErr(f, '')));

  // Remove extra spaces as soon as the user leaves a text box
  ['name', 'reason'].forEach(f => $('#' + f).addEventListener('blur', e => {
    e.target.value = clean(e.target.value);
    if (f === 'reason') $('#count').textContent = e.target.value.length;
  }));

  // File selection: check the file as soon as it is chosen; reject it and clear the box if it is not allowed
  $('#doc').addEventListener('change', e => {
    const file = e.target.files[0];
    const err = checkDoc(file);
    setErr('doc', err);
    if (err) { e.target.value = ''; $('#docinfo').textContent = DOC_NOTE; return; }
    $('#docinfo').textContent = file ? 'Selected: ' + file.name + ' (' + Math.max(1, Math.round(file.size / 1024)) + ' KB)' : DOC_NOTE;
  });

  // Interaction 3: form validation, then add the new record to the list
  $('#bf').onsubmit = async e => {
    e.preventDefault();
    const name = clean($('#name').value);
    const cnic = $('#cnic').value.trim();
    const city = $('#city').value, need = $('#need').value;
    const reason = clean($('#reason').value);
    const msg = $('#bmsg');
    fields.forEach(f => setErr(f, ''));
    setErr('doc', '');
    msg.textContent = ''; msg.className = 'msg';
    let ok = true;
    const bad = (id, t) => { setErr(id, t); ok = false; };

    // Full name: required, 3 to 60 characters, letters and a few safe symbols
    if (!name) bad('name', 'Full name is required.');
    else if (name.length < NAME_MIN) bad('name', 'Full name must be at least ' + NAME_MIN + ' characters.');
    else if (name.length > NAME_MAX) bad('name', 'Full name must be at most ' + NAME_MAX + ' characters.');
    else if (!NAME_OK.test(name)) bad('name', 'Use letters only (spaces, . - and apostrophe allowed).');

    // CNIC: required, exact format (duplicates are checked by the server)
    if (!cnic) bad('cnic', 'CNIC is required.');
    else if (!/^\d{5}-\d{7}-\d$/.test(cnic)) bad('cnic', 'Enter a valid CNIC like 12345-1234567-1.');

    // City and need: required, and must be one of the real options (blocks values changed in browser tools)
    if (!city) bad('city', 'Please select a city.');
    else if (!ALLOWED_CITIES.includes(city)) bad('city', 'Please choose a city from the list.');
    if (!need) bad('need', 'Please select a type of need.');
    else if (!ALLOWED_NEEDS.includes(need)) bad('need', 'Please choose a need from the list.');

    // Reason: required, 10 to 200 characters, safe characters only
    if (!reason) bad('reason', 'Please give a short reason.');
    else if (reason.length < REASON_MIN) bad('reason', 'Reason must be at least ' + REASON_MIN + ' characters.');
    else if (reason.length > REASON_MAX) bad('reason', 'Reason must be at most ' + REASON_MAX + ' characters.');
    else if (!REASON_OK.test(reason)) bad('reason', 'Reason can contain only letters, numbers, spaces and . , - \' ( ) : ; ! ? /');

    // Supporting document (optional): checked again on submit (not used when editing)
    const file = editing ? null : $('#doc').files[0];
    const docErr = checkDoc(file);
    if (docErr) bad('doc', docErr);

    if (!ok) { msg.textContent = 'Please fix the highlighted fields.'; return; }

    const btn = $('#saveBtn');
    btn.disabled = true; msg.className = 'msg ok'; msg.textContent = 'Saving...';
    let r;
    if (editing) {
      // Activity 8: update an existing record (PATCH, JSON). The server checks the organization and status again.
      r = await ZT.request('/api/beneficiaries/' + encodeURIComponent(editing), { method: 'PATCH', body: { name, cnic, city, need, reason } });
    } else {
      // Activity 6: send the form (and the optional file) to the backend
      const fd = new FormData();
      fd.append('name', name); fd.append('cnic', cnic); fd.append('city', city); fd.append('need', need); fd.append('reason', reason);
      if (file) fd.append('doc', file);
      r = await ZT.request('/api/beneficiaries', { method: 'POST', form: fd });
    }
    btn.disabled = false;
    if (!r.ok) {
      // Show the server's message under each field it rejected
      const f = r.data.fields || {};
      Object.keys(f).forEach(k => { if ($('#e-' + k)) setErr(k, f[k]); });
      msg.className = 'msg'; msg.textContent = r.data.error;
      return;
    }
    stopEdit();
    msg.className = 'msg ok';
    msg.textContent = r.data.message;
    load();
  };

  load();
}
