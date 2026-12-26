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

const GENERIC_DEST_RE = /^(?:共同出遊|未分類|未分類地區|待分類地區|歐洲|亞洲|美洲|大洋洲|世界各地|全球|)$/;
const COUNTRY_LEVEL_DEST_RE = /^(?:台灣|臺灣|taiwan|日本|japan|西班牙|spain|韓國|korea|法國|france|義大利|意大利|italy|瑞士|switzerland|德國|germany|英國|united kingdom|奧地利|austria|捷克|czech|荷蘭|netherlands|比利時|belgium|盧森堡|luxembourg|葡萄牙|portugal|希臘|greece|克羅埃西亞|croatia|挪威|norway|瑞典|sweden|芬蘭|finland|冰島|iceland|土耳其|turkey|泰國|thailand|越南|vietnam|印尼|indonesia|馬來西亞|malaysia|菲律賓|philippines|澳洲|australia|紐西蘭|new zealand|美國|usa|united states|加拿大|canada|新加坡|singapore|香港|hong kong|澳門|macau|macao|西葡|荷比盧|荷比法|奧捷|德瑞|英法|紐澳|新馬|港澳)$/i;

const TRANSIT_EXEMPT_RE = /桃園國際機場|桃園機場|松山機場|高雄機場|小港機場|香港機場|仁川機場|成田機場|羽田機場|關西機場|轉機|Airport|\bTPE\b|\bTSA\b|\bKHH\b/i;

const TAIWAN_ORIGIN_STRIP_RE = /(?:台北|臺北|桃園|松山|高雄|小港|台灣|臺灣)(?:國際)?(?:機場)?/g;

const DESTINATION_COUNTRY_HINTS = [
  // Multi-country combos first
  [/西葡|西班牙.*葡萄牙|葡萄牙.*西班牙/i, { countryCode: 'es,pt', countryCodes: ['es', 'pt'], countryEn: 'Spain & Portugal' }],
  [/荷比盧|荷比法|荷蘭.*比利時/i, { countryCode: 'nl,be,fr,lu', countryCodes: ['nl', 'be', 'fr', 'lu'], countryEn: 'Benelux & France' }],
  [/奧捷|奧地利.*捷克|捷克.*奧地利/i, { countryCode: 'at,cz', countryCodes: ['at', 'cz'], countryEn: 'Austria & Czechia' }],
  [/德瑞|德國.*瑞士|瑞士.*德國/i, { countryCode: 'de,ch', countryCodes: ['de', 'ch'], countryEn: 'Germany & Switzerland' }],
  [/英法|英國.*法國|法國.*英國/i, { countryCode: 'gb,fr', countryCodes: ['gb', 'fr'], countryEn: 'UK & France' }],
  [/紐澳|澳洲.*紐西蘭|紐西蘭.*澳洲/i, { countryCode: 'au,nz', countryCodes: ['au', 'nz'], countryEn: 'Australia & New Zealand' }],
  [/新馬|新加坡.*馬來西亞|馬來西亞.*新加坡/i, { countryCode: 'sg,my', countryCodes: ['sg', 'my'], countryEn: 'Singapore & Malaysia' }],
  [/港澳|香港.*澳門|澳門.*香港/i, { countryCode: 'hk,mo', countryCodes: ['hk', 'mo'], countryEn: 'Hong Kong & Macau' }],

  // Single countries + counties/cities/scenic townships
  [/台灣|臺灣|taiwan|台北|臺北|新北|基隆|桃園|大溪|中壢|復興|拉拉山|新竹|內灣|尖石|苗栗|三義|南庄|泰安|台中|臺中|逢甲|谷關|武陵|彰化|鹿港|南投|日月潭|清境|埔里|溪頭|合歡山|集集|雲林|古坑|北港|嘉義|阿里山|台南|臺南|安平|關子嶺|高雄|旗津|美濃|屏東|墾丁|恆春|小琉球|東港|宜蘭|礁溪|羅東|蘇澳|頭城|太平山|花蓮|太魯閣|瑞穗|台東|臺東|池上|知本|鹿野|綠島|蘭嶼|澎湖|馬公|金門|馬祖|九份|十分|平溪|淡水|北投|陽明山|烏來|鶯歌|三峽/i, { countryCode: 'tw', countryCodes: ['tw'], countryEn: 'Taiwan' }],
  [/日本|japan|東京|大阪|京都|北海道|沖繩|那霸|石垣島|宮古島|福岡|熊本|九州|名古屋|北陸|金澤|合掌村|白川鄉|高山|富山|輕井澤|箱根|富士山|河口湖|熱海|伊豆|鎌倉|日光|日本東北|仙台|青森|秋田|山形|福島|廣島|四國|高松|松山|高知|德島|神戶|奈良|宇治|姬路|和歌山|長野|松本|別府|由布院|湯布院|阿蘇|鹿兒島|長崎|宮崎|橫濱|札幌|函館|富良野|小樽|旭川/i, { countryCode: 'jp', countryCodes: ['jp'], countryEn: 'Japan' }],
  [/西班牙|spain|españa|巴塞隆納|barcelona|馬德里|madrid|聖地牙哥|santiago de compostela|塞維亞|seville|格拉納達|granada|朝聖之路|薩里亞|sarria|波爾托馬林|portomarin|帕拉斯德雷|palas de rei|阿爾蘇阿|arzu[aá]|奧塞布雷羅|cebreiro|盧戈|lugo|畢爾包|bilbao|瓦倫西亞|valencia|馬拉加|malaga|托雷多|toledo/i, { countryCode: 'es', countryCodes: ['es'], countryEn: 'Spain' }],
  [/韓國|korea|首爾|seoul|釜山|busan|濟州島|濟州|jeju|大邱|仁川|慶州|全州|江陵|春川/i, { countryCode: 'kr', countryCodes: ['kr'], countryEn: 'South Korea' }],
  [/法國|france|巴黎|paris|尼斯|nice|里昂|lyon|南法|馬賽|波爾多/i, { countryCode: 'fr', countryCodes: ['fr'], countryEn: 'France' }],
  [/義大利|意大利|italy|羅馬|rome|威尼斯|venice|佛羅倫斯|florence|米蘭|milan/i, { countryCode: 'it', countryCodes: ['it'], countryEn: 'Italy' }],
  [/瑞士|switzerland|蘇黎世|琉森|少女峰|策馬特/i, { countryCode: 'ch', countryCodes: ['ch'], countryEn: 'Switzerland' }],
  [/德國|germany|慕尼黑|柏林|法蘭克福/i, { countryCode: 'de', countryCodes: ['de'], countryEn: 'Germany' }],
  [/英國|united kingdom|scotland|倫敦|london|愛丁堡/i, { countryCode: 'gb', countryCodes: ['gb'], countryEn: 'United Kingdom' }],
  [/奧地利|austria|維也納|薩爾斯堡|哈修塔特/i, { countryCode: 'at', countryCodes: ['at'], countryEn: 'Austria' }],
  [/捷克|czech|布拉格|prague/i, { countryCode: 'cz', countryCodes: ['cz'], countryEn: 'Czechia' }],
  [/荷蘭|netherlands|阿姆斯特丹|amsterdam/i, { countryCode: 'nl', countryCodes: ['nl'], countryEn: 'Netherlands' }],
  [/比利時|belgium|布魯塞爾|布魯日/i, { countryCode: 'be', countryCodes: ['be'], countryEn: 'Belgium' }],
  [/盧森堡|luxembourg/i, { countryCode: 'lu', countryCodes: ['lu'], countryEn: 'Luxembourg' }],
  [/葡萄牙|portugal|里斯本|lisbon|波多|porto/i, { countryCode: 'pt', countryCodes: ['pt'], countryEn: 'Portugal' }],
  [/希臘|greece|雅典|athens|聖托里尼|santorini/i, { countryCode: 'gr', countryCodes: ['gr'], countryEn: 'Greece' }],
  [/克羅埃西亞|croatia|杜布羅夫尼克/i, { countryCode: 'hr', countryCodes: ['hr'], countryEn: 'Croatia' }],
  [/挪威|norway|奧斯陸/i, { countryCode: 'no', countryCodes: ['no'], countryEn: 'Norway' }],
  [/瑞典|sweden|斯德哥爾摩/i, { countryCode: 'se', countryCodes: ['se'], countryEn: 'Sweden' }],
  [/芬蘭|finland|赫爾辛基|羅瓦涅米/i, { countryCode: 'fi', countryCodes: ['fi'], countryEn: 'Finland' }],
  [/冰島|iceland|雷克雅維克/i, { countryCode: 'is', countryCodes: ['is'], countryEn: 'Iceland' }],
  [/土耳其|turkey|伊斯坦堡|卡帕多奇亞/i, { countryCode: 'tr', countryCodes: ['tr'], countryEn: 'Turkey' }],
  [/泰國|thailand|曼谷|bangkok|清邁|chiang mai|普吉島|華欣|芭達雅/i, { countryCode: 'th', countryCodes: ['th'], countryEn: 'Thailand' }],
  [/越南|vietnam|河內|胡志明|峴港|會安|富國島/i, { countryCode: 'vn', countryCodes: ['vn'], countryEn: 'Vietnam' }],
  [/新加坡|singapore/i, { countryCode: 'sg', countryCodes: ['sg'], countryEn: 'Singapore' }],
  [/香港|hong kong/i, { countryCode: 'hk', countryCodes: ['hk'], countryEn: 'Hong Kong' }],
  [/澳門|macau|macao/i, { countryCode: 'mo', countryCodes: ['mo'], countryEn: 'Macau' }],
  [/馬來西亞|malaysia|吉隆坡|檳城|沙巴/i, { countryCode: 'my', countryCodes: ['my'], countryEn: 'Malaysia' }],
  [/印尼|indonesia|峇里島|bali/i, { countryCode: 'id', countryCodes: ['id'], countryEn: 'Indonesia' }],
  [/菲律賓|philippines|長灘島|宿霧|巴拉望/i, { countryCode: 'ph', countryCodes: ['ph'], countryEn: 'Philippines' }],
  [/澳洲|australia|雪梨|sydney|墨爾本|melbourne|布里斯本/i, { countryCode: 'au', countryCodes: ['au'], countryEn: 'Australia' }],
  [/紐西蘭|new zealand|奧克蘭|皇后鎮|基督城/i, { countryCode: 'nz', countryCodes: ['nz'], countryEn: 'New Zealand' }],
  [/美國|usa|united states|紐約|洛杉磯|舊金山|西雅圖|拉斯維加斯|夏威夷|阿拉斯加/i, { countryCode: 'us', countryCodes: ['us'], countryEn: 'United States' }],
  [/加拿大|canada|溫哥華|多倫多|班夫/i, { countryCode: 'ca', countryCodes: ['ca'], countryEn: 'Canada' }],
];

