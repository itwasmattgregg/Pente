const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { once } = require('node:events');
const WebSocket = require('ws');
const { createSignalingServer, optionsFromEnv } = require('../server.js');

const originalLog = console.log;
const originalError = console.error;

before(() => {
  console.log = () => {};
  console.error = () => {};
});

after(() => {
  console.log = originalLog;
  console.error = originalError;
});

// Starts a server on a free port that is closed when the test ends
async function startServer(t, options) {
  const signaling = createSignalingServer(options);
  const port = await signaling.listen(0);
  t.after(() => signaling.close());
  return { signaling, port, url: `ws://127.0.0.1:${port}` };
}

// Connects a client that queues what it receives, so no message is missed
async function connect(url, options) {
  const ws = new WebSocket(url, options);
  const messages = [];
  const waiting = [];

  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const resolve = waiting.shift();
    if (resolve) {
      resolve(message);
    } else {
      messages.push(message);
    }
  });
  const closed = new Promise((resolve) => ws.on('close', resolve));
  await once(ws, 'open');
  // A server that drops the socket can surface as a reset; close follows
  ws.on('error', () => {});

  return {
    ws,
    closed, // resolves with the close code
    sendRaw: (raw) => ws.send(raw),
    send: (message) => ws.send(JSON.stringify(message)),
    next: () =>
      messages.length > 0
        ? Promise.resolve(messages.shift())
        : new Promise((resolve) => waiting.push(resolve)),
  };
}

async function request(client, message) {
  client.send(message);
  return client.next();
}

async function connectPair(url, roomId = 'ABC123') {
  const creator = await connect(url);
  const joiner = await connect(url);
  assert.deepStrictEqual(await request(creator, { type: 'create', roomId }), {
    type: 'room-created',
    roomId,
  });
  assert.deepStrictEqual(await request(joiner, { type: 'join', roomId }), {
    type: 'room-joined',
    roomId,
  });
  assert.deepStrictEqual(await creator.next(), { type: 'peer-joined' });
  return { creator, joiner };
}

function errorMessage(error) {
  return { type: 'error', error };
}

test('create, join and relay a full handshake', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const { creator, joiner } = await connectPair(url);

  const offer = { type: 'offer', roomId: 'ABC123', offer: { type: 'offer', sdp: 'o' } };
  creator.send(offer);
  assert.deepStrictEqual(await joiner.next(), offer);

  const answer = { type: 'answer', roomId: 'ABC123', answer: { type: 'answer', sdp: 'a' } };
  joiner.send(answer);
  assert.deepStrictEqual(await creator.next(), answer);

  // A burst of candidates must pass the default rate limit
  for (let i = 0; i < 50; i++) {
    creator.send({ type: 'ice-candidate', roomId: 'ABC123', candidate: { candidate: `c${i}` } });
  }
  for (let i = 0; i < 50; i++) {
    assert.deepStrictEqual(await joiner.next(), {
      type: 'ice-candidate',
      roomId: 'ABC123',
      candidate: { candidate: `c${i}` },
    });
  }
});

test('room IDs are trimmed and case-insensitive', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const creator = await connect(url);
  const joiner = await connect(url);
  await request(creator, { type: 'create', roomId: 'ABC123' });
  assert.deepStrictEqual(await request(joiner, { type: 'join', roomId: ' abc123 ' }), {
    type: 'room-joined',
    roomId: 'ABC123',
  });
});

test('refuses missing, full and duplicate rooms', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const third = await connect(url);
  assert.deepStrictEqual(
    await request(third, { type: 'join', roomId: 'ABC123' }),
    errorMessage('Room does not exist')
  );
  await connectPair(url);
  assert.deepStrictEqual(
    await request(third, { type: 'join', roomId: 'ABC123' }),
    errorMessage('Room is full')
  );
  assert.deepStrictEqual(
    await request(third, { type: 'create', roomId: 'abc123' }),
    errorMessage('Room already exists')
  );
});

