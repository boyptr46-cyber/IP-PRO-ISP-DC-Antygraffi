import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  updateDoc,
  where
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  isEmbeddedIframe,
  normalizeLocalhostOrigin,
  onAuthStateChanged,
  OperationType,
  signInWithGoogle,
  signOutUser
} from './firebase.js';

// ---------- Utilities ----------
async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomSecret(len = 32) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr, (v) => chars[v % chars.length]).join('');
}

function generateDeviceCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const arr = new Uint8Array(8);
  crypto.getRandomValues(arr);
  const part1 = Array.from(arr.slice(0, 4), (v) => chars[v % chars.length]).join('');
  const part2 = Array.from(arr.slice(4, 8), (v) => chars[v % chars.length]).join('');
  return `PC-${part1}-${part2}`;
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function formatRelativeTime(ts) {
  if (!ts) return 'Belum pernah';
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60000) return 'Baru saja';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} menit lalu`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} jam lalu`;
  return new Date(ts).toLocaleString('id-ID');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------- State ----------
let currentUser = null;
let devices = [];
let sessionLogs = [];
let unsubDevices = null;
let unsubLogs = null;

// Remember freshly created agent secrets in memory during this browser session for download
const ephemeralSecrets = new Map();

// Active Remote Session State
let viewerWs = null;
let activeDevice = null;
let frameCount = 0;
let fpsInterval = null;
let lastMouseMoveTs = 0;
let rightClickMode = false;
let currentFsPath = '__ROOT__';
let currentFsParent = null;
const activeDownloads = new Map();

// Web Audio playback state
let audioCtx = null;
let audioGain = null;
let audioNextTime = 0;
let audioEnabled = false;

// ---------- DOM References ----------
const authArea = document.getElementById('authArea');
const globalBanner = document.getElementById('globalBanner');
const iframeAuthFallback = document.getElementById('iframeAuthFallback');
const openStandaloneLink = document.getElementById('openStandaloneLink');
const dashboardView = document.getElementById('dashboardView');
const viewerView = document.getElementById('viewerView');
const devicesGrid = document.getElementById('devicesGrid');
const logsContainer = document.getElementById('logsContainer');
const searchDevice = document.getElementById('searchDevice');

const statTotal = document.getElementById('statTotal');
const statOnline = document.getElementById('statOnline');
const statOffline = document.getElementById('statOffline');
const statLogs = document.getElementById('statLogs');

const deviceModal = document.getElementById('deviceModal');
const deviceModalTitle = document.getElementById('deviceModalTitle');
const deviceForm = document.getElementById('deviceForm');
const editDeviceId = document.getElementById('editDeviceId');
const deviceNameInput = document.getElementById('deviceNameInput');
const devicePinInput = document.getElementById('devicePinInput');
const pinHintText = document.getElementById('pinHintText');

const setupModal = document.getElementById('setupModal');
const setupDeviceTitle = document.getElementById('setupDeviceTitle');
const setupDeviceCode = document.getElementById('setupDeviceCode');
const setupDeviceId = document.getElementById('setupDeviceId');
const setupSecretNotice = document.getElementById('setupSecretNotice');
const setupConfigJson = document.getElementById('setupConfigJson');
let currentSetupDevice = null;

const connectModal = document.getElementById('connectModal');
const connectForm = document.getElementById('connectForm');
const connectDeviceTitle = document.getElementById('connectDeviceTitle');
const connectDeviceId = document.getElementById('connectDeviceId');
const connectPinInput = document.getElementById('connectPinInput');
const connectErrorText = document.getElementById('connectErrorText');

// Viewer DOM
const remoteCanvas = document.getElementById('remoteCanvas');
const ctx = remoteCanvas.getContext('2d');
const canvasStage = document.getElementById('canvasStage');
const viewerOverlay = document.getElementById('viewerOverlay');
const viewerOverlayText = document.getElementById('viewerOverlayText');
const viewerDeviceName = document.getElementById('viewerDeviceName');
const viewerStatusDot = document.getElementById('viewerStatusDot');
const viewerFpsBadge = document.getElementById('viewerFpsBadge');
const switchDeviceSelect = document.getElementById('switchDeviceSelect');
const monitorSelect = document.getElementById('monitorSelect');
const qualityPreset = document.getElementById('qualityPreset');
const btnToggleAudio = document.getElementById('btnToggleAudio');
const audioVolume = document.getElementById('audioVolume');
const mobileTextInput = document.getElementById('mobileTextInput');
const btnRightClickMode = document.getElementById('btnRightClickMode');

const clipboardDrawer = document.getElementById('clipboardDrawer');
const remoteClipboardBox = document.getElementById('remoteClipboardBox');
const localClipboardInput = document.getElementById('localClipboardInput');
const clipboardStatus = document.getElementById('clipboardStatus');