// Sub-region & country anchors. Order matters: more specific scenic towns & cities before counties/countries.
const DESTINATION_ANCHORS = [
  // Taiwan sub-regions
  [/大溪|復興|拉拉山/i, { label: '大溪', lat: 24.8806, lng: 121.2876, localKm: 28, maxKm: 75, isSubRegion: true }],
  [/桃園|中壢|taoyuan/i, { label: '桃園', lat: 24.9936, lng: 121.301, localKm: 35, maxKm: 85, isSubRegion: true }],
  [/九份|十分|平溪/i, { label: '九份', lat: 25.1099, lng: 121.8452, localKm: 25, maxKm: 75, isSubRegion: true }],
  [/淡水|北投|陽明山/i, { label: '淡水', lat: 25.1695, lng: 121.4458, localKm: 25, maxKm: 75, isSubRegion: true }],
  [/台北|臺北|新北|基隆|烏來|三峽|鶯歌|taipei/i, { label: '台北', lat: 25.033, lng: 121.5654, localKm: 40, maxKm: 85, isSubRegion: true }],
  [/新竹|內灣|尖石|hsinchu/i, { label: '新竹', lat: 24.8138, lng: 120.9675, localKm: 35, maxKm: 85, isSubRegion: true }],
  [/苗栗|三義|南庄|泰安|miaoli/i, { label: '苗栗', lat: 24.5602, lng: 120.8214, localKm: 38, maxKm: 85, isSubRegion: true }],
  [/台中|臺中|逢甲|谷關|武陵|taichung/i, { label: '台中', lat: 24.1477, lng: 120.6736, localKm: 45, maxKm: 95, isSubRegion: true }],
  [/彰化|鹿港|changhua/i, { label: '彰化', lat: 24.0518, lng: 120.5161, localKm: 35, maxKm: 85, isSubRegion: true }],
  [/日月潭|清境|埔里|溪頭|合歡山|集集|南投|nantou/i, { label: '南投', lat: 23.9157, lng: 120.9876, localKm: 48, maxKm: 95, isSubRegion: true }],
  [/雲林|古坑|北港|yunlin/i, { label: '雲林', lat: 23.7092, lng: 120.4313, localKm: 38, maxKm: 85, isSubRegion: true }],
  [/阿里山|嘉義|chiayi/i, { label: '嘉義', lat: 23.4801, lng: 120.4491, localKm: 48, maxKm: 95, isSubRegion: true }],
  [/台南|臺南|安平|關子嶺|tainan/i, { label: '台南', lat: 22.9997, lng: 120.227, localKm: 42, maxKm: 85, isSubRegion: true }],
  [/高雄|旗津|美濃|kaohsiung/i, { label: '高雄', lat: 22.6273, lng: 120.3014, localKm: 45, maxKm: 90, isSubRegion: true }],
  [/墾丁|恆春/i, { label: '墾丁', lat: 21.9462, lng: 120.7999, localKm: 35, maxKm: 85, isSubRegion: true }],
  [/小琉球/i, { label: '小琉球', lat: 22.3396, lng: 120.3694, localKm: 15, maxKm: 55, isSubRegion: true }],
  [/屏東|東港|pingtung/i, { label: '屏東', lat: 22.669, lng: 120.486, localKm: 50, maxKm: 95, isSubRegion: true }],
  [/宜蘭|礁溪|羅東|蘇澳|頭城|太平山|yilan/i, { label: '宜蘭', lat: 24.757, lng: 121.753, localKm: 38, maxKm: 85, isSubRegion: true }],
  [/花蓮|太魯閣|瑞穗|hualien/i, { label: '花蓮', lat: 23.9872, lng: 121.6016, localKm: 65, maxKm: 125, isSubRegion: true }],
  [/綠島/i, { label: '綠島', lat: 22.6611, lng: 121.4888, localKm: 18, maxKm: 65, isSubRegion: true }],
  [/蘭嶼/i, { label: '蘭嶼', lat: 22.0439, lng: 121.5529, localKm: 20, maxKm: 70, isSubRegion: true }],
  [/台東|臺東|池上|知本|鹿野|taitung/i, { label: '台東', lat: 22.7583, lng: 121.1444, localKm: 65, maxKm: 125, isSubRegion: true }],
  [/澎湖|馬公|penghu/i, { label: '澎湖', lat: 23.5712, lng: 119.5793, localKm: 40, maxKm: 65, isSubRegion: true }],
  [/金門|kinmen/i, { label: '金門', lat: 24.4493, lng: 118.3767, localKm: 25, maxKm: 35, isSubRegion: true }],
  [/馬祖|matsu/i, { label: '馬祖', lat: 26.1506, lng: 119.9499, localKm: 30, maxKm: 40, isSubRegion: true }],
  [/台灣|臺灣|taiwan/i, { label: '台灣', lat: 23.6978, lng: 120.9605, localKm: 220, maxKm: 340, isSubRegion: false }],

  // Spain sub-regions
  [/巴塞隆納|barcelona/i, { label: '巴塞隆納', lat: 41.3874, lng: 2.1686, localKm: 65, maxKm: 250, isSubRegion: true }],
  [/馬德里|托雷多|madrid/i, { label: '馬德里', lat: 40.4168, lng: -3.7038, localKm: 70, maxKm: 260, isSubRegion: true }],
  [/聖地牙哥|薩里亞|sarria|波爾托馬林|portomarin|帕拉斯德雷|palas de rei|阿爾蘇阿|arzu[aá]|奧塞布雷羅|cebreiro|盧戈|lugo|santiago de compostela|朝聖之路/i, { label: '聖地牙哥', lat: 42.8805, lng: -8.5457, localKm: 120, maxKm: 320, isSubRegion: true }],
  [/塞維亞|格拉納達|seville|granada/i, { label: '安達盧西亞', lat: 37.3891, lng: -5.9845, localKm: 110, maxKm: 280, isSubRegion: true }],
  [/西班牙|spain|españa/i, { label: '西班牙', lat: 40.4168, lng: -3.7038, localKm: 600, maxKm: 1500, isSubRegion: false }],

  // Japan sub-regions
  [/京都|宇治|kyoto/i, { label: '京都', lat: 35.0116, lng: 135.7681, localKm: 45, maxKm: 180, isSubRegion: true }],
  [/大阪|神戶|奈良|姬路|和歌山|osaka|kobe|nara/i, { label: '大阪', lat: 34.6937, lng: 135.5023, localKm: 55, maxKm: 180, isSubRegion: true }],
  [/東京|鎌倉|箱根|橫濱|日光|輕井澤|富士山|河口湖|熱海|伊豆|tokyo/i, { label: '東京', lat: 35.6762, lng: 139.6503, localKm: 65, maxKm: 220, isSubRegion: true }],
  [/名古屋|高山|合掌村|白川鄉|金澤|富山|北陸|nagoya/i, { label: '名古屋・北陸', lat: 35.9, lng: 137.0, localKm: 90, maxKm: 240, isSubRegion: true }],
  [/北海道|札幌|函館|富良野|小樽|旭川|hokkaido/i, { label: '北海道', lat: 43.0618, lng: 141.3545, localKm: 160, maxKm: 450, isSubRegion: true }],
  [/石垣島|宮古島/i, { label: '石垣・宮古', lat: 24.45, lng: 124.75, localKm: 60, maxKm: 160, isSubRegion: true }],
  [/沖繩|那霸|okinawa/i, { label: '沖繩', lat: 26.2124, lng: 127.6809, localKm: 80, maxKm: 240, isSubRegion: true }],
  [/九州|福岡|熊本|由布院|湯布院|別府|阿蘇|長崎|宮崎|鹿兒島|fukuoka/i, { label: '九州', lat: 33.2, lng: 130.6, localKm: 120, maxKm: 280, isSubRegion: true }],
  [/日本東北|仙台|青森|秋田|山形|福島|sendai/i, { label: '日本東北', lat: 38.2682, lng: 140.8694, localKm: 160, maxKm: 360, isSubRegion: true }],
  [/日本|japan/i, { label: '日本', lat: 36.2048, lng: 138.2529, localKm: 800, maxKm: 1600, isSubRegion: false }],

  // Korea sub-regions
  [/首爾|仁川|seoul/i, { label: '首爾', lat: 37.5665, lng: 126.978, localKm: 55, maxKm: 180, isSubRegion: true }],
  [/釜山|慶州|busan/i, { label: '釜山', lat: 35.1796, lng: 129.0756, localKm: 55, maxKm: 180, isSubRegion: true }],
  [/濟州|jeju/i, { label: '濟州', lat: 33.4996, lng: 126.5312, localKm: 45, maxKm: 90, isSubRegion: true }],
  [/韓國|korea/i, { label: '韓國', lat: 36.5, lng: 127.8, localKm: 350, maxKm: 550, isSubRegion: false }],

  // Other cities & countries
  [/巴黎|paris/i, { label: '巴黎', lat: 48.8566, lng: 2.3522, localKm: 60, maxKm: 220, isSubRegion: true }],
  [/法國|france/i, { label: '法國', lat: 46.6034, lng: 2.2137, localKm: 600, maxKm: 1200, isSubRegion: false }],
  [/倫敦|london/i, { label: '倫敦', lat: 51.5072, lng: -0.1276, localKm: 60, maxKm: 220, isSubRegion: true }],
  [/英國|united kingdom/i, { label: '英國', lat: 54.0, lng: -2.5, localKm: 500, maxKm: 1000, isSubRegion: false }],
  [/羅馬|rome/i, { label: '羅馬', lat: 41.9028, lng: 12.4964, localKm: 60, maxKm: 220, isSubRegion: true }],
  [/義大利|意大利|italy/i, { label: '義大利', lat: 42.5, lng: 12.57, localKm: 600, maxKm: 1200, isSubRegion: false }],
  [/瑞士|switzerland/i, { label: '瑞士', lat: 46.8182, lng: 8.2275, localKm: 250, maxKm: 450, isSubRegion: false }],
  [/德國|germany/i, { label: '德國', lat: 51.1657, lng: 10.4515, localKm: 500, maxKm: 1000, isSubRegion: false }],
  [/葡萄牙|portugal/i, { label: '葡萄牙', lat: 39.4, lng: -8.22, localKm: 400, maxKm: 800, isSubRegion: false }],
  [/奧地利|austria/i, { label: '奧地利', lat: 47.5162, lng: 14.5501, localKm: 350, maxKm: 650, isSubRegion: false }],
  [/捷克|czech/i, { label: '捷克', lat: 49.8175, lng: 15.473, localKm: 280, maxKm: 500, isSubRegion: false }],
  [/荷蘭|netherlands/i, { label: '荷蘭', lat: 52.1326, lng: 5.2913, localKm: 200, maxKm: 400, isSubRegion: false }],
  [/比利時|belgium/i, { label: '比利時', lat: 50.5039, lng: 4.4699, localKm: 180, maxKm: 350, isSubRegion: false }],
  [/希臘|greece/i, { label: '希臘', lat: 39.0742, lng: 21.8243, localKm: 450, maxKm: 900, isSubRegion: false }],
  [/克羅埃西亞|croatia/i, { label: '克羅埃西亞', lat: 45.1, lng: 15.2, localKm: 300, maxKm: 650, isSubRegion: false }],
  [/挪威|norway/i, { label: '挪威', lat: 60.472, lng: 8.4689, localKm: 650, maxKm: 1500, isSubRegion: false }],
  [/瑞典|sweden/i, { label: '瑞典', lat: 60.1282, lng: 18.6435, localKm: 650, maxKm: 1500, isSubRegion: false }],
  [/芬蘭|finland/i, { label: '芬蘭', lat: 61.9241, lng: 25.7482, localKm: 550, maxKm: 1200, isSubRegion: false }],
  [/冰島|iceland/i, { label: '冰島', lat: 64.9631, lng: -19.0208, localKm: 300, maxKm: 600, isSubRegion: false }],
  [/土耳其|turkey/i, { label: '土耳其', lat: 39.0, lng: 35.0, localKm: 700, maxKm: 1400, isSubRegion: false }],
  [/曼谷|bangkok/i, { label: '曼谷', lat: 13.7563, lng: 100.5018, localKm: 60, maxKm: 220, isSubRegion: true }],
  [/清邁|chiang mai/i, { label: '清邁', lat: 18.7883, lng: 98.9853, localKm: 60, maxKm: 200, isSubRegion: true }],
  [/泰國|thailand/i, { label: '泰國', lat: 15.87, lng: 100.99, localKm: 600, maxKm: 1200, isSubRegion: false }],
  [/越南|vietnam/i, { label: '越南', lat: 16.0, lng: 106.5, localKm: 650, maxKm: 1300, isSubRegion: false }],
  [/新加坡|singapore/i, { label: '新加坡', lat: 1.3521, lng: 103.8198, localKm: 35, maxKm: 60, isSubRegion: false }],
  [/香港|hong kong/i, { label: '香港', lat: 22.3193, lng: 114.1694, localKm: 40, maxKm: 70, isSubRegion: false }],
  [/澳門|macau|macao/i, { label: '澳門', lat: 22.1987, lng: 113.5439, localKm: 20, maxKm: 40, isSubRegion: false }],
  [/馬來西亞|malaysia/i, { label: '馬來西亞', lat: 4.2105, lng: 101.9758, localKm: 650, maxKm: 1500, isSubRegion: false }],
  [/印尼|indonesia|峇里島|bali/i, { label: '印尼', lat: -8.4095, lng: 115.1889, localKm: 1000, maxKm: 3000, isSubRegion: false }],
  [/菲律賓|philippines/i, { label: '菲律賓', lat: 12.8797, lng: 121.774, localKm: 650, maxKm: 1500, isSubRegion: false }],
  [/澳洲|australia/i, { label: '澳洲', lat: -25.2744, lng: 133.7751, localKm: 2000, maxKm: 4500, isSubRegion: false }],
  [/紐西蘭|new zealand/i, { label: '紐西蘭', lat: -40.9006, lng: 174.886, localKm: 800, maxKm: 1800, isSubRegion: false }],
  [/美國|usa|united states/i, { label: '美國', lat: 39.8283, lng: -98.5795, localKm: 2500, maxKm: 5500, isSubRegion: false }],
  [/加拿大|canada/i, { label: '加拿大', lat: 56.1304, lng: -106.3468, localKm: 2500, maxKm: 5500, isSubRegion: false }],
];

