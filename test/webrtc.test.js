const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const {
    install, installFetch, settle, sockets, peers, FakeWebSocket, FakeDataChannel, FakePeerConnection
} = require('./webrtc-fakes.js');
const { WebRTCManager } = require('../webrtc.js');

const originalConsole = { warn: console.warn, error: console.error };
const managers = [];
const unhandled = [];
process.on('unhandledRejection', (error) => unhandled.push(error));

beforeEach(() => {
    install();
    unhandled.length = 0;
    console.warn = () => {};
    console.error = () => {};
});

afterEach(async () => {
    managers.splice(0).forEach((manager) => manager.disconnect());
    await settle();
    Object.assign(console, originalConsole);
    assert.deepStrictEqual(unhandled, []);
});

function createManager() {
    const manager = new WebRTCManager();
    const log = { status: [], errors: [], connection: [], messages: [] };
    manager.onStatusChange = (text, state) => log.status.push([text, state]);
    manager.onError = (text) => log.errors.push(text);
    manager.onConnectionChange = (connected) => log.connection.push(connected);
    manager.onMessage = (message) => log.messages.push(message);
    managers.push(manager);
    return { manager, log };
}

function lastState(log) {
    return log.status[log.status.length - 1][1];
}

// Creator that is waiting for an opponent
function createWaitingCreator() {
    const setup = createManager();
    setup.manager.createRoom('ABC123');
    const ws = sockets[sockets.length - 1];
    ws.open();
    ws.receive({ type: 'room-created', roomId: 'ABC123' });
    return { ...setup, ws, pc: peers[peers.length - 1] };
}

async function createConnectedCreator() {
    const setup = createWaitingCreator();
    setup.ws.receive({ type: 'peer-joined' });
    await settle();
    setup.ws.receive({ type: 'answer', answer: { type: 'answer', sdp: 'fake' } });
    await settle();
    setup.pc.changeState('connecting');
    setup.pc.changeState('connected');
    setup.pc.channel.open();
    return setup;
}

function resolvedUrl({ attribute = null, config, protocol = 'http:', hostname = 'example.test' }) {
    document.serverAttribute = attribute;
    window.WS_SERVER_URL = config;
    window.location.protocol = protocol;
    window.location.hostname = hostname;
    return new WebRTCManager().resolveServerUrl();
}

test('server URL: attribute wins over config, config wins over default', () => {
    assert.strictEqual(resolvedUrl({ attribute: 'wss://attr.test', config: 'wss://config.test' }), 'wss://attr.test');
    assert.strictEqual(resolvedUrl({ config: 'wss://config.test' }), 'wss://config.test');
    assert.strictEqual(resolvedUrl({}), 'ws://example.test:8080');
    assert.strictEqual(resolvedUrl({ protocol: 'https:' }), 'wss://example.test:8080');
});

test('server URL: placeholder and unusable config values are ignored', () => {
    const placeholder = 'wss://your-websocket-server-url.com';
    for (const config of [placeholder, placeholder + '/', 'https://config.test', 42, null, '', 'ws://:8080']) {
        assert.strictEqual(resolvedUrl({ config }), 'ws://example.test:8080', String(config));
    }
    assert.strictEqual(resolvedUrl({ attribute: placeholder, config: 'wss://config.test' }), 'wss://config.test');
});

test('server URL: a file:// page falls back to localhost', () => {
    assert.strictEqual(resolvedUrl({ protocol: 'file:', hostname: '' }), 'ws://localhost:8080');
    // The page itself may have built this from the empty hostname
    assert.strictEqual(resolvedUrl({ protocol: 'file:', hostname: '', config: 'ws://:8080' }), 'ws://localhost:8080');
});

test('waits for the page config before connecting', async () => {
    let ready;
    window.penteConfigReady = new Promise((resolve) => { ready = resolve; });
    const { manager } = createManager();
    manager.createRoom('ABC123');
    await settle();
    assert.strictEqual(sockets.length, 0);
    window.WS_SERVER_URL = 'wss://config.test';
    ready();
    await settle();
    assert.strictEqual(sockets.length, 1);
    assert.strictEqual(sockets[0].url, 'wss://config.test');
});

test('a config that rejects or never settles does not block connecting', async () => {
    window.penteConfigReady = Promise.reject(new Error('nope'));
    createManager().manager.createRoom('ABC123');
    await settle();
    assert.strictEqual(sockets.length, 1);

    window.penteConfigReady = new Promise(() => {});
    const { manager } = createManager();
    manager.configTimeoutMs = 5;
    manager.createRoom('ABC123');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.strictEqual(sockets.length, 2);
});

