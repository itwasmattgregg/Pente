const http = require('http');
const net = require('net');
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

  // Request header holding the client's address, e.g. 'x-real-ip'. Set
  // CLIENT_IP_HEADER when deploying behind a proxy (on Railway: X-Real-IP),
  // but only to a header that the proxy itself sets, since clients can forge
  // any other. When it is empty, a request that came through a proxy (it
  // carries one of PROXY_HEADERS) gets no per-IP limits, because its socket
  // address is the proxy's and would lump all players together; a direct
  // request is counted by its socket address.
  clientIpHeader: '',

  // Limits per client address. They are deliberately generous, because an
  // address can stand for a whole school, or for every player when the server
  // is behind a proxy and clientIpHeader is not set.
  maxConnectionsPerIp: 100, // open at the same time
  maxConnectionsPerIpPerMinute: 300, // newly opened
  maxFailedJoinsPerIp: 100, // per failedJoinWindowMs, across connections
  failedJoinWindowMs: 10 * 60 * 1000,
  maxTrackedIps: 10000, // bounds the memory used for the limits above
  ipSweepInterval: 60000, // ms between removals of expired entries
  now: () => performance.now(), // ms; unlike Date.now(), never jumps
};

const CONNECTION_WINDOW_MS = 60 * 1000;

// Headers that proxies add; their presence means the socket address is a proxy
const PROXY_HEADERS = ['x-forwarded-for', 'x-real-ip', 'forwarded'];

