import { sanitizeHttpUrl } from './securityUtils.mjs';
import { haversineKm, totalRouteDistanceKm } from './tripScheduler.mjs';
import { addDaysIso } from './tripTools.mjs';

export const VERDICT_META = {
  unvisited: { label: '尚未去過', emoji: '📌', bg: '#F2EFE9', text: '#5A4A36' },
  priority: { label: '下次優先', emoji: '🔥', bg: '#FEF0E6', text: '#B54708' },
  visited: { label: '已踩點', emoji: '✅', bg: '#E7F3F2', text: '#0E5A5A' },
  revisit: { label: '必二訪', emoji: '🔄', bg: '#E6F4EA', text: '#137333' },
  avoid: { label: '避雷', emoji: '⚠️', bg: '#FDECE8', text: '#A63A28' },
};

export const BACKUP_REASONS = {
  rain: '☔ 雨天備案',
  crowd: '🍜 客滿替代',
  energy: '👟 體力彈性',
  spare: '✨ 遺珠口袋',
};

export const EXTRAS_ITEM_ID = '__tc_extras_v1__';
export const EXTRAS_SYS_KIND = 'trip_extras_v1';

const STAMP_HEADER_RE =
  /^【踩點:(下次優先|已踩點|必二訪|避雷)(?:\|([1-5])★)?(?:\|(20\d{2}-\d{2}-\d{2}))?】\s*/;

const LABEL_TO_VERDICT = {
  下次優先: 'priority',
  已踩點: 'visited',
  必二訪: 'revisit',
  避雷: 'avoid',
};

const VERDICT_TO_LABEL = {
  priority: '下次優先',
  visited: '已踩點',
  revisit: '必二訪',
  avoid: '避雷',
};

const DEFAULT_ADD_SLOTS = ['09:30', '11:30', '13:30', '15:30', '17:30', '19:30', '21:00'];