test('refuses invalid room IDs', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, { maxFailedJoins: 100 });
  const client = await connect(url);
  const invalid = [undefined, null, 123456, {}, ['ABC123'], '', 'ABC', 'A'.repeat(13), 'ABC-12', 'ABC\n123'];
  for (const roomId of invalid) {
    for (const type of ['create', 'join']) {
      assert.deepStrictEqual(
        await request(client, { type, roomId }),
        errorMessage('Invalid room ID')
      );
    }
  }
  assert.strictEqual(signaling.rooms.size, 0);
});

test('a socket cannot relay into a room it is not in', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const { creator, joiner } = await connectPair(url, 'ROOM01');
  const outsider = await connect(url);
  const injected = { type: 'offer', roomId: 'ROOM01', offer: { sdp: 'evil' } };

  assert.deepStrictEqual(
    await request(outsider, injected),
    errorMessage('Room does not exist')
  );

  // Being in another room does not help either
  await request(outsider, { type: 'create', roomId: 'ROOM02' });
  outsider.send(injected);
  assert.deepStrictEqual(
    await request(outsider, { type: 'unknown' }),
    errorMessage('Unknown message type')
  );

  // The first thing each member receives is the other's message
  creator.send({ type: 'offer', offer: { sdp: 'real' } });
  assert.strictEqual((await joiner.next()).offer.sdp, 'real');
  joiner.send({ type: 'answer', answer: { sdp: 'real' } });
  assert.strictEqual((await creator.next()).answer.sdp, 'real');
});

test('relays only whitelisted fields, with the real room ID', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const { creator, joiner } = await connectPair(url);
  creator.send({
    type: 'offer',
    roomId: 'OTHER1',
    offer: { sdp: 'o' },
    answer: { sdp: 'x' },
    extra: 'x',
  });
  assert.deepStrictEqual(await joiner.next(), {
    type: 'offer',
    roomId: 'ABC123',
    offer: { sdp: 'o' },
  });
});

test('refuses relay payloads that are not objects', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const { creator } = await connectPair(url);
  for (const offer of [undefined, null, 'sdp', 1, []]) {
    assert.deepStrictEqual(
      await request(creator, { type: 'offer', offer }),
      errorMessage('Invalid message format')
    );
  }
});

test('a socket can only be in one room', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t);
  const client = await connect(url);
  await request(client, { type: 'create', roomId: 'ROOM01' });
  for (const message of [
    { type: 'create', roomId: 'ROOM02' },
    { type: 'join', roomId: 'ROOM01' },
  ]) {
    assert.deepStrictEqual(
      await request(client, message),
      errorMessage('Already in a room')
    );
  }
  assert.deepStrictEqual([...signaling.rooms.keys()], ['ROOM01']);
});

test('refuses malformed messages', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const client = await connect(url);
  for (const raw of ['not json', '', 'null', '[]', '42', '"create"']) {
    client.sendRaw(raw);
    assert.deepStrictEqual(await client.next(), errorMessage('Invalid message format'));
  }
  assert.deepStrictEqual(await request(client, {}), errorMessage('Unknown message type'));
});

test('survives a deeply nested payload', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const { creator, joiner } = await connectPair(url);
  const depth = 30000;
  creator.sendRaw(
    `{"type":"offer","offer":{"a":${'['.repeat(depth)}${']'.repeat(depth)}}}`
  );
  creator.send({ type: 'offer', offer: { sdp: 'after' } });
  let message = await joiner.next();
  if (message.offer.a) {
    message = await joiner.next();
  }
  assert.strictEqual(message.offer.sdp, 'after');
});

test('closes the connection on an oversized payload', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const client = await connect(url);
  client.sendRaw('x'.repeat(64 * 1024 + 1));
  assert.strictEqual(await client.closed, 1009);
});