// Precise country bounding rules to prevent cross-strait/cross-border leakage (especially Wikipedia & empty-cc hits)
const COUNTRY_BOUNDS = {
  tw: (lat, lng) => {
    const inKinmen = lat >= 24.36 && lat <= 24.55 && lng >= 118.18 && lng <= 118.52;
    const inMatsu = lat >= 25.92 && lat <= 26.42 && lng >= 119.88 && lng <= 120.55;
    const inMainOrPenghu = lat >= 21.75 && lat <= 25.45 && lng >= 119.25 && lng <= 122.15 && !(lat > 24.15 && lng < 119.88);
    return inKinmen || inMatsu || inMainOrPenghu;
  },
  jp: (lat, lng) => lat >= 24.0 && lat <= 45.7 && lng >= 122.9 && lng <= 146.2
    && !(lat >= 34.4 && lat <= 39.5 && lng < 129.55)
    && !(lat > 39.5 && lng < 138.0),
  kr: (lat, lng) => lat >= 33.0 && lat <= 38.7 && lng >= 124.5 && lng <= 131.0
    && !(lat < 34.8 && lng > 129.35),
  es: (lat, lng) => (lat >= 35.8 && lat <= 43.9 && lng >= -9.5 && lng <= 4.5 && !(lat >= 36.9 && lat < 41.8 && lng < -6.95))
    || (lat >= 27.5 && lat <= 29.5 && lng >= -18.5 && lng <= -13.2),
  pt: (lat, lng) => (lat >= 36.8 && lat <= 42.2 && lng >= -9.6 && lng <= -6.1)
    || (lat >= 32.5 && lat <= 39.8 && lng >= -31.5 && lng <= -16.0),
  fr: (lat, lng) => lat >= 41.2 && lat <= 51.2 && lng >= -5.3 && lng <= 9.7,
  it: (lat, lng) => lat >= 35.4 && lat <= 47.2 && lng >= 6.5 && lng <= 18.7,
  ch: (lat, lng) => lat >= 45.7 && lat <= 47.9 && lng >= 5.8 && lng <= 10.6,
  de: (lat, lng) => lat >= 47.2 && lat <= 55.2 && lng >= 5.8 && lng <= 15.2,
  gb: (lat, lng) => lat >= 49.8 && lat <= 61.0 && lng >= -8.7 && lng <= 1.9,
  at: (lat, lng) => lat >= 46.3 && lat <= 49.1 && lng >= 9.4 && lng <= 17.3,
  cz: (lat, lng) => lat >= 48.5 && lat <= 51.2 && lng >= 12.0 && lng <= 18.9,
  nl: (lat, lng) => lat >= 50.7 && lat <= 53.7 && lng >= 3.3 && lng <= 7.3,
  be: (lat, lng) => lat >= 49.4 && lat <= 51.6 && lng >= 2.5 && lng <= 6.5,
  lu: (lat, lng) => lat >= 49.4 && lat <= 50.25 && lng >= 5.7 && lng <= 6.6,
  gr: (lat, lng) => lat >= 34.7 && lat <= 41.8 && lng >= 19.3 && lng <= 29.7,
  hr: (lat, lng) => lat >= 42.3 && lat <= 46.6 && lng >= 13.4 && lng <= 19.5,
  no: (lat, lng) => lat >= 57.8 && lat <= 71.3 && lng >= 4.4 && lng <= 31.3,
  se: (lat, lng) => lat >= 55.2 && lat <= 69.2 && lng >= 10.9 && lng <= 24.3,
  fi: (lat, lng) => lat >= 59.7 && lat <= 70.2 && lng >= 19.4 && lng <= 31.7,
  is: (lat, lng) => lat >= 63.2 && lat <= 66.7 && lng >= -24.7 && lng <= -13.2,
  tr: (lat, lng) => lat >= 35.7 && lat <= 42.3 && lng >= 25.6 && lng <= 44.9,
  th: (lat, lng) => lat >= 5.5 && lat <= 20.6 && lng >= 97.2 && lng <= 105.8,
  vn: (lat, lng) => lat >= 8.3 && lat <= 23.5 && lng >= 102.0 && lng <= 109.6,
  sg: (lat, lng) => lat >= 1.1 && lat <= 1.5 && lng >= 103.55 && lng <= 104.1,
  hk: (lat, lng) => lat >= 22.1 && lat <= 22.6 && lng >= 113.8 && lng <= 114.5,
  mo: (lat, lng) => lat >= 22.08 && lat <= 22.25 && lng >= 113.5 && lng <= 113.62,
  my: (lat, lng) => lat >= 0.8 && lat <= 7.5 && lng >= 99.5 && lng <= 119.5,
  id: (lat, lng) => lat >= -11.2 && lat <= 6.2 && lng >= 94.8 && lng <= 141.1,
  ph: (lat, lng) => lat >= 4.5 && lat <= 21.3 && lng >= 116.8 && lng <= 127.0,
  au: (lat, lng) => lat >= -44.0 && lat <= -10.0 && lng >= 112.5 && lng <= 154.5,
  nz: (lat, lng) => lat >= -47.5 && lat <= -34.0 && lng >= 166.0 && lng <= 179.0,
  us: (lat, lng) => (lat >= 18.8 && lat <= 71.5 && lng >= -179.2 && lng <= -66.8),
  ca: (lat, lng) => lat >= 41.5 && lat <= 83.3 && lng >= -141.2 && lng <= -52.5,
};

