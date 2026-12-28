const { test, describe, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const handler = require('../api/ice.js');

const NAMES = ['TURN_URLS', 'TURN_SECRET', 'TURN_TTL_SECONDS'];
const SECRET = 'top-secret-value';
const URLS = 'turn:turn.example.com:3478,turns:turn.example.com:5349?transport=tcp';

function request(method = 'GET') {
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
  handler({ method }, res);
  return result;
}

describe('api/ice', () => {
  let saved;
  let logged;

  beforeEach(() => {
    saved = NAMES.map((name) => process.env[name]);
    NAMES.forEach((name) => delete process.env[name]);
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

  test('returns no servers, and logs nothing, when nothing is set', () => {
    const { status, body } = request();
    assert.strictEqual(status, 200);
    assert.deepStrictEqual(body, { iceServers: [] });
    assert.deepStrictEqual(logged, []);
  });

  const incomplete = [
    { TURN_URLS: URLS },
    { TURN_SECRET: SECRET },
    { TURN_URLS: '  ', TURN_SECRET: SECRET },
    { TURN_URLS: URLS, TURN_SECRET: '  ' },
    { TURN_URLS: 'stun:a.example, https://b.example, turn:, turn:c.example:99999,', TURN_SECRET: SECRET },
  ];
  for (const env of incomplete) {
    test(`returns no servers for ${JSON.stringify(env)}`, () => {
      Object.assign(process.env, env);
      const { status, body } = request();
      assert.strictEqual(status, 200);
      assert.deepStrictEqual(body, { iceServers: [] });
      assert.ok(!logged.join().includes(SECRET));
      assert.ok(!logged.join().includes('example'));
    });
  }

  test('returns the URLs with a signed, expiring username', () => {
    Object.assign(process.env, { TURN_URLS: URLS, TURN_SECRET: SECRET });
    const before = Math.floor(Date.now() / 1000);
    const { status, body } = request();
    const after = Math.floor(Date.now() / 1000);

    assert.strictEqual(status, 200);
    assert.strictEqual(body.ttl, 3600);
    assert.strictEqual(body.iceServers.length, 1);
    const [{ urls, username, credential }] = body.iceServers;
    assert.deepStrictEqual(urls, URLS.split(','));
    assert.match(username, /^\d+$/);
    assert.ok(Number(username) >= before + 3600 && Number(username) <= after + 3600);
    assert.strictEqual(
      credential,
      crypto.createHmac('sha1', SECRET).update(username).digest('base64')
    );
    assert.ok(!JSON.stringify(body).includes(SECRET));
    assert.deepStrictEqual(logged, []);
  });

  test('matches a credential computed with openssl', () => {
    // printf 1700003600 | openssl dgst -sha1 -hmac north -binary | base64
    assert.deepStrictEqual(handler.createTurnCredentials('north', 3600, 1700000000999), {
      username: '1700003600',
      credential: 'xF4I6gruVt/PjGbjajGu2UlidPk=',
    });
  });

  test('drops invalid URLs and keeps valid ones', () => {
    const valid = ['turn:a.example', 'turns:b.example:5349?transport=tcp', 'turn:[2001:db8::1]:3478'];
    const invalid = [
      'stun:c.example', 'http://d.example', 'turn:', 'turn://e.example', 'turn:f.example:0',
      'turn:g.example:65536', 'turn:h.example?transport=sctp', 'turn:bad host', 'nonsense', '',
    ];
    process.env.TURN_SECRET = SECRET;
    process.env.TURN_URLS = [invalid[0], ` ${valid[0]} `, ...invalid.slice(1), valid[1], valid[2]].join(',');
    assert.deepStrictEqual(request().body.iceServers[0].urls, valid);
  });

  const ttls = [
    ['', 3600], ['  ', 3600], ['soon', 3600], ['Infinity', 3600], ['600', 600], [' 600.9 ', 600],
    ['0', 60], ['-5', 60], ['59', 60], ['86400', 86400], ['999999', 86400],
  ];
  for (const [value, expected] of ttls) {
    test(`TURN_TTL_SECONDS ${JSON.stringify(value)} means ${expected}`, () => {
      Object.assign(process.env, { TURN_URLS: URLS, TURN_SECRET: SECRET, TURN_TTL_SECONDS: value });
      const { body } = request();
      assert.strictEqual(body.ttl, expected);
      const lifetime = Number(body.iceServers[0].username) - Date.now() / 1000;
      assert.ok(Math.abs(lifetime - expected) < 5);
    });
  }

  test('sends JSON, no-store and no CORS header', () => {
    const { headers } = request();
    assert.strictEqual(headers['content-type'], 'application/json');
    assert.strictEqual(headers['cache-control'], 'no-store');
    assert.ok(!('access-control-allow-origin' in headers));
  });

  test('allows HEAD', () => {
    assert.strictEqual(request('HEAD').status, 200);
  });

  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    test(`rejects ${method} with 405`, () => {
      Object.assign(process.env, { TURN_URLS: URLS, TURN_SECRET: SECRET });
      const { status, body, headers } = request(method);
      assert.strictEqual(status, 405);
      assert.strictEqual(headers.allow, 'GET, HEAD');
      assert.ok(!('iceServers' in body));
    });
  }
});