test('disconnect while waiting for the config cancels the attempt', async () => {
    let ready;
    window.penteConfigReady = new Promise((resolve) => { ready = resolve; });
    const { manager } = createManager();
    manager.createRoom('ABC123');
    manager.disconnect();
    ready();
    await settle();
    assert.strictEqual(sockets.length, 0);
});

test('a throwing WebSocket constructor is reported and the manager stays usable', () => {
    const { manager, log } = createManager();
    FakeWebSocket.throwOnConstruct = true;
    manager.createRoom('ABC123');
    assert.strictEqual(log.errors.length, 1);
    assert.strictEqual(lastState(log), 'error');
    assert.deepStrictEqual(log.connection, [false]);

    FakeWebSocket.throwOnConstruct = false;
    manager.createRoom('ABC123');
    assert.strictEqual(sockets.length, 1);
});

test('room IDs are trimmed and uppercased', () => {
    const { manager } = createManager();
    manager.joinRoom('  abc123 ');
    sockets[0].open();
    assert.deepStrictEqual(sockets[0].sent, [{ type: 'join', roomId: 'ABC123' }]);
});

test('malformed signaling messages are ignored', async () => {
    const { ws, log, manager } = createWaitingCreator();
    const before = log.status.length;
    for (const data of ['not json', 'null', '42', '"text"', '[]', '{}', '{"type":5}', '{"type":"unknown"}']) {
        ws.receiveRaw(data);
    }
    await settle();
    assert.strictEqual(log.status.length, before);
    assert.deepStrictEqual(log.errors, []);
    assert.strictEqual(manager.getMyPlayerNumber(), 2);
});

test('malformed data channel messages are ignored, valid ones are forwarded', async () => {
    const { pc, log } = await createConnectedCreator();
    for (const data of ['not json', 'null', '42', '[]', '{}', '{"type":null}']) {
        pc.channel.onmessage({ data });
    }
    pc.channel.onmessage({ data: '{"type":"move","row":1}' });
    assert.deepStrictEqual(log.messages, [{ type: 'move', row: 1 }]);
});

test('connected is reported once, only when the channel opens, and never false while connecting', async () => {
    const { ws, pc, log, manager } = createWaitingCreator();
    ws.receive({ type: 'peer-joined' });
    await settle();
    assert.strictEqual(ws.sent.filter((message) => message.type === 'offer').length, 1);
    pc.changeState('connecting');
    pc.changeState('connected');
    assert.deepStrictEqual(log.connection, []);
    assert.notStrictEqual(lastState(log), 'connected');

    pc.channel.open();
    pc.channel.onopen({});
    assert.deepStrictEqual(log.connection, [true]);
    assert.strictEqual(lastState(log), 'connected');
    assert.deepStrictEqual(pc.channel.sent, [{ type: 'player-assignment', playerNumber: 2 }]);
    assert.strictEqual(manager.sendMessage({ type: 'move' }), true);

    // A temporary interruption is not the end of the session
    pc.changeState('disconnected');
    pc.changeState('connected');
    assert.deepStrictEqual(log.connection, [true]);
    assert.strictEqual(lastState(log), 'connected');
});

test('joiner answers the offer, applies buffered candidates and uses the received channel', async () => {
    const { manager, log } = createManager();
    manager.joinRoom('ABC123');
    const ws = sockets[0];
    ws.open();
    ws.receive({ type: 'room-joined', roomId: 'ABC123' });
    ws.receive({ type: 'ice-candidate', candidate: { candidate: 'early' } });
    assert.strictEqual(peers[0].candidates.length, 0);
    ws.receive({ type: 'offer', offer: { type: 'offer', sdp: 'fake' } });
    await settle();
    assert.strictEqual(peers[0].candidates.length, 1);
    assert.strictEqual(ws.sent[ws.sent.length - 1].type, 'answer');

    const channel = new FakeDataChannel();
    channel.readyState = 'open';
    peers[0].ondatachannel({ channel });
    assert.deepStrictEqual(log.connection, [true]);
    assert.strictEqual(manager.getMyPlayerNumber(), 1);
});

