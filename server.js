const express = require('express');
const fs = require('fs');
const path = require('path');
const { parseTargetList } = require('./src/proxyParser');
const { runBatchScan } = require('./src/proxyScanner');
const { checkSelfIp, clearCache } = require('./src/ipClassifier');
const { exportResults, getExportFilePath, OUTPUT_DIR } = require('./src/exporter');

const PORT = Number(process.env.PORT) || 3456;
const TARGET_FILE = path.join(__dirname, 'target.txt');
const PID_FILE = path.join(__dirname, '.server.pid');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Global scan state
let scanState = {
  running: false,
  startedAt: null,
  finishedAt: null,
  total: 0,
  completed: 0,
  ispCount: 0,
  dcCount: 0,
  deadCount: 0,
  engine: 'consensus',
  protocolMode: 'auto',
  results: [],
  exportInfo: null,
};

let activeAbortController = null;
const sseClients = new Set();

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function ensureTargetFile() {
  if (!fs.existsSync(TARGET_FILE)) {
    const defaultContent = [
      '# ============================================================',
      '# target.txt - Daftar Proxy / IP untuk antigrafiti By Tenzu',
      '# Format yang didukung:',
      '#   ip:port',
      '#   ip:port:user:pass',
      '#   http://user:pass@ip:port',
      '#   socks5://ip:port',
      '#   socks4://ip:port',
      '#   1.1.1.1  (IP saja untuk cek langsung ISP vs DC)',
      '# ============================================================',
      '',
      '1.1.1.1',
      '8.8.8.8',
      '',
    ].join('\n');
    fs.writeFileSync(TARGET_FILE, defaultContent, 'utf8');
  }
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    title: 'antigrafiti By Tenzu Cekking IP Prox',
    port: PORT,
    pid: process.pid,
    running: scanState.running,
  });
});

// Load target.txt
app.get('/api/targets', (req, res) => {
  ensureTargetFile();
  const content = fs.readFileSync(TARGET_FILE, 'utf8');
  const parsed = parseTargetList(content);
  res.json({
    ok: true,
    file: TARGET_FILE,
    content,
    count: parsed.length,
  });
});

// Save target.txt
app.post('/api/targets', (req, res) => {
  const content = typeof req.body?.content === 'string' ? req.body.content : '';
  fs.writeFileSync(TARGET_FILE, content, 'utf8');
  const parsed = parseTargetList(content);
  res.json({
    ok: true,
    file: TARGET_FILE,
    count: parsed.length,
  });
});

// Current scan state & results
app.get('/api/scan/state', (req, res) => {
  res.json({
    ok: true,
    state: scanState,
    outputDir: OUTPUT_DIR,
  });
});

