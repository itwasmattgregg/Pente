// This file is used by Vercel to inject environment variables
// Vercel will replace process.env.WS_SERVER_URL at runtime
module.exports = (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.status(200).json({
    wsServerUrl: process.env.WS_SERVER_URL || 'wss://your-websocket-server-url.com'
  });
};