test('retry after "Room does not exist" closes the first socket and works', async () => {
    const { manager, log } = createManager();
    manager.joinRoom('WRONG1');
    sockets[0].open();
    sockets[0].receive({ type: 'error', error: 'Room does not exist' });
    await settle();
    assert.deepStrictEqual(log.errors, ['Room does not exist']);
    assert.deepStrictEqual(log.connection, [false]);
    assert.strictEqual(sockets[0].closeCalls, 1);

    manager.joinRoom('RIGHT1');
    sockets[1].open();
    sockets[1].receive({ type: 'room-joined', roomId: 'RIGHT1' });
    assert.strictEqual(manager.getMyPlayerNumber(), 1);
});

test('a new attempt can be started from inside onError', () => {
    const { manager } = createManager();
    manager.onError = () => manager.joinRoom('RIGHT1');
    manager.joinRoom('WRONG1');
    sockets[0].open();
    sockets[0].receive({ type: 'error', error: 'Room does not exist' });
    sockets[1].open();
    assert.deepStrictEqual(sockets[1].sent, [{ type: 'join', roomId: 'RIGHT1' }]);
});

test('late events from a torn-down session are ignored', async () => {
    const { manager, log, ws, pc } = createWaitingCreator();
    const channel = pc.channel;
    ws.receive({ type: 'peer-joined' }); // offer is still being created
    manager.createRoom('NEW123');
    const statusCount = log.status.length;
    await settle();
    ws.receive({ type: 'room-created', roomId: 'ABC123' });
    ws.drop();
    pc.changeState('failed');
    channel.remoteClose();

    assert.strictEqual(ws.closeCalls, 1);
    assert.strictEqual(pc.closed, true);
    assert.strictEqual(log.status.length, statusCount);
    assert.deepStrictEqual(log.errors, []);
    assert.strictEqual(manager.getMyPlayerNumber(), null);
    sockets[1].open();
    assert.deepStrictEqual(sockets[1].sent, [{ type: 'create', roomId: 'NEW123' }]);
});

test('creator starts over when the joiner leaves before the channel opens', async () => {
    const { ws, pc, log, manager } = createWaitingCreator();
    ws.receive({ type: 'peer-joined' });
    await settle();
    ws.receive({ type: 'peer-disconnected' });
    assert.strictEqual(pc.closed, true);
    assert.strictEqual(peers.length, 2);
    assert.strictEqual(lastState(log), 'connecting');
    assert.strictEqual(manager.getMyPlayerNumber(), 2);

    ws.receive({ type: 'peer-joined' });
    await settle();
    assert.strictEqual(ws.sent.filter((message) => message.type === 'offer').length, 2);
    peers[1].channel.open();
    assert.deepStrictEqual(log.connection, [true]);
    assert.deepStrictEqual(log.errors, []);
});

test('a stray peer-disconnected while nobody has joined is ignored', () => {
    const { ws, pc, log } = createWaitingCreator();
    const statusCount = log.status.length;
    ws.receive({ type: 'peer-disconnected' });
    assert.strictEqual(log.status.length, statusCount);
    assert.strictEqual(pc.closed, false);
});

test('joiner is told when the creator leaves before the channel opens', () => {
    const { manager, log } = createManager();
    manager.joinRoom('ABC123');
    sockets[0].open();
    sockets[0].receive({ type: 'room-joined', roomId: 'ABC123' });
    sockets[0].receive({ type: 'peer-disconnected' });
    assert.strictEqual(log.errors.length, 1);
    assert.deepStrictEqual(log.connection, [false]);
});

test('signaling events after the channel is open do not disturb the game', async () => {
    const { ws, pc, log, manager } = await createConnectedCreator();
    const statusCount = log.status.length;
    ws.receive({ type: 'peer-disconnected' });
    ws.receive({ type: 'peer-joined' });
    ws.receive({ type: 'error', error: 'Room does not exist' });
    ws.drop();
    await settle();
    assert.strictEqual(log.status.length, statusCount);
    assert.deepStrictEqual(log.connection, [true]);
    assert.deepStrictEqual(log.errors, []);
    assert.strictEqual(pc.closed, false);
    assert.strictEqual(manager.sendMessage({ type: 'move' }), true);
});

test('losing the server before the channel is open fails the attempt', () => {
    const { ws, log, manager } = createWaitingCreator();
    ws.drop();
    assert.strictEqual(log.errors.length, 1);
    assert.strictEqual(lastState(log), 'error');
    assert.deepStrictEqual(log.connection, [false]);
    assert.strictEqual(manager.getMyPlayerNumber(), null);
});

