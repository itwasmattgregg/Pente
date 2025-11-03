# Pente - WebRTC Multiplayer Game

A simple 2-player implementation of the board game Pente, playable in real-time via WebRTC.

## Game Rules

- Players take turns placing stones on a 19×19 grid
- **Win Condition 1:** Get 5 stones in a row (horizontally, vertically, or diagonally)
- **Win Condition 2:** Capture 5 pairs (10 stones) of your opponent's stones
- **Captures:** When two adjacent opponent stones are flanked on both sides by your stones, they are removed from the board

## Setup

1. Install dependencies:
```bash
npm install
```

2. Start the signaling server:
```bash
npm start
```

3. Open `index.html` in a web browser (you can use a simple HTTP server like `python -m http.server` or `npx serve`)

4. To play:
   - One player clicks "Create Room" and shares the room ID
   - The other player enters the room ID and clicks "Join Room"
   - Once connected, the game begins!

## How It Works

- **Signaling Server:** A WebSocket server handles room creation and WebRTC signaling
- **WebRTC:** Direct peer-to-peer connection between players for low-latency gameplay
- **Data Channels:** Game moves and state updates are sent through WebRTC data channels

## Files

- `index.html` - Main game interface
- `game.js` - Pente game logic (board, moves, captures, win conditions)
- `webrtc.js` - WebRTC connection management
- `server.js` - WebSocket signaling server
- `package.json` - Node.js dependencies

## Development

To run the server in development mode:
```bash
npm start
```

The signaling server runs on `ws://localhost:8080` by default.

## Deployment

See [DEPLOY.md](./DEPLOY.md) for detailed deployment instructions to Vercel and other platforms.

