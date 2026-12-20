/**
 * Shared pure-ESM security, validation, and URL parsing utilities.
 * Compatible with both browser ES modules (GitHub Pages) and Node.js 22 tests.
 */

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'ip6-localhost',
  'ip6-loopback',
]);

/**
 * Escapes HTML special characters to prevent XSS in DOM template rendering.
 */
export function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Prevents Google Sheets Formula Injection (CWE-1236) by prefixing a single quote
 * whenever text starts with =, +, -, @, tab, or carriage return.
 */
export function sanitizeSheetCell(value, maxLen = 500) {
  const str = String(value ?? '').trim().slice(0, maxLen);
  if (!str) return '';
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Restores text sanitized with sanitizeSheetCell when reading back from Sheets.
 */
export function unsanitizeSheetCell(value) {
  const str = String(value ?? '');
  if (str.length >= 2 && str[0] === "'" && /^[=+\-@\t\r]/.test(str[1])) {
    return str.slice(1);
  }
  return str;
}

/**
 * Allows only http:// or https:// URLs to prevent javascript:/data: XSS vectors.
 */
export function sanitizeHttpUrl(rawUrl, maxLen = 2000) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > maxLen) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    if (parsed.username || parsed.password) {
      return '';
    }
    const out = parsed.toString();
    return out.length <= maxLen ? out : '';
  } catch {
    return '';
  }
}

/**
 * Pure-JS IPv4/IPv6 check blocking private, loopback, link-local, CGNAT,
 * multicast, and unspecified address blocks (browser- and Node-compatible).
 */
export function isBlockedIpAddress(rawIp) {
  if (typeof rawIp !== 'string') return true;
  const cleaned = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!cleaned) return true;

  // IPv4 literal check
  const ipv4Match = cleaned.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const parts = ipv4Match.slice(1).map(Number);
    if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b, c] = parts;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 2) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }

  // IPv6 literal check
  if (cleaned.includes(':')) {
    if (
      cleaned === '::' ||
      cleaned === '::1' ||
      cleaned === '0:0:0:0:0:0:0:1' ||
      cleaned === '0:0:0:0:0:0:0:0'
    ) {
      return true;
    }
    if (cleaned.startsWith('::ffff:')) {
      const mapped = cleaned.slice('::ffff:'.length);
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(mapped)) {
        return isBlockedIpAddress(mapped);
      }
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
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8
    return false;
  }

  return true;
}

export function isBlockedHostname(hostname) {
  const clean = String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (
    BLOCKED_HOSTNAMES.has(clean) ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.internal') ||
    clean.endsWith('.local')
  ) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean) || clean.includes(':')) {
    return isBlockedIpAddress(clean);
  }
  return false;
}

function validLatLng(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Extracts real { lat, lng } coordinates directly from pasted Google Maps or
 * OpenStreetMap URLs without calling any paid API.
 */
export function extractCoordsFromMapUrl(rawUrl) {
  const safe = sanitizeHttpUrl(rawUrl);
  if (!safe) return null;

  // 1. Google Maps precise pin: !3dLAT!4dLNG
  const pinMatch = safe.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  if (pinMatch) {
    const lat = Number(pinMatch[1]);
    const lng = Number(pinMatch[2]);
    if (validLatLng(lat, lng)) return { lat, lng };
  }

  // 2. Google Maps viewport center: @LAT,LNG
  const atMatch = safe.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/);
  if (atMatch) {
    const lat = Number(atMatch[1]);
    const lng = Number(atMatch[2]);
    if (validLatLng(lat, lng)) return { lat, lng };
  }

  // 3. Query params ?q=LAT,LNG or ?ll=LAT,LNG
  try {
    const parsed = new URL(safe);
    for (const key of ['q', 'll', 'query']) {
      const val = parsed.searchParams.get(key) || '';
      const qMatch = val.trim().match(/^(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)$/);
      if (qMatch) {
        const lat = Number(qMatch[1]);
        const lng = Number(qMatch[2]);
        if (validLatLng(lat, lng)) return { lat, lng };
      }
    }
    // 4. OpenStreetMap hash: #map=zoom/LAT/LNG
    const osmMatch = parsed.hash.match(/#map=\d+\/(-?\d{1,2}\.\d+)\/(-?\d{1,3}\.\d+)/);
    if (osmMatch) {
      const lat = Number(osmMatch[1]);
      const lng = Number(osmMatch[2]);
      if (validLatLng(lat, lng)) return { lat, lng };
    }
  } catch {
    return null;
  }

  return null;
}
