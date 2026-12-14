import { WebSocketServer } from 'ws';
import { admittedActor, workbenchAdmissionEnabled } from '../lib/workbench-admission.mjs';
import { isAuthenticated, getAuthSession } from '../lib/auth.mjs';
import { setWss } from './ws-clients.mjs';
import { getPageBuildInfo } from './router.mjs';
import { bindDoubaoVoiceRelaySocket, DOUBAO_VOICE_WS_PATH } from './voice-doubao-relay.mjs';
import { isBrowserDesktopPath, handleBrowserDesktopUpgrade } from './browser-desktop-proxy.mjs';

function sendJson(ws, payload) {
  if (ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {}
}

async function sendBuildInfo(ws) {
  try {
    const buildInfo = await getPageBuildInfo();
    if (ws.readyState !== 1) return;
    ws.send(JSON.stringify({ type: 'build_info', buildInfo }));
  } catch (error) {
    console.warn(`[build] failed to send websocket build info: ${error.message}`);
  }
}

export function attachWebSocket(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const voiceRelayWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  setWss(wss);
  if (workbenchAdmissionEnabled()) {
    const timer = setInterval(() => {
      for (const client of [...wss.clients, ...voiceRelayWss.clients]) {
        if (!admittedActor(client._authSession)) client.close(1008, 'Workbench access expired');
      }
    }, 5_000);
    timer.unref();
    server.once('close', () => clearInterval(timer));
  }

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (isBrowserDesktopPath(url.pathname)) {
      void handleBrowserDesktopUpgrade(req, socket, head).catch(() => socket.destroy());
      return;
    }
    if (url.pathname !== '/ws' && url.pathname !== DOUBAO_VOICE_WS_PATH) {
      socket.destroy();
      return;
    }

    if (!isAuthenticated(req) || !admittedActor(getAuthSession(req))) {
      if (url.pathname === DOUBAO_VOICE_WS_PATH) {
        console.warn(`[voice-relay] rejected unauthenticated websocket upgrade path=${url.pathname}`);
      }
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const targetWss = url.pathname === DOUBAO_VOICE_WS_PATH
      ? voiceRelayWss
      : wss;
    targetWss.handleUpgrade(req, socket, head, (ws) => {
      ws._authSession = getAuthSession(req);
      targetWss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    const personId = ws._authSession?.personId || 'unknown';
    console.log(`[ws] Client connected (person=${personId})`);
    void sendBuildInfo(ws);

    ws.on('message', () => {
      try {
        ws.close(1008, 'Push-only WebSocket');
      } catch {}
    });

    ws.on('close', () => {
      console.log(`[ws] Client disconnected (person=${personId})`);
    });
  });

  voiceRelayWss.on('connection', (ws) => {
    const personId = ws._authSession?.personId || 'unknown';
    console.log(`[voice-relay] client connected (person=${personId})`);
    bindDoubaoVoiceRelaySocket(ws);
  });

  return wss;
}