test('rate limits a socket and closes it on sustained abuse', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t, {
    rateLimitBurst: 3,
    rateLimitPerSecond: 0,
    maxRateLimitViolations: 2,
  });
  const client = await connect(url);
  for (let i = 0; i < 5; i++) {
    client.send({ type: 'unknown' });
  }
  for (let i = 0; i < 3; i++) {
    assert.deepStrictEqual(await client.next(), errorMessage('Unknown message type'));
  }
  for (let i = 0; i < 2; i++) {
    assert.deepStrictEqual(await client.next(), errorMessage('Too many requests'));
  }
  assert.strictEqual(await client.closed, 1008);
});

test('closes a socket after too many failed joins', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t);
  const client = await connect(url);
  for (let i = 0; i < 10; i++) {
    assert.deepStrictEqual(
      await request(client, { type: 'join', roomId: `GUESS${i}` }),
      errorMessage('Room does not exist')
    );
  }
  assert.strictEqual(await client.closed, 1008);
});

test('caps the number of rooms', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t, { maxRooms: 1 });
  const first = await connect(url);
  const second = await connect(url);
  await request(first, { type: 'create', roomId: 'ROOM01' });
  assert.deepStrictEqual(
    await request(second, { type: 'create', roomId: 'ROOM02' }),
    errorMessage('Server is busy')
  );
});

test('caps the number of connections', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t, { maxConnections: 1 });
  const first = await connect(url);
  const second = await connect(url);
  assert.deepStrictEqual(await second.next(), errorMessage('Server is busy'));
  assert.strictEqual(await second.closed, 1013);
  assert.strictEqual(
    (await request(first, { type: 'create', roomId: 'ROOM01' })).type,
    'room-created'
  );
});

test('a room can be re-joined, and is deleted when empty', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t);
  const { creator, joiner } = await connectPair(url);

  joiner.ws.close();
  assert.deepStrictEqual(await creator.next(), { type: 'peer-disconnected' });

  const replacement = await connect(url);
  assert.strictEqual(
    (await request(replacement, { type: 'join', roomId: 'ABC123' })).type,
    'room-joined'
  );
  assert.deepStrictEqual(await creator.next(), { type: 'peer-joined' });

  creator.ws.close();
  assert.deepStrictEqual(await replacement.next(), { type: 'peer-disconnected' });
  assert.strictEqual(signaling.rooms.size, 1);

  const [serverSocket] = signaling.rooms.get('ABC123').clients;
  const serverClosed = once(serverSocket, 'close');
  replacement.ws.close();
  await serverClosed;
  assert.strictEqual(signaling.rooms.size, 0);
});

test('terminates sockets that stop answering pings', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t, { heartbeatInterval: 250 });
  const responsive = await connect(url);
  const silent = await connect(url, { autoPong: false });
  assert.strictEqual(await silent.closed, 1006);
  assert.strictEqual(
    (await request(responsive, { type: 'create', roomId: 'ROOM01' })).type,
    'room-created'
  );
});

test('answers plain HTTP requests', { timeout: 5000 }, async (t) => {
  const { port } = await startServer(t);
  for (const [path, status] of [['/health', 200], ['/', 200], ['/other', 404]]) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    await response.text();
    assert.strictEqual(response.status, status, path);
  }
});

test('allows any origin by default', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(t, optionsFromEnv({}));
  const client = await connect(url, { origin: 'https://anything.example' });
  assert.strictEqual(
    (await request(client, { type: 'create', roomId: 'ROOM01' })).type,
    'room-created'
  );
});

test('ALLOWED_ORIGINS refuses other origins', { timeout: 5000 }, async (t) => {
  const { url } = await startServer(
    t,
    optionsFromEnv({ ALLOWED_ORIGINS: 'https://pente.example, https://www.pente.example/' })
  );
  await connect(url, { origin: 'https://pente.example' });
  await connect(url, { origin: 'https://www.pente.example' });
  await assert.rejects(connect(url, { origin: 'https://evil.example' }), /403/);
  await assert.rejects(connect(url), /403/);
});

