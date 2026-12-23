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

const PURE_DATE_OR_TIME_RE =
  /^(?:(?:20\d{2}\s*[/.\-年]\s*)?\d{1,2}\s*[/.\-月]\s*\d{1,2}\s*日?(?:\s*[（(][一二三四五六日天週周MonTueWedThuFriSatSun\s]+[）)])?|\d{1,2}\s*[:：]\s*\d{2})$/i;

const GENERIC_DEST_RE = /^(?:共同出遊|未分類|未分類地區|待分類地區|歐洲|亞洲|美洲|大洋洲|)$/;
const COUNTRY_LEVEL_DEST_RE = /^(?:台灣|臺灣|taiwan|日本|japan|西班牙|spain|韓國|korea|法國|france|義大利|意大利|italy|瑞士|switzerland|德國|germany|英國|united kingdom|奧地利|austria|捷克|czech|荷蘭|netherlands|比利時|belgium|葡萄牙|portugal|希臘|greece|克羅埃西亞|croatia|挪威|norway|瑞典|sweden|芬蘭|finland|冰島|iceland|土耳其|turkey|泰國|thailand|越南|vietnam|印尼|indonesia|馬來西亞|malaysia|菲律賓|philippines|澳洲|australia|紐西蘭|new zealand|美國|usa|united states|加拿大|canada)$/i;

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

const DESTINATION_ANCHORS = [
  [/巴塞隆納|barcelona/i, { lat: 41.3874, lng: 2.1686, maxKm: 300 }],
  [/馬德里|madrid/i, { lat: 40.4168, lng: -3.7038, maxKm: 300 }],
  [/聖地牙哥|santiago de compostela|朝聖之路/i, { lat: 42.8805, lng: -8.5457, maxKm: 350 }],
  [/西班牙|spain|españa/i, { lat: 40.4168, lng: -3.7038, maxKm: 1500 }],
  [/台北|臺北|新北|基隆|taipei/i, { lat: 25.033, lng: 121.5654, maxKm: 120 }],
  [/桃園|taoyuan/i, { lat: 24.9936, lng: 121.301, maxKm: 120 }],
  [/台中|臺中|taichung/i, { lat: 24.1477, lng: 120.6736, maxKm: 150 }],
  [/台南|臺南|tainan/i, { lat: 22.9997, lng: 120.227, maxKm: 150 }],
  [/高雄|kaohsiung/i, { lat: 22.6273, lng: 120.3014, maxKm: 150 }],
  [/花蓮|hualien/i, { lat: 23.9872, lng: 121.6016, maxKm: 180 }],
  [/台東|臺東|taitung/i, { lat: 22.7583, lng: 121.1444, maxKm: 180 }],
  [/宜蘭|yilan/i, { lat: 24.757, lng: 121.753, maxKm: 120 }],
  [/南投|nantou/i, { lat: 23.9157, lng: 120.9876, maxKm: 150 }],
  [/台灣|臺灣|taiwan/i, { lat: 23.6978, lng: 120.9605, maxKm: 350 }],
  [/京都|kyoto/i, { lat: 35.0116, lng: 135.7681, maxKm: 180 }],
  [/東京|tokyo/i, { lat: 35.6762, lng: 139.6503, maxKm: 180 }],
  [/大阪|osaka/i, { lat: 34.6937, lng: 135.5023, maxKm: 180 }],
  [/北海道|hokkaido/i, { lat: 43.0618, lng: 141.3545, maxKm: 500 }],
  [/沖繩|okinawa/i, { lat: 26.2124, lng: 127.6809, maxKm: 350 }],
  [/九州|福岡|fukuoka|熊本/i, { lat: 33.2, lng: 130.6, maxKm: 350 }],
  [/日本|japan/i, { lat: 36.2048, lng: 138.2529, maxKm: 1600 }],
  [/首爾|韓國|seoul|korea/i, { lat: 37.5665, lng: 126.978, maxKm: 500 }],
  [/法國|巴黎|france|paris/i, { lat: 46.6034, lng: 2.2137, maxKm: 1200 }],
  [/義大利|意大利|羅馬|italy/i, { lat: 42.5, lng: 12.57, maxKm: 1200 }],
  [/瑞士|switzerland/i, { lat: 46.8182, lng: 8.2275, maxKm: 450 }],
  [/德國|germany/i, { lat: 51.1657, lng: 10.4515, maxKm: 1000 }],
  [/葡萄牙|portugal/i, { lat: 39.4, lng: -8.22, maxKm: 800 }],
  [/英國|london|united kingdom/i, { lat: 54.0, lng: -2.5, maxKm: 1000 }],
  [/土耳其|turkey/i, { lat: 39.0, lng: 35.0, maxKm: 1400 }],
  [/泰國|thailand|曼谷/i, { lat: 15.87, lng: 100.99, maxKm: 1200 }],
  [/越南|vietnam/i, { lat: 16.0, lng: 106.5, maxKm: 1300 }],
];

