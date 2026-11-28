// Authentication routes: register, login, current user, logout
const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { signToken, requireAuth, revokeToken } = require('../middleware/auth');
const { validateRegistration, validateLogin, hasErrors } = require('../validation');

const router = express.Router();
const BCRYPT_COST = 12;
// Used when the email does not exist, so a wrong email takes as long as a wrong password
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_COST);

// Activity 8 (Bilal): login and registration limits now live in middleware/rateLimit.js.
// Failed logins are limited per account+IP (5 / 15 min) AND per IP (20 / 15 min);
// new accounts are limited per IP (5 / hour).
const { loginPerAccount, loginPerIp, registerPerIp } = require('../middleware/rateLimit');
const tooMany = (res, limiter, key, text) => {
  res.set('Retry-After', String(limiter.retryAfter(key)));
  return res.status(429).json({ error: text });
};

const publicUser = u => {
  const org = u.org_id ? db.prepare('SELECT name FROM organizations WHERE id = ?').get(u.org_id) : null;
  return { name: u.name, email: u.email, role: u.role, organization: org ? org.name : null };
};

// POST /api/auth/register  (public) - creates a DONOR account. Role cannot be chosen by the user.
router.post('/register', async (req, res) => {
  if (registerPerIp.blocked(req.ip)) return tooMany(res, registerPerIp, req.ip, 'Too many accounts were created from this network. Please try again later.');
  const { errors, value } = validateRegistration(req.body || {});
  if (hasErrors(errors)) return res.status(400).json({ error: Object.values(errors)[0], fields: errors });

  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(value.email)) {
    return res.status(409).json({ error: 'An account with this email already exists.', fields: { email: 'Email already registered.' } });
  }
  const hash = await bcrypt.hash(value.password, BCRYPT_COST);   // only the hash is stored
  db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'donor')").run(value.name, value.email, hash);
  registerPerIp.hit(req.ip);
  res.status(201).json({ message: 'Account created. You can now log in.' });
});

// POST /api/auth/login  (public) - checks the password on the server and returns a signed JWT
router.post('/login', async (req, res) => {
  const { errors, value } = validateLogin(req.body || {});
  if (hasErrors(errors)) return res.status(400).json({ error: Object.values(errors)[0], fields: errors });

  const key = req.ip + '|' + value.email;
  const msg = 'Too many failed attempts. Please wait 15 minutes and try again.';
  if (loginPerIp.blocked(req.ip)) return tooMany(res, loginPerIp, req.ip, msg);
  if (loginPerAccount.blocked(key)) return tooMany(res, loginPerAccount, key, msg);

  const user = db.prepare('SELECT id, name, email, role, org_id, password_hash FROM users WHERE email = ?').get(value.email);
  const ok = await bcrypt.compare(value.password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) {
    loginPerAccount.hit(key);
    loginPerIp.hit(req.ip);
    return res.status(401).json({ error: 'Incorrect email or password.' });   // same message for both cases
  }
  loginPerAccount.reset(key);
  res.json({ token: signToken(user), user: publicUser(user) });
});

// GET /api/auth/me  (protected) - shows who the token belongs to
router.get('/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

// POST /api/auth/logout  (protected) - the token stops working straight away
router.post('/logout', requireAuth, (req, res) => {
  revokeToken(req.token.jti, req.token.exp);
  res.json({ message: 'Logged out.' });
});

module.exports = router;
