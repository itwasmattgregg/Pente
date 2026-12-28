// Vercel serverless function that tells the frontend where the signaling
// server is. WS_SERVER_URL is read from the environment on each request.

// Example value from earlier versions of the docs. This project does not
// control that domain, so never send players' browsers to it.
const PLACEHOLDER_HOST = 'your-websocket-server-url.com';

// Returns the trimmed URL if it is a usable ws:// or wss:// URL, otherwise null.
function parseWsServerUrl(value) {
  const trimmed = (value || '').trim();
  if (!/^wss?:\/\//.test(trimmed)) {
    return null;
  }

  try {
    const { hostname } = new URL(trimmed);
    return hostname === PLACEHOLDER_HOST ? null : trimmed;
  } catch (error) {
    return null;
  }
}

module.exports = (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const wsServerUrl = parseWsServerUrl(process.env.WS_SERVER_URL);
  if (!wsServerUrl) {
    console.warn('WS_SERVER_URL is not set to a valid ws:// or wss:// URL');
  }
  res.status(200).json({ wsServerUrl });
};
