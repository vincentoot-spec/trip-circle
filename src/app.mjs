import {
  escapeHtml,
  extractCoordsFromMapUrl,
  sanitizeHttpUrl,
} from './securityUtils.mjs?v=20261229a';
import {
  buildSmartTripDraft,
  generateSmartSchedule,
  haversineKm,
  moveStopToIndex,
  optimizeSingleDayRoute,
  reconcileTripsWithSpots,
} from './tripScheduler.mjs?v=20261229a';
import {
  callCloudApi,
  createLocalId,
  fetchPublicGuideFromCloud,
  loadCachedPublicGuide,
  loadConfig,
  loadLocalData,
  saveCachedPublicGuide,
  saveConfig,
  saveLocalData,
} from './apiClient.mjs?v=20261229a';
import {
  CATEGORY_META,
  CHECKLIST_CATS,
  LOGISTICS_KINDS,
  STARTER_CHECKLIST,
  TRIP_EXTENSIONS,
} from './extensions.mjs?v=20261229a';
import {
  EXPENSE_CATEGORIES,
  SUPPORTED_CURRENCIES,
  buildExpensesCsv,
  calculateExpenseSummary,
  fetchLiveRateToTwd,
  parseCustomShares,
  parseParticipantsList,
} from './expenseSplitter.mjs?v=20261229a';
import {
  addDaysIso,
  buildGeocodeQueries,
  buildTripIcs,
  clearGeocodeCacheForTests,
  computeFallbackLegs,
  fetchDayWeather,
  fetchOsrmRoute,
  findContextPlaceForStop,
  formatDurationMins,
  geocodeStopByName,
  getCachedDayWeather,
  getCachedOsrmRoute,
  getDayColor,
  getDestinationAnchor,
  isCoordInCountryBounds,
  isGeocodableStop,
  isStopOutOfScope,
  resolveGeoScopeSync,
  resolveStopGeoScope,
  searchPlacesCombined,
} from './tripTools.mjs?v=20261229a';
import {
  buildSpotFallbackCoverDataUri,
  enrichSpotsWithImages,
  findSpotImageCandidates,
  isUsableSpotImageUrl,
  resolveSpotCoverImage,
} from './spotImageFinder.mjs?v=20261229a';
import {
  autoClassifySpot,
  classifyCategory,
  detectDestination,
  extractUrlAndNote,
  reverseGeocodeDestination,
} from './smartClassifier.mjs?v=20261229a';
import {
  parseAgencyItineraryText,
} from './itineraryImporter.mjs?v=20261229a';
import {
  buildImportTemplate,
  extractFileForSpotLibrary,
  extractItineraryFromFile,
  reparseExtractedTextForSpotLibrary,
} from './fileImporter.mjs?v=20261229a';
import {
  BACKUP_REASONS,
  VERDICT_META,
  addSpotDirectlyToBackup,
  appendStopToTripDay,
  applySpotVisitMeta,
  buildDriverCardSpec,
  buildLineShareText,
  buildRolloverUpdatesFromBackups,
  castPollVote,
  computeCirclePassport,
  computeLiveTripFocus,
  drawWeekendGacha,
  matchesSpotVisitFilter,
  parseSpotVisitMeta,
  promoteBackupToDay,
  removePollOption,
  rerollGachaSlot,
  stashStopToBackup,
  swapBackupWithDayStop,
  tallyDatePoll,
  upsertPollOption,
} from './retentionTools.mjs?v=20261229a';
import {
  downloadTripMemoryPoster,
} from './memoryCardCanvas.mjs?v=20261229a';

const ELDER_MODE_KEY = 'tripcircle_elder_mode_v1';

function loadElderMode() {
  try {
    return localStorage.getItem(ELDER_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

const state = {
  cfg: loadConfig(),
  data: loadLocalData(),
  route: parseHashRoute(),
  view: 'spots',
  activeCircleId: '',
  activeTripId: '',
  activeDayIdx: 0,
  activeTripTab: 'itinerary',
  mapScope: 'day',
  routeProfile: 'driving',
  filterCat: 'all',
  filterDest: 'all',
  filterVisit: 'all',
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  quickSaving: false,
  elderMode: loadElderMode(),
  sortBy: 'votes',
  banner: null,
  modal: null,
  selectedSpotIds: [],
  creatingTrip: false,
  pendingSharedText: '',
  liveAutoFocusedTrips: new Set(),
  gacha: {
    dest: 'all',
    mode: 'half_day',
    picks: [],
  },
  tripDraft: {
    title: '',
    destination: '',
    startDate: '',
    daysCount: 3,
    scopeDest: 'all',
    showOtherSpots: false,
    titleTouched: false,
    destTouched: false,
  },
  tourImport: {
    wizardMode: 'spots', // 'spots' | 'import'
    url: '',
    rawText: '',
    fileName: '',
    loading: false,
    ocrRunning: false,
    abortController: null,
    status: '',
    statusType: 'info',
    parsed: null,
  },
  spotFileImport: {
    loading: false,
    ocrRunning: false,
    abortController: null,
    savingBatch: false,
    fileName: '',
    status: '',
    statusType: 'info',
    result: null,
    showOcrEditor: false,
    ocrDraftText: '',
  },
  geoBatch: {
    running: false,
    tripId: '',
    done: 0,
    total: 0,
    located: 0,
    currentTitle: '',
  },
  imgBackfill: {
    running: false,
    circleId: '',
    done: 0,
    total: 0,
  },
  placeResults: [],
  placeDraft: {
    title: '',
    destination: '',
    category: 'sight',
    sourceUrl: '',
    imageUrl: '',
    summary: '',
    notes: '',
    address: '',
    hasCoords: false,
    lat: 0,
    lng: 0,
    mode: 'url',
    visitMeta: null,
    osmQuery: '',
    globalSearch: false,
    searchStatus: '',
    imageCandidates: [],
    imageCursor: -1,
    imageQuerySig: '',
    imageLoading: false,
    imageStatus: '',
    preferIllustration: false,
  },
  expenseDraft: {
    currency: 'TWD',
    rateToBase: '1',
    splitMode: 'equal',
    fxStatus: '',
    title: '',
    category: 'food',
    amount: '',
    payer: '',
    splitInput: '',
    date: '',
    notes: '',
  },
  publicGuide: null,
  guideError: '',
  guideLoading: false,
  guideOfflineCached: false,
  cloudGoogleClientId: '',
};

function getSuggestedMembers(activeTrip) {
  const ignored = new Set(['每人', '共同分工', '主辦人', '範例', '未指定']);
  const names = [];
  const add = (raw) => {
    const n = String(raw || '').trim();
    if (!n || ignored.has(n) || names.includes(n)) return;
    names.push(n);
  };
  add(state.cfg.displayName || '我');
  for (const exp of activeTrip?.expenses || []) {
    add(exp.payer);
    if (Array.isArray(exp.participants)) exp.participants.forEach(add);
    if (exp.customShares && typeof exp.customShares === 'object') {
      Object.keys(exp.customShares).forEach(add);
    }
  }
  for (const item of activeTrip?.checklist || []) {
    add(item.assignee);
  }
  for (const sp of state.data.spots || []) {
    if (sp.circleId === state.activeCircleId) add(sp.authorName);
  }
  for (const cm of state.data.comments || []) {
    if (cm.circleId === state.activeCircleId) add(cm.authorName);
  }
  return names;
}

let leafletMap = null;
let leafletResizeObserver = null;
let leafletLoadHooked = false;
const MAP_FIT_OPTIONS = { padding: [36, 36], maxZoom: 16 };
let mapAsyncToken = 0;
let weatherAsyncToken = 0;
let geoRunToken = 0;
const autoGeoAttempted = new Set();

function sanitizeCssHexColor(raw) {
  return /^#[0-9a-fA-F]{3,8}$/.test(String(raw || '')) ? String(raw) : '#0E5A5A';
}

function cleanupLeafletMap() {
  if (leafletResizeObserver) {
    leafletResizeObserver.disconnect();
    leafletResizeObserver = null;
  }
  if (leafletMap) {
    leafletMap.remove();
    leafletMap = null;
  }
}

function syncLeafletMapSize(container, token) {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (token === mapAsyncToken && leafletMap) {
        leafletMap.invalidateSize({ pan: false });
      }
    });
  }
  if (typeof ResizeObserver === 'function' && container) {
    leafletResizeObserver = new ResizeObserver(() => {
      if (token === mapAsyncToken && leafletMap) {
        leafletMap.invalidateSize({ pan: false, debounceMoveend: true });
      }
    });
    leafletResizeObserver.observe(container);
  }
}

function parseHashRoute() {
  const hash = (window.location.hash || '').replace(/^#/, '');
  if (!hash) return { kind: 'home' };
  if (hash === 'help') return { kind: 'help' };
  const params = new URLSearchParams(hash);
  if (params.get('help')) {
    return { kind: 'help' };
  }
  if (params.get('guide')) {
    return {
      kind: 'guide',
      tripId: params.get('guide') || '',
      token: params.get('token') || '',
      api: params.get('api') || '',
    };
  }
  if (params.get('connect')) {
    return {
      kind: 'connect',
      api: params.get('api') || '',
    };
  }
  return { kind: 'home' };
}

function getActorId() {
  if (state.cfg.mode === 'cloud') {
    return state.cfg.idToken ? state.cfg.displayName : `pass:${state.cfg.memberId}`;
  }
  return 'local-me';
}

function ensureSelections() {
  if (!state.data.circles.some((c) => c.id === state.activeCircleId)) {
    state.activeCircleId = state.data.circles[0]?.id || '';
  }
  const circleTrips = state.data.trips.filter((t) => t.circleId === state.activeCircleId);
  if (!circleTrips.some((t) => t.id === state.activeTripId)) {
    state.activeTripId = circleTrips[0]?.id || '';
    state.activeDayIdx = 0;
  }
}

function showBanner(type, text) {
  state.banner = { type, text };
  render();
}

function buildNavUrl(stop) {
  const q = stop.hasCoords ? `${stop.lat},${stop.lng}` : stop.address || stop.title;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

function buildRouteNavUrl(stops) {
  const valid = stops.filter((s) => s.hasCoords || s.address);
  if (valid.length === 0) return 'https://www.google.com/maps';
  if (valid.length === 1) return buildNavUrl(valid[0]);
  const fmt = (s) => (s.hasCoords ? `${s.lat},${s.lng}` : s.address);
  const p = new URLSearchParams({
    api: '1',
    origin: fmt(valid[0]),
    destination: fmt(valid[valid.length - 1]),
    travelmode: 'driving',
  });
  const wp = valid.slice(1, -1).slice(0, 8).map(fmt).join('|');
  if (wp) p.set('waypoints', wp);
  return `https://www.google.com/maps/dir/?${p.toString()}`;
}

async function syncReconciledTrips(changedTrips) {
  if (!Array.isArray(changedTrips) || changedTrips.length === 0) return;
  saveLocalData(state.data);
  if (state.cfg.mode === 'cloud') {
    for (const trip of changedTrips) {
      try {
        await callCloudApi(state.cfg, 'saveTrip', { trip });
      } catch {
        // Keep local reconciled coordinates visible even if background cloud save fails
      }
    }
  }
}

function openTripWizard(scopeDest = 'all', wizardMode = 'spots') {
  const activeCircle = state.data.circles.find((c) => c.id === state.activeCircleId) || null;
  const circleSpots = [...state.data.spots]
    .filter((s) => s.circleId === state.activeCircleId)
    .sort((a, b) => (b.voteCount || 0) - (a.voteCount || 0));
  const primarySpots = scopeDest && scopeDest !== 'all'
    ? circleSpots.filter((s) => (String(s.destination || '待分類地區').trim() || '待分類地區') === scopeDest)
    : circleSpots.slice(0, 9);
  state.selectedSpotIds = primarySpots.map((s) => s.id);
  const smart = buildSmartTripDraft(primarySpots, scopeDest, activeCircle?.name || '');
  state.tripDraft = {
    title: smart.title,
    destination: smart.destination,
    startDate: '',
    daysCount: smart.daysCount,
    scopeDest: scopeDest || 'all',
    showOtherSpots: false,
    titleTouched: false,
    destTouched: false,
  };
  state.tourImport.wizardMode = wizardMode === 'import' ? 'import' : 'spots';
  state.tourImport.status = '';
  state.view = 'trips';
  state.creatingTrip = true;
  render();
}

async function syncFromCloud() {
  if (state.cfg.mode !== 'cloud') return;
  try {
    const res = await callCloudApi(state.cfg, 'bootstrap');
    if (res.data) {
      state.data = res.data;
      if (res.actor?.name && !state.cfg.displayName) {
        state.cfg.displayName = res.actor.name;
      }
      const { changedTrips } = reconcileTripsWithSpots(state.data.trips, state.data.spots);
      saveLocalData(state.data);
      ensureSelections();
      render();
      if (changedTrips.length > 0) {
        await syncReconciledTrips(changedTrips);
      }
    }
  } catch (err) {
    showBanner('error', err instanceof Error ? err.message : '雲端同步失敗。');
  }
}

async function copyPlainText(text, okMsg = '已複製到剪貼簿！') {
  const plain = String(text || '').replace(/^\ufeff/, '');
  let copied = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(plain);
      copied = true;
    } catch {
      copied = false;
    }
  }
  if (!copied) {
    const ta = document.createElement('textarea');
    ta.value = plain;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    document.body.removeChild(ta);
  }
  if (copied) {
    showBanner('ok', okMsg);
  } else {
    showBanner('error', '複製失敗，請改手動選取複製。');
  }
  return copied;
}

