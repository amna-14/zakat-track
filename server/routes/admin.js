// MODULE 1, Activity 8 (Amna): administrator verification of beneficiaries.
// Before Activity 8 a new beneficiary stayed "Pending verification" for ever, because no role
// could verify it, so it could never receive aid. Only the administrator can now verify or reject.
const express = require('express');
const { db } = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');
const { clean, RULES } = require('../validation');
const { helpers: { mask, sendDocument } } = require('./beneficiaries');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));   // valid JWT AND the admin role

const STATUSES = { pending: 'Pending verification', verified: 'Verified', rejected: 'Rejected' };
const NOTE_MAX = 200;
const NOTE_OK = /^[A-Za-z0-9 .,'()\-:;!?\/]*$/;

// GET /api/admin/beneficiaries?status=pending|verified|rejected|all
router.get('/beneficiaries', (req, res) => {
  const want = clean(String(req.query.status || 'pending')).toLowerCase();
  if (want !== 'all' && !Object.prototype.hasOwnProperty.call(STATUSES, want)) {
    return res.status(400).json({ error: 'Invalid status filter.' });
  }
  const rows = db.prepare(`
    SELECT b.ref, b.name, b.cnic, b.city, b.need, b.reason, b.status, b.review_note,
           b.doc_stored_name IS NOT NULL AS has_document, o.name AS organization, substr(b.created_at, 1, 10) AS date
    FROM beneficiaries b JOIN organizations o ON o.id = b.org_id
    WHERE (? = 'all' OR b.status = ?)
    ORDER BY b.id`).all(want, STATUSES[want] || '');
  res.json({ beneficiaries: rows.map(b => ({ ...b, cnic: mask(b.cnic), has_document: !!b.has_document })) });
});

const findByRef = ref => db.prepare('SELECT id, status, cnic, doc_stored_name FROM beneficiaries WHERE ref = ?').get(ref);

// GET /api/admin/beneficiaries/:ref/cnic - full CNIC, needed to check identity against the document
router.get('/beneficiaries/:ref/cnic', (req, res) => {
  const ref = clean(req.params.ref);
  if (!RULES.BENEFICIARY_REF.test(ref)) return res.status(400).json({ error: 'Invalid beneficiary reference.' });
  const b = findByRef(ref);
  if (!b) return res.status(404).json({ error: 'Beneficiary not found.' });
  res.json({ cnic: b.cnic });
});

// GET /api/admin/beneficiaries/:ref/document
router.get('/beneficiaries/:ref/document', (req, res) => {
  const ref = clean(req.params.ref);
  if (!RULES.BENEFICIARY_REF.test(ref)) return res.status(400).json({ error: 'Invalid beneficiary reference.' });
  const b = findByRef(ref);
  sendDocument(res, ref, b && b.doc_stored_name);
});

// PATCH /api/admin/beneficiaries/:ref/review   Body: { "decision": "Verified" | "Rejected", "note": "reason" }
router.patch('/beneficiaries/:ref/review', (req, res) => {
  const ref = clean(req.params.ref);
  const body = req.body || {};
  const decision = clean(body.decision);
  const note = clean(body.note);
  if (!RULES.BENEFICIARY_REF.test(ref)) return res.status(400).json({ error: 'Invalid beneficiary reference.' });
  if (!['Verified', 'Rejected'].includes(decision)) return res.status(400).json({ error: 'Decision must be Verified or Rejected.' });
  if (decision === 'Rejected' && note.length < 5) return res.status(400).json({ error: 'Please give a reason (at least 5 characters) when rejecting.', fields: { note: 'Reason is required.' } });
  if (note.length > NOTE_MAX || !NOTE_OK.test(note)) return res.status(400).json({ error: "Reason can be up to 200 characters: letters, numbers, spaces and . , - ' ( ) : ; ! ? /", fields: { note: 'Invalid reason.' } });

  const b = findByRef(ref);
  if (!b) return res.status(404).json({ error: 'Beneficiary not found.' });
  if (b.status !== 'Pending verification') return res.status(409).json({ error: 'Only beneficiaries waiting for verification can be reviewed.' });

  db.prepare(`UPDATE beneficiaries SET status = ?, review_note = ?, verified_by = ?, verified_at = datetime('now') WHERE id = ?`)
    .run(decision, note || null, req.user.id, b.id);
  res.json({ message: `Beneficiary ${ref} marked as ${decision.toLowerCase()}.` });
});

module.exports = router;
