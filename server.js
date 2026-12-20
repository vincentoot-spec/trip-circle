import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { validatePublicHttpUrl } from './src/lib/ssrfGuard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile?.(path.join(__dirname, '.env'));
} catch (err) {
  if (err?.code !== 'ENOENT') throw err;
}

const configPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

let adminAuth = null;
let adminDb = null;
if (firebaseConfig.projectId) {
  const adminApp =
    getApps().length > 0
      ? getApps()[0]
      : initializeApp({ projectId: firebaseConfig.projectId });
  adminAuth = getAuth(adminApp);
  adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId || 'trip-circle-db');
}

const app = express();
app.use(express.json({ limit: '16kb' }));

const TRAVEL_MODES = new Set(['DRIVE', 'WALK', 'BICYCLE', 'TRANSIT', 'TWO_WHEELER']);
const MODE_ALIAS = { DRIVING: 'DRIVE', WALKING: 'WALK', BICYCLING: 'BICYCLE' };
const PLACE_ID_RE = /^[A-Za-z0-9_-]{1,256}$/;
const INVITE_CODE_RE = /^[A-Za-z0-9]{6,20}$/;
const LEGACY_STATUS = {
  INVALID_REQUEST: 400,
  REQUEST_DENIED: 403,
  NOT_FOUND: 404,
  DATA_NOT_AVAILABLE: 404,
  OVER_DAILY_LIMIT: 429,
  OVER_QUERY_LIMIT: 429,
};

const toLatLng = (c) => {
  const latitude = c?.latitude ?? c?.lat;
  const longitude = c?.longitude ?? c?.lng;
  return Number.isFinite(latitude) &&
    Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) &&
    Math.abs(longitude) <= 180
    ? { latitude, longitude }
    : null;
};

const toWaypoint = (w) => {
  if (typeof w === 'string' && w.trim() && w.length <= 300) {
    return { address: w.trim() };
  }
  const placeId = typeof w?.placeId === 'string' ? w.placeId.replace(/^places\//, '') : '';
  if (PLACE_ID_RE.test(placeId)) {
    return { placeId };
  }
  const latLng = toLatLng(w);
  return latLng ? { location: { latLng } } : null;
};

async function requireUser(req, res) {
  if (!adminAuth) {
    res.status(503).json({ error: '雲端驗證服務尚未設定完成。' });
    return null;
  }
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: '請先使用 Google 帳號登入。' });
    return null;
  }
  const idToken = header.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: '登入憑證無效。' });
    return null;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    return {
      uid: decoded.uid,
      name: typeof decoded.name === 'string' && decoded.name.trim() ? decoded.name.trim() : '旅伴',
      picture: typeof decoded.picture === 'string' ? decoded.picture : '',
    };
  } catch {
    res.status(401).json({ error: '登入狀態已失效，請重新登入。' });
    return null;
  }
}

