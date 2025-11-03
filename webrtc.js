class WebRTCManager {
    constructor() {
        this.peerConnection = null;
        this.dataChannel = null;
        this.ws = null;
        this.isInitiator = false;
        this.roomId = null;
        this.callbacks = {
            onConnectionChange: null,
            onStatusChange: null,
            onMessage: null,
            onError: null
        };
    }

    connectToSignalingServer() {
        // Use environment variable if set, otherwise use default
        let wsUrl = window.WS_SERVER_URL || 
                    (window.location.protocol === 'https:' ? 'wss:' : 'ws:') + 
                    '//' + window.location.hostname + ':8080';
        
        // If WS_SERVER_URL is set as a script data attribute, use that
        const wsScript = document.querySelector('script[data-ws-server]');
        if (wsScript && wsScript.dataset.wsServer) {
            wsUrl = wsScript.dataset.wsServer;
        }
        
        if (this.callbacks.onStatusChange) {
            this.callbacks.onStatusChange('Connecting to server...', 'connecting');
        }
        
        this.ws = new WebSocket(wsUrl);

        this.ws.onopen = () => {
            console.log('Connected to signaling server');
            if (this.callbacks.onStatusChange) {
                this.callbacks.onStatusChange('Connected to server', 'connecting');
            }
        };

        this.ws.onmessage = (event) => {
            const message = JSON.parse(event.data);
            this.handleSignalingMessage(message);
        };

        this.ws.onerror = (error) => {
            console.error('WebSocket error:', error);
            if (this.callbacks.onError) {
                this.callbacks.onError('Failed to connect to server. Please check your connection.');
            }
            if (this.callbacks.onStatusChange) {
                this.callbacks.onStatusChange('Connection failed', 'error');
            }
        };

        this.ws.onclose = () => {
            console.log('Disconnected from signaling server');
            if (this.callbacks.onStatusChange && !this.isConnected()) {
                this.callbacks.onStatusChange('Disconnected', 'disconnected');
            }
        };
    }

    createRoom(roomId) {
        this.roomId = roomId;
        this.isInitiator = true;
        this.connectToSignalingServer();
        
        this.ws.onopen = () => {
            this.ws.send(JSON.stringify({
                type: 'create',
                roomId: roomId
            }));
        };
    }

    joinRoom(roomId) {
        this.roomId = roomId;
        this.isInitiator = false;
        this.connectToSignalingServer();
        
        this.ws.onopen = () => {
            this.ws.send(JSON.stringify({
                type: 'join',
                roomId: roomId
            }));
        };
    }

    async handleSignalingMessage(message) {
        switch (message.type) {
            case 'room-created':
                console.log(`Room created: ${message.roomId}`);
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange(`Room created! Waiting for opponent... (Room: ${message.roomId})`, 'connecting');
                }
                await this.createPeerConnection(true);
                break;

            case 'room-joined':
                console.log(`Joined room: ${message.roomId}`);
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange('Joining room... Establishing connection...', 'connecting');
                }
                await this.createPeerConnection(false);
                break;

            case 'offer':
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange('Negotiating connection...', 'connecting');
                }
                await this.handleOffer(message.offer);
                break;

            case 'answer':
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange('Finalizing connection...', 'connecting');
                }
                await this.handleAnswer(message.answer);
                break;

            case 'ice-candidate':
                await this.handleIceCandidate(message.candidate);
                break;

            case 'error':
                console.error('Signaling error:', message.error);
                if (this.callbacks.onError) {
                    this.callbacks.onError(message.error);
                }
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange(`Error: ${message.error}`, 'error');
                }
                break;

            case 'peer-joined':
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange('Opponent joined! Establishing connection...', 'connecting');
                }
                break;

            case 'peer-disconnected':
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange('Opponent disconnected', 'error');
                }
                break;
        }
    }

    async createPeerConnection(isInitiator) {
        const configuration = {
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' }
            ]
        };

        this.peerConnection = new RTCPeerConnection(configuration);

        if (isInitiator) {
            this.dataChannel = this.peerConnection.createDataChannel('game', {
                ordered: true
            });
            this.setupDataChannel();
        } else {
            this.peerConnection.ondatachannel = (event) => {
                this.dataChannel = event.channel;
                this.setupDataChannel();
            };
        }

        this.peerConnection.onicecandidate = (event) => {
            if (event.candidate) {
                this.ws.send(JSON.stringify({
                    type: 'ice-candidate',
                    roomId: this.roomId,
                    candidate: event.candidate
                }));
            }
        };

        this.peerConnection.onconnectionstatechange = () => {
            const state = this.peerConnection.connectionState;
            const connected = state === 'connected';
            
            if (this.callbacks.onConnectionChange) {
                this.callbacks.onConnectionChange(connected);
            }
            
            if (this.callbacks.onStatusChange) {
                switch (state) {
                    case 'connecting':
                        this.callbacks.onStatusChange('Connecting to peer...', 'connecting');
                        break;
                    case 'connected':
                        this.callbacks.onStatusChange('Connected! Ready to play.', 'connected');
                        break;
                    case 'disconnected':
                        this.callbacks.onStatusChange('Disconnected', 'disconnected');
                        break;
                    case 'failed':
                        this.callbacks.onStatusChange('Connection failed. Please try again.', 'error');
                        if (this.callbacks.onError) {
                            this.callbacks.onError('Failed to establish peer connection.');
                        }
                        break;
                }
            }
        };

        if (isInitiator) {
            const offer = await this.peerConnection.createOffer();
            await this.peerConnection.setLocalDescription(offer);
            this.ws.send(JSON.stringify({
                type: 'offer',
                roomId: this.roomId,
                offer: offer
            }));
        }
    }

    setupDataChannel() {
        this.dataChannel.onopen = () => {
            console.log('Data channel opened');
            if (this.callbacks.onConnectionChange) {
                this.callbacks.onConnectionChange(true);
            }
            if (this.callbacks.onStatusChange) {
                this.callbacks.onStatusChange('Connected! Ready to play.', 'connected');
            }
        };

        this.dataChannel.onclose = () => {
            console.log('Data channel closed');
            if (this.callbacks.onConnectionChange) {
                this.callbacks.onConnectionChange(false);
            }
            if (this.callbacks.onStatusChange) {
                this.callbacks.onStatusChange('Disconnected', 'disconnected');
            }
        };

        this.dataChannel.onerror = (error) => {
            console.error('Data channel error:', error);
            if (this.callbacks.onError) {
                this.callbacks.onError('Data channel error occurred.');
            }
        };

        this.dataChannel.onmessage = (event) => {
            const message = JSON.parse(event.data);
            if (this.callbacks.onMessage) {
                this.callbacks.onMessage(message);
            }
        };
    }

    async handleOffer(offer) {
        await this.peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
        const answer = await this.peerConnection.createAnswer();
        await this.peerConnection.setLocalDescription(answer);
        this.ws.send(JSON.stringify({
            type: 'answer',
            roomId: this.roomId,
            answer: answer
        }));
    }

    async handleAnswer(answer) {
        await this.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
    }

    async handleIceCandidate(candidate) {
        await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
    }

    sendMessage(message) {
        if (this.dataChannel && this.dataChannel.readyState === 'open') {
            this.dataChannel.send(JSON.stringify(message));
        }
    }

    isConnected() {
        return this.dataChannel && this.dataChannel.readyState === 'open';
    }

    disconnect() {
        if (this.dataChannel) {
            this.dataChannel.close();
            this.dataChannel = null;
        }
        if (this.peerConnection) {
            this.peerConnection.close();
            this.peerConnection = null;
        }
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        if (this.callbacks.onConnectionChange) {
            this.callbacks.onConnectionChange(false);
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
}