test('a server that never answers times out', async () => {
    const { manager, log } = createManager();
    manager.connectTimeoutMs = 5;
    manager.createRoom('ABC123');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.strictEqual(log.errors.length, 1);
    assert.strictEqual(sockets[0].closeCalls, 1);
});

test('session ends once when the opponent leaves or the connection fails', async () => {
    const first = await createConnectedCreator();
    first.pc.channel.remoteClose();
    first.pc.changeState('failed');
    assert.deepStrictEqual(first.log.connection, [true, false]);
    assert.strictEqual(lastState(first.log), 'disconnected');
    assert.strictEqual(first.ws.closeCalls, 1);

    const second = await createConnectedCreator();
    second.pc.changeState('failed');
    assert.deepStrictEqual(second.log.connection, [true, false]);
    assert.strictEqual(second.log.errors.length, 1);
});

test('a bad offer or answer fails the attempt instead of hanging', async () => {
    const { ws, log } = createWaitingCreator();
    ws.receive({ type: 'peer-joined' });
    await settle();
    ws.receive({ type: 'answer' });
    await settle();
    assert.strictEqual(log.errors.length, 1);
    assert.strictEqual(ws.closeCalls, 1);
});

test('sending is guarded when the socket is closing or gone, and disconnect is idempotent', async () => {
    const { ws, pc, manager, log } = createWaitingCreator();
    const lateCandidate = pc.onicecandidate;
    const sent = ws.sent.length;
    ws.readyState = FakeWebSocket.CLOSING;
    lateCandidate({ candidate: { candidate: 'late' } });
    manager.disconnect();
    manager.disconnect();
    lateCandidate({ candidate: { candidate: 'late' } });
    assert.strictEqual(ws.sent.length, sent);
    assert.strictEqual(manager.sendMessage({ type: 'move' }), false);
    assert.strictEqual(manager.isConnected(), false);
    assert.strictEqual(manager.getMyPlayerNumber(), null);
    assert.deepStrictEqual(log.connection, [false]);
    assert.deepStrictEqual(log.status[log.status.length - 1], ['Disconnected', 'disconnected']);
});

// TURN configuration from /api/ice

const STUN = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
const TURN = { urls: ['turn:turn.test:3478'], username: '1700003600', credential: 'c2lnbmF0dXJl' };

// Attempt whose server connection is open while the /api/ice request is still pending
function startWithFetch(method) {
    const requests = installFetch();
    const setup = createManager();
    setup.manager[method]('ABC123');
    const ws = sockets[sockets.length - 1];
    ws.open();
    return { ...setup, ws, requests };
}

const sentTypes = (ws) => ws.sent.map((message) => message.type);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('ICE: without a usable answer exactly the two STUN servers are used', async () => {
    const answers = [
        (request) => request.respondWith({ ok: false, status: 404, json: async () => { throw new Error('unused'); } }),
        (request) => request.reject(new TypeError('Failed to fetch')),
        (request) => request.respondWith({ ok: true, json: async () => { throw new SyntaxError('not JSON'); } }),
        (request) => request.respond({ iceServers: [] })
    ];
    for (const answer of answers) {
        const { ws, log, requests } = startWithFetch('createRoom');
        ws.receive({ type: 'room-created' });
        assert.strictEqual(requests[0].url, '/api/ice');
        answer(requests[0]);
        await settle();
        assert.deepStrictEqual(peers.pop().configuration, { iceServers: STUN });
        assert.deepStrictEqual(log.errors, []);
        assert.strictEqual(lastState(log), 'connecting');
    }
});

test('ICE: a TURN entry is added after the STUN servers', async () => {
    const { ws, requests } = startWithFetch('createRoom');
    requests[0].respond({ iceServers: [TURN], ttl: 3600 });
    await settle();
    ws.receive({ type: 'room-created' });
    assert.deepStrictEqual(peers[0].configuration, { iceServers: [...STUN, TURN] });
    assert.strictEqual(requests.length, 1);
});

