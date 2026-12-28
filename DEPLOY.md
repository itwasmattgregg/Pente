# Deployment Guide

This guide explains how to deploy the Pente game to production. The application consists of two parts:
1. **Static frontend** (HTML, CSS, JS) - Deploy to Vercel
2. **WebSocket signaling server** - Deploy to a service that supports persistent connections

## Option 1: Deploy to Vercel (Frontend) + Railway/Render (Backend)

### Step 1: Deploy WebSocket Server

#### Using Railway (Recommended)

1. Go to [Railway](https://railway.app) and sign up/login
2. Click "New Project" → "Deploy from GitHub repo"
3. Select your repository
4. Railway will detect `server.js` and automatically set it up
5. **Generate a public URL:**
   - Click on your service → **Settings** → **Networking**
   - Click **Generate Domain** and copy the domain Railway creates

6. **Convert to WebSocket URL:**
   - Once you have the domain, use `wss://` (not `ws://`) for secure WebSocket
   - Example: If your domain is `your-service.up.railway.app`, use `wss://your-service.up.railway.app`
   - **Note:** Railway automatically handles WebSocket connections on the same port as HTTP/HTTPS

#### Using Render

1. Go to [Render](https://render.com) and sign up/login
2. Click "New +" → "Web Service"
3. Connect your GitHub repository
4. Configure:
   - **Name**: pente-signaling-server
   - **Environment**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `node server.js`
   - **Plan**: Free or Starter
5. Under "Advanced", add environment variable:
   - `PORT=8080` (or let Render assign it)
6. Deploy and note the WebSocket URL (e.g., `wss://your-app.onrender.com`)

#### Server settings

`server.js` already listens on the `PORT` environment variable (falling back to 8080), so no code changes are needed.

- **Health check:** `GET /health` returns HTTP 200 while the server is running. Use `/health` as the health check path if your platform supports one, or open `https://<your-server-domain>/health` to check that the server is reachable.
- **Allowed origins (recommended in production):** set `ALLOWED_ORIGINS` to the origin of your Vercel site, e.g. `https://your-site.example` (no path or trailing slash), once you know it from Step 2. Browser connections from other sites are then refused. Separate several origins with commas. Vercel preview deployments use different origins, so add any you want to be able to play from.
- **Client addresses (set this on Railway):** the server limits connections and failed joins per client address. Behind a proxy it has to be told which request header holds the player's real address. On Railway, set `CLIENT_IP_HEADER` to `X-Real-IP` (not `X-Forwarded-For`). After deploying, the log should say `Client addresses are read from: x-real-ip header`. While the variable is unset behind a proxy, the per-address limits are switched off (the log says so once) and only the limits per connection and the overall caps apply. On other hosts, only name a header that the host itself sets or overwrites, because clients can forge any other. Railway's handling of this header is taken from its documentation and support forum and has not been tested against a live deployment.

See [Environment Variables](#environment-variables) for the full list.

### Step 2: Deploy Frontend to Vercel

1. **Install Vercel CLI** (if not already installed):
   ```bash
   npm i -g vercel
   ```

2. **Deploy**:
   ```bash
   vercel
   ```
   
   Or use the Vercel Dashboard:
   - Go to [vercel.com](https://vercel.com)
   - Click "New Project"
   - Import your GitHub repository
   - Vercel will auto-detect and deploy

3. **Set Environment Variable** (CRITICAL):
   - Go to your Vercel project dashboard
   - Navigate to **Settings → Environment Variables**
   - Add a new variable:
     - **Name**: `WS_SERVER_URL`
     - **Value**: the `wss://` URL from Step 1, e.g. `wss://your-server.example`
     - **Environment**: Production, Preview, and Development (select all)
   - Click "Save"
   - **Redeploy** your application (go to Deployments → click the 3 dots → Redeploy)

   This variable is required on Vercel. If it is unset or is not a valid `ws://` or `wss://` URL, `/api/config` returns `null` and the page falls back to port 8080 on the site's own host (`wss://<site host>:8080`), where no signaling server is running on Vercel.

### Step 3: Verify Configuration

The frontend automatically loads the WebSocket server URL from the `/api/config` endpoint, which reads from the `WS_SERVER_URL` environment variable you set in Step 2.

**That's it!** The application should now work. The frontend will:
1. Fetch the WebSocket URL from `/api/config` when the page loads
2. Use that URL to connect to your signaling server
3. Establish WebRTC peer-to-peer connections for the game

#### Alternative: Quick Test (Hardcode URL)

If you want to test quickly without environment variables, you can temporarily hardcode the URL in `index.html` by adding a `data-ws-server` attribute to the existing `webrtc.js` script tag:

```html
<script src="webrtc.js" data-ws-server="wss://your-server.example"></script>
```

The attribute takes priority over `WS_SERVER_URL`, so remove it when you are done. Do not use an inline `<script>` for this: the Content-Security-Policy blocks it.

### Security Headers

`vercel.json` sets security headers on every route, including a strict Content-Security-Policy (CSP). It only allows scripts, styles and fonts served from the site itself, and blocks inline `<script>` and `<style>` blocks and `style=""` attributes. If you later add a third-party script, style or font, or any inline code, the CSP in `vercel.json` must be changed to allow it.

- `connect-src` allows any `ws:`/`wss:` host because the signaling server's address is different for each deployment. You can narrow it to your own server's URL.
- `Strict-Transport-Security` is not set here because Vercel already sends it for every deployment.

These headers are applied by Vercel only. If you host the frontend elsewhere, configure them there.

### Optional: TURN relay

By default the game uses only STUN, so players on strict networks (some mobile carriers, offices and schools) may be unable to connect. A TURN relay carries the game for those players. It stays off until you configure one of the two options below in **Vercel** (not on the signaling server) and redeploy.

**Option A: Cloudflare Realtime TURN**

1. In the Cloudflare dashboard go to **Realtime > TURN Server** and create a TURN key.
2. Copy the **TURN key ID** and the **TURN key secret**. The secret is shown only once; if you lose it, create a new key.
3. In Vercel (Settings > Environment Variables) add `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_KEY_SECRET`, then redeploy.

Cloudflare bills relayed traffic by the gigabyte (see its pricing page). The key secret stays on the server; players only ever receive credentials that expire.

**Option B: your own relay with a shared secret**

Run a TURN server that supports shared-secret credentials, such as [coturn](https://github.com/coturn/coturn) with `use-auth-secret`, `static-auth-secret=<secret>` and `realm=<your domain>`, and set:

- `TURN_URLS`: a comma-separated list such as `turn:turn.example.com:3478,turns:turn.example.com:5349?transport=tcp`
- `TURN_SECRET`: the same shared secret as on the relay

Set quotas on the relay itself (in coturn: `user-quota`, `total-quota` and `max-bps`).

**Both options**

- `TURN_TTL_SECONDS` (optional): how long each credential is valid, from 60 to 86400 (default 3600).
- To check it, open `/api/ice` on your site: it should list `turn:` addresses with a username and credential, or `{"iceServers":[]}` when TURN is off or the relay could not be reached.
- The game has no logins, so anyone who visits the site can obtain a temporary credential. Expiry limits misuse but does not prevent it. Requests made from other websites are refused.
- Neither option has been tested against a real relay from this repository's test suite.

## Option 2: Deploy Everything to Railway/Render

If you prefer to host everything on one platform:

1. Deploy the entire project to Railway or Render
2. Configure the service to serve static files from the root
3. Run the WebSocket server on a separate port or path
4. Use a service like Nginx to route:
   - `/` → static files
   - `/ws` → WebSocket server

`server.js` does not serve the static files itself, and `/api/config` only exists on Vercel, so set the WebSocket URL with the `data-ws-server` attribute described above.

## Option 3: Use Vercel Edge Functions (Advanced)

For a serverless approach, you could use:
- Vercel Edge Functions for signaling
- Or use a third-party WebSocket service like Ably, Pusher, or Socket.io Cloud

## Environment Variables

### Frontend (Vercel)
- `WS_SERVER_URL` (required): WebSocket server URL (e.g., `wss://your-server.example`)
- `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_KEY_SECRET`, or `TURN_URLS`, `TURN_SECRET`; and `TURN_TTL_SECONDS` (all optional): see [Optional: TURN relay](#optional-turn-relay)

### Backend (Railway/Render)
- `PORT`: Server port (usually auto-assigned)
- `ALLOWED_ORIGINS` (optional, recommended in production): Comma-separated list of site origins allowed to connect. If unset, all origins are allowed
- `MAX_ROOMS`, `MAX_CONNECTIONS` (optional): Limits on open rooms and connections. The defaults are defined in `server.js`
- `CLIENT_IP_HEADER` (recommended behind a proxy; on Railway: `X-Real-IP`): Request header that holds the client's address, used for the per-address limits
- `MAX_CONNECTIONS_PER_IP` (default 100 open at once), `MAX_CONNECTIONS_PER_IP_PER_MINUTE` (default 300), `MAX_FAILED_JOINS_PER_IP` (default 100 per 10 minutes) (optional): Limits per client address. Players in the same home or school share an address, so do not set these very low

## Testing

After deployment:
1. Open your Vercel URL in two browser windows
2. One player creates a room and shares the room ID
3. The other player joins using the room ID
4. Test that moves are synchronized in real-time

## Troubleshooting

### WebSocket Connection Fails
- Ensure your WebSocket server URL uses `wss://` (not `ws://`) for HTTPS sites
- If `ALLOWED_ORIGINS` is set on the server, check that it contains the exact origin of the page you are playing from
- Verify the WebSocket server is running and accessible by opening `https://<your-server-domain>/health`
- Open `/api/config` on your Vercel site. If it shows `"wsServerUrl":null`, `WS_SERVER_URL` is missing or invalid

### Environment Variables Not Working
- Make sure to redeploy after adding environment variables
- Check that the variable name matches exactly (case-sensitive)
- `WS_SERVER_URL` is read by the `api/config` function when the page requests it, not at build time. Existing Vercel deployments keep their original values though, so a change needs a redeploy

### Port Issues
- Railway/Render usually assign a port automatically via `process.env.PORT`
- `server.js` already uses `process.env.PORT || 8080`, so it needs no changes
- Railway automatically exposes your service on port 443 (HTTPS/WSS) when you use a public domain

### Finding Railway URL

Railway services do not have a public URL until you create one. Go to your service → **Settings** → **Networking** and click **Generate Domain**. If a domain already exists, it is shown in the same place.
