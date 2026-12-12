(() => {
  'use strict';

  // State
  const state = {
    results: [],
    running: false,
    total: 0,
    completed: 0,
    ispCount: 0,
    dcCount: 0,
    deadCount: 0,
    filter: 'ALL',
    search: '',
    sort: 'order',
    startedAt: null,
  };

  // DOM Elements
  const el = {
    targetTextarea: document.getElementById('targetTextarea'),
    targetCountBadge: document.getElementById('targetCountBadge'),
    btnReloadTarget: document.getElementById('btnReloadTarget'),
    btnSaveTarget: document.getElementById('btnSaveTarget'),
    btnClearTarget: document.getElementById('btnClearTarget'),
    fileUploadInput: document.getElementById('fileUploadInput'),

    selectEngine: document.getElementById('selectEngine'),
    selectProtocol: document.getElementById('selectProtocol'),
    inputConcurrency: document.getElementById('inputConcurrency'),
    inputTimeout: document.getElementById('inputTimeout'),

    btnStartScan: document.getElementById('btnStartScan'),
    btnStopScan: document.getElementById('btnStopScan'),
    btnCheckSelf: document.getElementById('btnCheckSelf'),
    btnShutdown: document.getElementById('btnShutdown'),

    serverStatus: document.getElementById('serverStatus'),
    serverStatusText: document.getElementById('serverStatusText'),

    statTotal: document.getElementById('statTotal'),
    statIsp: document.getElementById('statIsp'),
    statDc: document.getElementById('statDc'),
    statDead: document.getElementById('statDead'),
    statAvgMs: document.getElementById('statAvgMs'),

    progressLabel: document.getElementById('progressLabel'),
    progressNumbers: document.getElementById('progressNumbers'),
    progressBarIsp: document.getElementById('progressBarIsp'),
    progressBarDc: document.getElementById('progressBarDc'),
    progressBarDead: document.getElementById('progressBarDead'),

    extractIspCount: document.getElementById('extractIspCount'),
    extractDcCount: document.getElementById('extractDcCount'),
    btnCopyIsp: document.getElementById('btnCopyIsp'),
    btnCopyDc: document.getElementById('btnCopyDc'),

    tabAllCount: document.getElementById('tabAllCount'),
    tabIspCount: document.getElementById('tabIspCount'),
    tabDcCount: document.getElementById('tabDcCount'),
    tabDeadCount: document.getElementById('tabDeadCount'),
    filterTabs: document.querySelectorAll('.tab-btn'),

    searchInput: document.getElementById('searchInput'),
    sortSelect: document.getElementById('sortSelect'),
    resultsBody: document.getElementById('resultsBody'),
    toastContainer: document.getElementById('toastContainer'),
  };

  // Utilities
  function showToast(message, type = 'success') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    el.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.25s ease';
      setTimeout(() => toast.remove(), 260);
    }, 3200);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function countryCodeToFlag(code) {
    if (!code || code.length !== 2 || code === 'XX') return '🌐';
    const upper = code.toUpperCase();
    const offset = 127397;
    return String.fromCodePoint(...[...upper].map((c) => c.charCodeAt(0) + offset));
  }

  function countValidLines(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('//') && !l.startsWith(';')).length;
  }

  function updateTargetBadge() {
    const n = countValidLines(el.targetTextarea.value);
    el.targetCountBadge.textContent = `${n} target`;
  }

  async function copyText(text, label) {
    if (!text) {
      showToast(`Belum ada data ${label} untuk disalin.`, 'warn');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Berhasil menyalin ${label} ke clipboard.`, 'success');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(`Berhasil menyalin ${label} ke clipboard.`, 'success');
    }
  }

  // Render metrics, progress bar, and extract counts
  function updateMetrics() {
    const total = state.total || state.results.length;
    const completed = state.completed || state.results.length;
    const isp = state.ispCount;
    const dc = state.dcCount;
    const dead = state.deadCount;

    el.statTotal.textContent = total;
    el.statIsp.textContent = isp;
    el.statDc.textContent = dc;
    el.statDead.textContent = dead;

    el.extractIspCount.textContent = isp;
    el.extractDcCount.textContent = dc;

    el.tabAllCount.textContent = state.results.length;
    el.tabIspCount.textContent = isp;
    el.tabDcCount.textContent = dc;
    el.tabDeadCount.textContent = dead;

    // Average latency of LIVE proxies
    const liveMs = state.results
      .filter((r) => r.status === 'LIVE' && typeof r.ms === 'number')
      .map((r) => r.ms);
    if (liveMs.length > 0) {
      const avg = Math.round(liveMs.reduce((a, b) => a + b, 0) / liveMs.length);
      el.statAvgMs.textContent = `${avg} ms`;
    } else {
      el.statAvgMs.textContent = '-';
    }

    // Progress bar
    const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
    el.progressNumbers.textContent = `${completed} / ${total} (${pct}%)`;

    if (total > 0) {
      el.progressBarIsp.style.width = `${(isp / total) * 100}%`;
      el.progressBarDc.style.width = `${(dc / total) * 100}%`;
      el.progressBarDead.style.width = `${(dead / total) * 100}%`;
    } else {
      el.progressBarIsp.style.width = '0%';
      el.progressBarDc.style.width = '0%';
      el.progressBarDead.style.width = '0%';
    }

    // Scan button states
    el.btnStartScan.classList.toggle('hidden', state.running);
    el.btnStopScan.classList.toggle('hidden', !state.running);
    el.serverStatus.classList.toggle('scanning', state.running);
    if (state.running) {
      el.serverStatusText.textContent = 'Scanning...';
    } else if (!el.serverStatus.classList.contains('offline')) {
      el.serverStatusText.textContent = 'Server Aktif';
    }
  }

  // Render filtered & sorted table
  function renderTable() {
    const query = state.search.trim().toLowerCase();
    let list = state.results.filter((item) => {
      if (state.filter === 'ISP' && !(item.status === 'LIVE' && item.type === 'ISP')) return false;
      if (state.filter === 'DC' && !(item.status === 'LIVE' && item.type === 'DC')) return false;
      if (state.filter === 'DEAD' && item.status !== 'DEAD') return false;

      if (query) {
        const hay = `${item.raw} ${item.ip} ${item.country} ${item.countryCode} ${item.city} ${item.isp} ${item.org} ${item.asn} ${item.type} ${item.source}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    if (state.sort === 'ms_asc') {
      list = [...list].sort((a, b) => (a.ms ?? 999999) - (b.ms ?? 999999));
    } else if (state.sort === 'type') {
      const rank = { ISP: 0, DC: 1, DEAD: 2 };
      list = [...list].sort((a, b) => (rank[a.type] ?? 3) - (rank[b.type] ?? 3));
    } else if (state.sort === 'country') {
      list = [...list].sort((a, b) => (a.country || 'ZZZ').localeCompare(b.country || 'ZZZ'));
    }

    if (list.length === 0) {
      el.resultsBody.innerHTML = `
        <tr class="empty-row">
          <td colspan="8">
            <div class="empty-state">
              <p class="empty-title">${state.results.length === 0 ? 'Belum ada hasil pemindaian' : 'Tidak ada hasil yang cocok dengan filter'}</p>
              <p class="empty-desc">${
                state.results.length === 0
                  ? 'Isi daftar proxy di panel kiri (atau gunakan <code>target.txt</code>), lalu klik <strong>Mulai Scan Proxy</strong>.'
                  : 'Coba ubah tab filter atau kata kunci pencarian.'
              }</p>
            </div>
          </td>
        </tr>`;
      return;
    }

    const rowsHtml = list
      .map((r, idx) => {
        const flag = countryCodeToFlag(r.countryCode);
        const countryDisplay =
          r.country && r.country !== '-'
            ? `<span class="country-cell"><span class="flag-emoji">${flag}</span><span>${escapeHtml(r.countryCode)} · ${escapeHtml(r.country)}</span></span>`
            : '<span class="mono" style="color:var(--text-muted)">-</span>';

        let msHtml = '<span class="mono" style="color:var(--text-muted)">-</span>';
        if (typeof r.ms === 'number') {
          const msClass = r.ms < 350 ? 'ms-fast' : r.ms < 1000 ? 'ms-mid' : 'ms-slow';
          msHtml = `<span class="ms-badge mono ${msClass}">${r.ms} ms</span>`;
        }

        let badgeClass = 'badge-dead';
        let badgeText = 'DEAD';
        if (r.status === 'LIVE' && r.type === 'ISP') {
          badgeClass = 'badge-isp';
          badgeText = 'ISP';
        } else if (r.status === 'LIVE' && r.type === 'DC') {
          badgeClass = 'badge-dc';
          badgeText = 'DC';
        }

        const protoLabel = r.protocol ? `<span class="proto-pill mono">${escapeHtml(r.protocol)}</span>` : '';

        return `
          <tr>
            <td class="col-num mono">${idx + 1}</td>
            <td>
              <span class="copyable mono" data-copy="${escapeHtml(r.raw)}" title="Klik untuk salin">${escapeHtml(r.raw)}</span>
              ${protoLabel}
            </td>
            <td>
              <span class="copyable mono" data-copy="${escapeHtml(r.ip || '')}" title="Klik untuk salin IP">${escapeHtml(r.ip || '-')}</span>
            </td>
            <td>${countryDisplay}</td>
            <td class="col-ms">${msHtml}</td>
            <td>
              <span class="type-badge ${badgeClass}">${badgeText}</span>
              <span class="subtype-text">${escapeHtml(r.subType || '')}</span>
            </td>
            <td class="isp-org-cell">
              <span class="isp-name" title="${escapeHtml(r.isp || '-')}">${escapeHtml(r.isp || '-')}</span>
              <span class="asn-code mono">${escapeHtml(r.asn || (r.city ? r.city : '-'))}</span>
            </td>
            <td><span class="engine-tag">${escapeHtml(r.source || '-')}</span></td>
          </tr>
        `;
      })
      .join('');

    el.resultsBody.innerHTML = rowsHtml;
  }

  // Load target.txt from server
  async function loadTargetFile(silent = false) {
    try {
      const res = await fetch('/api/targets');
      const data = await res.json();
      if (data.ok) {
        el.targetTextarea.value = data.content || '';
        updateTargetBadge();
        if (!silent) showToast(`Berhasil memuat target.txt (${data.count} target valid).`, 'success');
      }
    } catch {
      if (!silent) showToast('Gagal memuat target.txt dari server.', 'error');
    }
  }

  // Save target.txt to server
  async function saveTargetFile() {
    try {
      const res = await fetch('/api/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: el.targetTextarea.value }),
      });
      const data = await res.json();
      if (data.ok) {
        updateTargetBadge();
        showToast(`target.txt disimpan (${data.count} target valid).`, 'success');
      }
    } catch {
      showToast('Gagal menyimpan target.txt.', 'error');
    }
  }

  let pollTimer = null;

  function stopStatePolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function syncScanStateOnce() {
    try {
      const res = await fetch('/api/scan/state');
      const data = await res.json();
      if (!data.ok || !data.state) return;

      const s = data.state;
      const wasRunning = state.running;
      state.running = s.running;
      state.total = s.total;
      state.completed = s.completed;
      state.ispCount = s.ispCount;
      state.dcCount = s.dcCount;
      state.deadCount = s.deadCount;
      state.results = s.results || [];
      state.startedAt = s.startedAt;

      if (!s.running) {
        stopStatePolling();
        if (wasRunning || s.completed > 0) {
          const elapsedSec = s.startedAt && s.finishedAt
            ? ((s.finishedAt - s.startedAt) / 1000).toFixed(1)
            : '0';
          el.progressLabel.textContent = `Scan selesai dalam ${elapsedSec} detik · Ekstrak otomatis tersimpan di output/isp.txt & output/dc.txt`;
        }
      }

      updateMetrics();
      renderTable();
    } catch {
      // ignore transient network error
    }
  }

  function startStatePolling() {
    stopStatePolling();
    pollTimer = setInterval(syncScanStateOnce, 500);
  }

  // Start scan
  async function startScan() {
    const targetsText = el.targetTextarea.value;
    if (countValidLines(targetsText) === 0) {
      showToast('Daftar target kosong. Isi proxy atau IP terlebih dahulu.', 'warn');
      return;
    }

    const payload = {
      targetsText,
      saveToFile: true,
      engine: el.selectEngine.value,
      protocolMode: el.selectProtocol.value,
      concurrency: Number(el.inputConcurrency.value) || 10,
      timeoutMs: (Number(el.inputTimeout.value) || 8) * 1000,
    };

    try {
      const res = await fetch('/api/scan/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!data.ok) {
        showToast(data.error || 'Gagal memulai scan.', 'error');
        return;
      }

      state.running = true;
      state.total = data.total;
      state.completed = 0;
      state.ispCount = 0;
      state.dcCount = 0;
      state.deadCount = 0;
      state.results = [];
      state.startedAt = Date.now();
      el.progressLabel.textContent = `Memindai ${data.total} target menggunakan engine ${payload.engine}...`;
      updateMetrics();
      renderTable();
      startStatePolling();
    } catch {
      showToast('Tidak dapat terhubung ke server Node.js.', 'error');
    }
  }

  // Stop scan
  async function stopScan() {
    try {
      await fetch('/api/scan/stop', { method: 'POST' });
      showToast('Menghentikan scan dan menyimpan hasil terpisah...', 'warn');
      setTimeout(syncScanStateOnce, 350);
    } catch {
      showToast('Gagal menghentikan scan.', 'error');
    }
  }

  // Quick test: check own public IP
  async function checkSelfIp() {
    el.btnCheckSelf.disabled = true;
    el.progressLabel.textContent = 'Mengecek IP publik Anda...';
    try {
      const res = await fetch('/api/check-self', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: el.selectEngine.value }),
      });
      const data = await res.json();
      if (data.ok && data.result) {
        const r = data.result;
        state.results.unshift(r);
        state.total = Math.max(state.total, state.results.length);
        state.completed = state.results.length;
        if (r.type === 'ISP') state.ispCount += 1;
        else if (r.type === 'DC') state.dcCount += 1;
        else state.deadCount += 1;

        updateMetrics();
        renderTable();
        el.progressLabel.textContent = `IP Anda: ${r.ip} (${r.country}) — Tipe: ${r.type} (${r.ms} ms)`;
        showToast(`IP Anda terdeteksi sebagai ${r.type} (${r.isp}) · ${r.ms} ms`, 'success');
      } else {
        showToast(data.error || 'Gagal mengecek IP sendiri.', 'error');
      }
    } catch {
      showToast('Gagal menghubungi server.', 'error');
    } finally {
      el.btnCheckSelf.disabled = false;
    }
  }

  // Shutdown hidden server
  async function shutdownServer() {
    if (!confirm('Matikan server Node.js (Hidden CMD)? Anda dapat menyalakannya kembali dengan klik run.bat.')) {
      return;
    }
    try {
      await fetch('/api/shutdown', { method: 'POST' });
      el.serverStatus.classList.remove('online', 'scanning');
      el.serverStatus.classList.add('offline');
      el.serverStatusText.textContent = 'Server Mati';
      showToast('Server berhasil dimatikan. Tutup tab ini atau jalankan run.bat lagi.', 'warn');
    } catch {
      showToast('Server sudah berhenti.', 'warn');
    }
  }

  // SSE Connection
  function connectSSE() {
    const es = new EventSource('/api/events');

    es.addEventListener('init', (e) => {
      const s = JSON.parse(e.data);
      state.running = s.running;
      state.total = s.total;
      state.completed = s.completed;
      state.ispCount = s.ispCount;
      state.dcCount = s.dcCount;
      state.deadCount = s.deadCount;
      state.results = s.results || [];
      state.startedAt = s.startedAt;
      el.serverStatus.classList.remove('offline');
      el.serverStatus.classList.add('online');
      updateMetrics();
      renderTable();
    });

    es.addEventListener('scan_start', (e) => {
      const d = JSON.parse(e.data);
      state.running = true;
      state.total = d.total;
      state.completed = 0;
      state.ispCount = 0;
      state.dcCount = 0;
      state.deadCount = 0;
      state.results = [];
      state.startedAt = d.startedAt;
      el.progressLabel.textContent = `Memindai ${d.total} target menggunakan engine ${d.engine}...`;
      updateMetrics();
      renderTable();
    });

    es.addEventListener('result', (e) => {
      const d = JSON.parse(e.data);
      const existingIdx = state.results.findIndex((r) => r.raw === d.item.raw);
      if (existingIdx === -1) {
        state.results.push(d.item);
      } else {
        state.results[existingIdx] = d.item;
      }
      state.completed = d.progress.completed;
      state.total = d.progress.total;
      state.ispCount = d.progress.ispCount;
      state.dcCount = d.progress.dcCount;
      state.deadCount = d.progress.deadCount;
      updateMetrics();
      renderTable();
    });

    es.addEventListener('scan_complete', (e) => {
      const d = JSON.parse(e.data);
      stopStatePolling();
      state.running = false;
      state.completed = d.completed;
      state.ispCount = d.ispCount;
      state.dcCount = d.dcCount;
      state.deadCount = d.deadCount;
      const elapsedSec = state.startedAt ? ((Date.now() - state.startedAt) / 1000).toFixed(1) : '0';
      el.progressLabel.textContent = `Scan selesai dalam ${elapsedSec} detik · Ekstrak otomatis tersimpan di output/isp.txt & output/dc.txt`;
      updateMetrics();
      renderTable();
      showToast(`Scan selesai! ISP: ${d.ispCount} | DC: ${d.dcCount} | Dead: ${d.deadCount}`, 'success');
    });

    es.addEventListener('scan_stopped', (e) => {
      const d = JSON.parse(e.data);
      stopStatePolling();
      state.running = false;
      state.completed = d.completed;
      state.ispCount = d.ispCount;
      state.dcCount = d.dcCount;
      state.deadCount = d.deadCount;
      el.progressLabel.textContent = `Scan dihentikan (${d.completed}/${d.total}) · Hasil sementara tersimpan di output/`;
      updateMetrics();
      renderTable();
    });

    es.onerror = () => {
      el.serverStatus.classList.remove('online', 'scanning');
      el.serverStatus.classList.add('offline');
      el.serverStatusText.textContent = 'Terputus';
    };
  }

  // Event Listeners
  el.targetTextarea.addEventListener('input', updateTargetBadge);
  el.btnReloadTarget.addEventListener('click', () => loadTargetFile(false));
  el.btnSaveTarget.addEventListener('click', saveTargetFile);
  el.btnClearTarget.addEventListener('click', () => {
    el.targetTextarea.value = '';
    updateTargetBadge();
  });

  el.fileUploadInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      el.targetTextarea.value = String(reader.result || '');
      updateTargetBadge();
      showToast(`File "${file.name}" dimuat (${countValidLines(el.targetTextarea.value)} target).`, 'success');
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  el.btnStartScan.addEventListener('click', startScan);
  el.btnStopScan.addEventListener('click', stopScan);
  el.btnCheckSelf.addEventListener('click', checkSelfIp);
  el.btnShutdown.addEventListener('click', shutdownServer);

  el.btnCopyIsp.addEventListener('click', () => {
    const lines = state.results
      .filter((r) => r.status === 'LIVE' && r.type === 'ISP')
      .map((r) => r.raw)
      .join('\n');
    copyText(lines, 'Proxy ISP');
  });

  el.btnCopyDc.addEventListener('click', () => {
    const lines = state.results
      .filter((r) => r.status === 'LIVE' && r.type === 'DC')
      .map((r) => r.raw)
      .join('\n');
    copyText(lines, 'Proxy DC');
  });

  el.filterTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      el.filterTabs.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filter = btn.dataset.filter;
      renderTable();
    });
  });

  el.searchInput.addEventListener('input', () => {
    state.search = el.searchInput.value;
    renderTable();
  });

  el.sortSelect.addEventListener('change', () => {
    state.sort = el.sortSelect.value;
    renderTable();
  });

  // Delegate click-to-copy in results table
  el.resultsBody.addEventListener('click', (e) => {
    const target = e.target.closest('.copyable');
    if (!target) return;
    const val = target.getAttribute('data-copy');
    if (val && val !== '-') {
      copyText(val, val);
    }
  });

  // Boot
  loadTargetFile(true);
  connectSSE();
})();
