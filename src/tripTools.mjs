import { haversineKm } from './tripScheduler.mjs';

export const DAY_COLORS = [
  '#0E5A5A',
  '#D9533F',
  '#2E6DA4',
  '#8A5A2B',
  '#6B4C9A',
  '#2D7D5A',
  '#C05621',
];

export function getDayColor(dayIndex) {
  const idx = Math.max(0, Math.floor(Number(dayIndex) || 0));
  return DAY_COLORS[idx % DAY_COLORS.length];
}

export function addDaysIso(startDateIso, offsetDays = 0) {
  const m = String(startDateIso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const baseMs = Date.UTC(year, month - 1, day);
  const check = new Date(baseMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return '';
  }
  const target = new Date(baseMs + Math.round(Number(offsetDays) || 0) * 86400000);
  const y = String(target.getUTCFullYear()).padStart(4, '0');
  const mo = String(target.getUTCMonth() + 1).padStart(2, '0');
  const d = String(target.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

export function formatDurationMins(totalSeconds) {
  const sec = Number(totalSeconds);
  if (!Number.isFinite(sec) || sec <= 0) return '約 1 分鐘';
  const totalMins = Math.max(1, Math.round(sec / 60));
  if (totalMins < 60) {
    return `約 ${totalMins} 分鐘`;
  }
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins === 0 ? `約 ${hours} 小時` : `約 ${hours} 小時 ${mins} 分`;
}

function normalizeProfile(profile) {
  return profile === 'foot' ? 'foot' : 'driving';
}

function getGeoEntries(stops) {
  const out = [];
  (Array.isArray(stops) ? stops : []).forEach((stop, origIdx) => {
    if (stop && stop.hasCoords && Number.isFinite(Number(stop.lat)) && Number.isFinite(Number(stop.lng))) {
      out.push({ stop, origIdx, lat: Number(stop.lat), lng: Number(stop.lng) });
    }
  });
  return out;
}

export function computeFallbackLegs(stops, profile = 'driving') {
  const safeProfile = normalizeProfile(profile);
  const speedKmh = safeProfile === 'foot' ? 4.5 : 35;
  const geo = getGeoEntries(stops);
  let totalKm = 0;
  let totalDurationSec = 0;
  const legsByStopIndex = {};

  for (let i = 0; i < geo.length - 1; i += 1) {
    const a = geo[i];
    const b = geo[i + 1];
    const km = haversineKm({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng });
    const durationSec = (km / speedKmh) * 3600;
    totalKm += km;
    totalDurationSec += durationSec;
    legsByStopIndex[a.origIdx] = { km, durationSec, straight: true };
  }

  return {
    source: 'straight',
    profile: safeProfile,
    latLngs: null,
    totalKm,
    totalDurationSec,
    legsByStopIndex,
  };
}

const osrmCache = new Map();

function buildOsrmCacheKey(geo, profile) {
  const coordsKey = geo.map((g) => `${g.lat.toFixed(5)},${g.lng.toFixed(5)}`).join(';');
  return `${profile}:${coordsKey}`;
}

export function getCachedOsrmRoute(stops, profile = 'driving') {
  const safeProfile = normalizeProfile(profile);
  const geo = getGeoEntries(stops);
  if (geo.length < 2) return null;
  return osrmCache.get(buildOsrmCacheKey(geo, safeProfile)) || null;
}

export async function fetchOsrmRoute(stops, profile = 'driving') {
  const safeProfile = normalizeProfile(profile);
  const geo = getGeoEntries(stops);
  if (geo.length < 2) return null;

  const key = buildOsrmCacheKey(geo, safeProfile);
  if (osrmCache.has(key)) {
    return osrmCache.get(key);
  }

  const coordStr = geo.map((g) => `${g.lng.toFixed(6)},${g.lat.toFixed(6)}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/${safeProfile}/${coordStr}?overview=full&geometries=geojson`;
  try {
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const route = data?.code === 'Ok' && Array.isArray(data.routes) ? data.routes[0] : null;
    if (!route || !Array.isArray(route.geometry?.coordinates)) {
      throw new Error('OSRM 無法回傳路線');
    }

    const latLngs = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    const legsByStopIndex = {};
    const legs = Array.isArray(route.legs) ? route.legs : [];
    for (let i = 0; i < Math.min(legs.length, geo.length - 1); i += 1) {
      const leg = legs[i];
      legsByStopIndex[geo[i].origIdx] = {
        km: (Number(leg?.distance) || 0) / 1000,
        durationSec: Number(leg?.duration) || 0,
        straight: false,
      };
    }

    const result = {
      source: 'osrm',
      profile: safeProfile,
      latLngs,
      totalKm: (Number(route.distance) || 0) / 1000,
      totalDurationSec: Number(route.duration) || 0,
      legsByStopIndex,
    };
    osrmCache.set(key, result);
    return result;
  } catch {
    return computeFallbackLegs(stops, safeProfile);
  }
}

export function describeWmoWeatherCode(code) {
  const c = Number(code);
  if (c === 0) return { emoji: '☀️', label: '晴朗' };
  if (c >= 1 && c <= 3) return { emoji: '⛅', label: '多雲' };
  if (c >= 45 && c <= 48) return { emoji: '🌫️', label: '起霧' };
  if (c >= 51 && c <= 57) return { emoji: '🌦️', label: '毛毛雨' };
  if (c >= 61 && c <= 67) return { emoji: '🌧️', label: '下雨' };
  if (c >= 71 && c <= 77) return { emoji: '❄️', label: '下雪' };
  if (c >= 80 && c <= 82) return { emoji: '🌦️', label: '陣雨' };
  if (c >= 85 && c <= 86) return { emoji: '🌨️', label: '陣雪' };
  if (c >= 95 && c <= 99) return { emoji: '⛈️', label: '雷雨' };
  return { emoji: '🌤️', label: '天氣變化' };
}

const weatherCache = new Map();

function buildWeatherKey(lat, lng) {
  return `${Number(lat).toFixed(2)},${Number(lng).toFixed(2)}`;
}

export function getCachedDayWeather(lat, lng, dateIso) {
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng)) || !dateIso) return null;
  const map = weatherCache.get(buildWeatherKey(lat, lng));
  if (!map) return null;
  return map[dateIso]
    ? { status: 'ok', forecast: map[dateIso] }
    : { status: 'out_of_range' };
}

export async function fetchDayWeather(lat, lng, dateIso) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || !dateIso) {
    return { status: 'error' };
  }
  const key = buildWeatherKey(nLat, nLng);
  if (weatherCache.has(key)) {
    const cached = weatherCache.get(key);
    return cached[dateIso]
      ? { status: 'ok', forecast: cached[dateIso] }
      : { status: 'out_of_range' };
  }

  const url = `https://api.open-meteo.com/v1/forecast?latitude=${nLat.toFixed(4)}&longitude=${nLng.toFixed(4)}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=16`;
  try {
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const daily = data?.daily;
    if (!daily || !Array.isArray(daily.time)) {
      throw new Error('缺少天氣預報資料');
    }
    const map = {};
    daily.time.forEach((iso, idx) => {
      const code = daily.weather_code?.[idx];
      const desc = describeWmoWeatherCode(code);
      map[iso] = {
        code: Number(code),
        emoji: desc.emoji,
        label: desc.label,
        tMax: Number(daily.temperature_2m_max?.[idx]),
        tMin: Number(daily.temperature_2m_min?.[idx]),
        rainProb: Number(daily.precipitation_probability_max?.[idx]),
      };
    });
    weatherCache.set(key, map);
    return map[dateIso]
      ? { status: 'ok', forecast: map[dateIso] }
      : { status: 'out_of_range' };
  } catch {
    return { status: 'error' };
  }
}

