const test = require('node:test');
const assert = require('node:assert');
const { buildInviteUrl, hasRoomParam, readRoomId, removeRoomParam } = require('../invite.js');

test('an invite link keeps the origin and path and carries only the room code', () => {
  for (const [base, expected] of [
    ['https://x.app/', 'https://x.app/?room=K7Q2MX'],
    ['https://x.app', 'https://x.app/?room=K7Q2MX'],
    ['https://x.app/index.html?foo=1#y', 'https://x.app/index.html?room=K7Q2MX'],
    ['https://x.app/?room=OLD234&foo=1', 'https://x.app/?room=K7Q2MX'],
    ['http://localhost:3000/a/b', 'http://localhost:3000/a/b?room=K7Q2MX'],
    ['https://user:secret@x.app/', 'https://x.app/?room=K7Q2MX'],
  ]) {
    assert.strictEqual(buildInviteUrl(base, 'K7Q2MX'), expected);
  }
});

test('build, read and remove round trip', () => {
  for (const roomId of ['K7Q2MX', 'ABCD', 'ABCDEFGH2345']) {
    const url = buildInviteUrl('https://x.app/index.html', roomId);
    assert.strictEqual(readRoomId(url), roomId);
    assert.strictEqual(readRoomId(new URL(url).search), roomId);
    assert.strictEqual(removeRoomParam(url), 'https://x.app/index.html');
  }
});

test('lowercase and padded codes are normalized', () => {
  for (const search of ['?room=k7q2mx', '?room=%20K7q2Mx%20', '?room=+k7q2mx+', '?room=k7q2mx%0A']) {
    assert.strictEqual(readRoomId(search), 'K7Q2MX', search);
  }
});

test('the room code is found among other parameters, and the first one wins', () => {
  assert.strictEqual(readRoomId('https://x.app/?foo=1&room=K7Q2MX&bar=2#y'), 'K7Q2MX');
  assert.strictEqual(readRoomId('?room=K7Q2MX&room=OTHER2'), 'K7Q2MX');
  assert.strictEqual(readRoomId('?room=!&room=OTHER2'), null);
});

test('invalid codes are present but rejected', () => {
  for (const search of [
    '?room',
    '?room=',
    '?room=%20%20',
    '?room=ABC',
    '?room=ABCDEFGH23456',
    '?room=K7Q-MX',
    '?room=K7Q%202MX',
    '?room=%3Cscript%3Ealert(1)%3C/script%3E',
    '?room=<script>',
    '?room=K7Q2M%C3%89',
  ]) {
    assert.strictEqual(readRoomId(search), null, search);
    assert.strictEqual(hasRoomParam(search), true, search);
  }
});

test('a missing parameter is not an invite', () => {
  for (const url of ['', '?', 'https://x.app/', '?foo=1', '?rooms=K7Q2MX', '??room=K7Q2MX', '?ROOM=K7Q2MX',
    'https://x.app/#?room=K7Q2MX']) {
    assert.strictEqual(readRoomId(url), null, url);
    assert.strictEqual(hasRoomParam(url), false, url);
    assert.strictEqual(removeRoomParam(url), url === '?' ? '' : url);
  }
});

test('removing the code leaves other parameters and the hash untouched', () => {
  for (const [url, expected] of [
    ['https://x.app/?room=K7Q2MX#y', 'https://x.app/#y'],
    ['https://x.app/?foo=a%20b&room=K7Q2MX&flag#y?z', 'https://x.app/?foo=a%20b&flag#y?z'],
    ['https://x.app/?room=A&foo=1&room=B', 'https://x.app/?foo=1'],
    ['https://x.app/?%72oom=K7Q2MX', 'https://x.app/'],
  ]) {
    assert.strictEqual(removeRoomParam(url), expected);
  }
});

test('malformed input does not throw', () => {
  for (const input of [undefined, null, 42, {}, Object.create(null), '%', '?room=%', '?room=%E0%A4%A', '?%',
    'http://[bad/?room=%ZZ', '?&&==&', '#', '\ud800?room=\ud800']) {
    assert.strictEqual(readRoomId(input), null);
    assert.doesNotThrow(() => hasRoomParam(input));
    assert.doesNotThrow(() => removeRoomParam(input));
  }
});
