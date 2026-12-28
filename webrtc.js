const STUN_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
];
const MAX_EXTRA_ICE_SERVERS = 4;

class WebRTCManager {
    constructor() {
        this.peerConnection = null;
        this.dataChannel = null;
        this.ws = null;
        this.isInitiator = false;
        this.roomId = null; // null when idle (no session and no attempt running)
        this.myPlayerNumber = null; // 1 = black (joiner), 2 = white (creator)
        this.iceCandidates = [];
        this.remoteDescriptionSet = false;
        this.offerSent = false;
        this.channelOpened = false; // true once the data channel of this session has opened
        this.attemptId = 0; // changes on every teardown, so async work can tell it is stale
        this.connectTimer = null;
        this.connectTimeoutMs = 10000;
        this.configTimeoutMs = 3000;
        this.extraIceServers = []; // from /api/ice (a TURN relay), used in addition to STUN
        this.iceRefreshAt = Infinity; // when the credentials in extraIceServers are getting old
        this.iceRequest = null; // AbortController of the /api/ice request in progress
        this.heldSignals = null; // signaling messages waiting for that request, in order
        this.iceTimeoutMs = 3000;
        this.callbacks = {
            onConnectionChange: null,
            onStatusChange: null,
            onMessage: null,
            onError: null
        };
    }

    createRoom(roomId) {
        this.startAttempt(roomId, true);
    }

    joinRoom(roomId) {
        this.startAttempt(roomId, false);
    }

    startAttempt(roomId, isInitiator) {
        // Only one session at a time: drop whatever is left of the previous one
        const wasConnected = this.channelOpened;
        this.teardown();
        if (wasConnected) {
            this.notifyConnectionChange(false);
        }

        this.roomId = String(roomId).trim().toUpperCase();
        this.isInitiator = isInitiator;
        this.loadIceServers();
        this.connectToSignalingServer().catch((error) => {
            console.error('Error connecting to signaling server:', error);
        });
    }

    async connectToSignalingServer() {
        const attemptId = this.attemptId;
        this.notifyStatus('Connecting to server...', 'connecting');

        if (window.penteConfigReady) {
            await this.waitForConfig();
        }
        if (attemptId !== this.attemptId) {
            return; // Cancelled or replaced while waiting
        }

        let ws;
        try {
            ws = new WebSocket(this.resolveServerUrl());
        } catch (error) {
            console.error('Could not open WebSocket:', error);
            this.failAttempt('Connection failed', 'Could not connect to the game server. The server address is not valid.');
            return;
        }

        this.ws = ws;
        let opened = false;

        this.connectTimer = setTimeout(() => {
            this.failAttempt('Connection failed', 'The game server did not respond. Please try again.');
        }, this.connectTimeoutMs);

        ws.onopen = () => {
            opened = true;
            clearTimeout(this.connectTimer);
            this.notifyStatus('Connected to server', 'connecting');
            this.sendSignal({
                type: this.isInitiator ? 'create' : 'join',
                roomId: this.roomId
            });
        };

        ws.onmessage = (event) => {
            const message = this.parseMessage(event.data);
            if (message) {
                this.receiveSignal(message);
            }
        };

        const handleSocketEnd = () => {
            if (this.channelOpened) {
                // The game runs peer-to-peer, so it does not need the server any more
                this.closeSocket();
                return;
            }
            this.failAttempt('Connection failed', opened
                ? 'Lost connection to the server. Please try again.'
                : 'Failed to connect to server. Please check your connection.');
        };
        ws.onerror = handleSocketEnd;
        ws.onclose = handleSocketEnd;
    }

    // Wait for the page to load its configuration, but never fail or hang because of it
    async waitForConfig() {
        let timer = null;
        const timeout = new Promise((resolve) => {
            timer = setTimeout(resolve, this.configTimeoutMs);
        });
        try {
            await Promise.race([window.penteConfigReady, timeout]);
        } catch (error) {
            console.warn('Config could not be loaded, using defaults:', error);
        } finally {
            clearTimeout(timer);
        }
    }