function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatIcsLocalDateTime(dateObj) {
  const y = String(dateObj.getUTCFullYear()).padStart(4, '0');
  const mo = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getUTCDate()).padStart(2, '0');
  const h = String(dateObj.getUTCHours()).padStart(2, '0');
  const mi = String(dateObj.getUTCMinutes()).padStart(2, '0');
  const s = String(dateObj.getUTCSeconds()).padStart(2, '0');
  return `${y}${mo}${d}T${h}${mi}${s}`;
}

export function buildTripIcs(trip) {
  const nowUtc = `${formatIcsLocalDateTime(new Date())}Z`;
  const baseDate = addDaysIso(trip?.startDate, 0) || new Date().toISOString().slice(0, 10);
  const days = Array.isArray(trip?.days) ? trip.days : [];
  const tripId = String(trip?.id || 'trip').replace(/[^a-zA-Z0-9_-]/g, '');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//TripCircle//Travel Planner//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(trip?.title || '旅伴圈行程')}`,
  ];

  days.forEach((day, dayIdx) => {
    const dayDate = addDaysIso(baseDate, dayIdx);
    const [yy, mm, dd] = dayDate.split('-').map(Number);
    const stops = Array.isArray(day?.stops) ? day.stops : [];

    stops.forEach((stop, stopIdx) => {
      const slotMatch = String(stop?.timeSlot || '09:30').match(/^(\d{1,2}):(\d{2})$/);
      const hour = slotMatch ? Math.min(23, Math.max(0, Number(slotMatch[1]))) : 9;
      const minute = slotMatch ? Math.min(59, Math.max(0, Number(slotMatch[2]))) : 30;
      const durationMins = Math.max(15, Number(stop?.durationMins) || 90);

      const startDateObj = new Date(Date.UTC(yy, mm - 1, dd, hour, minute, 0));
      const endDateObj = new Date(startDateObj.getTime() + durationMins * 60000);

      const hasCoords = Boolean(
        stop?.hasCoords && Number.isFinite(Number(stop?.lat)) && Number.isFinite(Number(stop?.lng)),
      );
      const navQuery = hasCoords
        ? `${Number(stop.lat)},${Number(stop.lng)}`
        : stop?.address || stop?.title || '';
      const navUrl = navQuery
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(navQuery)}`
        : '';

      const descParts = [];
      if (stop?.transportNote) descParts.push(`交通叮嚀：${stop.transportNote}`);
      if (stop?.notes) descParts.push(`備註：${stop.notes}`);
      if (navUrl) descParts.push(`導航：${navUrl}`);

      const dayNum = day?.dayNumber || dayIdx + 1;
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${tripId}-d${dayNum}-s${stopIdx}@tripcircle.local`);
      lines.push(`DTSTAMP:${nowUtc}`);
      lines.push(`DTSTART:${formatIcsLocalDateTime(startDateObj)}`);
      lines.push(`DTEND:${formatIcsLocalDateTime(endDateObj)}`);
      lines.push(`SUMMARY:${escapeIcsText(`[Day ${dayNum}] ${stop?.title || '行程景點'}`)}`);
      if (stop?.address) {
        lines.push(`LOCATION:${escapeIcsText(stop.address)}`);
      }
      if (hasCoords) {
        lines.push(`GEO:${Number(stop.lat)};${Number(stop.lng)}`);
      }
      if (descParts.length > 0) {
        lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
      }
      lines.push('END:VEVENT');
    });
  });

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

