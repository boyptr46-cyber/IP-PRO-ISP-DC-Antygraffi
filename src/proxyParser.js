const IPV4_REGEX = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const HOST_REGEX = /^[a-zA-Z0-9.-]+$/;

/**
 * Parse a single proxy/IP line into a normalized target object.
 * Supports:
 *   - http://user:pass@host:port
 *   - https://host:port
 *   - socks5://user:pass@host:port
 *   - socks4://host:port
 *   - host:port:user:pass
 *   - user:pass@host:port
 *   - host:port
 *   - bare IPv4 (direct IP check mode)
 */
function parseTargetLine(rawLine, defaultProtocol = 'auto') {
  const trimmed = String(rawLine || '').trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith(';')) {
    return null;
  }

  // Strip inline comments separated by whitespace + #
  const clean = trimmed.split(/\s+#/)[0].trim();
  if (!clean) return null;

  // Bare IPv4 address -> Direct IP check mode
  if (IPV4_REGEX.test(clean)) {
    return {
      raw: clean,
      mode: 'direct_ip',
      protocol: 'direct',
      host: clean,
      port: null,
      username: null,
      password: null,
    };
  }

  // Explicit protocol URL format: http://, https://, socks5://, socks4://, socks5h://
  const protoMatch = clean.match(/^(https?|socks5h?|socks4a?):\/\/(.+)$/i);
  if (protoMatch) {
    const protocol = protoMatch[1].toLowerCase().replace('socks5h', 'socks5').replace('socks4a', 'socks4');
    try {
      const parsed = new URL(`${protocol}://${protoMatch[2]}`);
      if (!parsed.hostname || !parsed.port) return null;
      return {
        raw: clean,
        mode: 'proxy',
        protocol,
        host: parsed.hostname,
        port: Number(parsed.port),
        username: parsed.username ? decodeURIComponent(parsed.username) : null,
        password: parsed.password ? decodeURIComponent(parsed.password) : null,
      };
    } catch {
      return null;
    }
  }

  // user:pass@host:port
  if (clean.includes('@')) {
    const atIdx = clean.lastIndexOf('@');
    const authPart = clean.slice(0, atIdx);
    const hostPortPart = clean.slice(atIdx + 1);
    const colonHostIdx = hostPortPart.lastIndexOf(':');
    if (colonHostIdx === -1) return null;

    const host = hostPortPart.slice(0, colonHostIdx).trim();
    const port = Number(hostPortPart.slice(colonHostIdx + 1).trim());
    if (!host || !HOST_REGEX.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
      return null;
    }

    const colonAuthIdx = authPart.indexOf(':');
    const username = colonAuthIdx === -1 ? authPart : authPart.slice(0, colonAuthIdx);
    const password = colonAuthIdx === -1 ? '' : authPart.slice(colonAuthIdx + 1);

    return {
      raw: clean,
      mode: 'proxy',
      protocol: defaultProtocol,
      host,
      port,
      username,
      password,
    };
  }

  // host:port or host:port:user:pass
  const parts = clean.split(':');
  if (parts.length === 2) {
    const [host, portStr] = parts;
    const port = Number(portStr);
    if (!host || !HOST_REGEX.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
      return null;
    }
    return {
      raw: clean,
      mode: 'proxy',
      protocol: defaultProtocol,
      host,
      port,
      username: null,
      password: null,
    };
  }

  if (parts.length >= 4) {
    const host = parts[0];
    const port = Number(parts[1]);
    const username = parts[2];
    const password = parts.slice(3).join(':');
    if (!host || !HOST_REGEX.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
      return null;
    }
    return {
      raw: clean,
      mode: 'proxy',
      protocol: defaultProtocol,
      host,
      port,
      username,
      password,
    };
  }

  return null;
}

/**
 * Parse a multiline string into deduplicated targets.
 */
function parseTargetList(text, defaultProtocol = 'auto') {
  const lines = String(text || '').split(/\r?\n/);
  const seen = new Set();
  const targets = [];

  for (const line of lines) {
    const parsed = parseTargetLine(line, defaultProtocol);
    if (!parsed) continue;
    const key = parsed.raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(parsed);
  }

  return targets;
}

/**
 * Build a proxy URL string for an agent given a parsed target and concrete protocol.
 */
function buildProxyUrl(target, protocol) {
  const auth = target.username !== null
    ? `${encodeURIComponent(target.username)}:${encodeURIComponent(target.password || '')}@`
    : '';
  return `${protocol}://${auth}${target.host}:${target.port}`;
}

module.exports = {
  parseTargetLine,
  parseTargetList,
  buildProxyUrl,
  IPV4_REGEX,
};