// Iconic zh-Hant names whose OSM/international index entry uses local/English spelling
const KNOWN_PLACE_ALIASES = [
  [/奎爾公園/, 'Park Güell', 'es'],
  [/聖家堂/, 'Sagrada Família', 'es'],
  [/巴特婁之家|巴特略之家/, 'Casa Batlló', 'es'],
  [/米拉之家/, 'Casa Milà', 'es'],
  [/蒙賽拉特山|蒙特塞拉特/, 'Montserrat', 'es'],
  [/菲尼斯特雷|菲斯特雷/, 'Fisterra', 'es'],
  [/蘭布拉大道/, 'La Rambla Barcelona', 'es'],
  [/聖地牙哥大教堂/, 'Santiago de Compostela Cathedral', 'es'],
  [/聖地牙哥/, 'Santiago de Compostela', 'es'],
  [/阿爾罕布拉宮/, 'Alhambra Granada', 'es'],
  [/新天鵝堡/, 'Neuschwanstein Castle', 'de'],
  [/少女峰/, 'Jungfraujoch', 'ch'],
  [/聖托里尼/, 'Santorini', 'gr'],
  [/巴塞隆納/, 'Barcelona', 'es'],
  [/馬德里/, 'Madrid', 'es'],
  [/塞維亞/, 'Seville', 'es'],
  [/格拉納達/, 'Granada', 'es'],
];

const NOISE_PARENS_RE =
  /[（(][^）)]*(?:或同級|步程|車程|航程|約\s*\d|含早|含晚|含門票|世界盡頭|入內參觀|下車拍照|外觀|遠眺|途經|必去|推薦|不含|自理)[^）)]*[）)]/gi;

const LEADING_VERB_RE =
  /^(?:專車前往|搭車前往|步行前往|搭乘[^前往]{1,10}前往|前往|抵達|參觀|造訪|暢遊|漫遊|巡禮|探索|體驗|外觀|入內參觀|下車拍照)\s*/;

const TRAILING_NOISE_RE =
  /\s*(?:全日市區觀光|全日觀光|市區觀光|市區遊覽|半日遊|一日遊|二日遊|深度遊|慢活遊|自由散策|自由活動|散策|散步|漫步|逛街|巡禮|朝聖之旅|朝聖|之旅|行程|必去|必吃|必買|打卡|看日出|看夕陽|賞櫻|賞楓|入內參觀|下車拍照|外觀)$/;

function stripBrochureNoise(raw) {
  let s = String(raw || '')
    .replace(/【[^】]*】|\[[^\]]*\]|《[^》]*》/g, ' ')
    .replace(/^(?:20\d{2}\s*[/.\-年]\s*)?\d{1,2}\s*[/.\-月]\s*\d{1,2}\s*日?(?:\s*[（(][一二三四五六日天週周MonTueWedThuFriSatSun\s]+[）)])?\s*[:：\-–—•]?\s*/i, '')
    .replace(/^[^:：]{1,20}[DＤ]\d+\s*[:：]\s*/i, '')
    .replace(NOISE_PARENS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip up to 2 stacked leading verbs / trailing brochure suffixes
  for (let i = 0; i < 2; i += 1) {
    s = s.replace(LEADING_VERB_RE, '').replace(TRAILING_NOISE_RE, '').trim();
  }
  return s.replace(/^[\s:：、，,・•/-]+|[\s:：、，,・•/-]+$/g, '').trim();
}

