const axios = require('axios');

// In-memory cache: ip -> { data, expiresAt }
const ipCache = new Map();
const CACHE_TTL_MS = 15 * 60 * 1000;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Known Datacenter / Cloud / Hosting / VPS keywords for heuristic corroboration
const DC_KEYWORDS = [
  'amazon', 'aws', 'google cloud', 'google llc', 'microsoft', 'azure',
  'digitalocean', 'ovh', 'hetzner', 'vultr', 'choopa', 'linode', 'akamai',
  'cloudflare', 'contabo', 'oracle', 'leaseweb', 'm247', 'hostinger',
  'alibaba', 'aliyun', 'tencent', 'scaleway', 'online s.a.s', 'psychz',
  'quadranet', 'colocrossing', 'datacamp', 'cdn77', 'fastly', 'fly.io',
  'render', 'heroku', 'rackspace', 'softlayer', 'ibm cloud', 'upcloud',
  'kamatera', 'ionos', '1&1', 'godaddy', 'namecheap', 'bluehost',
  'hostgator', 'dreamhost', 'siteground', 'inmotion', 'liquid web',
  'server', 'hosting', 'datacenter', 'data center', 'cloud', 'vps',
  'colocation', 'dedicated', 'fdcservers', 'cogent', 'hurricane electric',
  'zenlayer', 'packet', 'equinix', 'interserver', 'frantech', 'buyvm',
  'ramnode', 'hostwinds', 'virmach', 'greencloud', 'b2 net', 'tzulo',
  'stark industries', 'aeza', 'selectel', 'timeweb', 'beget', 'reg.ru',
  'melbikomas', 'serverius', 'worldstream', 'nforce', 'i3d', 'claranet',
  'gcore', 'g-core', 'bunny', 'stackpath', 'limelight', 'edgecast',
  'biznet gio', 'idcloudhost', 'niagahoster', 'rumahweb', 'dewaweb',
  'cloudkilat', 'jagoan hosting', 'indodc', 'cyber 2', 'idc indonesia',
  'alibaba.com', 'huawei cloud', 'ucloud', 'ksyun', 'kingsoft',
  'naver cloud', 'nhn cloud', 'sakura internet', 'gmo internet', 'kagoya',
  'vpsserver', 'racknerd', 'hosthatch', 'spartan host', 'datacenterlight',
  'myloc', 'netcup', 'strato', 'firstcolo', 'plusserver', 'keyweb',
  'aruba s.p.a', 'seeweb', 'ikoula', 'kimsufi', 'soyoustart',
  'cpanel', 'whm', 'proxy', 'vpn', 'nordvpn', 'expressvpn', 'mullvad',
  'surfshark', 'proton', 'private internet access', 'cyberghost', 'ipvanish',
  'windscribe', 'hide.me', 'vyprvpn', 'tor exit'
];

// Known Residential / Telecom / Mobile ISP keywords
const ISP_KEYWORDS = [
  'telkom', 'telekomunikasi', 'indihome', 'telkomsel', 'indosat', 'xl axiata',
  'smartfren', 'tri indonesia', 'hutchison', 'myrepublic', 'first media',
  'link net', 'mnc play', 'oxygen.id', 'moratel', 'biznet networks', 'cbn',
  'comcast', 'xfinity', 'at&t', 'verizon', 't-mobile', 'spectrum', 'charter',
  'cox communications', 'centurylink', 'lumen', 'frontier', 'optimum',
  'bell canada', 'rogers', 'telus', 'shaw', 'deutsche telekom', 'vodafone',
  'telefonica', 'o2 ', 'orange ', 'free sas', 'bouygues', 'sfr ', 'bt ',
  'british telecom', 'virgin media', 'sky uk', 'talktalk', 'kpn', 'ziggo',
  'swisscom', 'telia', 'telenor', 'elisa', 'dna oyj', 'ntt ', 'kddi',
  'softbank', 'kt corporation', 'sk broadband', 'lg uplus', 'singtel',
  'starhub', 'm1 limited', 'telekom malaysia', 'maxis', 'celcom', 'digi',
  'ais ', 'true online', '3bb', 'viettel', 'vnpt', 'fpt telecom', 'pldt',
  'globe telecom', 'converge ict', 'jio', 'airtel', 'bsnl', 'telstra',
  'optus', 'tpg telecom', 'spark nz', 'china telecom', 'china unicom',
  'china mobile', 'chunghwa telecom', 'broadband', 'mobile', 'cellular',
  'wireless', 'cable', 'fiber', 'fibre', 'telecom', 'communications',
  'internet service', 'residential', 'home'
];