const NON_GEOCODABLE_STOP_RE =
  /^(?:Day\s*\d+|第\s*\d+\s*天)|搭機出發|返抵台灣|平安回家|集合出發|搭機前往|夜宿機上|豪華客機|溫暖的家|甜蜜的家|團體行程|自由活動|全日自由|機上休息|✈/i;

const GENERIC_DEST_RE = /^(?:共同出遊|未分類|未分類地區|待分類地區|歐洲|亞洲|美洲|大洋洲|)$/;

const DESTINATION_COUNTRY_HINTS = [
  [/台灣|臺灣|taiwan|台北|臺北|新北|基隆|桃園|新竹|苗栗|台中|臺中|彰化|南投|雲林|嘉義|台南|臺南|高雄|屏東|宜蘭|花蓮|台東|臺東|澎湖|金門|馬祖/i, { countryCode: 'tw', countryEn: 'Taiwan' }],
  [/日本|japan|東京|大阪|京都|北海道|沖繩|福岡|熊本|九州|名古屋|北陸高山|輕井澤|箱根|富士山|鎌倉|日光|日本東北|廣島|四國|神戶|奈良/i, { countryCode: 'jp', countryEn: 'Japan' }],
  [/西班牙|spain|españa|巴塞隆納|馬德里|聖地牙哥|塞維亞|格拉納達|朝聖之路/i, { countryCode: 'es', countryEn: 'Spain' }],
  [/韓國|korea|首爾|釜山|濟州島|濟州/i, { countryCode: 'kr', countryEn: 'South Korea' }],
  [/法國|france|巴黎/i, { countryCode: 'fr', countryEn: 'France' }],
  [/義大利|意大利|italy|羅馬|威尼斯|佛羅倫斯|米蘭/i, { countryCode: 'it', countryEn: 'Italy' }],
  [/瑞士|switzerland|蘇黎世|琉森|少女峰|策馬特/i, { countryCode: 'ch', countryEn: 'Switzerland' }],
  [/德國|germany|慕尼黑|柏林/i, { countryCode: 'de', countryEn: 'Germany' }],
  [/英國|united kingdom|scotland|倫敦|愛丁堡/i, { countryCode: 'gb', countryEn: 'United Kingdom' }],
  [/奧地利|austria|維也納|薩爾斯堡/i, { countryCode: 'at', countryEn: 'Austria' }],
  [/捷克|czech|布拉格/i, { countryCode: 'cz', countryEn: 'Czechia' }],
  [/荷蘭|netherlands|阿姆斯特丹/i, { countryCode: 'nl', countryEn: 'Netherlands' }],
  [/比利時|belgium|布魯塞爾/i, { countryCode: 'be', countryEn: 'Belgium' }],
  [/葡萄牙|portugal|里斯本|波多/i, { countryCode: 'pt', countryEn: 'Portugal' }],
  [/希臘|greece|雅典|聖托里尼/i, { countryCode: 'gr', countryEn: 'Greece' }],
  [/克羅埃西亞|croatia|杜布羅夫尼克/i, { countryCode: 'hr', countryEn: 'Croatia' }],
  [/挪威|norway/i, { countryCode: 'no', countryEn: 'Norway' }],
  [/瑞典|sweden/i, { countryCode: 'se', countryEn: 'Sweden' }],
  [/芬蘭|finland|羅瓦涅米/i, { countryCode: 'fi', countryEn: 'Finland' }],
  [/冰島|iceland|雷克雅維克/i, { countryCode: 'is', countryEn: 'Iceland' }],
  [/土耳其|turkey|伊斯坦堡|卡帕多奇亞/i, { countryCode: 'tr', countryEn: 'Turkey' }],
  [/泰國|thailand|曼谷|清邁|普吉島/i, { countryCode: 'th', countryEn: 'Thailand' }],
  [/越南|vietnam|河內|胡志明|峴港|會安|富國島/i, { countryCode: 'vn', countryEn: 'Vietnam' }],
  [/新加坡|singapore/i, { countryCode: 'sg', countryEn: 'Singapore' }],
  [/香港|hong kong/i, { countryCode: 'hk', countryEn: 'Hong Kong' }],
  [/澳門|macau|macao/i, { countryCode: 'mo', countryEn: 'Macau' }],
  [/馬來西亞|malaysia|吉隆坡|檳城/i, { countryCode: 'my', countryEn: 'Malaysia' }],
  [/印尼|indonesia|峇里島|bali/i, { countryCode: 'id', countryEn: 'Indonesia' }],
  [/菲律賓|philippines|長灘島|宿霧/i, { countryCode: 'ph', countryEn: 'Philippines' }],
  [/澳洲|australia|雪梨|墨爾本/i, { countryCode: 'au', countryEn: 'Australia' }],
  [/紐西蘭|new zealand|奧克蘭|皇后鎮/i, { countryCode: 'nz', countryEn: 'New Zealand' }],
  [/美國|usa|united states|紐約|洛杉磯|舊金山|西雅圖|拉斯維加斯|夏威夷|阿拉斯加/i, { countryCode: 'us', countryEn: 'United States' }],
  [/加拿大|canada|溫哥華|多倫多|班夫/i, { countryCode: 'ca', countryEn: 'Canada' }],
];

