// Activity 8 (Bilal): small in-memory rate limiter.
// Found in testing: the Activity 7 login limit counted failures per "IP + email" only, so one
// computer could try a common password on unlimited different accounts (password spraying), and
// account registration had no limit at all (each request costs about 250 ms of bcrypt work).
// The counters are kept in a Map that is pruned, so it cannot grow without limit.

class Limiter {
  constructor({ windowMs, max, maxKeys = 10000 }) {
    this.windowMs = windowMs;
    this.max = max;
    this.maxKeys = maxKeys;
    this.hits = new Map();   // key -> { count, first }
  }

  #entry(key) {
    const e = this.hits.get(key);
    if (e && Date.now() - e.first > this.windowMs) { this.hits.delete(key); return null; }
    return e || null;
  }

  blocked(key) {
    const e = this.#entry(key);
    return !!e && e.count >= this.max;
  }

  // Seconds until the key may try again (for the Retry-After header)
  retryAfter(key) {
    const e = this.#entry(key);
    return e ? Math.max(1, Math.ceil((e.first + this.windowMs - Date.now()) / 1000)) : 0;
  }

  hit(key) {
    const e = this.#entry(key);
    if (e) { e.count++; return; }
    if (this.hits.size >= this.maxKeys) this.prune();
    this.hits.set(key, { count: 1, first: Date.now() });
  }

  reset(key) { this.hits.delete(key); }

  prune() {
    const now = Date.now();
    for (const [k, e] of this.hits) if (now - e.first > this.windowMs) this.hits.delete(k);
    // Still full (e.g. a flood of different keys): drop the oldest entries
    while (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value);
  }
}

const num = (name, dflt) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : dflt);
const MIN15 = 15 * 60 * 1000, HOUR = 60 * 60 * 1000;

module.exports = {
  Limiter,
  // 5 failed logins for one account from one IP in 15 minutes (kept from Activity 7)
  loginPerAccount: new Limiter({ windowMs: MIN15, max: num('LOGIN_MAX_FAILS_PER_ACCOUNT', 5) }),
  // NEW: 20 failed logins from one IP in 15 minutes, whatever emails are used
  loginPerIp: new Limiter({ windowMs: MIN15, max: num('LOGIN_MAX_FAILS_PER_IP', 20) }),
  // NEW: 5 new accounts from one IP per hour
  registerPerIp: new Limiter({ windowMs: HOUR, max: num('REGISTER_MAX_PER_IP', 5) })
};