function normalizeCountryCodesList(countryCodeOrList) {
  const raw = Array.isArray(countryCodeOrList)
    ? countryCodeOrList
    : String(countryCodeOrList || '').split(',');
  return [...new Set(raw.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean))];
}

export function isCoordInCountryBounds(lat, lng, countryCodes, customBbox = null) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return false;
  const ccList = normalizeCountryCodesList(countryCodes);
  if (ccList.length === 0) return true;

  for (const cc of ccList) {
    const fn = COUNTRY_BOUNDS[cc];
    if (fn) {
      if (fn(nLat, nLng)) return true;
    } else if (Array.isArray(customBbox) && customBbox.length === 4) {
      const [south, north, west, east] = customBbox.map(Number);
      if (
        Number.isFinite(south) && Number.isFinite(north) &&
        Number.isFinite(west) && Number.isFinite(east) &&
        nLat >= south - 0.5 && nLat <= north + 0.5 &&
        nLng >= west - 0.5 && nLng <= east + 0.5
      ) {
        return true;
      }
    } else {
      return true;
    }
  }
  return false;
}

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
    return { countryCode: '', countryCodes: [], countryEn: '' };
  }
  for (const [re, hint] of DESTINATION_COUNTRY_HINTS) {
    if (re.test(d)) return hint;
  }
  return { countryCode: '', countryCodes: [], countryEn: '' };
}

