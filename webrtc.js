class WebRTCManager {
    constructor() {
        this.peerConnection = null;
        this.dataChannel = null;
        this.ws = null;
        this.isInitiator = false;
        this.roomId = null;
        this.myPlayerNumber = null; // 1 = black (joiner), 2 = white (creator)
        this.iceCandidates = [];
        this.remoteDescriptionSet = false;
        this.callbacks = {
            onConnectionChange: null,
            onStatusChange: null,
            onMessage: null,
            onError: null
        };
        this.offerSent = false;
        this.pendingOffer = null;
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
            // If we already have a roomId, send the create/join message
            if (this.roomId) {
                if (this.isInitiator) {
                    console.log('Sending create room message for', this.roomId);
                    this.ws.send(JSON.stringify({
                        type: 'create',
                        roomId: this.roomId
                    }));
                } else {
                    console.log('Sending join room message for', this.roomId);
                    this.ws.send(JSON.stringify({
                        type: 'join',
                        roomId: this.roomId
                    }));
                }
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
        // The onopen handler in connectToSignalingServer will send the create message
    }

    joinRoom(roomId) {
        this.roomId = roomId;
        this.isInitiator = false;
        this.connectToSignalingServer();
        // The onopen handler in connectToSignalingServer will send the join message
    }

    async handleSignalingMessage(message) {
        switch (message.type) {
            case 'room-created':
                console.log(`Room created: ${message.roomId}`);
                // Creator is Player 2 (white)
                this.myPlayerNumber = 2;
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange(`Room created! Waiting for opponent... (Room: ${message.roomId})`, 'connecting');
                }
                await this.createPeerConnection(true);
                break;

            case 'room-joined':
                console.log(`Joined room: ${message.roomId}`);
                // Joiner is Player 1 (black)
                this.myPlayerNumber = 1;
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange('Joined room! Waiting for connection...', 'connecting');
                }
                // Non-initiator creates peer connection and waits for offer
                await this.createPeerConnection(false);
                break;

            case 'offer':
                console.log('Received offer, creating answer...');
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange('Received connection request, responding...', 'connecting');
                }
                await this.handleOffer(message.offer);
                break;

            case 'answer':
                console.log('Received answer, connection should establish...');
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange('Connection established! Opening data channel...', 'connecting');
                }
                await this.handleAnswer(message.answer);
                break;

            case 'ice-candidate':
                console.log('Received ICE candidate');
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
                console.log('Peer joined! Sending offer if we are the initiator...');
                if (this.callbacks.onStatusChange) {
                    this.callbacks.onStatusChange('Opponent joined! Establishing connection...', 'connecting');
                }
                // If we're the initiator and haven't sent the offer yet, send it now
                if (this.isInitiator && this.peerConnection && !this.offerSent && !this.pendingOffer) {
                    this.sendOffer();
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
        // Reset state
        this.iceCandidates = [];
        this.remoteDescriptionSet = false;
        this.offerSent = false;
        this.pendingOffer = null;
        
        const configuration = {
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' },
                { urls: 'stun:stun1.l.google.com:19302' }
            ]
        };

        this.peerConnection = new RTCPeerConnection(configuration);
        
        // Add error handlers
        this.peerConnection.onerror = (error) => {
            console.error('PeerConnection error:', error);
            if (this.callbacks.onError) {
                this.callbacks.onError('Connection error occurred.');
            }
        };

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
            } else {
                // null candidate means ICE gathering is complete
                console.log('ICE gathering complete');
            }
        };

        this.peerConnection.oniceconnectionstatechange = () => {
            const state = this.peerConnection.iceConnectionState;
            console.log('ICE connection state:', state);
            if (this.callbacks.onStatusChange) {
                switch (state) {
                    case 'checking':
                        this.callbacks.onStatusChange('Checking connection...', 'connecting');
                        break;
                    case 'connected':
                    case 'completed':
                        // Connection successful, but data channel might still be opening
                        break;
                    case 'failed':
                        this.callbacks.onStatusChange('Connection failed. Please try again.', 'error');
                        if (this.callbacks.onError) {
                            this.callbacks.onError('Failed to establish peer connection. You may need to check your network settings.');
                        }
                        break;
                    case 'disconnected':
                        this.callbacks.onStatusChange('Connection lost', 'error');
                        break;
                }
            }
        };

        this.peerConnection.onicegatheringstatechange = () => {
            console.log('ICE gathering state:', this.peerConnection.iceGatheringState);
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
            // Don't send offer immediately - wait for peer-joined message
            // The offer will be sent when we receive 'peer-joined'
            this.offerSent = false;
            this.pendingOffer = null;
        }
    }

    setupDataChannel() {
        this.dataChannel.onopen = () => {
            console.log('Data channel opened - CONNECTION SUCCESSFUL!');
            // Send player assignment to the other player
            if (this.myPlayerNumber !== null) {
                this.sendMessage({
                    type: 'player-assignment',
                    playerNumber: this.myPlayerNumber
                });
            }
            if (this.callbacks.onConnectionChange) {
                this.callbacks.onConnectionChange(true);
            }
            if (this.callbacks.onStatusChange) {
                this.callbacks.onStatusChange('Connected! Ready to play.', 'connected');
            }
        };
        
        this.dataChannel.onbufferedamountlow = () => {
            console.log('Data channel buffer low');
        };
        
        console.log('Data channel state:', this.dataChannel.readyState);
        if (this.dataChannel.readyState === 'open') {
            // Channel already open
            this.dataChannel.onopen();
        }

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
        try {
            await this.peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
            this.remoteDescriptionSet = true;
            
            // Add any buffered ICE candidates
            while (this.iceCandidates.length > 0) {
                const candidate = this.iceCandidates.shift();
                try {
                    await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
                } catch (error) {
                    console.error('Error adding buffered ICE candidate:', error);
                }
            }
            
            const answer = await this.peerConnection.createAnswer();
            await this.peerConnection.setLocalDescription(answer);
            this.ws.send(JSON.stringify({
                type: 'answer',
                roomId: this.roomId,
                answer: answer
            }));
        } catch (error) {
            console.error('Error handling offer:', error);
            if (this.callbacks.onError) {
                this.callbacks.onError('Failed to process connection offer: ' + error.message);
            }
        }
    }

    async handleAnswer(answer) {
        try {
            await this.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
            this.remoteDescriptionSet = true;
            
            // Add any buffered ICE candidates
            while (this.iceCandidates.length > 0) {
                const candidate = this.iceCandidates.shift();
                try {
                    await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
                } catch (error) {
                    console.error('Error adding buffered ICE candidate:', error);
                }
            }
        } catch (error) {
            console.error('Error handling answer:', error);
            if (this.callbacks.onError) {
                this.callbacks.onError('Failed to process connection answer: ' + error.message);
            }
        }
    }

    async sendOffer() {
        if (!this.peerConnection || this.offerSent) {
            return;
        }
        
        try {
            console.log('Creating and sending offer...');
            const offer = await this.peerConnection.createOffer({
                offerToReceiveAudio: false,
                offerToReceiveVideo: false
            });
            await this.peerConnection.setLocalDescription(offer);
            this.ws.send(JSON.stringify({
                type: 'offer',
                roomId: this.roomId,
                offer: offer
            }));
            this.offerSent = true;
            console.log('Offer sent successfully');
        } catch (error) {
            console.error('Error creating offer:', error);
            if (this.callbacks.onError) {
                this.callbacks.onError('Failed to create connection offer: ' + error.message);
            }
        }
    }

    async handleIceCandidate(candidate) {
        try {
            if (this.remoteDescriptionSet) {
                await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
            } else {
                // Buffer ICE candidates until remote description is set
                this.iceCandidates.push(candidate);
            }
        } catch (error) {
            console.error('Error adding ICE candidate:', error);
            // Don't show error to user for ICE candidate issues, they're often harmless
        }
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
        this.iceCandidates = [];
        this.remoteDescriptionSet = false;
        this.offerSent = false;
        this.pendingOffer = null;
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

    getMyPlayerNumber() {
        return this.myPlayerNumber;
    }
}

