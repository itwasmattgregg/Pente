// Vercel serverless function that gives the frontend short-lived credentials for
// a TURN relay, if one is configured. The settings are read from the environment
// on each request. Two kinds of relay are supported:
//
// - Cloudflare Realtime TURN: CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_SECRET.
//   Cloudflare's API creates the credentials; the key secret stays on this server.
// - A relay with a shared secret, such as coturn: TURN_URLS and TURN_SECRET.
//
// TURN_TTL_SECONDS sets how long the credentials last, for both.
//
// The shared-secret credentials follow the "TURN REST API" scheme (coturn: use-auth-secret):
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

const CLOUDFLARE_API = 'https://rtc.live.cloudflare.com/v1/turn/keys';
const CLOUDFLARE_TIMEOUT_MS = 2500; // the page waits 3 seconds for this function
const CLOUDFLARE_KEY_ID = /^[A-Za-z0-9_-]{8,128}$/;
const ICE_URL = /^(stun|turns?):[^\s]+$/;
const MAX_ICE_SERVERS = 4;

// Keeps only well-formed entries with nothing but urls, username and credential
function cleanIceServers(iceServers) {
  const cleaned = [];
  for (const entry of Array.isArray(iceServers) ? iceServers : []) {
    if (entry === null || typeof entry !== 'object') {
      continue;
    }
    const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls]).filter(
      (url) => typeof url === 'string' && ICE_URL.test(url)
    );
    if (urls.length === 0) {
      continue;
    }
    const server = { urls };
    if (typeof entry.username === 'string' && typeof entry.credential === 'string') {
      server.username = entry.username;
      server.credential = entry.credential;
    } else if (urls.some((url) => /^turns?:/.test(url))) {
      continue; // a relay entry is useless without credentials
    }
    cleaned.push(server);
    if (cleaned.length === MAX_ICE_SERVERS) {
      break;
    }
  }
  return cleaned;
}

// Asks Cloudflare for short-lived credentials. Resolves to [] on any problem,
// so the game carries on without a relay.
async function fetchCloudflareIceServers(keyId, keySecret, ttlSeconds, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOUDFLARE_TIMEOUT_MS);
  try {
    const response = await fetchImpl(
      `${CLOUDFLARE_API}/${keyId}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${keySecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl: ttlSeconds }),
        signal: controller.signal,
      }
    );
    if (!response.ok) {
      // Without the body: it is of no use to players and could quote the request
      console.warn(`Cloudflare TURN request failed with status ${response.status}`);
      return [];
    }
    const body = await response.json();
    return cleanIceServers(body && body.iceServers);
  } catch (error) {
    console.warn(`Cloudflare TURN request failed: ${error.name}`);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

// Browsers say where a request comes from. Another website must not hand out
// this site's relay credentials to its own visitors.
function isFromAnotherSite(req) {
  const site = req.headers && req.headers['sec-fetch-site'];
  return typeof site === 'string' && site !== 'same-origin' && site !== 'none';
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

  if (isFromAnotherSite(req)) {
    res.status(200).json({ iceServers: [] });
    return;
  }

  const keyId = (process.env.CLOUDFLARE_TURN_KEY_ID || '').trim();
  const keySecret = (process.env.CLOUDFLARE_TURN_KEY_SECRET || '').trim();
  if (keyId || keySecret) {
    if (!CLOUDFLARE_KEY_ID.test(keyId) || !keySecret) {
      console.warn(
        'TURN is off: Cloudflare needs both CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_SECRET'
      );
      res.status(200).json({ iceServers: [] });
      return;
    }
    const ttl = parseTtl(process.env.TURN_TTL_SECONDS);
    return fetchCloudflareIceServers(keyId, keySecret, ttl).then((iceServers) => {
      res.status(200).json(iceServers.length > 0 ? { iceServers, ttl } : { iceServers: [] });
    });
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
module.exports.cleanIceServers = cleanIceServers;
module.exports.fetchCloudflareIceServers = fetchCloudflareIceServers;