export function getDestinationAnchor(destination) {
  const d = String(destination || '').trim();
  if (!d || GENERIC_DEST_RE.test(d)) return null;
  for (const [re, anchor] of DESTINATION_ANCHORS) {
    if (re.test(d)) return anchor;
  }
  return null;
}

const dynamicScopeCache = new Map();

function sanitizeScopeCandidateText(raw) {
  const s = String(raw || '').trim();
  if (!s || GENERIC_DEST_RE.test(s)) return '';
  return s;
}

function buildScopeFromDynamicEntry(label, entry) {
  if (!entry) {
    return {
      scopeLabel: label,
      countryCode: '',
      countryCodes: [],
      anchor: null,
      isSubRegion: false,
      customBbox: null,
      needsDynamicLookup: false,
      dynamicQuery: '',
    };
  }
  const cc = entry.countryCode || '';
  const ccList = cc ? [cc] : [];
  return {
    scopeLabel: label || entry.label || '',
    countryCode: cc,
    countryCodes: ccList,
    anchor: entry.anchor || null,
    isSubRegion: Boolean(entry.anchor?.isSubRegion),
    customBbox: entry.customBbox || null,
    needsDynamicLookup: false,
    dynamicQuery: '',
  };
}

/**
 * Synchronously infers the best country/sub-region scope using 4-layer hierarchy:
 * stop.destination > dayTitle > tripDestination > tripTitle.
 */
export function resolveGeoScopeSync(stop = {}, options = {}) {
  const stopDest = sanitizeScopeCandidateText(stop?.destination);
  const tripDest = sanitizeScopeCandidateText(options.tripDestination);
  const tripTitle = sanitizeScopeCandidateText(options.tripTitle);
  const dayTitle = String(options.dayTitle || '').trim();

  // Base trip scope (tripDestination preferred over tripTitle)
  let baseHint = getCountryHintForDestination(tripDest);
  let baseAnchor = getDestinationAnchor(tripDest);
  let baseLabel = tripDest;
  if (baseHint.countryCodes.length === 0 && !baseAnchor && tripTitle) {
    const titleHint = getCountryHintForDestination(tripTitle);
    const titleAnchor = getDestinationAnchor(tripTitle);
    if (titleHint.countryCodes.length > 0 || titleAnchor) {
      baseHint = titleHint;
      baseAnchor = titleAnchor;
      baseLabel = titleAnchor?.label || titleHint.countryEn || tripTitle;
    }
  }

  // Layer 1: Explicit stop destination (always highest priority if non-generic)
  if (stopDest) {
    const stopHint = getCountryHintForDestination(stopDest);
    const stopAnchor = getDestinationAnchor(stopDest);
    if (stopHint.countryCodes.length > 0 || stopAnchor) {
      const mergedCodes = stopHint.countryCodes.length > 0 ? stopHint.countryCodes : baseHint.countryCodes;
      return {
        scopeLabel: stopAnchor?.label || stopDest,
        countryCode: mergedCodes.join(','),
        countryCodes: mergedCodes,
        anchor: stopAnchor || baseAnchor,
        isSubRegion: Boolean(stopAnchor?.isSubRegion || (!COUNTRY_LEVEL_DEST_RE.test(stopDest) && stopAnchor)),
        customBbox: null,
        needsDynamicLookup: false,
        dynamicQuery: '',
      };
    }
    const cacheKey = stopDest.toLowerCase();
    if (dynamicScopeCache.has(cacheKey)) {
      return buildScopeFromDynamicEntry(stopDest, dynamicScopeCache.get(cacheKey));
    }
    return {
      scopeLabel: stopDest,
      countryCode: baseHint.countryCode,
      countryCodes: baseHint.countryCodes,
      anchor: baseAnchor,
      isSubRegion: false,
      customBbox: null,
      needsDynamicLookup: true,
      dynamicQuery: stopDest,
    };
  }

  // Layer 2: Narrow down from dayTitle (isolating Taiwan origin airport tokens on foreign trips)
  if (dayTitle) {
    const isForeignBase = baseHint.countryCodes.length > 0 && !baseHint.countryCodes.includes('tw');
    const cleanDayTitle = isForeignBase
      ? dayTitle.replace(TAIWAN_ORIGIN_STRIP_RE, ' ').replace(/\s+/g, ' ').trim()
      : dayTitle;
    if (cleanDayTitle) {
      const dayHint = getCountryHintForDestination(cleanDayTitle);
      const dayAnchor = getDestinationAnchor(cleanDayTitle);
      const overlapsBase = baseHint.countryCodes.length === 0
        || dayHint.countryCodes.length === 0
        || dayHint.countryCodes.some((c) => baseHint.countryCodes.includes(c));
      if (overlapsBase && dayAnchor && dayAnchor.isSubRegion) {
        const mergedCodes = baseHint.countryCodes.length > 0 ? baseHint.countryCodes : dayHint.countryCodes;
        return {
          scopeLabel: dayAnchor.label || baseLabel,
          countryCode: mergedCodes.join(','),
          countryCodes: mergedCodes,
          anchor: dayAnchor,
          isSubRegion: true,
          customBbox: null,
          needsDynamicLookup: false,
          dynamicQuery: '',
        };
      }
    }
  }

  // Layer 3 & 4: Trip destination or inferred from trip title
  if (baseHint.countryCodes.length > 0 || baseAnchor) {
    return {
      scopeLabel: baseAnchor?.label || baseLabel,
      countryCode: baseHint.countryCode,
      countryCodes: baseHint.countryCodes,
      anchor: baseAnchor,
      isSubRegion: Boolean(baseAnchor?.isSubRegion),
      customBbox: null,
      needsDynamicLookup: false,
      dynamicQuery: '',
    };
  }

  // Unrecognized non-generic tripDestination -> dynamic Nominatim resolution
  if (tripDest) {
    const cacheKey = tripDest.toLowerCase();
    if (dynamicScopeCache.has(cacheKey)) {
      return buildScopeFromDynamicEntry(tripDest, dynamicScopeCache.get(cacheKey));
    }
    return {
      scopeLabel: tripDest,
      countryCode: '',
      countryCodes: [],
      anchor: null,
      isSubRegion: false,
      customBbox: null,
      needsDynamicLookup: true,
      dynamicQuery: tripDest,
    };
  }

  return {
    scopeLabel: '',
    countryCode: '',
    countryCodes: [],
    anchor: null,
    isSubRegion: false,
    customBbox: null,
    needsDynamicLookup: false,
    dynamicQuery: '',
  };
}