function heuristicClassify(isp = '', org = '', asnName = '') {
  const combined = `${isp} ${org} ${asnName}`.toLowerCase();
  if (!combined.trim()) return { type: null, matched: null };

  for (const kw of DC_KEYWORDS) {
    if (combined.includes(kw)) {
      return { type: 'DC', matched: kw };
    }
  }
  for (const kw of ISP_KEYWORDS) {
    if (combined.includes(kw)) {
      return { type: 'ISP', matched: kw };
    }
  }
  return { type: null, matched: null };
}

/**
 * Query Whoer.net GeoIP2 endpoints.
 * Note: When called WITH a proxyAgent, Whoer returns data for the proxy's exit IP directly.
 * When called directly without proxyAgent, Whoer returns data for our own IP, so we only use
 * Whoer via proxyAgent (or when checking our own IP).
 */
async function queryWhoer(proxyAgent = null, timeoutMs = 8000) {
  try {
    const config = {
      timeout: timeoutMs,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: 'https://whoer.net/',
      },
      validateStatus: (s) => s >= 200 && s < 400,
    };

    if (proxyAgent) {
      config.httpsAgent = proxyAgent;
      config.httpAgent = proxyAgent;
      config.proxy = false;
    }

    const [ispRes, cityRes] = await Promise.allSettled([
      axios.get('https://whoer.net/v2/geoip2-isp', config),
      axios.get('https://whoer.net/v2/geoip2-city', config),
    ]);

    const ispData = ispRes.status === 'fulfilled' && typeof ispRes.value.data === 'object'
      ? ispRes.value.data
      : null;
    const cityData = cityRes.status === 'fulfilled' && typeof cityRes.value.data === 'object'
      ? cityRes.value.data
      : null;

    if (!ispData && !cityData) return null;

    const ip = ispData?.ip_address || cityData?.ip_address || ispData?.traits?.ip_address || cityData?.traits?.ip_address || null;
    const isp = ispData?.isp || ispData?.organization || '';
    const org = ispData?.organization || ispData?.autonomous_system_organization || '';
    const asnNum = ispData?.autonomous_system_number ? `AS${ispData.autonomous_system_number}` : '';
    const country = cityData?.country?.names?.en || cityData?.country_name || '';
    const countryCode = cityData?.country?.iso_code || cityData?.country_code || '';
    const city = cityData?.city?.names?.en || cityData?.city_name || '';

    if (!ip && !isp && !country) return null;

    const heur = heuristicClassify(isp, org, ispData?.autonomous_system_organization || '');

    return {
      provider: 'Whoer.net',
      ip,
      country,
      countryCode,
      city,
      isp: isp || org || '',
      org: org || isp || '',
      asn: asnNum,
      isHosting: heur.type === 'DC' ? true : heur.type === 'ISP' ? false : null,
      isMobile: /mobile|cellular|wireless|telkomsel|indosat|xl axiata|smartfren|t-mobile|verizon wireless/i.test(`${isp} ${org}`),
      isProxy: null,
      companyType: heur.type === 'DC' ? 'hosting' : heur.type === 'ISP' ? 'isp' : null,
    };
  } catch {
    return null;
  }
}

/**
 * Query ipapi.is (High accuracy free ISP vs Datacenter classifier)
 * Provides explicit is_datacenter, is_proxy, is_vpn, is_mobile, company.type, asn.type
 */
