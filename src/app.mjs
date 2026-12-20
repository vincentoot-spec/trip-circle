import {
  escapeHtml,
  extractCoordsFromMapUrl,
  sanitizeHttpUrl,
} from './securityUtils.mjs';
import {
  generateSmartSchedule,
  optimizeSingleDayRoute,
} from './tripScheduler.mjs';
import {
  callCloudApi,
  createLocalId,
  fetchPublicGuideFromCloud,
  loadConfig,
  loadLocalData,
  saveConfig,
  saveLocalData,
} from './apiClient.mjs';
import {
  CATEGORY_META,
  CHECKLIST_CATS,
  LOGISTICS_KINDS,
  STARTER_CHECKLIST,
  TRIP_EXTENSIONS,
} from './extensions.mjs';

const state = {
  cfg: loadConfig(),
  data: loadLocalData(),
  route: parseHashRoute(),
  view: 'spots',
  activeCircleId: '',
  activeTripId: '',
  activeDayIdx: 0,
  activeTripTab: 'itinerary',
  filterCat: 'all',
  sortBy: 'votes',
  banner: null,
  modal: null,
  selectedSpotIds: [],
  creatingTrip: false,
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
  },
  publicGuide: null,
  guideError: '',
  guideLoading: false,
  cloudGoogleClientId: '',
};

let leafletMap = null;