test('ICE: malformed answers and entries are ignored', () => {
    const { manager } = createManager();
    const parse = (config) => manager.parseIceConfig(config).iceServers;
    for (const config of [null, undefined, 42, 'text', [], {}, { iceServers: {} }, { iceServers: 'turn:a' }]) {
        assert.deepStrictEqual(parse(config), []);
    }
    const bad = [
        null, 'turn:a', 5, {}, [], { urls: [] }, { ...TURN, urls: 7 }, { ...TURN, urls: ['turn:a', null] },
        { ...TURN, urls: 'https://a' }, { ...TURN, urls: ['turn:a', 'javascript:b'] }, { ...TURN, urls: 'turn:' },
        { ...TURN, username: 5 }, { ...TURN, credential: {} }, { urls: 'turn:a' }, { urls: 'stun:a', username: 5 }
    ];
    assert.deepStrictEqual(parse({ iceServers: [...bad, { ...TURN, extra: 1 }, { urls: 'stun:a' }] }),
        [TURN, { urls: 'stun:a' }]);
    assert.strictEqual(parse({ iceServers: Array(20).fill(TURN) }).length, 4);
});

test('ICE: an entry the browser rejects falls back to STUN only', async () => {
    FakePeerConnection.rejectTurn = true;
    const { ws, log, requests } = startWithFetch('createRoom');
    ws.receive({ type: 'room-created' });
    requests[0].respond({ iceServers: [TURN], ttl: 3600 });
    await settle();
    assert.deepStrictEqual(peers[0].configuration, { iceServers: STUN });
    assert.deepStrictEqual(log.errors, []);
});

test('ICE: a request that never settles only delays the attempt until the timeout', async () => {
    window.fetch = () => new Promise(() => {}); // ignores the abort signal too
    const { manager, log } = createManager();
    manager.iceTimeoutMs = 20;
    manager.createRoom('ABC123');
    sockets[0].open();
    sockets[0].receive({ type: 'room-created' });
    await settle();
    assert.strictEqual(peers.length, 0);
    await wait(60);
    assert.deepStrictEqual(peers[0].configuration, { iceServers: STUN });
    assert.deepStrictEqual(log.errors, []);
});

test('ICE: a response body that never arrives times out too', async () => {
    window.fetch = async () => ({ ok: true, json: () => new Promise(() => {}) });
    const { manager } = createManager();
    manager.iceTimeoutMs = 20;
    manager.joinRoom('ABC123');
    sockets[0].open();
    sockets[0].receive({ type: 'room-joined' });
    await wait(60);
    assert.strictEqual(peers.length, 1);
});

test('ICE: creator handles a peer-joined that arrived during the request', async () => {
    const { ws, manager, requests } = startWithFetch('createRoom');
    ws.receive({ type: 'room-created' });
    ws.receive({ type: 'peer-joined' });
    await settle();
    assert.strictEqual(peers.length, 0);
    requests[0].respond({ iceServers: [TURN], ttl: 3600 });
    await settle();
    assert.strictEqual(peers.length, 1);
    assert.deepStrictEqual(sentTypes(ws), ['create', 'offer']);
    assert.strictEqual(manager.getMyPlayerNumber(), 2);
});

test('ICE: joiner handles an offer and candidates that arrived during the request', async () => {
    const { ws, requests } = startWithFetch('joinRoom');
    ws.receive({ type: 'room-joined' });
    ws.receive({ type: 'offer', offer: { type: 'offer', sdp: 'fake' } });
    ws.receive({ type: 'ice-candidate', candidate: { candidate: 'one' } });
    ws.receive({ type: 'ice-candidate', candidate: { candidate: 'two' } });
    await settle();
    assert.strictEqual(peers.length, 0);
    requests[0].respond({ iceServers: [TURN], ttl: 3600 });
    await settle();
    assert.deepStrictEqual(sentTypes(ws), ['join', 'answer']);
    assert.deepStrictEqual(peers[0].candidates.map(({ candidate }) => candidate), ['one', 'two']);
});

test('ICE: an opponent who joins and leaves during the request leaves the creator waiting', async () => {
    const { ws, log, requests } = startWithFetch('createRoom');
    for (const type of ['room-created', 'peer-joined', 'peer-disconnected', 'peer-joined']) {
        ws.receive({ type });
    }
    requests[0].reject(new Error('nope'));
    await settle();
    assert.deepStrictEqual(peers.map((pc) => pc.closed), [true, false]);
    assert.deepStrictEqual(sentTypes(ws), ['create', 'offer']);
    assert.deepStrictEqual(log.errors, []);
});

test('ICE: a server error is reported without waiting for the request', () => {
    const { ws, log, requests } = startWithFetch('joinRoom');
    ws.receive({ type: 'error', error: 'Room does not exist' });
    assert.deepStrictEqual(log.errors, ['Room does not exist']);
    assert.strictEqual(requests[0].signal.aborted, true);
});