const filesDrawer = document.getElementById('filesDrawer');
const fsPathInput = document.getElementById('fsPathInput');
const fsEntriesList = document.getElementById('fsEntriesList');
const fileUploadInput = document.getElementById('fileUploadInput');
const transferStatus = document.getElementById('transferStatus');
const transferProgressWrap = document.getElementById('transferProgressWrap');
const transferProgressBar = document.getElementById('transferProgressBar');

// ---------- UI Helpers ----------
function showBanner(message, type = 'error') {
  globalBanner.textContent = message;
  globalBanner.className = `banner ${type === 'ok' ? 'banner-ok' : type === 'warn' ? 'banner-warn' : ''}`;
  if (type === 'ok') {
    setTimeout(() => globalBanner.classList.add('hidden'), 4500);
  }
}

function hideBanner() {
  globalBanner.classList.add('hidden');
}

function showIframeFallback() {
  const { standaloneUrl } = normalizeLocalhostOrigin();
  openStandaloneLink.href = standaloneUrl;
  iframeAuthFallback.classList.remove('hidden');
}

async function ensureSignedIn() {
  if (auth.currentUser) return auth.currentUser;
  try {
    hideBanner();
    return await signInWithGoogle();
  } catch (err) {
    const code = err?.code || '';
    if (
      isEmbeddedIframe() ||
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain'
    ) {
      showIframeFallback();
    }
    showBanner(`Gagal login Google: ${err?.message || code}`);
    return null;
  }
}

// ---------- Auth UI & Firestore Subscriptions ----------
function renderAuthHeader(user) {
  if (user) {
    authArea.innerHTML = `
      <div class="user-pill">
        ${user.photoURL ? `<img class="user-avatar" src="${escapeHtml(user.photoURL)}" alt="" />` : ''}
        <span>${escapeHtml(user.displayName || user.email)}</span>
      </div>
      <button id="btnSignOut" class="btn btn-ghost btn-sm">Keluar</button>
    `;
    document.getElementById('btnSignOut').addEventListener('click', async () => {
      disconnectViewer();
      await signOutUser();
    });
  } else {
    authArea.innerHTML = `<button id="btnSignIn" class="btn btn-primary btn-sm">Sign in with Google</button>`;
    document.getElementById('btnSignIn').addEventListener('click', ensureSignedIn);
  }
}

function renderStats() {
  const onlineCount = devices.filter((d) => d.status === 'online').length;
  statTotal.textContent = String(devices.length);
  statOnline.textContent = String(onlineCount);
  statOffline.textContent = String(Math.max(0, devices.length - onlineCount));
  statLogs.textContent = String(sessionLogs.length);
}

