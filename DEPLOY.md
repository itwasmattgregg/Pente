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
5. After deployment, Railway will provide a URL like `your-app.railway.app`
6. Note the WebSocket URL (e.g., `wss://your-app.railway.app`)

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

