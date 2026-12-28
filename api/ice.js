// Vercel serverless function that gives the frontend short-lived credentials for
// a TURN relay, if one is configured. TURN_URLS, TURN_SECRET and TURN_TTL_SECONDS
// are read from the environment on each request.
//
// The credentials follow the "TURN REST API" scheme (coturn: use-auth-secret):
// the username is the time they expire and the credential is a signature of it,
// so the relay can check them and the shared secret never leaves the server.
const crypto = require('crypto');

const DEFAULT_TTL_SECONDS = 3600;
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 86400;

// turn:host, turns:host:port or turn:[ipv6]:port, optionally with ?transport=udp|tcp
const TURN_URL = /^turns?:(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::(\d{1,5}))?(?:\?transport=(?:udp|tcp))?$/i;

function isTurnUrl(value) {
  const match = TURN_URL.exec(value);
  if (!match) {
    return false;
  }
  return match[1] === undefined || (Number(match[1]) >= 1 && Number(match[1]) <= 65535);
}

// Splits a comma-separated list, dropping entries that are not turn: or turns: URLs.
function parseTurnUrls(value) {
  return (value || '')
    .split(',')
    .map((url) => url.trim())
    .filter(isTurnUrl);
}

function parseTtl(value) {
  const trimmed = (value || '').trim();
  const seconds = Number(trimmed);
  if (!trimmed || !Number.isFinite(seconds)) {
    return DEFAULT_TTL_SECONDS;
  }
  return Math.min(MAX_TTL_SECONDS, Math.max(MIN_TTL_SECONDS, Math.floor(seconds)));
}

function createTurnCredentials(secret, ttlSeconds, nowMs) {
  const username = String(Math.floor(nowMs / 1000) + ttlSeconds);
  const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential };
}

module.exports = (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const urls = parseTurnUrls(process.env.TURN_URLS);
  const secret = (process.env.TURN_SECRET || '').trim();
  if (urls.length === 0 || !secret) {
    // TURN is optional, so only a half-finished configuration is worth a warning
    if (process.env.TURN_URLS || process.env.TURN_SECRET) {
      console.warn('TURN is off: it needs a turn: or turns: URL in TURN_URLS, and TURN_SECRET');
    }
    res.status(200).json({ iceServers: [] });
    return;
  }

  const ttl = parseTtl(process.env.TURN_TTL_SECONDS);
  const { username, credential } = createTurnCredentials(secret, ttl, Date.now());
  res.status(200).json({ iceServers: [{ urls, username, credential }], ttl });
};

// For the tests
module.exports.parseTurnUrls = parseTurnUrls;
module.exports.parseTtl = parseTtl;
module.exports.createTurnCredentials = createTurnCredentials;