test('reads limits from the environment', () => {
  const options = optionsFromEnv({ MAX_ROOMS: '7', MAX_CONNECTIONS: 'lots' });
  assert.strictEqual(options.maxRooms, 7);
  assert.strictEqual(options.maxConnections, 1000);
});

// Per-IP limits. Client addresses are simulated with a trusted header, and
// time with a clock that only moves when a test moves it.

const IP_HEADER = 'x-real-ip';
const IP_A = '203.0.113.7';
const IP_B = '203.0.113.8';

function fakeClock() {
  const clock = { time: 1000, now: () => clock.time };
  return clock;
}

function connectFrom(url, address, header = IP_HEADER) {
  return connect(url, { headers: { [header]: address } });
}

async function assertAccepted(client) {
  assert.deepStrictEqual(
    await request(client, { type: 'unknown' }),
    errorMessage('Unknown message type')
  );
}

async function assertRefused(client) {
  assert.deepStrictEqual(await client.next(), errorMessage('Server is busy'));
  assert.strictEqual(await client.closed, 1013);
}

async function assertJoin(client, roomId, error) {
  assert.deepStrictEqual(
    await request(client, { type: 'join', roomId }),
    error ? errorMessage(error) : { type: 'room-joined', roomId }
  );
}

// Waits for the server to notice something, bounded by the test timeout
async function until(condition) {
  while (!condition()) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

test('counts direct connections by their socket address', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, { maxConnectionsPerIp: 1 });
  await assertAccepted(await connect(url));
  await assertRefused(await connect(url));
  assert.deepStrictEqual([...signaling.trackedIps.keys()], ['127.0.0.1']);
});

// Behind a proxy the socket address is the proxy's. Counting by it would put all
// players under one limit, and an unconfigured header cannot be trusted either.
test('has no per-address limit behind a proxy until a header is configured', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, {
    maxConnectionsPerIp: 1,
    maxFailedJoinsPerIp: 2,
    maxConnections: 4,
  });
  const first = await connectFrom(url, IP_A);
  await assertAccepted(first);
  await assertAccepted(await connectFrom(url, IP_A));
  await assertAccepted(await connectFrom(url, IP_B, 'x-forwarded-for'));
  // The header value is never used as a key, and nothing is stored
  assert.strictEqual(signaling.trackedIps.size, 0);

  // Failed joins are not shared between these connections...
  for (let i = 0; i < 2; i++) {
    await assertJoin(first, 'NOROOM', 'Room does not exist');
  }
  const other = await connectFrom(url, IP_A);
  await assertJoin(other, 'NOROOM', 'Room does not exist');

  // ...and the global cap still holds and is released on close
  await assertRefused(await connectFrom(url, IP_A));
  other.ws.close();
  await other.closed;
  await until(() => signaling.wss.clients.size === 3);
  await assertAccepted(await connectFrom(url, IP_A));
  assert.strictEqual(signaling.trackedIps.size, 0);
});

test('limits each address in the configured header separately', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, {
    clientIpHeader: 'X-Real-IP',
    maxConnectionsPerIp: 1,
  });
  await assertAccepted(await connectFrom(url, IP_A));
  await assertRefused(await connectFrom(url, IP_A));
  await assertAccepted(await connectFrom(url, IP_B));
  assert.deepStrictEqual([...signaling.trackedIps.keys()], [IP_A, IP_B]);
});

test('uses the last entry of an address list', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, {
    clientIpHeader: 'x-forwarded-for',
    maxConnectionsPerIp: 1,
  });
  await assertAccepted(await connectFrom(url, `198.51.100.1, ${IP_A}`, 'x-forwarded-for'));
  await assertRefused(await connectFrom(url, `198.51.100.2,${IP_A}`, 'x-forwarded-for'));
  await assertAccepted(await connectFrom(url, `${IP_A}, ${IP_B}`, 'x-forwarded-for'));
  assert.deepStrictEqual([...signaling.trackedIps.keys()], [IP_A, IP_B]);
});