async function queryIpApiIs(ip, timeoutMs = 6000) {
  try {
    const res = await axios.get(`https://api.ipapi.is/?q=${encodeURIComponent(ip)}`, {
      timeout: timeoutMs,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    const d = res.data;
    if (!d || d.error) return null;

    const companyType = (d.company?.type || '').toLowerCase(); // 'isp' | 'hosting' | 'business' | 'education' | 'government'
    const asnType = (d.asn?.type || '').toLowerCase();
    const isDc = Boolean(d.is_datacenter) || companyType === 'hosting' || asnType === 'hosting';
    const isIsp = !isDc && (companyType === 'isp' || asnType === 'isp' || Boolean(d.is_mobile));

    return {
      provider: 'ipapi.is',
      ip: d.ip || ip,
      country: d.location?.country || '',
      countryCode: d.location?.country_code || '',
      city: d.location?.city || '',
      isp: d.company?.name || d.asn?.org || d.asn?.descr || '',
      org: d.asn?.org || d.company?.name || '',
      asn: d.asn?.asn ? `AS${d.asn.asn}` : '',
      isHosting: isDc ? true : isIsp ? false : null,
      isMobile: Boolean(d.is_mobile),
      isProxy: Boolean(d.is_proxy || d.is_vpn || d.is_tor),
      companyType: companyType || asnType || null,
    };
  } catch {
    return null;
  }
}

/**
 * Query ip-api.com (Fast, dedicated hosting / proxy / mobile boolean fields)
 */
async function queryIpApiCom(ip, timeoutMs = 6000) {
  try {
    const fields = 'status,message,country,countryCode,regionName,city,isp,org,as,asname,hosting,proxy,mobile,query';
    const res = await axios.get(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=${fields}`, {
      timeout: timeoutMs,
      headers: { 'User-Agent': USER_AGENT },
    });
    const d = res.data;
    if (!d || d.status !== 'success') return null;

    const asnMatch = String(d.as || '').match(/^(AS\d+)/i);
    return {
      provider: 'ip-api.com',
      ip: d.query || ip,
      country: d.country || '',
      countryCode: d.countryCode || '',
      city: d.city || '',
      isp: d.isp || d.org || '',
      org: d.org || d.isp || '',
      asn: asnMatch ? asnMatch[1].toUpperCase() : '',
      isHosting: typeof d.hosting === 'boolean' ? d.hosting : null,
      isMobile: Boolean(d.mobile),
      isProxy: Boolean(d.proxy),
      companyType: d.hosting ? 'hosting' : 'isp',
    };
  } catch {
    return null;
  }
}

/**
 * Query ipwho.is (Fallback geo + connection metadata)
 */
async function queryIpWhoIs(ip, timeoutMs = 6000) {
  try {
    const res = await axios.get(`https://ipwho.is/${encodeURIComponent(ip)}`, {
      timeout: timeoutMs,
      headers: { 'User-Agent': USER_AGENT },
    });
    const d = res.data;
    if (!d || d.success === false) return null;

    const isp = d.connection?.isp || d.connection?.org || '';
    const org = d.connection?.org || isp;
    const heur = heuristicClassify(isp, org, d.connection?.domain || '');

    return {
      provider: 'ipwho.is',
      ip: d.ip || ip,
      country: d.country || '',
      countryCode: d.country_code || '',
      city: d.city || '',
      isp,
      org,
      asn: d.connection?.asn ? `AS${d.connection.asn}` : '',
      isHosting: heur.type === 'DC' ? true : heur.type === 'ISP' ? false : null,
      isMobile: false,
      isProxy: null,
      companyType: heur.type === 'DC' ? 'hosting' : heur.type === 'ISP' ? 'isp' : null,
    };
  } catch {
    return null;
  }
}

/**
 * Merge signals from one or more providers into a final ISP vs DC classification.
 */
function synthesizeResult(ip, results, whoerData = null) {
  const valid = results.filter(Boolean);
  if (whoerData) {
    valid.unshift(whoerData);
  }

  // Extract best metadata (prefer Whoer -> ipapi.is -> ip-api.com -> ipwho.is)
  const firstWith = (field) => {
    for (const r of valid) {
      const val = typeof r[field] === 'string' ? r[field].trim() : r[field];
      if (val && val !== 'Unknown') return val;
    }
    return '';
  };

  const country = firstWith('country') || 'Unknown';
  const countryCode = firstWith('countryCode') || 'XX';
  const city = firstWith('city') || '';
  const org = firstWith('org') || '';
  const isp = firstWith('isp') || org || 'Unknown';
  const asn = firstWith('asn') || '';

  let dcVotes = 0;
  let ispVotes = 0;
  let isMobile = false;
  let isProxy = false;
  const sources = [];

  for (const r of valid) {
    if (!sources.includes(r.provider)) sources.push(r.provider);
    if (r.isMobile) isMobile = true;
    if (r.isProxy) isProxy = true;

    // Weight ipapi.is and ip-api.com hosting booleans strongly
    const weight = r.provider === 'ipapi.is' ? 2 : r.provider === 'ip-api.com' ? 1.5 : 1;
    if (r.isHosting === true) dcVotes += weight;
    else if (r.isHosting === false) ispVotes += weight;
  }

  // Heuristic tie-breaker / corroborator
  const heur = heuristicClassify(isp, org, asn);
  if (heur.type === 'DC') dcVotes += 1.2;
  else if (heur.type === 'ISP') ispVotes += 1.0;

  let type = 'ISP';
  if (dcVotes > ispVotes) {
    type = 'DC';
  } else if (ispVotes > dcVotes) {
    type = 'ISP';
  } else {
    // Default fallback if ambiguous: hosting keywords already checked, so default to ISP unless org looks like cloud
    type = dcVotes > 0 ? 'DC' : 'ISP';
  }

  let subType = 'Residential ISP';
  if (type === 'DC') {
    subType = isProxy ? 'Datacenter / Proxy' : 'Datacenter / Hosting';
  } else if (isMobile) {
    subType = 'Mobile ISP';
  } else {
    const businessCheck = valid.some((r) => r.companyType === 'business' || r.companyType === 'education');
    subType = businessCheck ? 'ISP / Business' : 'Residential ISP';
  }

  const totalVotes = dcVotes + ispVotes;
  const margin = Math.abs(dcVotes - ispVotes);
  const confidence = totalVotes >= 2.5 && margin >= 1.5 ? 'High' : 'Medium';

  return {
    ip,
    country,
    countryCode: countryCode.toUpperCase(),
    city,
    isp,
    org,
    asn,
    type,
    subType,
    isHosting: type === 'DC',
    isMobile,
    isProxy,
    confidence,
    source: sources.length > 0 ? sources.join(' + ') : 'Heuristic',
  };
}

/**
 * Classify an IP address as ISP or DC using the selected engine.
 * @param {string} ip
 * @param {object} options { engine: 'consensus' | 'whoer' | 'ipapi_is' | 'ip_api', whoerData?: object }
 */
async function classifyIp(ip, options = {}) {
  const { engine = 'consensus', whoerData = null } = options;
  const cacheKey = `${engine}:${ip}`;
  const cached = ipCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const collected = [];

  if (engine === 'whoer') {
    // Whoer.net priority; supplement with ipapi.is if Whoer didn't return hosting certainty
    if (whoerData && whoerData.isHosting !== null && whoerData.country) {
      const result = synthesizeResult(ip, [], whoerData);
      ipCache.set(cacheKey, { data: result, expiresAt: Date.now() + CACHE_TTL_MS });
      return result;
    }
    const [ipApiIsRes, ipApiComRes] = await Promise.all([
      queryIpApiIs(ip),
      queryIpApiCom(ip),
    ]);
    if (ipApiIsRes) collected.push(ipApiIsRes);
    if (ipApiComRes) collected.push(ipApiComRes);
    if (!collected.length && !whoerData) {
      const fallback = await queryIpWhoIs(ip);
      if (fallback) collected.push(fallback);
    }
  } else if (engine === 'ipapi_is') {
    const res = await queryIpApiIs(ip);
    if (res) collected.push(res);
    else {
      const fb = await queryIpApiCom(ip);
      if (fb) collected.push(fb);
    }
  } else if (engine === 'ip_api') {
    const res = await queryIpApiCom(ip);
    if (res) collected.push(res);
    else {
      const fb = await queryIpApiIs(ip);
      if (fb) collected.push(fb);
    }
  } else {
    // 'consensus' (Recommended): combine Whoer (if obtained via proxy) + ipapi.is + ip-api.com
    const [ipApiIsRes, ipApiComRes] = await Promise.all([
      queryIpApiIs(ip),
      queryIpApiCom(ip),
    ]);
    if (ipApiIsRes) collected.push(ipApiIsRes);
    if (ipApiComRes) collected.push(ipApiComRes);

    if (collected.length === 0) {
      const fallback = await queryIpWhoIs(ip);
      if (fallback) collected.push(fallback);
    }
  }

  const result = synthesizeResult(ip, collected, whoerData);
  ipCache.set(cacheKey, { data: result, expiresAt: Date.now() + CACHE_TTL_MS });
  return result;
}

/**
 * Get the current machine's own public IP and classify it (for quick testing).
 */
async function checkSelfIp(engine = 'consensus') {
  const start = Date.now();
  let whoerData = null;
  let ip = null;

  if (engine === 'whoer' || engine === 'consensus') {
    whoerData = await queryWhoer(null, 5000);
    if (whoerData?.ip) ip = whoerData.ip;
  }

  if (!ip) {
    try {
      const res = await axios.get('https://api.ipify.org?format=json', { timeout: 5000 });
      ip = res.data?.ip;
    } catch {
      const res2 = await axios.get('http://ip-api.com/json/?fields=query', { timeout: 5000 });
      ip = res2.data?.query;
    }
  }

  const ms = Date.now() - start;
  if (!ip) throw new Error('Gagal mendapatkan IP publik.');

  const info = await classifyIp(ip, { engine, whoerData });
  return {
    raw: ip,
    mode: 'direct_ip',
    protocol: 'direct',
    status: 'LIVE',
    ms,
    ...info,
  };
}

function clearCache() {
  ipCache.clear();
}

module.exports = {
  classifyIp,
  queryWhoer,
  checkSelfIp,
  clearCache,
};
