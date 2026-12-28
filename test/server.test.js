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