function cleanPlaceLabel(rawTitle) {
  return stripBrochureNoise(rawTitle);
}

function stripApostrophes(text) {
  return String(text || '').replace(/['’`]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isGeocodableStop(stop) {
  const raw = String(stop?.title || '').trim();
  if (!raw || PURE_DATE_OR_TIME_RE.test(raw)) return false;
  if (NON_GEOCODABLE_STOP_RE.test(raw)) return false;
  const cleaned = cleanPlaceLabel(raw);
  if (cleaned.length < 2 || PURE_DATE_OR_TIME_RE.test(cleaned)) return false;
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

export function getDestinationAnchor(destination) {
  const d = String(destination || '').trim();
  if (!d || GENERIC_DEST_RE.test(d)) return null;
  for (const [re, anchor] of DESTINATION_ANCHORS) {
    if (re.test(d)) return anchor;
  }
  return null;
}

export function findContextPlaceForStop(stops, stopIndex) {
  if (!Array.isArray(stops)) return '';
  for (let i = Math.min(stopIndex - 1, stops.length - 1); i >= 0; i -= 1) {
    const candidate = stops[i];
    if (!candidate || candidate.category === 'stay' || !isGeocodableStop(candidate)) continue;
    const stripped = cleanPlaceLabel(candidate.title)
      .replace(/[（(][^）)]*[）)]/g, '')
      .trim();
    const primary = stripped.split(/[\/／]/)[0].trim();
    if (primary.length >= 2) return primary;
  }
  return '';
}

function findAliasForText(text, countryCode) {
  const s = String(text || '').trim();
  if (!s) return '';
  for (const [re, alias, cc] of KNOWN_PLACE_ALIASES) {
    if (cc && countryCode && cc !== countryCode) continue;
    if (re.test(s)) return alias;
  }
  return '';
}

export function buildGeocodeQueries(stop, options = {}) {
  const cleanTitle = cleanPlaceLabel(stop?.title || '');
  const rawDest = String(stop?.destination || '').trim();
  const tripDest = String(options.tripDestination || '').trim();
  const dest = (!GENERIC_DEST_RE.test(rawDest) ? rawDest : (!GENERIC_DEST_RE.test(tripDest) ? tripDest : ''));
  const countryInfo = getCountryHintForDestination(dest);
  const anchor = getDestinationAnchor(dest);
  const contextPlace = cleanPlaceLabel(options.contextPlace || '');
  const isCityDest = Boolean(dest) && !COUNTRY_LEVEL_DEST_RE.test(dest);

  const candidates = [];
  const add = (raw) => {
    const q = String(raw || '').replace(/\s+/g, ' ').trim();
    if (q.length < 2 || PURE_DATE_OR_TIME_RE.test(q)) return;
    if (!candidates.some((x) => x.toLowerCase() === q.toLowerCase())) {
      candidates.push(q);
    }
  };

  const addr = String(stop?.address || '').trim();
  if (addr && !/豪華客機|溫暖的家|機上/.test(addr)) {
    add(addr);
  }

  // Extract parenthetical alternate name (e.g. "蒙賽拉特山(Montserrat)" or "巴塞隆納(聖家堂)")
  const parenMatch = cleanTitle.match(/^([^（(]+?)\s*[（(]\s*([^）)]+)\s*[）)]\s*$/);
  if (parenMatch) {
    const main = cleanPlaceLabel(parenMatch[1]);
    const paren = cleanPlaceLabel(parenMatch[2]);
    const parenAlias = findAliasForText(paren, countryInfo.countryCode);
    const mainAlias = findAliasForText(main, countryInfo.countryCode);
    const parenIsLatin = /[A-Za-z]{3,}/.test(paren) && !/[\u4e00-\u9fff]/.test(paren);

    if (parenAlias) add(parenAlias);
    if (parenIsLatin) {
      add(stripApostrophes(paren));
      if (mainAlias) add(mainAlias);
      add(main);
    } else {
      add(paren);
      if (mainAlias) add(mainAlias);
      if (paren && main) add(`${paren} ${main}`);
      add(main);
    }
  } else {
    const directAlias = findAliasForText(cleanTitle, countryInfo.countryCode);
    if (directAlias) {
      add(directAlias);
    }

    // Handle compound hotel/venue names such as "Parador de Santiago - Hostal dos Reis Catolicos"
    if (/\s+[-–—]\s+/.test(cleanTitle)) {
      const halves = cleanTitle.split(/\s+[-–—]\s+/).map((h) => h.trim()).filter((h) => h.length >= 2);
      halves.forEach((h) => add(stripApostrophes(h)));
    }

    // Handle slash alternatives such as "巴塞隆納/馬德里"
    const primary = cleanTitle.includes('/') || cleanTitle.includes('／')
      ? cleanTitle.split(/[\/／]/)[0].trim()
      : cleanTitle;
    const primaryNoApos = stripApostrophes(primary);
    const primaryAlias = findAliasForText(primary, countryInfo.countryCode);
    if (primaryAlias) add(primaryAlias);

    if (stop?.category === 'stay' && contextPlace) {
      const ctxClean = stripApostrophes(findAliasForText(contextPlace, countryInfo.countryCode) || contextPlace);
      add(`${primaryNoApos} ${ctxClean}`);
      add(primaryNoApos);
      const withoutPrefix = primaryNoApos.replace(/^(?:Hotel|Hostal|Pension|Pensión|Albergue|Complexo)\s+/i, '').trim();
      if (withoutPrefix && withoutPrefix !== primaryNoApos && withoutPrefix.length >= 3) {
        add(`${withoutPrefix} ${ctxClean}`);
      }
    } else if (isCityDest && !primaryNoApos.toLowerCase().includes(dest.toLowerCase())) {
      add(`${primaryNoApos} ${dest}`);
      add(primaryNoApos);
    } else {
      add(primaryNoApos);
    }

    if (primaryNoApos !== primary) {
      add(primary);
    }
  }

  return {
    queries: candidates.slice(0, 4),
    countryCode: countryInfo.countryCode,
    anchor,
    cleanName: cleanTitle,
  };
}

export async function searchPhotonPlaces(
  query,
  { countryCode = '', biasLat = null, biasLon = null, limit = 5, fetchImpl = fetch } = {},
) {
  const q = String(query || '').trim();
  if (!q) return [];
  const params = new URLSearchParams({ q, limit: String(limit) });
  if (Number.isFinite(Number(biasLat)) && Number.isFinite(Number(biasLon))) {
    params.set('lat', String(Number(biasLat).toFixed(4)));
    params.set('lon', String(Number(biasLon).toFixed(4)));
  }

  const resp = await fetchImpl(`https://photon.komoot.io/api/?${params.toString()}`);
  if (!resp || !resp.ok) {
    throw new Error(`Photon HTTP ${resp?.status || 0}`);
  }
  const data = await resp.json();
  const features = Array.isArray(data?.features) ? data.features : [];
  const ccFilter = String(countryCode || '').trim().toLowerCase();

  return features
    .map((f) => {
      const coords = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
      const lng = Number(coords[0]);
      const lat = Number(coords[1]);
      const props = f?.properties || {};
      const featCc = String(props.countrycode || '').trim().toLowerCase();
      if (ccFilter && featCc && featCc !== ccFilter) return null;
      const name = String(props.name || props.street || props.city || '').trim().slice(0, 120);
      const addrParts = [props.name, props.street, props.district, props.city || props.county, props.state, props.country]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      const address = [...new Set(addrParts)].join(', ').slice(0, 200);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !name) return null;
      return { name, address: address || name, lat, lng, source: 'photon' };
    })
    .filter(Boolean);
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
      source: 'nominatim',
    }))
    .filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng));
}