function cleanPlaceLabel(rawTitle) {
  return String(rawTitle || '')
    .replace(/[（(]\s*或同級\s*[）)]/g, '')
    .replace(/[（(][^）)]*(?:步程|車程|航程|約\s*\d|含早|含晚)[^）)]*[）)]/gi, '')
    .replace(/^[\s:：、，,・•-]+|[\s:：、，,・•-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isGeocodableStop(stop) {
  const title = cleanPlaceLabel(stop?.title || '');
  if (title.length < 2) return false;
  if (NON_GEOCODABLE_STOP_RE.test(String(stop?.title || ''))) return false;
  return true;
}

export function getCountryHintForDestination(destination) {
  const d = String(destination || '').trim();
  if (!d || GENERIC_DEST_RE.test(d)) {
    return { countryCode: '', countryEn: '' };
  }
  for (const [re, hint] of DESTINATION_COUNTRY_HINTS) {
    if (re.test(d)) return hint;
  }
  return { countryCode: '', countryEn: '' };
}

export function findContextPlaceForStop(stops, stopIndex) {
  if (!Array.isArray(stops)) return '';
  for (let i = Math.min(stopIndex - 1, stops.length - 1); i >= 0; i -= 1) {
    const candidate = stops[i];
    if (!candidate || candidate.category === 'stay' || !isGeocodableStop(candidate)) continue;
    const stripped = cleanPlaceLabel(candidate.title)
      .replace(/[（(][^）)]*[）)]/g, '')
      .trim();
    if (stripped.length >= 2) return stripped;
  }
  return '';
}

export function buildGeocodeQueries(stop, options = {}) {
  const cleanTitle = cleanPlaceLabel(stop?.title || '');
  const rawDest = String(stop?.destination || '').trim();
  const tripDest = String(options.tripDestination || '').trim();
  const dest = (!GENERIC_DEST_RE.test(rawDest) ? rawDest : (!GENERIC_DEST_RE.test(tripDest) ? tripDest : ''));
  const countryInfo = getCountryHintForDestination(dest);
  const contextPlace = cleanPlaceLabel(options.contextPlace || '');
  const isLatinTitle = /[A-Za-z]{3,}/.test(cleanTitle) && !/[\u4e00-\u9fff]/.test(cleanTitle);

  const candidates = [];
  const add = (raw) => {
    const q = String(raw || '').replace(/\s+/g, ' ').trim();
    if (q.length < 2) return;
    if (!candidates.some((x) => x.toLowerCase() === q.toLowerCase())) {
      candidates.push(q);
    }
  };

  const addr = String(stop?.address || '').trim();
  if (addr && !/豪華客機|溫暖的家|機上/.test(addr)) {
    add(addr);
  }

  const parenMatch = cleanTitle.match(/^([^（(]+?)\s*[（(]\s*([^）)]+)\s*[）)]\s*$/);
  const suffix = (isLatinTitle && countryInfo.countryEn) ? countryInfo.countryEn : dest;

  if (parenMatch) {
    const main = parenMatch[1].trim();
    const paren = parenMatch[2].trim();
    const parenIsLatin = /[A-Za-z]{3,}/.test(paren) && !/[\u4e00-\u9fff]/.test(paren);
    if (parenIsLatin) {
      add(countryInfo.countryEn ? `${paren} ${countryInfo.countryEn}` : (dest ? `${paren} ${dest}` : paren));
      add(dest && !main.includes(dest) ? `${main} ${dest}` : main);
    } else {
      add(dest ? `${paren} ${main} ${dest}` : `${paren} ${main}`);
      add(dest && !main.includes(dest) ? `${main} ${dest}` : main);
    }
  } else if (stop?.category === 'stay' && contextPlace) {
    add([cleanTitle, contextPlace, suffix].filter(Boolean).join(' '));
    add(suffix && !cleanTitle.toLowerCase().includes(suffix.toLowerCase()) ? `${cleanTitle} ${suffix}` : cleanTitle);
    add(cleanTitle);
  } else {
    add(suffix && !cleanTitle.toLowerCase().includes(suffix.toLowerCase()) ? `${cleanTitle} ${suffix}` : cleanTitle);
    if (suffix) add(cleanTitle);
  }

  return {
    queries: candidates.slice(0, 3),
    countryCode: countryInfo.countryCode,
  };
}

export async function searchNominatimPlaces(query, { countryCode = '', limit = 5, fetchImpl = fetch } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const params = new URLSearchParams({
    format: 'jsonv2',
    'accept-language': 'zh-TW',
    limit: String(limit),
    q,
  });
  if (countryCode) params.set('countrycodes', countryCode);

  const resp = await fetchImpl(`https://nominatim.openstreetmap.org/search?${params.toString()}`);
  if (!resp || !resp.ok) {
    throw new Error(`HTTP ${resp?.status || 0}`);
  }
  const list = await resp.json();
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => ({
      name: String(item?.name || item?.display_name || '').split(',')[0].slice(0, 120),
      address: String(item?.display_name || '').slice(0, 200),
      lat: Number(item?.lat),
      lng: Number(item?.lon),
    }))
    .filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng));
}

