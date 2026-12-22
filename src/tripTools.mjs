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