export async function searchWikipediaGeo(query, { anchor = null, limit = 5, fetchImpl = fetch } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const isCjk = /[\u4e00-\u9fff]/.test(q);
  const host = isCjk ? 'zh.wikipedia.org' : 'en.wikipedia.org';
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: q,
    gsrlimit: String(limit),
    prop: 'coordinates|description',
    format: 'json',
    origin: '*',
  });

  const resp = await fetchImpl(`https://${host}/w/api.php?${params.toString()}`);
  if (!resp || !resp.ok) {
    throw new Error(`Wiki HTTP ${resp?.status || 0}`);
  }
  const data = await resp.json();
  const pagesObj = data?.query?.pages;
  if (!pagesObj || typeof pagesObj !== 'object') return [];

  const pages = Object.values(pagesObj).sort((a, b) => (Number(a?.index) || 999) - (Number(b?.index) || 999));
  const out = [];
  for (const page of pages) {
    const coord = Array.isArray(page?.coordinates) ? page.coordinates[0] : null;
    const lat = Number(coord?.lat);
    const lng = Number(coord?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (anchor && Number.isFinite(anchor.lat) && Number.isFinite(anchor.lng) && Number.isFinite(anchor.maxKm)) {
      if (haversineKm({ lat, lng }, { lat: anchor.lat, lng: anchor.lng }) > anchor.maxKm) {
        continue;
      }
    }
    const name = String(page?.title || q).slice(0, 120);
    const desc = String(page?.description || '').trim();
    out.push({
      name,
      address: (desc ? `${name}（${desc}）` : `${name}（維基百科座標）`).slice(0, 200),
      lat,
      lng,
      source: 'wikipedia',
    });
  }
  return out;
}