function consumeIncomingShareParams() {
  try {
    const qs = new URLSearchParams(window.location.search || '');
    const sUrl = (qs.get('share_url') || qs.get('url') || '').trim();
    const sText = (qs.get('share_text') || qs.get('text') || '').trim();
    const sTitle = (qs.get('share_title') || qs.get('title') || '').trim();
    if (!sUrl && !sText && !sTitle) return '';
    qs.delete('share_url');
    qs.delete('share_text');
    qs.delete('share_title');
    qs.delete('url');
    qs.delete('text');
    qs.delete('title');
    const cleanSearch = qs.toString();
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash}`,
    );
    return [sTitle, sText, sUrl].filter(Boolean).join('\n');
  } catch {
    return '';
  }
}

async function initRoute() {
  const incomingShare = consumeIncomingShareParams();
  if (incomingShare) {
    state.pendingSharedText = incomingShare;
    state.view = 'spots';
  }
  state.route = parseHashRoute();
  if (state.route.kind === 'guide') {
    state.guideLoading = true;
    state.guideError = '';
    state.publicGuide = null;
    state.guideOfflineCached = false;
    render();
    try {
      if (state.route.api) {
        state.publicGuide = await fetchPublicGuideFromCloud(
          state.route.api,
          state.route.tripId,
          state.route.token,
        );
        saveCachedPublicGuide(state.route.tripId, state.publicGuide);
      } else {
        const localTrip = state.data.trips.find((t) => t.id === state.route.tripId);
        if (!localTrip || !localTrip.isPublicGuide) {
          throw new Error('找不到此本機出遊手冊，或尚未開啟公開預覽。');
        }
        state.publicGuide = {
          title: localTrip.title,
          destination: localTrip.destination,
          startDate: localTrip.startDate,
          daysCount: localTrip.daysCount,
          days: localTrip.days || [],
          logistics: (localTrip.logistics || []).map((l) => ({
            ...l,
            confirmationCode: localTrip.includeCodesInGuide ? l.confirmationCode : '',
          })),
        };
        saveCachedPublicGuide(state.route.tripId, state.publicGuide);
      }
    } catch (err) {
      const cached = loadCachedPublicGuide(state.route.tripId);
      if (cached) {
        state.publicGuide = cached;
        state.guideOfflineCached = true;
      } else {
        state.guideError = err instanceof Error ? err.message : '無法讀取手冊。';
      }
    } finally {
      state.guideLoading = false;
      render();
    }
    return;
  }

  if (state.route.kind === 'connect') {
    ensureSelections();
    state.modal = {
      kind: 'settings',
      defaultMode: 'cloud',
      prefillUrl: state.route.api || state.cfg.scriptUrl,
    };
    render();
    return;
  }

  if (state.route.kind === 'help') {
    state.modal = { kind: 'help', tab: 'quick' };
    ensureSelections();
    render();
    if (state.cfg.mode === 'cloud' && state.isOnline) {
      await syncFromCloud();
    }
    return;
  }

  const { changedTrips } = reconcileTripsWithSpots(state.data.trips, state.data.spots);
  if (changedTrips.length > 0 && state.cfg.mode !== 'cloud') {
    saveLocalData(state.data);
  }
  ensureSelections();
  if (state.pendingSharedText) {
    state.banner = { type: 'ok', text: '📲 已收到外部分享連結！已幫你填入下方收錄框，點「⚡ 一鍵儲存並分類」即可收入靈感庫。' };
  }
  render();
  if (state.cfg.mode === 'cloud' && state.isOnline) {
    await syncFromCloud();
  }
}

function applyRouteLegsToDom(routeResult) {
  if (!routeResult) return;
  const profileEmoji = routeResult.profile === 'foot' ? '🚶' : '🚗';
  const summaryEl = document.getElementById('map-route-summary');
  if (summaryEl) {
    if (routeResult.totalKm > 0) {
      const prefix = routeResult.source === 'osrm'
        ? `${profileEmoji} ${routeResult.profile === 'foot' ? '步行真實道路' : '真實道路路線'}`
        : `${profileEmoji} 直線估算（道路規劃暫不可用）`;
      summaryEl.textContent = `${prefix}：總距離 ${routeResult.totalKm.toFixed(1)} km · ${formatDurationMins(routeResult.totalDurationSec)}`;
    } else {
      summaryEl.textContent = '';
    }
  }
  document.querySelectorAll('[data-leg-slot]').forEach((el) => {
    const idx = Number(el.dataset.legSlot);
    const leg = routeResult.legsByStopIndex?.[idx];
    if (!leg) {
      el.textContent = '';
      return;
    }
    const label = leg.straight ? `${profileEmoji} 直線約` : `${profileEmoji}`;
    el.textContent = `↓ ${label} ${leg.km.toFixed(1)} km · ${formatDurationMins(leg.durationSec)}`;
  });
}

function renderLeafletMap(trip, day) {
  const container = document.getElementById('leaflet-map');
  if (!container) return;
  const token = ++mapAsyncToken;
  cleanupLeafletMap();
  const L = window.L;
  const summaryEl = document.getElementById('map-route-summary');
  if (!L) {
    const msgEl = document.createElement('div');
    msgEl.style.cssText = 'padding:18px;font-size:0.86rem;color:#5c635f';
    msgEl.textContent = '地圖元件載入中，您仍可直接點擊上方「開啟 Google Maps 導航」。';
    container.replaceChildren(msgEl);
    if (!leafletLoadHooked) {
      leafletLoadHooked = true;
      const scriptEl = document.getElementById('leaflet-script');
      const onReady = () => {
        leafletLoadHooked = false;
        scriptEl?.removeEventListener('load', onReady);
        window.removeEventListener('load', onReady);
        if (
          !window.L
          || state.view !== 'trips'
          || state.activeTripTab !== 'itinerary'
          || state.creatingTrip
          || !document.getElementById('leaflet-map')
        ) {
          return;
        }
        const activeTrip = state.data.trips.find((t) => t.id === state.activeTripId);
        const dayIdx = Math.min(state.activeDayIdx, Math.max(0, (activeTrip?.days?.length || 1) - 1));
        const activeDay = activeTrip?.days?.[dayIdx];
        if (activeTrip) {
          renderLeafletMap(activeTrip, activeDay);
        }
      };
      scriptEl?.addEventListener('load', onReady, { once: true });
      window.addEventListener('load', onReady, { once: true });
    }
    return;
  }

  if (state.mapScope === 'all') {
    const days = Array.isArray(trip?.days) ? trip.days : [];
    const allCoords = [];
    let totalGeoStops = 0;
    let firstCenter = [25.033964, 121.564468];
    days.forEach((d) => {
      (d.stops || []).forEach((s) => {
        if (s.hasCoords && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng))) {
          if (totalGeoStops === 0) firstCenter = [Number(s.lat), Number(s.lng)];
          totalGeoStops += 1;
        }
      });
    });

    leafletMap = L.map(container).setView(firstCenter, totalGeoStops > 0 ? 12 : 8);
    syncLeafletMapSize(container, token);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(leafletMap);

    days.forEach((d, dayIdx) => {
      const safeColor = sanitizeCssHexColor(getDayColor(dayIdx));
      const safeDayNum = escapeHtml(String(d.dayNumber ?? dayIdx + 1));
      const dayCoords = [];
      const geoStops = (d.stops || []).filter(
        (s) => s.hasCoords && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng)),
      );
      geoStops.forEach((stop, idx) => {
        const pt = [Number(stop.lat), Number(stop.lng)];
        dayCoords.push(pt);
        allCoords.push(pt);
        const icon = L.divIcon({
          className: 'map-pin-anchor',
          html: `<div class="map-pin-badge" style="background:${safeColor}">D${safeDayNum}-${idx + 1}</div>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
          popupAnchor: [0, -16],
        });
        const safeTitle = escapeHtml(stop.title);
        const safeAddr = escapeHtml(stop.address || '');
        const nav = escapeHtml(buildNavUrl(stop));
        L.marker(pt, { icon })
          .addTo(leafletMap)
          .bindPopup(`<strong>Day ${safeDayNum}-${idx + 1}. ${safeTitle}</strong>${safeAddr ? `<br/><span>${safeAddr}</span>` : ''}<br/><a href="${nav}" target="_blank" rel="noopener noreferrer">開啟導航</a>`);
      });
      if (dayCoords.length >= 2) {
        L.polyline(dayCoords, { color: safeColor, weight: 4, opacity: 0.85 }).addTo(leafletMap);
      }
    });

    if (allCoords.length >= 2) {
      leafletMap.fitBounds(allCoords, MAP_FIT_OPTIONS);
    }
    if (summaryEl) {
      summaryEl.textContent = totalGeoStops > 0
        ? `🌈 全趟總覽：共 ${days.length} 天、${totalGeoStops} 個已定位景點`
        : '尚無已定位景點，綁定座標後即可查看全趟多色路線總覽。';
    }
    return;
  }

  const stops = Array.isArray(day?.stops) ? day.stops : [];
  const geo = stops.filter((s) => s.hasCoords && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng)));
  const defaultCenter = geo.length > 0 ? [Number(geo[0].lat), Number(geo[0].lng)] : [25.033964, 121.564468];
  leafletMap = L.map(container).setView(defaultCenter, geo.length > 0 ? 13 : 8);
  syncLeafletMapSize(container, token);

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(leafletMap);

  if (geo.length === 0) {
    if (summaryEl) summaryEl.textContent = '當日尚無已定位景點。';
    return;
  }

  const coords = [];
  geo.forEach((stop, idx) => {
    const pt = [Number(stop.lat), Number(stop.lng)];
    coords.push(pt);
    const icon = L.divIcon({
      className: 'map-pin-anchor',
      html: `<div class="map-pin-badge">${idx + 1}</div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
      popupAnchor: [0, -16],
    });
    const safeTitle = escapeHtml(stop.title);
    const safeAddr = escapeHtml(stop.address || '');
    const nav = escapeHtml(buildNavUrl(stop));
    L.marker(pt, { icon })
      .addTo(leafletMap)
      .bindPopup(`<strong>${idx + 1}. ${safeTitle}</strong>${safeAddr ? `<br/><span>${safeAddr}</span>` : ''}<br/><a href="${nav}" target="_blank" rel="noopener noreferrer">開啟導航</a>`);
  });

  if (coords.length < 2) {
    if (summaryEl) summaryEl.textContent = '再新增至少 1 個有座標的景點即可自動繪製真實道路路線。';
    return;
  }

  const cached = getCachedOsrmRoute(stops, state.routeProfile);
  if (cached && cached.source === 'osrm' && cached.latLngs?.length >= 2) {
    const roadLine = L.polyline(cached.latLngs, { color: '#0E5A5A', weight: 5, opacity: 0.9 }).addTo(leafletMap);
    leafletMap.fitBounds(roadLine.getBounds(), MAP_FIT_OPTIONS);
    applyRouteLegsToDom(cached);
    return;
  }

  const fallback = computeFallbackLegs(stops, state.routeProfile);
  const dashedLine = L.polyline(coords, { color: '#0E5A5A', weight: 4, opacity: 0.72, dashArray: '6, 6' }).addTo(leafletMap);
  leafletMap.fitBounds(coords, MAP_FIT_OPTIONS);
  applyRouteLegsToDom(fallback);

  fetchOsrmRoute(stops, state.routeProfile).then((res) => {
    if (token !== mapAsyncToken || !leafletMap || !res) return;
    if (res.source === 'osrm' && res.latLngs?.length >= 2) {
      leafletMap.removeLayer(dashedLine);
      const roadLine = L.polyline(res.latLngs, { color: '#0E5A5A', weight: 5, opacity: 0.9 }).addTo(leafletMap);
      leafletMap.fitBounds(roadLine.getBounds(), MAP_FIT_OPTIONS);
    }
    applyRouteLegsToDom(res);
  });
}

function renderWeatherHtml(dayDate, res) {
  if (!res || res.status === 'error') {
    return `<span class="dest-tag">${escapeHtml(dayDate)} · 暫無法取得天氣預報</span>`;
  }
  if (res.status === 'out_of_range') {
    return `<span class="dest-tag">${escapeHtml(dayDate)} · 超出 16 天預報範圍（出發前兩週自動顯示）</span>`;
  }
  const f = res.forecast;
  const rainPart = Number.isFinite(f.rainProb) ? ` · 💧 ${Math.round(f.rainProb)}%` : '';
  return `<span class="weather-pill">${escapeHtml(dayDate)} · ${escapeHtml(f.emoji)} ${escapeHtml(f.label)} ${Math.round(f.tMin)}°～${Math.round(f.tMax)}°${rainPart}</span>`;
}

function loadActiveDayWeather(trip, day, dayIdx) {
  const slot = document.getElementById('day-weather-slot');
  if (!slot) return;
  const token = ++weatherAsyncToken;
  const dayDate = addDaysIso(trip?.startDate, dayIdx);
  if (!dayDate) {
    slot.innerHTML = '<span class="dest-tag">設定出發日期可顯示 16 天免費天氣預報</span>';
    return;
  }
  let coord = (day?.stops || []).find((s) => s.hasCoords && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng)));
  if (!coord) {
    for (const d of trip?.days || []) {
      coord = (d.stops || []).find((s) => s.hasCoords && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng)));
      if (coord) break;
    }
  }
  if (!coord) {
    slot.innerHTML = `<span class="dest-tag">${escapeHtml(dayDate)} · 綁定景點座標後可自動顯示天氣預報</span>`;
    return;
  }

  const cached = getCachedDayWeather(coord.lat, coord.lng, dayDate);
  if (cached) {
    slot.innerHTML = renderWeatherHtml(dayDate, cached);
    return;
  }

  slot.innerHTML = `<span class="dest-tag">${escapeHtml(dayDate)} · 查詢免費天氣預報中...</span>`;
  fetchDayWeather(coord.lat, coord.lng, dayDate).then((res) => {
    if (token !== weatherAsyncToken) return;
    const liveSlot = document.getElementById('day-weather-slot');
    if (liveSlot) liveSlot.innerHTML = renderWeatherHtml(dayDate, res);
  });
}

function getStopAutoGeoKey(trip, stop) {
  return `${trip?.id || ''}|${stop?.id || ''}|${stop?.title || ''}|${stop?.address || ''}`;
}

function isValidBiasStop(stop, trip, scope) {
  if (!stop || !stop.hasCoords) return false;
  const lat = Number(stop.lat);
  const lng = Number(stop.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (isStopOutOfScope(stop, trip)) return false;
  if (scope?.countryCodes?.length > 0 && !isCoordInCountryBounds(lat, lng, scope.countryCodes, scope.customBbox)) {
    return false;
  }
  if (scope?.isSubRegion && scope?.anchor && Number.isFinite(scope.anchor.maxKm)) {
    if (haversineKm({ lat, lng }, { lat: scope.anchor.lat, lng: scope.anchor.lng }) > scope.anchor.maxKm) {
      return false;
    }
  }
  return true;
}

function getBiasCoordsForDay(trip, day) {
  const scope = resolveGeoScopeSync({}, {
    dayTitle: day?.title || '',
    tripDestination: trip?.destination || '',
    tripTitle: trip?.title || '',
  });
  const fromDay = (day?.stops || []).find((s) => isValidBiasStop(s, trip, scope));
  if (fromDay) return { lat: Number(fromDay.lat), lng: Number(fromDay.lng) };
  for (const d of trip?.days || []) {
    const anyStop = (d?.stops || []).find((s) => isValidBiasStop(s, trip, scope));
    if (anyStop) return { lat: Number(anyStop.lat), lng: Number(anyStop.lng) };
  }
  const anchor = scope.anchor || getDestinationAnchor(trip?.destination || '');
  return anchor ? { lat: anchor.lat, lng: anchor.lng } : { lat: null, lng: null };
}

function maybeAutoGeocodeActiveDay(trip, day, dayIdx) {
  if (state.geoBatch.running || !trip || !day || !Array.isArray(day.stops)) return;
  const pending = [];
  day.stops.forEach((st, origIdx) => {
    if (!st || st.hasCoords || !isGeocodableStop(st)) return;
    const key = getStopAutoGeoKey(trip, st);
    if (autoGeoAttempted.has(key)) return;
    pending.push({ st, origIdx, key });
  });
  if (pending.length === 0) return;

  pending.forEach((p) => autoGeoAttempted.add(p.key));
  const myToken = ++geoRunToken;

  (async () => {
    let locatedCount = 0;
    for (let i = 0; i < pending.length; i += 1) {
      if (myToken !== geoRunToken || state.geoBatch.running) return;
      const { st, origIdx } = pending[i];
      const summaryEl = document.getElementById('map-route-summary');
      if (summaryEl) {
        summaryEl.textContent = `📍 正在智慧定位當日景點（${i + 1} / ${pending.length}）：${st.title}...`;
      }
      const bias = getBiasCoordsForDay(trip, day);
      const res = await geocodeStopByName(st, {
        tripDestination: trip.destination || '',
        tripTitle: trip.title || '',
        dayTitle: day.title || '',
        contextPlace: findContextPlaceForStop(day.stops, origIdx),
        biasLat: bias.lat,
        biasLon: bias.lng,
      });
      if (myToken !== geoRunToken || state.geoBatch.running) return;
      if (res.ok) {
        st.hasCoords = true;
        st.lat = res.lat;
        st.lng = res.lng;
        if (!st.address) st.address = res.address;
        locatedCount += 1;
      }
    }

    if (locatedCount > 0) {
      persistLocal();
      if (state.cfg.mode === 'cloud') {
        try {
          await callCloudApi(state.cfg, 'saveTrip', { trip });
        } catch {
          // Keep locally resolved coordinates visible even if background cloud save fails
        }
      }
      if (myToken !== geoRunToken || state.geoBatch.running) return;
      const activeEl = document.activeElement;
      const editingStopInput = Boolean(
        activeEl
        && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
        && activeEl.closest?.('.stop-controls-row'),
      );
      if (editingStopInput) {
        renderLeafletMap(trip, day);
        loadActiveDayWeather(trip, day, dayIdx);
      } else {
        render();
      }
    } else if (myToken === geoRunToken && !state.geoBatch.running) {
      renderLeafletMap(trip, day);
    }
  })();
}

async function runGeocodeTripBatch(trip, mode = 'missing') {
  if (!trip || state.geoBatch.running) return;
  if (mode === 'oob' || mode === 'all') {
    clearGeocodeCacheForTests();
    await resolveStopGeoScope({}, { tripDestination: trip.destination || '', tripTitle: trip.title || '' });
  }
  const tasks = [];
  (trip.days || []).forEach((d, dayIdx) => {
    (d.stops || []).forEach((st, stopIdx) => {
      if (!st || !isGeocodableStop(st)) return;
      if (mode === 'missing' && !st.hasCoords) {
        tasks.push({ d, dayIdx, st, stopIdx });
      } else if (mode === 'oob' && isStopOutOfScope(st, trip)) {
        tasks.push({ d, dayIdx, st, stopIdx });
      } else if (mode === 'all') {
        tasks.push({ d, dayIdx, st, stopIdx });
      }
    });
  });
  if (tasks.length === 0) {
    showBanner(
      'ok',
      mode === 'oob'
        ? '目前沒有偵測到超出目的地範圍的景點座標！'
        : '這趟行程的可定位景點都已經有座標了！',
    );
    return;
  }

  const myToken = ++geoRunToken;
  state.geoBatch = {
    running: true,
    tripId: trip.id,
    done: 0,
    total: tasks.length,
    located: 0,
    currentTitle: tasks[0].st.title || '',
  };
  render();

  let located = 0;
  let cleared = 0;
  let done = 0;
  let unsavedSinceLast = 0;
  const modeLabel = mode === 'oob' ? '重抓越界景點' : mode === 'all' ? '全趟重新定位' : '智慧定位';

  for (const task of tasks) {
    if (myToken !== geoRunToken) break;
    state.geoBatch.currentTitle = task.st.title || '';
    const liveSpan = document.querySelector('.geo-batch-bar span');
    if (liveSpan) {
      liveSpan.textContent = `📍 正在${modeLabel}（${done} / ${tasks.length}）：${task.st.title || ''}`;
    }

    autoGeoAttempted.add(getStopAutoGeoKey(trip, task.st));
    const bias = getBiasCoordsForDay(trip, task.d);
    const res = await geocodeStopByName(task.st, {
      tripDestination: trip.destination || '',
      tripTitle: trip.title || '',
      dayTitle: task.d.title || '',
      contextPlace: findContextPlaceForStop(task.d.stops, task.stopIdx),
      biasLat: bias.lat,
      biasLon: bias.lng,
    });
    if (myToken !== geoRunToken) break;
    done += 1;
    state.geoBatch.done = done;
    if (res.ok) {
      task.st.hasCoords = true;
      task.st.lat = res.lat;
      task.st.lng = res.lng;
      if (mode !== 'missing' || !task.st.address) task.st.address = res.address;
      located += 1;
      unsavedSinceLast += 1;
      state.geoBatch.located = located;
    } else if (mode === 'oob') {
      task.st.hasCoords = false;
      task.st.lat = 0;
      task.st.lng = 0;
      task.st.address = '';
      cleared += 1;
      unsavedSinceLast += 1;
    }
    if (unsavedSinceLast >= 5) {
      persistLocal();
      if (state.cfg.mode === 'cloud') {
        try {
          await callCloudApi(state.cfg, 'saveTrip', { trip });
        } catch {
          // Continue batch; final save will retry
        }
      }
      unsavedSinceLast = 0;
    }
  }

  const wasCancelled = myToken !== geoRunToken;
  state.geoBatch = {
    running: false,
    tripId: '',
    done: 0,
    total: 0,
    located: 0,
    currentTitle: '',
  };
  try {
    if (located > 0 || cleared > 0) {
      await saveTripChanges(trip);
    } else {
      render();
    }
  } catch {
    persistLocal();
    render();
  }
  const clearedNote = cleared > 0 ? `（另有 ${cleared} 個已清除錯誤座標，可點 📍 手動挑選）` : '';
  showBanner(
    'ok',
    wasCancelled
      ? `已停止${modeLabel}：目前成功定位 ${located} / ${done} 個景點${clearedNote}。`
      : `已完成${modeLabel}：成功定位 ${located} / ${done} 個景點${clearedNote}！`,
  );
}

function renderPublicGuideView() {
  if (state.guideLoading) {
    return `<div class="guide-shell"><p class="dest-tag">正在載入出遊手冊...</p></div>`;
  }
  if (state.guideError || !state.publicGuide) {
    return `
      <div class="guide-shell">
        <div class="banner-alert"><span>${escapeHtml(state.guideError || '無法載入出遊手冊。')}</span></div>
        <a href="#/" class="btn-secondary">回到旅伴圈首頁</a>
      </div>`;
  }
  const g = state.publicGuide;
  const liveFocus = computeLiveTripFocus(g);
  const offlineNotice = state.guideOfflineCached
    ? '<div class="banner-ok no-print" style="margin-bottom:14px"><span>📴 目前無網路，已自動開啟手機本機離線快取的手冊（問路卡與地址仍可使用）。</span></div>'
    : '';
  const liveCard = liveFocus.isLiveToday
    ? `<div class="live-focus-banner no-print">
        <div>
          <div style="font-size:0.8rem;opacity:0.9">📍 今日即時焦點 · Day ${liveFocus.dayNumber}</div>
          <p class="live-focus-title">${liveFocus.nextStop ? `下一站：${escapeHtml(liveFocus.nextStop.timeSlot || '')} ${escapeHtml(liveFocus.nextStop.title)}` : '今天自由漫步'}</p>
        </div>
        ${liveFocus.nextStop ? `
          <div class="live-focus-actions">
            <button type="button" class="btn-secondary btn-sm" data-guide-driver-stop="${liveFocus.dayIdx}:${liveFocus.nextStopIdx}">🚕 問路卡</button>
            <a class="btn-secondary btn-sm" href="${escapeHtml(buildNavUrl(liveFocus.nextStop))}" target="_blank" rel="noopener noreferrer">導航</a>
          </div>` : ''}
      </div>`
    : '';

  const logisticsHtml = (g.logistics || []).length
    ? `<section style="margin-bottom:22px">
        <h2 style="font-size:1.25rem;margin-bottom:10px">航班與住宿備忘</h2>
        ${g.logistics.map((item, idx) => `
          <div class="guide-stop-card">
            <div style="font-weight:700;font-size:1.08rem">${escapeHtml(LOGISTICS_KINDS[item.kind]?.emoji || '📌')} ${escapeHtml(item.title)}</div>
            ${item.dateTimeLabel ? `<div style="color:#0e5a5a;font-weight:600;margin-top:2px">${escapeHtml(item.dateTimeLabel)}</div>` : ''}
            ${item.confirmationCode ? `<div style="margin-top:6px"><span class="code-inline">代號：${escapeHtml(item.confirmationCode)}</span></div>` : ''}
            ${item.notes ? `<p style="margin:6px 0 0;color:#5c635f">${escapeHtml(item.notes)}</p>` : ''}
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px" class="no-print">
              <button type="button" class="guide-nav-btn" style="margin-top:0;background:#fff;color:#0e5a5a;border:1.5px solid #0e5a5a" data-guide-driver-log="${idx}">🚕 問路卡</button>
              ${item.address ? `<a class="guide-nav-btn" style="margin-top:0" href="${escapeHtml(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.address)}`)}" target="_blank" rel="noopener noreferrer">導航至地址</a>` : ''}
            </div>
          </div>
        `).join('')}
      </section>`
    : '';

  const daysHtml = (g.days || []).map((day, dIdx) => `
    <section style="margin-bottom:22px">
      <h2 style="font-size:1.25rem;margin-bottom:10px">${escapeHtml(day.title || `Day ${day.dayNumber}`)}</h2>
      ${(day.stops || []).length === 0 ? '<div class="empty-box">當日尚未安排景點。</div>' : day.stops.map((s, idx) => `
        <article class="guide-stop-card">
          <div class="guide-stop-time">${idx + 1}. ${escapeHtml(s.timeSlot || '')} · ${escapeHtml(CATEGORY_META[s.category]?.label || '景點')}</div>
          <h3 class="guide-stop-title">${escapeHtml(s.title)}</h3>
          ${s.address ? `<p style="margin:0 0 6px;color:#5c635f">${escapeHtml(s.address)}</p>` : ''}
          ${(s.transportNote || s.notes) ? `<p style="margin:0">${escapeHtml(s.transportNote || s.notes)}</p>` : ''}
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px" class="no-print">
            <button type="button" class="guide-nav-btn" style="margin-top:0;background:#fff;color:#0e5a5a;border:1.5px solid #0e5a5a" data-guide-driver-stop="${dIdx}:${idx}">🚕 問路卡</button>
            <a class="guide-nav-btn" style="margin-top:0" href="${escapeHtml(buildNavUrl(s))}" target="_blank" rel="noopener noreferrer">開啟地圖導航</a>
          </div>
        </article>
      `).join('')}
    </section>
  `).join('');

  return `
    <main class="guide-shell">
      <header class="guide-header">
        <div style="font-size:0.86rem;opacity:0.9;margin-bottom:4px">旅伴圈 · 免登入手機出遊手冊</div>
        <h1 class="guide-title">${escapeHtml(g.title)}</h1>
        <p style="margin:0;opacity:0.95">${escapeHtml(g.destination)} · ${escapeHtml(String(Math.max(Number(g.daysCount) || 1, (g.days || []).length)))} 天行程${g.startDate ? ` · ${escapeHtml(g.startDate)} 出發` : ''}</p>
        <button type="button" class="btn-secondary btn-sm no-print" id="btn-print-guide" style="margin-top:12px">🖨️ 列印／存成 PDF 手冊</button>
      </header>
      ${offlineNotice}
      ${liveCard}
      ${logisticsHtml}
      ${daysHtml}
      <p class="no-print" style="text-align:center;margin-top:28px"><a href="#/" class="btn-secondary">開啟完整旅伴圈</a></p>
    </main>`;
}

function renderSpotsView() {
  const activeCircle = state.data.circles.find((c) => c.id === state.activeCircleId) || null;
  const circleSpotsAll = state.data.spots.filter((s) => s.circleId === state.activeCircleId);
  const destCountMap = new Map();
  for (const s of circleSpotsAll) {
    const dest = String(s.destination || '待分類地區').trim() || '待分類地區';
    destCountMap.set(dest, (destCountMap.get(dest) || 0) + 1);
  }
  const destOptions = [...destCountMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hant'));
  if (state.filterDest !== 'all' && !destCountMap.has(state.filterDest)) {
    state.filterDest = 'all';
  }

  let spots = circleSpotsAll;
  if (state.filterDest !== 'all') {
    spots = spots.filter((s) => (String(s.destination || '待分類地區').trim() || '待分類地區') === state.filterDest);
  }
  if (state.filterCat !== 'all') spots = spots.filter((s) => s.category === state.filterCat);
  if (state.filterVisit !== 'all') spots = spots.filter((s) => matchesSpotVisitFilter(s, state.filterVisit));
  if (state.sortBy === 'votes') spots = [...spots].sort((a, b) => (b.voteCount || 0) - (a.voteCount || 0));
  const actorId = getActorId();

  return `
    <div class="section-bar">
      <div class="circle-strip">
        ${state.data.circles.map((c) => `
          <button class="circle-chip ${c.id === state.activeCircleId ? 'active' : ''}" data-select-circle="${escapeHtml(c.id)}">
            ${escapeHtml(c.emoji)} ${escapeHtml(c.name)}
          </button>
        `).join('')}
        <button class="circle-chip" id="btn-new-circle">＋ 新增圈子</button>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${state.cfg.mode === 'cloud' ? '<button class="btn-secondary" id="btn-invite-share">邀請親友</button>' : ''}
        <button class="btn-primary" id="btn-open-add-spot">＋ 收藏靈感</button>
      </div>
    </div>

    ${activeCircle ? `
      <div class="card-panel" style="margin-bottom:14px;padding:13px 16px">
        <div class="section-bar" style="margin-bottom:0">
          <div>
            <h2 style="margin:0;font-size:1.12rem">${escapeHtml(activeCircle.emoji)} ${escapeHtml(activeCircle.name)}</h2>
            <p class="dest-tag" style="margin:2px 0 0">${escapeHtml(activeCircle.description || '共同累積未來出遊口袋名單')}</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            ${circleSpotsAll.length > 0 ? '<button type="button" class="btn-secondary btn-sm" id="btn-open-gacha">🎲 週末扭蛋</button>' : ''}
            ${(() => {
              const missingImgCount = circleSpotsAll.filter((sp) => !isUsableSpotImageUrl(sp.imageUrl)).length;
              const isBackfillingHere = state.imgBackfill.running && state.imgBackfill.circleId === activeCircle.id;
              if (isBackfillingHere) {
                return `<button type="button" class="btn-secondary btn-sm" id="btn-backfill-spot-images" disabled>⏳ 補齊配圖中（${state.imgBackfill.done}/${state.imgBackfill.total}）</button>`;
              }
              return missingImgCount > 0
                ? `<button type="button" class="btn-secondary btn-sm" id="btn-backfill-spot-images">🖼️ 補齊配圖（${missingImgCount}）</button>`
                : '';
            })()}
            <button type="button" class="btn-secondary btn-sm" id="btn-open-passport">🌍 足跡護照</button>
            ${circleSpotsAll.length > 0 ? '<button type="button" class="btn-ghost btn-sm" id="btn-copy-spots-line">💬 LINE 催票榜</button>' : ''}
            <button class="btn-secondary btn-sm" id="btn-edit-circle">✏️ 編輯圈子</button>
            <button class="btn-danger-ghost btn-sm" id="btn-del-circle">🗑 刪除圈子</button>
            ${circleSpotsAll.length > 0 ? `<button class="btn-ghost btn-sm" id="btn-go-planner">${state.filterDest !== 'all' ? `✨ 將「${escapeHtml(state.filterDest)}」排成計畫` : '✨ 排成出遊計畫'}</button>` : ''}
          </div>
        </div>
      </div>

      <section class="quick-paste-card" id="spots-quick-card">
        <h3 style="margin:0;font-size:1.02rem;color:var(--primary)">⚡ 貼網址／丟檔案一鍵收錄（自動分地區與類別）</h3>
        <form id="form-quick-paste" class="quick-paste-form">
          <textarea
            class="quick-paste-input"
            id="quick-paste-input"
            rows="2"
            placeholder="直接貼上網址，或整段 LINE 分享訊息（含介紹文字＋網址也行）..."
          >${escapeHtml(state.pendingSharedText || '')}</textarea>
          <button type="submit" class="btn-primary" id="btn-quick-save" ${state.quickSaving ? 'disabled' : ''}>
            ${state.quickSaving ? '⏳ 自動分析與配圖中...' : '⚡ 一鍵儲存並分類'}
          </button>
        </form>
        <label class="spot-file-drop" id="spots-file-dropzone" for="spots-file-input">
          <input type="file" id="spots-file-input" accept=".pdf,.docx,.pptx,.xlsx,.csv,.tsv,.txt,.md,.png,.jpg,.jpeg,.webp,.doc,.ppt,.xls" hidden ${state.spotFileImport.loading || state.spotFileImport.savingBatch ? 'disabled' : ''} />
          <span id="spots-ocr-progress-text">${state.spotFileImport.loading
            ? escapeHtml(state.spotFileImport.status || `⏳ 正在裝置端解析「${state.spotFileImport.fileName}」…`)
            : '📂 或直接拖曳／點選檔案進來（文字或掃描 PDF / 行程截圖 JPG・PNG / Word / PPT / Excel / CSV）'}</span>
        </label>
        ${state.spotFileImport.loading && state.spotFileImport.ocrRunning ? `
          <div class="ocr-action-row">
            <button type="button" class="btn-secondary btn-sm" id="btn-abort-spot-ocr">⏹️ 停止辨識（先用已辨識頁數）</button>
          </div>` : ''}
        ${state.spotFileImport.status ? `
          <div class="${state.spotFileImport.statusType === 'ok' ? 'banner-ok' : state.spotFileImport.statusType === 'error' ? 'banner-alert' : 'import-status-info'}" style="margin:8px 0 0">
            <span>${escapeHtml(state.spotFileImport.status)}</span>
          </div>` : ''}
        ${state.spotFileImport.result ? (() => {
          const sf = state.spotFileImport;
          const sp = sf.result.summarySpot;
          const candCount = Array.isArray(sf.result.candidateSpots) ? sf.result.candidateSpots.length : 0;
          const hasPlan = Boolean(sf.result.itinerary?.ok);
          return `
            <div class="spot-file-preview">
              <div class="form-grid-2">
                <div><label class="field-label" for="spot-file-title">靈感名稱</label><input class="field-input" id="spot-file-title" maxlength="120" value="${escapeHtml(sp.title)}" /></div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
                  <div><label class="field-label" for="spot-file-dest">地區</label><input class="field-input" id="spot-file-dest" maxlength="60" value="${escapeHtml(sp.destination)}" /></div>
                  <div><label class="field-label" for="spot-file-cat">分類</label><select class="field-select" id="spot-file-cat">${Object.entries(CATEGORY_META).map(([k, v]) => `<option value="${k}" ${sp.category === k ? 'selected' : ''}>${v.emoji} ${v.label}</option>`).join('')}</select></div>
                </div>
              </div>
              <p class="dest-tag" style="margin:0">${escapeHtml(sp.summary)}</p>
              ${sf.result.wasOcr ? `
                <div>
                  <button type="button" class="btn-ghost btn-sm" id="btn-toggle-spot-ocr-text">${sf.showOcrEditor ? '🔼 收合辨識文字' : '📝 檢視／微調圖片辨識文字'}</button>
                  ${sf.showOcrEditor ? `
                    <div class="ocr-edit-box" style="margin-top:6px">
                      <label class="field-label" for="spot-ocr-raw-text">裝置端 OCR 辨識原文（若有錯字可直接修改後重新拆解）</label>
                      <textarea class="field-textarea" id="spot-ocr-raw-text" rows="5">${escapeHtml(sf.ocrDraftText || sf.result.extractedText || '')}</textarea>
                      <div class="ocr-action-row">
                        <button type="button" class="btn-secondary btn-sm" id="btn-reparse-spot-ocr-text">🔄 套用文字修改並重新拆解</button>
                      </div>
                    </div>` : ''}
                </div>` : ''}
              <div class="spot-file-actions">
                <button type="button" class="btn-secondary btn-sm" id="btn-clear-spot-file" ${sf.savingBatch ? 'disabled' : ''}>取消</button>
                <button type="button" class="btn-secondary btn-sm" id="btn-save-file-as-one-spot" ${sf.savingBatch ? 'disabled' : ''}>🔖 存成 1 張靈感</button>
                ${candCount >= 2 ? `<button type="button" class="btn-primary btn-sm" id="btn-save-file-as-many-spots" ${sf.savingBatch ? 'disabled' : ''}>${sf.savingBatch ? '⏳ 收錄中…' : `📍 拆成 ${candCount} 張靈感`}</button>` : ''}
                ${hasPlan ? `<button type="button" class="btn-ghost btn-sm" id="btn-file-to-trip-plan" ${sf.savingBatch ? 'disabled' : ''}>🗓️ 直接轉成出遊計畫</button>` : ''}
              </div>
            </div>`;
        })() : ''}
        <div class="template-download-row">
          <span class="dest-tag">📥 給親友填寫清單：</span>
          <button type="button" class="btn-ghost btn-sm" data-download-template="spots_csv">📍 下載靈感名單範本 (.csv)</button>
          <button type="button" class="btn-ghost btn-sm" data-download-template="itinerary_csv">📊 下載行程表範本 (.csv)</button>
        </div>
        <p class="dest-tag" style="margin:6px 0 0">支援網址、LINE 訊息／截圖、掃描或文字 PDF／Word／PPT／Excel／CSV（裝置端免費解析與 OCR，不上傳雲端），並自動依主題與內容抓取配圖。</p>
      </section>` : ''}

    ${destOptions.length > 0 ? `
      <div class="dest-filter-bar">
        <span class="dest-tag" style="font-weight:600">📍 地區：</span>
        <button class="filter-pill ${state.filterDest === 'all' ? 'active' : ''}" data-dest="all">全部地區（${circleSpotsAll.length}）</button>
        ${destOptions.map(([dest, count]) => `
          <button class="filter-pill ${state.filterDest === dest ? 'active' : ''}" data-dest="${escapeHtml(dest)}">${escapeHtml(dest)}（${count}）</button>
        `).join('')}
      </div>` : ''}

    <div class="filter-bar">
      <button class="filter-pill ${state.filterCat === 'all' ? 'active' : ''}" data-cat="all">全部</button>
      ${Object.entries(CATEGORY_META).map(([k, m]) => `
        <button class="filter-pill ${state.filterCat === k ? 'active' : ''}" data-cat="${k}">${m.emoji} ${m.label}</button>
      `).join('')}
      <select class="field-select field-compact" id="select-sort">
        <option value="votes" ${state.sortBy === 'votes' ? 'selected' : ''}>按想去票數</option>
        <option value="latest" ${state.sortBy === 'latest' ? 'selected' : ''}>最新收藏</option>
      </select>
    </div>

    ${circleSpotsAll.length > 0 ? `
      <div class="dest-filter-bar" style="margin-top:-6px">
        <span class="dest-tag" style="font-weight:600">🏷️ 踩點：</span>
        <button class="filter-pill ${state.filterVisit === 'all' ? 'active' : ''}" data-visit-filter="all">全部狀態</button>
        <button class="filter-pill ${state.filterVisit === 'unvisited' ? 'active' : ''}" data-visit-filter="unvisited">📌 尚未去過</button>
        <button class="filter-pill ${state.filterVisit === 'priority' ? 'active' : ''}" data-visit-filter="priority">🔥 下次優先</button>
        <button class="filter-pill ${state.filterVisit === 'revisit' ? 'active' : ''}" data-visit-filter="revisit">🔄 必二訪</button>
        <button class="filter-pill ${state.filterVisit === 'visited' ? 'active' : ''}" data-visit-filter="visited">✅ 已踩點</button>
      </div>` : ''}

    ${state.data.circles.length === 0
      ? `<div class="empty-box">
          <div>🎉 已連線至您的 Google 試算表！先建立第一個旅遊圈（例如「家庭旅遊圈」或「好友出遊團」），就能開始收藏靈感並邀請親友投票排行程。</div>
          <button class="btn-primary" id="btn-new-circle-empty" style="margin-top:12px">＋ 建立第一個旅遊圈</button>
        </div>`
      : spots.length === 0
      ? '<div class="empty-box">目前還沒有符合條件的靈感卡片。點擊「＋ 收藏靈感」貼上文章／Google Maps 網址，或調整上方篩選條件吧！</div>'
      : `<div class="spots-grid">${spots.map((s) => {
          const m = CATEGORY_META[s.category] || CATEGORY_META.sight;
          const voted = Array.isArray(s.voterIds) && s.voterIds.includes(actorId);
          const safeSrc = sanitizeHttpUrl(s.sourceUrl);
          const safeImg = isUsableSpotImageUrl(s.imageUrl) ? sanitizeHttpUrl(s.imageUrl) : '';
          const fallbackCover = buildSpotFallbackCoverDataUri(s);
          const cCount = state.data.comments.filter((c) => c.spotId === s.id).length;
          const vm = parseSpotVisitMeta(s.notes || '');
          const vStyle = VERDICT_META[vm.verdict] || VERDICT_META.unvisited;
          const showStamp = vm.verdict !== 'unvisited';
          return `
            <article class="spot-card">
              <div class="spot-cover-wrap">
                <img class="spot-cover" src="${escapeHtml(safeImg || fallbackCover)}" data-fallback-src="${escapeHtml(fallbackCover)}" alt="${escapeHtml(s.title)}" referrerpolicy="no-referrer" loading="lazy" />
              </div>
              <div class="spot-body">
                <div class="spot-meta-top" style="flex-wrap:wrap;gap:6px">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span class="cat-badge" style="background:${m.bg};color:${m.text}">${m.emoji} ${m.label}</span>
                    ${showStamp ? `<span class="stamp-badge" style="background:${vStyle.bg};color:${vStyle.text}">${vStyle.emoji} ${vStyle.label}${vm.rating > 0 ? ` ${vm.rating}★` : ''}</span>` : ''}
                  </div>
                  <span class="dest-tag">${escapeHtml(s.destination)}</span>
                </div>
                <h3 class="spot-title">${escapeHtml(s.title)}</h3>
                ${s.summary ? `<p class="spot-summary">${escapeHtml(s.summary)}</p>` : ''}
                ${vm.cleanNotes ? `<p class="spot-notes">${escapeHtml(vm.cleanNotes)}</p>` : ''}
                ${s.hasCoords ? `<div class="dest-tag">📍 ${escapeHtml(s.address || `${Number(s.lat).toFixed(4)}, ${Number(s.lng).toFixed(4)}`)}</div>` : ''}
                <div class="spot-footer">
                  <button class="vote-btn ${voted ? 'voted' : ''}" data-vote="${escapeHtml(s.id)}">
                    ${voted ? '❤️' : '🤍'} 想去 ${Number(s.voteCount) || 0}
                  </button>
                  <div style="display:flex;align-items:center;gap:2px">
                    <button class="icon-btn" title="踩點集章與評價" data-stamp-spot="${escapeHtml(s.id)}">${vm.visited ? '✅' : '🏷️'}</button>
                    <button class="icon-btn" title="討論留言" data-comments="${escapeHtml(s.id)}">💬<span style="font-size:0.75rem;margin-left:2px">${cCount || ''}</span></button>
                    <button class="icon-btn" title="編輯靈感" data-edit-spot="${escapeHtml(s.id)}">✏️</button>
                    ${safeSrc ? `<a class="icon-btn" title="開啟原網址" href="${escapeHtml(safeSrc)}" target="_blank" rel="noopener noreferrer">↗</a>` : ''}
                    <button class="icon-btn" title="刪除" data-del-spot="${escapeHtml(s.id)}">🗑</button>
                  </div>
                </div>
              </div>
            </article>`;
        }).join('')}</div>`}`;
}

function renderPlannerView() {
  const activeCircle = state.data.circles.find((c) => c.id === state.activeCircleId) || null;
  if (!activeCircle) return '<div class="empty-box">請先在「靈感庫」建立一個旅遊圈。</div>';

  const circleSpots = [...state.data.spots]
    .filter((s) => s.circleId === state.activeCircleId)
    .sort((a, b) => (b.voteCount || 0) - (a.voteCount || 0));
  const circleTrips = state.data.trips.filter((t) => t.circleId === state.activeCircleId);
  const activeTrip = circleTrips.find((t) => t.id === state.activeTripId) || null;

  if (state.creatingTrip || !activeTrip) {
    const td = state.tripDraft;
    const ti = state.tourImport;
    const isImportMode = ti.wizardMode === 'import';
    const scopeDest = td.scopeDest || 'all';
    const primarySpots = scopeDest !== 'all'
      ? circleSpots.filter((s) => (String(s.destination || '待分類地區').trim() || '待分類地區') === scopeDest)
      : circleSpots;
    const primaryIds = new Set(primarySpots.map((s) => s.id));
    const otherSpots = circleSpots.filter((s) => !primaryIds.has(s.id));
    const otherDestPreview = [...new Set(otherSpots.map((s) => String(s.destination || '待分類地區').trim() || '待分類地區'))]
      .slice(0, 3)
      .join('、');
    const urlSpots = circleSpots.filter((s) => sanitizeHttpUrl(s.sourceUrl)).slice(0, 6);

    const fallbackSmart = (!td.title && !td.titleTouched) || (!td.destination && !td.destTouched)
      ? buildSmartTripDraft(
          circleSpots.filter((s) => state.selectedSpotIds.includes(s.id)),
          scopeDest,
          activeCircle?.name || '',
        )
      : null;
    const displayTitle = td.title || (fallbackSmart?.title || '');
    const displayDest = td.destination || (fallbackSmart?.destination || '');
    const displayDays = td.daysCount || (fallbackSmart?.daysCount || 3);

    const renderSpotRow = (s) => {
      const checked = state.selectedSpotIds.includes(s.id);
      const m = CATEGORY_META[s.category] || CATEGORY_META.sight;
      return `<label class="select-spot-row ${checked ? 'selected' : ''}">
        <input type="checkbox" data-pick-spot="${escapeHtml(s.id)}" ${checked ? 'checked' : ''} />
        <div><strong>${m.emoji} ${escapeHtml(s.title)}</strong><div class="dest-tag">${escapeHtml(s.destination)} · ❤️ ${s.voteCount}${s.hasCoords ? ' · 已定位' : ''}</div></div>
      </label>`;
    };

    const parsed = ti.parsed && ti.parsed.ok ? ti.parsed : null;
    const statusBox = ti.status
      ? `<div class="${ti.statusType === 'ok' ? 'banner-ok' : ti.statusType === 'error' ? 'banner-alert' : 'import-status-info'}" style="margin:0">${escapeHtml(ti.status)}</div>`
      : '';

    const wizardBody = isImportMode
      ? `
        <div class="form-stack">
          <div>
            <span class="field-label">方式 A：直接丟檔案進來自動解析（裝置端免費解析＋自動 OCR，不上傳雲端）</span>
            <label class="file-dropzone" id="import-file-dropzone" for="import-tour-file">
              <input type="file" id="import-tour-file" accept=".pdf,.docx,.pptx,.xlsx,.csv,.tsv,.txt,.md,.png,.jpg,.jpeg,.webp,.doc,.ppt,.xls" hidden ${ti.loading ? 'disabled' : ''} />
              <div class="file-dropzone-title" id="import-ocr-progress-text">${ti.loading && ti.fileName ? escapeHtml(ti.status || `⏳ 正在解析「${ti.fileName}」…`) : '📂 點此選擇檔案，或直接拖曳到這裡'}</div>
              <div class="file-format-badges">
                <span class="meta-tag meta-tag-person">PDF</span>
                <span class="meta-tag meta-tag-person">掃描 PDF / 圖片 OCR</span>
                <span class="meta-tag">Word .docx</span>
                <span class="meta-tag">PPT .pptx</span>
                <span class="meta-tag">Excel .xlsx</span>
                <span class="meta-tag">CSV / TXT</span>
              </div>
              <div class="dest-tag">${ti.fileName ? `目前檔案：${escapeHtml(ti.fileName)}` : '上限 20 MB · 支援文字／掃描圖形 PDF、行程截圖（JPG/PNG/WebP）與 Excel／CSV 表格'}</div>
            </label>
            ${ti.loading && ti.ocrRunning ? `
              <div class="ocr-action-row">
                <button type="button" class="btn-secondary btn-sm" id="btn-abort-tour-ocr">⏹️ 停止辨識（先用已辨識頁數解析）</button>
              </div>` : ''}
            <div class="template-download-row">
              <span class="dest-tag">📥 要請親友或旅行社填寫？</span>
              <button type="button" class="btn-ghost btn-sm" data-download-template="itinerary_csv">📊 下載 Excel/CSV 範本</button>
              <button type="button" class="btn-ghost btn-sm" data-download-template="itinerary_txt">📝 下載文字範本</button>
              <button type="button" class="btn-ghost btn-sm" data-copy-template="itinerary_txt">📋 複製文字範本（貼 LINE）</button>
            </div>
          </div>
          <div class="import-divider">或貼上旅行社網址自動抓取</div>
          ${urlSpots.length > 0 ? `
            <div>
              <span class="field-label">從目前旅遊圈快速帶入已收藏連結：</span>
              <div class="import-quick-chips">
                ${urlSpots.map((s) => `<button type="button" class="filter-pill" data-quick-tour-url="${escapeHtml(sanitizeHttpUrl(s.sourceUrl))}">🔗 ${escapeHtml(s.title.slice(0, 26))}${s.title.length > 26 ? '…' : ''}</button>`).join('')}
              </div>
            </div>` : ''}
          <div>
            <label class="field-label" for="import-tour-url">方式 B：貼上旅行社團體行程網址（自動抓取每日行程＋航班＋住宿）</label>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <input class="field-input" style="flex:1;min-width:220px" id="import-tour-url" type="url" placeholder="https://hillmont.tw/activities/camino2/" value="${escapeHtml(ti.url)}" />
              <button type="button" class="btn-secondary" id="btn-fetch-tour-url" ${ti.loading ? 'disabled' : ''}>${ti.loading ? '抓取解析中…' : '🔍 自動抓取行程'}</button>
            </div>
            <p class="dest-tag" style="margin:4px 0 0">自動解析參考航班、多日合併天數（如第1~2天）、餐食與旅館；自動略過注意事項與取消條款。</p>
          </div>
          <div class="import-divider">或直接貼上行程文字（任何網站通用、掃描檔也適用）</div>
          <div>
            <label class="field-label" for="import-tour-text">方式 C：複製旅行社網頁或文件的「參考航班＋每日行程」貼在這裡</label>
            <textarea class="field-textarea" id="import-tour-text" rows="5" placeholder="從旅行社網頁、PDF 或文件全選複製（或複製『參考航班＋每日行程』）貼在這裡，即可一鍵解析出完整天數、景點、餐食、飯店與航班！">${escapeHtml(ti.rawText)}</textarea>
            <div style="display:flex;justify-content:flex-end;margin-top:8px">
              <button type="button" class="btn-secondary" id="btn-parse-tour-text">⚡ 解析文字行程</button>
            </div>
          </div>
          ${statusBox}
          ${parsed ? `
            <div class="import-preview-card">
              <div class="form-grid-2">
                <div><label class="field-label" for="import-title">旅程名稱 *</label><input class="field-input" id="import-title" maxlength="100" value="${escapeHtml(parsed.title)}" /></div>
                <div><label class="field-label" for="import-dest">目的地</label><input class="field-input" id="import-dest" maxlength="60" value="${escapeHtml(parsed.destination)}" /></div>
                <div><label class="field-label" for="import-date">出發日期（選填）</label><input class="field-input" id="import-date" type="date" value="${escapeHtml(parsed.startDate || '')}" /></div>
                <div style="display:flex;flex-direction:column;justify-content:flex-end">
                  <div class="import-stats-row">
                    <span class="meta-tag meta-tag-person">📅 共 ${parsed.summaryStats.daysCount} 天</span>
                    <span class="meta-tag">📍 ${parsed.summaryStats.stopsCount} 個行程站點</span>
                    <span class="meta-tag">✈️ ${parsed.summaryStats.flightsCount} 筆航班</span>
                    <span class="meta-tag">🏨 ${parsed.summaryStats.hotelsCount} 間住宿</span>
                  </div>
                </div>
              </div>
              <div class="import-preview-list">
                ${parsed.logistics.some((l) => l.kind === 'flight') ? `
                  <div class="import-preview-day">
                    <div class="import-preview-day-title">✈️ 已辨識參考航班（將自動填入「航班住宿」分頁）</div>
                    <div class="import-preview-stops">${parsed.logistics.filter((l) => l.kind === 'flight').map((f) => escapeHtml(`${f.title} · ${f.dateTimeLabel}`)).join('<br />')}</div>
                  </div>` : ''}
                ${parsed.days.map((d) => `
                  <div class="import-preview-day">
                    <div class="import-preview-day-title">${escapeHtml(d.title || `Day ${d.dayNumber}`)}</div>
                    <div class="import-preview-stops">${(d.stops || []).length ? d.stops.map((st) => escapeHtml(`${CATEGORY_META[st.category]?.emoji || '📍'} ${st.title}`)).join(' → ') : '（尚無站點）'}</div>
                  </div>`).join('')}
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">
                <button type="button" class="btn-secondary" id="btn-clear-tour-import">清除重填</button>
                <button type="button" class="btn-primary" id="btn-commit-tour-import">✨ 匯入並建立完整出遊計畫</button>
              </div>
            </div>` : ''}
        </div>`
      : `
        <form id="form-create-trip" class="form-stack">
          <div class="form-grid-2">
            <div><label class="field-label">旅程名稱 *</label><input class="field-input" id="trip-title" required maxlength="100" placeholder="例如：2027 家族京都慢活之旅" value="${escapeHtml(displayTitle)}" /></div>
            <div><label class="field-label">目的地</label><input class="field-input" id="trip-dest" maxlength="60" placeholder="例如：京都" value="${escapeHtml(displayDest)}" /></div>
            <div><label class="field-label">出發日期（選填）</label><input class="field-input" id="trip-date" type="date" value="${escapeHtml(td.startDate || '')}" /></div>
            <div><label class="field-label">出遊天數（1～90 天）</label><input class="field-input" id="trip-days" type="number" min="1" max="90" value="${escapeHtml(String(displayDays))}" /></div>
          </div>
          <div>
            <span class="field-label">${scopeDest !== 'all' ? `「${escapeHtml(scopeDest)}」靈感（已選 ${state.selectedSpotIds.length} 個）` : `勾選要排入的靈感（已選 ${state.selectedSpotIds.length} 個）`}</span>
            <div class="form-grid-2">
              ${primarySpots.length === 0
                ? '<div class="empty-box">此地區尚無靈感，可展開加選其他地區或直接建立空白行程表。</div>'
                : primarySpots.map(renderSpotRow).join('')}
            </div>
            ${otherSpots.length > 0 ? `
              <div class="other-spots-toggle">
                <button type="button" class="btn-secondary btn-sm" id="btn-toggle-other-spots">
                  ${td.showOtherSpots
                    ? '－ 收合其他地區靈感'
                    : `＋ 加選其他地區靈感（還有 ${otherSpots.length} 個${otherDestPreview ? `：${escapeHtml(otherDestPreview)}` : ''}）`}
                </button>
                ${td.showOtherSpots ? `<div class="form-grid-2" style="margin-top:10px">${otherSpots.map(renderSpotRow).join('')}</div>` : ''}
              </div>` : ''}
          </div>
          <div style="display:flex;justify-content:flex-end">
            <button type="submit" class="btn-primary">✨ 一鍵智慧排程並建立</button>
          </div>
        </form>`;

    return `
      <div class="card-panel">
        <div class="section-bar">
          <div>
            <h2 style="margin:0;font-size:1.2rem">${isImportMode ? '匯入檔案／旅行社行程' : '智慧產出出遊計畫'}</h2>
            <p class="dest-tag" style="margin:2px 0 0">${isImportMode
              ? '支援上傳 PDF／Word／PPT／Excel／CSV，或貼上旅行社網址／文字，一鍵帶入完整行程、住宿與航班。'
              : scopeDest !== 'all'
                ? `已依「${escapeHtml(scopeDest)}」預設勾選 ${primarySpots.length} 個靈感，名稱與目的地已智慧帶出（均可修改）。`
                : '勾選想去靈感後，依地理位置自動分天並排好順路動線。'}</p>
          </div>
          ${activeTrip ? '<button class="btn-secondary" id="btn-cancel-wizard">返回行程</button>' : ''}
        </div>
        <div class="mode-tabs">
          <button type="button" class="mode-tab ${!isImportMode ? 'active' : ''}" data-wizard-mode="spots">✨ 從靈感庫勾選排程</button>
          <button type="button" class="mode-tab ${isImportMode ? 'active' : ''}" data-wizard-mode="import">📄 匯入檔案／旅行社行程</button>
        </div>
        ${wizardBody}
      </div>`;
  }

  const days = activeTrip.days || [];
  const liveFocus = computeLiveTripFocus(activeTrip);
  if (liveFocus.isLiveToday && !state.liveAutoFocusedTrips.has(activeTrip.id)) {
    state.liveAutoFocusedTrips.add(activeTrip.id);
    state.activeDayIdx = liveFocus.dayIdx;
  }
  const day = days[Math.min(state.activeDayIdx, Math.max(0, days.length - 1))];
  const backupStops = Array.isArray(activeTrip.backupStops) ? activeTrip.backupStops : [];

  let tabBody = '';
  if (state.activeTripTab === 'itinerary') {
    const tripScope = resolveGeoScopeSync({}, {
      tripDestination: activeTrip.destination || '',
      tripTitle: activeTrip.title || '',
    });
    const scopeDisplay = tripScope.scopeLabel || activeTrip.destination || '';
    let unlocatedTripStops = 0;
    let oobCount = 0;
    let geocodableCount = 0;
    days.forEach((d) => {
      (d.stops || []).forEach((st) => {
        if (!st || !isGeocodableStop(st)) return;
        geocodableCount += 1;
        if (!st.hasCoords) {
          unlocatedTripStops += 1;
        } else if (isStopOutOfScope(st, activeTrip)) {
          oobCount += 1;
        }
      });
    });
    const isBatchHere = state.geoBatch.running && state.geoBatch.tripId === activeTrip.id;
    const geoBatchHtml = isBatchHere
      ? `<div class="geo-batch-bar"><span>📍 正在依名稱定位（${state.geoBatch.done} / ${state.geoBatch.total}）：${escapeHtml(state.geoBatch.currentTitle)}</span><button type="button" class="btn-secondary btn-sm" id="btn-stop-geo-batch">停止</button></div>`
      : oobCount > 0
        ? `<div class="geo-batch-bar is-warning">
            <span>⚠️ 發現 ${oobCount} 個景點座標疑似超出「${escapeHtml(scopeDisplay || '目的地')}」範圍${unlocatedTripStops > 0 ? `（另有 ${unlocatedTripStops} 個未定位）` : ''}</span>
            <div class="geo-batch-actions">
              <button type="button" class="btn-primary btn-sm" id="btn-regeocode-oob">🔄 重抓越界景點（${oobCount}）</button>
              ${unlocatedTripStops > 0 ? `<button type="button" class="btn-secondary btn-sm" id="btn-geocode-trip">📍 補定未定位（${unlocatedTripStops}）</button>` : ''}
              <button type="button" class="btn-ghost btn-sm" id="btn-regeocode-all">🔄 全趟重抓</button>
            </div>
          </div>`
        : unlocatedTripStops > 0
          ? `<div class="geo-batch-bar">
              <span>尚有 ${unlocatedTripStops} 個景點未定位${scopeDisplay ? `（🔒 鎖定範圍：${escapeHtml(scopeDisplay)}）` : '（開啟各天會自動定位當日）'}</span>
              <div class="geo-batch-actions">
                <button type="button" class="btn-secondary btn-sm" id="btn-geocode-trip">📍 一鍵定位全趟（${unlocatedTripStops}）</button>
                <button type="button" class="btn-ghost btn-sm" id="btn-regeocode-all">🔄 全趟重抓</button>
              </div>
            </div>`
          : geocodableCount > 0
            ? `<div class="geo-batch-bar">
                <span>${scopeDisplay ? `🔒 定位範圍：${escapeHtml(scopeDisplay)}` : '目前景點皆已定位'}${!scopeDisplay ? '（可點標題旁「修改目的地」鎖定國家／縣市）' : ''}</span>
                <div class="geo-batch-actions">
                  <button type="button" class="btn-ghost btn-sm" id="btn-regeocode-all">🔄 重新定位全趟</button>
                </div>
              </div>`
            : '';

    const focusBannerHtml = liveFocus.isLiveToday
      ? `<div class="live-focus-banner no-print">
          <div>
            <div style="font-size:0.78rem;opacity:0.9">📍 出遊進行中 · 今日焦點 Day ${liveFocus.dayNumber}（${escapeHtml(liveFocus.todayIso)}）</div>
            <p class="live-focus-title">${liveFocus.nextStop ? `下一站：${escapeHtml(liveFocus.nextStop.timeSlot || '')} ${escapeHtml(liveFocus.nextStop.title)}` : '今天自由漫步'}</p>
          </div>
          <div class="live-focus-actions">
            ${liveFocus.dayIdx !== state.activeDayIdx ? `<button type="button" class="btn-secondary btn-sm" data-day-tab="${liveFocus.dayIdx}">跳回今日</button>` : ''}
            ${liveFocus.nextStop ? `<button type="button" class="btn-secondary btn-sm" data-driver-direct="${liveFocus.dayIdx}:${liveFocus.nextStopIdx}">🚕 問路卡</button>` : ''}
            ${liveFocus.nextStop ? `<a class="btn-secondary btn-sm" href="${escapeHtml(buildNavUrl(liveFocus.nextStop))}" target="_blank" rel="noopener noreferrer">導航</a>` : ''}
          </div>
        </div>`
      : (liveFocus.isUpcoming
          ? `<div class="live-focus-banner is-upcoming no-print">
              <div>
                <div style="font-size:0.78rem;font-weight:600">⏳ 倒數出發 · ${escapeHtml(activeTrip.startDate)}</div>
                <p class="live-focus-title">距離這趟出發還有 ${liveFocus.daysUntilStart} 天！</p>
              </div>
              <button type="button" class="btn-secondary btn-sm" data-trip-tab="checklist">檢查行前清單</button>
            </div>`
          : '');

    const backupPoolHtml = `
      <div class="backup-pool-box no-print">
        <div class="backup-pool-head">
          <div>
            <strong style="color:var(--primary)">☔ 雨天／客滿備案口袋（${backupStops.length}）</strong>
            <div class="dest-tag" style="margin-top:2px">遇到下雨、公休或排隊太長，按一下就能換入今日行程（自動保留原時段）</div>
          </div>
          <button type="button" class="btn-secondary btn-sm" id="btn-open-add-backup">＋ 新增備案</button>
        </div>
        ${backupStops.length === 0
          ? '<p class="dest-tag" style="margin:4px 0 0">目前還沒有備案景點，可在上方任何一站按「☔ 備案」移進來，或點右邊「＋ 新增備案」。</p>'
          : backupStops.map((bak) => {
              const reasonLabel = BACKUP_REASONS[bak.reason] || BACKUP_REASONS.spare;
              const catEmoji = CATEGORY_META[bak.category]?.emoji || '📍';
              return `
                <div class="backup-item-card">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                    <div style="min-width:0">
                      <span class="meta-tag">${escapeHtml(reasonLabel)}</span>
                      <strong style="margin-left:4px">${catEmoji} ${escapeHtml(bak.title)}</strong>
                      ${bak.address ? `<div class="dest-tag" style="margin-top:2px">${escapeHtml(bak.address)}</div>` : ''}
                    </div>
                    <button type="button" class="icon-btn" title="移除備案" data-rm-backup="${escapeHtml(bak.id)}">🗑</button>
                  </div>
                  <div class="backup-item-actions">
                    ${day ? `<button type="button" class="btn-secondary btn-sm" data-promote-backup="${escapeHtml(bak.id)}">➕ 插入 Day ${day.dayNumber}</button>` : ''}
                    ${day && (day.stops || []).length > 0 ? `
                      <select class="field-select swap-select-compact" data-swap-backup="${escapeHtml(bak.id)}" aria-label="與當日景點對調">
                        <option value="">🔄 與 Day ${day.dayNumber} 某站對調…</option>
                        ${day.stops.map((st, tIdx) => `<option value="${tIdx}">${tIdx + 1}. ${escapeHtml(st.timeSlot || '')} ${escapeHtml(String(st.title || '').slice(0, 14))}</option>`).join('')}
                      </select>` : ''}
                  </div>
                </div>`;
            }).join('')}
      </div>`;

    tabBody = `
      ${focusBannerHtml}
      <div class="planner-layout">
        <div>
          <div class="day-tab-strip">
            ${days.map((d, i) => `<button class="day-tab ${i === state.activeDayIdx ? 'active' : ''}" data-day-tab="${i}">Day ${d.dayNumber}（${(d.stops || []).length}）</button>`).join('')}
          </div>
          ${day ? `
            <div class="section-bar" style="margin-bottom:8px;align-items:flex-start">
              <div>
                <h3 style="margin:0;font-size:1.02rem">${escapeHtml(day.title || `Day ${day.dayNumber}`)}</h3>
                <div id="day-weather-slot"></div>
              </div>
              <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
                <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
                  <button type="button" class="btn-secondary btn-sm" id="btn-open-add-day-stop">＋ 補加景點</button>
                  ${(day.stops || []).some((st) => st && !st.hasCoords && isGeocodableStop(st)) ? '<button type="button" class="btn-secondary btn-sm" id="btn-geocode-day">📍 定位當日</button>' : ''}
                  ${(day.stops || []).length >= 2 ? '<button class="btn-ghost btn-sm" id="btn-optimize-day">一鍵順路排序</button>' : ''}
                </div>
                ${(day.stops || []).length >= 2 ? '<span class="dest-tag" style="font-size:0.74rem">可拖曳 ⋮⋮ 或點編號直接跳位</span>' : ''}
              </div>
            </div>
            <div class="timeline-list">
              ${(day.stops || []).length === 0 ? '<div class="empty-box">這天尚無景點，點上方「＋ 補加景點」就能直接從靈感庫挑或手動新增。</div>' : day.stops.map((st, sIdx) => `
                <div class="stop-row ${st.locked ? 'is-locked' : ''}" draggable="true" data-drag-stop="${sIdx}">
                  <div class="stop-row-head">
                    <span class="drag-handle" title="拖曳調整順序">⋮⋮</span>
                    <select class="stop-order-select" data-jump-stop="${sIdx}" aria-label="快速調整順位">
                      ${day.stops.map((_, optIdx) => `<option value="${optIdx}" ${optIdx === sIdx ? 'selected' : ''}>${optIdx + 1}</option>`).join('')}
                    </select>
                    <div class="stop-main">
                      <h4 class="stop-title">${escapeHtml(CATEGORY_META[st.category]?.emoji || '📍')} ${escapeHtml(st.title)} ${st.locked ? '<span class="meta-tag meta-tag-person" style="margin-left:4px">🔒 已鎖定</span>' : ''}</h4>
                      ${st.hasCoords ? `<p class="stop-address">📍 ${escapeHtml(st.address || `${Number(st.lat).toFixed(4)}, ${Number(st.lng).toFixed(4)}`)}</p>` : (st.address ? `<p class="stop-address">${escapeHtml(st.address)}</p>` : '')}
                      ${isStopOutOfScope(st, activeTrip) ? `<div class="out-of-scope-badge">⚠️ 座標疑似跑出「${escapeHtml(scopeDisplay || '目的地')}」範圍，建議點 📍 或上方一鍵重抓</div>` : ''}
                      ${st.notes && st.notes !== st.address ? `<p class="stop-notes-inline">${escapeHtml(st.notes)}</p>` : ''}
                    </div>
                    <div class="stop-actions">
                      <button class="icon-btn ${st.hasCoords ? 'is-located' : ''}" title="${st.hasCoords ? '已定位（點此重新搜尋或調整座標）' : '依名稱定位或搜尋地點'}" data-locate-stop="${sIdx}">📍</button>
                      <button class="icon-btn ${st.locked ? 'is-locked' : ''}" title="${st.locked ? '已鎖定（點此解鎖）' : '鎖定位置（順路排序時不移動）'}" data-lock-stop="${sIdx}">${st.locked ? '🔒' : '🔓'}</button>
                      <button class="icon-btn" data-move-stop="${sIdx}:-1" ${sIdx === 0 ? 'disabled' : ''}>↑</button>
                      <button class="icon-btn" data-move-stop="${sIdx}:1" ${sIdx === day.stops.length - 1 ? 'disabled' : ''}>↓</button>
                      <button class="icon-btn" data-rm-stop="${sIdx}">🗑</button>
                    </div>
                  </div>
                  <div class="stop-controls-row">
                    <input class="time-input" type="time" data-stop-time="${sIdx}" value="${escapeHtml(st.timeSlot || '09:30')}" />
                    <input class="field-input" style="flex:1;min-width:130px;padding:5px 9px;font-size:0.84rem" placeholder="交通或叮嚀備註..." data-stop-note="${sIdx}" value="${escapeHtml(st.transportNote || '')}" />
                    ${days.length > 1 ? `<select class="field-select" style="width:94px;padding:5px 8px;font-size:0.82rem" data-stop-day="${sIdx}">${days.map((d, dIdx) => `<option value="${dIdx}" ${dIdx === state.activeDayIdx ? 'selected' : ''}>D${d.dayNumber}</option>`).join('')}</select>` : ''}
                  </div>
                  <div class="stop-extra-actions no-print">
                    <button type="button" class="chip-action-btn" data-driver-stop="${sIdx}">🚕 問路卡</button>
                    <button type="button" class="chip-action-btn" data-expense-stop="${sIdx}">💰 記帳</button>
                    <button type="button" class="chip-action-btn" data-rename-stop="${sIdx}">✏️ 改名稱</button>
                    <button type="button" class="chip-action-btn" data-stash-stop="${sIdx}">☔ 移至備案</button>
                  </div>
                </div>
                ${sIdx < day.stops.length - 1 ? `<div class="leg-connector" data-leg-slot="${sIdx}"></div>` : ''}`).join('')}
            </div>
            ${backupPoolHtml}` : ''}
        </div>
        <div class="card-panel">
          <div class="map-toolbar">
            <div>
              <h3 style="margin:0;font-size:1rem">${state.mapScope === 'all' ? '全趟行程總覽地圖' : `Day ${day?.dayNumber || 1} 動線地圖`}</h3>
              <p class="dest-tag" style="margin:2px 0 0">OpenStreetMap ＋ OSRM 免金鑰真實道路路線</p>
            </div>
            <a class="btn-ghost btn-sm" href="${escapeHtml(buildRouteNavUrl(day?.stops || []))}" target="_blank" rel="noopener noreferrer">Google Maps 導航</a>
          </div>
          <div class="map-toolbar">
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="filter-pill ${state.mapScope === 'day' ? 'active' : ''}" data-map-scope="day">🗺️ 單日路線</button>
              <button type="button" class="filter-pill ${state.mapScope === 'all' ? 'active' : ''}" data-map-scope="all">🌈 全趟總覽</button>
            </div>
            ${state.mapScope === 'day' ? `
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <button type="button" class="filter-pill ${state.routeProfile === 'driving' ? 'active' : ''}" data-route-profile="driving">🚗 開車</button>
                <button type="button" class="filter-pill ${state.routeProfile === 'foot' ? 'active' : ''}" data-route-profile="foot">🚶 步行</button>
              </div>` : ''}
          </div>
          ${geoBatchHtml}
          <div id="map-route-summary" class="route-summary-bar"></div>
          <div id="leaflet-map" class="leaflet-box"></div>
          ${state.mapScope === 'all' && days.length > 0 ? `
            <div class="map-legend">
              ${days.map((d, dIdx) => `<span class="map-legend-item"><span class="map-legend-dot" style="background:${sanitizeCssHexColor(getDayColor(dIdx))}"></span>Day ${escapeHtml(String(d.dayNumber ?? dIdx + 1))}（${(d.stops || []).length}）</span>`).join('')}
            </div>` : ''}
        </div>
      </div>`;
  } else if (state.activeTripTab === 'checklist') {
    const chk = activeTrip.checklist || [];
    const done = chk.filter((i) => i.done).length;
    const pct = chk.length ? Math.round((done / chk.length) * 100) : 0;
    tabBody = `
      <div class="section-bar" style="margin-bottom:4px">
        <div><h3 style="margin:0;font-size:1.05rem">行前準備與打包分工</h3><p class="dest-tag" style="margin:2px 0 0">已完成 ${done} / ${chk.length} 項（${pct}%）</p></div>
        <button class="btn-ghost btn-sm" id="btn-chk-tpl">套用常用範本</button>
      </div>
      <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
      <form id="form-add-chk" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px">
        <input class="field-input" style="flex:1;min-width:180px" id="chk-title" required placeholder="新增打包或待辦項目..." />
        <select class="field-select field-compact" id="chk-cat">${Object.entries(CHECKLIST_CATS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
        <input class="field-input field-compact" id="chk-assignee" placeholder="負責親友" />
        <button type="submit" class="btn-primary">加入</button>
      </form>
      ${chk.length === 0 ? '<div class="empty-box">尚無行前清單項目。</div>' : chk.map((item) => `
        <div class="checklist-row ${item.done ? 'is-done' : ''}">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
            <input type="checkbox" data-toggle-chk="${escapeHtml(item.id)}" ${item.done ? 'checked' : ''} />
            <span class="checklist-title">${escapeHtml(item.title)}</span>
          </label>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="meta-tag">${escapeHtml(CHECKLIST_CATS[item.category] || '待辦')}</span>
            <span class="meta-tag meta-tag-person">${escapeHtml(item.assignee || '每人')}</span>
            <button class="icon-btn" data-del-chk="${escapeHtml(item.id)}">🗑</button>
          </div>
        </div>`).join('')}`;
  } else if (state.activeTripTab === 'logistics') {
    const logs = activeTrip.logistics || [];
    tabBody = `
      <form id="form-add-log" class="form-stack" style="margin-bottom:14px;padding-bottom:14px;border-bottom:1px solid var(--border-soft)">
        <div class="form-grid-2">
          <select class="field-select" id="log-kind">${Object.entries(LOGISTICS_KINDS).map(([k, v]) => `<option value="${k}">${v.emoji} ${v.label}</option>`).join('')}</select>
          <input class="field-input" id="log-title" required placeholder="名稱（航班／飯店／餐廳）" />
          <input class="field-input" id="log-time" placeholder="時間（例如：10/12 08:50 起飛）" />
          <input class="field-input" id="log-code" placeholder="訂位代號（選填）" />
          <input class="field-input" id="log-addr" placeholder="地址或航廈（選填）" />
          <input class="field-input" id="log-notes" placeholder="備註（選填）" />
        </div>
        <div><button type="submit" class="btn-primary">新增備忘</button></div>
      </form>
      ${logs.length === 0 ? '<div class="empty-box">尚無航班或住宿備忘。</div>' : logs.map((l, idx) => `
        <div class="guide-stop-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start">
            <div>
              <strong>${LOGISTICS_KINDS[l.kind]?.emoji || '📌'} ${escapeHtml(l.title)}</strong>
              ${l.dateTimeLabel ? `<div class="dest-tag">${escapeHtml(l.dateTimeLabel)}</div>` : ''}
            </div>
            <button class="icon-btn" data-del-log="${escapeHtml(l.id)}">🗑</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">
            <button type="button" class="btn-secondary btn-sm" data-driver-log="${idx}">🚕 問路卡</button>
            ${l.confirmationCode ? `<button class="btn-ghost btn-sm" data-copy-text="${escapeHtml(l.confirmationCode)}">複製代號：${escapeHtml(l.confirmationCode)}</button>` : ''}
            ${l.address ? `<a class="btn-secondary btn-sm" href="${escapeHtml(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(l.address)}`)}" target="_blank" rel="noopener noreferrer">開啟地圖</a>` : ''}
          </div>
          ${l.notes ? `<p class="dest-tag" style="margin:8px 0 0">${escapeHtml(l.notes)}</p>` : ''}
        </div>`).join('')}`;
  } else if (state.activeTripTab === 'poll') {
    const tally = tallyDatePoll(activeTrip.datePoll);
    const defaultVoter = state.cfg.displayName || '我';
    tabBody = `
      <div class="section-bar" style="margin-bottom:10px">
        <div>
          <h3 style="margin:0;font-size:1.05rem">🗳️ 出遊喬日期投票（${tally.totalVoters} 人表態）</h3>
          <p class="dest-tag" style="margin:2px 0 0">不用再怕 LINE 訊息洗版！大家填好方便日期，最高票一鍵定案為出發日。</p>
        </div>
        ${tally.options.length > 0 ? '<button type="button" class="btn-ghost btn-sm" id="btn-copy-poll-line">💬 複製投票召集令貼 LINE</button>' : ''}
      </div>
      <form id="form-add-poll" class="form-stack" style="margin-bottom:14px;padding-bottom:14px;border-bottom:1px solid var(--border-soft)">
        <div class="form-grid-2">
          <div><label class="field-label" for="poll-start">候選出發日 *</label><input class="field-input" id="poll-start" type="date" required /></div>
          <div><label class="field-label" for="poll-end">回程日（選填）</label><input class="field-input" id="poll-end" type="date" /></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <input class="field-input" style="flex:1;min-width:180px" id="poll-label" maxlength="60" placeholder="備註標籤（例如：五一連假、週末兩日）" />
          <button type="submit" class="btn-primary">＋ 新增候選日期</button>
        </div>
      </form>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <label class="field-label" for="poll-voter-name" style="margin:0">投票者暱稱：</label>
        <input class="field-input" style="max-width:180px;padding:6px 10px" id="poll-voter-name" maxlength="30" value="${escapeHtml(defaultVoter)}" placeholder="可代長輩填名" />
        <span class="dest-tag">（同一支手機也可改名字幫長輩代投）</span>
      </div>
      ${tally.options.length === 0
        ? '<div class="empty-box">目前還沒有候選日期，先新增 2～3 個可能出發日丟進 LINE 群組一起投票吧！</div>'
        : tally.options.map((opt) => {
            const isWin = opt.id === tally.winnerId;
            const rangeText = opt.endDate ? `${opt.startDate} ～ ${opt.endDate}` : opt.startDate;
            const myVote = opt.votes?.[defaultVoter] || '';
            return `
              <div class="poll-option-card ${isWin ? 'is-winner' : ''}">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap">
                  <div>
                    <strong style="font-size:1rem">${escapeHtml(rangeText)}</strong>
                    ${opt.daysSpan ? `<span class="meta-tag" style="margin-left:6px">${opt.daysSpan} 天</span>` : ''}
                    ${opt.label ? `<span class="meta-tag meta-tag-person" style="margin-left:4px">${escapeHtml(opt.label)}</span>` : ''}
                    ${isWin ? '<span class="stamp-badge" style="margin-left:6px;background:#e6f4ea;color:#137333">👑 最高共識</span>' : ''}
                  </div>
                  <div style="display:flex;gap:6px;align-items:center">
                    <button type="button" class="btn-secondary btn-sm" data-apply-poll-date="${escapeHtml(opt.id)}">✅ 設為正式出發日</button>
                    <button type="button" class="icon-btn" title="刪除選項" data-del-poll="${escapeHtml(opt.id)}">🗑</button>
                  </div>
                </div>
                <div class="poll-vote-row">
                  <button type="button" class="filter-pill ${myVote === 'yes' ? 'active' : ''}" data-cast-poll="${escapeHtml(opt.id)}:yes">⭕ 可以（${opt.yes.length}）</button>
                  <button type="button" class="filter-pill ${myVote === 'maybe' ? 'active' : ''}" data-cast-poll="${escapeHtml(opt.id)}:maybe">🔺 待確認（${opt.maybe.length}）</button>
                  <button type="button" class="filter-pill ${myVote === 'no' ? 'active' : ''}" data-cast-poll="${escapeHtml(opt.id)}:no">❌ 不行（${opt.no.length}）</button>
                </div>
                <div class="dest-tag">
                  ⭕ ${escapeHtml(opt.yes.join('、') || '無')} ｜ 🔺 ${escapeHtml(opt.maybe.join('、') || '無')} ｜ ❌ ${escapeHtml(opt.no.join('、') || '無')}
                </div>
              </div>`;
          }).join('')}`;
  } else if (state.activeTripTab === 'expenses') {
    const expenses = Array.isArray(activeTrip.expenses) ? activeTrip.expenses : [];
    const summary = calculateExpenseSummary(expenses);
    const members = getSuggestedMembers(activeTrip);
    const ed = state.expenseDraft;
    const defaultPayer = ed.payer || state.cfg.displayName || members[0] || '我';
    const defaultSplitInput = ed.splitInput || (ed.splitMode === 'equal' ? members.join(', ') : '');
    const currencyTags = Object.entries(summary.byCurrency)
      .map(([code, amt]) => `<span class="meta-tag">${escapeHtml(code)} ${amt.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}</span>`)
      .join(' ');
    const todayStr = new Date().toISOString().slice(0, 10);

    tabBody = `
      <div class="expense-summary-grid">
        <div class="expense-stat-card">
          <div class="dest-tag">全團總花費（折合台幣）</div>
          <div class="expense-stat-value">NT$ ${summary.totalBase.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px">${currencyTags || '<span class="dest-tag">尚未記帳</span>'}</div>
        </div>
        <div class="expense-stat-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:8px">
          <div class="dest-tag">已記 ${expenses.length} 筆支出 · ${summary.balances.length} 位參與者</div>
          <div style="display:flex;flex-wrap:wrap;gap:8px">
            <button type="button" class="btn-secondary btn-sm" id="btn-export-exp-csv" ${expenses.length === 0 ? 'disabled' : ''}>📥 匯出 CSV</button>
            <button type="button" class="btn-ghost btn-sm" id="btn-copy-settlement" ${expenses.length === 0 ? 'disabled' : ''}>📋 複製結清明細</button>
          </div>
        </div>
      </div>

      ${expenses.length > 0 ? `
        <div class="transfer-card">
          <h3 style="margin:0 0 6px;font-size:0.98rem;color:var(--primary)">🧮 最簡結清轉帳建議</h3>
          ${summary.transfers.length === 0
            ? '<div class="dest-tag">目前帳務剛好打平，無須轉帳！</div>'
            : summary.transfers.map((tr) => `
              <div class="transfer-row">
                <span><strong>${escapeHtml(tr.from)}</strong> ➔ 轉給 <strong>${escapeHtml(tr.to)}</strong></span>
                <strong style="color:var(--primary)">NT$ ${tr.amount.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}</strong>
              </div>`).join('')}
          <div class="balance-pill-row">
            ${summary.balances.map((b) => {
              const cls = b.net > 0.01 ? 'pos' : b.net < -0.01 ? 'neg' : '';
              const netLabel = b.net > 0.01
                ? `應收 +${b.net.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}`
                : b.net < -0.01
                  ? `應付 ${b.net.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}`
                  : '已打平';
              return `<span class="balance-pill ${cls}">${escapeHtml(b.person)}（付 ${b.paid.toLocaleString('zh-TW', { maximumFractionDigits: 2 })} / 攤 ${b.share.toLocaleString('zh-TW', { maximumFractionDigits: 2 })} · ${netLabel}）</span>`;
            }).join('')}
          </div>
        </div>` : ''}

      <form id="form-add-exp" class="form-stack" style="margin-bottom:16px;padding-bottom:16px;border-bottom:1px solid var(--border-soft)">
        <div class="form-grid-2">
          <div><label class="field-label">消費項目 *</label><input class="field-input" id="exp-title" required maxlength="80" placeholder="例如：敘敘苑晚餐、JR Pass" value="${escapeHtml(ed.title)}" /></div>
          <div><label class="field-label">分類</label>
            <select class="field-select" id="exp-cat">
              ${Object.entries(EXPENSE_CATEGORIES).map(([k, v]) => `<option value="${k}" ${ed.category === k ? 'selected' : ''}>${v.emoji} ${v.label}</option>`).join('')}
            </select>
          </div>
          <div><label class="field-label">原幣金額 *</label><input class="field-input" id="exp-amount" type="number" step="0.01" min="0.01" required placeholder="例如：12000" value="${escapeHtml(ed.amount)}" /></div>
          <div><label class="field-label">幣別</label>
            <select class="field-select" id="exp-currency">
              ${SUPPORTED_CURRENCIES.map((c) => `<option value="${c.code}" ${ed.currency === c.code ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label">匯率（1 ${escapeHtml(ed.currency)} 折合幾 TWD）</label>
            <div style="display:flex;gap:8px">
              <input class="field-input" id="exp-rate" type="number" step="0.000001" min="0.000001" required value="${escapeHtml(ed.rateToBase)}" />
              <button type="button" class="btn-secondary btn-sm" id="btn-fetch-fx">🔄 抓即時匯率</button>
            </div>
            ${ed.fxStatus ? `<p class="dest-tag" style="margin:3px 0 0">${escapeHtml(ed.fxStatus)}</p>` : ''}
          </div>
          <div><label class="field-label">先墊付款人 *</label><input class="field-input" id="exp-payer" required maxlength="40" placeholder="例如：小明" value="${escapeHtml(defaultPayer)}" /></div>
          <div><label class="field-label">分攤方式</label>
            <select class="field-select" id="exp-split-mode">
              <option value="equal" ${ed.splitMode === 'equal' ? 'selected' : ''}>平均分攤</option>
              <option value="custom" ${ed.splitMode === 'custom' ? 'selected' : ''}>自訂金額比例</option>
            </select>
          </div>
          <div><label class="field-label">消費日期</label><input class="field-input" id="exp-date" type="date" value="${escapeHtml(ed.date || todayStr)}" /></div>
        </div>
        <div>
          <label class="field-label">${ed.splitMode === 'custom' ? '自訂分攤明細（格式：姓名:金額, 姓名2:金額，依原幣或比例計算）' : '參與分攤成員（逗號分隔）'}</label>
          <input class="field-input" id="exp-split-input" placeholder="${ed.splitMode === 'custom' ? '例如：小明:600, 小華:400' : '例如：小明, 小華, 媽媽'}" value="${escapeHtml(defaultSplitInput)}" />
        </div>
        <div><label class="field-label">備註（選填）</label><input class="field-input" id="exp-notes" maxlength="200" placeholder="例如：含服務費、刷卡手續費另計" value="${escapeHtml(ed.notes)}" /></div>
        <div><button type="submit" class="btn-primary">＋ 記一筆</button></div>
      </form>

      ${expenses.length === 0 ? '<div class="empty-box">還沒有記帳紀錄，輸入上面表單就能開始多幣別分帳並自動算出最簡結清！</div>' : expenses.map((exp) => {
        const cat = EXPENSE_CATEGORIES[exp.category] || EXPENSE_CATEGORIES.other;
        const amt = Number(exp.amount) || 0;
        const rate = Number(exp.rateToBase || (exp.currency === 'TWD' ? 1 : 0)) || 0;
        const twd = Math.round(amt * rate * 100) / 100;
        const isCustom = exp.splitMode === 'custom' && exp.customShares && typeof exp.customShares === 'object';
        const splitText = isCustom
          ? `自訂：${Object.entries(exp.customShares).map(([k, v]) => `${k} ${v}`).join('、')}`
          : `均分：${(Array.isArray(exp.participants) && exp.participants.length ? exp.participants : [exp.payer]).join('、')}`;
        return `
          <div class="expense-item-card">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">
              <div style="min-width:0">
                <strong>${cat.emoji} ${escapeHtml(exp.title)}</strong>
                <div class="dest-tag">${escapeHtml(exp.date || '')} · 付款人：${escapeHtml(exp.payer || '未指定')} · ${escapeHtml(cat.label)}</div>
                <div class="dest-tag">${escapeHtml(splitText)}</div>
                ${exp.notes ? `<div class="dest-tag">${escapeHtml(exp.notes)}</div>` : ''}
              </div>
              <div style="display:flex;align-items:flex-start;gap:8px;flex-shrink:0">
                <div style="text-align:right">
                  <div style="font-weight:700;color:var(--text-main)">${escapeHtml(String(exp.currency || 'TWD').toUpperCase())} ${amt.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}</div>
                  <div class="dest-tag">≈ NT$ ${twd.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}</div>
                </div>
                <button class="icon-btn" title="刪除" data-del-exp="${escapeHtml(exp.id)}">🗑</button>
              </div>
            </div>
          </div>`;
      }).join('')}`;
  } else if (state.activeTripTab === 'memories') {
    const mem = activeTrip.memories || { sharedAlbumUrl: '', summaryNote: '', dayHighlights: {} };
    const safeAlbum = sanitizeHttpUrl(mem.sharedAlbumUrl || '');
    const hlMap = mem.dayHighlights || {};
    tabBody = `
      <div class="memory-actions-bar">
        <button type="button" class="btn-primary btn-sm" id="btn-download-memory-poster">🖼️ 下載紀念拍立得海報 (.png)</button>
        <button type="button" class="btn-secondary btn-sm" id="btn-batch-mark-visited">✅ 一鍵將本趟景點標記「已踩點」</button>
        ${backupStops.length > 0 ? `<button type="button" class="btn-secondary btn-sm" id="btn-rollover-backups">🔥 遺珠備案（${backupStops.length}）退回靈感庫標記下次優先</button>` : ''}
      </div>
      <form id="form-save-memories" class="form-stack">
        <div>
          <label class="field-label" for="mem-album-url">📸 共享相簿連結（Google 相簿／iCloud 共享連結，不佔試算表空間）</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input class="field-input" style="flex:1;min-width:220px" id="mem-album-url" type="url" placeholder="https://photos.app.goo.gl/..." value="${escapeHtml(mem.sharedAlbumUrl || '')}" />
            ${safeAlbum ? `<a class="btn-secondary" href="${escapeHtml(safeAlbum)}" target="_blank" rel="noopener noreferrer">📸 開啟共享相簿</a>` : ''}
          </div>
        </div>
        <div>
          <label class="field-label" for="mem-summary">📝 旅程總結與心得（會印在紀念拍立得海報上）</label>
          <textarea class="field-textarea" id="mem-summary" rows="2" maxlength="600" placeholder="例如：第一次全家人一起自由行，每天笑聲不斷，最難忘嵐山的楓葉！">${escapeHtml(mem.summaryNote || '')}</textarea>
        </div>
        <div>
          <span class="field-label">🏆 每日精選 MVP 與金句日記</span>
          ${days.map((d) => {
            const hl = hlMap[String(d.dayNumber)] || {};
            return `
              <div class="memory-day-card">
                <strong style="color:var(--primary)">${escapeHtml(d.title || `Day ${d.dayNumber}`)}</strong>
                <div class="form-grid-2">
                  <div>
                    <label class="field-label" style="font-size:0.78rem">🏆 今日 MVP 景點／美食</label>
                    <input class="field-input" data-mem-mvp="${d.dayNumber}" maxlength="120" list="dl-day-${d.dayNumber}" placeholder="例如：清水寺、祇園湯豆腐" value="${escapeHtml(hl.mvp || '')}" />
                    <datalist id="dl-day-${d.dayNumber}">
                      ${(d.stops || []).map((st) => `<option value="${escapeHtml(st.title)}"></option>`).join('')}
                    </datalist>
                  </div>
                  <div>
                    <label class="field-label" style="font-size:0.78rem">💬 今日金句／小日記</label>
                    <input class="field-input" data-mem-quote="${d.dayNumber}" maxlength="260" placeholder="例如：阿公走了兩萬步還說要再走一圈！" value="${escapeHtml(hl.quote || '')}" />
                  </div>
                </div>
              </div>`;
          }).join('')}
        </div>
        <div style="display:flex;justify-content:flex-end">
          <button type="submit" class="btn-primary">💾 儲存旅途回憶</button>
        </div>
      </form>`;
  } else {
    const ext = TRIP_EXTENSIONS.find((x) => x.id === state.activeTripTab);
    tabBody = `<div class="ext-slot-card"><span class="meta-tag meta-tag-person">擴充模組</span><h3 style="margin:8px 0 4px">${escapeHtml(ext?.label || '')}</h3><p class="dest-tag" style="margin:0">${escapeHtml(ext?.desc || '')}</p></div>`;
  }

  const printExpSummary = calculateExpenseSummary(activeTrip.expenses || []);
  const printLogistics = (activeTrip.logistics || []).length
    ? `<section class="print-day-block">
        <h2 class="print-day-heading">航班與住宿備忘</h2>
        ${activeTrip.logistics.map((l) => `
          <div class="print-stop-card">
            <strong>${escapeHtml(LOGISTICS_KINDS[l.kind]?.emoji || '📌')} ${escapeHtml(l.title)}</strong>
            ${l.dateTimeLabel ? `<div>${escapeHtml(l.dateTimeLabel)}</div>` : ''}
            ${l.confirmationCode ? `<div>訂位代號：${escapeHtml(l.confirmationCode)}</div>` : ''}
            ${l.address ? `<div>地址：${escapeHtml(l.address)}</div>` : ''}
            ${l.notes ? `<div>備註：${escapeHtml(l.notes)}</div>` : ''}
          </div>`).join('')}
      </section>`
    : '';
  const printDays = days.map((d, dIdx) => {
    const dayDate = addDaysIso(activeTrip.startDate, dIdx);
    return `<section class="print-day-block">
      <h2 class="print-day-heading">${escapeHtml(d.title || `Day ${d.dayNumber}`)}${dayDate ? `（${escapeHtml(dayDate)}）` : ''}</h2>
      ${(d.stops || []).length === 0 ? '<p>當日尚無景點。</p>' : d.stops.map((st, sIdx) => `
        <div class="print-stop-card">
          <div><strong>${sIdx + 1}. ${escapeHtml(st.timeSlot || '')} · ${escapeHtml(CATEGORY_META[st.category]?.label || '景點')} — ${escapeHtml(st.title)}</strong>${st.locked ? ' [已鎖定]' : ''}</div>
          ${st.address ? `<div>地址：${escapeHtml(st.address)}</div>` : ''}
          ${st.transportNote ? `<div>交通／叮嚀：${escapeHtml(st.transportNote)}</div>` : ''}
          ${st.notes ? `<div>備註：${escapeHtml(st.notes)}</div>` : ''}
        </div>`).join('')}
    </section>`;
  }).join('');
  const printChecklist = (activeTrip.checklist || []).length
    ? `<section class="print-day-block">
        <h2 class="print-day-heading">行前準備清單（${activeTrip.checklist.filter((c) => c.done).length} / ${activeTrip.checklist.length} 完成）</h2>
        ${activeTrip.checklist.map((c) => `<div style="margin-bottom:4px">${c.done ? '☑' : '☐'} ${escapeHtml(c.title)}（${escapeHtml(c.assignee || '每人')}）</div>`).join('')}
      </section>`
    : '';
  const printExpenses = (activeTrip.expenses || []).length
    ? `<section class="print-day-block">
        <h2 class="print-day-heading">分帳摘要（全團總計 NT$ ${printExpSummary.totalBase.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}）</h2>
        ${printExpSummary.transfers.length === 0
          ? '<p>帳務已打平，無須轉帳。</p>'
          : printExpSummary.transfers.map((tr) => `<div>- ${escapeHtml(tr.from)} ➔ 轉給 ${escapeHtml(tr.to)}：NT$ ${tr.amount.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}</div>`).join('')}
      </section>`
    : '';

  return `
    <div class="app-screen-only">
      <div class="section-bar no-print">
        <div class="circle-strip">
          ${circleTrips.map((t) => `<button class="circle-chip ${t.id === activeTrip.id ? 'active' : ''}" data-select-trip="${escapeHtml(t.id)}">${escapeHtml(t.title)}</button>`).join('')}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn-secondary" id="btn-open-import-wizard">📄 匯入檔案／行程</button>
          <button class="btn-primary" id="btn-open-wizard">＋ 產出新計畫</button>
        </div>
      </div>

      <div class="card-panel">
        <div class="section-bar" style="margin-bottom:10px">
          <div>
            <h2 style="margin:0;font-size:1.22rem">${escapeHtml(activeTrip.title)}</h2>
            <p class="dest-tag" style="margin:2px 0 0">${escapeHtml(activeTrip.destination)} · ${escapeHtml(String(Math.max(Number(activeTrip.daysCount) || 1, days.length)))} 天${activeTrip.startDate ? ` · ${escapeHtml(activeTrip.startDate)} 出發` : ''}</p>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center" class="no-print">
            <button type="button" class="btn-secondary btn-sm" id="btn-edit-trip-meta">✏️ 修改目的地／名稱</button>
            <button type="button" class="btn-secondary btn-sm" id="btn-copy-trip-line">💬 LINE 懶人包</button>
            <button type="button" class="btn-secondary btn-sm" id="btn-export-ics">📅 匯出 .ics</button>
            <button type="button" class="btn-secondary btn-sm" id="btn-print-trip">🖨️ 列印／存 PDF</button>
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:0.84rem;font-weight:600;cursor:pointer">
              <input type="checkbox" id="toggle-guide" ${activeTrip.isPublicGuide ? 'checked' : ''} /> 公開唯讀手冊
            </label>
            ${activeTrip.isPublicGuide ? `
              <label style="display:inline-flex;align-items:center;gap:5px;font-size:0.8rem;color:#5c635f;cursor:pointer">
                <input type="checkbox" id="toggle-guide-codes" ${activeTrip.includeCodesInGuide ? 'checked' : ''} /> 含訂位代號
              </label>
              <button class="btn-ghost btn-sm" id="btn-copy-guide-link">複製手冊連結</button>
            ` : ''}
            <button class="btn-danger-ghost btn-sm" id="btn-del-trip">刪除</button>
          </div>
        </div>

        <div class="ext-tabs no-print">
          <button class="filter-pill ${state.activeTripTab === 'itinerary' ? 'active' : ''}" data-trip-tab="itinerary">🗓️ 每日行程</button>
          ${TRIP_EXTENSIONS.map((e) => `<button class="filter-pill ${state.activeTripTab === e.id ? 'active' : ''}" data-trip-tab="${e.id}">${escapeHtml(e.label)}</button>`).join('')}
        </div>
        ${tabBody}
      </div>
    </div>

    <section class="print-only-sheet">
      <div class="print-header">
        <div style="font-size:0.86rem;color:#0e5a5a;font-weight:700">旅伴圈 TripCircle · 出遊手冊</div>
        <h1 style="margin:4px 0;font-size:1.6rem">${escapeHtml(activeTrip.title)}</h1>
        <div>${escapeHtml(activeTrip.destination)} · ${escapeHtml(String(Math.max(Number(activeTrip.daysCount) || 1, days.length)))} 天行程${activeTrip.startDate ? ` · ${escapeHtml(activeTrip.startDate)} 出發` : ''}</div>
      </div>
      ${printLogistics}
      ${printDays}
      ${printChecklist}
      ${printExpenses}
    </section>`;
}

function renderModal() {
  if (!state.modal) return '';
  if (state.modal.kind === 'addSpot') {
    const d = state.placeDraft;
    const isEditing = Boolean(state.modal.editingSpotId);
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">${isEditing ? '編輯旅遊靈感' : '收藏旅遊靈感'}</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <div class="mode-tabs">
            <button class="mode-tab ${d.mode === 'url' ? 'active' : ''}" data-spot-mode="url">🔗 貼網址／Maps</button>
            <button class="mode-tab ${d.mode === 'place' ? 'active' : ''}" data-spot-mode="place">📍 免金鑰搜地點</button>
            <button class="mode-tab ${d.mode === 'manual' ? 'active' : ''}" data-spot-mode="manual">✍️ 手動筆記</button>
          </div>
          <form id="form-add-spot" class="form-stack">
            ${d.mode === 'url' ? `
              <div>
                <label class="field-label">貼上部落格、IG 或 Google Maps 連結</label>
                <div style="display:flex;gap:8px">
                  <input class="field-input" id="draft-url" type="url" placeholder="https://..." value="${escapeHtml(d.sourceUrl)}" />
                  <button type="button" class="btn-secondary" id="btn-parse-url">解析</button>
                </div>
                <p class="dest-tag" style="margin:4px 0 0">貼上 Google Maps / OpenStreetMap 連結可自動抓取精準座標！</p>
              </div>` : ''}
            ${d.mode === 'place' ? (() => {
              const effDest = String(d.destination || (state.filterDest !== 'all' ? state.filterDest : '')).trim();
              const spotScopeLabel = resolveGeoScopeSync({ destination: effDest }).scopeLabel || effDest;
              const isGlobal = Boolean(d.globalSearch);
              const srcLabel = (src) => (src === 'photon' ? 'Photon' : src === 'wikipedia' ? 'Wiki' : 'OSM');
              return `
              <div>
                <div class="geo-scope-bar ${isGlobal ? 'is-global' : ''}">
                  <span>${isGlobal
                    ? '🌐 目前搜尋全球（可能出現跨國同名地點）'
                    : (spotScopeLabel ? `🔒 鎖定搜尋範圍：${escapeHtml(spotScopeLabel)}` : '💡 先填下方「目的地／區域」即可鎖定國家與縣市')}</span>
                  ${spotScopeLabel ? `<button type="button" class="btn-secondary btn-sm geo-scope-toggle" id="btn-toggle-spot-global">${isGlobal ? '🔒 切回鎖定地區' : '🌐 切換搜全球'}</button>` : ''}
                </div>
                <label class="field-label">免金鑰地點搜尋（整合 Photon ＋ OpenStreetMap ＋ 維基百科）</label>
                <div style="display:flex;gap:8px">
                  <input class="field-input" id="draft-osm-query" placeholder="輸入景點或餐廳名稱..." value="${escapeHtml(d.osmQuery || '')}" />
                  <button type="button" class="btn-secondary" id="btn-osm-search">搜尋</button>
                </div>
                ${d.searchStatus ? `<p class="dest-tag" style="margin:6px 0 0">${escapeHtml(d.searchStatus)}</p>` : ''}
                ${state.placeResults.length ? `<ul class="place-results-list">${state.placeResults.map((r, i) => `
                  <li><button type="button" class="place-result-btn" data-pick-osm="${i}">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                      <strong>${escapeHtml(r.name)}</strong>
                      ${r.source ? `<span class="meta-tag">${srcLabel(r.source)}</span>` : ''}
                    </div>
                    <div class="dest-tag">${escapeHtml(r.address || r.display_name || '')}</div>
                  </button></li>`).join('')}</ul>` : ''}
              </div>`;
            })() : ''}
            ${d.hasCoords ? `<div class="banner-ok" style="margin-bottom:0">
              <span>已綁定座標：${escapeHtml(d.address || `${d.lat.toFixed(4)}, ${d.lng.toFixed(4)}`)}</span>
              <button type="button" class="btn-secondary btn-sm" id="btn-clear-coords">清除座標</button>
            </div>` : ''}
            <div><label class="field-label">靈感名稱 *</label><input class="field-input" id="draft-title" required maxlength="120" value="${escapeHtml(d.title)}" /></div>
            <div class="form-grid-2">
              <div><label class="field-label">目的地／區域</label><input class="field-input" id="draft-dest" maxlength="60" placeholder="例如：京都、台南" value="${escapeHtml(d.destination)}" /></div>
              <div><label class="field-label">分類</label><select class="field-select" id="draft-cat">${Object.entries(CATEGORY_META).map(([k, v]) => `<option value="${k}" ${d.category === k ? 'selected' : ''}>${v.emoji} ${v.label}</option>`).join('')}</select></div>
            </div>
            <div><label class="field-label">推薦理由／備註</label><textarea class="field-textarea" id="draft-notes" maxlength="1000">${escapeHtml(d.notes)}</textarea></div>
            ${(() => {
              const safeDraftImg = isUsableSpotImageUrl(d.imageUrl) ? sanitizeHttpUrl(d.imageUrl) : '';
              const draftFallback = buildSpotFallbackCoverDataUri(d);
              return `
                <div class="draft-cover-box">
                  <span class="field-label" style="margin:0">封面配圖預覽（未指定時將自動依主題與內容抓取）</span>
                  <img class="draft-cover-img" src="${escapeHtml(safeDraftImg || draftFallback)}" data-fallback-src="${escapeHtml(draftFallback)}" alt="封面預覽" referrerpolicy="no-referrer" />
                  <div class="draft-cover-actions">
                    <button type="button" class="btn-secondary btn-sm" id="btn-cycle-spot-image" ${d.imageLoading ? 'disabled' : ''}>
                      ${d.imageLoading ? '⏳ 抓圖中…' : (safeDraftImg ? '🔄 依內容換一張圖' : '🖼️ 依內容自動抓圖')}
                    </button>
                    ${safeDraftImg ? '<button type="button" class="btn-ghost btn-sm" id="btn-use-illustration-cover">🎨 改用主題插畫</button>' : ''}
                  </div>
                  <input class="field-input" id="draft-image-url" type="url" placeholder="也可直接貼上封面圖片網址 https://..." value="${escapeHtml(d.imageUrl || '')}" />
                  ${d.imageStatus ? `<p class="dest-tag" style="margin:0">${escapeHtml(d.imageStatus)}</p>` : ''}
                </div>`;
            })()}
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
              <button type="submit" class="btn-primary">${isEditing ? '儲存變更' : '加入靈感庫'}</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'addCircle') {
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">新增旅遊圈</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <form id="form-add-circle" class="form-stack">
            <div><label class="field-label">名稱 *</label><input class="field-input" id="circle-name" required maxlength="60" placeholder="例如：我們這一家旅遊圈" /></div>
            <div class="form-grid-2">
              <div><label class="field-label">圖示</label><input class="field-input" id="circle-emoji" value="🧭" maxlength="8" /></div>
              <div><label class="field-label">簡介（選填）</label><input class="field-input" id="circle-desc" maxlength="160" placeholder="看到想去的都丟進來！" /></div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
              <button type="submit" class="btn-primary">建立</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'editCircle') {
    const circle = state.data.circles.find((c) => c.id === state.modal.circleId);
    if (!circle) return '';
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">編輯旅遊圈</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <form id="form-edit-circle" class="form-stack">
            <div><label class="field-label">名稱 *</label><input class="field-input" id="edit-circle-name" required maxlength="60" value="${escapeHtml(circle.name)}" /></div>
            <div class="form-grid-2">
              <div><label class="field-label">圖示</label><input class="field-input" id="edit-circle-emoji" value="${escapeHtml(circle.emoji || '🧭')}" maxlength="8" /></div>
              <div><label class="field-label">簡介（選填）</label><input class="field-input" id="edit-circle-desc" maxlength="160" value="${escapeHtml(circle.description || '')}" placeholder="看到想去的都丟進來！" /></div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
              <button type="submit" class="btn-primary">儲存變更</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'confirmDeleteCircle') {
    const circle = state.data.circles.find((c) => c.id === state.modal.circleId);
    if (!circle) return '';
    const spotCount = state.data.spots.filter((s) => s.circleId === circle.id).length;
    const tripCount = state.data.trips.filter((t) => t.circleId === circle.id).length;
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">確認刪除旅遊圈</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <div class="banner-alert">
            <span>即將刪除「${escapeHtml(circle.emoji)} ${escapeHtml(circle.name)}」，這會一併刪除圈內的 ${spotCount} 張靈感卡片與 ${tripCount} 趟出遊計畫，且無法復原。</span>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
            <button type="button" class="btn-danger-ghost" id="btn-confirm-del-circle" style="background:var(--accent);color:#fff;border-color:var(--accent)">確認刪除</button>
          </div>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'comments') {
    const spot = state.data.spots.find((s) => s.id === state.modal.spotId);
    const list = state.data.comments.filter((c) => c.spotId === state.modal.spotId);
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">${escapeHtml(spot?.title || '')} · 親友討論</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          ${list.length === 0 ? '<div class="empty-box" style="margin-bottom:12px">還沒有留言，快來討論吧！</div>' : list.map((c) => `
            <div class="comment-item">
              <div class="comment-head"><strong>${escapeHtml(c.authorName)}</strong><button class="icon-btn" style="width:24px;height:24px" data-del-cmt="${escapeHtml(c.id)}">🗑</button></div>
              <div>${escapeHtml(c.text)}</div>
            </div>`).join('')}
          <form id="form-add-cmt" style="display:flex;gap:8px;margin-top:8px">
            <input class="field-input" id="cmt-text" required maxlength="500" placeholder="寫下想法..." />
            <button type="submit" class="btn-primary">送出</button>
          </form>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'settings') {
    const selectedMode = state.modal.defaultMode || state.cfg.mode;
    const prefillUrl = state.modal.prefillUrl !== undefined ? state.modal.prefillUrl : state.cfg.scriptUrl;
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">雲端試算表連線與安全設定</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <p class="dest-tag" style="margin:0 0 10px">
            完全免費免綁卡！將您的私人 Google 試算表貼上 <a href="https://github.com/vincentoot-spec/trip-circle/blob/feat/trip-circle-init/backend/Code.gs" target="_blank" rel="noopener noreferrer">backend/Code.gs</a> 部署後，即可在下方連線共編（內建 SHA-256 通行碼驗證、選填 Google 白名單、防暴力猜測限流與防公式注入）。
          </p>
          <div style="margin-bottom:12px">
            <button type="button" class="btn-ghost btn-sm" id="btn-settings-to-help">📖 查看 5 分鐘雲端試算表圖文教學</button>
          </div>
          <form id="form-settings" class="form-stack">
            <div><label class="field-label">儲存模式</label>
              <select class="field-select" id="cfg-mode">
                <option value="local" ${selectedMode === 'local' ? 'selected' : ''}>本機單機體驗模式（僅存於此裝置）</option>
                <option value="cloud" ${selectedMode === 'cloud' ? 'selected' : ''}>Google 試算表雲端共編模式</option>
              </select>
            </div>
            <div><label class="field-label">你的顯示暱稱</label><input class="field-input" id="cfg-name" maxlength="40" value="${escapeHtml(state.cfg.displayName)}" /></div>
            <div><label class="field-label">Apps Script 網頁應用程式網址（/exec）</label><input class="field-input" id="cfg-url" type="url" placeholder="https://script.google.com/macros/s/.../exec" value="${escapeHtml(prefillUrl)}" /></div>
            <div><label class="field-label">親友通行碼（只會以 HTTPS 送出比對 SHA-256 雜湊）</label><input class="field-input" id="cfg-passcode" type="password" placeholder="輸入後端設定的通行碼" value="${escapeHtml(state.cfg.passcode)}" /></div>
            <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;padding-top:6px">
              <button type="button" class="btn-secondary btn-sm" id="btn-copy-setup-link">複製親友連線連結</button>
              <div style="display:flex;gap:8px">
                <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
                <button type="submit" class="btn-primary">儲存並同步</button>
              </div>
            </div>
          </form>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'help') {
    const tab = state.modal.tab || 'quick';
    let bodyHtml = '';
    if (tab === 'quick') {
      bodyHtml = `
        <ul class="help-step-list">
          <li class="help-step-card">
            <h3 class="help-step-title">📱 安裝到手機主畫面（支援離線＆系統分享直存）</h3>
            <p class="help-step-desc">
              <strong>iPhone（Safari）</strong>：點底部「分享」圖示 ➔「加入主畫面」。<br/>
              <strong>Android（Chrome）</strong>：點右上角「⋮」➔「安裝應用程式」；安裝後在 IG／地圖／網頁按系統「分享 ➔ 旅伴圈」即可直接帶入連結收錄！<br/>
              <strong>飛機／地下室離線用</strong>：有網路時開過一次行程或長輩手冊，斷網重開仍可查看行程與大字問路卡。
            </p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">🎲 週末扭蛋・🚕 問路卡・☔ 備案口袋</h3>
            <p class="help-step-desc">
              平時不知道去哪？在靈感庫點「<strong>🎲 週末扭蛋</strong>」抽出順路高票組合；出門遇到語言不通按「<strong>🚕 問路卡</strong>」全螢幕大字＋語音唸給司機聽；遇到下雨客滿可在行程下方「<strong>☔ 備案口袋</strong>」一鍵對調替換！
            </p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">🟠 本機單機體驗模式（預設）</h3>
            <p class="help-step-desc">免設定、打開即用！資料保存在這台裝置的瀏覽器中，適合個人私藏或先試排行程。若要與親友跨手機同步，再切換為雲端模式即可。</p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">🟢 Google 試算表雲端共編模式</h3>
            <p class="help-step-desc">免費、免綁信用卡！資料存在主辦人自己的私人 Google 試算表中，親友輸入連結與通行碼即可同步收藏、投票與共編出遊計畫。</p>
          </li>
        </ul>
        <div class="help-tip-box">
          💡 小提醒：本機體驗模式的測試資料不會自動覆蓋雲端試算表。準備和家人朋友共編前，建議先到「雲端共編設定」分頁完成連線！
        </div>`;
    } else if (tab === 'daily') {
      bodyHtml = `
        <ul class="help-step-list">
          <li class="help-step-card">
            <h3 class="help-step-title">① 切換／新增旅遊圈</h3>
            <p class="help-step-desc">上方膠囊列可切換「家庭旅遊圈」、「好友出遊團」或「個人私藏」，點「＋ 新增圈子」即可把不同旅伴的口袋名單分開管理。</p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">② 三合一「＋ 收藏靈感」</h3>
            <p class="help-step-desc">
              <strong>🔗 貼網址／Maps</strong>：貼上 Google Maps 或 OpenStreetMap 連結點「解析」，會自動抓取精準經緯度；雲端模式下貼文章網址也會嘗試抓標題與摘要。<br/>
              <strong>📍 免金鑰搜地點</strong>：輸入景點或餐廳名稱點「搜尋」，點選結果即自動綁定座標。<br/>
              <strong>✍️ 手動筆記</strong>：自由記錄推薦理由、分類與長輩體力叮嚀。
            </p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">③ 親友按「❤️ 想去」投票 ＆「💬」討論</h3>
            <p class="help-step-desc">點靈感卡片「🤍 想去」投票，切換排序為「按想去票數」就能選出大家最想去的地方；點「💬」即可針對該景點留言討論。</p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">④ 「✨ 排成出遊計畫」＆ 延伸工具</h3>
            <p class="help-step-desc">
              系統依地理位置透過 K-Means 智慧分天並順路排序（住宿排在當日尾端），提供 OpenStreetMap 路線地圖與一鍵開啟 <strong>Google Maps 導航</strong>。並內建「<strong>行前清單</strong>」（含常用範本與負責親友分工）與「<strong>航班住宿</strong>」備忘！
            </p>
          </li>
        </ul>`;
    } else if (tab === 'cloud') {
      bodyHtml = `
        <ul class="help-step-list">
          <li class="help-step-card">
            <h3 class="help-step-title">1. 建立私人試算表 ＆ 貼上程式</h3>
            <p class="help-step-desc">在 Google 雲端硬碟新增空白試算表（<strong>保持私人，不需公開</strong>）➔ 點「擴充功能 ➔ Apps Script」➔ 貼上 <a href="https://github.com/vincentoot-spec/trip-circle/blob/feat/trip-circle-init/backend/Code.gs" target="_blank" rel="noopener noreferrer">backend/Code.gs</a> 並儲存。</p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">2. 執行 initTripCircle 初始化資料表</h3>
            <p class="help-step-desc">上方函式選單選 <span class="code-inline">initTripCircle</span> 點「執行」。首次授權會出現提醒：點「審查權限 ➔ 選自己帳號 ➔ 進階 ➔ 前往專案（不安全）➔ 允許」。</p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">3. 設定親友通行碼（SHA-256 雜湊保護）</h3>
            <p class="help-step-desc">修改程式內 <span class="code-inline">setMyCustomPasscode()</span> 的 <span class="code-inline">'trip-circle-2027'</span> 為自訂通行碼（至少 6 碼），儲存後改選該函式點「執行」。</p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">4. 部署為網頁應用程式並複製網址</h3>
            <p class="help-step-desc">點右上角「部署 ➔ 新增部署作業」➔ 選「網頁應用程式」➔ 執行身分選「<strong>我</strong>」、誰可以存取選「<strong>所有人</strong>」（後端會自行用通行碼把關）➔ 複製產出的 <span class="code-inline">/exec</span> 網址。</p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">5. 回到網頁連線 ＆ 邀請親友</h3>
            <p class="help-step-desc">在「連線試算表」填入暱稱、<span class="code-inline">/exec</span> 網址與通行碼並按「儲存並同步」。完成後點「<strong>邀請親友</strong>」把連線連結貼到 LINE，再<strong>另外私訊通行碼</strong>（連結刻意不含密碼以策安全）！</p>
          </li>
        </ul>
        <div style="margin-top:12px;display:flex;justify-content:flex-end">
          <button type="button" class="btn-primary btn-sm" id="btn-help-to-settings">前往連線試算表設定</button>
        </div>`;
    } else {
      bodyHtml = `
        <ul class="help-step-list">
          <li class="help-step-card">
            <h3 class="help-step-title">1. 開啟「公開唯讀手冊」</h3>
            <p class="help-step-desc">在「出遊計畫」標題右側勾選「<strong>公開唯讀手冊</strong>」。安全考量預設會自動隱藏訂位代號；若要讓家人看到代號，可再勾選「<strong>含訂位代號</strong>」。</p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">2. 複製手冊連結丟進家庭 LINE 群組</h3>
            <p class="help-step-desc">點「<strong>複製手冊連結</strong>」分享給長輩。長輩點開就是<strong>大字級清爽每日行程表</strong>與「<strong>開啟地圖導航</strong>」大按鈕，<strong>免輸入通行碼、免設定、不怕誤刪行程</strong>！</p>
          </li>
          <li class="help-step-card">
            <h3 class="help-step-title">3. 隨時撤回關閉</h3>
            <p class="help-step-desc">手冊採用獨立權杖（<span class="code-inline">guideToken</span>）完全隔離，看不到其他靈感庫與私密清單。旅途結束後取消勾選「公開唯讀手冊」，連結即刻失效。</p>
          </li>
        </ul>
        <div class="help-tip-box">
          💡 小提醒：本機體驗模式的手冊連結僅供同一台裝置預覽；連線 Google 試算表後產生的連結，才能讓長輩在自己的手機直接打開喔！
        </div>`;
    }

    return `
      <div class="modal-backdrop">
        <div class="modal-sheet modal-sheet-wide">
          <div class="modal-head"><h2 class="modal-title">📖 旅伴圈 TripCircle 使用說明</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <div class="help-tabs">
            <button type="button" class="mode-tab ${tab === 'quick' ? 'active' : ''}" data-help-tab="quick">🚀 快速上手</button>
            <button type="button" class="mode-tab ${tab === 'daily' ? 'active' : ''}" data-help-tab="daily">🧭 日常 4 步驟</button>
            <button type="button" class="mode-tab ${tab === 'cloud' ? 'active' : ''}" data-help-tab="cloud">☁️ 雲端共編設定</button>
            <button type="button" class="mode-tab ${tab === 'elder' ? 'active' : ''}" data-help-tab="elder">👵 長輩唯讀手冊</button>
          </div>
          ${bodyHtml}
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid var(--border-soft)">
            <a class="dest-tag" href="https://github.com/vincentoot-spec/trip-circle/blob/feat/trip-circle-init/USER_GUIDE.md" target="_blank" rel="noopener noreferrer">↗ 在 GitHub 開啟完整說明書（USER_GUIDE.md）</a>
            <button type="button" class="btn-secondary btn-sm" id="btn-cancel-modal">我知道了</button>
          </div>
        </div>
      </div>`;
  }
  if (state.modal.kind === 'locateStop') {
    const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
    const day = trip?.days?.[state.modal.dayIdx];
    const stop = day?.stops?.[state.modal.stopIdx];
    if (!stop) return '';
    const results = Array.isArray(state.modal.results) ? state.modal.results : [];
    const altQueries = Array.isArray(state.modal.altQueries) ? state.modal.altQueries : [];
    const srcLabel = (src) => (src === 'photon' ? 'Photon' : src === 'wikipedia' ? 'Wiki' : 'OSM');
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">定位景點：${escapeHtml(stop.title)}</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          ${stop.hasCoords ? `
            <div class="banner-ok" style="margin-bottom:12px">
              <span>目前座標：${escapeHtml(stop.address || `${Number(stop.lat).toFixed(4)}, ${Number(stop.lng).toFixed(4)}`)}</span>
              <button type="button" class="btn-secondary btn-sm" id="btn-locate-clear">清除座標</button>
            </div>` : ''}
          <form id="form-locate-stop-search" class="form-stack">
            <div>
              ${(() => {
                const isGlobal = Boolean(state.modal.globalUnlocked);
                const lbl = state.modal.scopeLabel || '';
                const hasLock = Boolean(state.modal.countryCodes?.length || lbl);
                return hasLock
                  ? `<div class="geo-scope-bar ${isGlobal ? 'is-global' : ''}">
                      <span>${isGlobal
                        ? '🌐 目前搜尋全球（適合轉機機場／跨國景點）'
                        : `🔒 鎖定範圍：${escapeHtml(lbl || state.modal.countryCodes.join(', ').toUpperCase())}`}</span>
                      <button type="button" class="btn-secondary btn-sm geo-scope-toggle" id="btn-toggle-locate-global">${isGlobal ? '🔒 切回鎖定目的地' : '🌐 切換搜全球'}</button>
                    </div>`
                  : '';
              })()}
              <label class="field-label" for="locate-stop-query">搜尋關鍵字（整合 Photon 模糊搜尋 ＋ OSM ＋ 維基百科）</label>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <input class="field-input" style="flex:1;min-width:200px" id="locate-stop-query" value="${escapeHtml(state.modal.query || '')}" placeholder="輸入景點名稱或地址..." />
                <button type="submit" class="btn-primary" ${state.modal.loading ? 'disabled' : ''}>${state.modal.loading ? '搜尋中…' : '🔍 搜尋地點'}</button>
              </div>
              ${altQueries.length > 1 ? `
                <div class="import-quick-chips" style="margin-top:8px">
                  <span class="dest-tag" style="align-self:center">建議關鍵字：</span>
                  ${altQueries.map((aq) => `<button type="button" class="filter-pill ${state.modal.query === aq ? 'active' : ''}" data-alt-geo-query="${escapeHtml(aq)}">${escapeHtml(aq)}</button>`).join('')}
                </div>` : ''}
            </div>
          </form>
          ${state.modal.status ? `<p class="dest-tag" style="margin:8px 0 0">${escapeHtml(state.modal.status)}</p>` : ''}
          ${results.length > 0 ? `
            <ul class="place-results-list" style="margin-top:10px">
              ${results.map((r, i) => `
                <li><button type="button" class="place-result-btn" data-pick-stop-geo="${i}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                    <strong>${escapeHtml(r.name)}</strong>
                    <span class="meta-tag">${srcLabel(r.source)}</span>
                  </div>
                  <div class="dest-tag">${escapeHtml(r.address)}</div>
                </button></li>`).join('')}
            </ul>` : ''}
          <div class="import-divider" style="margin-top:14px">或直接貼 Google Maps 連結</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
            <input class="field-input" style="flex:1;min-width:200px" id="locate-stop-map-url" type="url" placeholder="https://www.google.com/maps/..." />
            <button type="button" class="btn-secondary" id="btn-apply-stop-map-url">套用座標</button>
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:14px">
            <button type="button" class="btn-secondary" id="btn-cancel-modal">關閉</button>
          </div>
        </div>
      </div>`;
  }
  if (state.modal.kind === 'driverCard') {
    const spec = state.modal.spec;
    if (!spec) return '';
    return `
      <div class="modal-backdrop driver-card-backdrop" id="driver-card-backdrop">
        <div class="driver-card-sheet" role="dialog" aria-modal="true" aria-label="給司機與店員看大字問路卡">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <span class="meta-tag meta-tag-person">${escapeHtml(spec.regionLabel)}</span>
            <button type="button" class="icon-btn" id="btn-close-driver-card" aria-label="關閉">✕</button>
          </div>
          <div class="driver-greeting">
            <div>${escapeHtml(spec.greeting)}</div>
            ${spec.subGreeting ? `<div style="font-size:0.9rem;font-weight:500;margin-top:4px;opacity:0.85">${escapeHtml(spec.subGreeting)}</div>` : ''}
          </div>
          <h2 class="driver-place-big">${escapeHtml(spec.title)}</h2>
          ${spec.address ? `<p class="driver-addr-big">${escapeHtml(spec.address)}</p>` : ''}
          ${spec.coordsText ? `<div class="dest-tag" style="font-size:0.9rem">📍 GPS：${escapeHtml(spec.coordsText)}</div>` : ''}
          <div class="driver-card-actions">
            <button type="button" class="btn-primary" id="btn-speak-driver-card">🔊 語音唸給司機聽</button>
            <button type="button" class="btn-secondary" id="btn-copy-driver-addr">📋 複製地址</button>
            <a class="btn-secondary" href="${escapeHtml(spec.navUrl)}" target="_blank" rel="noopener noreferrer">🗺️ 開啟地圖</a>
          </div>
          <button type="button" class="btn-ghost btn-sm" id="btn-done-driver-card">關閉問路卡</button>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'spotStamp') {
    const spot = state.data.spots.find((s) => s.id === state.modal.spotId);
    if (!spot) return '';
    const d = state.modal;
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">🏷️ 踩點集章：${escapeHtml(spot.title)}</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <form id="form-spot-stamp" class="form-stack">
            <div>
              <span class="field-label">目前狀態</span>
              <div class="stamp-choice-grid">
                ${Object.entries(VERDICT_META).map(([k, vm]) => `
                  <button type="button" class="filter-pill ${d.verdict === k ? 'active' : ''}" data-pick-verdict="${k}">${vm.emoji} ${vm.label}</button>
                `).join('')}
              </div>
            </div>
            ${d.verdict !== 'unvisited' && d.verdict !== 'priority' ? `
              <div>
                <span class="field-label">私房評分</span>
                <div class="stamp-choice-grid">
                  ${[5, 4, 3, 2, 1].map((n) => `
                    <button type="button" class="filter-pill ${Number(d.rating) === n ? 'active' : ''}" data-pick-rating="${n}">${'★'.repeat(n)}</button>
                  `).join('')}
                  <button type="button" class="filter-pill ${!d.rating ? 'active' : ''}" data-pick-rating="0">不評分</button>
                </div>
              </div>
              <div>
                <label class="field-label" for="stamp-date">造訪日期（選填）</label>
                <input class="field-input" id="stamp-date" type="date" value="${escapeHtml(d.visitedDate || '')}" />
              </div>` : ''}
            <div>
              <label class="field-label" for="stamp-notes">備註／二訪推薦／避雷短評</label>
              <textarea class="field-textarea" id="stamp-notes" rows="3" maxlength="900" placeholder="例如：平日下午免排隊、蛋餅超酥脆！">${escapeHtml(d.cleanNotes || '')}</textarea>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
              <button type="submit" class="btn-primary">儲存踩點紀錄</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'gacha') {
    const circleSpots = state.data.spots.filter((s) => s.circleId === state.activeCircleId);
    const destSet = [...new Set(circleSpots.map((s) => String(s.destination || '待分類地區').trim() || '待分類地區'))]
      .sort((a, b) => a.localeCompare(b, 'zh-Hant'));
    const g = state.gacha;
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">🎲 週末去哪兒靈感扭蛋機</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <p class="dest-tag" style="margin:0 0 10px">自動避開「避雷 ⚠️」名單，優先從高票、尚未去過或「下次優先」的口袋名單抽出順路組合！</p>
          <div class="form-grid-2" style="margin-bottom:12px">
            <div>
              <label class="field-label" for="gacha-dest">地區範圍</label>
              <select class="field-select" id="gacha-dest">
                <option value="all" ${g.dest === 'all' ? 'selected' : ''}>全部地區</option>
                ${destSet.map((d) => `<option value="${escapeHtml(d)}" ${g.dest === d ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="field-label" for="gacha-mode">行程節奏</label>
              <select class="field-select" id="gacha-mode">
                <option value="half_day" ${g.mode === 'half_day' ? 'selected' : ''}>🌤️ 半日放鬆（景點＋美食）</option>
                <option value="full_day" ${g.mode === 'full_day' ? 'selected' : ''}>☀️ 一日輕旅（早＋午＋下午）</option>
                <option value="food_only" ${g.mode === 'food_only' ? 'selected' : ''}>🍜 只抽一間美食</option>
              </select>
            </div>
          </div>
          <div style="display:flex;gap:8px;margin-bottom:12px">
            <button type="button" class="btn-primary" id="btn-gacha-roll" style="flex:1">🎲 重新抽一組</button>
          </div>
          ${g.picks.length === 0
            ? '<div class="empty-box">目前條件下沒有可抽的靈感（可能都標成避雷或尚未收藏）。</div>'
            : `<div class="form-stack">
                ${g.picks.map((p, idx) => {
                  const s = p.spot;
                  const vm = parseSpotVisitMeta(s?.notes || '');
                  return `
                    <div class="gacha-slot-card">
                      <div style="min-width:0">
                        <div class="dest-tag" style="font-weight:700;color:var(--primary)">${escapeHtml(p.slotLabel)}</div>
                        <div style="font-weight:700;font-size:1.02rem;margin-top:2px">${escapeHtml(s.title)}</div>
                        <div class="dest-tag">${escapeHtml(s.destination || '未分類')} · ❤️ ${Number(s.voteCount) || 0}${vm.verdict !== 'unvisited' ? ` · ${VERDICT_META[vm.verdict]?.emoji || ''}${VERDICT_META[vm.verdict]?.label || ''}` : ''}</div>
                        ${s.address ? `<div class="dest-tag">${escapeHtml(s.address)}</div>` : ''}
                      </div>
                      <button type="button" class="btn-secondary btn-sm" data-gacha-reroll="${idx}" style="flex-shrink:0">🔄 換一個</button>
                    </div>`;
                }).join('')}
              </div>
              <div style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:14px">
                <button type="button" class="btn-secondary btn-sm" id="btn-gacha-copy-line">📋 複製提案貼 LINE</button>
                <button type="button" class="btn-primary btn-sm" id="btn-gacha-create-trip">🗓️ 一鍵建立週末計畫</button>
              </div>`}
        </div>
      </div>`;
  }

  if (state.modal.kind === 'passport') {
    const circle = state.data.circles.find((c) => c.id === state.activeCircleId) || null;
    const cSpots = state.data.spots.filter((s) => s.circleId === state.activeCircleId);
    const cTrips = state.data.trips.filter((t) => t.circleId === state.activeCircleId);
    const pp = computeCirclePassport(circle, cSpots, cTrips);
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">🌍 足跡護照：${escapeHtml(pp.circleEmoji)} ${escapeHtml(pp.circleName)}</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <div class="passport-stat-grid">
            <div class="passport-stat-card"><div class="passport-stat-num">${pp.destinations.length}</div><div class="dest-tag">探索地區</div></div>
            <div class="passport-stat-card"><div class="passport-stat-num">${pp.visitedCount}</div><div class="dest-tag">已踩點數</div></div>
            <div class="passport-stat-card"><div class="passport-stat-num">${pp.tripsCount}</div><div class="dest-tag">出遊趟數</div></div>
            <div class="passport-stat-card"><div class="passport-stat-num">${pp.totalTripDays}</div><div class="dest-tag">累積天數</div></div>
          </div>
          <p class="dest-tag" style="margin:10px 0 0">尚未踩點口袋名單：<strong>${pp.unvisitedCount}</strong> 筆 ｜ 下次優先：<strong>${pp.priorityCount}</strong> 筆 ｜ 已定位路線總長約 <strong>${pp.totalRouteKm} km</strong></p>
          ${pp.destinations.length > 0 ? `
            <div style="margin-top:12px">
              <span class="field-label">🗺️ 解鎖地區徽章</span>
              <div class="import-quick-chips">${pp.destinations.map((d) => `<span class="meta-tag">${escapeHtml(d)}</span>`).join('')}</div>
            </div>` : ''}
          <div style="margin-top:14px">
            <span class="field-label">🔄 必二訪私房殿堂（${pp.revisitSpots.length}）</span>
            ${pp.revisitSpots.length === 0
              ? '<div class="empty-box">還沒標記必二訪名單，點靈感卡片右下角「🏷️／✅」就能記下私房五星評價！</div>'
              : `<ul class="place-results-list">${pp.revisitSpots.map((rs) => `<li class="comment-item" style="margin-bottom:6px"><strong>${escapeHtml(rs.title)}</strong> <span class="dest-tag">· ${escapeHtml(rs.destination)}${rs.rating ? ` · ${'★'.repeat(rs.rating)}` : ''}</span></li>`).join('')}</ul>`}
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:14px">
            <button type="button" class="btn-secondary" id="btn-cancel-modal">關閉</button>
          </div>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'addDayStop') {
    const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
    const day = trip?.days?.[state.modal.dayIdx];
    if (!trip || !day) return '';
    const isBackupMode = state.modal.target === 'backup';
    const circleSpots = [...state.data.spots]
      .filter((s) => s.circleId === trip.circleId)
      .sort((a, b) => (b.voteCount || 0) - (a.voteCount || 0));
    const existingSpotIds = new Set();
    (trip.days || []).forEach((d) => (d.stops || []).forEach((st) => { if (st.spotId) existingSpotIds.add(st.spotId); }));
    (trip.backupStops || []).forEach((b) => { if (b.spotId) existingSpotIds.add(b.spotId); });
    const availSpots = circleSpots.filter((s) => !existingSpotIds.has(s.id));
    const shownSpots = state.modal.showAll ? circleSpots : availSpots;
    const mode = state.modal.tab || 'spots';
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head">
            <h2 class="modal-title">${isBackupMode ? '☔ 新增雨天／客滿備案' : `➕ 補加 Day ${day.dayNumber} 景點`}</h2>
            <button class="icon-btn" id="btn-close-modal">✕</button>
          </div>
          <div class="mode-tabs">
            <button type="button" class="mode-tab ${mode === 'spots' ? 'active' : ''}" data-addstop-tab="spots">🔖 從靈感庫勾選</button>
            <button type="button" class="mode-tab ${mode === 'manual' ? 'active' : ''}" data-addstop-tab="manual">✍️ 手動快加</button>
          </div>
          ${mode === 'spots'
            ? `<form id="form-add-daystop-spots" class="form-stack">
                ${isBackupMode ? `
                  <div>
                    <label class="field-label" for="addstop-reason">備案原因標籤</label>
                    <select class="field-select" id="addstop-reason">
                      ${Object.entries(BACKUP_REASONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
                    </select>
                  </div>` : ''}
                ${shownSpots.length === 0
                  ? '<div class="empty-box">目前圈內靈感都已在行程中，可改切「✍️ 手動快加」或顯示全部靈感。</div>'
                  : `<div class="spot-pick-checklist">
                      ${shownSpots.map((s) => {
                        const m = CATEGORY_META[s.category] || CATEGORY_META.sight;
                        return `<label class="select-spot-row"><input type="checkbox" data-addstop-pick="${escapeHtml(s.id)}" /><div><strong>${m.emoji} ${escapeHtml(s.title)}</strong><div class="dest-tag">${escapeHtml(s.destination || '未分類')} · ❤️ ${Number(s.voteCount) || 0}${existingSpotIds.has(s.id) ? ' · 已在行程內' : ''}</div></div></label>`;
                      }).join('')}
                    </div>`}
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
                  ${availSpots.length < circleSpots.length ? `<button type="button" class="btn-ghost btn-sm" id="btn-toggle-addstop-all">${state.modal.showAll ? '只看尚未排入的' : `顯示全部靈感（${circleSpots.length}）`}</button>` : '<span></span>'}
                  <div style="display:flex;gap:8px">
                    <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
                    <button type="submit" class="btn-primary" ${shownSpots.length === 0 ? 'disabled' : ''}>${isBackupMode ? '加入備案口袋' : `加入 Day ${day.dayNumber}`}</button>
                  </div>
                </div>
              </form>`
            : `<form id="form-add-daystop-manual" class="form-stack">
                <div><label class="field-label" for="ms-title">景點／餐廳名稱 *</label><input class="field-input" id="ms-title" required maxlength="100" placeholder="例如：一蘭拉麵京都" /></div>
                <div class="form-grid-2">
                  <div><label class="field-label" for="ms-cat">分類</label><select class="field-select" id="ms-cat">${Object.entries(CATEGORY_META).map(([k, v]) => `<option value="${k}">${v.emoji} ${v.label}</option>`).join('')}</select></div>
                  ${isBackupMode
                    ? `<div><label class="field-label" for="ms-reason">備案原因</label><select class="field-select" id="ms-reason">${Object.entries(BACKUP_REASONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>`
                    : `<div><label class="field-label" for="ms-time">預計時間</label><input class="field-input" id="ms-time" type="time" value="15:00" /></div>`}
                </div>
                <div><label class="field-label" for="ms-addr">地址（選填，留空可稍後自動定位）</label><input class="field-input" id="ms-addr" maxlength="200" placeholder="完整地址或英文原名" /></div>
                <div><label class="field-label" for="ms-notes">備註（選填）</label><input class="field-input" id="ms-notes" maxlength="240" placeholder="預約時間、注意事項…" /></div>
                <div style="display:flex;justify-content:flex-end;gap:8px">
                  <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
                  <button type="submit" class="btn-primary">${isBackupMode ? '加入備案口袋' : `加入 Day ${day.dayNumber}`}</button>
                </div>
              </form>`}
        </div>
      </div>`;
  }

  if (state.modal.kind === 'editStop') {
    const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
    const stop = trip?.days?.[state.modal.dayIdx]?.stops?.[state.modal.stopIdx];
    if (!stop) return '';
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">✏️ 編輯站點資訊</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <form id="form-edit-stop" class="form-stack">
            <div><label class="field-label" for="es-title">站點名稱 *</label><input class="field-input" id="es-title" required maxlength="100" value="${escapeHtml(stop.title)}" /></div>
            <div class="form-grid-2">
              <div><label class="field-label" for="es-cat">分類</label><select class="field-select" id="es-cat">${Object.entries(CATEGORY_META).map(([k, v]) => `<option value="${k}" ${stop.category === k ? 'selected' : ''}>${v.emoji} ${v.label}</option>`).join('')}</select></div>
              <div><label class="field-label" for="es-time">預計時間</label><input class="field-input" id="es-time" type="time" value="${escapeHtml(stop.timeSlot || '09:30')}" /></div>
            </div>
            <div><label class="field-label" for="es-addr">地址（給司機看問路卡會用到）</label><input class="field-input" id="es-addr" maxlength="200" value="${escapeHtml(stop.address || '')}" /></div>
            <div><label class="field-label" for="es-notes">詳細備註</label><textarea class="field-textarea" id="es-notes" rows="2" maxlength="300">${escapeHtml(stop.notes || '')}</textarea></div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
              <button type="submit" class="btn-primary">儲存變更</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  if (state.modal.kind === 'editTripMeta') {
    const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
    if (!trip) return '';
    const daysLen = Math.max(Number(trip.daysCount) || 1, (trip.days || []).length || 1);
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">✏️ 修改計畫資訊與定位目的地</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <form id="form-edit-trip-meta" class="form-stack">
            <div><label class="field-label" for="etm-title">旅程名稱 *</label><input class="field-input" id="etm-title" required maxlength="100" value="${escapeHtml(trip.title || '')}" /></div>
            <div>
              <label class="field-label" for="etm-dest">目的地（國家或縣市，例如：日本、京都、桃園、西班牙、摩洛哥）</label>
              <input class="field-input" id="etm-dest" maxlength="60" placeholder="例如：桃園、京都、西班牙" value="${escapeHtml(trip.destination || '')}" />
              <p class="dest-tag" style="margin:4px 0 0">修改後系統會自動重新檢查是否有跑出範圍的舊座標，並支援一鍵重抓。</p>
            </div>
            <div class="form-grid-2">
              <div><label class="field-label" for="etm-date">出發日期（選填）</label><input class="field-input" id="etm-date" type="date" value="${escapeHtml(trip.startDate || '')}" /></div>
              <div><label class="field-label" for="etm-days">出遊天數（1～90 天）</label><input class="field-input" id="etm-days" type="number" min="1" max="90" value="${escapeHtml(String(daysLen))}" /></div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
              <button type="submit" class="btn-primary">儲存並重新檢查範圍</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  return '';
}

function closeDriverCard() {
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore synthesis errors
    }
  }
  state.modal = null;
  render();
}

function bindDriverCardEvents() {
  if (state.modal?.kind !== 'driverCard') return;
  const spec = state.modal.spec;
  document.getElementById('btn-close-driver-card')?.addEventListener('click', closeDriverCard);
  document.getElementById('btn-done-driver-card')?.addEventListener('click', closeDriverCard);
  document.getElementById('driver-card-backdrop')?.addEventListener('click', (e) => {
    if (e.target?.id === 'driver-card-backdrop') closeDriverCard();
  });
  document.getElementById('btn-copy-driver-addr')?.addEventListener('click', () => {
    void copyPlainText(spec.address || spec.title, '📋 已複製地址／店名！');
  });
  document.getElementById('btn-speak-driver-card')?.addEventListener('click', () => {
    if (typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance !== 'function') {
      showBanner('error', '此瀏覽器暫不支援語音朗讀，可直接把畫面給司機看！');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(spec.speechText);
      utter.lang = spec.lang || 'en-US';
      utter.rate = 0.9;
      window.speechSynthesis.speak(utter);
    } catch {
      showBanner('error', '語音播放失敗，請確認裝置未靜音。');
    }
  });
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  if (state.route.kind === 'guide') {
    root.innerHTML = `${renderPublicGuideView()}${state.modal?.kind === 'driverCard' ? renderModal() : ''}`;
    document.getElementById('btn-print-guide')?.addEventListener('click', () => window.print());
    document.querySelectorAll('[data-guide-driver-stop]').forEach((el) => {
      el.addEventListener('click', () => {
        const [dIdx, sIdx] = el.dataset.guideDriverStop.split(':').map(Number);
        const st = state.publicGuide?.days?.[dIdx]?.stops?.[sIdx];
        if (!st) return;
        state.modal = { kind: 'driverCard', spec: buildDriverCardSpec(st, state.publicGuide?.destination || '') };
        render();
      });
    });
    document.querySelectorAll('[data-guide-driver-log]').forEach((el) => {
      el.addEventListener('click', () => {
        const item = state.publicGuide?.logistics?.[Number(el.dataset.guideDriverLog)];
        if (!item) return;
        state.modal = { kind: 'driverCard', spec: buildDriverCardSpec(item, state.publicGuide?.destination || '') };
        render();
      });
    });
    bindDriverCardEvents();
    return;
  }

  root.innerHTML = `
    <div class="app-shell ${state.elderMode ? 'elder-mode' : ''}">
      <header class="top-header">
        <div class="top-header-inner">
          <div class="brand-group" id="brand-home">
            <div class="brand-mark">旅</div>
            <div>
              <p class="brand-name">旅伴圈 TripCircle</p>
              <p class="brand-tagline">親友共同旅遊靈感庫</p>
            </div>
          </div>
          <nav class="nav-tabs-desktop">
            <button class="nav-pill ${state.view === 'spots' ? 'active' : ''}" data-view="spots">靈感庫</button>
            <button class="nav-pill ${state.view === 'trips' ? 'active' : ''}" data-view="trips">出遊計畫</button>
          </nav>
          <div class="header-actions">
            <button class="btn-secondary btn-sm ${state.elderMode ? 'btn-elder-active' : ''}" id="btn-toggle-elder" aria-pressed="${state.elderMode ? 'true' : 'false'}">${state.elderMode ? '👴 大字開啟' : '👴 大字'}</button>
            <button class="btn-secondary btn-sm" id="btn-open-help" aria-label="操作使用說明">📖 說明</button>
            ${state.cfg.mode === 'cloud' ? '<button class="btn-secondary btn-sm" id="btn-sync-now">同步</button>' : ''}
            <button class="btn-ghost btn-sm" id="btn-open-settings">${state.cfg.mode === 'cloud' ? '雲端設定' : '連線試算表'}</button>
          </div>
        </div>
      </header>

      <main class="main-content">
        <div class="status-strip">
          <span class="status-badge">
            <span class="status-dot ${state.cfg.mode === 'cloud' ? '' : 'local'}"></span>
            ${state.cfg.mode === 'cloud' ? '已連線 Google 試算表安全共編' : '目前為本機體驗模式（免綁卡可隨時連線 Google 試算表共編）'}
            ${!state.isOnline ? '<span class="offline-pill">📴 離線快取中</span>' : ''}
          </span>
          <span class="dest-tag">暱稱：${escapeHtml(state.cfg.displayName)}</span>
        </div>

        ${state.banner ? `
          <div class="${state.banner.type === 'error' ? 'banner-alert' : 'banner-ok'}">
            <span>${escapeHtml(state.banner.text)}</span>
            <button class="icon-btn" id="btn-close-banner">×</button>
          </div>` : ''}

        ${state.view === 'spots' ? renderSpotsView() : renderPlannerView()}
      </main>

      <nav class="bottom-nav">
        <button class="bottom-nav-btn ${state.view === 'spots' ? 'active' : ''}" data-view="spots"><span>🔖</span><span>靈感庫</span></button>
        <button class="bottom-nav-btn ${state.view === 'trips' ? 'active' : ''}" data-view="trips"><span>🗺️</span><span>出遊計畫</span></button>
      </nav>
      ${renderModal()}
    </div>`;

  bindEvents();
  bindDriverCardEvents();
  if (state.view === 'trips' && state.activeTripTab === 'itinerary' && !state.creatingTrip) {
    const trip = state.data.trips.find((t) => t.id === state.activeTripId);
    const dayIdx = Math.min(state.activeDayIdx, Math.max(0, (trip?.days?.length || 1) - 1));
    const day = trip?.days?.[dayIdx];
    if (trip) {
      setTimeout(() => {
        renderLeafletMap(trip, day);
        loadActiveDayWeather(trip, day, dayIdx);
        maybeAutoGeocodeActiveDay(trip, day, dayIdx);
      }, 30);
    }
  } else {
    cleanupLeafletMap();
  }
}

function persistLocal() {
  saveLocalData(state.data);
}

async function saveTripChanges(trip) {
  if (state.cfg.mode === 'cloud') {
    if (!state.isOnline || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      persistLocal();
      render();
      showBanner('ok', '📴 目前處於離線狀態：變更已先保存在手機本機，恢復網路後點「同步」或再次編輯即可寫入雲端。');
      return;
    }
    const res = await callCloudApi(state.cfg, 'saveTrip', { trip });
    persistLocal();
    if ((trip.expenses || []).length > 0 && res && res.expensesSaved !== true) {
      showBanner('error', '⚠️ 您的 Google Apps Script 尚未更新至 v2，分帳資料尚未寫入雲端試算表！請貼上最新 Code.gs 並點「部署 ➔ 管理部署作業 ➔ 鉛筆編輯 ➔ 版本選新版本 ➔ 部署」（網址不變）後再試。');
      return;
    }
  } else {
    persistLocal();
  }
  render();
}

function bindEvents() {
  document.getElementById('btn-close-banner')?.addEventListener('click', () => {
    state.banner = null;
    render();
  });
  document.getElementById('btn-toggle-elder')?.addEventListener('click', () => {
    state.elderMode = !state.elderMode;
    try {
      localStorage.setItem(ELDER_MODE_KEY, state.elderMode ? '1' : '0');
    } catch {
      // Ignore storage quota errors
    }
    render();
  });
  document.getElementById('btn-open-help')?.addEventListener('click', () => {
    state.modal = { kind: 'help', tab: 'quick' };
    render();
  });
  document.getElementById('btn-open-settings')?.addEventListener('click', () => {
    state.modal = { kind: 'settings' };
    render();
  });
  document.getElementById('btn-sync-now')?.addEventListener('click', () => syncFromCloud());
  document.getElementById('brand-home')?.addEventListener('click', () => {
    window.location.hash = '';
    state.route = { kind: 'home' };
    state.view = 'spots';
    render();
  });

  document.querySelectorAll('[data-download-template]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = buildImportTemplate(btn.dataset.downloadTemplate);
      const blob = new Blob([tpl.content], { type: tpl.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = tpl.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showBanner('ok', `📥 已下載「${tpl.fileName}」，可直接傳給親友填寫後再拖進來匯入！`);
    });
  });

  document.querySelectorAll('[data-copy-template]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tpl = buildImportTemplate(btn.dataset.copyTemplate);
      const plainText = tpl.content.replace(/^\ufeff/, '');
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(plainText);
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (!copied) {
        const ta = document.createElement('textarea');
        ta.value = plainText;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try {
          copied = document.execCommand('copy');
        } catch {
          copied = false;
        }
        document.body.removeChild(ta);
      }
      if (copied) {
        showBanner('ok', '📋 已複製文字行程範本！可直接貼到 LINE 傳給親友或旅行社填寫。');
      } else {
        showBanner('error', '複製失敗，請改點「下載文字範本」取得檔案。');
      }
    });
  });

  document.querySelectorAll('[data-view]').forEach((el) => {
    el.addEventListener('click', () => {
      state.view = el.dataset.view;
      render();
    });
  });
  document.querySelectorAll('[data-select-circle]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeCircleId = el.dataset.selectCircle;
      state.filterDest = 'all';
      ensureSelections();
      render();
    });
  });
  document.getElementById('btn-new-circle')?.addEventListener('click', () => {
    state.modal = { kind: 'addCircle' };
    render();
  });
  document.getElementById('btn-new-circle-empty')?.addEventListener('click', () => {
    state.modal = { kind: 'addCircle' };
    render();
  });
  document.getElementById('btn-edit-circle')?.addEventListener('click', () => {
    if (!state.activeCircleId) return;
    state.modal = { kind: 'editCircle', circleId: state.activeCircleId };
    render();
  });
  document.getElementById('btn-del-circle')?.addEventListener('click', () => {
    if (!state.activeCircleId) return;
    state.modal = { kind: 'confirmDeleteCircle', circleId: state.activeCircleId };
    render();
  });
  document.getElementById('btn-open-add-spot')?.addEventListener('click', () => {
    if (!state.activeCircleId) {
      state.modal = { kind: 'addCircle' };
      showBanner('ok', '請先建立第一個旅遊圈，就能馬上收藏靈感！');
      return;
    }
    state.placeDraft = {
      title: '',
      destination: '',
      category: 'sight',
      sourceUrl: '',
      imageUrl: '',
      summary: '',
      notes: '',
      address: '',
      hasCoords: false,
      lat: 0,
      lng: 0,
      mode: 'url',
      visitMeta: null,
      osmQuery: '',
      globalSearch: false,
      searchStatus: '',
      imageCandidates: [],
      imageCursor: -1,
      imageQuerySig: '',
      imageLoading: false,
      imageStatus: '',
      preferIllustration: false,
    };
    state.placeResults = [];
    state.modal = { kind: 'addSpot' };
    render();
  });

  document.getElementById('btn-backfill-spot-images')?.addEventListener('click', async () => {
    if (state.imgBackfill.running || !state.activeCircleId) return;
    if (!state.isOnline) {
      showBanner('error', '目前處於離線狀態，請先連上網路再補齊配圖。');
      return;
    }
    const targets = state.data.spots.filter(
      (sp) => sp.circleId === state.activeCircleId && !isUsableSpotImageUrl(sp.imageUrl),
    );
    if (targets.length === 0) {
      showBanner('ok', '目前旅遊圈的靈感卡片都已經有配圖囉！');
      return;
    }
    state.imgBackfill = { running: true, circleId: state.activeCircleId, done: 0, total: targets.length };
    render();

    let updated = 0;
    let done = 0;
    try {
      for (const sp of targets) {
        const imgUrl = await resolveSpotCoverImage(sp, { allowMicrolink: Boolean(sp.sourceUrl), limit: 4 });
        if (imgUrl) {
          sp.imageUrl = imgUrl;
          if (state.cfg.mode === 'cloud' && state.isOnline) {
            try {
              await callCloudApi(state.cfg, 'updateSpot', { spotId: sp.id, spot: sp });
            } catch {
              // Keep locally resolved cover even if one cloud update fails
            }
          }
          updated += 1;
        }
        done += 1;
        state.imgBackfill.done = done;
        const btn = document.getElementById('btn-backfill-spot-images');
        if (btn) btn.textContent = `⏳ 補齊配圖中（${done}/${targets.length}）`;
      }
      persistLocal();
      state.imgBackfill = { running: false, circleId: '', done: 0, total: 0 };
      const keptSvg = targets.length - updated;
      showBanner(
        'ok',
        keptSvg > 0
          ? `🖼️ 已補齊 ${updated} 張真實主題照片（其餘 ${keptSvg} 張維持主題插畫封面，絕不空白）！`
          : `🖼️ 已為全部 ${updated} 張靈感卡片補齊主題照片！`,
      );
    } catch (err) {
      state.imgBackfill = { running: false, circleId: '', done: 0, total: 0 };
      persistLocal();
      showBanner('error', err instanceof Error ? err.message : '補齊配圖時發生錯誤，請稍後再試。');
    }
  });

  document.getElementById('btn-go-planner')?.addEventListener('click', () => {
    openTripWizard(state.filterDest);
  });
  document.getElementById('btn-invite-share')?.addEventListener('click', async () => {
    const url = `${window.location.origin}${window.location.pathname}#connect=1&api=${encodeURIComponent(state.cfg.scriptUrl)}`;
    try {
      await navigator.clipboard.writeText(url);
      showBanner('ok', '已複製親友連線邀請連結！傳到 LINE 後請另外私訊親友通行碼（安全考量連結不含密碼）。');
    } catch {
      showBanner('ok', url);
    }
  });

  document.getElementById('quick-paste-input')?.addEventListener('input', (e) => {
    state.pendingSharedText = e.target.value;
  });

  document.getElementById('form-quick-paste')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.quickSaving) return;
    const raw = document.getElementById('quick-paste-input')?.value.trim() || '';
    const { url, textWithoutUrl } = extractUrlAndNote(raw);
    if (!url && !textWithoutUrl) {
      showBanner('error', '請先貼上網址或旅遊分享文字再點一鍵儲存。');
      return;
    }

    state.pendingSharedText = '';
    state.quickSaving = true;
    render();
    try {
      let coords = url ? extractCoordsFromMapUrl(url) : null;
      let meta = null;
      if (url && state.cfg.mode === 'cloud') {
        try {
          const res = await callCloudApi(state.cfg, 'unfurlUrl', { url });
          meta = res.meta || null;
          if (!coords && meta?.finalUrl) {
            coords = extractCoordsFromMapUrl(meta.finalUrl);
          }
        } catch {
          // Graceful fallback when target site blocks scraping or backend is older
        }
      }
      const reverseGeo = coords ? await reverseGeocodeDestination(coords.lat, coords.lng) : null;
      const classified = autoClassifySpot({ rawInput: raw, meta, coords, reverseGeo });
      if (!isUsableSpotImageUrl(classified.imageUrl)) {
        classified.imageUrl = state.isOnline ? await resolveSpotCoverImage(classified) : '';
      }
      const spot = {
        id: createLocalId('spt'),
        circleId: state.activeCircleId,
        authorName: state.cfg.displayName || '我',
        authorId: getActorId(),
        ...classified,
        voterIds: [getActorId()],
        voteCount: 1,
      };
      if (state.cfg.mode === 'cloud') {
        const res = await callCloudApi(state.cfg, 'addSpot', { spot });
        spot.id = res.id;
      }
      state.data.spots.push(spot);
      persistLocal();
      state.filterDest = 'all';
      state.filterCat = 'all';
      state.quickSaving = false;
      const catLabel = CATEGORY_META[spot.category]?.label || '景點';
      const coverNote = spot.imageUrl ? '・已配圖' : '・已套主題插畫';
      showBanner('ok', `✅ 已自動收錄「${spot.title}」➔ 【${spot.destination} · ${catLabel}${coverNote}】（若需微調可點卡片上的 ✏️）`);
    } catch (err) {
      state.quickSaving = false;
      showBanner('error', err instanceof Error ? err.message : '一鍵儲存失敗，請稍後再試。');
    }
  });

  const buildSpotFileStatusMsg = (res) => {
    const candCount = Array.isArray(res.candidateSpots) ? res.candidateSpots.length : 0;
    let msg = `[${res.formatLabel}] 已擷取文件重點！確認名稱與地區後即可存入靈感庫。`;
    if (res.itinerary?.ok) {
      msg = `[${res.formatLabel}] 偵測到 ${res.itinerary.summaryStats.daysCount} 天行程與 ${candCount} 個景點！可存成 1 張總覽卡、拆成多張靈感，或直接轉成出遊計畫。`;
    } else if (candCount >= 2) {
      msg = `[${res.formatLabel}] 偵測到 ${candCount} 筆地點清單！可存成 1 張總覽卡，或一鍵拆成 ${candCount} 張靈感卡片。`;
    } else if (res.wasOcr) {
      msg = `[${res.formatLabel}] 已完成圖片文字辨識！若有錯字可於下方微調文字後點「套用文字修改」。`;
    }
    if (res.abortedEarly) {
      msg += '（已依您指示提前停止，以下為目前已辨識頁數的結果）';
    } else if (res.truncatedOcrPages > 0) {
      msg += `（已自動辨識前 ${res.ocrPagesCount} 頁圖形頁，其餘 ${res.truncatedOcrPages} 頁已略過）`;
    }
    return msg;
  };

  const handleSpotFile = async (file) => {
    if (!file || state.spotFileImport.loading || state.spotFileImport.savingBatch) return;
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    state.spotFileImport = {
      loading: true,
      ocrRunning: false,
      abortController: ac,
      savingBatch: false,
      fileName: String(file.name || '未命名檔案'),
      status: `正在裝置端解析「${file.name}」...`,
      statusType: 'info',
      result: null,
      showOcrEditor: false,
      ocrDraftText: '',
    };
    render();
    try {
      const res = await extractFileForSpotLibrary(file, {
        signal: ac?.signal,
        onProgress: (info) => {
          const msg = info?.message || `正在辨識文字…`;
          state.spotFileImport.status = msg;
          if (!state.spotFileImport.ocrRunning) {
            state.spotFileImport.ocrRunning = true;
            render();
          } else {
            const dropEl = document.getElementById('spots-ocr-progress-text');
            if (dropEl) dropEl.textContent = msg;
            const statusEl = document.querySelector('#spots-quick-card .import-status-info span');
            if (statusEl) statusEl.textContent = msg;
          }
        },
      });
      const candCount = res.candidateSpots.length;
      state.spotFileImport = {
        loading: false,
        ocrRunning: false,
        abortController: null,
        savingBatch: false,
        fileName: res.fileName,
        status: buildSpotFileStatusMsg(res),
        statusType: 'ok',
        result: res,
        showOcrEditor: Boolean(res.wasOcr && !res.itinerary?.ok && candCount < 2),
        ocrDraftText: res.extractedText || '',
      };
    } catch (err) {
      state.spotFileImport = {
        loading: false,
        ocrRunning: false,
        abortController: null,
        savingBatch: false,
        fileName: String(file.name || ''),
        status: err instanceof Error ? err.message : '檔案解析失敗，請確認格式。',
        statusType: 'error',
        result: null,
        showOcrEditor: false,
        ocrDraftText: '',
      };
    }
    render();
  };

  document.getElementById('quick-paste-input')?.addEventListener('paste', (e) => {
    const files = e.clipboardData?.files;
    if (!files || !files.length) return;
    const imgFile = [...files].find((f) => String(f?.type || '').startsWith('image/'));
    if (imgFile) {
      e.preventDefault();
      void handleSpotFile(imgFile);
    }
  });

  document.getElementById('btn-abort-spot-ocr')?.addEventListener('click', () => {
    state.spotFileImport.abortController?.abort();
    const el = document.getElementById('spots-ocr-progress-text');
    if (el) el.textContent = '⏹️ 正在停止並整理已辨識的頁數…';
  });

  document.getElementById('spots-file-input')?.addEventListener('change', (e) => {
    const file = e.target?.files?.[0];
    if (file) void handleSpotFile(file);
  });

  ['spots-file-dropzone', 'spots-quick-card'].forEach((elId) => {
    const zone = document.getElementById(elId);
    if (!zone) return;
    zone.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      zone.classList.add('is-dragover');
    });
    zone.addEventListener('dragleave', (e) => {
      if (e.currentTarget === e.target || !zone.contains(e.relatedTarget)) {
        zone.classList.remove('is-dragover');
      }
    });
    zone.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove('is-dragover');
      const file = e.dataTransfer.files[0];
      if (file) void handleSpotFile(file);
    });
  });

  const syncSpotFilePreviewFromDom = () => {
    const sp = state.spotFileImport.result?.summarySpot;
    if (!sp) return;
    const titleEl = document.getElementById('spot-file-title');
    const destEl = document.getElementById('spot-file-dest');
    const catEl = document.getElementById('spot-file-cat');
    if (titleEl && titleEl.value.trim()) sp.title = titleEl.value.trim();
    if (destEl && destEl.value.trim()) sp.destination = destEl.value.trim();
    if (catEl) sp.category = catEl.value;
  };

  document.getElementById('spot-file-title')?.addEventListener('input', (e) => {
    if (state.spotFileImport.result?.summarySpot) {
      state.spotFileImport.result.summarySpot.title = e.target.value;
    }
  });
  document.getElementById('spot-file-dest')?.addEventListener('input', (e) => {
    if (state.spotFileImport.result?.summarySpot) {
      state.spotFileImport.result.summarySpot.destination = e.target.value;
    }
  });
  document.getElementById('spot-file-cat')?.addEventListener('change', (e) => {
    if (state.spotFileImport.result?.summarySpot) {
      state.spotFileImport.result.summarySpot.category = e.target.value;
    }
  });
  document.getElementById('btn-toggle-spot-ocr-text')?.addEventListener('click', () => {
    syncSpotFilePreviewFromDom();
    state.spotFileImport.showOcrEditor = !state.spotFileImport.showOcrEditor;
    render();
  });
  document.getElementById('spot-ocr-raw-text')?.addEventListener('input', (e) => {
    state.spotFileImport.ocrDraftText = e.target.value;
  });
  document.getElementById('btn-reparse-spot-ocr-text')?.addEventListener('click', () => {
    const curRes = state.spotFileImport.result;
    if (!curRes) return;
    const edited = document.getElementById('spot-ocr-raw-text')?.value ?? state.spotFileImport.ocrDraftText ?? '';
    state.spotFileImport.ocrDraftText = edited;
    const reparsed = reparseExtractedTextForSpotLibrary(edited, {
      fileName: state.spotFileImport.fileName,
      formatLabel: curRes.formatLabel || '圖片 OCR',
      wasOcr: true,
    });
    state.spotFileImport.result = reparsed;
    state.spotFileImport.statusType = 'ok';
    state.spotFileImport.status = buildSpotFileStatusMsg(reparsed);
    render();
  });
  document.getElementById('btn-clear-spot-file')?.addEventListener('click', () => {
    state.spotFileImport.abortController?.abort();
    state.spotFileImport = {
      loading: false,
      ocrRunning: false,
      abortController: null,
      savingBatch: false,
      fileName: '',
      status: '',
      statusType: 'info',
      result: null,
      showOcrEditor: false,
      ocrDraftText: '',
    };
    render();
  });

  document.getElementById('btn-save-file-as-one-spot')?.addEventListener('click', async () => {
    syncSpotFilePreviewFromDom();
    const res = state.spotFileImport.result;
    if (!res?.summarySpot) return;
    const spot = {
      id: createLocalId('spt'),
      circleId: state.activeCircleId,
      authorName: state.cfg.displayName || '我',
      authorId: getActorId(),
      ...res.summarySpot,
      title: String(res.summarySpot.title || '匯入的旅遊文件').trim().slice(0, 120),
      destination: String(res.summarySpot.destination || '待分類地區').trim().slice(0, 60),
      voterIds: [getActorId()],
      voteCount: 1,
    };
    state.spotFileImport.savingBatch = true;
    state.spotFileImport.statusType = 'info';
    state.spotFileImport.status = state.isOnline ? '正在依主題自動抓取靈感配圖...' : '正在儲存靈感...';
    render();
    try {
      if (!isUsableSpotImageUrl(spot.imageUrl) && state.isOnline) {
        spot.imageUrl = await resolveSpotCoverImage(spot, { allowMicrolink: false, limit: 3 });
      }
      if (state.cfg.mode === 'cloud') {
        const apiRes = await callCloudApi(state.cfg, 'addSpot', { spot });
        spot.id = apiRes.id;
      }
      state.data.spots.push(spot);
      persistLocal();
      state.filterDest = 'all';
      state.filterCat = 'all';
      state.spotFileImport = { loading: false, savingBatch: false, fileName: '', status: '', statusType: 'info', result: null };
      const catLabel = CATEGORY_META[spot.category]?.label || '景點';
      showBanner('ok', `✅ 已將檔案收錄為「${spot.title}」➔ 【${spot.destination} · ${catLabel}${spot.imageUrl ? '・已配圖' : '・已套主題插畫'}】`);
    } catch (err) {
      state.spotFileImport.savingBatch = false;
      state.spotFileImport.statusType = 'error';
      state.spotFileImport.status = err instanceof Error ? err.message : '儲存失敗，請稍後再試。';
      render();
    }
  });

  document.getElementById('btn-save-file-as-many-spots')?.addEventListener('click', async () => {
    syncSpotFilePreviewFromDom();
    const res = state.spotFileImport.result;
    const candidates = Array.isArray(res?.candidateSpots) ? res.candidateSpots : [];
    if (candidates.length === 0) return;

    const existingTitles = new Set(
      state.data.spots
        .filter((s) => s.circleId === state.activeCircleId)
        .map((s) => String(s.title || '').trim().toLowerCase()),
    );
    const toAdd = candidates.filter((c) => !existingTitles.has(String(c.title || '').trim().toLowerCase()));
    const skipped = candidates.length - toAdd.length;
    if (toAdd.length === 0) {
      state.spotFileImport.statusType = 'info';
      state.spotFileImport.status = '這份檔案裡的地點都已經在靈感庫裡囉！';
      render();
      return;
    }

    state.spotFileImport.savingBatch = true;
    state.spotFileImport.statusType = 'info';
    state.spotFileImport.status = state.isOnline
      ? `正在依內容自動配圖 0 / ${toAdd.length}...`
      : `正在批次收錄 0 / ${toAdd.length}...`;
    render();

    let saved = 0;
    try {
      if (state.isOnline) {
        await enrichSpotsWithImages(toAdd, {
          concurrency: 4,
          allowMicrolink: false,
          onProgress: (done, total) => {
            const statusSpan = document.querySelector('#spots-quick-card .import-status-info span');
            if (statusSpan) statusSpan.textContent = `正在依內容自動配圖 ${done} / ${total}...`;
          },
        });
      }
      for (const item of toAdd) {
        const spot = {
          id: createLocalId('spt'),
          circleId: state.activeCircleId,
          authorName: state.cfg.displayName || '我',
          authorId: getActorId(),
          ...item,
          voterIds: [getActorId()],
          voteCount: 1,
        };
        if (state.cfg.mode === 'cloud') {
          const apiRes = await callCloudApi(state.cfg, 'addSpot', { spot });
          spot.id = apiRes.id;
        }
        state.data.spots.push(spot);
        saved += 1;
        const statusSpan = document.querySelector('#spots-quick-card .import-status-info span');
        if (statusSpan) statusSpan.textContent = `正在批次收錄 ${saved} / ${toAdd.length}...`;
      }
      persistLocal();
      state.filterDest = 'all';
      state.filterCat = 'all';
      state.spotFileImport = { loading: false, savingBatch: false, fileName: '', status: '', statusType: 'info', result: null };
      showBanner('ok', `✅ 已批次收錄 ${saved} 張靈感卡片${skipped > 0 ? `（略過 ${skipped} 張重複項目）` : ''}！`);
    } catch (err) {
      persistLocal();
      state.spotFileImport.savingBatch = false;
      state.spotFileImport.statusType = 'error';
      state.spotFileImport.status = `已先收錄 ${saved} 張，其餘失敗：${err instanceof Error ? err.message : '儲存失敗'}`;
      render();
    }
  });

  document.getElementById('btn-file-to-trip-plan')?.addEventListener('click', () => {
    syncSpotFilePreviewFromDom();
    const res = state.spotFileImport.result;
    if (!res?.itinerary?.ok) return;
    const stats = res.itinerary.summaryStats;
    state.tourImport = {
      ...state.tourImport,
      wizardMode: 'import',
      fileName: res.fileName,
      rawText: String(res.extractedText || '').slice(0, 30000),
      parsed: res.itinerary,
      statusType: 'ok',
      status: `[${res.formatLabel}] 已成功解析：共 ${stats.daysCount} 天、${stats.stopsCount} 個站點、${stats.flightsCount} 筆航班、${stats.hotelsCount} 間住宿！請確認下方預覽後點「匯入並建立」。`,
    };
    state.spotFileImport = { loading: false, savingBatch: false, fileName: '', status: '', statusType: 'info', result: null };
    state.view = 'trips';
    state.creatingTrip = true;
    render();
  });

  document.querySelectorAll('[data-dest]').forEach((el) => {
    el.addEventListener('click', () => {
      state.filterDest = el.dataset.dest;
      render();
    });
  });

  document.querySelectorAll('[data-visit-filter]').forEach((el) => {
    el.addEventListener('click', () => {
      state.filterVisit = el.dataset.visitFilter;
      render();
    });
  });

  document.getElementById('btn-copy-spots-line')?.addEventListener('click', () => {
    const circle = state.data.circles.find((c) => c.id === state.activeCircleId);
    const circleSpots = state.data.spots.filter((s) => s.circleId === state.activeCircleId);
    const appUrl = `${window.location.origin}${window.location.pathname}`;
    const text = buildLineShareText('spots_top', {
      circleName: circle?.name || '旅伴圈',
      spots: circleSpots,
      appUrl,
    });
    void copyPlainText(text, '💬 已複製「LINE 催票榜」懶人包！可直接貼進群組揪投票。');
  });

  document.getElementById('btn-open-passport')?.addEventListener('click', () => {
    state.modal = { kind: 'passport' };
    render();
  });

  const rollGachaNow = () => {
    const circleSpots = state.data.spots.filter((s) => s.circleId === state.activeCircleId);
    state.gacha.picks = drawWeekendGacha(circleSpots, {
      destination: state.gacha.dest,
      mode: state.gacha.mode,
    });
    render();
  };

  document.getElementById('btn-open-gacha')?.addEventListener('click', () => {
    state.gacha.dest = state.filterDest || 'all';
    state.modal = { kind: 'gacha' };
    rollGachaNow();
  });

  if (state.modal?.kind === 'gacha') {
    document.getElementById('gacha-dest')?.addEventListener('change', (e) => {
      state.gacha.dest = e.target.value;
      rollGachaNow();
    });
    document.getElementById('gacha-mode')?.addEventListener('change', (e) => {
      state.gacha.mode = e.target.value;
      rollGachaNow();
    });
    document.getElementById('btn-gacha-roll')?.addEventListener('click', rollGachaNow);
    document.querySelectorAll('[data-gacha-reroll]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.gachaReroll);
        const circleSpots = state.data.spots.filter((s) => s.circleId === state.activeCircleId);
        state.gacha.picks = rerollGachaSlot(circleSpots, state.gacha.picks, idx, {
          destination: state.gacha.dest,
        });
        render();
      });
    });
    document.getElementById('btn-gacha-copy-line')?.addEventListener('click', () => {
      const appUrl = `${window.location.origin}${window.location.pathname}`;
      const text = buildLineShareText('gacha_pick', {
        destination: state.gacha.dest,
        picks: state.gacha.picks,
        appUrl,
      });
      void copyPlainText(text, '📋 已複製週末扭蛋提案！貼進 LINE 喊 +1 就能出發。');
    });
    document.getElementById('btn-gacha-create-trip')?.addEventListener('click', async () => {
      const chosenSpots = state.gacha.picks.map((p) => p.spot).filter(Boolean);
      if (chosenSpots.length === 0) return;
      const destLabel = state.gacha.dest !== 'all'
        ? state.gacha.dest
        : (chosenSpots[0].destination || '週末');
      const modeLabel = state.gacha.mode === 'full_day' ? '一日輕旅' : state.gacha.mode === 'food_only' ? '美食踩點' : '半日放鬆';
      const newTrip = {
        id: createLocalId('trp'),
        circleId: state.activeCircleId,
        title: `🎲 ${destLabel}${modeLabel}提案`,
        destination: destLabel,
        startDate: '',
        daysCount: 1,
        isPublicGuide: false,
        includeCodesInGuide: false,
        guideToken: '',
        days: generateSmartSchedule(chosenSpots, 1),
        checklist: [],
        logistics: [],
        expenses: [],
        backupStops: [],
        datePoll: { options: [] },
        memories: { sharedAlbumUrl: '', summaryNote: '', dayHighlights: {} },
      };
      try {
        if (state.cfg.mode === 'cloud' && state.isOnline) {
          const res = await callCloudApi(state.cfg, 'saveTrip', { trip: newTrip });
          newTrip.id = res.id;
        }
        state.data.trips.push(newTrip);
        persistLocal();
        state.modal = null;
        state.activeTripId = newTrip.id;
        state.activeDayIdx = 0;
        state.activeTripTab = 'itinerary';
        state.view = 'trips';
        state.creatingTrip = false;
        showBanner('ok', `🎲 已建立「${newTrip.title}」，可直接看地圖導航或邀請親友！`);
      } catch (err) {
        showBanner('error', err instanceof Error ? err.message : '建立失敗。');
      }
    });
  }

  document.querySelectorAll('[data-stamp-spot]').forEach((el) => {
    el.addEventListener('click', () => {
      const spot = state.data.spots.find((s) => s.id === el.dataset.stampSpot);
      if (!spot) return;
      const vm = parseSpotVisitMeta(spot.notes || '');
      state.modal = {
        kind: 'spotStamp',
        spotId: spot.id,
        verdict: vm.verdict,
        rating: vm.rating,
        visitedDate: vm.visitedDate || new Date().toISOString().slice(0, 10),
        cleanNotes: vm.cleanNotes,
      };
      render();
    });
  });

  if (state.modal?.kind === 'spotStamp') {
    document.querySelectorAll('[data-pick-verdict]').forEach((el) => {
      el.addEventListener('click', () => {
        const notesEl = document.getElementById('stamp-notes');
        if (notesEl) state.modal.cleanNotes = notesEl.value;
        const dateEl = document.getElementById('stamp-date');
        if (dateEl) state.modal.visitedDate = dateEl.value;
        state.modal.verdict = el.dataset.pickVerdict;
        render();
      });
    });
    document.querySelectorAll('[data-pick-rating]').forEach((el) => {
      el.addEventListener('click', () => {
        const notesEl = document.getElementById('stamp-notes');
        if (notesEl) state.modal.cleanNotes = notesEl.value;
        const dateEl = document.getElementById('stamp-date');
        if (dateEl) state.modal.visitedDate = dateEl.value;
        state.modal.rating = Number(el.dataset.pickRating) || 0;
        render();
      });
    });
    document.getElementById('form-spot-stamp')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const spot = state.data.spots.find((s) => s.id === state.modal?.spotId);
      if (!spot) return;
      const cleanNotes = document.getElementById('stamp-notes')?.value.trim() || '';
      const visitedDate = document.getElementById('stamp-date')?.value.trim() || '';
      const nextNotes = applySpotVisitMeta(cleanNotes, {
        verdict: state.modal.verdict,
        rating: state.modal.rating,
        visitedDate,
      });
      const updated = { ...spot, notes: nextNotes };
      try {
        if (state.cfg.mode === 'cloud' && state.isOnline) {
          await callCloudApi(state.cfg, 'updateSpot', { spotId: spot.id, spot: updated });
        }
        spot.notes = nextNotes;
        persistLocal();
        const label = VERDICT_META[state.modal.verdict]?.label || '已更新';
        state.modal = null;
        showBanner('ok', `🏷️ 已更新「${spot.title}」為【${label}】！`);
      } catch (err) {
        state.modal = null;
        showBanner('error', err instanceof Error ? err.message : '儲存踩點狀態失敗。');
      }
    });
  }

  document.querySelectorAll('[data-cat]').forEach((el) => {
    el.addEventListener('click', () => {
      state.filterCat = el.dataset.cat;
      render();
    });
  });
  document.getElementById('select-sort')?.addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    render();
  });

  document.querySelectorAll('[data-vote]').forEach((el) => {
    el.addEventListener('click', async () => {
      const spotId = el.dataset.vote;
      const spot = state.data.spots.find((s) => s.id === spotId);
      if (!spot) return;
      try {
        if (state.cfg.mode === 'cloud') {
          const res = await callCloudApi(state.cfg, 'toggleVote', { spotId });
          spot.voterIds = res.voterIds;
          spot.voteCount = res.voteCount;
        } else {
          const me = getActorId();
          spot.voterIds = spot.voterIds.includes(me)
            ? spot.voterIds.filter((id) => id !== me)
            : [...spot.voterIds, me];
          spot.voteCount = spot.voterIds.length;
          persistLocal();
        }
        render();
      } catch (err) {
        showBanner('error', err.message);
      }
    });
  });

  document.querySelectorAll('[data-comments]').forEach((el) => {
    el.addEventListener('click', () => {
      state.modal = { kind: 'comments', spotId: el.dataset.comments };
      render();
    });
  });

  document.querySelectorAll('[data-edit-spot]').forEach((el) => {
    el.addEventListener('click', () => {
      const spot = state.data.spots.find((s) => s.id === el.dataset.editSpot);
      if (!spot) return;
      const vm = parseSpotVisitMeta(spot.notes || '');
      state.placeDraft = {
        title: spot.title || '',
        destination: spot.destination || '',
        category: spot.category || 'sight',
        sourceUrl: spot.sourceUrl || '',
        imageUrl: spot.imageUrl || '',
        summary: spot.summary || '',
        notes: vm.cleanNotes,
        address: spot.address || '',
        hasCoords: Boolean(spot.hasCoords),
        lat: Number(spot.lat) || 0,
        lng: Number(spot.lng) || 0,
        mode: spot.sourceUrl ? 'url' : 'manual',
        visitMeta: vm,
        osmQuery: spot.title || '',
        globalSearch: false,
        searchStatus: '',
        imageCandidates: [],
        imageCursor: -1,
        imageQuerySig: '',
        imageLoading: false,
        imageStatus: '',
        preferIllustration: false,
      };
      state.placeResults = [];
      state.modal = { kind: 'addSpot', editingSpotId: spot.id };
      render();
    });
  });

  document.querySelectorAll('[data-del-spot]').forEach((el) => {
    el.addEventListener('click', async () => {
      const spotId = el.dataset.delSpot;
      try {
        if (state.cfg.mode === 'cloud') await callCloudApi(state.cfg, 'deleteSpot', { spotId });
        state.data.spots = state.data.spots.filter((s) => s.id !== spotId);
        state.data.comments = state.data.comments.filter((c) => c.spotId !== spotId);
        persistLocal();
        render();
      } catch (err) {
        showBanner('error', err.message);
      }
    });
  });

  // Planner bindings
  const syncTripDraftFromDom = () => {
    const titleEl = document.getElementById('trip-title');
    if (!titleEl) return;
    state.tripDraft.title = titleEl.value;
    state.tripDraft.destination = document.getElementById('trip-dest')?.value || '';
    state.tripDraft.startDate = document.getElementById('trip-date')?.value || '';
    const rawDays = Number(document.getElementById('trip-days')?.value);
    if (Number.isFinite(rawDays) && rawDays >= 1) {
      state.tripDraft.daysCount = Math.min(90, Math.floor(rawDays));
    }
  };
  document.getElementById('trip-title')?.addEventListener('input', (e) => {
    state.tripDraft.title = e.target.value;
    state.tripDraft.titleTouched = true;
  });
  document.getElementById('trip-dest')?.addEventListener('input', (e) => {
    state.tripDraft.destination = e.target.value;
    state.tripDraft.destTouched = true;
  });
  document.getElementById('trip-date')?.addEventListener('change', (e) => {
    state.tripDraft.startDate = e.target.value;
  });
  document.getElementById('trip-days')?.addEventListener('input', (e) => {
    const rawDays = Number(e.target.value);
    if (Number.isFinite(rawDays) && rawDays >= 1) {
      state.tripDraft.daysCount = Math.min(90, Math.floor(rawDays));
    }
  });
  document.getElementById('btn-toggle-other-spots')?.addEventListener('click', () => {
    syncTripDraftFromDom();
    state.tripDraft.showOtherSpots = !state.tripDraft.showOtherSpots;
    render();
  });
  document.getElementById('btn-open-wizard')?.addEventListener('click', () => {
    openTripWizard(state.filterDest, 'spots');
  });
  document.getElementById('btn-open-import-wizard')?.addEventListener('click', () => {
    openTripWizard(state.filterDest, 'import');
  });
  document.getElementById('btn-cancel-wizard')?.addEventListener('click', () => {
    state.creatingTrip = false;
    render();
  });

  const syncTourImportFromDom = () => {
    const urlEl = document.getElementById('import-tour-url');
    if (urlEl) state.tourImport.url = urlEl.value;
    const textEl = document.getElementById('import-tour-text');
    if (textEl) state.tourImport.rawText = textEl.value;
    if (state.tourImport.parsed?.ok) {
      const titleEl = document.getElementById('import-title');
      const destEl = document.getElementById('import-dest');
      const dateEl = document.getElementById('import-date');
      if (titleEl) state.tourImport.parsed.title = titleEl.value;
      if (destEl) state.tourImport.parsed.destination = destEl.value;
      if (dateEl) state.tourImport.parsed.startDate = dateEl.value;
    }
  };

  const applyParsedTourResult = (parsed, labelPrefix = '') => {
    state.tourImport.parsed = parsed;
    if (parsed.ok) {
      const s = parsed.summaryStats;
      state.tourImport.statusType = 'ok';
      state.tourImport.status = `${labelPrefix}已成功解析：共 ${s.daysCount} 天、${s.stopsCount} 個站點、${s.flightsCount} 筆航班、${s.hotelsCount} 間住宿！請確認下方預覽後點「匯入並建立」。`;
    } else {
      state.tourImport.statusType = 'error';
      state.tourImport.status = parsed.error || '未能解析出每日行程，請確認內容。';
    }
  };

  const handleImportFile = async (file) => {
    if (!file) return;
    syncTourImportFromDom();
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    state.tourImport.fileName = String(file.name || '未命名檔案');
    state.tourImport.loading = true;
    state.tourImport.ocrRunning = false;
    state.tourImport.abortController = ac;
    state.tourImport.statusType = 'info';
    state.tourImport.status = `正在於您的裝置端解析「${state.tourImport.fileName}」...`;
    render();
    try {
      const res = await extractItineraryFromFile(file, {
        signal: ac?.signal,
        onProgress: (info) => {
          const msg = info?.message || '正在裝置端辨識文字…';
          state.tourImport.status = msg;
          if (!state.tourImport.ocrRunning) {
            state.tourImport.ocrRunning = true;
            render();
          } else {
            const el = document.getElementById('import-ocr-progress-text');
            if (el) el.textContent = msg;
          }
        },
      });
      state.tourImport.rawText = String(res.extractedText || '').slice(0, 30000);
      if (res.wasOcr && !res.parsed?.ok) {
        state.tourImport.parsed = null;
        state.tourImport.statusType = 'info';
        const suffix = res.abortedEarly ? '（已依您指示提前停止）' : '';
        state.tourImport.status = `[${res.formatLabel}] 已完成圖片文字辨識並帶入下方「方式 C」文字框${suffix}！若原圖未標示「Day 1 / 第1天」，您可在文字框補上天數標題或微調錯字後點「⚡ 解析文字行程」。`;
      } else {
        applyParsedTourResult(res.parsed, `[${res.formatLabel}] `);
        if (res.abortedEarly) {
          state.tourImport.status += '（已依您指示提前停止，僅解析已完成辨識的頁數）';
        } else if (res.truncatedOcrPages > 0) {
          state.tourImport.status += `（已自動辨識前 ${res.ocrPagesCount} 頁圖形頁，其餘 ${res.truncatedOcrPages} 頁已略過）`;
        }
      }
    } catch (err) {
      state.tourImport.statusType = 'error';
      state.tourImport.status = err instanceof Error ? err.message : '檔案解析失敗，請確認格式或改貼文字。';
    } finally {
      state.tourImport.loading = false;
      state.tourImport.ocrRunning = false;
      state.tourImport.abortController = null;
      render();
    }
  };

  document.getElementById('btn-abort-tour-ocr')?.addEventListener('click', () => {
    state.tourImport.abortController?.abort();
    const el = document.getElementById('import-ocr-progress-text');
    if (el) el.textContent = '⏹️ 正在停止並解析目前已辨識的頁數…';
  });

  const runFetchTourUrl = async () => {
    syncTourImportFromDom();
    const safeUrl = sanitizeHttpUrl(state.tourImport.url);
    if (!safeUrl) {
      state.tourImport.statusType = 'error';
      state.tourImport.status = '請先貼上正確的旅行社網址（https://...）。';
      render();
      return;
    }
    state.tourImport.url = safeUrl;
    if (state.cfg.mode !== 'cloud') {
      state.tourImport.statusType = 'error';
      state.tourImport.status = '自動抓取網址需先連線「Google 試算表雲端模式」；您現在可以直接複製旅行社網頁的行程文字貼在下方框中，免連線即可一鍵解析！';
      render();
      return;
    }
    state.tourImport.loading = true;
    state.tourImport.statusType = 'info';
    state.tourImport.status = '正在透過您的雲端試算表後端抓取並解析旅行社行程...';
    render();
    try {
      const res = await callCloudApi(state.cfg, 'extractItinerary', { url: safeUrl });
      state.tourImport.rawText = String(res.text || '');
      const parsed = parseAgencyItineraryText(state.tourImport.rawText, {
        fallbackTitle: res.title || '',
        sourceUrl: res.finalUrl || safeUrl,
      });
      applyParsedTourResult(parsed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '抓取失敗。';
      state.tourImport.statusType = 'error';
      if (/不支援的操作指令|extractItinerary/i.test(msg)) {
        state.tourImport.status = '您的 Apps Script 後端尚未更新至最新版（請複製最新版 backend/Code.gs ➔ 管理部署作業 ➔ 編輯 ➔ 新版本 ➔ 部署，約 30 秒，網址不變）。您也可以現在直接複製網頁行程文字貼在下方框中立即解析！';
      } else {
        state.tourImport.status = `${msg} 建議直接複製網頁的「參考航班＋每日行程」文字貼在下方框中立即解析。`;
      }
    } finally {
      state.tourImport.loading = false;
      render();
    }
  };

  document.querySelectorAll('[data-wizard-mode]').forEach((el) => {
    el.addEventListener('click', () => {
      syncTripDraftFromDom();
      syncTourImportFromDom();
      state.tourImport.wizardMode = el.dataset.wizardMode === 'import' ? 'import' : 'spots';
      render();
    });
  });
  document.querySelectorAll('[data-quick-tour-url]').forEach((el) => {
    el.addEventListener('click', async () => {
      const pickedUrl = sanitizeHttpUrl(el.dataset.quickTourUrl || '');
      if (!pickedUrl) return;
      state.tourImport.url = pickedUrl;
      if (state.cfg.mode === 'cloud') {
        await runFetchTourUrl();
      } else {
        state.tourImport.statusType = 'info';
        state.tourImport.status = '已帶入網址！本機模式無法直接跨網抓網頁，請複製該網頁文字貼到下方框中即可立即解析（或連線雲端試算表後端後一鍵自動抓取）。';
        render();
      }
    });
  });
  document.getElementById('import-tour-url')?.addEventListener('input', (e) => {
    state.tourImport.url = e.target.value;
  });
  document.getElementById('import-tour-text')?.addEventListener('input', (e) => {
    state.tourImport.rawText = e.target.value;
  });
  document.getElementById('import-title')?.addEventListener('input', (e) => {
    if (state.tourImport.parsed) state.tourImport.parsed.title = e.target.value;
  });
  document.getElementById('import-dest')?.addEventListener('input', (e) => {
    if (state.tourImport.parsed) state.tourImport.parsed.destination = e.target.value;
  });
  document.getElementById('import-date')?.addEventListener('change', (e) => {
    if (state.tourImport.parsed) state.tourImport.parsed.startDate = e.target.value;
  });
  document.getElementById('btn-fetch-tour-url')?.addEventListener('click', () => {
    runFetchTourUrl();
  });
  document.getElementById('btn-parse-tour-text')?.addEventListener('click', () => {
    syncTourImportFromDom();
    const parsed = parseAgencyItineraryText(state.tourImport.rawText, {
      sourceUrl: state.tourImport.url,
    });
    applyParsedTourResult(parsed);
    render();
  });
  document.getElementById('import-tour-file')?.addEventListener('change', (e) => {
    const file = e.target?.files?.[0];
    if (file) void handleImportFile(file);
  });
  const dropzoneEl = document.getElementById('import-file-dropzone');
  if (dropzoneEl) {
    dropzoneEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzoneEl.classList.add('is-dragover');
    });
    dropzoneEl.addEventListener('dragleave', () => {
      dropzoneEl.classList.remove('is-dragover');
    });
    dropzoneEl.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzoneEl.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) void handleImportFile(file);
    });
  }
  document.getElementById('btn-clear-tour-import')?.addEventListener('click', () => {
    state.tourImport = {
      ...state.tourImport,
      url: '',
      rawText: '',
      fileName: '',
      loading: false,
      status: '',
      statusType: 'info',
      parsed: null,
    };
    render();
  });
  document.getElementById('btn-commit-tour-import')?.addEventListener('click', async () => {
    syncTourImportFromDom();
    const parsed = state.tourImport.parsed;
    if (!parsed || !parsed.ok) return;
    const title = String(parsed.title || '').trim() || `${parsed.destination || '團體'} ${parsed.days.length}日行程`;
    const destination = String(parsed.destination || '').trim() || '共同出遊';
    const startDate = String(parsed.startDate || '').trim();
    const newTrip = {
      id: createLocalId('trp'),
      circleId: state.activeCircleId,
      title,
      destination,
      startDate,
      daysCount: Math.max(1, Math.min(90, parsed.days.length)),
      isPublicGuide: false,
      includeCodesInGuide: false,
      guideToken: '',
      days: parsed.days,
      checklist: [],
      logistics: Array.isArray(parsed.logistics) ? parsed.logistics : [],
      expenses: [],
    };
    try {
      if (state.cfg.mode === 'cloud') {
        const res = await callCloudApi(state.cfg, 'saveTrip', { trip: newTrip });
        newTrip.id = res.id;
      }
      state.data.trips.push(newTrip);
      persistLocal();
      state.activeTripId = newTrip.id;
      state.activeDayIdx = 0;
      state.activeTripTab = 'itinerary';
      state.creatingTrip = false;
      state.tourImport.parsed = null;
      state.tourImport.status = '';
      showBanner('ok', `已匯入團體行程「${newTrip.title}」（共 ${newTrip.daysCount} 天，含 ${newTrip.logistics.length} 筆航班與住宿）！`);
    } catch (err) {
      showBanner('error', err.message);
    }
  });
  document.querySelectorAll('[data-pick-spot]').forEach((el) => {
    el.addEventListener('change', () => {
      syncTripDraftFromDom();
      const id = el.dataset.pickSpot;
      state.selectedSpotIds = el.checked
        ? [...new Set([...state.selectedSpotIds, id])]
        : state.selectedSpotIds.filter((x) => x !== id);
      const activeCircle = state.data.circles.find((c) => c.id === state.activeCircleId) || null;
      const chosenNow = state.data.spots.filter((s) => state.selectedSpotIds.includes(s.id));
      const smart = buildSmartTripDraft(chosenNow, state.tripDraft.scopeDest || 'all', activeCircle?.name || '');
      if (!state.tripDraft.destTouched) state.tripDraft.destination = smart.destination;
      if (!state.tripDraft.titleTouched) state.tripDraft.title = smart.title;
      state.tripDraft.daysCount = smart.daysCount;
      render();
    });
  });
  document.getElementById('form-create-trip')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('trip-title').value.trim();
    const destination = document.getElementById('trip-dest').value.trim() || '共同出遊';
    const startDate = document.getElementById('trip-date').value.trim();
    const daysCount = Math.max(1, Math.min(90, Number(document.getElementById('trip-days').value) || 3));
    const chosen = state.data.spots.filter((s) => state.selectedSpotIds.includes(s.id));
    const days = generateSmartSchedule(chosen, daysCount);
    const newTrip = {
      id: createLocalId('trp'),
      circleId: state.activeCircleId,
      title,
      destination,
      startDate,
      daysCount,
      isPublicGuide: false,
      includeCodesInGuide: false,
      guideToken: '',
      days,
      checklist: [],
      logistics: [],
      expenses: [],
    };
    try {
      if (state.cfg.mode === 'cloud') {
        const res = await callCloudApi(state.cfg, 'saveTrip', { trip: newTrip });
        newTrip.id = res.id;
      }
      state.data.trips.push(newTrip);
      persistLocal();
      state.activeTripId = newTrip.id;
      state.activeDayIdx = 0;
      state.activeTripTab = 'itinerary';
      state.creatingTrip = false;
      render();
    } catch (err) {
      showBanner('error', err.message);
    }
  });

  document.querySelectorAll('[data-select-trip]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeTripId = el.dataset.selectTrip;
      state.activeDayIdx = 0;
      render();
    });
  });
  document.querySelectorAll('[data-trip-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeTripTab = el.dataset.tripTab;
      render();
    });
  });
  document.querySelectorAll('[data-day-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeDayIdx = Number(el.dataset.dayTab);
      render();
    });
  });

  const activeTrip = state.data.trips.find((t) => t.id === state.activeTripId);
  if (activeTrip) {
    document.querySelectorAll('[data-map-scope]').forEach((el) => {
      el.addEventListener('click', () => {
        state.mapScope = el.dataset.mapScope;
        render();
      });
    });
    document.querySelectorAll('[data-route-profile]').forEach((el) => {
      el.addEventListener('click', () => {
        state.routeProfile = el.dataset.routeProfile;
        render();
      });
    });
    document.getElementById('btn-copy-trip-line')?.addEventListener('click', () => {
      const appUrl = `${window.location.origin}${window.location.pathname}`;
      const guideUrl = activeTrip.isPublicGuide && activeTrip.guideToken
        ? (state.cfg.mode === 'cloud'
            ? `${appUrl}#guide=${encodeURIComponent(activeTrip.id)}&token=${encodeURIComponent(activeTrip.guideToken)}&api=${encodeURIComponent(state.cfg.scriptUrl)}`
            : `${appUrl}#guide=${encodeURIComponent(activeTrip.id)}&token=${encodeURIComponent(activeTrip.guideToken)}`)
        : '';
      const text = buildLineShareText('trip_digest', { trip: activeTrip, appUrl, guideUrl });
      void copyPlainText(text, '💬 已複製整趟行程「LINE 懶人包」！貼進群組就能讓大家一眼看懂。');
    });

    document.querySelectorAll('[data-driver-direct]').forEach((el) => {
      el.addEventListener('click', () => {
        const [dIdx, sIdx] = el.dataset.driverDirect.split(':').map(Number);
        const st = activeTrip.days?.[dIdx]?.stops?.[sIdx];
        if (!st) return;
        state.modal = { kind: 'driverCard', spec: buildDriverCardSpec(st, activeTrip.destination || '') };
        render();
      });
    });

    document.querySelectorAll('[data-driver-stop]').forEach((el) => {
      el.addEventListener('click', () => {
        const st = activeTrip.days?.[state.activeDayIdx]?.stops?.[Number(el.dataset.driverStop)];
        if (!st) return;
        state.modal = { kind: 'driverCard', spec: buildDriverCardSpec(st, activeTrip.destination || '') };
        render();
      });
    });

    document.querySelectorAll('[data-driver-log]').forEach((el) => {
      el.addEventListener('click', () => {
        const item = activeTrip.logistics?.[Number(el.dataset.driverLog)];
        if (!item) return;
        state.modal = { kind: 'driverCard', spec: buildDriverCardSpec(item, activeTrip.destination || '') };
        render();
      });
    });

    document.querySelectorAll('[data-expense-stop]').forEach((el) => {
      el.addEventListener('click', () => {
        const st = activeTrip.days?.[state.activeDayIdx]?.stops?.[Number(el.dataset.expenseStop)];
        if (!st) return;
        const catMap = { food: 'food', stay: 'stay', shopping: 'shopping', sight: 'ticket', experience: 'ticket' };
        const dayDate = addDaysIso(activeTrip.startDate, state.activeDayIdx) || new Date().toISOString().slice(0, 10);
        state.expenseDraft = {
          ...state.expenseDraft,
          title: String(st.title || '').slice(0, 80),
          category: catMap[st.category] || 'other',
          date: dayDate,
          amount: '',
        };
        state.activeTripTab = 'expenses';
        render();
        setTimeout(() => document.getElementById('exp-amount')?.focus(), 40);
      });
    });

    document.querySelectorAll('[data-rename-stop]').forEach((el) => {
      el.addEventListener('click', () => {
        const stopIdx = Number(el.dataset.renameStop);
        if (!activeTrip.days?.[state.activeDayIdx]?.stops?.[stopIdx]) return;
        state.modal = { kind: 'editStop', tripId: activeTrip.id, dayIdx: state.activeDayIdx, stopIdx };
        render();
      });
    });

    if (state.modal?.kind === 'editStop') {
      document.getElementById('form-edit-stop')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
        const st = trip?.days?.[state.modal.dayIdx]?.stops?.[state.modal.stopIdx];
        if (!trip || !st) return;
        st.title = document.getElementById('es-title')?.value.trim() || st.title;
        st.category = document.getElementById('es-cat')?.value || st.category;
        st.timeSlot = document.getElementById('es-time')?.value || st.timeSlot;
        st.address = document.getElementById('es-addr')?.value.trim() || '';
        st.notes = document.getElementById('es-notes')?.value.trim() || '';
        state.modal = null;
        await saveTripChanges(trip);
        showBanner('ok', `已更新站點「${st.title}」。`);
      });
    }

    document.getElementById('btn-edit-trip-meta')?.addEventListener('click', () => {
      state.modal = { kind: 'editTripMeta', tripId: activeTrip.id };
      render();
    });

    if (state.modal?.kind === 'editTripMeta') {
      document.getElementById('form-edit-trip-meta')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
        if (!trip) return;
        const nextTitle = document.getElementById('etm-title')?.value.trim() || trip.title;
        const nextDest = document.getElementById('etm-dest')?.value.trim() || '';
        const nextDate = document.getElementById('etm-date')?.value.trim() || '';
        const rawDays = Number(document.getElementById('etm-days')?.value) || trip.daysCount || 1;
        const targetDays = Math.max(1, Math.min(90, Math.round(rawDays)));

        trip.title = nextTitle;
        trip.destination = nextDest;
        trip.startDate = nextDate;
        if (!Array.isArray(trip.days)) trip.days = [];

        let keptNonEmpty = false;
        if (targetDays > trip.days.length) {
          for (let i = trip.days.length; i < targetDays; i += 1) {
            trip.days.push({ dayNumber: i + 1, title: `Day ${i + 1}`, stops: [] });
          }
        } else if (targetDays < trip.days.length) {
          while (trip.days.length > targetDays) {
            const last = trip.days[trip.days.length - 1];
            if ((last?.stops || []).length === 0) {
              trip.days.pop();
            } else {
              keptNonEmpty = true;
              break;
            }
          }
        }
        trip.days.forEach((d, idx) => { d.dayNumber = idx + 1; });
        trip.daysCount = Math.max(targetDays, trip.days.length);
        state.activeDayIdx = Math.min(state.activeDayIdx, Math.max(0, trip.days.length - 1));

        // Reset auto-geocode retry memory for this trip so future lookups reflect new destination
        for (const key of [...autoGeoAttempted]) {
          if (key.startsWith(`${trip.id}|`)) autoGeoAttempted.delete(key);
        }

        // Warm dynamic country/bbox cache for unlisted destinations (e.g. Morocco, Poland)
        await resolveStopGeoScope({}, { tripDestination: trip.destination, tripTitle: trip.title });
        state.modal = null;
        await saveTripChanges(trip);
        showBanner(
          'ok',
          keptNonEmpty
            ? `已更新計畫資訊（尾端部分天數已有景點，故保留共 ${trip.days.length} 天）並重新檢查座標範圍。`
            : `已更新「${trip.title}」目的地為「${trip.destination || '未指定'}」並重新檢查座標範圍。`,
        );
      });
    }

    document.querySelectorAll('[data-stash-stop]').forEach((el) => {
      el.addEventListener('click', async () => {
        const moved = stashStopToBackup(activeTrip, state.activeDayIdx, Number(el.dataset.stashStop), 'rain');
        if (!moved) return;
        await saveTripChanges(activeTrip);
        showBanner('ok', `☔ 已將「${moved.title}」移至備案口袋，隨時可一鍵換回！`);
      });
    });

    document.getElementById('btn-open-add-day-stop')?.addEventListener('click', () => {
      state.modal = { kind: 'addDayStop', tripId: activeTrip.id, dayIdx: state.activeDayIdx, target: 'day', tab: 'spots', showAll: false };
      render();
    });
    document.getElementById('btn-open-add-backup')?.addEventListener('click', () => {
      state.modal = { kind: 'addDayStop', tripId: activeTrip.id, dayIdx: state.activeDayIdx, target: 'backup', tab: 'spots', showAll: false };
      render();
    });

    if (state.modal?.kind === 'addDayStop') {
      document.querySelectorAll('[data-addstop-tab]').forEach((el) => {
        el.addEventListener('click', () => {
          state.modal.tab = el.dataset.addstopTab;
          render();
        });
      });
      document.getElementById('btn-toggle-addstop-all')?.addEventListener('click', () => {
        state.modal.showAll = !state.modal.showAll;
        render();
      });
      document.getElementById('form-add-daystop-spots')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
        if (!trip) return;
        const checkedIds = [...document.querySelectorAll('[data-addstop-pick]:checked')].map((c) => c.dataset.addstopPick);
        if (checkedIds.length === 0) {
          showBanner('error', '請先勾選至少 1 個靈感景點。');
          return;
        }
        const reason = document.getElementById('addstop-reason')?.value || 'spare';
        const picks = state.data.spots.filter((s) => checkedIds.includes(s.id));
        let addedCount = 0;
        if (state.modal.target === 'backup') {
          picks.forEach((sp) => { if (addSpotDirectlyToBackup(trip, sp, reason)) addedCount += 1; });
        } else {
          picks.forEach((sp) => { if (appendStopToTripDay(trip, state.modal.dayIdx, sp)) addedCount += 1; });
        }
        const targetLabel = state.modal.target === 'backup' ? '備案口袋' : `Day ${(trip.days[state.modal.dayIdx]?.dayNumber) || 1}`;
        state.modal = null;
        await saveTripChanges(trip);
        showBanner('ok', `已加入 ${addedCount} 個景點到${targetLabel}！`);
      });
      document.getElementById('form-add-daystop-manual')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
        if (!trip) return;
        const title = document.getElementById('ms-title')?.value.trim() || '';
        if (!title) return;
        const input = {
          title,
          category: document.getElementById('ms-cat')?.value || 'sight',
          timeSlot: document.getElementById('ms-time')?.value || '',
          address: document.getElementById('ms-addr')?.value.trim() || '',
          notes: document.getElementById('ms-notes')?.value.trim() || '',
          destination: trip.destination || '',
        };
        const reason = document.getElementById('ms-reason')?.value || 'rain';
        if (state.modal.target === 'backup') {
          addSpotDirectlyToBackup(trip, input, reason);
        } else {
          appendStopToTripDay(trip, state.modal.dayIdx, input);
        }
        const targetLabel = state.modal.target === 'backup' ? '備案口袋' : `Day ${(trip.days[state.modal.dayIdx]?.dayNumber) || 1}`;
        state.modal = null;
        await saveTripChanges(trip);
        showBanner('ok', `已將「${title}」加入${targetLabel}！`);
      });
    }

    document.querySelectorAll('[data-rm-backup]').forEach((el) => {
      el.addEventListener('click', async () => {
        activeTrip.backupStops = (activeTrip.backupStops || []).filter((b) => b.id !== el.dataset.rmBackup);
        await saveTripChanges(activeTrip);
      });
    });

    document.querySelectorAll('[data-promote-backup]').forEach((el) => {
      el.addEventListener('click', async () => {
        const added = promoteBackupToDay(activeTrip, el.dataset.promoteBackup, state.activeDayIdx);
        if (!added) return;
        await saveTripChanges(activeTrip);
        showBanner('ok', `已將「${added.title}」插入 Day ${state.activeDayIdx + 1}！`);
      });
    });

    document.querySelectorAll('[data-swap-backup]').forEach((el) => {
      el.addEventListener('change', async () => {
        const val = el.value;
        if (val === '') return;
        const swapped = swapBackupWithDayStop(activeTrip, el.dataset.swapBackup, state.activeDayIdx, Number(val));
        if (!swapped) return;
        await saveTripChanges(activeTrip);
        showBanner('ok', `🔄 已換入「${swapped.placed.title}」（保留時段 ${swapped.placed.timeSlot}），原站「${swapped.replacedBackup.title}」已放回備案口袋！`);
      });
    });

    // Date poll handlers
    document.getElementById('form-add-poll')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const startDate = document.getElementById('poll-start')?.value.trim() || '';
      const endDate = document.getElementById('poll-end')?.value.trim() || '';
      const label = document.getElementById('poll-label')?.value.trim() || '';
      if (!upsertPollOption(activeTrip, { startDate, endDate, label })) {
        showBanner('error', '請選擇有效的候選出發日期。');
        return;
      }
      await saveTripChanges(activeTrip);
    });

    document.querySelectorAll('[data-cast-poll]').forEach((el) => {
      el.addEventListener('click', async () => {
        const [optId, choice] = el.dataset.castPoll.split(':');
        const voterName = document.getElementById('poll-voter-name')?.value.trim() || state.cfg.displayName || '我';
        if (!castPollVote(activeTrip, optId, voterName, choice)) return;
        await saveTripChanges(activeTrip);
      });
    });

    document.querySelectorAll('[data-del-poll]').forEach((el) => {
      el.addEventListener('click', async () => {
        removePollOption(activeTrip, el.dataset.delPoll);
        await saveTripChanges(activeTrip);
      });
    });

    document.querySelectorAll('[data-apply-poll-date]').forEach((el) => {
      el.addEventListener('click', async () => {
        const opt = activeTrip.datePoll?.options?.find((o) => o.id === el.dataset.applyPollDate);
        if (!opt) return;
        activeTrip.startDate = opt.startDate;
        if (opt.endDate && opt.endDate >= opt.startDate) {
          const span = Math.round((Date.parse(`${opt.endDate}T00:00:00Z`) - Date.parse(`${opt.startDate}T00:00:00Z`)) / 86400000) + 1;
          if (span >= 1 && span <= 90) activeTrip.daysCount = Math.max(activeTrip.days?.length || 1, span);
        }
        await saveTripChanges(activeTrip);
        showBanner('ok', `✅ 已將出發日期正式定案為 ${opt.startDate}！`);
      });
    });

    document.getElementById('btn-copy-poll-line')?.addEventListener('click', () => {
      const appUrl = `${window.location.origin}${window.location.pathname}`;
      const text = buildLineShareText('date_poll', { trip: activeTrip, appUrl });
      void copyPlainText(text, '💬 已複製喬日期投票召集令！直接貼到 LINE 群組即可。');
    });

    // Memories tab handlers
    const readMemoriesFromDom = () => {
      const albumRaw = document.getElementById('mem-album-url')?.value.trim() || '';
      const summaryNote = document.getElementById('mem-summary')?.value.trim() || '';
      const dayHighlights = {};
      document.querySelectorAll('[data-mem-mvp]').forEach((el) => {
        const dKey = el.dataset.memMvp;
        const mvp = el.value.trim();
        const quote = document.querySelector(`[data-mem-quote="${dKey}"]`)?.value.trim() || '';
        if (mvp || quote) dayHighlights[dKey] = { mvp, quote };
      });
      return {
        sharedAlbumUrl: sanitizeHttpUrl(albumRaw),
        summaryNote,
        dayHighlights,
      };
    };

    document.getElementById('form-save-memories')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      activeTrip.memories = readMemoriesFromDom();
      await saveTripChanges(activeTrip);
      showBanner('ok', '💾 已儲存旅途回憶與每日金句！');
    });

    document.getElementById('btn-download-memory-poster')?.addEventListener('click', async () => {
      try {
        if (document.getElementById('mem-summary')) {
          activeTrip.memories = readMemoriesFromDom();
        }
        const circle = state.data.circles.find((c) => c.id === activeTrip.circleId);
        await downloadTripMemoryPoster(activeTrip, circle?.name || '旅伴圈');
        showBanner('ok', '🖼️ 已下載「旅途紀念拍立得海報 (.png)」，可直接發到 LINE 群組或 IG 限動！');
      } catch (err) {
        showBanner('error', err instanceof Error ? err.message : '紀念卡輸出失敗。');
      }
    });

    document.getElementById('btn-batch-mark-visited')?.addEventListener('click', async () => {
      const todayIso = new Date().toISOString().slice(0, 10);
      const stopSpotIds = new Set();
      (activeTrip.days || []).forEach((d) => (d.stops || []).forEach((st) => {
        if (st.spotId) stopSpotIds.add(st.spotId);
      }));
      let updatedCount = 0;
      for (const sp of state.data.spots) {
        if (sp.circleId !== activeTrip.circleId || !stopSpotIds.has(sp.id)) continue;
        const meta = parseSpotVisitMeta(sp.notes || '');
        if (meta.visited) continue;
        const nextNotes = applySpotVisitMeta(meta.cleanNotes, {
          verdict: 'visited',
          rating: meta.rating,
          visitedDate: todayIso,
        });
        const nextSpot = { ...sp, notes: nextNotes };
        if (state.cfg.mode === 'cloud' && state.isOnline) {
          try {
            await callCloudApi(state.cfg, 'updateSpot', { spotId: sp.id, spot: nextSpot });
          } catch {
            // Keep local stamp update
          }
        }
        sp.notes = nextNotes;
        updatedCount += 1;
      }
      persistLocal();
      showBanner('ok', updatedCount > 0 ? `✅ 已幫本趟 ${updatedCount} 個靈感景點蓋上「已踩點」印章！可回靈感庫補上星評與二訪推薦。` : '本趟來自靈感庫的景點都已經標記過踩點囉！');
    });

    document.getElementById('btn-rollover-backups')?.addEventListener('click', async () => {
      const cSpots = state.data.spots.filter((s) => s.circleId === activeTrip.circleId);
      const { toUpdate, toCreate } = buildRolloverUpdatesFromBackups(activeTrip, cSpots);
      let count = 0;
      for (const upd of toUpdate) {
        const nextSpot = { ...upd.spot, notes: upd.nextNotes };
        if (state.cfg.mode === 'cloud' && state.isOnline) {
          try {
            await callCloudApi(state.cfg, 'updateSpot', { spotId: upd.spot.id, spot: nextSpot });
          } catch {
            // Continue gracefully
          }
        }
        upd.spot.notes = upd.nextNotes;
        count += 1;
      }
      for (const item of toCreate) {
        const spot = {
          id: createLocalId('spt'),
          circleId: activeTrip.circleId,
          authorName: state.cfg.displayName || '我',
          authorId: getActorId(),
          ...item,
          voterIds: [getActorId()],
          voteCount: 1,
        };
        if (!isUsableSpotImageUrl(spot.imageUrl) && state.isOnline) {
          spot.imageUrl = await resolveSpotCoverImage(spot, { allowMicrolink: false, limit: 3 });
        }
        if (state.cfg.mode === 'cloud' && state.isOnline) {
          try {
            const res = await callCloudApi(state.cfg, 'addSpot', { spot });
            spot.id = res.id;
          } catch {
            // Keep local fallback
          }
        }
        state.data.spots.push(spot);
        count += 1;
      }
      activeTrip.backupStops = [];
      await saveTripChanges(activeTrip);
      showBanner('ok', `🔥 已將 ${count} 筆遺珠備案轉回靈感庫並標記為「下次優先」，為下一趟旅程留好種子！`);
    });

    document.getElementById('btn-export-ics')?.addEventListener('click', () => {
      const ics = buildTripIcs(activeTrip);
      const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(activeTrip.title || 'trip').replace(/[\\/:*?"<>|]+/g, '_')}.ics`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showBanner('ok', '已匯出 .ics 行事曆檔，可直接匯入 Google／Apple 行事曆！');
    });
    document.getElementById('btn-print-trip')?.addEventListener('click', () => {
      window.print();
    });
    document.getElementById('btn-optimize-day')?.addEventListener('click', async () => {
      const day = activeTrip.days[state.activeDayIdx];
      if (!day) return;
      day.stops = optimizeSingleDayRoute(day.stops);
      await saveTripChanges(activeTrip);
    });
    document.getElementById('btn-geocode-day')?.addEventListener('click', () => {
      const day = activeTrip.days[state.activeDayIdx];
      if (!day) return;
      (day.stops || []).forEach((st) => {
        if (st && !st.hasCoords) autoGeoAttempted.delete(getStopAutoGeoKey(activeTrip, st));
      });
      maybeAutoGeocodeActiveDay(activeTrip, day, state.activeDayIdx);
    });
    document.getElementById('btn-geocode-trip')?.addEventListener('click', () => {
      void runGeocodeTripBatch(activeTrip, 'missing');
    });
    document.getElementById('btn-regeocode-oob')?.addEventListener('click', () => {
      void runGeocodeTripBatch(activeTrip, 'oob');
    });
    document.getElementById('btn-regeocode-all')?.addEventListener('click', () => {
      void runGeocodeTripBatch(activeTrip, 'all');
    });
    document.getElementById('btn-stop-geo-batch')?.addEventListener('click', () => {
      geoRunToken += 1;
    });

    const runLocateModalSearch = async (queryText) => {
      if (!state.modal || state.modal.kind !== 'locateStop') return;
      const q = String(queryText || '').trim();
      if (!q) return;
      const modalRef = state.modal;
      modalRef.query = q;
      modalRef.loading = true;
      const locked = !modalRef.globalUnlocked;
      const scopeLabel = modalRef.scopeLabel || (modalRef.countryCodes?.join(', ').toUpperCase() || '');
      modalRef.status = locked && scopeLabel
        ? `正在「${scopeLabel}」範圍內查詢 Photon ＋ OpenStreetMap ＋ 維基百科...`
        : '正在全球範圍查詢 Photon ＋ OpenStreetMap ＋ 維基百科...';
      render();
      try {
        const trip = state.data.trips.find((t) => t.id === modalRef.tripId);
        const day = trip?.days?.[modalRef.dayIdx];
        const bias = getBiasCoordsForDay(trip, day);
        const ccList = locked ? (modalRef.countryCodes || []) : [];
        const ccStr = locked ? (modalRef.countryCode || '') : '';
        const customBbox = locked ? (modalRef.customBbox || null) : null;
        const anchor = locked ? (modalRef.anchor || null) : null;
        const enforceMaxKm = locked && Boolean(anchor && anchor.isSubRegion);
        const hits = await searchPlacesCombined(q, {
          countryCode: ccStr,
          countryCodes: ccList,
          customBbox,
          biasLat: locked ? bias.lat : null,
          biasLon: locked ? bias.lng : null,
          anchor,
          enforceMaxKm,
          limit: 6,
        });
        if (state.modal !== modalRef) return;
        modalRef.results = hits;
        if (hits.length > 0) {
          modalRef.status = locked && scopeLabel
            ? `在「${scopeLabel}」找到 ${hits.length} 筆結果，點擊即可套用座標：`
            : `找到 ${hits.length} 筆全球結果，點擊即可套用座標：`;
        } else {
          modalRef.status = locked && scopeLabel
            ? `在「${scopeLabel}」範圍內找不到符合地點；若為轉機機場或跨國站點，可點上方「🌐 切換搜全球」、改用英文名稱或直接貼 Google Maps 連結。`
            : '找不到符合的地點，可點上方其他建議關鍵字、改用英文名稱，或直接貼 Google Maps 連結。';
        }
      } catch {
        if (state.modal !== modalRef) return;
        modalRef.status = '暫時無法連線至免費地點搜尋服務，可改貼 Google Maps 連結套用座標。';
      } finally {
        if (state.modal === modalRef) {
          modalRef.loading = false;
          render();
        }
      }
    };

    document.querySelectorAll('[data-locate-stop]').forEach((el) => {
      el.addEventListener('click', async () => {
        const stopIdx = Number(el.dataset.locateStop);
        const day = activeTrip.days[state.activeDayIdx];
        const stop = day?.stops?.[stopIdx];
        if (!stop) return;
        const syncScope = resolveGeoScopeSync(stop, {
          dayTitle: day?.title || '',
          tripDestination: activeTrip.destination || '',
          tripTitle: activeTrip.title || '',
        });
        const modalRef = {
          kind: 'locateStop',
          tripId: activeTrip.id,
          dayIdx: state.activeDayIdx,
          stopIdx,
          query: stop.title || '',
          altQueries: [],
          countryCode: syncScope.countryCode,
          countryCodes: syncScope.countryCodes,
          customBbox: syncScope.customBbox,
          scopeLabel: syncScope.scopeLabel,
          anchor: syncScope.anchor,
          globalUnlocked: false,
          loading: true,
          status: '正在解析目的地範圍...',
          results: [],
        };
        state.modal = modalRef;
        render();

        const resolvedScope = await resolveStopGeoScope(stop, {
          dayTitle: day?.title || '',
          tripDestination: activeTrip.destination || '',
          tripTitle: activeTrip.title || '',
        });
        if (state.modal !== modalRef) return;
        const { queries, countryCode, countryCodes, customBbox, anchor, scopeLabel } = buildGeocodeQueries(stop, {
          tripDestination: activeTrip.destination || '',
          tripTitle: activeTrip.title || '',
          dayTitle: day?.title || '',
          contextPlace: findContextPlaceForStop(day.stops, stopIdx),
          resolvedScope,
        });
        modalRef.countryCode = countryCode;
        modalRef.countryCodes = countryCodes;
        modalRef.customBbox = customBbox;
        modalRef.anchor = anchor;
        modalRef.scopeLabel = scopeLabel;
        modalRef.altQueries = queries;
        const initialQuery = queries[0] || stop.title || '';
        modalRef.query = initialQuery;
        void runLocateModalSearch(initialQuery);
      });
    });

    if (state.modal?.kind === 'locateStop') {
      document.getElementById('locate-stop-query')?.addEventListener('input', (e) => {
        if (state.modal?.kind === 'locateStop') state.modal.query = e.target.value;
      });
      document.getElementById('btn-toggle-locate-global')?.addEventListener('click', () => {
        if (state.modal?.kind !== 'locateStop') return;
        state.modal.globalUnlocked = !state.modal.globalUnlocked;
        const q = document.getElementById('locate-stop-query')?.value || state.modal.query || '';
        if (q) {
          void runLocateModalSearch(q);
        } else {
          render();
        }
      });
      document.querySelectorAll('[data-alt-geo-query]').forEach((el) => {
        el.addEventListener('click', () => {
          const aq = el.dataset.altGeoQuery || '';
          if (aq) void runLocateModalSearch(aq);
        });
      });
      document.getElementById('form-locate-stop-search')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = document.getElementById('locate-stop-query')?.value || '';
        void runLocateModalSearch(q);
      });
      document.querySelectorAll('[data-pick-stop-geo]').forEach((el) => {
        el.addEventListener('click', async () => {
          const hit = state.modal.results?.[Number(el.dataset.pickStopGeo)];
          const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
          const stop = trip?.days?.[state.modal.dayIdx]?.stops?.[state.modal.stopIdx];
          if (!hit || !stop || !trip) return;
          stop.hasCoords = true;
          stop.lat = hit.lat;
          stop.lng = hit.lng;
          stop.address = hit.address;
          state.modal = null;
          await saveTripChanges(trip);
          showBanner('ok', `已更新「${stop.title}」的定位座標！`);
        });
      });
      document.getElementById('btn-apply-stop-map-url')?.addEventListener('click', async () => {
        const rawUrl = document.getElementById('locate-stop-map-url')?.value.trim() || '';
        const coords = extractCoordsFromMapUrl(rawUrl);
        if (!coords) {
          state.modal.status = '未能從網址解析出座標，請貼上包含 @緯度,經度 的 Google Maps 完整網址。';
          render();
          return;
        }
        const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
        const stop = trip?.days?.[state.modal.dayIdx]?.stops?.[state.modal.stopIdx];
        if (!stop || !trip) return;
        const rev = await reverseGeocodeDestination(coords.lat, coords.lng);
        stop.hasCoords = true;
        stop.lat = coords.lat;
        stop.lng = coords.lng;
        stop.address = rev?.address || `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
        state.modal = null;
        await saveTripChanges(trip);
        showBanner('ok', `已套用「${stop.title}」的 Google Maps 座標！`);
      });
      document.getElementById('btn-locate-clear')?.addEventListener('click', async () => {
        const trip = state.data.trips.find((t) => t.id === state.modal.tripId);
        const stop = trip?.days?.[state.modal.dayIdx]?.stops?.[state.modal.stopIdx];
        if (!stop || !trip) return;
        stop.hasCoords = false;
        stop.lat = 0;
        stop.lng = 0;
        stop.address = '';
        autoGeoAttempted.add(getStopAutoGeoKey(trip, stop));
        state.modal = null;
        await saveTripChanges(trip);
      });
    }

    document.querySelectorAll('[data-lock-stop]').forEach((el) => {
      el.addEventListener('click', async () => {
        const stop = activeTrip.days[state.activeDayIdx]?.stops[Number(el.dataset.lockStop)];
        if (!stop) return;
        stop.locked = !stop.locked;
        await saveTripChanges(activeTrip);
      });
    });
    document.querySelectorAll('[data-jump-stop]').forEach((el) => {
      el.addEventListener('change', async () => {
        const fromIdx = Number(el.dataset.jumpStop);
        const toIdx = Number(el.value);
        const day = activeTrip.days[state.activeDayIdx];
        if (!day || fromIdx === toIdx) return;
        day.stops = moveStopToIndex(day.stops, fromIdx, toIdx);
        await saveTripChanges(activeTrip);
      });
    });
    document.querySelectorAll('[data-move-stop]').forEach((el) => {
      el.addEventListener('click', async () => {
        const [idx, dir] = el.dataset.moveStop.split(':').map(Number);
        const day = activeTrip.days[state.activeDayIdx];
        if (!day) return;
        day.stops = moveStopToIndex(day.stops, idx, idx + dir);
        await saveTripChanges(activeTrip);
      });
    });
    let dragFromIdx = null;
    document.querySelectorAll('[data-drag-stop]').forEach((row) => {
      row.addEventListener('dragstart', (e) => {
        dragFromIdx = Number(row.dataset.dragStop);
        row.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(dragFromIdx));
        }
      });
      row.addEventListener('dragover', (e) => {
        if (dragFromIdx === null || Number(row.dataset.dragStop) === dragFromIdx) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        row.classList.add('drag-over');
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('drag-over');
      });
      row.addEventListener('drop', async (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        const targetIdx = Number(row.dataset.dragStop);
        const fromIdx = dragFromIdx !== null
          ? dragFromIdx
          : Number(e.dataTransfer?.getData('text/plain'));
        dragFromIdx = null;
        const day = activeTrip.days[state.activeDayIdx];
        if (!day || !Number.isFinite(fromIdx) || fromIdx === targetIdx) return;
        day.stops = moveStopToIndex(day.stops, fromIdx, targetIdx);
        await saveTripChanges(activeTrip);
      });
      row.addEventListener('dragend', () => {
        dragFromIdx = null;
        document.querySelectorAll('[data-drag-stop]').forEach((r) => {
          r.classList.remove('is-dragging', 'drag-over');
        });
      });
    });
    document.querySelectorAll('[data-rm-stop]').forEach((el) => {
      el.addEventListener('click', async () => {
        const day = activeTrip.days[state.activeDayIdx];
        day.stops.splice(Number(el.dataset.rmStop), 1);
        await saveTripChanges(activeTrip);
      });
    });
    document.querySelectorAll('[data-stop-time]').forEach((el) => {
      el.addEventListener('change', async () => {
        const stop = activeTrip.days[state.activeDayIdx]?.stops[Number(el.dataset.stopTime)];
        if (stop) {
          stop.timeSlot = el.value;
          await saveTripChanges(activeTrip);
        }
      });
    });
    document.querySelectorAll('[data-stop-note]').forEach((el) => {
      el.addEventListener('change', async () => {
        const stop = activeTrip.days[state.activeDayIdx]?.stops[Number(el.dataset.stopNote)];
        if (stop) {
          stop.transportNote = el.value;
          await saveTripChanges(activeTrip);
        }
      });
    });
    document.querySelectorAll('[data-stop-day]').forEach((el) => {
      el.addEventListener('change', async () => {
        const fromDay = activeTrip.days[state.activeDayIdx];
        const toDay = activeTrip.days[Number(el.value)];
        const [moved] = fromDay.stops.splice(Number(el.dataset.stopDay), 1);
        if (moved && toDay) toDay.stops.push(moved);
        await saveTripChanges(activeTrip);
      });
    });

    // Public guide controls
    document.getElementById('toggle-guide')?.addEventListener('change', async (e) => {
      const enable = e.target.checked;
      try {
        if (state.cfg.mode === 'cloud') {
          const res = await callCloudApi(state.cfg, 'togglePublicGuide', {
            tripId: activeTrip.id,
            enable,
            includeCodesInGuide: Boolean(activeTrip.includeCodesInGuide),
          });
          activeTrip.isPublicGuide = enable;
          activeTrip.guideToken = res.guideToken || '';
        } else {
          activeTrip.isPublicGuide = enable;
          activeTrip.guideToken = enable ? createLocalId('gt') : '';
          persistLocal();
        }
        render();
      } catch (err) {
        showBanner('error', err.message);
      }
    });
    document.getElementById('toggle-guide-codes')?.addEventListener('change', async (e) => {
      activeTrip.includeCodesInGuide = e.target.checked;
      if (state.cfg.mode === 'cloud') {
        const res = await callCloudApi(state.cfg, 'togglePublicGuide', {
          tripId: activeTrip.id,
          enable: true,
          includeCodesInGuide: e.target.checked,
        });
        activeTrip.guideToken = res.guideToken || activeTrip.guideToken;
      } else {
        persistLocal();
      }
      render();
    });
    document.getElementById('btn-copy-guide-link')?.addEventListener('click', async () => {
      const base = `${window.location.origin}${window.location.pathname}`;
      const url = state.cfg.mode === 'cloud'
        ? `${base}#guide=${encodeURIComponent(activeTrip.id)}&token=${encodeURIComponent(activeTrip.guideToken || '')}&api=${encodeURIComponent(state.cfg.scriptUrl)}`
        : `${base}#guide=${encodeURIComponent(activeTrip.id)}`;
      try {
        await navigator.clipboard.writeText(url);
        showBanner('ok', '已複製長輩免登入唯讀手冊連結！');
      } catch {
        showBanner('ok', url);
      }
    });
    document.getElementById('btn-del-trip')?.addEventListener('click', async () => {
      if (state.cfg.mode === 'cloud') await callCloudApi(state.cfg, 'deleteTrip', { tripId: activeTrip.id });
      state.data.trips = state.data.trips.filter((t) => t.id !== activeTrip.id);
      persistLocal();
      ensureSelections();
      render();
    });

    // Checklist bindings
    document.getElementById('btn-chk-tpl')?.addEventListener('click', async () => {
      const existing = new Set((activeTrip.checklist || []).map((c) => c.title));
      const add = STARTER_CHECKLIST.filter((s) => !existing.has(s.title)).map((s) => ({ ...s, id: createLocalId('chk') }));
      activeTrip.checklist = [...(activeTrip.checklist || []), ...add];
      await saveTripChanges(activeTrip);
    });
    document.getElementById('form-add-chk')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = document.getElementById('chk-title').value.trim();
      if (!title) return;
      activeTrip.checklist = [
        ...(activeTrip.checklist || []),
        {
          id: createLocalId('chk'),
          title,
          category: document.getElementById('chk-cat').value,
          assignee: document.getElementById('chk-assignee').value.trim() || '每人',
          done: false,
        },
      ];
      await saveTripChanges(activeTrip);
    });
    document.querySelectorAll('[data-toggle-chk]').forEach((el) => {
      el.addEventListener('change', async () => {
        const item = activeTrip.checklist.find((i) => i.id === el.dataset.toggleChk);
        if (item) item.done = el.checked;
        await saveTripChanges(activeTrip);
      });
    });
    document.querySelectorAll('[data-del-chk]').forEach((el) => {
      el.addEventListener('click', async () => {
        activeTrip.checklist = activeTrip.checklist.filter((i) => i.id !== el.dataset.delChk);
        await saveTripChanges(activeTrip);
      });
    });

    // Logistics bindings
    document.getElementById('form-add-log')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = document.getElementById('log-title').value.trim();
      if (!title) return;
      activeTrip.logistics = [
        ...(activeTrip.logistics || []),
        {
          id: createLocalId('log'),
          kind: document.getElementById('log-kind').value,
          title,
          dateTimeLabel: document.getElementById('log-time').value.trim(),
          confirmationCode: document.getElementById('log-code').value.trim(),
          address: document.getElementById('log-addr').value.trim(),
          notes: document.getElementById('log-notes').value.trim(),
        },
      ];
      await saveTripChanges(activeTrip);
    });
    document.querySelectorAll('[data-del-log]').forEach((el) => {
      el.addEventListener('click', async () => {
        activeTrip.logistics = activeTrip.logistics.filter((l) => l.id !== el.dataset.delLog);
        await saveTripChanges(activeTrip);
      });
    });
    document.querySelectorAll('[data-copy-text]').forEach((el) => {
      el.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(el.dataset.copyText);
          showBanner('ok', '已複製訂位代號！');
        } catch {
          // Ignore
        }
      });
    });

    // Expenses bindings
    const syncExpDraftFromDom = () => {
      const titleEl = document.getElementById('exp-title');
      if (!titleEl) return;
      state.expenseDraft.title = titleEl.value;
      state.expenseDraft.category = document.getElementById('exp-cat')?.value || 'food';
      state.expenseDraft.amount = document.getElementById('exp-amount')?.value || '';
      state.expenseDraft.currency = document.getElementById('exp-currency')?.value || 'TWD';
      state.expenseDraft.rateToBase = document.getElementById('exp-rate')?.value || '1';
      state.expenseDraft.payer = document.getElementById('exp-payer')?.value || '';
      state.expenseDraft.splitMode = document.getElementById('exp-split-mode')?.value || 'equal';
      state.expenseDraft.splitInput = document.getElementById('exp-split-input')?.value || '';
      state.expenseDraft.date = document.getElementById('exp-date')?.value || '';
      state.expenseDraft.notes = document.getElementById('exp-notes')?.value || '';
    };

    document.getElementById('exp-currency')?.addEventListener('change', async (e) => {
      syncExpDraftFromDom();
      const code = e.target.value;
      state.expenseDraft.currency = code;
      if (code === 'TWD') {
        state.expenseDraft.rateToBase = '1';
        state.expenseDraft.fxStatus = '';
        render();
        return;
      }
      state.expenseDraft.fxStatus = `正在查詢 ${code} 即時匯率...`;
      render();
      try {
        const res = await fetchLiveRateToTwd(code);
        state.expenseDraft.rateToBase = String(res.rate);
        state.expenseDraft.fxStatus = `已套用即時匯率：1 ${code} ≈ ${res.rate} TWD`;
      } catch (err) {
        state.expenseDraft.fxStatus = err instanceof Error ? err.message : '匯率查詢失敗，請手動輸入。';
      }
      render();
    });

    document.getElementById('exp-split-mode')?.addEventListener('change', (e) => {
      syncExpDraftFromDom();
      state.expenseDraft.splitMode = e.target.value;
      state.expenseDraft.splitInput = '';
      render();
    });

    document.getElementById('btn-fetch-fx')?.addEventListener('click', async () => {
      syncExpDraftFromDom();
      const code = state.expenseDraft.currency || 'TWD';
      state.expenseDraft.fxStatus = `正在查詢 ${code} 即時匯率...`;
      render();
      try {
        const res = await fetchLiveRateToTwd(code);
        state.expenseDraft.rateToBase = String(res.rate);
        state.expenseDraft.fxStatus = code === 'TWD'
          ? '基準幣別為新台幣，匯率固定為 1。'
          : `已更新即時匯率：1 ${code} ≈ ${res.rate} TWD`;
      } catch (err) {
        state.expenseDraft.fxStatus = err instanceof Error ? err.message : '匯率查詢失敗，請手動輸入。';
      }
      render();
    });

    document.getElementById('form-add-exp')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncExpDraftFromDom();
      const title = state.expenseDraft.title.trim();
      const amount = Number(state.expenseDraft.amount);
      const currency = String(state.expenseDraft.currency || 'TWD').toUpperCase();
      const rateToBase = currency === 'TWD' ? 1 : Number(state.expenseDraft.rateToBase);
      const payer = state.expenseDraft.payer.trim() || state.cfg.displayName || '我';
      const splitMode = state.expenseDraft.splitMode === 'custom' ? 'custom' : 'equal';
      if (!title || !Number.isFinite(amount) || amount <= 0) {
        showBanner('error', '請輸入有效的消費項目與大於 0 的金額。');
        return;
      }
      if (!Number.isFinite(rateToBase) || rateToBase <= 0) {
        showBanner('error', '請輸入大於 0 的匯率（折合台幣）。');
        return;
      }

      let participants = [payer];
      let customShares = null;
      if (splitMode === 'custom') {
        const parsed = parseCustomShares(state.expenseDraft.splitInput);
        if (!parsed.ok) {
          showBanner('error', parsed.error);
          return;
        }
        customShares = parsed.shares;
        participants = Object.keys(customShares);
      } else {
        const parsedList = parseParticipantsList(state.expenseDraft.splitInput);
        participants = parsedList.length > 0 ? parsedList : [payer];
      }

      const newExp = {
        id: createLocalId('exp'),
        title,
        category: state.expenseDraft.category || 'food',
        amount,
        currency,
        rateToBase,
        payer,
        splitMode,
        participants,
        customShares,
        date: state.expenseDraft.date || new Date().toISOString().slice(0, 10),
        notes: state.expenseDraft.notes.trim(),
      };
      activeTrip.expenses = [...(Array.isArray(activeTrip.expenses) ? activeTrip.expenses : []), newExp];
      state.expenseDraft = {
        ...state.expenseDraft,
        title: '',
        amount: '',
        notes: '',
        fxStatus: '',
      };
      try {
        await saveTripChanges(activeTrip);
      } catch (err) {
        activeTrip.expenses = activeTrip.expenses.filter((x) => x.id !== newExp.id);
        showBanner('error', err instanceof Error ? err.message : '儲存分帳失敗。');
      }
    });

    document.querySelectorAll('[data-del-exp]').forEach((el) => {
      el.addEventListener('click', async () => {
        const prev = Array.isArray(activeTrip.expenses) ? activeTrip.expenses : [];
        activeTrip.expenses = prev.filter((x) => x.id !== el.dataset.delExp);
        try {
          await saveTripChanges(activeTrip);
        } catch (err) {
          activeTrip.expenses = prev;
          showBanner('error', err instanceof Error ? err.message : '刪除分帳失敗。');
        }
      });
    });

    document.getElementById('btn-export-exp-csv')?.addEventListener('click', () => {
      const expenses = Array.isArray(activeTrip.expenses) ? activeTrip.expenses : [];
      if (expenses.length === 0) return;
      const summary = calculateExpenseSummary(expenses);
      const csv = buildExpensesCsv(activeTrip.title, expenses, summary);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(activeTrip.title || 'trip').replace(/[\\/:*?"<>|]+/g, '_')}_分帳明細.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showBanner('ok', '已匯出防公式注入 CSV 分帳明細！');
    });

    document.getElementById('btn-copy-settlement')?.addEventListener('click', async () => {
      const expenses = Array.isArray(activeTrip.expenses) ? activeTrip.expenses : [];
      const summary = calculateExpenseSummary(expenses);
      const lines = [
        `【${activeTrip.title}】分帳結清明細`,
        `全團總花費：NT$ ${summary.totalBase.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}`,
        '',
        '最簡結清轉帳建議：',
        ...(summary.transfers.length === 0
          ? ['帳務已打平，無須轉帳。']
          : summary.transfers.map((tr) => `- ${tr.from} ➔ 轉給 ${tr.to}：NT$ ${tr.amount.toLocaleString('zh-TW', { maximumFractionDigits: 2 })}`)),
      ];
      const text = lines.join('\n');
      try {
        await navigator.clipboard.writeText(text);
        showBanner('ok', '已複製結清明細，可直接貼到 LINE 群組！');
      } catch {
        showBanner('ok', text);
      }
    });
  }

  // Modal bindings
  document.getElementById('btn-close-modal')?.addEventListener('click', () => {
    state.modal = null;
    render();
  });
  document.getElementById('btn-cancel-modal')?.addEventListener('click', () => {
    state.modal = null;
    render();
  });
  document.getElementById('btn-settings-to-help')?.addEventListener('click', () => {
    state.modal = { kind: 'help', tab: 'cloud' };
    render();
  });
  document.getElementById('btn-help-to-settings')?.addEventListener('click', () => {
    state.modal = { kind: 'settings' };
    render();
  });
  document.querySelectorAll('[data-help-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.modal = { kind: 'help', tab: el.dataset.helpTab };
      render();
    });
  });

  document.querySelectorAll('[data-spot-mode]').forEach((el) => {
    el.addEventListener('click', () => {
      state.placeDraft.mode = el.dataset.spotMode;
      render();
    });
  });

  const syncPlaceDraftFromDom = () => {
    const titleEl = document.getElementById('draft-title');
    const destEl = document.getElementById('draft-dest');
    const catEl = document.getElementById('draft-cat');
    const notesEl = document.getElementById('draft-notes');
    const urlEl = document.getElementById('draft-url');
    const imgEl = document.getElementById('draft-image-url');
    if (titleEl) state.placeDraft.title = titleEl.value;
    if (destEl) state.placeDraft.destination = destEl.value;
    if (catEl) state.placeDraft.category = catEl.value;
    if (notesEl) state.placeDraft.notes = notesEl.value;
    if (urlEl) state.placeDraft.sourceUrl = urlEl.value.trim();
    if (imgEl) state.placeDraft.imageUrl = imgEl.value.trim();
  };

  document.getElementById('btn-parse-url')?.addEventListener('click', async () => {
    const raw = document.getElementById('draft-url').value.trim();
    const { url: safe, textWithoutUrl } = extractUrlAndNote(raw);
    if (!safe) return showBanner('error', '請輸入有效的 http:// 或 https:// 網址。');
    state.placeDraft.sourceUrl = safe;
    state.placeDraft.preferIllustration = false;
    let coords = extractCoordsFromMapUrl(safe);
    let finalUrl = safe;
    if (state.cfg.mode === 'cloud') {
      try {
        const res = await callCloudApi(state.cfg, 'unfurlUrl', { url: safe });
        if (res.meta?.title) state.placeDraft.title = res.meta.title;
        if (res.meta?.summary) state.placeDraft.summary = res.meta.summary;
        if (res.meta?.imageUrl && isUsableSpotImageUrl(res.meta.imageUrl)) {
          state.placeDraft.imageUrl = res.meta.imageUrl;
        }
        if (res.meta?.finalUrl) finalUrl = res.meta.finalUrl;
        if (!coords && res.meta?.finalUrl) {
          coords = extractCoordsFromMapUrl(res.meta.finalUrl);
        }
      } catch {
        // Fallback to manual title
      }
    }
    let reverseGeo = null;
    if (coords) {
      reverseGeo = await reverseGeocodeDestination(coords.lat, coords.lng);
      state.placeDraft.hasCoords = true;
      state.placeDraft.lat = coords.lat;
      state.placeDraft.lng = coords.lng;
      state.placeDraft.address = reverseGeo?.address || `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
    }
    const combinedText = `${state.placeDraft.title}\n${state.placeDraft.summary}\n${textWithoutUrl}\n${reverseGeo?.address || ''}`;
    if (!state.placeDraft.destination) {
      const detected = (reverseGeo?.destination && reverseGeo.destination !== '待分類地區')
        ? reverseGeo.destination
        : detectDestination(combinedText, finalUrl);
      if (detected && detected !== '待分類地區') {
        state.placeDraft.destination = detected;
      }
    }
    state.placeDraft.category = classifyCategory(combinedText, finalUrl);
    if (!isUsableSpotImageUrl(state.placeDraft.imageUrl) && state.isOnline) {
      state.placeDraft.imageUrl = await resolveSpotCoverImage(state.placeDraft);
      state.placeDraft.imageStatus = state.placeDraft.imageUrl ? '已自動依主題與網址內容配圖。' : '暫未找到適合實景照，將先套用主題插畫封面。';
    }
    render();
  });

  const runSpotPlaceSearch = async () => {
    const qInput = document.getElementById('draft-osm-query');
    const q = (qInput ? qInput.value : state.placeDraft.osmQuery || '').trim();
    const destInput = document.getElementById('draft-dest');
    if (destInput) state.placeDraft.destination = destInput.value.trim();
    state.placeDraft.osmQuery = q;
    if (!q) return;

    const effDest = String(state.placeDraft.destination || (state.filterDest !== 'all' ? state.filterDest : '')).trim();
    const locked = !state.placeDraft.globalSearch && Boolean(effDest);
    state.placeDraft.searchStatus = locked
      ? `正在「${effDest}」範圍內搜尋 Photon ＋ OpenStreetMap ＋ 維基百科...`
      : '正在全球範圍搜尋 Photon ＋ OpenStreetMap ＋ 維基百科...';
    render();
    try {
      const scope = locked
        ? await resolveStopGeoScope({ destination: effDest })
        : { scopeLabel: '', countryCode: '', countryCodes: [], customBbox: null, anchor: null, isSubRegion: false };
      const enforceMaxKm = locked && Boolean(scope.anchor && scope.anchor.isSubRegion);
      const list = await searchPlacesCombined(q, {
        countryCode: locked ? scope.countryCode : '',
        countryCodes: locked ? scope.countryCodes : [],
        customBbox: locked ? scope.customBbox : null,
        anchor: locked ? scope.anchor : null,
        biasLat: locked ? (scope.anchor?.lat ?? null) : null,
        biasLon: locked ? (scope.anchor?.lng ?? null) : null,
        enforceMaxKm,
        limit: 6,
      });
      state.placeResults = Array.isArray(list) ? list : [];
      if (state.placeResults.length > 0) {
        state.placeDraft.searchStatus = locked
          ? `在「${scope.scopeLabel || effDest}」找到 ${state.placeResults.length} 筆結果，點擊即可套用：`
          : `找到 ${state.placeResults.length} 筆全球結果，點擊即可套用：`;
      } else {
        state.placeDraft.searchStatus = locked
          ? `在「${scope.scopeLabel || effDest}」範圍內找不到符合地點；若想找國外或其他縣市，可點「🌐 切換搜全球」或改寫目的地。`
          : '找不到符合的地點，請嘗試其他關鍵字。';
      }
      render();
    } catch {
      state.placeDraft.searchStatus = '無法連線至免費地點搜尋服務，可改貼 Google Maps 連結取得座標。';
      render();
    }
  };

  document.getElementById('draft-dest')?.addEventListener('input', (e) => {
    state.placeDraft.destination = e.target.value;
  });
  document.getElementById('draft-osm-query')?.addEventListener('input', (e) => {
    state.placeDraft.osmQuery = e.target.value;
  });
  document.getElementById('draft-osm-query')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void runSpotPlaceSearch();
    }
  });
  document.getElementById('btn-toggle-spot-global')?.addEventListener('click', () => {
    state.placeDraft.globalSearch = !state.placeDraft.globalSearch;
    if ((state.placeDraft.osmQuery || '').trim()) {
      void runSpotPlaceSearch();
    } else {
      render();
    }
  });
  document.getElementById('btn-osm-search')?.addEventListener('click', () => {
    void runSpotPlaceSearch();
  });

  document.querySelectorAll('[data-pick-osm]').forEach((el) => {
    el.addEventListener('click', () => {
      const r = state.placeResults[Number(el.dataset.pickOsm)];
      if (!r) return;
      const addrText = String(r.address || r.display_name || '').slice(0, 200);
      state.placeDraft.title = String(r.name || addrText || '').split(',')[0].slice(0, 120);
      state.placeDraft.address = addrText;
      state.placeDraft.hasCoords = true;
      state.placeDraft.lat = Number(r.lat);
      state.placeDraft.lng = Number(r.lng ?? r.lon);
      if (!state.placeDraft.destination && state.filterDest && state.filterDest !== 'all') {
        state.placeDraft.destination = state.filterDest;
      }
      state.placeDraft.searchStatus = '';
      state.placeDraft.preferIllustration = false;
      state.placeDraft.imageCandidates = [];
      state.placeDraft.imageCursor = -1;
      state.placeResults = [];
      const shouldFetchCover = !isUsableSpotImageUrl(state.placeDraft.imageUrl) && state.isOnline;
      if (shouldFetchCover) {
        state.placeDraft.imageLoading = true;
        state.placeDraft.imageStatus = '正在依地點自動抓取封面圖...';
      }
      render();
      if (shouldFetchCover) {
        const draftRef = state.placeDraft;
        const targetSig = `${draftRef.title}|${draftRef.destination}`;
        void resolveSpotCoverImage(draftRef, { allowMicrolink: false, limit: 4 }).then((imgUrl) => {
          if (state.modal?.kind !== 'addSpot' || `${state.placeDraft.title}|${state.placeDraft.destination}` !== targetSig) return;
          state.placeDraft.imageLoading = false;
          if (imgUrl && !isUsableSpotImageUrl(state.placeDraft.imageUrl)) {
            state.placeDraft.imageUrl = imgUrl;
            state.placeDraft.imageStatus = '已自動抓到地點配圖（不喜歡可點「換一張圖」）。';
          } else if (!imgUrl) {
            state.placeDraft.imageStatus = '暫未找到實景照，已先套用專屬主題插畫封面。';
          }
          render();
        });
      }
    });
  });

  document.getElementById('draft-image-url')?.addEventListener('input', (e) => {
    state.placeDraft.imageUrl = e.target.value.trim();
    state.placeDraft.preferIllustration = false;
  });

  document.getElementById('btn-use-illustration-cover')?.addEventListener('click', () => {
    syncPlaceDraftFromDom();
    state.placeDraft.imageUrl = '';
    state.placeDraft.preferIllustration = true;
    state.placeDraft.imageStatus = '已切換為專屬主題插畫封面。';
    render();
  });

  document.getElementById('btn-cycle-spot-image')?.addEventListener('click', async () => {
    syncPlaceDraftFromDom();
    const d = state.placeDraft;
    if (d.imageLoading) return;
    if (!state.isOnline) {
      d.imageStatus = '目前處於離線狀態，已套用專屬主題插畫封面。';
      render();
      return;
    }
    const sig = `${d.title}|${d.destination}|${d.category}|${d.notes}|${d.sourceUrl}`.trim().toLowerCase();
    d.preferIllustration = false;
    if (d.imageCandidates.length > 0 && d.imageQuerySig === sig) {
      const nextCursor = (d.imageCursor + 1) % d.imageCandidates.length;
      d.imageCursor = nextCursor;
      d.imageUrl = d.imageCandidates[nextCursor];
      d.imageStatus = `第 ${nextCursor + 1} / ${d.imageCandidates.length} 張候選配圖（點擊可繼續切換）。`;
      render();
      return;
    }
    d.imageLoading = true;
    d.imageStatus = '正在依主題與內容搜尋候選照片...';
    render();
    try {
      const cands = await findSpotImageCandidates({ ...d, imageUrl: '' }, { limit: 8 });
      if (state.modal?.kind !== 'addSpot') return;
      d.imageLoading = false;
      d.imageQuerySig = sig;
      d.imageCandidates = cands;
      if (cands.length === 0) {
        d.imageCursor = -1;
        d.imageStatus = '暫未找到適合的實拍照，將先使用專屬主題插畫封面（也可手動貼圖片網址）。';
      } else {
        const curIdx = cands.indexOf(d.imageUrl);
        const nextIdx = curIdx >= 0 ? (curIdx + 1) % cands.length : 0;
        d.imageCursor = nextIdx;
        d.imageUrl = cands[nextIdx];
        d.imageStatus = cands.length > 1
          ? `找到 ${cands.length} 張候選照片（目前第 ${nextIdx + 1} 張，可再點一次換圖）。`
          : '已抓到 1 張最符合主題的照片！';
      }
      render();
    } catch {
      if (state.modal?.kind !== 'addSpot') return;
      d.imageLoading = false;
      d.imageStatus = '目前無法連線抓圖，已套用專屬主題插畫封面。';
      render();
    }
  });

  document.getElementById('btn-clear-coords')?.addEventListener('click', () => {
    state.placeDraft.hasCoords = false;
    state.placeDraft.lat = 0;
    state.placeDraft.lng = 0;
    state.placeDraft.address = '';
    render();
  });

  document.getElementById('form-add-spot')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = state.placeDraft;
    const editingId = state.modal?.editingSpotId || '';
    const title = document.getElementById('draft-title').value.trim();
    const destination = document.getElementById('draft-dest').value.trim() || '未分類地區';
    const category = document.getElementById('draft-cat').value;
    const sourceUrl = sanitizeHttpUrl(d.sourceUrl);
    const manualImgRaw = document.getElementById('draft-image-url')?.value.trim() || d.imageUrl || '';
    let imageUrl = isUsableSpotImageUrl(manualImgRaw) ? sanitizeHttpUrl(manualImgRaw) : '';
    const summary = d.summary || '';
    const rawNotes = document.getElementById('draft-notes').value.trim();
    const notes = editingId && d.visitMeta
      ? applySpotVisitMeta(rawNotes, d.visitMeta)
      : rawNotes;
    const address = d.address || '';
    const hasCoords = Boolean(d.hasCoords);
    const lat = hasCoords ? Number(d.lat) : 0;
    const lng = hasCoords ? Number(d.lng) : 0;

    if (!imageUrl && !d.preferIllustration && state.isOnline) {
      imageUrl = await resolveSpotCoverImage({
        title,
        destination,
        category,
        sourceUrl,
        summary,
        notes: rawNotes,
        address,
        hasCoords,
        lat,
        lng,
      });
    }

    if (editingId) {
      const target = state.data.spots.find((s) => s.id === editingId);
      if (!target) return;
      const updated = {
        ...target,
        title,
        destination,
        category,
        sourceUrl,
        imageUrl,
        summary,
        notes,
        address,
        hasCoords,
        lat,
        lng,
      };
      try {
        if (state.cfg.mode === 'cloud') {
          await callCloudApi(state.cfg, 'updateSpot', { spotId: editingId, spot: updated });
        }
        Object.assign(target, updated);
        const { changedTrips } = reconcileTripsWithSpots(state.data.trips, state.data.spots);
        await syncReconciledTrips(changedTrips);
        persistLocal();
        state.modal = null;
        const syncNote = changedTrips.length > 0
          ? `（已同步更新 ${changedTrips.length} 趟出遊計畫中的座標與地點資訊）`
          : '';
        showBanner('ok', `已更新靈感「${title}」${syncNote}。`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '更新靈感失敗。';
        state.modal = null;
        if (msg.includes('updateSpot') || msg.includes('不支援的操作指令')) {
          showBanner('error', '您目前的 Apps Script 尚未更新至 v2，暫不支援編輯靈感。請將最新 Code.gs 貼回 Apps Script，點「部署 ➔ 管理部署作業 ➔ 鉛筆編輯 ➔ 版本選新版本 ➔ 部署」（網址不會變）即可使用！');
        } else {
          showBanner('error', msg);
        }
      }
      return;
    }

    const spot = {
      id: createLocalId('spt'),
      circleId: state.activeCircleId,
      authorName: state.cfg.displayName || '我',
      authorId: getActorId(),
      title,
      destination,
      category,
      sourceUrl,
      imageUrl,
      summary,
      notes,
      address,
      hasCoords,
      lat,
      lng,
      voterIds: [getActorId()],
      voteCount: 1,
    };
    try {
      if (state.cfg.mode === 'cloud') {
        const res = await callCloudApi(state.cfg, 'addSpot', { spot });
        spot.id = res.id;
      }
      state.data.spots.push(spot);
      persistLocal();
      state.modal = null;
      render();
    } catch (err) {
      showBanner('error', err.message);
    }
  });

  document.getElementById('form-add-circle')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const circle = {
      id: createLocalId('cir'),
      name: document.getElementById('circle-name').value.trim(),
      emoji: document.getElementById('circle-emoji').value.trim() || '🧭',
      description: document.getElementById('circle-desc').value.trim(),
      allowedEmailsCsv: '',
    };
    try {
      if (state.cfg.mode === 'cloud') {
        const res = await callCloudApi(state.cfg, 'createCircle', circle);
        circle.id = res.id;
      }
      state.data.circles.push(circle);
      persistLocal();
      state.activeCircleId = circle.id;
      state.modal = null;
      render();
    } catch (err) {
      showBanner('error', err.message);
    }
  });

  document.getElementById('form-edit-circle')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const circle = state.data.circles.find((c) => c.id === state.modal?.circleId);
    if (!circle) return;
    const name = document.getElementById('edit-circle-name').value.trim();
    const emoji = document.getElementById('edit-circle-emoji').value.trim() || '🧭';
    const description = document.getElementById('edit-circle-desc').value.trim();
    if (!name) return;
    try {
      if (state.cfg.mode === 'cloud') {
        await callCloudApi(state.cfg, 'updateCircle', {
          circleId: circle.id,
          name,
          emoji,
          description,
        });
      }
      circle.name = name;
      circle.emoji = emoji;
      circle.description = description;
      persistLocal();
      state.modal = null;
      showBanner('ok', `已更新旅遊圈「${name}」。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新旅遊圈失敗。';
      state.modal = null;
      if (msg.includes('updateCircle') || msg.includes('不支援的操作指令')) {
        showBanner('error', '您目前的 Apps Script 尚未更新至最新版，暫不支援修改圈子。請將最新 Code.gs 貼回 Apps Script，點「部署 ➔ 管理部署作業 ➔ 鉛筆編輯 ➔ 版本選新版本 ➔ 部署」（網址不會變）即可使用！');
      } else {
        showBanner('error', msg);
      }
    }
  });

  document.getElementById('btn-confirm-del-circle')?.addEventListener('click', async () => {
    const circle = state.data.circles.find((c) => c.id === state.modal?.circleId);
    if (!circle) return;
    try {
      if (state.cfg.mode === 'cloud') {
        await callCloudApi(state.cfg, 'deleteCircle', { circleId: circle.id });
      }
      state.data.circles = state.data.circles.filter((c) => c.id !== circle.id);
      state.data.spots = state.data.spots.filter((s) => s.circleId !== circle.id);
      state.data.comments = state.data.comments.filter((c) => c.circleId !== circle.id);
      state.data.trips = state.data.trips.filter((t) => t.circleId !== circle.id);
      persistLocal();
      ensureSelections();
      state.modal = null;
      showBanner('ok', `已刪除旅遊圈「${circle.name}」。`);
    } catch (err) {
      state.modal = null;
      showBanner('error', err instanceof Error ? err.message : '刪除旅遊圈失敗。');
    }
  });

  document.getElementById('form-add-cmt')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = document.getElementById('cmt-text').value.trim();
    if (!text) return;
    const cmt = {
      id: createLocalId('cmt'),
      spotId: state.modal.spotId,
      circleId: state.activeCircleId,
      authorId: getActorId(),
      authorName: state.cfg.displayName || '我',
      text,
      createdAt: new Date().toISOString(),
    };
    try {
      if (state.cfg.mode === 'cloud') {
        const res = await callCloudApi(state.cfg, 'addComment', cmt);
        cmt.id = res.id;
      }
      state.data.comments.push(cmt);
      persistLocal();
      render();
    } catch (err) {
      showBanner('error', err.message);
    }
  });

  document.querySelectorAll('[data-del-cmt]').forEach((el) => {
    el.addEventListener('click', async () => {
      const commentId = el.dataset.delCmt;
      try {
        if (state.cfg.mode === 'cloud') await callCloudApi(state.cfg, 'deleteComment', { commentId });
        state.data.comments = state.data.comments.filter((c) => c.id !== commentId);
        persistLocal();
        render();
      } catch (err) {
        showBanner('error', err.message);
      }
    });
  });

  document.getElementById('form-settings')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    state.cfg.mode = document.getElementById('cfg-mode').value;
    state.cfg.displayName = document.getElementById('cfg-name').value.trim() || '我';
    state.cfg.scriptUrl = document.getElementById('cfg-url').value.trim();
    state.cfg.passcode = document.getElementById('cfg-passcode').value;
    saveConfig(state.cfg);
    state.modal = null;
    state.banner = null;
    if (state.route.kind === 'connect') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      state.route = { kind: 'home' };
    }
    if (state.cfg.mode === 'cloud') {
      await syncFromCloud();
      if (!state.banner) showBanner('ok', '已成功連線至 Google 試算表安全後端！');
    } else {
      state.data = loadLocalData();
      ensureSelections();
      showBanner('ok', '已切換至本機體驗模式。');
    }
  });

  document.getElementById('btn-copy-setup-link')?.addEventListener('click', async () => {
    const rawUrl = document.getElementById('cfg-url').value.trim();
    if (!rawUrl) return showBanner('error', '請先填入 Apps Script 網址再產生分享連結。');
    const url = `${window.location.origin}${window.location.pathname}#connect=1&api=${encodeURIComponent(rawUrl)}`;
    try {
      await navigator.clipboard.writeText(url);
      showBanner('ok', '已複製親友連線連結（安全起見不含通行碼，請另外告知親友密碼）。');
    } catch {
      showBanner('ok', url);
    }
  });

  document.querySelectorAll('img[data-fallback-src]').forEach((img) => {
    img.addEventListener('error', () => {
      const fb = img.dataset.fallbackSrc || '';
      if (fb && img.src !== fb) {
        img.src = fb;
      }
    });
  });
}

window.addEventListener('online', () => {
  state.isOnline = true;
  render();
});
window.addEventListener('offline', () => {
  state.isOnline = false;
  render();
});

window.addEventListener('hashchange', () => {
  void initRoute();
});

void initRoute();
