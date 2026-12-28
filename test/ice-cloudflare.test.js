const { test, describe, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');

const handler = require('../api/ice.js');

const NAMES = [
  'CLOUDFLARE_TURN_KEY_ID',
  'CLOUDFLARE_TURN_KEY_SECRET',
  'TURN_URLS',
  'TURN_SECRET',
  'TURN_TTL_SECONDS',
];
const KEY_ID = '0123456789abcdef0123456789abcdef';
const KEY_SECRET = 'k1-very-secret-value';

// The shape Cloudflare documents for credentials/generate-ice-servers
const CLOUDFLARE_BODY = {
  iceServers: [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] },
    {
      urls: [
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turn:turn.cloudflare.com:3478?transport=tcp',
        'turns:turn.cloudflare.com:5349?transport=tcp',
        'turn:turn.cloudflare.com:443?transport=udp',
        'turn:turn.cloudflare.com:80?transport=tcp',
        'turns:turn.cloudflare.com:443?transport=tcp',
      ],
      username: 'opaque-username',
      credential: 'opaque-credential',
    },
  ],
};

async function request(headers) {
  const result = { status: null, body: undefined, headers: {} };
  const res = {
    setHeader(name, value) {
      result.headers[name.toLowerCase()] = value;
    },
    status(code) {
      result.status = code;
      return res;
    },
    json(body) {
      result.body = body;
      return res;
    },
  };
  await handler({ method: 'GET', headers }, res);
  return result;
}

function respondWith(status, body) {
  return mock.method(globalThis, 'fetch', async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }));
}

describe('api/ice with Cloudflare', () => {
  let saved;
  let logged;

  beforeEach(() => {
    saved = NAMES.map((name) => process.env[name]);
    NAMES.forEach((name) => delete process.env[name]);
    process.env.CLOUDFLARE_TURN_KEY_ID = KEY_ID;
    process.env.CLOUDFLARE_TURN_KEY_SECRET = KEY_SECRET;
    logged = [];
    for (const method of ['log', 'info', 'warn', 'error']) {
      mock.method(console, method, (...args) => logged.push(args.join(' ')));
    }
  });

  afterEach(() => {
    mock.restoreAll();
    NAMES.forEach((name, index) => {
      if (saved[index] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[index];
      }
    });
  });

  test('asks Cloudflare for credentials and passes them on', async () => {
    const fetchMock = respondWith(201, CLOUDFLARE_BODY);
    const { status, body, headers } = await request();

    assert.strictEqual(fetchMock.mock.callCount(), 1);
    const [url, options] = fetchMock.mock.calls[0].arguments;
    assert.strictEqual(
      url,
      `https://rtc.live.cloudflare.com/v1/turn/keys/${KEY_ID}/credentials/generate-ice-servers`
    );
    assert.strictEqual(options.method, 'POST');
    assert.strictEqual(options.headers.Authorization, `Bearer ${KEY_SECRET}`);
    assert.deepStrictEqual(JSON.parse(options.body), { ttl: 3600 });

    assert.strictEqual(status, 200);
    assert.deepStrictEqual(body, { iceServers: CLOUDFLARE_BODY.iceServers, ttl: 3600 });
    assert.strictEqual(headers['cache-control'], 'no-store');
    assert.ok(!JSON.stringify(body).includes(KEY_SECRET));
    assert.ok(!logged.join('\n').includes(KEY_SECRET));
  });

  test('uses TURN_TTL_SECONDS', async () => {
    process.env.TURN_TTL_SECONDS = '600';
    const fetchMock = respondWith(201, CLOUDFLARE_BODY);
    const { body } = await request();
    assert.deepStrictEqual(JSON.parse(fetchMock.mock.calls[0].arguments[1].body), { ttl: 600 });
    assert.strictEqual(body.ttl, 600);
  });

  test('takes priority over a shared-secret relay', async () => {
    process.env.TURN_URLS = 'turn:turn.example.com:3478';
    process.env.TURN_SECRET = 'other';
    respondWith(201, CLOUDFLARE_BODY);
    const { body } = await request();
    assert.deepStrictEqual(body.iceServers, CLOUDFLARE_BODY.iceServers);
  });

  test('returns no servers when Cloudflare refuses, fails or answers badly', async () => {
    respondWith(401, { error: 'nope' });
    assert.deepStrictEqual((await request()).body, { iceServers: [] });
    mock.restoreAll();

    mock.method(globalThis, 'fetch', async () => {
      throw new Error(`network down ${KEY_SECRET}`);
    });
    mock.method(console, 'warn', (...args) => logged.push(args.join(' ')));
    assert.deepStrictEqual((await request()).body, { iceServers: [] });
    assert.ok(!logged.join('\n').includes(KEY_SECRET));
    mock.restoreAll();

    for (const bad of [null, {}, { iceServers: 'x' }, { iceServers: [{ urls: 'http://evil' }] }]) {
      respondWith(201, bad);
      assert.deepStrictEqual((await request()).body, { iceServers: [] });
      mock.restoreAll();
    }
  });

  test('passes on only well-formed fields', async () => {
    respondWith(201, {
      iceServers: [
        { urls: ['turn:a.example:3478', 'javascript:alert(1)', 5], username: 'u', credential: 'c', extra: 1 },
        { urls: 'turn:no-credentials.example:3478' },
        { urls: 'stun:stun.example:3478', username: 7 },
        null,
      ],
    });
    const { body } = await request();
    assert.deepStrictEqual(body.iceServers, [
      { urls: ['turn:a.example:3478'], username: 'u', credential: 'c' },
      { urls: ['stun:stun.example:3478'] },
    ]);
  });

  test('does not call Cloudflare with only half of the settings, or a malformed key ID', async () => {
    const fetchMock = respondWith(201, CLOUDFLARE_BODY);
    delete process.env.CLOUDFLARE_TURN_KEY_SECRET;
    assert.deepStrictEqual((await request()).body, { iceServers: [] });
    process.env.CLOUDFLARE_TURN_KEY_SECRET = KEY_SECRET;
    process.env.CLOUDFLARE_TURN_KEY_ID = '../../other/path';
    assert.deepStrictEqual((await request()).body, { iceServers: [] });
    assert.strictEqual(fetchMock.mock.callCount(), 0);
  });

  test('gives nothing to a request made from another website', async () => {
    const fetchMock = respondWith(201, CLOUDFLARE_BODY);
    assert.deepStrictEqual(
      (await request({ 'sec-fetch-site': 'cross-site' })).body,
      { iceServers: [] }
    );
    assert.strictEqual(fetchMock.mock.callCount(), 0);
    assert.strictEqual((await request({ 'sec-fetch-site': 'same-origin' })).body.ttl, 3600);
    // Browsers that do not send the header are not locked out
    assert.strictEqual((await request({})).body.ttl, 3600);
  });
});