export async function searchPlacesCombined(
  query,
  { countryCode = '', biasLat = null, biasLon = null, anchor = null, limit = 6, fetchImpl = fetch } = {},
) {
  const q = String(query || '').trim();
  if (!q) return [];
  const merged = [];
  const isDup = (item) => merged.some(
    (m) => haversineKm({ lat: m.lat, lng: m.lng }, { lat: item.lat, lng: item.lng }) < 0.08
      || (m.name.toLowerCase() === item.name.toLowerCase() && Math.abs(m.lat - item.lat) < 0.02),
  );
  const pushAll = (list) => {
    for (const item of list || []) {
      if (merged.length >= limit) break;
      if (!isDup(item)) merged.push(item);
    }
  };

  try {
    pushAll(await searchPhotonPlaces(q, { countryCode, biasLat, biasLon, limit, fetchImpl }));
  } catch {
    // Continue to next engine
  }
  if (merged.length < limit) {
    try {
      pushAll(await searchNominatimPlaces(q, { countryCode, limit, fetchImpl }));
    } catch {
      // Continue to Wikipedia fallback
    }
  }
  if (merged.length < 3 || /[\u4e00-\u9fff]/.test(q)) {
    try {
      pushAll(await searchWikipediaGeo(q, { anchor, limit: 4, fetchImpl }));
    } catch {
      // Ignore transient error
    }
  }
  return merged.slice(0, limit);
}

const geocodeCache = new Map();
let lastPhotonNetMs = 0;
let lastNominatimNetMs = 0;

export function clearGeocodeCacheForTests() {
  geocodeCache.clear();
  lastPhotonNetMs = 0;
  lastNominatimNetMs = 0;
}

async function paceRequest(lastMs, delayMs) {
  if (delayMs <= 0) return Date.now();
  const waitMs = delayMs - (Date.now() - lastMs);
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return Date.now();
}