/**
 * Resolves country/region scope, falling back to a single cached Nominatim lookup
 * when the destination is an unlisted country or township (e.g. Morocco, Poland, Cusco).
 */
export async function resolveStopGeoScope(stop = {}, options = {}) {
  const syncScope = resolveGeoScopeSync(stop, options);
  if (!syncScope.needsDynamicLookup || !syncScope.dynamicQuery) {
    return syncScope;
  }

  const fetchImpl = options.fetchImpl || fetch;
  const query = syncScope.dynamicQuery;
  const cacheKey = query.toLowerCase();
  if (dynamicScopeCache.has(cacheKey)) {
    return buildScopeFromDynamicEntry(query, dynamicScopeCache.get(cacheKey));
  }

  try {
    const params = new URLSearchParams({
      format: 'jsonv2',
      addressdetails: '1',
      'accept-language': 'zh-TW,en',
      limit: '1',
      q: query,
    });
    const resp = await fetchImpl(`https://nominatim.openstreetmap.org/search?${params.toString()}`);
    if (!resp || !resp.ok) {
      return { ...syncScope, needsDynamicLookup: false };
    }
    const list = await resp.json();
    const item = Array.isArray(list) ? list[0] : null;
    if (!item || !Number.isFinite(Number(item.lat)) || !Number.isFinite(Number(item.lon))) {
      dynamicScopeCache.set(cacheKey, null);
      return { ...syncScope, needsDynamicLookup: false };
    }

    const cc = String(item.address?.country_code || '').trim().toLowerCase();
    const lat = Number(item.lat);
    const lng = Number(item.lon);
    const bboxRaw = Array.isArray(item.boundingbox) && item.boundingbox.length === 4
      ? item.boundingbox.map(Number)
      : null;
    const customBbox = bboxRaw && bboxRaw.every(Number.isFinite) ? bboxRaw : null;

    let isSubRegion = item.addresstype !== 'country' && item.type !== 'country';
    let spanKm = 180;
    if (customBbox) {
      const diag = haversineKm({ lat: customBbox[0], lng: customBbox[2] }, { lat: customBbox[1], lng: customBbox[3] });
      spanKm = Math.max(20, diag / 2);
      if (diag > 600) isSubRegion = false;
    }

    const localKm = isSubRegion ? Math.max(25, Math.min(80, spanKm * 1.1)) : Math.max(150, Math.min(1200, spanKm));
    const maxKm = isSubRegion ? Math.max(70, Math.min(240, spanKm * 2.2)) : Math.max(300, Math.min(3500, spanKm * 1.25));

    const entry = {
      label: query,
      countryCode: cc,
      customBbox,
      anchor: {
        label: query,
        lat,
        lng,
        localKm,
        maxKm,
        isSubRegion,
      },
    };
    dynamicScopeCache.set(cacheKey, entry);
    return buildScopeFromDynamicEntry(query, entry);
  } catch {
    return { ...syncScope, needsDynamicLookup: false };
  }
}

export function isStopOutOfScope(stop, trip) {
  if (
    !stop || !stop.hasCoords ||
    !Number.isFinite(Number(stop.lat)) ||
    !Number.isFinite(Number(stop.lng))
  ) {
    return false;
  }
  if (!isGeocodableStop(stop)) return false;
  if (TRANSIT_EXEMPT_RE.test(`${stop.title || ''} ${stop.address || ''}`)) {
    return false;
  }

  const scope = resolveGeoScopeSync(
    { destination: '' },
    { tripDestination: trip?.destination || '', tripTitle: trip?.title || '' },
  );
  const lat = Number(stop.lat);
  const lng = Number(stop.lng);

  if (scope.countryCodes.length > 0 && !isCoordInCountryBounds(lat, lng, scope.countryCodes, scope.customBbox)) {
    return true;
  }
  if (scope.isSubRegion && scope.anchor && Number.isFinite(scope.anchor.maxKm)) {
    const dist = haversineKm({ lat, lng }, { lat: scope.anchor.lat, lng: scope.anchor.lng });
    if (dist > scope.anchor.maxKm * 1.25) return true;
  }
  return false;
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
  const ccList = normalizeCountryCodesList(countryCode);
  for (const [re, alias, cc] of KNOWN_PLACE_ALIASES) {
    if (cc && ccList.length > 0 && !ccList.includes(cc)) continue;
    if (re.test(s)) return alias;
  }
  return '';
}