    // Ask the page's own server for a TURN relay. This runs alongside connecting to the
    // signaling server. Until it settles (at most iceTimeoutMs) signaling messages are held
    // back, so a peer connection is never created too early and no message is lost.
    loadIceServers() {
        if (typeof window.fetch !== 'function') {
            return;
        }
        const attemptId = this.attemptId;
        const controller = new AbortController();
        this.iceRequest = controller;
        this.heldSignals = [];

        this.fetchIceServers(controller).then(({ iceServers, ttl }) => {
            if (attemptId !== this.attemptId) {
                return; // Cancelled or replaced while waiting
            }
            const held = this.heldSignals;
            this.heldSignals = null;
            this.iceRequest = null;
            if (iceServers.length > 0) {
                this.extraIceServers = iceServers;
                // Refresh at half of the lifetime, so there is always time left to connect
                this.iceRefreshAt = Date.now() + ttl * 1000 / 2;
                if (this.peerConnection) {
                    // This was a refresh. The old peer connection has not been used yet.
                    this.createPeerConnection();
                }
            }
            for (const message of held) {
                if (attemptId !== this.attemptId) {
                    return; // An earlier message ended the attempt
                }
                this.dispatchSignal(message);
            }
        }).catch((error) => {
            console.error('Error handling signaling message:', error);
        });
    }

    // Never rejects: without a usable answer the game simply goes on without a relay
    async fetchIceServers(controller) {
        let timer = null;
        const timeout = new Promise((resolve, reject) => {
            timer = setTimeout(() => {
                reject(new Error('timed out'));
                controller.abort();
            }, this.iceTimeoutMs);
        });
        const request = async () => {
            const response = await window.fetch('/api/ice', { signal: controller.signal });
            return response.ok ? response.json() : null; // e.g. 404 in local development
        };
        try {
            return this.parseIceConfig(await Promise.race([request(), timeout]));
        } catch (error) {
            if (controller === this.iceRequest) {
                // Without the error itself: a JSON error can quote the response
                console.warn('Could not load the TURN configuration, continuing without it');
            }
            return this.parseIceConfig(null);
        } finally {
            clearTimeout(timer);
        }
    }

    // Keep only what RTCPeerConnection can be expected to accept
    parseIceConfig(config) {
        const entries = config && Array.isArray(config.iceServers) ? config.iceServers : [];
        const iceServers = [];
        for (const entry of entries) {
            if (iceServers.length === MAX_EXTRA_ICE_SERVERS) {
                break;
            }
            if (entry === null || typeof entry !== 'object') {
                continue;
            }
            const { urls, username, credential } = entry;
            const list = Array.isArray(urls) ? urls : [urls];
            const hasCredentials = typeof username === 'string' && typeof credential === 'string';
            if (list.length === 0 ||
                !list.every((url) => typeof url === 'string' && /^(stun|turns?):[^\s]+$/.test(url)) ||
                (username !== undefined && typeof username !== 'string') ||
                (credential !== undefined && typeof credential !== 'string') ||
                (!hasCredentials && list.some((url) => url.startsWith('turn')))) {
                continue;
            }
            iceServers.push(hasCredentials ? { urls, username, credential } : { urls });
        }
        const ttl = config && Number.isFinite(config.ttl) && config.ttl > 0 ? config.ttl : 0;
        return { iceServers, ttl };
    }

    // Priority: script[data-ws-server] attribute, window.WS_SERVER_URL, same host on port 8080
    resolveServerUrl() {
        const isPlaceholder = (url) => /^wss:\/\/your-websocket-server-url\.com\/?$/i.test(url);

        const wsScript = document.querySelector('script[data-ws-server]');
        const attributeUrl = ((wsScript && wsScript.dataset.wsServer) || '').trim();
        if (attributeUrl && !isPlaceholder(attributeUrl)) {
            return attributeUrl;
        }

        const configUrl = typeof window.WS_SERVER_URL === 'string' ? window.WS_SERVER_URL.trim() : '';
        if (/^wss?:\/\//i.test(configUrl) && !isPlaceholder(configUrl)) {
            try {
                new URL(configUrl);
                return configUrl;
            } catch (error) {
                // e.g. 'ws://:8080', built from the empty hostname of a file:// page
                console.warn('Ignoring invalid WS_SERVER_URL:', configUrl);
            }
        }

        return (window.location.protocol === 'https:' ? 'wss:' : 'ws:') +
            '//' + (window.location.hostname || 'localhost') + ':8080';
    }

