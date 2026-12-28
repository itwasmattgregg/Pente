const { test, describe, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const handler = require('../api/config.js');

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

describe('api/config', () => {
  let savedUrl;

  beforeEach(() => {
    savedUrl = process.env.WS_SERVER_URL;
    delete process.env.WS_SERVER_URL;
    mock.method(console, 'warn', () => {});
  });

  afterEach(() => {
    mock.restoreAll();
    if (savedUrl === undefined) {
      delete process.env.WS_SERVER_URL;
    } else {
      process.env.WS_SERVER_URL = savedUrl;
    }
  });

  test('returns null when WS_SERVER_URL is unset', () => {
    const { status, body } = request();
    assert.strictEqual(status, 200);
    assert.deepStrictEqual(body, { wsServerUrl: null });
  });

  const invalid = [
    '',
    '   ',
    'wss://your-websocket-server-url.com',
    'wss://YOUR-websocket-server-url.com:443/path',
    'http://signal.example',
    'https://signal.example',
    'javascript:alert(1)',
    'signal.example',
    'wss:signal.example',
    'wss://',
    'wss://bad host',
    'not a url',
  ];
  for (const value of invalid) {
    test(`returns null for ${JSON.stringify(value)}`, () => {
      process.env.WS_SERVER_URL = value;
      const { status, body } = request();
      assert.strictEqual(status, 200);
      assert.deepStrictEqual(body, { wsServerUrl: null });
    });
  }

  const valid = [
    ['wss://signal.example', 'wss://signal.example'],
    ['ws://localhost:8080', 'ws://localhost:8080'],
    ['  wss://signal.example/ws \n', 'wss://signal.example/ws'],
  ];
  for (const [value, expected] of valid) {
    test(`passes through ${JSON.stringify(value)}`, () => {
      process.env.WS_SERVER_URL = value;
      assert.deepStrictEqual(request().body, { wsServerUrl: expected });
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
      process.env.WS_SERVER_URL = 'wss://signal.example';
      const { status, body, headers } = request(method);
      assert.strictEqual(status, 405);
      assert.strictEqual(headers.allow, 'GET, HEAD');
      assert.ok(!('wsServerUrl' in body));
    });
  }
});

describe('vercel.json', () => {
  const config = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8')
  );
  const block = config.headers.find(({ source }) => source === '/(.*)');
  const headers = Object.fromEntries(
    block.headers.map(({ key, value }) => [key, value])
  );

  test('keeps the URL settings', () => {
    assert.strictEqual(config.cleanUrls, true);
    assert.strictEqual(config.trailingSlash, false);
  });

  test('sets the expected headers on every route', () => {
    const { 'Content-Security-Policy': csp, 'Permissions-Policy': permissions, ...rest } =
      headers;
    assert.deepStrictEqual(rest, {
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
      'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
    });
    assert.ok(csp);
    for (const feature of ['camera', 'microphone', 'geolocation']) {
      assert.ok(permissions.includes(`${feature}=()`), feature);
    }
  });

  test('has a strict Content-Security-Policy', () => {
    const directives = Object.fromEntries(
      headers['Content-Security-Policy'].split(';').map((directive) => {
        const [name, ...sources] = directive.trim().split(/\s+/);
        return [name, sources];
      })
    );
    assert.deepStrictEqual(directives, {
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'style-src': ["'self'"],
      'img-src': ["'self'", 'data:'],
      'font-src': ["'self'"],
      'connect-src': ["'self'", 'ws:', 'wss:'],
      'object-src': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'self'"],
      'frame-ancestors': ["'none'"],
    });
    const sources = Object.values(directives).flat();
    for (const banned of ["'unsafe-inline'", "'unsafe-eval'", '*']) {
      assert.ok(!sources.includes(banned), banned);
    }
  });
});