function parseHashRoute() {
  const hash = (window.location.hash || '').replace(/^#/, '');
  if (!hash) return { kind: 'home' };
  const params = new URLSearchParams(hash);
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

async function syncFromCloud() {
  if (state.cfg.mode !== 'cloud') return;
  try {
    const res = await callCloudApi(state.cfg, 'bootstrap');
    if (res.data) {
      state.data = res.data;
      if (res.actor?.name && !state.cfg.displayName) {
        state.cfg.displayName = res.actor.name;
      }
      saveLocalData(state.data);
      ensureSelections();
      render();
    }
  } catch (err) {
    showBanner('error', err instanceof Error ? err.message : '雲端同步失敗。');
  }
}

async function initRoute() {
  state.route = parseHashRoute();
  if (state.route.kind === 'guide') {
    state.guideLoading = true;
    state.guideError = '';
    state.publicGuide = null;
    render();
    try {
      if (state.route.api) {
        state.publicGuide = await fetchPublicGuideFromCloud(
          state.route.api,
          state.route.tripId,
          state.route.token,
        );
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
      }
    } catch (err) {
      state.guideError = err instanceof Error ? err.message : '無法讀取手冊。';
    } finally {
      state.guideLoading = false;
      render();
    }
    return;
  }

  if (state.route.kind === 'connect') {
    if (state.route.api) {
      state.cfg.scriptUrl = state.route.api;
    }
    state.modal = { kind: 'settings' };
    render();
    return;
  }

  ensureSelections();
  render();
  if (state.cfg.mode === 'cloud') {
    await syncFromCloud();
  }
}

function renderLeafletMap(stops) {
  const container = document.getElementById('leaflet-map');
  if (!container) return;
  if (leafletMap) {
    leafletMap.remove();
    leafletMap = null;
  }
  const L = window.L;
  if (!L) {
    container.innerHTML = '<div style="padding:18px;font-size:0.86rem;color:#5c635f">地圖元件載入中，您仍可直接點擊上方「開啟 Google Maps 導航」。</div>';
    return;
  }
  const geo = (stops || []).filter((s) => s.hasCoords && Number.isFinite(s.lat) && Number.isFinite(s.lng));
  const defaultCenter = geo.length > 0 ? [geo[0].lat, geo[0].lng] : [25.033964, 121.564468];
  leafletMap = L.map(container).setView(defaultCenter, geo.length > 0 ? 13 : 8);

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(leafletMap);

  if (geo.length === 0) return;

  const coords = [];
  geo.forEach((stop, idx) => {
    coords.push([stop.lat, stop.lng]);
    const icon = L.divIcon({
      className: '',
      html: `<div class="map-pin-badge">${idx + 1}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
    const safeTitle = escapeHtml(stop.title);
    const safeAddr = escapeHtml(stop.address || '');
    const nav = escapeHtml(buildNavUrl(stop));
    L.marker([stop.lat, stop.lng], { icon })
      .addTo(leafletMap)
      .bindPopup(`<strong>${idx + 1}. ${safeTitle}</strong>${safeAddr ? `<br/><span>${safeAddr}</span>` : ''}<br/><a href="${nav}" target="_blank" rel="noopener noreferrer">開啟導航</a>`);
  });

  if (coords.length >= 2) {
    L.polyline(coords, { color: '#0E5A5A', weight: 4, opacity: 0.85, dashArray: '6, 6' }).addTo(leafletMap);
    leafletMap.fitBounds(coords, { padding: [36, 36] });
  }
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
  const logisticsHtml = (g.logistics || []).length
    ? `<section style="margin-bottom:22px">
        <h2 style="font-size:1.25rem;margin-bottom:10px">航班與住宿備忘</h2>
        ${g.logistics.map((item) => `
          <div class="guide-stop-card">
            <div style="font-weight:700;font-size:1.08rem">${escapeHtml(LOGISTICS_KINDS[item.kind]?.emoji || '📌')} ${escapeHtml(item.title)}</div>
            ${item.dateTimeLabel ? `<div style="color:#0e5a5a;font-weight:600;margin-top:2px">${escapeHtml(item.dateTimeLabel)}</div>` : ''}
            ${item.confirmationCode ? `<div style="margin-top:6px"><span class="code-inline">代號：${escapeHtml(item.confirmationCode)}</span></div>` : ''}
            ${item.notes ? `<p style="margin:6px 0 0;color:#5c635f">${escapeHtml(item.notes)}</p>` : ''}
            ${item.address ? `<a class="guide-nav-btn" href="${escapeHtml(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.address)}`)}" target="_blank" rel="noopener noreferrer">導航至地址</a>` : ''}
          </div>
        `).join('')}
      </section>`
    : '';

  const daysHtml = (g.days || []).map((day) => `
    <section style="margin-bottom:22px">
      <h2 style="font-size:1.25rem;margin-bottom:10px">${escapeHtml(day.title || `Day ${day.dayNumber}`)}</h2>
      ${(day.stops || []).length === 0 ? '<div class="empty-box">當日尚未安排景點。</div>' : day.stops.map((s, idx) => `
        <article class="guide-stop-card">
          <div class="guide-stop-time">${idx + 1}. ${escapeHtml(s.timeSlot || '')} · ${escapeHtml(CATEGORY_META[s.category]?.label || '景點')}</div>
          <h3 class="guide-stop-title">${escapeHtml(s.title)}</h3>
          ${s.address ? `<p style="margin:0 0 6px;color:#5c635f">${escapeHtml(s.address)}</p>` : ''}
          ${(s.transportNote || s.notes) ? `<p style="margin:0">${escapeHtml(s.transportNote || s.notes)}</p>` : ''}
          <a class="guide-nav-btn" href="${escapeHtml(buildNavUrl(s))}" target="_blank" rel="noopener noreferrer">開啟地圖導航</a>
        </article>
      `).join('')}
    </section>
  `).join('');

  return `
    <main class="guide-shell">
      <header class="guide-header">
        <div style="font-size:0.86rem;opacity:0.9;margin-bottom:4px">旅伴圈 · 免登入手機出遊手冊</div>
        <h1 class="guide-title">${escapeHtml(g.title)}</h1>
        <p style="margin:0;opacity:0.95">${escapeHtml(g.destination)} · ${escapeHtml(String(g.daysCount))} 天行程${g.startDate ? ` · ${escapeHtml(g.startDate)} 出發` : ''}</p>
      </header>
      ${logisticsHtml}
      ${daysHtml}
      <p style="text-align:center;margin-top:28px"><a href="#/" class="btn-secondary">開啟完整旅伴圈</a></p>
    </main>`;
}

function renderSpotsView() {
  const activeCircle = state.data.circles.find((c) => c.id === state.activeCircleId) || null;
  let spots = state.data.spots.filter((s) => s.circleId === state.activeCircleId);
  if (state.filterCat !== 'all') spots = spots.filter((s) => s.category === state.filterCat);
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
        ${state.cfg.mode === 'cloud' && activeCircle ? '<button class="btn-secondary" id="btn-invite-share">邀請親友</button>' : ''}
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
          ${spots.length > 0 ? '<button class="btn-ghost" id="btn-go-planner">✨ 排成出遊計畫</button>' : ''}
        </div>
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

    ${spots.length === 0
      ? '<div class="empty-box">目前還沒有符合條件的靈感卡片。點擊「＋ 收藏靈感」貼上文章／Google Maps 網址，或用免金鑰地圖搜尋景點吧！</div>'
      : `<div class="spots-grid">${spots.map((s) => {
          const m = CATEGORY_META[s.category] || CATEGORY_META.sight;
          const voted = Array.isArray(s.voterIds) && s.voterIds.includes(actorId);
          const safeSrc = sanitizeHttpUrl(s.sourceUrl);
          const safeImg = sanitizeHttpUrl(s.imageUrl);
          const cCount = state.data.comments.filter((c) => c.spotId === s.id).length;
          return `
            <article class="spot-card">
              ${safeImg ? `<img class="spot-cover" src="${escapeHtml(safeImg)}" alt="${escapeHtml(s.title)}" loading="lazy" />` : ''}
              <div class="spot-body">
                <div class="spot-meta-top">
                  <span class="cat-badge" style="background:${m.bg};color:${m.text}">${m.emoji} ${m.label}</span>
                  <span class="dest-tag">${escapeHtml(s.destination)}</span>
                </div>
                <h3 class="spot-title">${escapeHtml(s.title)}</h3>
                ${s.summary ? `<p class="spot-summary">${escapeHtml(s.summary)}</p>` : ''}
                ${s.notes ? `<p class="spot-notes">${escapeHtml(s.notes)}</p>` : ''}
                ${s.hasCoords ? `<div class="dest-tag">📍 ${escapeHtml(s.address || `${Number(s.lat).toFixed(4)}, ${Number(s.lng).toFixed(4)}`)}</div>` : ''}
                <div class="spot-footer">
                  <button class="vote-btn ${voted ? 'voted' : ''}" data-vote="${escapeHtml(s.id)}">
                    ${voted ? '❤️' : '🤍'} 想去 ${Number(s.voteCount) || 0}
                  </button>
                  <div style="display:flex;align-items:center;gap:2px">
                    <button class="icon-btn" title="討論留言" data-comments="${escapeHtml(s.id)}">💬<span style="font-size:0.75rem;margin-left:2px">${cCount || ''}</span></button>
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
    return `
      <div class="card-panel">
        <div class="section-bar">
          <div>
            <h2 style="margin:0;font-size:1.2rem">智慧產出出遊計畫</h2>
            <p class="dest-tag" style="margin:2px 0 0">勾選想去靈感後，依地理位置自動分天並排好順路動線。</p>
          </div>
          ${activeTrip ? '<button class="btn-secondary" id="btn-cancel-wizard">返回行程</button>' : ''}
        </div>
        <form id="form-create-trip" class="form-stack">
          <div class="form-grid-2">
            <div><label class="field-label">旅程名稱 *</label><input class="field-input" id="trip-title" required maxlength="100" placeholder="例如：2027 家族京都慢活之旅" /></div>
            <div><label class="field-label">目的地</label><input class="field-input" id="trip-dest" maxlength="60" placeholder="例如：京都" value="${escapeHtml(circleSpots[0]?.destination || '')}" /></div>
            <div><label class="field-label">出發日期（選填）</label><input class="field-input" id="trip-date" type="date" /></div>
            <div><label class="field-label">出遊天數</label><input class="field-input" id="trip-days" type="number" min="1" max="14" value="3" /></div>
          </div>
          <div>
            <span class="field-label">勾選要排入的靈感（已選 ${state.selectedSpotIds.length} 個）</span>
            <div class="form-grid-2">
              ${circleSpots.length === 0
                ? '<div class="empty-box">尚無靈感，可直接建立空白行程表。</div>'
                : circleSpots.map((s) => {
                    const checked = state.selectedSpotIds.includes(s.id);
                    const m = CATEGORY_META[s.category] || CATEGORY_META.sight;
                    return `<label class="select-spot-row ${checked ? 'selected' : ''}">
                      <input type="checkbox" data-pick-spot="${escapeHtml(s.id)}" ${checked ? 'checked' : ''} />
                      <div><strong>${m.emoji} ${escapeHtml(s.title)}</strong><div class="dest-tag">${escapeHtml(s.destination)} · ❤️ ${s.voteCount}${s.hasCoords ? ' · 已定位' : ''}</div></div>
                    </label>`;
                  }).join('')}
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end">
            <button type="submit" class="btn-primary">✨ 一鍵智慧排程並建立</button>
          </div>
        </form>
      </div>`;
  }

  const days = activeTrip.days || [];
  const day = days[Math.min(state.activeDayIdx, Math.max(0, days.length - 1))];

  let tabBody = '';
  if (state.activeTripTab === 'itinerary') {
    tabBody = `
      <div class="planner-layout">
        <div>
          <div class="day-tab-strip">
            ${days.map((d, i) => `<button class="day-tab ${i === state.activeDayIdx ? 'active' : ''}" data-day-tab="${i}">Day ${d.dayNumber}（${(d.stops || []).length}）</button>`).join('')}
          </div>
          ${day ? `
            <div class="section-bar" style="margin-bottom:8px">
              <h3 style="margin:0;font-size:1.02rem">${escapeHtml(day.title || `Day ${day.dayNumber}`)}</h3>
              ${(day.stops || []).length >= 2 ? '<button class="btn-ghost btn-sm" id="btn-optimize-day">一鍵順路排序</button>' : ''}
            </div>
            <div class="timeline-list">
              ${(day.stops || []).length === 0 ? '<div class="empty-box">這天尚無景點。</div>' : day.stops.map((st, sIdx) => `
                <div class="stop-row">
                  <div class="stop-row-head">
                    <span class="stop-index-badge">${sIdx + 1}</span>
                    <div class="stop-main">
                      <h4 class="stop-title">${escapeHtml(CATEGORY_META[st.category]?.emoji || '📍')} ${escapeHtml(st.title)}</h4>
                      ${(st.address || st.notes) ? `<p class="stop-address">${escapeHtml(st.address || st.notes)}</p>` : ''}
                    </div>
                    <div style="display:flex;gap:2px">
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
                </div>`).join('')}
            </div>` : ''}
        </div>
        <div class="card-panel">
          <div class="section-bar" style="margin-bottom:8px">
            <div>
              <h3 style="margin:0;font-size:1rem">Day ${day?.dayNumber || 1} 動線地圖</h3>
              <p class="dest-tag" style="margin:2px 0 0">OpenStreetMap 免金鑰互動圖層</p>
            </div>
            <a class="btn-ghost btn-sm" href="${escapeHtml(buildRouteNavUrl(day?.stops || []))}" target="_blank" rel="noopener noreferrer">Google Maps 導航</a>
          </div>
          <div id="leaflet-map" class="leaflet-box"></div>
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
      ${logs.length === 0 ? '<div class="empty-box">尚無航班或住宿備忘。</div>' : logs.map((l) => `
        <div class="guide-stop-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start">
            <div>
              <strong>${LOGISTICS_KINDS[l.kind]?.emoji || '📌'} ${escapeHtml(l.title)}</strong>
              ${l.dateTimeLabel ? `<div class="dest-tag">${escapeHtml(l.dateTimeLabel)}</div>` : ''}
            </div>
            <button class="icon-btn" data-del-log="${escapeHtml(l.id)}">🗑</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">
            ${l.confirmationCode ? `<button class="btn-ghost btn-sm" data-copy-text="${escapeHtml(l.confirmationCode)}">複製代號：${escapeHtml(l.confirmationCode)}</button>` : ''}
            ${l.address ? `<a class="btn-secondary btn-sm" href="${escapeHtml(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(l.address)}`)}" target="_blank" rel="noopener noreferrer">開啟地圖</a>` : ''}
          </div>
          ${l.notes ? `<p class="dest-tag" style="margin:8px 0 0">${escapeHtml(l.notes)}</p>` : ''}
        </div>`).join('')}`;
  } else {
    const ext = TRIP_EXTENSIONS.find((x) => x.id === state.activeTripTab);
    tabBody = `<div class="ext-slot-card"><span class="meta-tag meta-tag-person">預留擴充插槽 · 第二階段</span><h3 style="margin:8px 0 4px">${escapeHtml(ext?.label || '')}</h3><p class="dest-tag" style="margin:0">${escapeHtml(ext?.desc || '')}</p></div>`;
  }

  return `
    <div class="section-bar">
      <div class="circle-strip">
        ${circleTrips.map((t) => `<button class="circle-chip ${t.id === activeTrip.id ? 'active' : ''}" data-select-trip="${escapeHtml(t.id)}">${escapeHtml(t.title)}</button>`).join('')}
      </div>
      <button class="btn-primary" id="btn-open-wizard">＋ 產出新計畫</button>
    </div>

    <div class="card-panel">
      <div class="section-bar" style="margin-bottom:10px">
        <div>
          <h2 style="margin:0;font-size:1.22rem">${escapeHtml(activeTrip.title)}</h2>
          <p class="dest-tag" style="margin:2px 0 0">${escapeHtml(activeTrip.destination)} · ${escapeHtml(String(activeTrip.daysCount))} 天${activeTrip.startDate ? ` · ${escapeHtml(activeTrip.startDate)} 出發` : ''}</p>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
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

      <div class="ext-tabs">
        <button class="filter-pill ${state.activeTripTab === 'itinerary' ? 'active' : ''}" data-trip-tab="itinerary">🗓️ 每日行程</button>
        ${TRIP_EXTENSIONS.map((e) => `<button class="filter-pill ${state.activeTripTab === e.id ? 'active' : ''}" data-trip-tab="${e.id}">${escapeHtml(e.label)}${e.status === 'coming_soon' ? ' (預留)' : ''}</button>`).join('')}
      </div>
      ${tabBody}
    </div>`;
}

function renderModal() {
  if (!state.modal) return '';
  if (state.modal.kind === 'addSpot') {
    const d = state.placeDraft;
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">收藏旅遊靈感</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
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
            ${d.mode === 'place' ? `
              <div>
                <label class="field-label">OpenStreetMap 免金鑰地點搜尋</label>
                <div style="display:flex;gap:8px">
                  <input class="field-input" id="draft-osm-query" placeholder="輸入景點或餐廳名稱..." />
                  <button type="button" class="btn-secondary" id="btn-osm-search">搜尋</button>
                </div>
                ${state.placeResults.length ? `<ul class="place-results-list">${state.placeResults.map((r, i) => `
                  <li><button type="button" class="place-result-btn" data-pick-osm="${i}">
                    <strong>${escapeHtml(r.name)}</strong><div class="dest-tag">${escapeHtml(r.display_name)}</div>
                  </button></li>`).join('')}</ul>` : ''}
              </div>` : ''}
            ${d.hasCoords ? `<div class="banner-ok" style="margin-bottom:0">已綁定座標：${escapeHtml(d.address || `${d.lat.toFixed(4)}, ${d.lng.toFixed(4)}`)}</div>` : ''}
            <div><label class="field-label">靈感名稱 *</label><input class="field-input" id="draft-title" required maxlength="120" value="${escapeHtml(d.title)}" /></div>
            <div class="form-grid-2">
              <div><label class="field-label">目的地／區域</label><input class="field-input" id="draft-dest" maxlength="60" placeholder="例如：京都、台南" value="${escapeHtml(d.destination)}" /></div>
              <div><label class="field-label">分類</label><select class="field-select" id="draft-cat">${Object.entries(CATEGORY_META).map(([k, v]) => `<option value="${k}" ${d.category === k ? 'selected' : ''}>${v.emoji} ${v.label}</option>`).join('')}</select></div>
            </div>
            <div><label class="field-label">推薦理由／備註</label><textarea class="field-textarea" id="draft-notes" maxlength="1000">${escapeHtml(d.notes)}</textarea></div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn-secondary" id="btn-cancel-modal">取消</button>
              <button type="submit" class="btn-primary">加入靈感庫</button>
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
    return `
      <div class="modal-backdrop">
        <div class="modal-sheet">
          <div class="modal-head"><h2 class="modal-title">雲端試算表連線與安全設定</h2><button class="icon-btn" id="btn-close-modal">✕</button></div>
          <p class="dest-tag" style="margin:0 0 12px">
            完全免費免綁卡！將您的私人 Google 試算表貼上 <a href="https://github.com/vincentoot-spec/trip-circle/blob/feat/trip-circle-init/backend/Code.gs" target="_blank" rel="noopener noreferrer">backend/Code.gs</a> 部署後，即可在下方連線共編（內建 SHA-256 通行碼驗證、選填 Google 白名單、防暴力猜測限流與防公式注入）。
          </p>
          <form id="form-settings" class="form-stack">
            <div><label class="field-label">儲存模式</label>
              <select class="field-select" id="cfg-mode">
                <option value="local" ${state.cfg.mode === 'local' ? 'selected' : ''}>本機單機體驗模式（僅存於此裝置）</option>
                <option value="cloud" ${state.cfg.mode === 'cloud' ? 'selected' : ''}>Google 試算表雲端共編模式</option>
              </select>
            </div>
            <div><label class="field-label">你的顯示暱稱</label><input class="field-input" id="cfg-name" maxlength="40" value="${escapeHtml(state.cfg.displayName)}" /></div>
            <div><label class="field-label">Apps Script 網頁應用程式網址（/exec）</label><input class="field-input" id="cfg-url" type="url" placeholder="https://script.google.com/macros/s/.../exec" value="${escapeHtml(state.cfg.scriptUrl)}" /></div>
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
  return '';
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  if (state.route.kind === 'guide') {
    root.innerHTML = renderPublicGuideView();
    return;
  }

  root.innerHTML = `
    <div class="app-shell">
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
  if (state.view === 'trips' && state.activeTripTab === 'itinerary' && !state.creatingTrip) {
    const trip = state.data.trips.find((t) => t.id === state.activeTripId);
    const day = trip?.days?.[Math.min(state.activeDayIdx, Math.max(0, (trip?.days?.length || 1) - 1))];
    if (trip) setTimeout(() => renderLeafletMap(day?.stops || []), 30);
  }
}

function persistLocal() {
  saveLocalData(state.data);
}

async function saveTripChanges(trip) {
  if (state.cfg.mode === 'cloud') {
    await callCloudApi(state.cfg, 'saveTrip', { trip });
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

  document.querySelectorAll('[data-view]').forEach((el) => {
    el.addEventListener('click', () => {
      state.view = el.dataset.view;
      render();
    });
  });
  document.querySelectorAll('[data-select-circle]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeCircleId = el.dataset.selectCircle;
      ensureSelections();
      render();
    });
  });
  document.getElementById('btn-new-circle')?.addEventListener('click', () => {
    state.modal = { kind: 'addCircle' };
    render();
  });
  document.getElementById('btn-open-add-spot')?.addEventListener('click', () => {
    state.placeDraft = { title: '', destination: '', category: 'sight', sourceUrl: '', imageUrl: '', summary: '', notes: '', address: '', hasCoords: false, lat: 0, lng: 0, mode: 'url' };
    state.placeResults = [];
    state.modal = { kind: 'addSpot' };
    render();
  });
  document.getElementById('btn-go-planner')?.addEventListener('click', () => {
    state.view = 'trips';
    state.selectedSpotIds = state.data.spots.filter((s) => s.circleId === state.activeCircleId).slice(0, 9).map((s) => s.id);
    state.creatingTrip = state.data.trips.filter((t) => t.circleId === state.activeCircleId).length === 0;
    render();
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
  document.getElementById('btn-open-wizard')?.addEventListener('click', () => {
    state.creatingTrip = true;
    state.selectedSpotIds = state.data.spots.filter((s) => s.circleId === state.activeCircleId).slice(0, 9).map((s) => s.id);
    render();
  });
  document.getElementById('btn-cancel-wizard')?.addEventListener('click', () => {
    state.creatingTrip = false;
    render();
  });
  document.querySelectorAll('[data-pick-spot]').forEach((el) => {
    el.addEventListener('change', () => {
      const id = el.dataset.pickSpot;
      state.selectedSpotIds = el.checked
        ? [...new Set([...state.selectedSpotIds, id])]
        : state.selectedSpotIds.filter((x) => x !== id);
      render();
    });
  });
  document.getElementById('form-create-trip')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('trip-title').value.trim();
    const destination = document.getElementById('trip-dest').value.trim() || '共同出遊';
    const startDate = document.getElementById('trip-date').value.trim();
    const daysCount = Math.max(1, Math.min(14, Number(document.getElementById('trip-days').value) || 3));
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
    document.getElementById('btn-optimize-day')?.addEventListener('click', async () => {
      const day = activeTrip.days[state.activeDayIdx];
      if (!day) return;
      day.stops = optimizeSingleDayRoute(day.stops);
      await saveTripChanges(activeTrip);
    });
    document.querySelectorAll('[data-move-stop]').forEach((el) => {
      el.addEventListener('click', async () => {
        const [idx, dir] = el.dataset.moveStop.split(':').map(Number);
        const day = activeTrip.days[state.activeDayIdx];
        const target = idx + dir;
        if (!day || target < 0 || target >= day.stops.length) return;
        const [item] = day.stops.splice(idx, 1);
        day.stops.splice(target, 0, item);
        await saveTripChanges(activeTrip);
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

  document.querySelectorAll('[data-spot-mode]').forEach((el) => {
    el.addEventListener('click', () => {
      state.placeDraft.mode = el.dataset.spotMode;
      render();
    });
  });

  document.getElementById('btn-parse-url')?.addEventListener('click', async () => {
    const raw = document.getElementById('draft-url').value.trim();
    const safe = sanitizeHttpUrl(raw);
    if (!safe) return showBanner('error', '請輸入有效的 http:// 或 https:// 網址。');
    state.placeDraft.sourceUrl = safe;
    const coords = extractCoordsFromMapUrl(safe);
    if (coords) {
      state.placeDraft.hasCoords = true;
      state.placeDraft.lat = coords.lat;
      state.placeDraft.lng = coords.lng;
      state.placeDraft.address = `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
    }
    if (state.cfg.mode === 'cloud') {
      try {
        const res = await callCloudApi(state.cfg, 'unfurlUrl', { url: safe });
        if (res.meta?.title) state.placeDraft.title = res.meta.title;
        if (res.meta?.summary) state.placeDraft.summary = res.meta.summary;
        if (res.meta?.imageUrl) state.placeDraft.imageUrl = res.meta.imageUrl;
      } catch {
        // Fallback to manual title
      }
    }
    render();
  });

  document.getElementById('btn-osm-search')?.addEventListener('click', async () => {
    const q = document.getElementById('draft-osm-query').value.trim();
    if (!q) return;
    try {
      const resp = await fetch(
        `https://nominatim.openstreetmap.org/search?format=jsonv2&accept-language=zh-TW&limit=6&q=${encodeURIComponent(q)}`,
      );
      const list = await resp.json();
      state.placeResults = Array.isArray(list) ? list : [];
      if (state.placeResults.length === 0) showBanner('error', '找不到符合的地點，請嘗試其他關鍵字。');
      render();
    } catch {
      showBanner('error', '無法連線至免費地點搜尋服務，可改貼 Google Maps 連結取得座標。');
    }
  });

  document.querySelectorAll('[data-pick-osm]').forEach((el) => {
    el.addEventListener('click', () => {
      const r = state.placeResults[Number(el.dataset.pickOsm)];
      if (!r) return;
      state.placeDraft.title = String(r.name || r.display_name || '').split(',')[0].slice(0, 120);
      state.placeDraft.address = String(r.display_name || '').slice(0, 200);
      state.placeDraft.hasCoords = true;
      state.placeDraft.lat = Number(r.lat);
      state.placeDraft.lng = Number(r.lon);
      state.placeResults = [];
      render();
    });
  });

  document.getElementById('form-add-spot')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = state.placeDraft;
    const spot = {
      id: createLocalId('spt'),
      circleId: state.activeCircleId,
      authorName: state.cfg.displayName || '我',
      authorId: getActorId(),
      title: document.getElementById('draft-title').value.trim(),
      destination: document.getElementById('draft-dest').value.trim() || '未分類地區',
      category: document.getElementById('draft-cat').value,
      sourceUrl: sanitizeHttpUrl(d.sourceUrl),
      imageUrl: sanitizeHttpUrl(d.imageUrl),
      summary: d.summary || '',
      notes: document.getElementById('draft-notes').value.trim(),
      address: d.address || '',
      hasCoords: Boolean(d.hasCoords),
      lat: d.hasCoords ? Number(d.lat) : 0,
      lng: d.hasCoords ? Number(d.lng) : 0,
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
}

window.addEventListener('hashchange', () => {
  void initRoute();
});

void initRoute();