export function buildGeocodeQueries(stop, options = {}) {
  const cleanTitle = cleanPlaceLabel(stop?.title || '');
  const scope = options.resolvedScope || resolveGeoScopeSync(stop, {
    dayTitle: options.dayTitle || '',
    tripDestination: options.tripDestination || '',
    tripTitle: options.tripTitle || '',
  });
  const destLabel = scope.scopeLabel || '';
  const primaryCc = scope.countryCodes?.[0] || scope.countryCode || '';
  const contextPlace = cleanPlaceLabel(options.contextPlace || '');
  const isCityDest = Boolean(destLabel) && (scope.isSubRegion || !COUNTRY_LEVEL_DEST_RE.test(destLabel));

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

  // Extract parenthetical alternate name (e.g. "蒙賽拉特山(Montserrat)" or "老街溪步道(河岸公園)")
  const parenMatch = cleanTitle.match(/^([^（(]+?)\s*[（(]\s*([^）)]+)\s*[）)]\s*$/);
  if (parenMatch) {
    const main = cleanPlaceLabel(parenMatch[1]);
    const paren = cleanPlaceLabel(parenMatch[2]);
    const parenAlias = findAliasForText(paren, primaryCc);
    const mainAlias = findAliasForText(main, primaryCc);
    const parenIsLatin = /[A-Za-z]{3,}/.test(paren) && !/[\u4e00-\u9fff]/.test(paren);

    if (parenAlias) add(parenAlias);
    if (parenIsLatin) {
      add(stripApostrophes(paren));
      if (mainAlias) add(mainAlias);
      if (isCityDest && main && !main.toLowerCase().includes(destLabel.toLowerCase())) {
        add(`${main} ${destLabel}`);
      }
      add(main);
    } else if (isCityDest && !parenAlias && !mainAlias) {
      // Qualify non-alias parenthetical names with destination city FIRST so homonyms don't hijack
      if (main && !main.toLowerCase().includes(destLabel.toLowerCase())) add(`${main} ${destLabel}`);
      if (paren && !paren.toLowerCase().includes(destLabel.toLowerCase())) add(`${paren} ${destLabel}`);
      if (paren && main) add(`${paren} ${main}`);
      add(main);
      add(paren);
    } else {
      add(paren);
      if (mainAlias) add(mainAlias);
      if (paren && main) add(`${paren} ${main}`);
      add(main);
    }
  } else {
    const directAlias = findAliasForText(cleanTitle, primaryCc);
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
    const primaryAlias = findAliasForText(primary, primaryCc);
    if (primaryAlias) add(primaryAlias);

    if (stop?.category === 'stay' && contextPlace) {
      const ctxClean = stripApostrophes(findAliasForText(contextPlace, primaryCc) || contextPlace);
      add(`${primaryNoApos} ${ctxClean}`);
      add(primaryNoApos);
      const withoutPrefix = primaryNoApos.replace(/^(?:Hotel|Hostal|Pension|Pensión|Albergue|Complexo)\s+/i, '').trim();
      if (withoutPrefix && withoutPrefix !== primaryNoApos && withoutPrefix.length >= 3) {
        add(`${withoutPrefix} ${ctxClean}`);
      }
    } else if (isCityDest && !primaryNoApos.toLowerCase().includes(destLabel.toLowerCase())) {
      add(`${primaryNoApos} ${destLabel}`);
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
    countryCode: scope.countryCode,
    countryCodes: scope.countryCodes,
    anchor: scope.anchor,
    customBbox: scope.customBbox,
    scopeLabel: scope.scopeLabel,
    isSubRegion: scope.isSubRegion,
    cleanName: cleanTitle,
  };
}

function computeViewbox(lat, lng, radiusKm) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  const rKm = Math.max(5, Number(radiusKm) || 40);
  const dLat = rKm / 111;
  const cosLat = Math.max(0.2, Math.cos((nLat * Math.PI) / 180));
  const dLng = rKm / (111 * cosLat);
  const left = (nLng - dLng).toFixed(4);
  const top = (nLat + dLat).toFixed(4);
  const right = (nLng + dLng).toFixed(4);
  const bottom = (nLat - dLat).toFixed(4);
  return `${left},${top},${right},${bottom}`;
}

function filterAndRankHits(hits, { query = '', anchor = null, refLat = null, refLon = null, enforceMaxKm = false } = {}) {
  const list = Array.isArray(hits) ? hits.filter((h) => h && Number.isFinite(h.lat) && Number.isFinite(h.lng)) : [];
  if (list.length === 0) return [];

  const maxKm = enforceMaxKm && anchor && Number.isFinite(Number(anchor.maxKm)) ? Number(anchor.maxKm) : Infinity;
  const filtered = Number.isFinite(maxKm)
    ? list.filter((h) => haversineKm({ lat: h.lat, lng: h.lng }, { lat: anchor.lat, lng: anchor.lng }) <= maxKm)
    : list;

  if (filtered.length === 0) return [];

  const refPt = (Number.isFinite(Number(refLat)) && Number.isFinite(Number(refLon)))
    ? { lat: Number(refLat), lng: Number(refLon) }
    : (anchor ? { lat: anchor.lat, lng: anchor.lng } : null);
  if (!refPt) return filtered;

  const qNorm = String(query || '').trim().toLowerCase().replace(/\s+/g, '');
  const scoreHit = (h) => {
    const nNorm = String(h.name || '').trim().toLowerCase().replace(/\s+/g, '');
    const matchBonus = qNorm && (nNorm === qNorm ? -15 : (nNorm.includes(qNorm) || qNorm.includes(nNorm) ? -8 : 0));
    const distRef = haversineKm({ lat: h.lat, lng: h.lng }, refPt);
    const distAnchor = anchor ? haversineKm({ lat: h.lat, lng: h.lng }, anchor) : distRef;
    return distRef * 0.65 + distAnchor * 0.35 + matchBonus;
  };

  return [...filtered].sort((a, b) => scoreHit(a) - scoreHit(b));
}

export async function searchPhotonPlaces(
  query,
  {
    countryCode = '',
    countryCodes = null,
    customBbox = null,
    anchor = null,
    enforceMaxKm = false,
    biasLat = null,
    biasLon = null,
    limit = 5,
    fetchImpl = fetch,
  } = {},
) {
  const q = String(query || '').trim();
  if (!q) return [];
  const ccList = normalizeCountryCodesList(countryCodes || countryCode);
  const params = new URLSearchParams({ q, limit: String(Math.max(limit, 8)) });
  const effBiasLat = Number.isFinite(Number(biasLat)) ? Number(biasLat) : (anchor?.lat ?? null);
  const effBiasLon = Number.isFinite(Number(biasLon)) ? Number(biasLon) : (anchor?.lng ?? null);
  if (Number.isFinite(effBiasLat) && Number.isFinite(effBiasLon)) {
    params.set('lat', effBiasLat.toFixed(4));
    params.set('lon', effBiasLon.toFixed(4));
  }

  const resp = await fetchImpl(`https://photon.komoot.io/api/?${params.toString()}`);
  if (!resp || !resp.ok) {
    throw new Error(`Photon HTTP ${resp?.status || 0}`);
  }
  const data = await resp.json();
  const features = Array.isArray(data?.features) ? data.features : [];

  const rawHits = features
    .map((f) => {
      const coords = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
      const lng = Number(coords[0]);
      const lat = Number(coords[1]);
      const props = f?.properties || {};
      const featCc = String(props.countrycode || '').trim().toLowerCase();
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      if (ccList.length > 0) {
        if (featCc) {
          if (!ccList.includes(featCc)) return null;
        } else if (!isCoordInCountryBounds(lat, lng, ccList, customBbox)) {
          return null;
        }
      }
      const name = String(props.name || props.street || props.city || '').trim().slice(0, 120);
      if (!name) return null;
      const addrParts = [props.name, props.street, props.district, props.city || props.county, props.state, props.country]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      const address = [...new Set(addrParts)].join(', ').slice(0, 200);
      return { name, address: address || name, lat, lng, source: 'photon' };
    })
    .filter(Boolean);

  return filterAndRankHits(rawHits, { query: q, anchor, refLat: effBiasLat, refLon: effBiasLon, enforceMaxKm }).slice(0, limit);
}

