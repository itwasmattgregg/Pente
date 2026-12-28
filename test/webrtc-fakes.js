// Hand-written stand-ins for the browser APIs that webrtc.js uses
const sockets = [];
const peers = [];

class FakeWebSocket {
    constructor(url) {
        if (FakeWebSocket.throwOnConstruct) {
            throw new SyntaxError('invalid url');
        }
        this.url = url;
        this.readyState = FakeWebSocket.CONNECTING;
        this.sent = [];
        this.closeCalls = 0;
        sockets.push(this);
    }

    send(data) {
        if (this.readyState !== FakeWebSocket.OPEN) {
            throw new Error('socket is not open');
        }
        this.sent.push(JSON.parse(data));
    }

    close() {
        this.closeCalls++;
        this.readyState = FakeWebSocket.CLOSING;
    }

    // Test helpers: what the browser or the server does
    open() {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen({});
    }

    receive(message) {
        this.receiveRaw(JSON.stringify(message));
    }

    receiveRaw(data) {
        if (this.onmessage) {
            this.onmessage({ data });
        }
    }

    drop() {
        this.readyState = FakeWebSocket.CLOSED;
        if (this.onerror) {
            this.onerror({});
        }
        if (this.onclose) {
            this.onclose({});
        }
    }
}
FakeWebSocket.CONNECTING = 0;
FakeWebSocket.OPEN = 1;
FakeWebSocket.CLOSING = 2;
FakeWebSocket.CLOSED = 3;

class FakeDataChannel {
    constructor() {
        this.readyState = 'connecting';
        this.sent = [];
    }

    send(data) {
        this.sent.push(JSON.parse(data));
    }

    close() {
        this.readyState = 'closed';
    }

    open() {
        this.readyState = 'open';
        this.onopen({});
    }

    remoteClose() {
        this.readyState = 'closed';
        if (this.onclose) {
            this.onclose({});
        }
    }
}

class FakePeerConnection {
    constructor(configuration) {
        if (FakePeerConnection.rejectTurn && JSON.stringify(configuration).includes('turn:')) {
            throw new SyntaxError('invalid ICE server');
        }
        this.configuration = configuration;
        this.connectionState = 'new';
        this.iceConnectionState = 'new';
        this.candidates = [];
        this.closed = false;
        peers.push(this);
    }

    createDataChannel() {
        this.channel = new FakeDataChannel();
        return this.channel;
    }

    async createOffer() {
        return { type: 'offer', sdp: 'fake' };
    }

    async createAnswer() {
        return { type: 'answer', sdp: 'fake' };
    }

    async setLocalDescription() {}

    async setRemoteDescription(description) {
        if (!description || !description.sdp) {
            throw new TypeError('bad description');
        }
    }

    async addIceCandidate(candidate) {
        this.candidates.push(candidate);
    }

    close() {
        this.closed = true;
    }

    changeState(state) {
        this.connectionState = state;
        if (this.onconnectionstatechange) {
            this.onconnectionstatechange();
        }
    }
}

// A fetch that stays pending until the test answers it, and rejects when aborted.
// Without it window.fetch is missing, and webrtc.js goes straight to STUN only.
function installFetch() {
    const requests = [];
    window.fetch = (url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
        requests.push({
            url,
            signal,
            reject,
            respond: (body) => resolve({ ok: true, json: async () => body }),
            respondWith: resolve
        });
    });
    return requests;
}

function install() {
    sockets.length = 0;
    peers.length = 0;
    FakeWebSocket.throwOnConstruct = false;
    FakePeerConnection.rejectTurn = false;
    const location = { protocol: 'http:', hostname: 'example.test' };
    globalThis.location = location;
    globalThis.window = { location };
    globalThis.document = { serverAttribute: null, querySelector() {
        return this.serverAttribute === null ? null : { dataset: { wsServer: this.serverAttribute } };
    } };
    globalThis.WebSocket = FakeWebSocket;
    globalThis.RTCPeerConnection = FakePeerConnection;
    globalThis.RTCSessionDescription = function (description) { Object.assign(this, description); };
    globalThis.RTCIceCandidate = function (candidate) { Object.assign(this, candidate); };
}

// Let pending promise callbacks run
const settle = () => new Promise((resolve) => setImmediate(resolve));

module.exports = {
    install, installFetch, settle, sockets, peers, FakeWebSocket, FakeDataChannel, FakePeerConnection
};