async function forwardMaps(res, { url, fieldMask, body }) {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      error: '後端尚未設定 GOOGLE_MAPS_API_KEY，請先於 Google Cloud 啟用 Places / Routes API 並設定後端金鑰。',
    });
  }
  try {
    const u = new URL(url);
    const isLegacy = u.hostname === 'maps.googleapis.com' && u.pathname.startsWith('/maps/api/');
    if (isLegacy) u.searchParams.set('key', apiKey);
    const resp = await fetch(u, {
      method: body ? 'POST' : 'GET',
      signal: AbortSignal.timeout(8000),
      headers: {
        ...(!isLegacy ? { 'X-Goog-Api-Key': apiKey } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(fieldMask ? { 'X-Goog-FieldMask': fieldMask } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return res.status(resp.status).json({
        error: data?.error?.message ?? data?.error_message ?? 'Google Maps API 回傳錯誤。',
      });
    }
    if (
      isLegacy &&
      typeof data?.status === 'string' &&
      data.status !== 'OK' &&
      data.status !== 'ZERO_RESULTS'
    ) {
      return res.status(LEGACY_STATUS[data.status] ?? 502).json({
        error: data.error_message || `Maps API error (${data.status}).`,
      });
    }
    return res.status(200).json(data);
  } catch {
    return res.status(502).json({ error: '無法連線至 Google Maps API。' });
  }
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMetaTag(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const propFirst = new RegExp(
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["'][^>]*>`,
    'i',
  );
  const contentFirst = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`,
    'i',
  );
  const match = html.match(propFirst) || html.match(contentFirst);
  return match ? decodeHtmlEntities(match[1]) : '';
}

function extractTitleTag(html) {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? decodeHtmlEntities(match[1]) : '';
}

async function readLimitedText(response, maxBytes = 262144) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (value.byteLength > remaining) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

function sanitizeImageUrl(candidate, baseUrl) {
  if (!candidate) return '';
  try {
    const u = new URL(candidate, baseUrl);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      const str = u.toString();
      return str.length <= 2000 ? str : '';
    }
    return '';
  } catch {
    return '';
  }
}

function buildFallbackMeta(parsedUrl) {
  const cleanHost = parsedUrl.hostname.replace(/^www\./i, '');
  const segments = parsedUrl.pathname
    .split('/')
    .map((s) => decodeURIComponent(s).trim())
    .filter((s) => s && s.length <= 80);
  const hint = segments[segments.length - 1] || cleanHost;
  return {
    title: hint.slice(0, 120),
    summary: `來自 ${cleanHost} 的旅遊靈感連結，可補充推薦理由與分類。`,
    imageUrl: '',
    siteName: cleanHost.slice(0, 80),
  };
}

// --- Health Check ---
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    firebaseConfigured: Boolean(firebaseConfig.apiKey && firebaseConfig.projectId),
    mapsServerKeyConfigured: Boolean(process.env.GOOGLE_MAPS_API_KEY),
  });
});

// --- Google Maps Two-Key Backend Proxies ---
app.post('/api/places/search', (req, res) => {
  const textQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  if (!textQuery || textQuery.length > 200) {
    return res.status(400).json({ error: '請輸入 1 到 200 字元的地點關鍵字。' });
  }
  const radius = Math.min(Math.max(Number(req.body?.radiusMeters) || 5000, 1), 50000);
  const center = toLatLng(req.body?.center);
  return forwardMaps(res, {
    url: 'https://places.googleapis.com/v1/places:searchText',
    fieldMask: 'places.id,places.displayName,places.formattedAddress,places.location',
    body: {
      textQuery,
      pageSize: 8,
      languageCode: 'zh-TW',
      ...(center ? { locationBias: { circle: { center, radius } } } : {}),
    },
  });
});

app.post('/api/places/autocomplete', (req, res) => {
  const input = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
  if (input.length < 2 || input.length > 200) {
    return res.status(400).json({ error: '請至少輸入 2 個字元以搜尋地點。' });
  }
  const sessionToken =
    typeof req.body?.sessionToken === 'string' && req.body.sessionToken.length <= 128
      ? req.body.sessionToken
      : undefined;
  return forwardMaps(res, {
    url: 'https://places.googleapis.com/v1/places:autocomplete',
    fieldMask: 'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text',
    body: {
      input,
      languageCode: 'zh-TW',
      ...(sessionToken ? { sessionToken } : {}),
    },
  });
});

app.get('/api/places/:placeId', (req, res) => {
  const placeId = String(req.params.placeId).replace(/^places\//, '');
  if (!PLACE_ID_RE.test(placeId)) {
    return res.status(400).json({ error: '無效的地點編號。' });
  }
  const u = new URL(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`);
  u.searchParams.set('languageCode', 'zh-TW');
  if (typeof req.query.sessionToken === 'string' && req.query.sessionToken.length <= 128) {
    u.searchParams.set('sessionToken', req.query.sessionToken);
  }
  return forwardMaps(res, {
    url: u.toString(),
    fieldMask: 'id,displayName,formattedAddress,location,viewport',
  });
});

app.post('/api/routes', (req, res) => {
  const origin = toWaypoint(req.body?.origin);
  const destination = toWaypoint(req.body?.destination);
  const rawMode =
    req.body?.travelMode === undefined
      ? 'DRIVE'
      : typeof req.body.travelMode === 'string'
        ? req.body.travelMode.toUpperCase()
        : '';
  const travelMode = MODE_ALIAS[rawMode] ?? rawMode;
  if (!origin || !destination || !TRAVEL_MODES.has(travelMode)) {
    return res.status(400).json({ error: '請提供有效的起點、終點與交通方式。' });
  }
  return forwardMaps(res, {
    url: 'https://routes.googleapis.com/directions/v2:computeRoutes',
    fieldMask: 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline',
    body: { origin, destination, travelMode },
  });
});

// --- SSRF-Hardened Link Preview Unfurler ---
app.post('/api/unfurl', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;

  let currentUrl;
  try {
    currentUrl = await validatePublicHttpUrl(req.body?.url);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : '無效的網址。' });
  }

  try {
    let response = null;
    for (let hop = 0; hop <= 3; hop += 1) {
      response = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
        headers: {
          'User-Agent': 'TripCircleLinkPreview/1.0 (+https://github.com/vincentoot-spec/trip-circle)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.7',
        },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!location || hop === 3) break;
        const nextCandidate = new URL(location, currentUrl).toString();
        currentUrl = await validatePublicHttpUrl(nextCandidate);
        continue;
      }
      break;
    }

    if (!response || !response.ok) {
      return res.status(200).json(buildFallbackMeta(currentUrl));
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      await response.body?.cancel().catch(() => {});
      return res.status(200).json(buildFallbackMeta(currentUrl));
    }

    const html = await readLimitedText(response, 262144);
    const fallback = buildFallbackMeta(currentUrl);
    const title =
      extractMetaTag(html, 'og:title') ||
      extractMetaTag(html, 'twitter:title') ||
      extractTitleTag(html) ||
      fallback.title;
    const summary =
      extractMetaTag(html, 'og:description') ||
      extractMetaTag(html, 'description') ||
      extractMetaTag(html, 'twitter:description') ||
      fallback.summary;
    const imageUrl = sanitizeImageUrl(
      extractMetaTag(html, 'og:image') || extractMetaTag(html, 'twitter:image'),
      currentUrl,
    );
    const siteName = extractMetaTag(html, 'og:site_name') || fallback.siteName;

    return res.status(200).json({
      title: title.slice(0, 120),
      summary: summary.slice(0, 400),
      imageUrl,
      siteName: siteName.slice(0, 80),
      resolvedUrl: currentUrl.toString().slice(0, 2000),
    });
  } catch {
    return res.status(200).json(buildFallbackMeta(currentUrl));
  }
});