// SSE live stream
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: init\ndata: ${JSON.stringify(scanState)}\n\n`);
  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// Start proxy scan
app.post('/api/scan/start', async (req, res) => {
  if (scanState.running) {
    return res.status(409).json({ ok: false, error: 'Scan sedang berjalan. Hentikan dulu sebelum memulai ulang.' });
  }

  ensureTargetFile();
  const {
    targetsText,
    saveToFile = true,
    concurrency = 10,
    timeoutMs = 8000,
    engine = 'consensus',
    protocolMode = 'auto',
    freshCache = false,
  } = req.body || {};

  let rawText = typeof targetsText === 'string' ? targetsText : fs.readFileSync(TARGET_FILE, 'utf8');
  if (saveToFile && typeof targetsText === 'string') {
    fs.writeFileSync(TARGET_FILE, rawText, 'utf8');
  }

  const targets = parseTargetList(rawText, protocolMode);
  if (targets.length === 0) {
    return res.status(400).json({
      ok: false,
      error: 'Tidak ada proxy atau IP valid di target.txt. Tambahkan minimal 1 target.',
    });
  }

  if (freshCache) {
    clearCache();
  }

  activeAbortController = new AbortController();
  scanState = {
    running: true,
    startedAt: Date.now(),
    finishedAt: null,
    total: targets.length,
    completed: 0,
    ispCount: 0,
    dcCount: 0,
    deadCount: 0,
    engine,
    protocolMode,
    results: [],
    exportInfo: null,
  };

  broadcast('scan_start', {
    total: scanState.total,
    engine,
    protocolMode,
    startedAt: scanState.startedAt,
  });

  res.json({ ok: true, total: targets.length });

  // Run batch scan asynchronously while streaming each result over SSE
  try {
    await runBatchScan(
      targets,
      {
        concurrency: Math.max(1, Math.min(Number(concurrency) || 10, 40)),
        timeoutMs: Math.max(2000, Math.min(Number(timeoutMs) || 8000, 30000)),
        engine,
        protocolMode,
      },
      (item) => {
        scanState.results.push(item);
        scanState.completed += 1;
        if (item.status === 'LIVE' && item.type === 'ISP') scanState.ispCount += 1;
        else if (item.status === 'LIVE' && item.type === 'DC') scanState.dcCount += 1;
        else scanState.deadCount += 1;

        broadcast('result', {
          item,
          progress: {
            completed: scanState.completed,
            total: scanState.total,
            ispCount: scanState.ispCount,
            dcCount: scanState.dcCount,
            deadCount: scanState.deadCount,
          },
        });
      },
      activeAbortController.signal
    );
  } finally {
    const wasAborted = activeAbortController?.signal?.aborted || false;
    scanState.running = false;
    scanState.finishedAt = Date.now();
    scanState.exportInfo = exportResults(scanState.results);
    activeAbortController = null;

    broadcast(wasAborted ? 'scan_stopped' : 'scan_complete', {
      completed: scanState.completed,
      total: scanState.total,
      ispCount: scanState.ispCount,
      dcCount: scanState.dcCount,
      deadCount: scanState.deadCount,
      finishedAt: scanState.finishedAt,
      exportInfo: scanState.exportInfo,
    });
  }
});

// Stop active scan
app.post('/api/scan/stop', (req, res) => {
  if (!scanState.running || !activeAbortController) {
    return res.json({ ok: true, message: 'Tidak ada scan aktif.' });
  }
  activeAbortController.abort();
  res.json({ ok: true, message: 'Menghentikan scan dan mengekstrak hasil sementara...' });
});

// Check own public IP
app.post('/api/check-self', async (req, res) => {
  try {
    const engine = req.body?.engine || 'consensus';
    const data = await checkSelfIp(engine);
    res.json({ ok: true, result: data });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || 'Gagal cek IP sendiri.' });
  }
});

// Download separated extract files (isp.txt, dc.txt, dead.txt, report.csv, report.json)
app.get('/api/export/:kind', (req, res) => {
  const kind = req.params.kind;
  const filePath = getExportFilePath(kind);
  if (!filePath) {
    return res.status(400).json({ ok: false, error: 'Tipe ekspor tidak dikenal.' });
  }

  // Always refresh export from current results if we have them
  if (scanState.results.length > 0) {
    exportResults(scanState.results);
  }

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ ok: false, error: 'Belum ada hasil ekstrak. Jalankan scan terlebih dahulu.' });
  }

  const downloadName = path.basename(filePath);
  res.download(filePath, downloadName);
});

// Graceful shutdown endpoint (helpful when running via hidden CMD)
app.post('/api/shutdown', (req, res) => {
  res.json({ ok: true, message: 'Server dimatikan.' });
  setTimeout(() => {
    cleanupPid();
    process.exit(0);
  }, 300);
});

function writePid() {
  try {
    fs.writeFileSync(PID_FILE, String(process.pid), 'utf8');
  } catch {
    // ignore
  }
}

function cleanupPid() {
  try {
    if (fs.existsSync(PID_FILE)) {
      const stored = fs.readFileSync(PID_FILE, 'utf8').trim();
      if (stored === String(process.pid)) {
        fs.unlinkSync(PID_FILE);
      }
    }
  } catch {
    // ignore
  }
}

ensureTargetFile();

const server = app.listen(PORT, '0.0.0.0', () => {
  writePid();
  console.log(`[antigrafiti By Tenzu] Server berjalan di http://localhost:${PORT}`);
});

process.on('SIGINT', () => {
  cleanupPid();
  server.close(() => process.exit(0));
});

process.on('SIGTERM', () => {
  cleanupPid();
  server.close(() => process.exit(0));
});