test('ICE: a teardown during the request leaves no peer connection behind', async () => {
    const { ws, manager, log, requests } = startWithFetch('createRoom');
    ws.receive({ type: 'room-created' });
    ws.receive({ type: 'peer-joined' });
    requests[0].respond({ iceServers: [TURN], ttl: 3600 }); // answered, but not processed yet
    manager.disconnect();
    const statusCount = log.status.length;
    await settle();
    assert.strictEqual(requests[0].signal.aborted, true);
    assert.strictEqual(peers.length, 0);
    assert.strictEqual(log.status.length, statusCount);
    assert.strictEqual(manager.getMyPlayerNumber(), null);
});

test('ICE: a stale answer does not affect the attempt that replaced it', async () => {
    const { ws, manager, requests } = startWithFetch('createRoom');
    ws.receive({ type: 'room-created' });
    requests[0].respond({ iceServers: [TURN], ttl: 3600 });
    manager.joinRoom('NEW123');
    sockets[1].open();
    sockets[1].receive({ type: 'room-joined' });
    await settle();
    assert.strictEqual(peers.length, 0);
    requests[1].respond({ iceServers: [] });
    await settle();
    assert.strictEqual(peers.length, 1);
    assert.deepStrictEqual(peers[0].configuration, { iceServers: STUN });
    assert.strictEqual(manager.getMyPlayerNumber(), 1);
});

test('ICE: old credentials are refreshed when an opponent finally joins', async (t) => {
    const { ws, requests, log } = startWithFetch('createRoom');
    ws.receive({ type: 'room-created' });
    requests[0].respond({ iceServers: [TURN], ttl: 3600 });
    await settle();

    const later = Date.now() + 2 * 3600 * 1000;
    t.mock.method(Date, 'now', () => later);
    ws.receive({ type: 'peer-joined' });
    await settle();
    assert.strictEqual(requests.length, 2);
    assert.deepStrictEqual(sentTypes(ws), ['create']);
    const fresh = { ...TURN, username: '1700009999' };
    requests[1].respond({ iceServers: [fresh], ttl: 3600 });
    await settle();
    assert.deepStrictEqual(peers.map((pc) => pc.closed), [true, false]);
    assert.deepStrictEqual(peers[1].configuration, { iceServers: [...STUN, fresh] });
    assert.deepStrictEqual(sentTypes(ws), ['create', 'offer']);
    assert.deepStrictEqual(log.errors, []);
});

test('ICE: a failed refresh still sends the offer', async (t) => {
    const { ws, requests } = startWithFetch('createRoom');
    ws.receive({ type: 'room-created' });
    requests[0].respond({ iceServers: [TURN], ttl: 3600 });
    await settle();
    const later = Date.now() + 2 * 3600 * 1000;
    t.mock.method(Date, 'now', () => later);
    ws.receive({ type: 'peer-joined' });
    requests[1].reject(new Error('nope'));
    await settle();
    assert.strictEqual(requests.length, 2);
    assert.strictEqual(peers.length, 1);
    assert.deepStrictEqual(sentTypes(ws), ['create', 'offer']);
});

test('ICE: without a relay nothing is refreshed, however long the wait', async (t) => {
    const { ws, requests } = startWithFetch('createRoom');
    ws.receive({ type: 'room-created' });
    requests[0].respond({ iceServers: [] });
    await settle();
    t.mock.method(Date, 'now', () => 1e15);
    ws.receive({ type: 'peer-joined' });
    await settle();
    assert.strictEqual(requests.length, 1);
    assert.deepStrictEqual(sentTypes(ws), ['create', 'offer']);
});

test('ICE: credentials are never logged', async () => {
    const logged = [];
    for (const method of ['warn', 'error']) {
        console[method] = (...args) => logged.push(args.map(String).join(' '));
    }
    FakePeerConnection.rejectTurn = true;
    const first = startWithFetch('createRoom');
    first.ws.receive({ type: 'room-created' });
    first.requests[0].respond({ iceServers: [TURN], ttl: 3600 });
    await settle();
    const second = startWithFetch('createRoom');
    second.requests[0].reject(new SyntaxError(`Unexpected token in ${TURN.credential}`));
    await settle();
    assert.strictEqual(logged.length, 2);
    assert.ok(!logged.join().includes(TURN.credential));
});