    // Returns the parsed message, or null if it is not an object with a string type
    parseMessage(data) {
        let message = null;
        try {
            message = JSON.parse(data);
        } catch (error) {
            console.warn('Ignoring malformed message');
            return null;
        }
        if (message === null || typeof message !== 'object' || typeof message.type !== 'string') {
            console.warn('Ignoring message without a type');
            return null;
        }
        return message;
    }

    sendSignal(message) {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            return false;
        }
        this.ws.send(JSON.stringify(message));
        return true;
    }

    receiveSignal(message) {
        // A creator can wait for an opponent for longer than the TURN credentials last
        if (message.type === 'peer-joined' && this.isInitiator && this.peerConnection &&
            !this.heldSignals && !this.offerSent && Date.now() >= this.iceRefreshAt) {
            this.loadIceServers();
        }
        // An error ends the attempt, so there is no reason to delay it
        if (this.heldSignals && message.type !== 'error') {
            this.heldSignals.push(message);
            return;
        }
        this.dispatchSignal(message);
    }

    dispatchSignal(message) {
        this.handleSignalingMessage(message).catch((error) => {
            console.error('Error handling signaling message:', error);
        });
    }

    async handleSignalingMessage(message) {
        // Once the game is connected the server has no say in it any more. Only late
        // ICE candidates are still useful, they can improve the peer-to-peer route.
        if (this.channelOpened && message.type !== 'ice-candidate') {
            return;
        }

        switch (message.type) {
            case 'room-created':
                if (!this.isInitiator) {
                    break;
                }
                // Creator is Player 2 (white)
                this.myPlayerNumber = 2;
                this.notifyStatus(`Room created! Waiting for opponent... (Room: ${this.roomId})`, 'connecting');
                // The offer is sent when we receive 'peer-joined'
                this.createPeerConnection();
                break;

            case 'room-joined':
                if (this.isInitiator) {
                    break;
                }
                // Joiner is Player 1 (black)
                this.myPlayerNumber = 1;
                this.notifyStatus('Joined room! Waiting for connection...', 'connecting');
                // Non-initiator creates peer connection and waits for offer
                this.createPeerConnection();
                break;

            case 'offer':
                if (this.isInitiator || !this.peerConnection) {
                    break;
                }
                this.notifyStatus('Received connection request, responding...', 'connecting');
                await this.handleOffer(message.offer);
                break;

            case 'answer':
                if (!this.isInitiator || !this.peerConnection) {
                    break;
                }
                this.notifyStatus('Connection established! Opening data channel...', 'connecting');
                await this.handleAnswer(message.answer);
                break;

            case 'ice-candidate':
                await this.handleIceCandidate(message.candidate);
                break;

            case 'error': {
                const text = typeof message.error === 'string' ? message.error : 'Unknown server error';
                console.error('Signaling error:', text);
                this.failAttempt(`Error: ${text}`, text);
                break;
            }

            case 'peer-joined':
                if (!this.isInitiator || !this.peerConnection) {
                    break;
                }
                this.notifyStatus('Opponent joined! Establishing connection...', 'connecting');
                await this.sendOffer();
                break;

            case 'peer-disconnected':
                if (this.isInitiator) {
                    if (!this.offerSent) {
                        break; // Nobody had joined our room yet
                    }
                    // Our room still exists: start over with a fresh peer connection
                    // so the next person who joins gets an offer
                    this.notifyStatus(`Opponent left. Waiting for opponent... (Room: ${this.roomId})`, 'connecting');
                    this.createPeerConnection();
                } else {
                    this.failAttempt('Opponent disconnected', 'Your opponent left before the game started.');
                }
                break;
        }
    }

    createPeerConnection() {
        this.closePeerConnection();

        try {
            const pc = this.openPeerConnection();
            this.peerConnection = pc;

            pc.onicecandidate = (event) => {
                if (event.candidate) {
                    this.sendSignal({
                        type: 'ice-candidate',
                        roomId: this.roomId,
                        candidate: event.candidate
                    });
                }
            };

            pc.oniceconnectionstatechange = () => {
                if (pc.iceConnectionState === 'failed') {
                    this.handlePeerConnectionFailure();
                } else if (pc.iceConnectionState === 'checking' && !this.channelOpened) {
                    this.notifyStatus('Checking connection...', 'connecting');
                }
            };

            pc.onconnectionstatechange = () => this.handleConnectionState(pc.connectionState);

            if (this.isInitiator) {
                this.setupDataChannel(pc.createDataChannel('game', { ordered: true }));
            } else {
                pc.ondatachannel = (event) => {
                    if (!this.dataChannel) {
                        this.setupDataChannel(event.channel);
                    }
                };
            }
        } catch (error) {
            console.error('Error creating peer connection:', error);
            this.failAttempt('Connection failed', 'Could not start a peer connection. Your browser may not support WebRTC.');
        }
    }

    openPeerConnection() {
        if (this.extraIceServers.length > 0) {
            try {
                return new RTCPeerConnection({ iceServers: [...STUN_SERVERS, ...this.extraIceServers] });
            } catch (error) {
                console.warn('The browser rejected the TURN configuration, continuing without it');
                this.extraIceServers = [];
                this.iceRefreshAt = Infinity;
            }
        }
        return new RTCPeerConnection({ iceServers: [...STUN_SERVERS] });
    }

    // Only 'failed' and 'closed' end the session. 'connected' is not reported as such
    // before the data channel is open, because messages can't be sent until then.
    handleConnectionState(state) {
        switch (state) {
            case 'connecting':
                if (!this.channelOpened) {
                    this.notifyStatus('Connecting to peer...', 'connecting');
                }
                break;
            case 'connected':
                if (this.channelOpened) {
                    // Recovered from a temporary 'disconnected'
                    this.notifyStatus('Connected! Ready to play.', 'connected');
                }
                break;
            case 'disconnected':
                // Temporary: the browser either recovers or moves on to 'failed'
                this.notifyStatus('Connection interrupted. Trying to reconnect...', 'connecting');
                break;
            case 'failed':
            case 'closed':
                this.handlePeerConnectionFailure();
                break;
        }
    }

    handlePeerConnectionFailure() {
        if (this.channelOpened) {
            this.failAttempt('Connection lost', 'Lost connection to your opponent.');
        } else {
            this.failAttempt('Connection failed. Please try again.',
                'Failed to establish peer connection. You may need to check your network settings.');
        }
    }

    setupDataChannel(channel) {
        this.dataChannel = channel;

        channel.onopen = () => {
            if (this.channelOpened) {
                return;
            }
            this.channelOpened = true;
            // Send player assignment to the other player
            this.sendMessage({
                type: 'player-assignment',
                playerNumber: this.myPlayerNumber
            });
            this.notifyConnectionChange(true);
            this.notifyStatus('Connected! Ready to play.', 'connected');
        };

        channel.onclose = () => {
            if (this.channelOpened) {
                this.endAttempt('Opponent disconnected', 'disconnected');
            } else {
                this.handlePeerConnectionFailure();
            }
        };

        channel.onerror = (event) => {
            // Also fires when the opponent simply leaves. 'close' always follows and ends the session.
            console.warn('Data channel error:', event && event.error);
        };

        channel.onmessage = (event) => {
            const message = this.parseMessage(event.data);
            if (message && this.callbacks.onMessage) {
                this.callbacks.onMessage(message);
            }
        };

        if (channel.readyState === 'open') {
            // Channel already open
            channel.onopen();
        }
    }

    async handleOffer(offer) {
        const pc = this.peerConnection;
        try {
            await pc.setRemoteDescription(new RTCSessionDescription(offer));
            await this.flushIceCandidates(pc);

            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            if (pc === this.peerConnection) {
                this.sendSignal({
                    type: 'answer',
                    roomId: this.roomId,
                    answer: answer
                });
            }
        } catch (error) {
            this.handleNegotiationError(pc, 'Failed to process connection offer: ', error);
        }
    }

    async handleAnswer(answer) {
        const pc = this.peerConnection;
        try {
            await pc.setRemoteDescription(new RTCSessionDescription(answer));
            await this.flushIceCandidates(pc);
        } catch (error) {
            this.handleNegotiationError(pc, 'Failed to process connection answer: ', error);
        }
    }

    async sendOffer() {
        const pc = this.peerConnection;
        if (!pc || this.offerSent) {
            return;
        }

        this.offerSent = true;
        try {
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            if (pc === this.peerConnection) {
                this.sendSignal({
                    type: 'offer',
                    roomId: this.roomId,
                    offer: offer
                });
            }
        } catch (error) {
            this.handleNegotiationError(pc, 'Failed to create connection offer: ', error);
        }
    }

    handleNegotiationError(pc, text, error) {
        // Errors from a peer connection we already closed or replaced don't matter
        if (pc !== this.peerConnection || this.channelOpened) {
            return;
        }
        console.error(text, error);
        this.failAttempt('Connection failed. Please try again.', text + error.message);
    }

    // Add the ICE candidates that arrived before the remote description was set
    async flushIceCandidates(pc) {
        if (pc !== this.peerConnection) {
            return;
        }
        this.remoteDescriptionSet = true;
        const candidates = this.iceCandidates;
        this.iceCandidates = [];
        for (const candidate of candidates) {
            await this.addIceCandidate(pc, candidate);
        }
    }

    async handleIceCandidate(candidate) {
        if (!candidate || !this.peerConnection) {
            return;
        }
        if (this.remoteDescriptionSet) {
            await this.addIceCandidate(this.peerConnection, candidate);
        } else {
            // Buffer ICE candidates until remote description is set
            this.iceCandidates.push(candidate);
        }
    }

    async addIceCandidate(pc, candidate) {
        try {
            await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (error) {
            // Don't show error to user for ICE candidate issues, they're often harmless
            if (pc === this.peerConnection) {
                console.warn('Error adding ICE candidate:', error.message);
            }
        }
    }

    sendMessage(message) {
        if (!this.isConnected()) {
            return false;
        }
        try {
            this.dataChannel.send(JSON.stringify(message));
            return true;
        } catch (error) {
            console.error('Error sending message:', error);
            return false;
        }
    }

    isConnected() {
        return this.dataChannel !== null && this.dataChannel.readyState === 'open';
    }

    disconnect() {
        this.endAttempt('Disconnected', 'disconnected');
    }

    failAttempt(statusText, errorText) {
        this.endAttempt(statusText, 'error', errorText);
    }

    // End the current session or attempt (if any) and tell the page about it.
    // The manager is already idle when the callbacks run, so they may start a new attempt.
    endAttempt(statusText, state, errorText) {
        if (this.roomId === null) {
            return;
        }
        this.teardown();
        this.notifyConnectionChange(false);
        this.notifyStatus(statusText, state);
        if (errorText && this.callbacks.onError) {
            this.callbacks.onError(errorText);
        }
    }

    // Close everything and go back to idle without calling any callback. Safe to call repeatedly.
    teardown() {
        this.attemptId++;
        this.closePeerConnection();
        this.closeSocket();
        const iceRequest = this.iceRequest;
        this.iceRequest = null;
        this.heldSignals = null;
        this.extraIceServers = [];
        this.iceRefreshAt = Infinity;
        if (iceRequest) {
            iceRequest.abort();
        }
        this.isInitiator = false;
        this.roomId = null;
        this.myPlayerNumber = null;
    }

    closeSocket() {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
        const ws = this.ws;
        this.ws = null;
        if (ws) {
            // Detach first, so late events from this socket are ignored
            ws.onopen = null;
            ws.onmessage = null;
            ws.onerror = null;
            ws.onclose = null;
            ws.close();
        }
    }

    closePeerConnection() {
        const channel = this.dataChannel;
        const pc = this.peerConnection;
        this.dataChannel = null;
        this.peerConnection = null;
        this.iceCandidates = [];
        this.remoteDescriptionSet = false;
        this.offerSent = false;
        this.channelOpened = false;
        if (channel) {
            channel.onopen = null;
            channel.onclose = null;
            channel.onerror = null;
            channel.onmessage = null;
            channel.close();
        }
        if (pc) {
            pc.onicecandidate = null;
            pc.oniceconnectionstatechange = null;
            pc.onconnectionstatechange = null;
            pc.ondatachannel = null;
            pc.close();
        }
    }

    notifyStatus(text, state) {
        if (this.callbacks.onStatusChange) {
            this.callbacks.onStatusChange(text, state);
        }
    }

    notifyConnectionChange(connected) {
        if (this.callbacks.onConnectionChange) {
            this.callbacks.onConnectionChange(connected);
        }
    }

    set onConnectionChange(callback) {
        this.callbacks.onConnectionChange = callback;
    }

    set onStatusChange(callback) {
        this.callbacks.onStatusChange = callback;
    }

    set onError(callback) {
        this.callbacks.onError = callback;
    }

    set onMessage(callback) {
        this.callbacks.onMessage = callback;
    }

    getMyPlayerNumber() {
        return this.myPlayerNumber;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { WebRTCManager };
}
