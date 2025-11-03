const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;
const wss = new WebSocket.Server({ port: PORT });
const rooms = new Map(); // roomId -> { clients: Set<WebSocket> }

wss.on('connection', (ws) => {
    console.log('Client connected');

    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message.toString());
            handleMessage(ws, data);
        } catch (error) {
            console.error('Error parsing message:', error);
            ws.send(JSON.stringify({
                type: 'error',
                error: 'Invalid message format'
            }));
        }
    });

    ws.on('close', () => {
        console.log('Client disconnected');
        // Remove client from all rooms
        for (const [roomId, room] of rooms.entries()) {
            room.clients.delete(ws);
            if (room.clients.size === 0) {
                rooms.delete(roomId);
            } else {
                // Notify other clients
                room.clients.forEach(client => {
                    if (client !== ws && client.readyState === WebSocket.OPEN) {
                        client.send(JSON.stringify({
                            type: 'peer-disconnected'
                        }));
                    }
                });
            }
        }
    });

    ws.on('error', (error) => {
        console.error('WebSocket error:', error);
    });
});

function handleMessage(ws, data) {
    switch (data.type) {
        case 'create':
            handleCreateRoom(ws, data.roomId);
            break;

        case 'join':
            handleJoinRoom(ws, data.roomId);
            break;

        case 'offer':
        case 'answer':
        case 'ice-candidate':
            handleRelay(ws, data);
            break;

        default:
            ws.send(JSON.stringify({
                type: 'error',
                error: 'Unknown message type'
            }));
    }
}

function handleCreateRoom(ws, roomId) {
    if (rooms.has(roomId)) {
        ws.send(JSON.stringify({
            type: 'error',
            error: 'Room already exists'
        }));
        return;
    }

    rooms.set(roomId, {
        clients: new Set([ws])
    });
    ws.roomId = roomId;

    ws.send(JSON.stringify({
        type: 'room-created',
        roomId: roomId
    }));

    console.log(`Room created: ${roomId}`);
}

function handleJoinRoom(ws, roomId) {
    const room = rooms.get(roomId);
    if (!room) {
        ws.send(JSON.stringify({
            type: 'error',
            error: 'Room does not exist'
        }));
        return;
    }

    if (room.clients.size >= 2) {
        ws.send(JSON.stringify({
            type: 'error',
            error: 'Room is full'
        }));
        return;
    }

    room.clients.add(ws);
    ws.roomId = roomId;

    ws.send(JSON.stringify({
        type: 'room-joined',
        roomId: roomId
    }));

    // Notify the other client
    room.clients.forEach(client => {
        if (client !== ws && client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({
                type: 'peer-joined'
            }));
        }
    });

    console.log(`Client joined room: ${roomId}`);
}

function handleRelay(ws, data) {
    const room = rooms.get(data.roomId);
    if (!room) {
        ws.send(JSON.stringify({
            type: 'error',
            error: 'Room does not exist'
        }));
        return;
    }

    // Relay message to other client in the room
    room.clients.forEach(client => {
        if (client !== ws && client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify(data));
        }
    });
}

console.log(`WebRTC signaling server running on port ${PORT}`);