export async function geocodeStopByName(stop, options = {}) {
  const {
    tripDestination = '',
    contextPlace = '',
    biasLat = null,
    biasLon = null,
    force = false,
    minDelayMs = 200,
    nominatimDelayMs = 1050,
    fetchImpl = fetch,
    _skipTownFallback = false,
  } = options;

  if (!force && !isGeocodableStop(stop)) {
    return { ok: false, skipped: true, lat: 0, lng: 0, address: '' };
  }

  const { queries, countryCode, anchor } = buildGeocodeQueries(stop, { tripDestination, contextPlace });
  const effectiveBiasLat = Number.isFinite(Number(biasLat)) ? Number(biasLat) : (anchor?.lat ?? null);
  const effectiveBiasLon = Number.isFinite(Number(biasLon)) ? Number(biasLon) : (anchor?.lng ?? null);

  const checkCache = (engine, q) => {
    const key = `${engine}:${countryCode}:${q.toLowerCase()}`;
    return geocodeCache.has(key) ? { hit: true, val: geocodeCache.get(key), key } : { hit: false, val: null, key };
  };

  // Pass 1: Photon (fast fuzzy OSM Elasticsearch)
  for (const q of queries) {
    const c = checkCache('photon', q);
    if (c.hit) {
      if (c.val) return { ok: true, ...c.val, matchedQuery: q, engine: 'photon', fromCache: true };
      continue;
    }
    lastPhotonNetMs = await paceRequest(lastPhotonNetMs, minDelayMs);
    try {
      const hits = await searchPhotonPlaces(q, {
        countryCode,
        biasLat: effectiveBiasLat,
        biasLon: effectiveBiasLon,
        limit: 3,
        fetchImpl,
      });
      if (hits.length > 0) {
        const hit = { lat: hits[0].lat, lng: hits[0].lng, address: hits[0].address };
        geocodeCache.set(c.key, hit);
        return { ok: true, ...hit, matchedQuery: q, engine: 'photon', fromCache: false };
      }
      geocodeCache.set(c.key, null);
    } catch {
      // Transient error: skip without poisoning cache
    }
  }

  // Pass 2: Nominatim (structured OSM search on top 2 clean queries)
  for (const q of queries.slice(0, 2)) {
    const c = checkCache('nominatim', q);
    if (c.hit) {
      if (c.val) return { ok: true, ...c.val, matchedQuery: q, engine: 'nominatim', fromCache: true };
      continue;
    }
    lastNominatimNetMs = await paceRequest(lastNominatimNetMs, nominatimDelayMs);
    try {
      const hits = await searchNominatimPlaces(q, { countryCode, limit: 3, fetchImpl });
      if (hits.length > 0) {
        const hit = { lat: hits[0].lat, lng: hits[0].lng, address: hits[0].address };
        geocodeCache.set(c.key, hit);
        return { ok: true, ...hit, matchedQuery: q, engine: 'nominatim', fromCache: false };
      }
      geocodeCache.set(c.key, null);
    } catch {
      // Transient error
    }
  }

  // Pass 3: Wikipedia GeoSearch (multilingual landmarks with anchor distance guard)
  for (const q of queries.slice(0, 2)) {
    const c = checkCache('wiki', q);
    if (c.hit) {
      if (c.val) return { ok: true, ...c.val, matchedQuery: q, engine: 'wikipedia', fromCache: true };
      continue;
    }
    try {
      const hits = await searchWikipediaGeo(q, { anchor, limit: 5, fetchImpl });
      if (hits.length > 0) {
        const hit = { lat: hits[0].lat, lng: hits[0].lng, address: hits[0].address };
        geocodeCache.set(c.key, hit);
        return { ok: true, ...hit, matchedQuery: q, engine: 'wikipedia', fromCache: false };
      }
      geocodeCache.set(c.key, null);
    } catch {
      // Transient error
    }
  }

  // Pass 4: Rural hotel fallback to same-day town coordinates
  if (!_skipTownFallback && stop?.category === 'stay' && contextPlace) {
    const townRes = await geocodeStopByName(
      { title: contextPlace, destination: stop.destination || '', category: 'sight' },
      {
        tripDestination,
        biasLat: effectiveBiasLat,
        biasLon: effectiveBiasLon,
        minDelayMs,
        nominatimDelayMs,
        fetchImpl,
        _skipTownFallback: true,
      },
    );
    if (townRes.ok) {
      return {
        ...townRes,
        address: `${townRes.address}（依所在城鎮定位）`,
      };
    }
  }

  return { ok: false, skipped: false, lat: 0, lng: 0, address: '' };
}