function renderDevices() {
  renderStats();
  const term = (searchDevice.value || '').trim().toLowerCase();
  const filtered = devices.filter((d) => {
    if (!term) return true;
    return (
      (d.name || '').toLowerCase().includes(term) ||
      (d.deviceCode || '').toLowerCase().includes(term)
    );
  });

  // Update switcher dropdown in viewer
  switchDeviceSelect.innerHTML = '<option value="">Pindah PC...</option>';
  for (const d of devices) {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = `${d.status === 'online' ? '● ' : '○ '}${d.name}`;
    if (activeDevice && activeDevice.id === d.id) opt.selected = true;
    switchDeviceSelect.appendChild(opt);
  }

  if (!currentUser) {
    devicesGrid.innerHTML = `
      <div class="empty-hint" style="grid-column: 1 / -1;">
        <p class="muted">Masuk dengan akun Google Anda untuk mendaftarkan dan meremot banyak PC dari satu dashboard.</p>
        <button id="btnEmptySignIn" class="btn btn-primary">Sign in with Google</button>
      </div>
    `;
    document.getElementById('btnEmptySignIn')?.addEventListener('click', ensureSignedIn);
    return;
  }

  if (filtered.length === 0) {
    devicesGrid.innerHTML = `
      <div class="empty-hint" style="grid-column: 1 / -1;">
        <p class="muted">Belum ada PC terdaftar. Klik <strong>+ Tambah PC Baru</strong> untuk mulai menghubungkan komputer pertama Anda.</p>
      </div>
    `;
    return;
  }

  devicesGrid.innerHTML = filtered
    .map((d) => {
      const online = d.status === 'online';
      const resText = d.screenWidth && d.screenHeight ? `${d.screenWidth}×${d.screenHeight}` : 'Resolusi otomatis';
      return `
        <article class="device-card" data-id="${escapeHtml(d.id)}">
          <div class="device-top">
            <div>
              <h3 class="device-name">${escapeHtml(d.name)}</h3>
              <span class="device-code">${escapeHtml(d.deviceCode)}</span>
            </div>
            <span class="status-pill ${online ? 'status-online' : 'status-offline'}">
              <span class="dot ${online ? 'dot-online' : 'dot-offline'}"></span>
              ${online ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>
          <div class="device-meta">
            <span>OS: ${escapeHtml(d.os || 'Windows')}</span>
            <span>•</span>
            <span>${escapeHtml(resText)}</span>
            <span>•</span>
            <span>Aktif: ${escapeHtml(formatRelativeTime(d.lastSeen))}</span>
          </div>
          <div class="device-actions">
            <button class="btn btn-primary btn-sm" data-action="connect" data-id="${escapeHtml(d.id)}">
              ${online ? 'Remot Sekarang' : 'Hubungkan'}
            </button>
            <button class="btn btn-secondary btn-sm" data-action="setup" data-id="${escapeHtml(d.id)}">
              Setup Agent
            </button>
            <button class="btn btn-ghost btn-sm" data-action="edit" data-id="${escapeHtml(d.id)}">
              Edit
            </button>
            <button class="btn btn-danger btn-sm" data-action="delete" data-id="${escapeHtml(d.id)}">
              Hapus
            </button>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderLogs() {
  renderStats();
  if (!currentUser) {
    logsContainer.innerHTML = `<p class="muted empty-hint">Masuk dengan akun Google untuk melihat riwayat koneksi dan transfer file Anda.</p>`;
    return;
  }
  if (sessionLogs.length === 0) {
    logsContainer.innerHTML = `<p class="muted empty-hint">Belum ada riwayat sesi remote.</p>`;
    return;
  }
  logsContainer.innerHTML = sessionLogs
    .slice(0, 30)
    .map(
      (log) => `
      <div class="log-row">
        <div>
          <span class="log-action">${escapeHtml(log.action)}</span>
          <strong>${escapeHtml(log.deviceName)}</strong>
          <span class="muted"> — ${escapeHtml(log.detail)}</span>
        </div>
        <span class="muted">${escapeHtml(formatRelativeTime(log.createdAt))}</span>
      </div>
    `
    )
    .join('');
}

function subscribeUserData(user) {
  unsubDevices?.();
  unsubLogs?.();
  unsubDevices = null;
  unsubLogs = null;

  if (!user) {
    devices = [];
    sessionLogs = [];
    renderDevices();
    renderLogs();
    return;
  }

  const devicesQuery = query(collection(db, 'devices'), where('ownerId', '==', user.uid));
  unsubDevices = onSnapshot(
    devicesQuery,
    (snap) => {
      devices = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      renderDevices();
    },
    (err) => {
      showBanner('Gagal memuat daftar PC. Periksa izin akun Anda.');
      handleFirestoreError(err, OperationType.LIST, 'devices');
    }
  );

  const logsQuery = query(collection(db, 'sessionLogs'), where('ownerId', '==', user.uid));
  unsubLogs = onSnapshot(
    logsQuery,
    (snap) => {
      sessionLogs = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      renderLogs();
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, 'sessionLogs');
    }
  );
}

// ---------- Device CRUD Modals ----------
function openAddDeviceModal() {
  editDeviceId.value = '';
  deviceModalTitle.textContent = 'Tambah PC Baru';
  deviceNameInput.value = '';
  devicePinInput.value = '';
  devicePinInput.required = true;
  pinHintText.textContent = 'PIN ini selalu diminta saat Anda ingin meremot PC ini.';
  deviceModal.classList.remove('hidden');
  deviceNameInput.focus();
}

function openEditDeviceModal(device) {
  editDeviceId.value = device.id;
  deviceModalTitle.textContent = `Edit PC — ${device.name}`;
  deviceNameInput.value = device.name;
  devicePinInput.value = '';
  devicePinInput.required = false;
  pinHintText.textContent = 'Kosongkan PIN jika tidak ingin mengubah PIN lama.';
  deviceModal.classList.remove('hidden');
  deviceNameInput.focus();
}

function openSetupModal(device) {
  currentSetupDevice = device;
  setupDeviceTitle.textContent = device.name;
  setupDeviceCode.textContent = device.deviceCode;
  setupDeviceId.textContent = device.id;

  const secret = ephemeralSecrets.get(device.id);
  const cfgObj = {
    serverUrl: window.location.origin,
    deviceId: device.id,
    agentSecret: secret || 'KLIK_TOMBOL_BUAT_TOKEN_BARU_DI_BAWAH',
    quality: 60,
    scale: 0.85,
    fps: 12
  };
  setupConfigJson.textContent = JSON.stringify(cfgObj, null, 2);

  if (secret) {
    setupSecretNotice.textContent =
      'Token rahasia siap diunduh. Simpan config.json di folder AntyRemote-Agent pada PC target.';
  } else {
    setupSecretNotice.textContent =
      'Demi keamanan, token rahasia lama tidak disimpan dalam bentuk teks biasa. Klik "Buat Token Baru" jika Anda perlu mengunduh ulang config.json.';
  }
  setupModal.classList.remove('hidden');
}

function openConnectModal(device) {
  connectDeviceId.value = device.id;
  connectDeviceTitle.textContent = device.name;
  connectPinInput.value = '';
  connectErrorText.classList.add('hidden');
  connectModal.classList.remove('hidden');
  connectPinInput.focus();
}

deviceForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const user = await ensureSignedIn();
  if (!user) return;

  const name = deviceNameInput.value.trim();
  const pin = devicePinInput.value.trim();
  if (!name || name.length > 60) {
    showBanner('Nama PC harus 1–60 karakter.');
    return;
  }

  const existingId = editDeviceId.value;
  try {
    if (!existingId) {
      if (pin.length < 4 || pin.length > 12) {
        showBanner('PIN akses harus 4–12 karakter.');
        return;
      }
      const agentSecret = randomSecret(32);
      const [pinHash, agentSecretHash] = await Promise.all([
        sha256Hex(pin),
        sha256Hex(agentSecret)
      ]);
      const now = Date.now();
      const newDoc = {
        ownerId: user.uid,
        name,
        deviceCode: generateDeviceCode(),
        pinHash,
        agentSecretHash,
        os: 'Windows',
        status: 'offline',
        screenWidth: 0,
        screenHeight: 0,
        lastSeen: now,
        createdAt: now
      };
      const docRef = await addDoc(collection(db, 'devices'), newDoc);
      ephemeralSecrets.set(docRef.id, agentSecret);
      deviceModal.classList.add('hidden');
      showBanner(`PC "${name}" berhasil ditambahkan! Silakan unduh config.json untuk Agent PC.`, 'ok');
      openSetupModal({ id: docRef.id, ...newDoc });
    } else {
      const updates = { name };
      if (pin) {
        if (pin.length < 4 || pin.length > 12) {
          showBanner('PIN baru harus 4–12 karakter.');
          return;
        }
        updates.pinHash = await sha256Hex(pin);
      }
      await updateDoc(doc(db, 'devices', existingId), updates);
      deviceModal.classList.add('hidden');
      showBanner(`Pengaturan PC "${name}" diperbarui.`, 'ok');
    }
  } catch (err) {
    showBanner(`Gagal menyimpan PC: ${err.message}`);
    handleFirestoreError(err, existingId ? OperationType.UPDATE : OperationType.CREATE, 'devices');
  }
});

document.getElementById('btnRotateSecret').addEventListener('click', async () => {
  if (!currentSetupDevice || !auth.currentUser) return;
  const newSecret = randomSecret(32);
  const newHash = await sha256Hex(newSecret);
  try {
    await updateDoc(doc(db, 'devices', currentSetupDevice.id), {
      agentSecretHash: newHash
    });
    ephemeralSecrets.set(currentSetupDevice.id, newSecret);
    openSetupModal(currentSetupDevice);
    showBanner('Token Agent baru berhasil dibuat. Unduh config.json yang baru.', 'ok');
  } catch (err) {
    showBanner(`Gagal membuat token baru: ${err.message}`);
    handleFirestoreError(err, OperationType.UPDATE, `devices/${currentSetupDevice.id}`);
  }
});

document.getElementById('btnCopyConfig').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(setupConfigJson.textContent);
    showBanner('config.json disalin ke clipboard.', 'ok');
  } catch {
    showBanner('Gagal menyalin otomatis. Silakan salin manual dari kotak kode.', 'warn');
  }
});

document.getElementById('btnDownloadConfig').addEventListener('click', () => {
  if (!currentSetupDevice) return;
  const blob = new Blob([setupConfigJson.textContent], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'config.json';
  a.click();
  URL.revokeObjectURL(a.href);
});

devicesGrid.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const action = btn.dataset.action;
  const device = devices.find((d) => d.id === id);
  if (!device) return;

  if (action === 'connect') {
    openConnectModal(device);
  } else if (action === 'setup') {
    openSetupModal(device);
  } else if (action === 'edit') {
    openEditDeviceModal(device);
  } else if (action === 'delete') {
    if (!confirm(`Hapus PC "${device.name}" dari dashboard Anda?`)) return;
    try {
      await deleteDoc(doc(db, 'devices', device.id));
      showBanner(`PC "${device.name}" telah dihapus.`, 'ok');
    } catch (err) {
      showBanner(`Gagal menghapus PC: ${err.message}`);
      handleFirestoreError(err, OperationType.DELETE, `devices/${device.id}`);
    }
  }
});

// ---------- Remote Session WebSocket Engine ----------
function wsSend(payload) {
  if (viewerWs && viewerWs.readyState === WebSocket.OPEN) {
    viewerWs.send(JSON.stringify(payload));
  }
}

function stopAudioPlayback() {
  audioEnabled = false;
  btnToggleAudio.textContent = 'Audio: OFF';
  btnToggleAudio.classList.remove('btn-primary');
  btnToggleAudio.classList.add('btn-secondary');
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
    audioGain = null;
    audioNextTime = 0;
  }
}

function playPcmFrame(arrayBuffer) {
  if (!audioEnabled) return;
  if (arrayBuffer.byteLength <= 7) return;
  const view = new DataView(arrayBuffer);
  const sampleRate = view.getUint32(1, true);
  const channels = Math.max(1, Math.min(2, view.getUint16(5, true)));
  const pcmBytes = new Int16Array(arrayBuffer, 7);
  const frameLen = Math.floor(pcmBytes.length / channels);
  if (frameLen <= 0) return;

  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate });
    audioGain = audioCtx.createGain();
    audioGain.gain.value = Number(audioVolume.value || 0.8);
    audioGain.connect(audioCtx.destination);
    audioNextTime = audioCtx.currentTime + 0.05;
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }

  const audioBuf = audioCtx.createBuffer(channels, frameLen, sampleRate);
  for (let ch = 0; ch < channels; ch++) {
    const channelData = audioBuf.getChannelData(ch);
    for (let i = 0; i < frameLen; i++) {
      channelData[i] = pcmBytes[i * channels + ch] / 32768;
    }
  }

  const src = audioCtx.createBufferSource();
  src.buffer = audioBuf;
  src.connect(audioGain);

  const now = audioCtx.currentTime;
  if (audioNextTime < now) audioNextTime = now + 0.03;
  if (audioNextTime - now > 0.35) audioNextTime = now + 0.05;
  src.start(audioNextTime);
  audioNextTime += audioBuf.duration;
}

async function renderVideoFrame(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    if (remoteCanvas.width !== bmp.width || remoteCanvas.height !== bmp.height) {
      remoteCanvas.width = bmp.width;
      remoteCanvas.height = bmp.height;
    }
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    frameCount++;
    viewerOverlay.classList.add('hidden');
  } catch {
    // ignore dropped frame
  }
}

function disconnectViewer() {
  stopAudioPlayback();
  if (fpsInterval) {
    clearInterval(fpsInterval);
    fpsInterval = null;
  }
  if (viewerWs) {
    try {
      viewerWs.close();
    } catch {}
    viewerWs = null;
  }
  activeDevice = null;
  activeDownloads.clear();
  clipboardDrawer.classList.add('hidden');
  filesDrawer.classList.add('hidden');
  viewerView.classList.add('hidden');
  dashboardView.classList.remove('hidden');
}

async function startRemoteSession(device, pin) {
  const user = await ensureSignedIn();
  if (!user) return;
  const idToken = await user.getIdToken();

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${window.location.host}/ws?role=viewer`;

  connectErrorText.classList.add('hidden');
  const btn = document.getElementById('btnStartRemote');
  btn.disabled = true;
  btn.textContent = 'Memverifikasi...';

  const ws = new WebSocket(wsUrl);
  ws.binaryType = 'arraybuffer';

  let authed = false;

  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'auth_viewer', idToken, deviceId: device.id, pin }));
  };

  ws.onmessage = async (event) => {
    if (event.data instanceof ArrayBuffer) {
      if (event.data.byteLength < 2) return;
      const frameType = new Uint8Array(event.data, 0, 1)[0];
      if (frameType === 0x01) {
        const jpegBlob = new Blob([event.data.slice(1)], { type: 'image/jpeg' });
        renderVideoFrame(jpegBlob);
      } else if (frameType === 0x02) {
        playPcmFrame(event.data);
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (!authed && msg.type === 'auth_viewer_result') {
      btn.disabled = false;
      btn.textContent = 'Mulai Remot';
      if (!msg.ok) {
        connectErrorText.textContent = msg.error || 'Gagal terhubung.';
        connectErrorText.classList.remove('hidden');
        ws.close();
        return;
      }

      authed = true;
      viewerWs = ws;
      activeDevice = device;
      connectModal.classList.add('hidden');
      dashboardView.classList.add('hidden');
      viewerView.classList.remove('hidden');
      viewerDeviceName.textContent = msg.deviceName || device.name;
      viewerOverlay.classList.remove('hidden');
      viewerOverlayText.textContent = msg.agentOnline
        ? 'Terhubung! Menunggu frame layar pertama...'
        : 'PC target sedang OFFLINE. Jalankan start_agent.bat di PC target — layar akan muncul otomatis begitu online.';
      viewerStatusDot.className = `dot ${msg.agentOnline ? 'dot-online' : 'dot-offline'}`;
      renderDevices();

      frameCount = 0;
      fpsInterval = setInterval(() => {
        viewerFpsBadge.textContent = `${frameCount} FPS`;
        frameCount = 0;
      }, 1000);
      canvasStage.focus();
      return;
    }

    handleViewerJsonMessage(msg);
  };

  ws.onerror = () => {
    btn.disabled = false;
    btn.textContent = 'Mulai Remot';
    if (!authed) {
      connectErrorText.textContent = 'Koneksi ke server gagal.';
      connectErrorText.classList.remove('hidden');
    }
  };

  ws.onclose = () => {
    btn.disabled = false;
    btn.textContent = 'Mulai Remot';
    if (authed && viewerWs === ws) {
      viewerStatusDot.className = 'dot dot-offline';
      viewerOverlay.classList.remove('hidden');
      viewerOverlayText.textContent = 'Koneksi sesi terputus. Klik "Putuskan" untuk kembali ke dashboard.';
    }
  };
}

function handleViewerJsonMessage(msg) {
  switch (msg.type) {
    case 'agent_online':
      viewerStatusDot.className = 'dot dot-online';
      viewerOverlayText.textContent = 'PC target online! Memuat layar...';
      break;
    case 'agent_offline':
      viewerStatusDot.className = 'dot dot-offline';
      viewerOverlay.classList.remove('hidden');
      viewerOverlayText.textContent = 'PC target terputus (OFFLINE). Menunggu Agent terhubung kembali...';
      stopAudioPlayback();
      break;
    case 'agent_info':
      if (Array.isArray(msg.monitors) && msg.monitors.length > 0) {
        monitorSelect.innerHTML = msg.monitors
          .map(
            (m) =>
              `<option value="${m.index}" ${m.index === msg.monitorIndex ? 'selected' : ''}>${escapeHtml(
                m.label
              )} (${m.width}×${m.height})</option>`
          )
          .join('');
      }
      break;
    case 'audio_status':
      if (msg.enabled) {
        audioEnabled = true;
        btnToggleAudio.textContent = 'Audio: ON';
        btnToggleAudio.classList.remove('btn-secondary');
        btnToggleAudio.classList.add('btn-primary');
      } else {
        stopAudioPlayback();
        if (msg.message) showBanner(msg.message, 'warn');
      }
      break;
    case 'clipboard_update':
      remoteClipboardBox.value = msg.text || '';
      clipboardStatus.textContent = `Diperbarui ${new Date().toLocaleTimeString('id-ID')}`;
      break;
    case 'clipboard_ack':
      clipboardStatus.textContent = msg.ok
        ? 'Clipboard PC target berhasil diperbarui!'
        : `Gagal memperbarui clipboard: ${msg.error}`;
      break;
    case 'fs_list_result':
      if (!msg.ok) {
        fsEntriesList.innerHTML = `<p class="error-text">${escapeHtml(msg.error || 'Gagal membuka folder.')}</p>`;
        return;
      }
      currentFsPath = msg.path || '__ROOT__';
      currentFsParent = msg.parent || null;
      fsPathInput.value = currentFsPath;
      renderFsEntries(msg.entries || []);
      break;
    case 'file_upload_done':
      transferProgressWrap.classList.add('hidden');
      if (msg.ok) {
        transferStatus.textContent = `Selesai! Disimpan di: ${msg.path}`;
        requestFsList(currentFsPath);
      } else {
        transferStatus.textContent = `Upload gagal: ${msg.error}`;
      }
      break;
    case 'file_download_start':
      activeDownloads.set(msg.transferId, {
        filename: msg.filename || 'download.bin',
        size: msg.size || 0,
        received: 0,
        chunks: []
      });
      transferProgressWrap.classList.remove('hidden');
      transferProgressBar.style.width = '5%';
      transferStatus.textContent = `Mengunduh ${msg.filename}...`;
      break;
    case 'file_download_chunk': {
      const dl = activeDownloads.get(msg.transferId);
      if (!dl) break;
      const bin = Uint8Array.from(atob(msg.data), (c) => c.charCodeAt(0));
      dl.chunks.push(bin);
      dl.received += bin.byteLength;
      if (dl.size > 0) {
        const pct = Math.min(100, Math.round((dl.received / dl.size) * 100));
        transferProgressBar.style.width = `${pct}%`;
      }
      break;
    }
    case 'file_download_end': {
      const dl = activeDownloads.get(msg.transferId);
      activeDownloads.delete(msg.transferId);
      transferProgressWrap.classList.add('hidden');
      if (!dl) break;
      const blob = new Blob(dl.chunks);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = dl.filename;
      a.click();
      URL.revokeObjectURL(a.href);
      transferStatus.textContent = `Berhasil mengunduh ${dl.filename} (${formatBytes(dl.received)}).`;
      break;
    }
    case 'file_download_error':
      activeDownloads.delete(msg.transferId);
      transferProgressWrap.classList.add('hidden');
      transferStatus.textContent = `Gagal mengunduh: ${msg.error}`;
      break;
  }
}

// ---------- Canvas Mouse, Touch & Keyboard Input ----------
function getNormalizedCoords(clientX, clientY) {
  const rect = remoteCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  return { x, y };
}

function mapButton(btnCode) {
  if (btnCode === 2) return 'right';
  if (btnCode === 1) return 'middle';
  return 'left';
}

remoteCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

remoteCanvas.addEventListener('pointermove', (e) => {
  const now = performance.now();
  if (now - lastMouseMoveTs < 24) return;
  lastMouseMoveTs = now;
  const pos = getNormalizedCoords(e.clientX, e.clientY);
  if (pos) wsSend({ type: 'mouse_move', x: pos.x, y: pos.y });
});

remoteCanvas.addEventListener('pointerdown', (e) => {
  canvasStage.focus();
  const pos = getNormalizedCoords(e.clientX, e.clientY);
  if (!pos) return;
  const button = e.pointerType === 'touch' && rightClickMode ? 'right' : mapButton(e.button);
  wsSend({ type: 'mouse_down', x: pos.x, y: pos.y, button });
});

remoteCanvas.addEventListener('pointerup', (e) => {
  const pos = getNormalizedCoords(e.clientX, e.clientY);
  if (!pos) return;
  const button = e.pointerType === 'touch' && rightClickMode ? 'right' : mapButton(e.button);
  wsSend({ type: 'mouse_up', x: pos.x, y: pos.y, button });
});

remoteCanvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const deltaY = e.deltaY > 0 ? -180 : 180;
    wsSend({ type: 'mouse_scroll', deltaY });
  },
  { passive: false }
);