test('falls back to the socket address without a valid header', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, { clientIpHeader: IP_HEADER });
  await connect(url);
  const invalid = ['', 'unknown', '1.2.3', '1.2.3.4.5', '999.1.1.1', '[::1', ':::', `${IP_A},`];
  for (const value of invalid) {
    await connectFrom(url, value);
  }
  assert.deepStrictEqual(
    [...signaling.trackedIps].map(([key, ip]) => [key, ip.connections]),
    [['127.0.0.1', invalid.length + 1]]
  );
});

test('groups the forms and /64 prefix of an address', { timeout: 5000 }, async (t) => {
  for (const [key, values] of [
    [IP_A, [IP_A, ` ${IP_A} `, `${IP_A}:4711`, `::ffff:${IP_A}`, `::FFFF:${IP_A}`, '::ffff:cb00:7107', `[::ffff:${IP_A}]:4711`]],
    ['2001:db8:0:1::/64', ['2001:db8:0:1::1', '2001:DB8:0:1:ffff:ffff:ffff:ffff', '2001:0db8:0000:0001::', '[2001:db8:0:1::2]', '[2001:db8:0:1::2]:443', '2001:db8::1:0:0:0:3']],
    ['2001:db8:0:2::/64', ['2001:db8:0:2::1']],
    ['fe80:0:0:0::/64', ['fe80::1', 'fe80::1%eth0']],
    ['0:0:0:0::/64', ['::1']],
  ]) {
    const { signaling, url } = await startServer(t, { clientIpHeader: IP_HEADER });
    for (const value of values) {
      await connectFrom(url, value);
      assert.deepStrictEqual([...signaling.trackedIps.keys()], [key], value);
    }
    assert.strictEqual(signaling.trackedIps.get(key).connections, values.length);
  }
});

test('closing a connection frees its slot exactly once', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, {
    clientIpHeader: IP_HEADER,
    maxConnectionsPerIp: 3,
  });
  const clients = [];
  for (let i = 0; i < 3; i++) {
    clients.push(await connectFrom(url, IP_A));
  }
  const ip = signaling.trackedIps.get(IP_A);

  // One round for each way in which a connection can end
  for (const end of [
    (client) => client.ws.close(),
    (client) => client.ws.terminate(),
    (client) => client.sendRaw('x'.repeat(64 * 1024 + 1)), // server-side error
    () => [...signaling.wss.clients][0].terminate(),
  ]) {
    // Refused connections must not change the count, neither now nor on close
    await assertRefused(await connectFrom(url, IP_A));
    await until(() => signaling.wss.clients.size === 3);
    assert.strictEqual(ip.connections, 3);

    const client = clients.shift();
    end(client);
    await client.closed;
    await until(() => signaling.wss.clients.size === 2);
    assert.strictEqual(ip.connections, 2);

    clients.push(await connectFrom(url, IP_A));
    await assertAccepted(clients.at(-1));
    assert.strictEqual(ip.connections, 3);
  }

  clients.forEach((client) => client.ws.close());
  await until(() => signaling.wss.clients.size === 0);
  assert.strictEqual(ip.connections, 0);
});

test('a connection dropped by the heartbeat frees its slot', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, {
    clientIpHeader: IP_HEADER,
    maxConnectionsPerIp: 1,
    heartbeatInterval: 100,
  });
  const silent = await connect(url, { autoPong: false, headers: { [IP_HEADER]: IP_A } });
  await silent.closed;
  await until(() => signaling.wss.clients.size === 0);
  assert.strictEqual(signaling.trackedIps.get(IP_A).connections, 0);
  await assertAccepted(await connectFrom(url, IP_A));
});

