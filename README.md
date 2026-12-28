# Pente - WebRTC Multiplayer Game

A simple 2-player implementation of the board game Pente, playable in real-time via WebRTC.

## Game Rules

- Players take turns placing stones on a 19×19 grid
- **Win Condition 1:** Get 5 stones in a row (horizontally, vertically, or diagonally)
- **Win Condition 2:** Capture 5 pairs (10 stones) of your opponent's stones
- **Captures:** When two adjacent opponent stones are flanked on both sides by your stones, they are removed from the board
- **Who goes first:** The player who joins the room plays Black and moves first; players alternate who starts in later games

## Setup

1. Install dependencies:
```bash
npm install
```

2. Start the signaling server:
```bash
npm start
```

   It listens on port 8080. Leave it running.

3. In a second terminal, serve this folder with a static file server:
```bash
npx serve
```
   or:
```bash
python3 -m http.server 3000
```

4. Open the address of the static server (e.g. `http://localhost:3000`) in two browser windows. When run locally without any configuration, the page connects to the signaling server at `ws://localhost:8080`.

5. To play:
   - One player clicks "Create Room", then "Copy invite link" (or "Share" on devices that support it) and sends the link, or reads out the room ID
   - The other player opens the link, or enters the room ID, and clicks "Join Room". A link never connects anyone by itself: it fills in the room ID, which is then removed from the address bar
   - Once connected, the game begins!

## How It Works

- **Signaling Server:** A WebSocket server handles room creation and WebRTC signaling
- **WebRTC:** Direct peer-to-peer connection between players for low-latency gameplay
- **Data Channels:** Game moves and state updates are sent through WebRTC data channels

## Files

- `index.html` - Main game interface (markup)
- `styles.css` - Styles for the game interface
- `app.js` - UI logic connecting the page, the game and the connection
- `invite.js` - Builds and reads invite links (`/?room=CODE`)
- `about.html`, `marketing/` - The About page, its styles, script and the Fraunces font (SIL Open Font License, see `marketing/fonts/OFL.txt`)
- `game.js` - Pente game logic (board, moves, captures, win conditions)
- `webrtc.js` - WebRTC connection management
- `server.js` - WebSocket signaling server
- `api/config.js` - Vercel function that returns the signaling server URL from `WS_SERVER_URL`
- `api/ice.js` - Vercel function that returns short-lived TURN relay credentials, if a relay is configured
- `vercel.json` - Vercel configuration, including security headers
- `.vercelignore` - Files left out of the Vercel deployment
- `package.json` - Node.js dependencies and scripts
- `test/` - Automated tests

## Development

To run the server in development mode:
```bash
npm start
```

The signaling server runs on `ws://localhost:8080` by default.

To run the tests:
```bash
npm test
```

## Privacy and Security Notes

- Gameplay is peer-to-peer over WebRTC. To connect, the two players' browsers exchange IP addresses with each other and contact Google's public STUN servers, which also see their IP addresses.
- The signaling server only relays connection setup messages and stores no game data. Rooms are kept in memory.
- There are no accounts. Anyone with a room ID or invite link can join that room until it has two players.
- An invite link carries the room ID in the address, so the web host sees it in the page request, as it would any address.
- No TURN relay is used unless one is configured (see DEPLOY.md), so players on some restrictive networks cannot connect. With a relay, games that cannot connect directly pass through it.
- The signaling server limits connections and failed joins per client address. It keeps these counts in memory only and does not log addresses.

## License

MIT, see [LICENSE](./LICENSE). The Fraunces font in `marketing/fonts/` is licensed separately under the SIL Open Font License.

## Deployment

See [DEPLOY.md](./DEPLOY.md) for detailed deployment instructions to Vercel and other platforms.