canvasStage.addEventListener('keydown', (e) => {
  if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
    return;
  }
  e.preventDefault();
  wsSend({ type: 'key_down', key: e.key });
});

canvasStage.addEventListener('keyup', (e) => {
  if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
    return;
  }
  e.preventDefault();
  wsSend({ type: 'key_up', key: e.key });
});

// ---------- File Explorer Helpers ----------
function requestFsList(targetPath) {
  fsEntriesList.innerHTML = `<p class="muted empty-hint">Memuat folder...</p>`;
  wsSend({ type: 'fs_list', requestId: String(Date.now()), path: targetPath || '__ROOT__' });
}

function renderFsEntries(entries) {
  if (!entries.length) {
    fsEntriesList.innerHTML = `<p class="muted empty-hint">Folder kosong.</p>`;
    return;
  }
  fsEntriesList.innerHTML = entries
    .map(
      (item) => `
      <div class="fs-row">
        <div class="fs-name" data-fs-open="${item.isDir ? 'dir' : 'file'}" data-path="${escapeHtml(item.path)}">
          <span>${item.isDir ? '📁' : '📄'}</span>
          <span title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
        </div>
        ${
          item.isDir
            ? `<button class="btn btn-ghost btn-xs" data-fs-open="dir" data-path="${escapeHtml(item.path)}">Buka</button>`
            : `<div style="display:flex;align-items:center;gap:6px;">
                 <span class="fs-size">${escapeHtml(formatBytes(item.size))}</span>
                 <button class="btn btn-secondary btn-xs" data-fs-download="${escapeHtml(item.path)}">Unduh</button>
               </div>`
        }
      </div>
    `
    )
    .join('');
}

