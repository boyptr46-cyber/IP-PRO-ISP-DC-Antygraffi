const fs = require('fs');
const path = require('path');

const OUTPUT_DIR = path.join(__dirname, '..', 'output');

function ensureOutputDir() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }
}

function escapeCsv(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Separate results into ISP, DC, and DEAD and write extracted files to output/
 */
function exportResults(results) {
  ensureOutputDir();

  const ispList = [];
  const dcList = [];
  const deadList = [];

  for (const r of results) {
    if (r.status === 'LIVE' && r.type === 'ISP') {
      ispList.push(r);
    } else if (r.status === 'LIVE' && r.type === 'DC') {
      dcList.push(r);
    } else {
      deadList.push(r);
    }
  }

  // Sort LIVE lists by latency (fastest first)
  ispList.sort((a, b) => (a.ms ?? 99999) - (b.ms ?? 99999));
  dcList.sort((a, b) => (a.ms ?? 99999) - (b.ms ?? 99999));

  const ispPath = path.join(OUTPUT_DIR, 'isp.txt');
  const dcPath = path.join(OUTPUT_DIR, 'dc.txt');
  const deadPath = path.join(OUTPUT_DIR, 'dead.txt');
  const csvPath = path.join(OUTPUT_DIR, 'report.csv');
  const jsonPath = path.join(OUTPUT_DIR, 'report.json');

  // Clean proxy-only files ready to copy/import into any tool
  fs.writeFileSync(ispPath, ispList.map((r) => r.raw).join('\n') + (ispList.length ? '\n' : ''), 'utf8');
  fs.writeFileSync(dcPath, dcList.map((r) => r.raw).join('\n') + (dcList.length ? '\n' : ''), 'utf8');
  fs.writeFileSync(deadPath, deadList.map((r) => r.raw).join('\n') + (deadList.length ? '\n' : ''), 'utf8');

  // Detailed CSV report
  const headers = ['Proxy/Target', 'Status', 'Type', 'SubType', 'IP', 'Negara', 'Kode', 'Kota', 'MS', 'Protocol', 'ISP/Org', 'ASN', 'Source'];
  const csvLines = [headers.join(',')];
  for (const r of results) {
    csvLines.push(
      [
        r.raw,
        r.status,
        r.type,
        r.subType || '',
        r.ip || '',
        r.country || '',
        r.countryCode || '',
        r.city || '',
        r.ms ?? '',
        r.protocol || '',
        r.isp || '',
        r.asn || '',
        r.source || '',
      ]
        .map(escapeCsv)
        .join(',')
    );
  }
  fs.writeFileSync(csvPath, csvLines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify({ generatedAt: new Date().toISOString(), summary: { total: results.length, isp: ispList.length, dc: dcList.length, dead: deadList.length }, results }, null, 2), 'utf8');

  return {
    outputDir: OUTPUT_DIR,
    files: {
      isp: ispPath,
      dc: dcPath,
      dead: deadPath,
      csv: csvPath,
      json: jsonPath,
    },
    counts: {
      total: results.length,
      isp: ispList.length,
      dc: dcList.length,
      dead: deadList.length,
    },
  };
}

function getExportFilePath(kind) {
  ensureOutputDir();
  const map = {
    isp: path.join(OUTPUT_DIR, 'isp.txt'),
    dc: path.join(OUTPUT_DIR, 'dc.txt'),
    dead: path.join(OUTPUT_DIR, 'dead.txt'),
    csv: path.join(OUTPUT_DIR, 'report.csv'),
    json: path.join(OUTPUT_DIR, 'report.json'),
  };
  return map[kind] || null;
}

module.exports = {
  exportResults,
  getExportFilePath,
  OUTPUT_DIR,
};
