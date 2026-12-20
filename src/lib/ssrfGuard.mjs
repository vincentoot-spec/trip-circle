import net from 'node:net';
import dns from 'node:dns/promises';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'ip6-localhost',
  'ip6-loopback',
]);

/**
 * Checks whether an IPv4 or IPv6 literal belongs to a private, loopback,
 * link-local, CGNAT, multicast, or unspecified address block.
 */
export function isBlockedIpAddress(rawIp) {
  if (typeof rawIp !== 'string') return true;
  const cleaned = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const version = net.isIP(cleaned);
  if (version === 0) return true;

  if (version === 4) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  // IPv6 checks
  if (cleaned === '::' || cleaned === '::1' || cleaned === '0:0:0:0:0:0:0:1' || cleaned === '0:0:0:0:0:0:0:0') {
    return true;
  }
  if (cleaned.startsWith('::ffff:')) {
    const mapped = cleaned.slice('::ffff:'.length);
    if (net.isIP(mapped) === 4) {
      return isBlockedIpAddress(mapped);
    }
    // Hex-encoded IPv4-mapped address (e.g., ::ffff:7f00:1)
    const hexParts = mapped.split(':');
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0], 16);
      const lo = Number.parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isBlockedIpAddress(ipv4);
      }
    }
    return true;
  }

  const firstHextet = Number.parseInt(cleaned.split(':')[0] || '0', 16);
  if (!Number.isFinite(firstHextet)) return true;
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique Local
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 Link Local
  if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
  return false;
}

/**
 * Validates that a user-supplied URL uses HTTP(S), avoids internal hostnames,
 * and resolves exclusively to public IP addresses.
 */
export async function validatePublicHttpUrl(rawUrl, lookupFn = dns.lookup) {
  if (typeof rawUrl !== 'string') {
    throw new Error('網址格式不正確。');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new Error('請輸入 1 到 2048 字元以內的有效網址。');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('無法解析網址格式，請確認包含 http:// 或 https://。');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('僅支援 http:// 或 https:// 網址。');
  }
  if (parsed.username || parsed.password) {
    throw new Error('不支援包含帳密資訊的網址。');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('網址缺少有效的主機名稱。');
  }
  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.local')
  ) {
    throw new Error('為保護連線安全，不允許擷取內部或本機網址。');
  }

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error('不允許擷取私有或本機 IP 位址。');
    }
    return parsed;
  }

  const records = await lookupFn(hostname, { all: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('找不到該網址對應的網路位置。');
  }
  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new Error('為保護連線安全，該網址指向受限制的內部網路位址。');
    }
  }
  return parsed;
}
