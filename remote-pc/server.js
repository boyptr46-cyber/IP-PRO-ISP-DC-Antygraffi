import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import archiver from 'archiver';
import express from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const configPath = path.join(__dirname, 'firebase-applet-config.json');
if (!fs.existsSync(configPath)) {
  console.error('Missing firebase-applet-config.json');
  process.exit(1);
}
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

async function writeSessionLog({ ownerId, deviceId, deviceName, action, detail }) {
  try {
    await adminDb.collection('sessionLogs').add({
      ownerId: String(ownerId).slice(0, 128),
      deviceId: String(deviceId).slice(0, 128),
      deviceName: String(deviceName || 'PC').slice(0, 60),
      action,
      detail: String(detail || '').slice(0, 200),
      createdAt: Date.now()
    });
  } catch (err) {
    console.error('[LOG] Failed to write sessionLog:', err.message);
  }
}

const app = express();
app.use(express.json({ limit: '1mb' }));

// Live WebSocket registry (in-memory on this Cloud Run instance)
/** @type {Map<string, { ws: import('ws').WebSocket, ownerId: string, deviceName: string, hostname: string, os: string, connectedAt: number }>} */
const liveAgents = new Map();
/** @type {Map<string, Set<import('ws').WebSocket>>} */
const liveViewers = new Map();

function getViewerSet(deviceId) {
  let set = liveViewers.get(deviceId);
  if (!set) {
    set = new Set();
    liveViewers.set(deviceId, set);
  }
  return set;
}

function safeSendJson(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, liveAgents: liveAgents.size });
});

app.get('/api/live-status', async (req, res) => {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Bearer token' });
  }
  try {
    const decoded = await adminAuth.verifyIdToken(authHeader.slice(7));
    const onlineIds = [];
    for (const [deviceId, entry] of liveAgents.entries()) {
      if (entry.ownerId === decoded.uid && entry.ws.readyState === entry.ws.OPEN) {
        onlineIds.push(deviceId);
      }
    }
    return res.json({ onlineIds });
  } catch {
    return res.status(401).json({ error: 'Invalid ID token' });
  }
});

app.get('/api/agent-download', (_req, res) => {
  const agentDir = path.join(__dirname, 'agent');
  if (!fs.existsSync(agentDir)) {
    return res.status(404).json({ error: 'Agent package not found' });
  }
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="AntyRemote-Agent-Windows.zip"');

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', (err) => {
    console.error('[ZIP] Error:', err.message);
    if (!res.headersSent) res.status(500).end();
  });
  archive.pipe(res);

  const files = ['remote_agent.py', 'requirements.txt', 'start_agent.bat', 'build_exe.bat', 'README.md'];
  for (const fname of files) {
    const full = path.join(agentDir, fname);
    if (fs.existsSync(full)) {
      archive.file(full, { name: `AntyRemote-Agent/${fname}` });
    }
  }
  archive.finalize();
});

const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 * 1024 });

