const http = require('http');
const WebSocket = require('ws');

const ROOM_ID_PATTERN = /^[A-Z0-9]{4,12}$/;
const CLOSE_POLICY_VIOLATION = 1008;
const CLOSE_TRY_AGAIN_LATER = 1013;

// Field carried by each relayed message type; nothing else is forwarded
const RELAY_FIELDS = {
  offer: 'offer',
  answer: 'answer',
  'ice-candidate': 'candidate',
};

const DEFAULT_OPTIONS = {
  maxPayload: 64 * 1024, // bytes; an SDP for a data channel is a few KB
  maxRooms: 500,
  maxConnections: 1000,
  rateLimitBurst: 100, // messages a socket can send at once
  rateLimitPerSecond: 10, // messages regained per second
  maxRateLimitViolations: 20, // refused messages before the socket is closed
  maxFailedJoins: 10, // slows down room ID guessing
  heartbeatInterval: 30000, // ms
  closeTimeout: 2000, // ms a refused client gets to close cleanly
  allowedOrigins: [], // empty allows every origin
};

function createSignalingServer(options = {}) {
  const config = { ...DEFAULT_OPTIONS, ...options };
  const allowedOrigins = new Set(config.allowedOrigins.map(normalizeOrigin));
  const rooms = new Map(); // roomId -> { clients: Set<WebSocket> }
  let connectionCount = 0;

  const server = http.createServer(handleHttpRequest);
  const wss = new WebSocket.Server({
    server,
    maxPayload: config.maxPayload,
    verifyClient: ({ origin }, callback) => {
      if (allowedOrigins.size > 0 && !allowedOrigins.has(normalizeOrigin(origin))) {
        callback(false, 403, 'Origin not allowed');
        return;
      }
      callback(true);
    },
  });

  wss.on('connection', (ws) => {
    ws.on('error', (error) => {
      console.error('WebSocket error:', error.message);
    });

    if (connectionCount >= config.maxConnections) {
      sendError(ws, 'Server is busy');
      closeClient(ws, CLOSE_TRY_AGAIN_LATER, 'Server is busy');
      return;
    }

    connectionCount++;
    console.log('Client connected');

    ws.roomId = null;
    ws.failedJoins = 0;
    ws.isAlive = true;
    ws.rateLimit = {
      tokens: config.rateLimitBurst,
      updatedAt: Date.now(),
      violations: 0,
    };

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (message) => {
      // Messages can still arrive while a refused socket is closing
      if (ws.readyState !== WebSocket.OPEN || !checkRateLimit(ws)) {
        return;
      }

      try {
        handleMessage(ws, JSON.parse(message.toString()));
      } catch (error) {
        // The error text can quote the message, so only its name is logged
        console.error('Error handling message:', error.name);
        sendError(ws, 'Invalid message format');
      }
    });

    ws.on('close', () => {
      connectionCount--;
      console.log('Client disconnected');
      leaveRoom(ws);
    });
  });

  // Drop half-open connections, and keep proxies from closing idle ones
  const heartbeat = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) {
        ws.terminate();
        return;
      }
      ws.isAlive = false;
      ws.ping();
    });
  }, config.heartbeatInterval);

  wss.on('close', () => clearInterval(heartbeat));

  function closeClient(ws, code, reason) {
    ws.close(code, reason);
    const timer = setTimeout(() => ws.terminate(), config.closeTimeout);
    ws.on('close', () => clearTimeout(timer));
  }

  // Token bucket: returns false if the message must be ignored
  function checkRateLimit(ws) {
    const limit = ws.rateLimit;
    const now = Date.now();
    const elapsedSeconds = Math.max(0, now - limit.updatedAt) / 1000;
    limit.tokens = Math.min(
      config.rateLimitBurst,
      limit.tokens + elapsedSeconds * config.rateLimitPerSecond
    );
    limit.updatedAt = now;

    if (limit.tokens >= config.rateLimitBurst) {
      limit.violations = 0;
    }
    if (limit.tokens >= 1) {
      limit.tokens--;
      return true;
    }

    limit.violations++;
    sendError(ws, 'Too many requests');
    if (limit.violations >= config.maxRateLimitViolations) {
      console.log('Closing client: too many requests');
      closeClient(ws, CLOSE_POLICY_VIOLATION, 'Too many requests');
    }
    return false;
  }

  function handleMessage(ws, data) {
    if (!isObject(data)) {
      sendError(ws, 'Invalid message format');
      return;
    }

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
        sendError(ws, 'Unknown message type');
    }
  }

  function handleCreateRoom(ws, requestedRoomId) {
    if (ws.roomId) {
      sendError(ws, 'Already in a room');
      return;
    }

    const roomId = normalizeRoomId(requestedRoomId);
    if (!roomId) {
      sendError(ws, 'Invalid room ID');
      return;
    }

    if (rooms.has(roomId)) {
      sendError(ws, 'Room already exists');
      return;
    }

    if (rooms.size >= config.maxRooms) {
      sendError(ws, 'Server is busy');
      return;
    }

    rooms.set(roomId, {
      clients: new Set([ws]),
    });
    ws.roomId = roomId;

    send(ws, { type: 'room-created', roomId });

    console.log(`Room created: ${roomId}`);
  }

  function handleJoinRoom(ws, requestedRoomId) {
    if (ws.roomId) {
      sendError(ws, 'Already in a room');
      return;
    }

    const roomId = normalizeRoomId(requestedRoomId);
    if (!roomId) {
      refuseJoin(ws, 'Invalid room ID');
      return;
    }

    const room = rooms.get(roomId);
    if (!room) {
      refuseJoin(ws, 'Room does not exist');
      return;
    }

    if (room.clients.size >= 2) {
      refuseJoin(ws, 'Room is full');
      return;
    }

    room.clients.add(ws);
    ws.roomId = roomId;

    send(ws, { type: 'room-joined', roomId });

    // Notify the other client that someone joined
    sendToPeers(ws, room, { type: 'peer-joined' });

    console.log(
      `Client joined room: ${roomId} (${room.clients.size} clients in room)`
    );
  }

  function refuseJoin(ws, error) {
    sendError(ws, error);
    ws.failedJoins++;
    if (ws.failedJoins >= config.maxFailedJoins) {
      console.log('Closing client: too many failed joins');
      closeClient(ws, CLOSE_POLICY_VIOLATION, 'Too many failed joins');
    }
  }

  function handleRelay(ws, data) {
    // Only the room this socket is in counts; data.roomId is ignored
    const room = rooms.get(ws.roomId);
    if (!room || !room.clients.has(ws)) {
      sendError(ws, 'Room does not exist');
      return;
    }

    const field = RELAY_FIELDS[data.type];
    if (!isObject(data[field])) {
      sendError(ws, 'Invalid message format');
      return;
    }

    sendToPeers(ws, room, {
      type: data.type,
      roomId: ws.roomId,
      [field]: data[field],
    });
  }

  function leaveRoom(ws) {
    const room = rooms.get(ws.roomId);
    if (!room) {
      return;
    }

    room.clients.delete(ws);
    if (room.clients.size === 0) {
      rooms.delete(ws.roomId);
    } else {
      sendToPeers(ws, room, { type: 'peer-disconnected' });
    }
    ws.roomId = null;
  }

  function listen(port) {
    return new Promise((resolve, reject) => {
      wss.once('error', reject);
      server.listen(port, () => {
        wss.off('error', reject);
        resolve(server.address().port);
      });
    });
  }

  function close() {
    return new Promise((resolve) => {
      wss.clients.forEach((ws) => ws.terminate());
      wss.close();
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  return { server, wss, rooms, listen, close };
}

function handleHttpRequest(req, res) {
  const path = req.url.split('?')[0];
  const isHealthCheck =
    (req.method === 'GET' || req.method === 'HEAD') &&
    (path === '/' || path === '/health');

  res.writeHead(isHealthCheck ? 200 : 404, { 'Content-Type': 'text/plain' });
  res.end(isHealthCheck ? 'Pente signaling server OK\n' : 'Not found\n');
}

function send(ws, message) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function sendError(ws, error) {
  send(ws, { type: 'error', error });
}

function sendToPeers(ws, room, message) {
  room.clients.forEach((client) => {
    if (client !== ws) {
      send(client, message);
    }
  });
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Returns the room ID in its canonical form, or null if it is not valid
function normalizeRoomId(roomId) {
  if (typeof roomId !== 'string') {
    return null;
  }
  const normalized = roomId.trim().toUpperCase();
  return ROOM_ID_PATTERN.test(normalized) ? normalized : null;
}

function normalizeOrigin(origin) {
  return (origin || '').trim().toLowerCase().replace(/\/$/, '');
}

function optionsFromEnv(env) {
  return {
    maxRooms: positiveInteger(env.MAX_ROOMS, DEFAULT_OPTIONS.maxRooms),
    maxConnections: positiveInteger(
      env.MAX_CONNECTIONS,
      DEFAULT_OPTIONS.maxConnections
    ),
    allowedOrigins: (env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  };
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

if (require.main === module) {
  createSignalingServer(optionsFromEnv(process.env))
    .listen(process.env.PORT || 8080)
    .then((port) => {
      console.log(`WebRTC signaling server running on port ${port}`);
    })
    .catch((error) => {
      console.error('Failed to start server:', error.message);
      process.exit(1);
    });
}

module.exports = { createSignalingServer, optionsFromEnv };