export async function searchNominatimPlaces(
  query,
  {
    countryCode = '',
    countryCodes = null,
    customBbox = null,
    anchor = null,
    enforceMaxKm = false,
    biasLat = null,
    biasLon = null,
    limit = 5,
    fetchImpl = fetch,
  } = {},
) {
  const q = String(query || '').trim();
  if (!q) return [];
  const ccList = normalizeCountryCodesList(countryCodes || countryCode);

  const runFetch = async (useBounded) => {
    const params = new URLSearchParams({
      format: 'jsonv2',
      'accept-language': 'zh-TW',
      limit: String(Math.max(limit, 8)),
      q,
    });
    if (ccList.length > 0) params.set('countrycodes', ccList.join(','));
    if (anchor && anchor.isSubRegion && Number.isFinite(Number(anchor.localKm))) {
      params.set('viewbox', computeViewbox(anchor.lat, anchor.lng, anchor.localKm));
      if (useBounded) params.set('bounded', '1');
    }
    const resp = await fetchImpl(`https://nominatim.openstreetmap.org/search?${params.toString()}`);
    if (!resp || !resp.ok) {
      throw new Error(`HTTP ${resp?.status || 0}`);
    }
    const list = await resp.json();
    if (!Array.isArray(list)) return [];
    const mapped = list
      .map((item) => ({
        name: String(item?.name || item?.display_name || '').split(',')[0].slice(0, 120),
        address: String(item?.display_name || '').slice(0, 200),
        lat: Number(item?.lat),
        lng: Number(item?.lon),
        source: 'nominatim',
      }))
      .filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng))
      .filter((item) => ccList.length === 0 || isCoordInCountryBounds(item.lat, item.lng, ccList, customBbox));
    return filterAndRankHits(mapped, { query: q, anchor, refLat: biasLat, refLon: biasLon, enforceMaxKm }).slice(0, limit);
  };

  if (anchor && anchor.isSubRegion && Number.isFinite(Number(anchor.localKm))) {
    const boundedHits = await runFetch(true);
    if (boundedHits.length > 0) return boundedHits;
  }
  return runFetch(false);
}

export async function searchWikipediaGeo(
  query,
  {
    countryCode = '',
    countryCodes = null,
    customBbox = null,
    anchor = null,
    biasLat = null,
    biasLon = null,
    limit = 5,
    fetchImpl = fetch,
  } = {},
) {
  const q = String(query || '').trim();
  if (!q) return [];
  const ccList = normalizeCountryCodesList(countryCodes || countryCode);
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
    if (ccList.length > 0 && !isCoordInCountryBounds(lat, lng, ccList, customBbox)) {
      continue;
    }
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
  return filterAndRankHits(out, {
    query: q,
    anchor,
    refLat: biasLat,
    refLon: biasLon,
    enforceMaxKm: Boolean(anchor && Number.isFinite(anchor.maxKm)),
  });
}

export async function searchPlacesCombined(
  query,
  {
    countryCode = '',
    countryCodes = null,
    customBbox = null,
    biasLat = null,
    biasLon = null,
    anchor = null,
    enforceMaxKm = false,
    limit = 6,
    fetchImpl = fetch,
  } = {},
) {
  const q = String(query || '').trim();
  if (!q) return [];
  const ccList = normalizeCountryCodesList(countryCodes || countryCode);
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
    pushAll(await searchPhotonPlaces(q, {
      countryCode,
      countryCodes: ccList,
      customBbox,
      anchor,
      enforceMaxKm,
      biasLat,
      biasLon,
      limit,
      fetchImpl,
    }));
  } catch {
    // Continue to next engine
  }
  if (merged.length < limit) {
    try {
      pushAll(await searchNominatimPlaces(q, {
        countryCode,
        countryCodes: ccList,
        customBbox,
        anchor,
        enforceMaxKm,
        biasLat,
        biasLon,
        limit,
        fetchImpl,
      }));
    } catch {
      // Continue to Wikipedia fallback
    }
  }
  if (merged.length < 3 || /[\u4e00-\u9fff]/.test(q)) {
    try {
      pushAll(await searchWikipediaGeo(q, {
        countryCode,
        countryCodes: ccList,
        customBbox,
        anchor,
        biasLat,
        biasLon,
        limit: 4,
        fetchImpl,
      }));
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
  dynamicScopeCache.clear();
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
    tripTitle = '',
    dayTitle = '',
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

  const scope = await resolveStopGeoScope(stop, { dayTitle, tripDestination, tripTitle, fetchImpl });
  const { queries, countryCode, countryCodes, anchor, customBbox } = buildGeocodeQueries(stop, {
    tripDestination,
    tripTitle,
    dayTitle,
    contextPlace,
    resolvedScope: scope,
  });

  // Ignore polluted bias coordinates outside target country or beyond plausible anchor radius
  let effectiveBiasLat = Number.isFinite(Number(biasLat)) ? Number(biasLat) : null;
  let effectiveBiasLon = Number.isFinite(Number(biasLon)) ? Number(biasLon) : null;
  if (effectiveBiasLat !== null && effectiveBiasLon !== null) {
    const outOfCountry = countryCodes.length > 0 && !isCoordInCountryBounds(effectiveBiasLat, effectiveBiasLon, countryCodes, customBbox);
    const tooFar = anchor && Number.isFinite(anchor.maxKm) && haversineKm({ lat: effectiveBiasLat, lng: effectiveBiasLon }, anchor) > anchor.maxKm;
    if (outOfCountry || tooFar) {
      effectiveBiasLat = anchor?.lat ?? null;
      effectiveBiasLon = anchor?.lng ?? null;
    }
  } else {
    effectiveBiasLat = anchor?.lat ?? null;
    effectiveBiasLon = anchor?.lng ?? null;
  }

  const enforceMaxKm = Boolean(anchor && anchor.isSubRegion);
  const scopeKey = `${countryCode}:${anchor?.label || ''}`;
  const checkCache = (engine, q) => {
    const key = `${engine}:${scopeKey}:${q.toLowerCase()}`;
    return geocodeCache.has(key) ? { hit: true, val: geocodeCache.get(key), key } : { hit: false, val: null, key };
  };

  // Pass 1: Photon (fast fuzzy OSM Elasticsearch with strict country & sub-region checks)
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
        countryCodes,
        customBbox,
        anchor,
        enforceMaxKm,
        biasLat: effectiveBiasLat,
        biasLon: effectiveBiasLon,
        limit: 5,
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

  // Pass 2: Nominatim (viewbox bounded local search first, then country-scoped relaxed search)
  for (const q of queries.slice(0, 2)) {
    const c = checkCache('nominatim', q);
    if (c.hit) {
      if (c.val) return { ok: true, ...c.val, matchedQuery: q, engine: 'nominatim', fromCache: true };
      continue;
    }
    lastNominatimNetMs = await paceRequest(lastNominatimNetMs, nominatimDelayMs);
    try {
      const hits = await searchNominatimPlaces(q, {
        countryCode,
        countryCodes,
        customBbox,
        anchor,
        enforceMaxKm,
        biasLat: effectiveBiasLat,
        biasLon: effectiveBiasLon,
        limit: 5,
        fetchImpl,
      });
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

  // Pass 3: Wikipedia GeoSearch (country bounding box + anchor distance guard)
  for (const q of queries.slice(0, 2)) {
    const c = checkCache('wiki', q);
    if (c.hit) {
      if (c.val) return { ok: true, ...c.val, matchedQuery: q, engine: 'wikipedia', fromCache: true };
      continue;
    }
    try {
      const hits = await searchWikipediaGeo(q, {
        countryCode,
        countryCodes,
        customBbox,
        anchor,
        biasLat: effectiveBiasLat,
        biasLon: effectiveBiasLon,
        limit: 5,
        fetchImpl,
      });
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
        tripTitle,
        dayTitle,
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