const VIEWER_ALLOWED_TYPES = new Set([
  'mouse_move',
  'mouse_down',
  'mouse_up',
  'mouse_click',
  'mouse_scroll',
  'key_down',
  'key_up',
  'key_text',
  'hotkey',
  'stream_settings',
  'audio_toggle',
  'clipboard_set',
  'clipboard_get',
  'fs_list',
  'file_upload_start',
  'file_upload_chunk',
  'file_upload_end',
  'file_download_request'
]);

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  const urlObj = new URL(req.url || '/ws', 'http://localhost');
  const role = urlObj.searchParams.get('role') === 'agent' ? 'agent' : 'viewer';

  let authenticated = false;
  let boundDeviceId = null;
  let boundOwnerId = null;
  let boundDeviceName = '';

  const authTimer = setTimeout(() => {
    if (!authenticated && ws.readyState === ws.OPEN) {
      safeSendJson(ws, { type: 'error', error: 'Authentication timeout' });
      ws.close(4001, 'Auth timeout');
    }
  }, 12000);

  ws.on('message', async (data, isBinary) => {
    if (!authenticated) {
      if (isBinary) return;
      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }

      if (role === 'agent' && msg.type === 'auth_agent') {
        const deviceId = String(msg.deviceId || '').trim();
        const agentSecret = String(msg.agentSecret || '').trim();
        if (!deviceId || !agentSecret) {
          safeSendJson(ws, { type: 'auth_agent_result', ok: false, error: 'deviceId dan agentSecret wajib diisi.' });
          ws.close(4003, 'Invalid credentials');
          return;
        }
        try {
          const snap = await adminDb.collection('devices').doc(deviceId).get();
          if (!snap.exists) {
            safeSendJson(ws, { type: 'auth_agent_result', ok: false, error: 'Device ID tidak terdaftar.' });
            ws.close(4003, 'Unknown device');
            return;
          }
          const device = snap.data();
          const secretHash = sha256Hex(agentSecret);
          if (!timingSafeHexEqual(secretHash, device.agentSecretHash)) {
            safeSendJson(ws, { type: 'auth_agent_result', ok: false, error: 'Agent secret tidak cocok.' });
            ws.close(4003, 'Bad secret');
            return;
          }

          clearTimeout(authTimer);
          authenticated = true;
          boundDeviceId = deviceId;
          boundOwnerId = device.ownerId;
          boundDeviceName = device.name || deviceId;

          const existing = liveAgents.get(deviceId);
          if (existing && existing.ws !== ws && existing.ws.readyState === existing.ws.OPEN) {
            existing.ws.close(4009, 'Replaced by newer agent session');
          }

          const detectedOs = String(msg.os || device.os || 'Windows').slice(0, 60);
          const screenWidth = Number.isFinite(Number(msg.screenWidth)) ? Math.max(0, Math.min(16384, Math.trunc(Number(msg.screenWidth)))) : 0;
          const screenHeight = Number.isFinite(Number(msg.screenHeight)) ? Math.max(0, Math.min(16384, Math.trunc(Number(msg.screenHeight)))) : 0;

          liveAgents.set(deviceId, {
            ws,
            ownerId: device.ownerId,
            deviceName: boundDeviceName,
            hostname: String(msg.hostname || '').slice(0, 60),
            os: detectedOs,
            connectedAt: Date.now()
          });

          await adminDb.collection('devices').doc(deviceId).update({
            status: 'online',
            os: detectedOs,
            screenWidth,
            screenHeight,
            lastSeen: Date.now()
          });

          safeSendJson(ws, { type: 'auth_agent_result', ok: true, deviceName: boundDeviceName });

          const viewers = liveViewers.get(deviceId);
          if (viewers && viewers.size > 0) {
            safeSendJson(ws, { type: 'viewer_joined' });
            for (const vws of viewers) {
              safeSendJson(vws, { type: 'agent_online', deviceId });
            }
          }
        } catch (err) {
          console.error('[AGENT AUTH ERROR]', err.message);
          safeSendJson(ws, { type: 'auth_agent_result', ok: false, error: 'Gagal verifikasi di server.' });
          ws.close(4500, 'Server error');
        }
        return;
      }

      if (role === 'viewer' && msg.type === 'auth_viewer') {
        const idToken = String(msg.idToken || '').trim();
        const deviceId = String(msg.deviceId || '').trim();
        const pin = String(msg.pin || '').trim();
        if (!idToken || !deviceId || !pin) {
          safeSendJson(ws, { type: 'auth_viewer_result', ok: false, error: 'Token login, Device ID, dan PIN wajib diisi.' });
          ws.close(4003, 'Missing fields');
          return;
        }
        try {
          const decoded = await adminAuth.verifyIdToken(idToken);
          const snap = await adminDb.collection('devices').doc(deviceId).get();
          if (!snap.exists) {
            safeSendJson(ws, { type: 'auth_viewer_result', ok: false, error: 'PC tidak ditemukan.' });
            ws.close(4004, 'Not found');
            return;
          }
          const device = snap.data();
          if (device.ownerId !== decoded.uid) {
            safeSendJson(ws, { type: 'auth_viewer_result', ok: false, error: 'Anda tidak memiliki akses ke PC ini.' });
            ws.close(4003, 'Forbidden');
            return;
          }
          if (!timingSafeHexEqual(sha256Hex(pin), device.pinHash)) {
            safeSendJson(ws, { type: 'auth_viewer_result', ok: false, error: 'PIN salah. Periksa kembali PIN PC Anda.' });
            ws.close(4003, 'Invalid PIN');
            return;
          }

          clearTimeout(authTimer);
          authenticated = true;
          boundDeviceId = deviceId;
          boundOwnerId = decoded.uid;
          boundDeviceName = device.name || deviceId;

          const viewers = getViewerSet(deviceId);
          viewers.add(ws);

          const agent = liveAgents.get(deviceId);
          const agentOnline = Boolean(agent && agent.ws.readyState === agent.ws.OPEN);
          safeSendJson(ws, {
            type: 'auth_viewer_result',
            ok: true,
            agentOnline,
            deviceName: boundDeviceName,
            os: agent?.os || device.os || 'Windows'
          });

          if (agentOnline) {
            safeSendJson(agent.ws, { type: 'viewer_joined' });
          }

          writeSessionLog({
            ownerId: decoded.uid,
            deviceId,
            deviceName: boundDeviceName,
            action: 'connect',
            detail: `Sesi remote dimulai oleh ${decoded.email || decoded.uid}`
          });
        } catch (err) {
          console.error('[VIEWER AUTH ERROR]', err.message);
          safeSendJson(ws, { type: 'auth_viewer_result', ok: false, error: 'Sesi Google Sign-In tidak valid atau kedaluwarsa.' });
          ws.close(4001, 'Unauthorized');
        }
        return;
      }
      return;
    }

    // Authenticated relay traffic
    if (role === 'agent') {
      const viewers = liveViewers.get(boundDeviceId);
      if (!viewers || viewers.size === 0) return;

      if (isBinary) {
        for (const vws of viewers) {
          if (vws.readyState === vws.OPEN && vws.bufferedAmount < 4 * 1024 * 1024) {
            vws.send(data, { binary: true });
          }
        }
      } else {
        const text = data.toString('utf8');
        try {
          const parsed = JSON.parse(text);
          if (parsed.type === 'file_upload_done' && parsed.ok) {
            writeSessionLog({
              ownerId: boundOwnerId,
              deviceId: boundDeviceId,
              deviceName: boundDeviceName,
              action: 'file_upload',
              detail: `Upload file ke ${parsed.path || 'PC'} (${parsed.size || 0} bytes)`
            });
          } else if (parsed.type === 'file_download_start') {
            writeSessionLog({
              ownerId: boundOwnerId,
              deviceId: boundDeviceId,
              deviceName: boundDeviceName,
              action: 'file_download',
              detail: `Download file ${parsed.filename || ''} (${parsed.size || 0} bytes)`
            });
          }
        } catch {
          // forward raw text anyway
        }
        for (const vws of viewers) {
          if (vws.readyState === vws.OPEN) {
            vws.send(text);
          }
        }
      }
    } else {
      // Viewer -> Agent
      if (isBinary) return;
      const agent = liveAgents.get(boundDeviceId);
      if (!agent || agent.ws.readyState !== agent.ws.OPEN) return;
      try {
        const parsed = JSON.parse(data.toString('utf8'));
        if (VIEWER_ALLOWED_TYPES.has(parsed.type)) {
          agent.ws.send(JSON.stringify(parsed));
        }
      } catch {
        // ignore malformed json
      }
    }
  });

  ws.on('close', async () => {
    clearTimeout(authTimer);
    if (!authenticated || !boundDeviceId) return;

    if (role === 'agent') {
      const current = liveAgents.get(boundDeviceId);
      if (current && current.ws === ws) {
        liveAgents.delete(boundDeviceId);
        const viewers = liveViewers.get(boundDeviceId);
        if (viewers) {
          for (const vws of viewers) {
            safeSendJson(vws, { type: 'agent_offline', deviceId: boundDeviceId });
          }
        }
        try {
          await adminDb.collection('devices').doc(boundDeviceId).update({
            status: 'offline',
            lastSeen: Date.now()
          });
        } catch (err) {
          console.error('[AGENT CLOSE UPDATE ERROR]', err.message);
        }
      }
    } else {
      const viewers = liveViewers.get(boundDeviceId);
      if (viewers) {
        viewers.delete(ws);
        if (viewers.size === 0) {
          liveViewers.delete(boundDeviceId);
          const agent = liveAgents.get(boundDeviceId);
          if (agent && agent.ws.readyState === agent.ws.OPEN) {
            safeSendJson(agent.ws, { type: 'viewer_left' });
          }
        }
      }
      writeSessionLog({
        ownerId: boundOwnerId,
        deviceId: boundDeviceId,
        deviceName: boundDeviceName,
        action: 'disconnect',
        detail: 'Sesi remote selesai'
      });
    }
  });
});

// Keepalive ping every 25s
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

wss.on('close', () => clearInterval(heartbeat));

const PORT = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
server.listen(PORT, host, () => {
  console.log(`AntyRemote Relay Server running at http://localhost:${PORT}`);
});