const geocodeCache = new Map();
let lastNominatimNetMs = 0;

export function clearGeocodeCacheForTests() {
  geocodeCache.clear();
  lastNominatimNetMs = 0;
}

export async function geocodeStopByName(stop, options = {}) {
  const {
    tripDestination = '',
    contextPlace = '',
    force = false,
    minDelayMs = 1050,
    fetchImpl = fetch,
  } = options;

  if (!force && !isGeocodableStop(stop)) {
    return { ok: false, skipped: true, lat: 0, lng: 0, address: '' };
  }

  const { queries, countryCode } = buildGeocodeQueries(stop, { tripDestination, contextPlace });
  for (const q of queries) {
    const cacheKey = `${countryCode}:${q.toLowerCase()}`;
    if (geocodeCache.has(cacheKey)) {
      const cached = geocodeCache.get(cacheKey);
      if (cached) {
        return { ok: true, ...cached, matchedQuery: q, fromCache: true };
      }
      continue;
    }

    if (minDelayMs > 0) {
      const waitMs = minDelayMs - (Date.now() - lastNominatimNetMs);
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
    lastNominatimNetMs = Date.now();

    try {
      const hits = await searchNominatimPlaces(q, { countryCode, limit: 3, fetchImpl });
      if (hits.length > 0) {
        const hit = { lat: hits[0].lat, lng: hits[0].lng, address: hits[0].address };
        geocodeCache.set(cacheKey, hit);
        return { ok: true, ...hit, matchedQuery: q, fromCache: false };
      }
      geocodeCache.set(cacheKey, null);
    } catch {
      // Transient network error: do not poison cache with null
    }
  }

  return { ok: false, skipped: false, lat: 0, lng: 0, address: '' };
}