test('connections refused by the global cap are not counted', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, {
    clientIpHeader: IP_HEADER,
    maxConnections: 1,
  });
  await connectFrom(url, IP_A);
  await assertRefused(await connectFrom(url, IP_A));
  await assertRefused(await connectFrom(url, IP_B));
  assert.strictEqual(signaling.trackedIps.get(IP_A).connections, 1);
  assert.strictEqual(signaling.trackedIps.size, 1);
});

test('limits how fast an address opens connections', { timeout: 5000 }, async (t) => {
  const clock = fakeClock();
  const { url } = await startServer(t, {
    clientIpHeader: IP_HEADER,
    maxConnectionsPerIpPerMinute: 3,
    now: clock.now,
  });
  for (let i = 0; i < 3; i++) {
    const client = await connectFrom(url, IP_A);
    client.ws.close();
    await client.closed;
  }
  clock.time += 59999;
  await assertRefused(await connectFrom(url, IP_A));
  await assertAccepted(await connectFrom(url, IP_B));

  // The refused attempt did not extend the window
  clock.time += 1;
  await assertAccepted(await connectFrom(url, IP_A));
});

test('failed joins add up across the connections of an address', { timeout: 5000 }, async (t) => {
  const clock = fakeClock();
  const { url } = await startServer(t, {
    clientIpHeader: IP_HEADER,
    maxFailedJoinsPerIp: 4,
    failedJoinWindowMs: 5000,
    now: clock.now,
  });
  const creator = await connectFrom(url, IP_B);
  await request(creator, { type: 'create', roomId: 'ROOM01' });

  // Every kind of failed join counts, and a successful one resets nothing
  let client = await connectFrom(url, IP_A);
  await assertJoin(client, 'NOROOM', 'Room does not exist');
  await assertJoin(client, '!', 'Invalid room ID');
  await assertJoin(client, 'ROOM01');
  const other = await connectFrom(url, IP_A);
  await assertJoin(other, 'ROOM01', 'Room is full');
  client.ws.close();
  await client.closed;
  client = await connectFrom(url, IP_A);
  await assertJoin(client, 'NOROOM', 'Room does not exist');

  // Blocked, even for a room that exists and has space
  clock.time += 4999;
  client = await connectFrom(url, IP_A);
  await assertJoin(client, 'ROOM01', 'Too many requests');
  assert.strictEqual(await client.closed, 1008);

  // Creating a room is still possible, and other addresses are unaffected
  client = await connectFrom(url, IP_A);
  assert.strictEqual(
    (await request(client, { type: 'create', roomId: 'ROOM02' })).type,
    'room-created'
  );
  const unaffected = await connectFrom(url, IP_B);
  await assertJoin(unaffected, 'ROOM01');
  unaffected.ws.close();
  await unaffected.closed;
  assert.deepStrictEqual(await creator.next(), { type: 'peer-joined' });
  assert.deepStrictEqual(await creator.next(), { type: 'peer-disconnected' });
  assert.deepStrictEqual(await creator.next(), { type: 'peer-joined' });
  assert.deepStrictEqual(await creator.next(), { type: 'peer-disconnected' });

  // The block ends with the window, which the refused join did not extend
  clock.time += 1;
  await assertJoin(await connectFrom(url, IP_A), 'ROOM01');
});

