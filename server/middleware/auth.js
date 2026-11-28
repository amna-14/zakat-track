// Task 4 + Task 5: JWT creation/verification and role-based authorization
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { db } = require('../db');

// The signing secret comes from the environment (.env file), never from frontend code or Git.
let SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 32) {
  SECRET = crypto.randomBytes(48).toString('hex');
  console.warn('WARNING: JWT_SECRET is missing or shorter than 32 characters in server/.env.');
  console.warn('         A random secret is being used, so everyone is logged out when the server restarts.');
}

const OPTIONS = { algorithm: 'HS256', expiresIn: '1h', issuer: 'zakattrack', audience: 'zakattrack-web' };

function signToken(user) {
  // Only the user id and role go in the token. No password, email or CNIC.
  return jwt.sign({ role: user.role }, SECRET, { ...OPTIONS, subject: String(user.id), jwtid: crypto.randomUUID() });
}

const unauthorized = res => res.status(401).json({ error: 'Please log in again. Your session is missing, invalid or expired.' });

// Every protected route uses this. It rejects missing, invalid, modified, expired or logged-out tokens.
function requireAuth(req, res, next) {
  const header = req.get('Authorization') || '';
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(header);
  if (!match) return unauthorized(res);

  let payload;
  try {
    // algorithms is fixed to HS256, so a token that says "alg: none" or another algorithm is refused
    payload = jwt.verify(match[1], SECRET, { algorithms: ['HS256'], issuer: OPTIONS.issuer, audience: OPTIONS.audience });
  } catch {
    return unauthorized(res);   // bad signature (modified token), expired, wrong issuer, etc.
  }

  if (db.prepare('SELECT 1 FROM revoked_tokens WHERE jti = ?').get(String(payload.jti))) return unauthorized(res);

  // Load the user from the database so a deleted user or changed role takes effect immediately
  const user = db.prepare('SELECT id, name, email, role, org_id FROM users WHERE id = ?').get(Number(payload.sub));
  if (!user || user.role !== payload.role) return unauthorized(res);

  req.user = user;
  req.token = { jti: payload.jti, exp: payload.exp };
  next();
}

// Role-based authorization: use after requireAuth, e.g. requireRole('ngo')
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access denied. Your role does not have permission for this action.' });
    }
    next();
  };
}

function revokeToken(jti, exp) {
  db.prepare('INSERT OR IGNORE INTO revoked_tokens (jti, expires_at) VALUES (?, ?)').run(String(jti), Number(exp));
  db.prepare('DELETE FROM revoked_tokens WHERE expires_at < ?').run(Math.floor(Date.now() / 1000));   // tidy up old entries
}

module.exports = { signToken, requireAuth, requireRole, revokeToken };