function createSignalingServer(options = {}) {
  const config = { ...DEFAULT_OPTIONS, ...options };
  const allowedOrigins = new Set(config.allowedOrigins.map(normalizeOrigin));
  const rooms = new Map(); // roomId -> { clients: Set<WebSocket> }
  const clientIpHeader = config.clientIpHeader.trim().toLowerCase();
  const trackedIps = new Map(); // address key -> entry, see trackIp
  let connectionCount = 0;
  let warnedAboutIpHeader = false;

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

  wss.on('connection', (ws, req) => {
    ws.on('error', (error) => {
      console.error('WebSocket error:', error.message);
    });

    if (connectionCount >= config.maxConnections) {
      refuseConnection(ws);
      return;
    }

    const clientKey = getClientKey(req);
    const ip = clientKey ? trackIp(clientKey) : untrackedIp();
    if (
      ip.connections >= config.maxConnectionsPerIp ||
      countOf(ip.opened) >= config.maxConnectionsPerIpPerMinute
    ) {
      console.log('Refusing client: too many connections from one address');
      refuseConnection(ws);
      return;
    }

    // Only accepted connections are counted, and the 'close' handler that
    // undoes this is attached below in the same tick
    connectionCount++;
    ip.connections++;
    increment(ip.opened, CONNECTION_WINDOW_MS);
    console.log('Client connected');

    ws.ip = ip;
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
      ip.connections--;
      deleteIfIdle(ip);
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

  const ipSweep = setInterval(sweepTrackedIps, config.ipSweepInterval);

  wss.on('close', () => {
    clearInterval(heartbeat);
    clearInterval(ipSweep);
  });

  function refuseConnection(ws) {
    sendError(ws, 'Server is busy');
    closeClient(ws, CLOSE_TRY_AGAIN_LATER, 'Server is busy');
  }

  // Returns the key that the per-IP limits of a connection are counted under
  function getClientKey(req) {
    if (clientIpHeader) {
      // In a list, only the last entry was added by the nearest proxy; the
      // ones before it can come from the client
      const value = (req.headers[clientIpHeader] || '').split(',').pop();
      const key = normalizeIp(value);
      if (key) {
        return key;
      }
      if (!warnedAboutIpHeader) {
        warnedAboutIpHeader = true;
        console.log(
          'A request had no valid client address header; using its socket address'
        );
      }
    }
    if (!clientIpHeader && PROXY_HEADERS.some((name) => req.headers[name])) {
      // The request came through a proxy, so the socket address is the proxy's
      // and counting by it would put every player under one set of limits.
      // Without knowing which header to trust there is no per-address limit;
      // the limits per connection and the global caps still apply.
      if (!warnedAboutIpHeader) {
        warnedAboutIpHeader = true;
        console.log(
          'Requests arrive through a proxy but CLIENT_IP_HEADER is not set: ' +
            'limits per client address are off'
        );
      }
      return null;
    }
    return normalizeIp(req.socket.remoteAddress) || 'unknown';
  }

  // Counters that belong to one connection only, for when the client's
  // address is not known. They are never stored in trackedIps.
  function untrackedIp() {
    return {
      key: null,
      connections: 0,
      opened: { count: 0, expiresAt: 0 },
      failedJoins: { count: 0, expiresAt: 0 },
    };
  }

  // Returns the entry of an address, creating it if needed. An entry with open
  // connections is never removed, so those sockets can hold on to it.
  function trackIp(key) {
    let ip = trackedIps.get(key);
    if (ip) {
      trackedIps.delete(key); // re-added below, to keep the least recent first
    } else {
      if (trackedIps.size >= config.maxTrackedIps) {
        makeRoomForIp();
      }
      ip = {
        key,
        connections: 0,
        opened: { count: 0, expiresAt: 0 },
        failedJoins: { count: 0, expiresAt: 0 },
      };
    }
    trackedIps.set(key, ip);
    return ip;
  }

  // Evicts the least recent idle entry rather than refusing the new address,
  // so that flooding the table cannot lock players out. If no entry is idle,
  // maxConnections is what bounds the table.
  function makeRoomForIp() {
    sweepTrackedIps();
    if (trackedIps.size < config.maxTrackedIps) {
      return;
    }
    for (const ip of trackedIps.values()) {
      if (ip.connections === 0) {
        trackedIps.delete(ip.key);
        return;
      }
    }
  }

  function sweepTrackedIps() {
    trackedIps.forEach(deleteIfIdle);
  }

  function deleteIfIdle(ip) {
    if (
      ip.connections === 0 &&
      countOf(ip.opened) === 0 &&
      countOf(ip.failedJoins) === 0
    ) {
      trackedIps.delete(ip.key);
    }
  }

  // Fixed-window counters: the window starts at the first event counted
  function countOf(counter) {
    return config.now() < counter.expiresAt ? counter.count : 0;
  }

  function increment(counter, windowMs) {
    const count = countOf(counter);
    if (count === 0) {
      counter.expiresAt = config.now() + windowMs;
    }
    counter.count = count + 1;
  }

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

    // Refused even if the room exists, or guessing could go on
    if (countOf(ws.ip.failedJoins) >= config.maxFailedJoinsPerIp) {
      console.log('Closing client: too many failed joins from one address');
      sendError(ws, 'Too many requests');
      closeClient(ws, CLOSE_POLICY_VIOLATION, 'Too many failed joins');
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
    increment(ws.ip.failedJoins, config.failedJoinWindowMs);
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

  return { server, wss, rooms, trackedIps, listen, close };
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

// Returns the key that identifies a client by address, or null if the value is
// not an IP address. IPv6 is cut to its /64 prefix, because one customer
// normally controls all the addresses in it.
function normalizeIp(value) {
  const address = (value || '')
    .trim()
    .replace(/^\[([^\]]*)\](:\d+)?$/, '$1') // [IPv6] or [IPv6]:port
    .replace(/^([\d.]+):\d+$/, '$1') // IPv4:port
    .replace(/%.*$/, ''); // IPv6 zone

  const version = net.isIP(address);
  if (version !== 6) {
    return version === 4 ? address : null;
  }

  // The URL parser lowercases, drops leading zeros and turns a dotted IPv4
  // ending into hex, which leaves only '::' to expand
  const [head, tail] = new URL(`http://[${address}]`).hostname
    .slice(1, -1)
    .split('::')
    .map((part) => (part ? part.split(':') : []));
  const groups = tail
    ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
    : head;

  if (groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    return groups
      .slice(6)
      .map((group) => parseInt(group, 16))
      .flatMap((number) => [number >> 8, number & 255])
      .join('.');
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}

function optionsFromEnv(env) {
  return {
    maxRooms: positiveInteger(env.MAX_ROOMS, DEFAULT_OPTIONS.maxRooms),
    maxConnections: positiveInteger(
      env.MAX_CONNECTIONS,
      DEFAULT_OPTIONS.maxConnections
    ),
    clientIpHeader: (env.CLIENT_IP_HEADER || '').trim().toLowerCase(),
    maxConnectionsPerIp: positiveInteger(
      env.MAX_CONNECTIONS_PER_IP,
      DEFAULT_OPTIONS.maxConnectionsPerIp
    ),
    maxConnectionsPerIpPerMinute: positiveInteger(
      env.MAX_CONNECTIONS_PER_IP_PER_MINUTE,
      DEFAULT_OPTIONS.maxConnectionsPerIpPerMinute
    ),
    maxFailedJoinsPerIp: positiveInteger(
      env.MAX_FAILED_JOINS_PER_IP,
      DEFAULT_OPTIONS.maxFailedJoinsPerIp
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
  const options = optionsFromEnv(process.env);
  createSignalingServer(options)
    .listen(process.env.PORT || 8080)
    .then((port) => {
      console.log(`WebRTC signaling server running on port ${port}`);
      console.log(
        `Client addresses are read from: ${
          options.clientIpHeader
            ? `${options.clientIpHeader} header`
            : 'socket address'
        }`
      );
    })
    .catch((error) => {
      console.error('Failed to start server:', error.message);
      process.exit(1);
    });
}

module.exports = { createSignalingServer, optionsFromEnv };
