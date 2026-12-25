/**
 * Dual-engine storage adapter:
 * 1. Local Mode (localStorage): instant out-of-the-box experience with zero setup.
 * 2. Cloud Sheet Mode (Google Apps Script Web App): hardened shared spreadsheet
 *    using Content-Type: text/plain;charset=utf-8 to avoid CORS preflight failures.
 */

import { packTripForSave, unpackTripFromSave } from './retentionTools.mjs';

const CONFIG_KEY = 'tripcircle_cloud_config_v2';
const LOCAL_DATA_KEY = 'tripcircle_local_data_v2';
const GUIDE_CACHE_PREFIX = 'tripcircle_guide_cache_v1_';

function makeId(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

function getDefaultLocalData() {
  return {
    circles: [
      { id: 'cir-family', name: '家庭旅遊圈', emoji: '👨‍👩‍👧‍👦', description: '和家人一起收藏慢活好去處', allowedEmailsCsv: '' },
      { id: 'cir-friends', name: '好友出遊團', emoji: '🧳', description: '週末輕旅行與美食口袋名單', allowedEmailsCsv: '' },
      { id: 'cir-solo', name: '個人私藏', emoji: '🧭', description: '自己想慢慢收集的靈感清單', allowedEmailsCsv: '' },
    ],
    // Generic conceptual sample cards (no fabricated Google Maps addresses/ratings/coordinates)
    spots: [
      {
        id: 'spt-1',
        circleId: 'cir-family',
        authorName: '範例',
        authorId: 'local-demo',
        title: '森林步道慢活半日遊',
        destination: '山區',
        category: 'sight',
        sourceUrl: '',
        imageUrl: '',
        summary: '平緩林道散步與觀景台休憩，適合帶長輩同行。',
        notes: '記得帶薄外套與保溫水壺',
        address: '',
        hasCoords: false,
        lat: 0,
        lng: 0,
        voterIds: ['local-me', 'demo-1', 'demo-2'],
        voteCount: 3,
      },
      {
        id: 'spt-2',
        circleId: 'cir-family',
        authorName: '範例',
        authorId: 'local-demo',
        title: '在地家常菜合菜餐廳',
        destination: '市區',
        category: 'food',
        sourceUrl: '',
        imageUrl: '',
        summary: '可預訂圓桌包廂，口味清淡不油膩。',
        notes: '出發前兩週先打電話訂位',
        address: '',
        hasCoords: false,
        lat: 0,
        lng: 0,
        voterIds: ['local-me', 'demo-1'],
        voteCount: 2,
      },
      {
        id: 'spt-3',
        circleId: 'cir-family',
        authorName: '範例',
        authorId: 'local-demo',
        title: '景觀溫泉旅宿（含早晚餐）',
        destination: '山區',
        category: 'stay',
        sourceUrl: '',
        imageUrl: '',
        summary: '電梯直達客房，長輩上下樓免煩惱。',
        notes: '比較雙床房型與退房時間',
        address: '',
        hasCoords: false,
        lat: 0,
        lng: 0,
        voterIds: ['local-me', 'demo-1', 'demo-2', 'demo-3'],
        voteCount: 4,
      },
      {
        id: 'spt-4',
        circleId: 'cir-friends',
        authorName: '範例',
        authorId: 'local-demo',
        title: '海邊露營看日出',
        destination: '海岸',
        category: 'experience',
        sourceUrl: '',
        imageUrl: '',
        summary: '提前確認營位與天幕裝備分工。',
        notes: '',
        address: '',
        hasCoords: false,
        lat: 0,
        lng: 0,
        voterIds: ['local-me'],
        voteCount: 1,
      },
    ],
    comments: [
      {
        id: 'cmt-1',
        spotId: 'spt-1',
        circleId: 'cir-family',
        authorId: 'demo-1',
        authorName: '家人',
        text: '這條步道坡度很溫和，大家都可以輕鬆走！',
        createdAt: new Date().toISOString(),
      },
    ],
    trips: [],
  };
}

export function loadConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) {
      return {
        mode: 'local',
        scriptUrl: '',
        passcode: '',
        displayName: '我',
        memberId: makeId('usr'),
        idToken: '',
      };
    }
    const parsed = JSON.parse(raw);
    return {
      mode: parsed.mode === 'cloud' && parsed.scriptUrl ? 'cloud' : 'local',
      scriptUrl: String(parsed.scriptUrl || ''),
      passcode: String(parsed.passcode || ''),
      displayName: String(parsed.displayName || '我'),
      memberId: String(parsed.memberId || makeId('usr')),
      idToken: String(parsed.idToken || ''),
    };
  } catch {
    return {
      mode: 'local',
      scriptUrl: '',
      passcode: '',
      displayName: '我',
      memberId: makeId('usr'),
      idToken: '',
    };
  }
}

export function saveConfig(cfg) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
}

function hydrateDataTrips(data) {
  if (!data || typeof data !== 'object') return data;
  if (Array.isArray(data.trips)) {
    return { ...data, trips: data.trips.map((tr) => unpackTripFromSave(tr)) };
  }
  return data;
}

export function loadLocalData() {
  try {
    const raw = localStorage.getItem(LOCAL_DATA_KEY);
    if (!raw) {
      const def = hydrateDataTrips(getDefaultLocalData());
      localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(def));
      return def;
    }
    return hydrateDataTrips(JSON.parse(raw));
  } catch {
    return hydrateDataTrips(getDefaultLocalData());
  }
}

export function saveLocalData(data) {
  localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(data));
}

export function saveCachedPublicGuide(tripId, guide) {
  if (!tripId || !guide) return;
  try {
    localStorage.setItem(
      `${GUIDE_CACHE_PREFIX}${tripId}`,
      JSON.stringify({ savedAt: new Date().toISOString(), guide }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedPublicGuide(tripId) {
  if (!tripId) return null;
  try {
    const raw = localStorage.getItem(`${GUIDE_CACHE_PREFIX}${tripId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.guide || null;
  } catch {
    return null;
  }
}

export async function callCloudApi(cfg, action, body = {}) {
  const url = String(cfg.scriptUrl || '').trim();
  if (!url || !/^https:\/\/script\.google\.com\//i.test(url)) {
    throw new Error('請填入正確的 Google Apps Script 網頁應用程式網址（https://script.google.com/.../exec）。');
  }
  const outgoingBody = action === 'saveTrip' && body?.trip
    ? { ...body, trip: packTripForSave(body.trip) }
    : body;

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action,
      passcode: cfg.passcode || '',
      idToken: cfg.idToken || '',
      displayName: cfg.displayName || '旅伴',
      memberId: cfg.memberId || 'member',
      ...outgoingBody,
    }),
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok || !data) {
    throw new Error('無法連線至 Google 試算表後端，請確認部署網址與權限設定為「所有人」。');
  }
  if (!data.ok) {
    throw new Error(data.error || '雲端試算表操作失敗。');
  }
  if (action === 'bootstrap' && data.data) {
    data.data = hydrateDataTrips(data.data);
  }
  return data;
}

export async function fetchPublicGuideFromCloud(scriptUrl, tripId, guideToken) {
  const url = String(scriptUrl || '').trim();
  if (!/^https:\/\/script\.google\.com\//i.test(url)) {
    throw new Error('手冊連結中的雲端網址無效。');
  }
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'getPublicGuide', tripId, guideToken }),
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok || !data?.ok || !data.guide) {
    throw new Error(data?.error || '無法載入出遊手冊，可能已關閉分享或連結已更新。');
  }
  return data.guide;
}

export function createLocalId(prefix) {
  return makeId(prefix);
}
