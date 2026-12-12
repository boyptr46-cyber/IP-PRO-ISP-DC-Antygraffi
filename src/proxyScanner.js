const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { HttpProxyAgent } = require('http-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');
const { buildProxyUrl, IPV4_REGEX } = require('./proxyParser');
const { classifyIp, queryWhoer } = require('./ipClassifier');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Create HTTP(S) or SOCKS proxy agent for a given protocol.
 */
function createAgent(target, protocol) {
  const proxyUrl = buildProxyUrl(target, protocol);
  if (protocol === 'socks5' || protocol === 'socks4') {
    return {
      httpsAgent: new SocksProxyAgent(proxyUrl),
      httpAgent: new SocksProxyAgent(proxyUrl),
    };
  }
  return {
    httpsAgent: new HttpsProxyAgent(proxyUrl),
    httpAgent: new HttpProxyAgent(proxyUrl),
  };
}

/**
 * Probe a proxy using a specific protocol to measure latency (ms) and retrieve exit IP.
 * When engine is 'whoer' or 'consensus', tries Whoer.net first via the proxy.
 */
async function probeProxyWithProtocol(target, protocol, timeoutMs, engine) {
  const { httpsAgent, httpAgent } = createAgent(target, protocol);
  const start = Date.now();

  // 1. If user prefers Whoer or Consensus, try Whoer.net through the proxy first
  if (engine === 'whoer' || engine === 'consensus') {
    const whoerData = await queryWhoer(httpsAgent, Math.min(timeoutMs, 7500));
    if (whoerData && whoerData.ip) {
      return {
        exitIp: whoerData.ip,
        ms: Date.now() - start,
        protocol,
        whoerData,
      };
    }
  }

  // 2. Fallback fast exit-IP endpoints through the proxy
  const endpoints = [
    { url: 'https://api.ipify.org?format=json', parse: (d) => d?.ip },
    { url: 'http://ip-api.com/json/?fields=query', parse: (d) => d?.query },
    { url: 'https://api64.ipify.org?format=json', parse: (d) => d?.ip },
  ];

  let lastError = null;
  for (const ep of endpoints) {
    const attemptStart = Date.now();
    try {
      const res = await axios.get(ep.url, {
        timeout: timeoutMs,
        httpsAgent,
        httpAgent,
        proxy: false,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        validateStatus: (s) => s >= 200 && s < 400,
      });

      const ip = ep.parse(res.data);
      if (ip && typeof ip === 'string') {
        return {
          exitIp: ip.trim(),
          ms: Date.now() - attemptStart,
          protocol,
          whoerData: null,
        };
      }
    } catch (err) {
      lastError = err;
      // If connection refused / auth failed / timeout on first endpoint, no need to retry other endpoints on same protocol
      const code = err.code || '';
      if (
        code === 'ECONNREFUSED' ||
        code === 'ECONNRESET' ||
        code === 'ETIMEDOUT' ||
        code === 'ECONNABORTED' ||
        code === 'ENOTFOUND' ||
        err.response?.status === 407
      ) {
        break;
      }
    }
  }

  throw lastError || new Error('Proxy tidak merespons');
}

/**
 * Scan a single parsed target (either direct IP or proxy).
 */
async function scanSingleTarget(target, options = {}) {
  const { timeoutMs = 8000, engine = 'consensus', protocolMode = 'auto' } = options;

  // Direct IP check mode (bare IP without port)
  if (target.mode === 'direct_ip') {
    const start = Date.now();
    try {
      const info = await classifyIp(target.host, { engine });
      const ms = Date.now() - start;
      return {
        raw: target.raw,
        mode: 'direct_ip',
        protocol: 'direct',
        status: 'LIVE',
        ms,
        ...info,
      };
    } catch (err) {
      return {
        raw: target.raw,
        mode: 'direct_ip',
        protocol: 'direct',
        status: 'DEAD',
        ms: null,
        ip: target.host,
        country: '-',
        countryCode: 'XX',
        city: '',
        isp: '-',
        org: '-',
        asn: '',
        type: 'DEAD',
        subType: 'Gagal cek IP',
        confidence: '-',
        source: '-',
        error: err.message || 'Lookup gagal',
      };
    }
  }

  // Determine protocol attempts
  let protocolsToTry = [];
  if (target.protocol && target.protocol !== 'auto') {
    protocolsToTry = [target.protocol];
  } else if (protocolMode === 'auto') {
    protocolsToTry = ['http', 'socks5'];
  } else {
    protocolsToTry = [protocolMode];
  }

  let probeResult = null;
  let lastError = null;

  for (const proto of protocolsToTry) {
    try {
      probeResult = await probeProxyWithProtocol(target, proto, timeoutMs, engine);
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!probeResult) {
    const reason =
      lastError?.response?.status === 407
        ? 'Auth gagal (407)'
        : lastError?.code === 'ECONNABORTED' || lastError?.code === 'ETIMEDOUT'
          ? 'Timeout'
          : lastError?.code === 'ECONNREFUSED'
            ? 'Connection Refused'
            : lastError?.message || 'Dead / Unreachable';

    return {
      raw: target.raw,
      mode: 'proxy',
      protocol: protocolsToTry[0] || 'http',
      status: 'DEAD',
      ms: null,
      ip: IPV4_REGEX.test(target.host) ? target.host : '-',
      country: '-',
      countryCode: 'XX',
      city: '',
      isp: '-',
      org: '-',
      asn: '',
      type: 'DEAD',
      subType: reason,
      confidence: '-',
      source: '-',
      error: reason,
    };
  }

  // Classify exit IP as ISP vs DC
  const classification = await classifyIp(probeResult.exitIp, {
    engine,
    whoerData: probeResult.whoerData,
  });

  return {
    raw: target.raw,
    mode: 'proxy',
    protocol: probeResult.protocol,
    status: 'LIVE',
    ms: probeResult.ms,
    ...classification,
  };
}

/**
 * Run concurrent scan over a list of parsed targets.
 * Calls onResult(item, index) after each target completes.
 */
async function runBatchScan(targets, options = {}, onResult = () => {}, abortSignal = null) {
  const concurrency = Math.max(1, Math.min(Number(options.concurrency) || 10, 40));
  const results = new Array(targets.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      if (abortSignal?.aborted) return;
      const current = nextIndex++;
      if (current >= targets.length) return;

      const target = targets[current];
      const result = await scanSingleTarget(target, options);
      if (abortSignal?.aborted) return;

      results[current] = result;
      onResult(result, current);
    }
  }

  const workerCount = Math.min(concurrency, targets.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results.filter(Boolean);
}

module.exports = {
  scanSingleTarget,
  runBatchScan,
};