fsEntriesList.addEventListener('click', (e) => {
  const dirEl = e.target.closest('[data-fs-open="dir"]');
  if (dirEl) {
    requestFsList(dirEl.dataset.path);
    return;
  }
  const dlBtn = e.target.closest('[data-fs-download]');
  if (dlBtn) {
    const transferId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    wsSend({ type: 'file_download_request', transferId, path: dlBtn.dataset.fsDownload });
  }
});

fileUploadInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > 100 * 1024 * 1024) {
    transferStatus.textContent = 'Maksimal ukuran upload 100 MB.';
    return;
  }

  const transferId = `ul_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const targetDir = currentFsPath === '__ROOT__' ? '' : currentFsPath;
  wsSend({ type: 'file_upload_start', transferId, targetDir, filename: file.name, size: file.size });

  transferProgressWrap.classList.remove('hidden');
  transferProgressBar.style.width = '0%';
  transferStatus.textContent = `Mengunggah ${file.name} (${formatBytes(file.size)})...`;

  const chunkSize = 128 * 1024;
  let offset = 0;
  while (offset < file.size) {
    const slice = file.slice(offset, offset + chunkSize);
    const buf = await slice.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    wsSend({ type: 'file_upload_chunk', transferId, data: btoa(binary) });
    offset += chunkSize;
    const pct = Math.min(100, Math.round((offset / file.size) * 100));
    transferProgressBar.style.width = `${pct}%`;
    await new Promise((r) => setTimeout(r, 8));
  }
  wsSend({ type: 'file_upload_end', transferId });
});

// ---------- Event Wiring ----------
document.getElementById('btnAddDevice').addEventListener('click', async () => {
  const user = await ensureSignedIn();
  if (user) openAddDeviceModal();
});

searchDevice.addEventListener('input', renderDevices);

connectForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const device = devices.find((d) => d.id === connectDeviceId.value);
  if (!device) return;
  await startRemoteSession(device, connectPinInput.value.trim());
});

document.getElementById('btnBackDashboard').addEventListener('click', disconnectViewer);

switchDeviceSelect.addEventListener('change', () => {
  const targetId = switchDeviceSelect.value;
  if (!targetId || (activeDevice && activeDevice.id === targetId)) return;
  const target = devices.find((d) => d.id === targetId);
  if (target) {
    disconnectViewer();
    openConnectModal(target);
  }
});

monitorSelect.addEventListener('change', () => {
  wsSend({ type: 'stream_settings', monitorIndex: Number(monitorSelect.value) });
});

qualityPreset.addEventListener('change', () => {
  const presets = {
    low: { quality: 40, scale: 0.65, fps: 8 },
    balanced: { quality: 60, scale: 0.85, fps: 12 },
    hd: { quality: 82, scale: 1.0, fps: 16 }
  };
  const chosen = presets[qualityPreset.value] || presets.balanced;
  wsSend({ type: 'stream_settings', ...chosen });
});

btnToggleAudio.addEventListener('click', () => {
  const next = !audioEnabled;
  if (next) {
    audioEnabled = true;
    wsSend({ type: 'audio_toggle', enabled: true });
    btnToggleAudio.textContent = 'Audio: ON';
    btnToggleAudio.classList.remove('btn-secondary');
    btnToggleAudio.classList.add('btn-primary');
  } else {
    wsSend({ type: 'audio_toggle', enabled: false });
    stopAudioPlayback();
  }
});

audioVolume.addEventListener('input', () => {
  if (audioGain) audioGain.gain.value = Number(audioVolume.value);
});

document.getElementById('btnOpenClipboard').addEventListener('click', () => {
  filesDrawer.classList.add('hidden');
  clipboardDrawer.classList.toggle('hidden');
  if (!clipboardDrawer.classList.contains('hidden')) {
    wsSend({ type: 'clipboard_get' });
  }
});

document.getElementById('btnPullClipboard').addEventListener('click', () => {
  wsSend({ type: 'clipboard_get' });
});

document.getElementById('btnCopyLocal').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(remoteClipboardBox.value);
    clipboardStatus.textContent = 'Disalin ke clipboard perangkat ini!';
  } catch {
    clipboardStatus.textContent = 'Silakan salin manual dari kotak di atas.';
  }
});

document.getElementById('btnPushClipboard').addEventListener('click', () => {
  wsSend({ type: 'clipboard_set', text: localClipboardInput.value });
});

document.getElementById('btnOpenFiles').addEventListener('click', () => {
  clipboardDrawer.classList.add('hidden');
  filesDrawer.classList.toggle('hidden');
  if (!filesDrawer.classList.contains('hidden')) {
    requestFsList(currentFsPath || '__ROOT__');
  }
});

document.getElementById('btnFsRoot').addEventListener('click', () => requestFsList('__ROOT__'));
document.getElementById('btnFsUp').addEventListener('click', () => requestFsList(currentFsParent || '__ROOT__'));
document.getElementById('btnFsRefresh').addEventListener('click', () => requestFsList(currentFsPath || '__ROOT__'));

document.getElementById('btnFullscreen').addEventListener('click', () => {
  if (!document.fullscreenElement) {
    viewerView.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
});

document.querySelectorAll('.chip[data-hotkey]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const keys = btn.dataset.hotkey.split(',');
    wsSend({ type: 'hotkey', keys });
    canvasStage.focus();
  });
});

document.getElementById('btnSendText').addEventListener('click', () => {
  const txt = mobileTextInput.value;
  if (!txt) return;
  wsSend({ type: 'key_text', text: txt });
  mobileTextInput.value = '';
  canvasStage.focus();
});

mobileTextInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    document.getElementById('btnSendText').click();
  }
});

btnRightClickMode.addEventListener('click', () => {
  rightClickMode = !rightClickMode;
  btnRightClickMode.textContent = `Klik Kanan: ${rightClickMode ? 'ON' : 'OFF'}`;
  btnRightClickMode.classList.toggle('btn-primary', rightClickMode);
});

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.getElementById(btn.dataset.closeModal)?.classList.add('hidden');
  });
});

document.querySelectorAll('[data-close-drawer]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.getElementById(btn.dataset.closeDrawer)?.classList.add('hidden');
  });
});

// ---------- Bootstrap ----------
normalizeLocalhostOrigin();
if (isEmbeddedIframe()) {
  showIframeFallback();
}

onAuthStateChanged(auth, (user) => {
  currentUser = user;
  renderAuthHeader(user);
  subscribeUserData(user);
});