function makeShortId(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Parses an optional structured visit stamp header at the top of `spot.notes`.
 * Format: 【踩點:必二訪|5★|2026-12-25】
 */
export function parseSpotVisitMeta(rawNotes) {
  const text = String(rawNotes || '').trim();
  const match = text.match(STAMP_HEADER_RE);
  if (!match) {
    return {
      verdict: 'unvisited',
      visited: false,
      priorityNext: false,
      rating: 0,
      visitedDate: '',
      cleanNotes: text,
    };
  }
  const verdict = LABEL_TO_VERDICT[match[1]] || 'unvisited';
  const rating = match[2] ? Number(match[2]) : 0;
  const visitedDate = match[3] || '';
  const cleanNotes = text.slice(match[0].length).trim();
  return {
    verdict,
    visited: verdict === 'visited' || verdict === 'revisit' || verdict === 'avoid',
    priorityNext: verdict === 'priority',
    rating: Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : 0,
    visitedDate,
    cleanNotes,
  };
}

/**
 * Writes (or clears) a human-readable visit stamp header while preserving user notes.
 */
export function applySpotVisitMeta(cleanNotes, meta = {}) {
  const stripped = String(cleanNotes || '').trim().replace(STAMP_HEADER_RE, '').trim();
  const verdict = Object.prototype.hasOwnProperty.call(VERDICT_TO_LABEL, meta.verdict)
    ? meta.verdict
    : 'unvisited';

  if (verdict === 'unvisited') {
    return stripped.slice(0, 980);
  }

  const parts = [VERDICT_TO_LABEL[verdict]];
  const rawRating = Math.round(Number(meta.rating) || 0);
  if (verdict !== 'priority' && rawRating >= 1 && rawRating <= 5) {
    parts.push(`${rawRating}★`);
  }
  const rawDate = String(meta.visitedDate || '').trim();
  if (/^20\d{2}-\d{2}-\d{2}$/.test(rawDate)) {
    parts.push(rawDate);
  }
  const header = `【踩點:${parts.join('|')}】`;
  return (stripped ? `${header}\n${stripped}` : header).slice(0, 980);
}

export function matchesSpotVisitFilter(spot, filterKey = 'all') {
  if (!filterKey || filterKey === 'all') return true;
  const meta = parseSpotVisitMeta(spot?.notes || '');
  if (filterKey === 'unvisited') return !meta.visited;
  if (filterKey === 'priority') return meta.verdict === 'priority';
  if (filterKey === 'revisit') return meta.verdict === 'revisit';
  if (filterKey === 'visited') return meta.visited;
  return true;
}

function normalizeMemoriesObj(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const dayHighlights = {};
  if (src.dayHighlights && typeof src.dayHighlights === 'object') {
    for (const [k, v] of Object.entries(src.dayHighlights)) {
      if (!v || typeof v !== 'object') continue;
      const mvp = String(v.mvp || '').trim().slice(0, 120);
      const quote = String(v.quote || '').trim().slice(0, 260);
      if (mvp || quote) dayHighlights[String(k)] = { mvp, quote };
    }
  }
  return {
    sharedAlbumUrl: sanitizeHttpUrl(String(src.sharedAlbumUrl || '').trim()),
    summaryNote: String(src.summaryNote || '').trim().slice(0, 600),
    dayHighlights,
  };
}

function normalizeDatePollObj(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const options = Array.isArray(src.options)
    ? src.options
        .filter((o) => o && typeof o === 'object' && o.id)
        .map((o) => ({
          id: String(o.id),
          startDate: String(o.startDate || '').trim().slice(0, 12),
          endDate: String(o.endDate || '').trim().slice(0, 12),
          label: String(o.label || '').trim().slice(0, 60),
          votes: o.votes && typeof o.votes === 'object' ? { ...o.votes } : {},
        }))
    : [];
  return { options };
}

function isExtrasEnvelopeItem(item) {
  return Boolean(
    item &&
      typeof item === 'object' &&
      (item._sysKind === EXTRAS_SYS_KIND || item.id === EXTRAS_ITEM_ID),
  );
}

/**
 * Hydrates backupStops, datePoll, and memories stored inside the hidden checklist envelope
 * so existing Google Sheets schemas work with zero backend changes or data migration.
 */
export function unpackTripFromSave(rawTrip) {
  if (!rawTrip || typeof rawTrip !== 'object') return rawTrip;
  const rawChecklist = Array.isArray(rawTrip.checklist) ? rawTrip.checklist : [];
  const normalChecklist = [];
  let envelope = null;
  for (const item of rawChecklist) {
    if (isExtrasEnvelopeItem(item)) {
      envelope = item;
    } else if (item && typeof item === 'object') {
      normalChecklist.push(item);
    }
  }

  const directBackup = Array.isArray(rawTrip.backupStops) && rawTrip.backupStops.length > 0
    ? rawTrip.backupStops
    : null;
  const backupStops = (directBackup || (Array.isArray(envelope?.backupStops) ? envelope.backupStops : []))
    .filter((b) => b && typeof b === 'object')
    .map((b) => ({ ...b }));

  const directPoll = rawTrip.datePoll && Array.isArray(rawTrip.datePoll.options) && rawTrip.datePoll.options.length > 0
    ? rawTrip.datePoll
    : null;
  const datePoll = normalizeDatePollObj(directPoll || envelope?.datePoll);

  const directMem = rawTrip.memories && typeof rawTrip.memories === 'object'
    ? normalizeMemoriesObj(rawTrip.memories)
    : null;
  const hasDirectMem = Boolean(
    directMem && (directMem.sharedAlbumUrl || directMem.summaryNote || Object.keys(directMem.dayHighlights).length > 0),
  );
  const memories = hasDirectMem ? directMem : normalizeMemoriesObj(envelope?.memories);

  return {
    ...rawTrip,
    checklist: normalChecklist,
    backupStops,
    datePoll,
    memories,
  };
}

/**
 * Packs backupStops, datePoll, and memories into a single trailing checklist envelope item
 * without mutating the caller's trip object or checklist array.
 */
export function packTripForSave(trip) {
  if (!trip || typeof trip !== 'object') return trip;
  const cleanChecklist = (Array.isArray(trip.checklist) ? trip.checklist : []).filter(
    (item) => !isExtrasEnvelopeItem(item),
  );
  const backupStops = Array.isArray(trip.backupStops) ? trip.backupStops.map((b) => ({ ...b })) : [];
  const datePoll = normalizeDatePollObj(trip.datePoll);
  const memories = normalizeMemoriesObj(trip.memories);

  const hasExtras =
    backupStops.length > 0 ||
    datePoll.options.length > 0 ||
    Boolean(memories.sharedAlbumUrl) ||
    Boolean(memories.summaryNote) ||
    Object.keys(memories.dayHighlights).length > 0;

  const nextChecklist = hasExtras
    ? [
        ...cleanChecklist,
        {
          id: EXTRAS_ITEM_ID,
          _sysKind: EXTRAS_SYS_KIND,
          title: '[系統擴充資料]',
          category: 'todo',
          assignee: '',
          done: true,
          backupStops,
          datePoll,
          memories,
        },
      ]
    : cleanChecklist;

  const cloned = { ...trip, checklist: nextChecklist };
  delete cloned.backupStops;
  delete cloned.datePoll;
  delete cloned.memories;
  return cloned;
}

function nextTimeSlotForDay(stops, category) {
  if (category === 'stay') return '19:30';
  const nonStay = (Array.isArray(stops) ? stops : []).filter((s) => s && s.category !== 'stay');
  if (nonStay.length === 0) return DEFAULT_ADD_SLOTS[0];
  const lastSlot = String(nonStay[nonStay.length - 1]?.timeSlot || '');
  const m = lastSlot.match(/^(\d{1,2}):(\d{2})$/);
  if (m) {
    const nextHr = Math.min(22, Number(m[1]) + 2);
    return `${String(nextHr).padStart(2, '0')}:${m[2]}`;
  }
  return DEFAULT_ADD_SLOTS[Math.min(nonStay.length, DEFAULT_ADD_SLOTS.length - 1)] || '18:00';
}

export function buildStopFromSpotOrInput(input = {}, defaultDest = '') {
  const visitMeta = parseSpotVisitMeta(input.notes || input.summary || '');
  const hasCoords = Boolean(
    input.hasCoords &&
      Number.isFinite(Number(input.lat)) &&
      Number.isFinite(Number(input.lng)) &&
      !(Number(input.lat) === 0 && Number(input.lng) === 0),
  );
  const category = ['food', 'sight', 'stay', 'experience', 'shopping'].includes(input.category)
    ? input.category
    : 'sight';
  const rawTime = String(input.timeSlot || '').trim();
  const timeSlot = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : '';
  return {
    id: String(input.id || makeShortId('stp')),
    spotId: String(input.spotId || (input.circleId ? input.id : '') || ''),
    title: String(input.title || '未命名景點').trim().slice(0, 120) || '未命名景點',
    category,
    destination: String(input.destination || defaultDest || '').trim().slice(0, 60),
    timeSlot: timeSlot || '09:30',
    durationMins: Number(input.durationMins) || (category === 'food' ? 75 : category === 'stay' ? 60 : 90),
    transportNote: String(input.transportNote || '').trim().slice(0, 140),
    notes: visitMeta.cleanNotes.slice(0, 300),
    address: String(input.address || '').trim().slice(0, 200),
    placeId: String(input.placeId || ''),
    sourceUrl: sanitizeHttpUrl(String(input.sourceUrl || '')),
    hasCoords,
    lat: hasCoords ? Number(input.lat) : 0,
    lng: hasCoords ? Number(input.lng) : 0,
    locked: Boolean(input.locked),
  };
}

/**
 * Inserts a new stop into an existing trip day, keeping trailing stays at the end.
 */
export function appendStopToTripDay(trip, dayIdx, stopInput) {
  const day = trip?.days?.[dayIdx];
  if (!day) return null;
  if (!Array.isArray(day.stops)) day.stops = [];
  const hasExplicitTime = /^\d{2}:\d{2}$/.test(String(stopInput?.timeSlot || '').trim());
  const built = buildStopFromSpotOrInput(
    {
      ...stopInput,
      id: stopInput?.id || makeShortId('stp'),
      timeSlot: hasExplicitTime ? stopInput.timeSlot : nextTimeSlotForDay(day.stops, stopInput?.category),
    },
    trip.destination || '',
  );

  if (built.category !== 'stay' && day.stops.length > 0 && day.stops[day.stops.length - 1]?.category === 'stay') {
    day.stops.splice(day.stops.length - 1, 0, built);
  } else {
    day.stops.push(built);
  }
  return built;
}

export function stashStopToBackup(trip, dayIdx, stopIdx, reason = 'rain') {
  const day = trip?.days?.[dayIdx];
  if (!day || !Array.isArray(day.stops) || !day.stops[stopIdx]) return null;
  const [removed] = day.stops.splice(stopIdx, 1);
  if (!Array.isArray(trip.backupStops)) trip.backupStops = [];
  const safeReason = Object.prototype.hasOwnProperty.call(BACKUP_REASONS, reason) ? reason : 'rain';
  const entry = {
    ...removed,
    id: removed.id || makeShortId('bak'),
    reason: safeReason,
  };
  trip.backupStops.push(entry);
  return entry;
}

export function addSpotDirectlyToBackup(trip, spotOrInput, reason = 'spare') {
  if (!trip) return null;
  if (!Array.isArray(trip.backupStops)) trip.backupStops = [];
  const built = buildStopFromSpotOrInput(
    {
      ...spotOrInput,
      id: makeShortId('bak'),
      spotId: spotOrInput?.spotId || (spotOrInput?.circleId ? spotOrInput.id : ''),
    },
    trip.destination || '',
  );
  const titleKey = built.title.toLowerCase();
  const exists = trip.backupStops.some(
    (b) => (built.spotId && b.spotId === built.spotId) || String(b.title || '').trim().toLowerCase() === titleKey,
  );
  if (exists) return null;
  const safeReason = Object.prototype.hasOwnProperty.call(BACKUP_REASONS, reason) ? reason : 'spare';
  const entry = { ...built, reason: safeReason };
  trip.backupStops.push(entry);
  return entry;
}

export function promoteBackupToDay(trip, backupId, dayIdx) {
  if (!trip || !Array.isArray(trip.backupStops)) return null;
  const bIdx = trip.backupStops.findIndex((b) => b.id === backupId);
  if (bIdx < 0 || !trip.days?.[dayIdx]) return null;
  const [item] = trip.backupStops.splice(bIdx, 1);
  const clean = { ...item };
  delete clean.reason;
  return appendStopToTripDay(trip, dayIdx, clean);
}

/**
 * Swaps a backup item with a target stop on `dayIdx`, preserving the target stop's timeSlot.
 */
export function swapBackupWithDayStop(trip, backupId, dayIdx, targetStopIdx) {
  const day = trip?.days?.[dayIdx];
  if (!trip || !Array.isArray(trip.backupStops) || !day || !Array.isArray(day.stops)) return null;
  const bIdx = trip.backupStops.findIndex((b) => b.id === backupId);
  const target = day.stops[targetStopIdx];
  if (bIdx < 0 || !target) return null;

  const [incoming] = trip.backupStops.splice(bIdx, 1);
  const preservedSlot = target.timeSlot || incoming.timeSlot || '09:30';
  const placed = {
    ...incoming,
    timeSlot: preservedSlot,
  };
  delete placed.reason;

  const replacedBackup = {
    ...target,
    reason: 'spare',
  };
  day.stops[targetStopIdx] = placed;
  trip.backupStops.push(replacedBackup);
  return { placed, replacedBackup };
}

function formatLocalIsoDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function diffIsoDays(fromIso, toIso) {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

export function computeLiveTripFocus(trip, now = new Date()) {
  const empty = {
    isLiveToday: false,
    isUpcoming: false,
    dayIdx: 0,
    dayNumber: 1,
    todayIso: formatLocalIsoDate(now),
    nextStopIdx: 0,
    nextStop: null,
    daysUntilStart: 0,
  };
  if (!trip || !/^20\d{2}-\d{2}-\d{2}$/.test(String(trip.startDate || '').trim())) {
    return empty;
  }
  const days = Array.isArray(trip.days) ? trip.days : [];
  const totalDays = Math.max(1, Number(trip.daysCount) || 1, days.length);
  const startIso = String(trip.startDate).trim();
  const endIso = addDaysIso(startIso, totalDays - 1);
  const todayIso = formatLocalIsoDate(now);

  if (todayIso < startIso) {
    return {
      ...empty,
      isUpcoming: true,
      daysUntilStart: Math.max(1, diffIsoDays(todayIso, startIso)),
    };
  }
  if (todayIso > endIso) {
    return empty;
  }

  const dayIdx = Math.max(0, Math.min(Math.max(0, days.length - 1), diffIsoDays(startIso, todayIso)));
  const day = days[dayIdx];
  const stops = Array.isArray(day?.stops) ? day.stops : [];
  const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  let nextStopIdx = stops.findIndex((s) => /^\d{2}:\d{2}$/.test(String(s?.timeSlot || '')) && s.timeSlot >= nowHHMM);
  if (nextStopIdx < 0 && stops.length > 0) nextStopIdx = stops.length - 1;

  return {
    isLiveToday: true,
    isUpcoming: false,
    dayIdx,
    dayNumber: dayIdx + 1,
    todayIso,
    nextStopIdx: Math.max(0, nextStopIdx),
    nextStop: nextStopIdx >= 0 ? stops[nextStopIdx] || null : null,
    daysUntilStart: 0,
  };
}

/**
 * Generates localized show-to-driver card text & Web Speech API language code.
 */
export function buildDriverCardSpec(item = {}, destinationHint = '') {
  const title = String(item.title || '').trim();
  const address = String(item.address || '').trim();
  const haystack = `${destinationHint || ''} ${item.destination || ''} ${address} ${title}`;

  let lang = 'en-US';
  let regionLabel = '🌍 國際英文問路卡';
  let greeting = 'Hello! Could you please take me to this address? 🙏';
  let subGreeting = '您好，麻煩載我到這個地點';

  if (/日本|東京|大阪|京都|北海道|沖繩|福岡|名古屋|奈良|神戶|箱根|河口湖|札幌|仙台|廣島|金澤|輕井澤|Japan|Tokyo|Kyoto|Osaka/i.test(haystack) || /[\u3040-\u30ff]/.test(haystack)) {
    lang = 'ja-JP';
    regionLabel = '🇯🇵 日本問路／乘車卡';
    greeting = '運転手さん、ここまでお願いします 🙏';
  } else if (/韓國|首爾|釜山|濟州|大邱|仁川|Korea|Seoul|Busan|Jeju/i.test(haystack) || /[\uac00-\ud7af]/.test(haystack)) {
    lang = 'ko-KR';
    regionLabel = '🇰🇷 韓國問路／乘車卡';
    greeting = '기사님, 여기로 가주세요 🙏';
  } else if (/西班牙|巴塞隆納|馬德里|朝聖|聖地牙哥|塞維亞|格拉納達|薩里亞|畢爾包|Spain|Barcelona|Madrid|Santiago|Sevilla|Sarria/i.test(haystack)) {
    lang = 'es-ES';
    regionLabel = '🇪🇸 西語問路／乘車卡';
    greeting = 'Por favor, ¿me puede llevar a esta dirección? 🙏';
  } else if (/法國|巴黎|尼斯|里昂|南法|馬賽|波爾多|France|Paris|Nice|Lyon/i.test(haystack)) {
    lang = 'fr-FR';
    regionLabel = '🇫🇷 法語問路／乘車卡';
    greeting = 'Bonjour, pouvez-vous m’emmener à cette adresse, s’il vous plaît ? 🙏';
  } else if (/泰國|曼谷|清邁|普吉|華欣|芭達雅|Thailand|Bangkok|Chiang Mai|Phuket/i.test(haystack) || /[\u0e00-\u0e7f]/.test(haystack)) {
    lang = 'th-TH';
    regionLabel = '🇹🇭 泰語問路／乘車卡';
    greeting = 'ช่วยไปส่งตามที่อยู่นี้หน่อยครับ/ค่ะ 🙏';
  } else if (/越南|河內|胡志明|峴港|富國島|會安|Vietnam|Hanoi|Saigon|Da Nang/i.test(haystack)) {
    lang = 'vi-VN';
    regionLabel = '🇻🇳 越語問路／乘車卡';
    greeting = 'Làm ơn chở tôi đến địa chỉ này giúp nhé 🙏';
  } else if (
    /台灣|臺灣|台北|臺北|新北|桃園|台中|臺中|台南|臺南|高雄|新竹|苗栗|彰化|南投|雲林|嘉義|屏東|宜蘭|花蓮|台東|臺東|基隆|澎湖|金門|馬祖|香港|澳門|Taiwan|Taipei|Taoyuan|Tainan|Kaohsiung/i.test(haystack) ||
    (/[\u4e00-\u9fff]/.test(address) && !/[A-Za-z]{4,}/.test(address))
  ) {
    lang = 'zh-TW';
    regionLabel = '🇹🇼 問路／乘車大字卡';
    greeting = '司機大哥／店員您好，麻煩帶我到這個地點 🙏';
    subGreeting = '';
  }

  const hasCoords = Boolean(
    item.hasCoords &&
      Number.isFinite(Number(item.lat)) &&
      Number.isFinite(Number(item.lng)) &&
      !(Number(item.lat) === 0 && Number(item.lng) === 0),
  );
  const coordsText = hasCoords ? `${Number(item.lat).toFixed(5)}, ${Number(item.lng).toFixed(5)}` : '';
  const navQuery = hasCoords ? `${item.lat},${item.lng}` : address || title;
  const navUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(navQuery)}`;
  const speechText = address ? `${greeting.replace('🙏', '').trim()} ${title}. ${address}` : `${greeting.replace('🙏', '').trim()} ${title}`;

  return {
    lang,
    regionLabel,
    greeting,
    subGreeting,
    title: title || '目的地',
    address,
    coordsText,
    speechText,
    navUrl,
  };
}

function weightedPick(candidates, weightFn, rng = Math.random) {
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0];
  const weights = candidates.map((c) => Math.max(0.1, weightFn(c)));
  const total = weights.reduce((sum, w) => sum + w, 0);
  let cursor = rng() * total;
  for (let i = 0; i < candidates.length; i += 1) {
    cursor -= weights[i];
    if (cursor <= 0) return candidates[i];
  }
  return candidates[candidates.length - 1];
}

function scoreGachaCandidate(spot, anchorSpot) {
  const meta = parseSpotVisitMeta(spot?.notes || '');
  let w = 2 + Math.min(8, Number(spot?.voteCount) || 0) * 1.4;
  if (meta.verdict === 'priority') w += 8;
  else if (!meta.visited) w += 5;
  else if (meta.verdict === 'revisit') w += 4;
  else w *= 0.45;

  if (anchorSpot && anchorSpot.hasCoords && spot.hasCoords) {
    const dist = haversineKm(anchorSpot, spot);
    if (dist <= 5) w += 6;
    else if (dist <= 15) w += 3;
    else if (dist > 60) w *= 0.4;
  }
  return w;
}

function getGachaSlotDefs(mode) {
  if (mode === 'food_only') {
    return [{ slotLabel: '🍽️ 今日幸運美食', categories: ['food'] }];
  }
  if (mode === 'full_day') {
    return [
      { slotLabel: '🌅 上午亮點', categories: ['sight', 'experience'] },
      { slotLabel: '🍜 午餐推薦', categories: ['food'] },
      { slotLabel: '☕ 下午好去處', categories: ['sight', 'experience', 'shopping', 'food'] },
    ];
  }
  return [
    { slotLabel: '⛰️ 精選去處', categories: ['sight', 'experience', 'shopping'] },
    { slotLabel: '🍜 順路美食', categories: ['food'] },
  ];
}

/**
 * Draws a weekend outing proposal from unvisited / priority / high-vote spots,
 * automatically excluding spots marked as "avoid" (避雷).
 */
export function drawWeekendGacha(spots, options = {}) {
  const dest = options.destination || 'all';
  const mode = options.mode || 'half_day';
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;

  const eligible = (Array.isArray(spots) ? spots : []).filter((s) => {
    if (!s || !s.title) return false;
    if (dest !== 'all') {
      const sDest = String(s.destination || '待分類地區').trim() || '待分類地區';
      if (sDest !== dest) return false;
    }
    const meta = parseSpotVisitMeta(s.notes || '');
    return meta.verdict !== 'avoid';
  });

  if (eligible.length === 0) return [];

  const defs = getGachaSlotDefs(mode);
  const usedIds = new Set();
  const picks = [];

  for (const def of defs) {
    const unused = eligible.filter((s) => !usedIds.has(s.id));
    if (unused.length === 0) break;
    const catPool = unused.filter((s) => def.categories.includes(s.category || 'sight'));
    const pool = catPool.length > 0 ? catPool : unused;
    const anchor = picks.find((p) => p.spot?.hasCoords)?.spot || null;
    const chosen = weightedPick(pool, (s) => scoreGachaCandidate(s, anchor), rng);
    if (!chosen) continue;
    usedIds.add(chosen.id);
    picks.push({ slotLabel: def.slotLabel, categories: def.categories, spot: chosen });
  }
  return picks;
}

export function rerollGachaSlot(spots, currentPicks, slotIdx, options = {}) {
  const next = Array.isArray(currentPicks) ? [...currentPicks] : [];
  const target = next[slotIdx];
  if (!target) return next;
  const dest = options.destination || 'all';
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;

  const otherIds = new Set(
    next.filter((_, idx) => idx !== slotIdx).map((p) => p?.spot?.id).filter(Boolean),
  );
  const currentId = target.spot?.id || '';

  const eligible = (Array.isArray(spots) ? spots : []).filter((s) => {
    if (!s || !s.title) return false;
    if (otherIds.has(s.id)) return false;
    if (dest !== 'all') {
      const sDest = String(s.destination || '待分類地區').trim() || '待分類地區';
      if (sDest !== dest) return false;
    }
    return parseSpotVisitMeta(s.notes || '').verdict !== 'avoid';
  });

  const nonSame = eligible.filter((s) => s.id !== currentId);
  const basePool = nonSame.length > 0 ? nonSame : eligible;
  const catPool = Array.isArray(target.categories)
    ? basePool.filter((s) => target.categories.includes(s.category || 'sight'))
    : [];
  const pool = catPool.length > 0 ? catPool : basePool;
  const anchor = next.find((p, idx) => idx !== slotIdx && p?.spot?.hasCoords)?.spot || null;
  const chosen = weightedPick(pool, (s) => scoreGachaCandidate(s, anchor), rng);
  if (chosen) {
    next[slotIdx] = { ...target, spot: chosen };
  }
  return next;
}

export function upsertPollOption(trip, { startDate, endDate = '', label = '' } = {}) {
  if (!trip) return null;
  const cleanStart = String(startDate || '').trim();
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(cleanStart)) return null;
  let cleanEnd = String(endDate || '').trim();
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(cleanEnd) || cleanEnd < cleanStart) cleanEnd = '';

  if (!trip.datePoll || !Array.isArray(trip.datePoll.options)) {
    trip.datePoll = { options: [] };
  }
  const existing = trip.datePoll.options.find(
    (o) => o.startDate === cleanStart && (o.endDate || '') === cleanEnd,
  );
  if (existing) {
    if (label) existing.label = String(label).trim().slice(0, 60);
    return existing;
  }
  const opt = {
    id: makeShortId('opt'),
    startDate: cleanStart,
    endDate: cleanEnd,
    label: String(label || '').trim().slice(0, 60),
    votes: {},
  };
  trip.datePoll.options.push(opt);
  return opt;
}

export function removePollOption(trip, optionId) {
  if (!trip?.datePoll || !Array.isArray(trip.datePoll.options)) return;
  trip.datePoll.options = trip.datePoll.options.filter((o) => o.id !== optionId);
}

export function castPollVote(trip, optionId, voterName, choice) {
  const cleanName = String(voterName || '').trim().slice(0, 30);
  if (!cleanName || !['yes', 'maybe', 'no'].includes(choice)) return false;
  const opt = trip?.datePoll?.options?.find((o) => o.id === optionId);
  if (!opt) return false;
  if (!opt.votes || typeof opt.votes !== 'object') opt.votes = {};
  if (opt.votes[cleanName] === choice) {
    delete opt.votes[cleanName];
  } else {
    opt.votes[cleanName] = choice;
  }
  return true;
}

export function tallyDatePoll(datePoll) {
  const rawOptions = Array.isArray(datePoll?.options) ? datePoll.options : [];
  const allVoters = new Set();

  const tallied = rawOptions.map((opt) => {
    const yes = [];
    const maybe = [];
    const no = [];
    const votes = opt?.votes && typeof opt.votes === 'object' ? opt.votes : {};
    for (const [name, choice] of Object.entries(votes)) {
      const cleanName = String(name || '').trim();
      if (!cleanName) continue;
      allVoters.add(cleanName);
      if (choice === 'yes') yes.push(cleanName);
      else if (choice === 'maybe') maybe.push(cleanName);
      else if (choice === 'no') no.push(cleanName);
    }
    const daysSpan =
      opt.startDate && opt.endDate && opt.endDate >= opt.startDate
        ? diffIsoDays(opt.startDate, opt.endDate) + 1
        : 0;
    const score = yes.length * 10 + maybe.length * 3 - no.length * 5;
    return {
      ...opt,
      yes,
      maybe,
      no,
      daysSpan,
      score,
    };
  });

  tallied.sort((a, b) => b.score - a.score || b.yes.length - a.yes.length || a.startDate.localeCompare(b.startDate));
  const best = tallied.find((o) => o.yes.length > 0 || o.maybe.length > 0);
  return {
    options: tallied,
    winnerId: best ? best.id : '',
    totalVoters: allVoters.size,
  };
}

/**
 * Generates clean, copy-ready LINE group messages for voting, scheduling, and weekend draws.
 */
export function buildLineShareText(kind, payload = {}) {
  const appUrl = String(payload.appUrl || '').trim();

  if (kind === 'spots_top') {
    const circleName = String(payload.circleName || '旅伴圈').trim();
    const spots = [...(Array.isArray(payload.spots) ? payload.spots : [])]
      .sort((a, b) => (Number(b.voteCount) || 0) - (Number(a.voteCount) || 0))
      .slice(0, 5);
    const lines = [`🗳️ 【${circleName}】目前人氣想去清單 TOP ${spots.length}`];
    if (spots.length === 0) {
      lines.push('（目前尚未收藏景點，快丟想去的連結進來！）');
    } else {
      spots.forEach((s, i) => {
        const meta = parseSpotVisitMeta(s.notes || '');
        const tag = meta.verdict === 'priority' ? ' 🔥下次優先' : meta.verdict === 'revisit' ? ' 🔄必二訪' : '';
        lines.push(`${i + 1}. ${s.title}（${s.destination || '未分類'} · ❤️${Number(s.voteCount) || 0}）${tag}`);
      });
    }
    lines.push('', '大家有空快進旅伴圈幫喜歡的景點按「想去」或補新名單喔～');
    if (appUrl) lines.push(`👉 ${appUrl}`);
    return lines.join('\n');
  }

  if (kind === 'date_poll') {
    const title = String(payload.trip?.title || '出遊計畫').trim();
    const tally = tallyDatePoll(payload.trip?.datePoll);
    const lines = [`📅 【${title}】出遊喬時間投票！`, '大家幫我選方便的日期：'];
    tally.options.forEach((o, i) => {
      const range = o.endDate ? `${o.startDate}～${o.endDate}` : o.startDate;
      const crown = o.id === tally.winnerId ? ' 👑領先' : '';
      lines.push(`${i + 1}. ${range}${o.label ? `（${o.label}）` : ''}${crown}`);
      lines.push(`   ⭕可以(${o.yes.length}) ${o.yes.join('、') || '-'} | 🔺待定(${o.maybe.length}) | ❌不行(${o.no.length})`);
    });
    if (appUrl) lines.push('', `點這裡投票更新：${appUrl}`);
    return lines.join('\n');
  }

  if (kind === 'gacha_pick') {
    const picks = Array.isArray(payload.picks) ? payload.picks : [];
    const dest = payload.destination && payload.destination !== 'all' ? payload.destination : '口袋名單';
    const lines = [`🎲 週末去哪兒？幫大家抽出【${dest}】提案：`];
    picks.forEach((p) => {
      lines.push(`${p.slotLabel}：${p.spot?.title || ''}${p.spot?.address ? `（${p.spot.address}）` : ''}`);
    });
    lines.push('', '覺得這個組合可以嗎？喊 +1 我們就出發！');
    if (appUrl) lines.push(`👉 ${appUrl}`);
    return lines.join('\n');
  }

  // Default: trip_digest
  const trip = payload.trip || {};
  const days = Array.isArray(trip.days) ? trip.days : [];
  const totalDays = Math.max(1, Number(trip.daysCount) || 1, days.length);
  const lines = [
    `🧳 【${trip.title || '共同出遊計畫'}】`,
    `📍 ${trip.destination || '共同出遊'} · ${totalDays} 天${trip.startDate ? ` · ${trip.startDate} 出發` : ''}`,
    '',
  ];
  days.slice(0, 7).forEach((d) => {
    const summary = (d.stops || []).slice(0, 4).map((s) => s.title).join(' → ');
    lines.push(`Day ${d.dayNumber}：${summary || '自由安排'}`);
  });
  if (days.length > 7) {
    lines.push(`（共 ${days.length} 天，其餘行程請見下方手冊）`);
  }
  if (payload.guideUrl) {
    lines.push('', `📱 長輩免登入大字手冊：${payload.guideUrl}`);
  } else if (appUrl) {
    lines.push('', `👉 開啟旅伴圈查看完整地圖：${appUrl}`);
  }
  return lines.join('\n');
}

export function computeCirclePassport(circle, circleSpots = [], circleTrips = []) {
  const spots = Array.isArray(circleSpots) ? circleSpots : [];
  const trips = Array.isArray(circleTrips) ? circleTrips : [];

  let visitedCount = 0;
  let unvisitedCount = 0;
  let priorityCount = 0;
  const revisitSpots = [];
  const destSet = new Set();

  for (const s of spots) {
    const d = String(s?.destination || '').trim();
    if (d && d !== '待分類地區' && d !== '未分類地區') destSet.add(d);
    const meta = parseSpotVisitMeta(s?.notes || '');
    if (meta.visited) visitedCount += 1;
    else unvisitedCount += 1;
    if (meta.verdict === 'priority') priorityCount += 1;
    if (meta.verdict === 'revisit') {
      revisitSpots.push({ id: s.id, title: s.title, destination: d || '未分類', rating: meta.rating });
    }
  }

  let totalTripDays = 0;
  let totalRouteKm = 0;
  for (const tr of trips) {
    const td = String(tr?.destination || '').trim();
    if (td && td !== '共同出遊' && td !== '未分類') destSet.add(td);
    const days = Array.isArray(tr?.days) ? tr.days : [];
    totalTripDays += Math.max(1, Number(tr?.daysCount) || 1, days.length);
    for (const day of days) {
      totalRouteKm += totalRouteDistanceKm(Array.isArray(day?.stops) ? day.stops : []);
    }
  }

  revisitSpots.sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title, 'zh-Hant'));

  return {
    circleName: String(circle?.name || '旅伴圈'),
    circleEmoji: String(circle?.emoji || '🧭'),
    spotsCount: spots.length,
    visitedCount,
    unvisitedCount,
    priorityCount,
    revisitSpots,
    destinations: [...destSet],
    tripsCount: trips.length,
    totalTripDays,
    totalRouteKm: Math.round(totalRouteKm * 10) / 10,
  };
}

/**
 * Splits unused backup stops from a finished trip into:
 * - existing spots to update with verdict='priority'
 * - new standalone spots to add into the circle library with verdict='priority'
 */
export function buildRolloverUpdatesFromBackups(trip, circleSpots = []) {
  const backups = Array.isArray(trip?.backupStops) ? trip.backupStops : [];
  const spotById = new Map();
  const spotByTitle = new Map();
  for (const s of Array.isArray(circleSpots) ? circleSpots : []) {
    if (!s) continue;
    if (s.id) spotById.set(s.id, s);
    if (s.title) spotByTitle.set(String(s.title).trim().toLowerCase(), s);
  }

  const toUpdate = [];
  const toCreate = [];
  const seenUpdateIds = new Set();
  const seenCreateTitles = new Set();

  for (const b of backups) {
    if (!b || !b.title) continue;
    const titleKey = String(b.title).trim().toLowerCase();
    const matched = (b.spotId && spotById.get(b.spotId)) || spotByTitle.get(titleKey) || null;
    if (matched) {
      if (!seenUpdateIds.has(matched.id)) {
        seenUpdateIds.add(matched.id);
        const meta = parseSpotVisitMeta(matched.notes || '');
        if (!meta.visited) {
          toUpdate.push({
            spot: matched,
            nextNotes: applySpotVisitMeta(meta.cleanNotes, { verdict: 'priority' }),
          });
        }
      }
    } else if (!seenCreateTitles.has(titleKey)) {
      seenCreateTitles.add(titleKey);
      toCreate.push({
        title: String(b.title).trim().slice(0, 120),
        destination: String(b.destination || trip.destination || '待分類地區').trim().slice(0, 60),
        category: b.category || 'sight',
        sourceUrl: sanitizeHttpUrl(b.sourceUrl || ''),
        imageUrl: '',
        summary: `從「${trip.title || '出遊計畫'}」備案口袋轉回，下次優先去！`,
        notes: applySpotVisitMeta(b.notes || '', { verdict: 'priority' }),
        address: String(b.address || '').slice(0, 200),
        hasCoords: Boolean(b.hasCoords),
        lat: Number(b.lat) || 0,
        lng: Number(b.lng) || 0,
      });
    }
  }

  return { toUpdate, toCreate };
}
