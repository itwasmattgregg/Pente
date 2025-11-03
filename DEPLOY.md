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
5. **Find your deployment URL (try these methods):**
   
   **Method 1: Service Overview**
   - Click on your service in the Railway dashboard
   - Look at the service overview page
   - You might see a URL displayed at the top, or a "View" or "Open" button
   
   **Method 2: Settings Tab**
   - Click on your service → **Settings** tab
   - Look for **Domains** or **Networking** section
   - If you see an option to "Add Domain" or "Generate Domain", click it
   - Railway will generate a domain like `your-service-production-XXXX.up.railway.app`
   
   **Method 3: Deployments Tab**
   - Click on your service → **Deployments** tab
   - Click on the latest deployment
   - Check if there's a URL shown in the deployment details
   
   **Method 4: Check Logs**
   - Go to your service → **Logs** tab
   - Look for any console output that might show the URL
   - Railway might print the URL when the server starts
   
   **Method 5: Manual Check**
   - Railway domains typically follow the pattern: `your-service-name-production-XXXX.up.railway.app`
   - Try accessing: `https://your-service-name-production-XXXX.up.railway.app` in a browser
   - If it's a WebSocket server, you might get a connection error, but that confirms the URL exists

6. **Convert to WebSocket URL:**
   - Once you have the domain, use `wss://` (not `ws://`) for secure WebSocket
   - Example: If your domain is `pente-server-production-abc123.up.railway.app`, use `wss://pente-server-production-abc123.up.railway.app`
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

#### Update server.js for production

You may need to update `server.js` to use the PORT environment variable:

```javascript
const PORT = process.env.PORT || 8080;
const wss = new WebSocket.Server({ port: PORT });
```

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
     - **Value**: `wss://your-websocket-server-url.com` (use the URL from Step 1)
     - **Environment**: Production, Preview, and Development (select all)
   - Click "Save"
   - **Redeploy** your application (go to Deployments → click the 3 dots → Redeploy)

### Step 3: Verify Configuration

The frontend automatically loads the WebSocket server URL from the `/api/config` endpoint, which reads from the `WS_SERVER_URL` environment variable you set in Step 2.

**That's it!** The application should now work. The frontend will:
1. Fetch the WebSocket URL from `/api/config` when the page loads
2. Use that URL to connect to your signaling server
3. Establish WebRTC peer-to-peer connections for the game

#### Alternative: Quick Test (Hardcode URL)

If you want to test quickly without environment variables, you can temporarily hardcode the URL in `index.html` by adding this before the closing `</body>` tag:

```html
<script>
  window.WS_SERVER_URL = 'wss://your-websocket-server-url.com';
</script>
```

## Option 2: Deploy Everything to Railway/Render

If you prefer to host everything on one platform:

1. Deploy the entire project to Railway or Render
2. Configure the service to serve static files from the root
3. Run the WebSocket server on a separate port or path
4. Use a service like Nginx to route:
   - `/` → static files
   - `/ws` → WebSocket server

## Option 3: Use Vercel Edge Functions (Advanced)

For a serverless approach, you could use:
- Vercel Edge Functions for signaling
- Or use a third-party WebSocket service like Ably, Pusher, or Socket.io Cloud

## Environment Variables

### Frontend (Vercel)
- `WS_SERVER_URL`: WebSocket server URL (e.g., `wss://your-app.railway.app`)

### Backend (Railway/Render)
- `PORT`: Server port (usually auto-assigned)

## Testing

After deployment:
1. Open your Vercel URL in two browser windows
2. One player creates a room and shares the room ID
3. The other player joins using the room ID
4. Test that moves are synchronized in real-time

## Troubleshooting

### WebSocket Connection Fails
- Ensure your WebSocket server URL uses `wss://` (not `ws://`) for HTTPS sites
- Check that CORS is properly configured if needed
- Verify the WebSocket server is running and accessible

### Environment Variables Not Working
- Make sure to redeploy after adding environment variables
- Check that the variable name matches exactly (case-sensitive)
- For Vercel, environment variables are available at build time, not runtime

### Port Issues
- Railway/Render usually assign a port automatically via `process.env.PORT`
- Update `server.js` to use `process.env.PORT || 8080`
- Railway automatically exposes your service on port 443 (HTTPS/WSS) when you use a public domain

### Finding Railway URL - Troubleshooting

If you can't find the Railway URL anywhere:

1. **Check if your service is configured as HTTP:**
   - Railway needs the service to be detected as an HTTP service (not raw TCP)
   - Since we're using WebSocket, Railway should detect it as HTTP-compatible
   - If not, you might need to add an HTTP endpoint or configure it differently

2. **Add a public domain manually:**
   - In Railway, go to your service → **Settings**
   - Look for **Domains** section (might be under "Networking" or "Public Networking")
   - Click **+ Add Domain** or **Generate Domain**
   - Railway will create a domain for you

3. **Check Railway's new interface:**
   - Railway has updated their UI - the domain might be in a different location
   - Try looking in the service's main page (not in Settings)
   - Check for a "Public URL" or "Domain" field near the top of the service page

4. **Use Railway CLI:**
   ```bash
   npm install -g @railway/cli
   railway login
   railway status
   ```
   This might show the deployment URL

5. **Contact Railway Support:**
   - If none of the above work, Railway's support can help you find or generate a domain
   - Railway domains typically look like: `your-service-production-XXXX.up.railway.app`

**Alternative: Use ngrok for testing**
If you need a quick solution while figuring out Railway:
- Install ngrok: `npm install -g ngrok`
- Run: `ngrok http 8080` (or whatever port your server uses locally)
- Use the ngrok URL with `wss://` prefix (e.g., `wss://abc123.ngrok.io`)
- Note: ngrok free tier URLs change on restart, so this is only for testing