// --- Circle Invitation APIs (server-owned circleInvites collection) ---
function createInviteCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

app.post('/api/circles/invites', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  if (!adminDb) return res.status(503).json({ error: '資料庫服務尚未就緒。' });

  const circleId = typeof req.body?.circleId === 'string' ? req.body.circleId.trim() : '';
  if (!circleId || circleId.length > 128 || circleId.includes('/')) {
    return res.status(400).json({ error: '無效的旅遊圈編號。' });
  }

  try {
    const circleRef = adminDb.collection('circles').doc(circleId);
    const circleSnap = await circleRef.get();
    if (!circleSnap.exists) {
      return res.status(404).json({ error: '找不到指定的旅遊圈。' });
    }
    const circleData = circleSnap.data() || {};
    const memberIds = Array.isArray(circleData.memberIds) ? circleData.memberIds : [];
    if (!memberIds.includes(user.uid)) {
      return res.status(403).json({ error: '您必須是此旅遊圈的成員才能產生邀請連結。' });
    }

    const inviteCode = createInviteCode();
    const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    await adminDb.collection('circleInvites').doc(inviteCode).set({
      circleId,
      circleName: String(circleData.name || '旅遊圈').slice(0, 60),
      circleEmoji: String(circleData.emoji || '🧭').slice(0, 16),
      createdBy: user.uid,
      active: true,
      expiresAt,
      createdAt: FieldValue.serverTimestamp(),
    });

    return res.status(201).json({
      inviteCode,
      expiresAt: expiresAt.toISOString(),
    });
  } catch {
    return res.status(500).json({ error: '建立邀請連結失敗，請稍後再試。' });
  }
});

app.get('/api/circles/invites/:code', async (req, res) => {
  const code = String(req.params.code || '').trim();
  if (!INVITE_CODE_RE.test(code)) {
    return res.status(400).json({ error: '邀請碼格式不正確。' });
  }
  if (!adminDb) return res.status(503).json({ error: '資料庫服務尚未就緒。' });

  try {
    const snap = await adminDb.collection('circleInvites').doc(code).get();
    if (!snap.exists) {
      return res.status(404).json({ error: '找不到此邀請連結，可能已失效。' });
    }
    const data = snap.data() || {};
    const expiresMs = data.expiresAt?.toMillis?.() ?? 0;
    const expired = expiresMs > 0 && Date.now() > expiresMs;
    if (!data.active || expired) {
      return res.status(410).json({ error: '此邀請連結已過期或停用。' });
    }
    return res.status(200).json({
      circleName: String(data.circleName || '旅遊圈'),
      circleEmoji: String(data.circleEmoji || '🧭'),
      active: true,
    });
  } catch {
    return res.status(500).json({ error: '查詢邀請資訊失敗。' });
  }
});