test('forgets addresses once nothing about them is left to count', { timeout: 5000 }, async (t) => {
  const clock = fakeClock();
  const { signaling, url } = await startServer(t, {
    clientIpHeader: IP_HEADER,
    failedJoinWindowMs: 120000,
    ipSweepInterval: 5,
    now: clock.now,
  });
  const { trackedIps } = signaling;
  const sweeps = () => new Promise((resolve) => setTimeout(resolve, 30));

  const guesser = await connectFrom(url, IP_A);
  await assertJoin(guesser, 'NOROOM', 'Room does not exist');
  const visitor = await connectFrom(url, IP_B);
  const staying = await connectFrom(url, '203.0.113.9');
  guesser.ws.close();
  visitor.ws.close();
  await until(() => signaling.wss.clients.size === 1);
  await sweeps();
  assert.strictEqual(trackedIps.size, 3);

  clock.time += 60000; // only the failed join still counts
  await until(() => !trackedIps.has(IP_B));
  assert.deepStrictEqual([...trackedIps.keys()], [IP_A, '203.0.113.9']);

  clock.time += 60000;
  await until(() => !trackedIps.has(IP_A));
  await sweeps();
  assert.deepStrictEqual([...trackedIps.keys()], ['203.0.113.9']);

  // With all windows over, the last close removes the entry by itself
  staying.ws.close();
  await until(() => trackedIps.size === 0);
});

test('bounds the number of tracked addresses', { timeout: 5000 }, async (t) => {
  const { signaling, url } = await startServer(t, {
    clientIpHeader: IP_HEADER,
    maxTrackedIps: 3,
  });
  const { trackedIps } = signaling;
  await connectFrom(url, IP_A); // stays connected, so it is never evicted
  for (let i = 1; i <= 10; i++) {
    const client = await connectFrom(url, `198.51.100.${i}`);
    await assertAccepted(client);
    client.ws.close();
    await until(() => signaling.wss.clients.size === 1);
    assert.ok(trackedIps.size <= 3);
  }
  assert.deepStrictEqual([...trackedIps.keys()], [IP_A, '198.51.100.9', '198.51.100.10']);

  // With no idle entry left, new addresses are still let in
  for (const address of ['192.0.2.1', '192.0.2.2', '192.0.2.3']) {
    await assertAccepted(await connectFrom(url, address));
  }
  assert.deepStrictEqual([...trackedIps.keys()], [IP_A, '192.0.2.1', '192.0.2.2', '192.0.2.3']);
});

test('never logs client addresses', { timeout: 5000 }, async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')));
  const { url } = await startServer(t, {
    clientIpHeader: IP_HEADER,
    maxConnectionsPerIp: 1,
    maxFailedJoinsPerIp: 1,
  });
  const client = await connectFrom(url, IP_A);
  await assertRefused(await connectFrom(url, IP_A));
  await assertJoin(client, 'NOROOM', 'Room does not exist');
  await assertJoin(client, 'NOROOM', 'Too many requests');
  await connectFrom(url, 'not-an-address');
  assert.ok(lines.length > 0);
  assert.doesNotMatch(lines.join('\n'), /203\.0\.113|127\.0\.0\.1|not-an-address/);
});

test('reads the per-IP options from the environment', () => {
  const options = optionsFromEnv({
    CLIENT_IP_HEADER: ' X-Real-IP ',
    MAX_CONNECTIONS_PER_IP: '5',
    MAX_CONNECTIONS_PER_IP_PER_MINUTE: '6',
    MAX_FAILED_JOINS_PER_IP: '7',
  });
  assert.strictEqual(options.clientIpHeader, 'x-real-ip');
  assert.strictEqual(options.maxConnectionsPerIp, 5);
  assert.strictEqual(options.maxConnectionsPerIpPerMinute, 6);
  assert.strictEqual(options.maxFailedJoinsPerIp, 7);

  const defaults = optionsFromEnv({
    MAX_CONNECTIONS_PER_IP: '0',
    MAX_CONNECTIONS_PER_IP_PER_MINUTE: '-1',
    MAX_FAILED_JOINS_PER_IP: 'many',
  });
  assert.strictEqual(defaults.clientIpHeader, '');
  assert.strictEqual(defaults.maxConnectionsPerIp, 100);
  assert.strictEqual(defaults.maxConnectionsPerIpPerMinute, 300);
  assert.strictEqual(defaults.maxFailedJoinsPerIp, 100);
});