app.post('/api/circles/join', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  if (!adminDb) return res.status(503).json({ error: '資料庫服務尚未就緒。' });

  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (!INVITE_CODE_RE.test(code)) {
    return res.status(400).json({ error: '邀請碼格式不正確。' });
  }

  try {
    const result = await adminDb.runTransaction(async (tx) => {
      const inviteRef = adminDb.collection('circleInvites').doc(code);
      const inviteSnap = await tx.get(inviteRef);
      if (!inviteSnap.exists) {
        return { status: 404, error: '找不到此邀請連結。' };
      }
      const inviteData = inviteSnap.data() || {};
      const expiresMs = inviteData.expiresAt?.toMillis?.() ?? 0;
      if (!inviteData.active || (expiresMs > 0 && Date.now() > expiresMs)) {
        return { status: 410, error: '此邀請連結已過期或停用。' };
      }

      const circleId = String(inviteData.circleId || '');
      const circleRef = adminDb.collection('circles').doc(circleId);
      const circleSnap = await tx.get(circleRef);
      if (!circleSnap.exists) {
        return { status: 404, error: '原旅遊圈已不存在。' };
      }
      const circleData = circleSnap.data() || {};
      const memberIds = Array.isArray(circleData.memberIds) ? [...circleData.memberIds] : [];
      const memberLabels = Array.isArray(circleData.memberLabels)
        ? [...circleData.memberLabels]
        : [];

      if (!memberIds.includes(user.uid)) {
        if (memberIds.length >= 50) {
          return { status: 409, error: '此旅遊圈已達成員上限（50 人）。' };
        }
        memberIds.push(user.uid);
        memberLabels.push(user.name.slice(0, 40));
        tx.update(circleRef, {
          memberIds,
          memberLabels: memberLabels.slice(0, 50),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      return { status: 200, circleId };
    });

    if (result.error) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.status(200).json({ circleId: result.circleId });
  } catch {
    return res.status(500).json({ error: '加入旅遊圈時發生錯誤，請稍後再試。' });
  }
});

app.delete('/api/circles/:circleId', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  if (!adminDb) return res.status(503).json({ error: '資料庫服務尚未就緒。' });

  const circleId = String(req.params.circleId || '').trim();
  if (!circleId || circleId.length > 128 || circleId.includes('/')) {
    return res.status(400).json({ error: '無效的旅遊圈編號。' });
  }

  try {
    const circleRef = adminDb.collection('circles').doc(circleId);
    const circleSnap = await circleRef.get();
    if (!circleSnap.exists) {
      return res.status(404).json({ error: '找不到指定的旅遊圈。' });
    }
    const circleData = circleSnap.data() || {};
    if (circleData.ownerId !== user.uid) {
      return res.status(403).json({ error: '只有旅遊圈建立者才能刪除此旅遊圈。' });
    }

    const [tripsSnap, spotsSnap, commentsSnap, invitesSnap] = await Promise.all([
      adminDb.collection('trips').where('circleId', '==', circleId).get(),
      adminDb.collection('spots').where('circleId', '==', circleId).get(),
      adminDb.collection('spotComments').where('circleId', '==', circleId).get(),
      adminDb.collection('circleInvites').where('circleId', '==', circleId).get(),
    ]);

    const refsToDelete = [];
    for (const d of tripsSnap.docs) {
      refsToDelete.push(adminDb.collection('publicGuides').doc(d.id));
      refsToDelete.push(d.ref);
    }
    for (const d of commentsSnap.docs) refsToDelete.push(d.ref);
    for (const d of spotsSnap.docs) refsToDelete.push(d.ref);
    for (const d of invitesSnap.docs) refsToDelete.push(d.ref);
    refsToDelete.push(circleRef);

    for (let i = 0; i < refsToDelete.length; i += 400) {
      const batch = adminDb.batch();
      for (const ref of refsToDelete.slice(i, i + 400)) {
        batch.delete(ref);
      }
      await batch.commit();
    }

    return res.status(200).json({ ok: true, deletedDocs: refsToDelete.length });
  } catch {
    return res.status(500).json({ error: '刪除旅遊圈時發生錯誤，請稍後再試。' });
  }
});

// --- Static SPA Hosting ---
const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) {
    return next();
  }
  return res.sendFile(path.join(distDir, 'index.html'), (err) => {
    if (err) next();
  });
});

const portArg = process.argv.find((a) => a.startsWith('--port='))?.split('=')[1];
const port = Number(process.env.PORT || portArg) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`TripCircle listening on http://localhost:${port}`);
});
