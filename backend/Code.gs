/**
 * 旅伴圈 TripCircle — 強化防護版 Google Apps Script 後端（免費、免綁信用卡）
 *
 * 內建 4 道安全防護：
 * 1. 雙重身分驗證鎖＋防暴力破解限流：支援「SHA-256 加鹽親友通行碼」與選填「Google 登入 Email 白名單」
 * 2. 長輩免登入唯讀手冊隔離（guideToken）：僅回傳單趟公開行程，自動遮蔽未勾選的訂位代號，完全禁止寫入與讀取其他資料
 * 3. 防試算表公式注入（CWE-1236）＋ LockService 併發寫入鎖：所有儲存格寫入強制轉義 = + - @ 開頭字元
 * 4. 網址預覽擷取防探測（SSRF / XSS 防護）：僅允許公開 http/https 網址，逐跳驗證轉址，限制長度與讀取上限
 *
 * 首次設定步驟（約 1 分鐘）：
 * 1. 開啟一份私人（Private）Google 試算表 ➔ 選單「擴充功能」➔「Apps Script」
 * 2. 將本檔內容完整貼入程式碼編輯器，將下方 `quickSetupTripCircle()` 內的範例通行碼改成你的親友通行碼並儲存
 * 3. 上方函式選單預設已選好 `quickSetupTripCircle`，直接點一次「▷ 執行」（一次完成建表＋隨機鹽值＋設定 SHA-256 通行碼）
 * 4. 右上角「部署」➔「新增部署作業」➔ 類型選「網頁應用程式」➔
 *    執行身分：「我」、誰可以存取：「所有人」（後端會自行用通行碼／白名單把關）
 * 5. 將產出的 `/exec` 網址貼進 TripCircle 網頁的「連線試算表」即可與親友同步共編！
 */

var SHEET_DEFS = {
  Circles: ['id', 'name', 'emoji', 'description', 'ownerEmail', 'allowedEmailsCsv', 'createdAt', 'updatedAt'],
  Spots: [
    'id', 'circleId', 'authorName', 'authorId', 'title', 'destination', 'category',
    'sourceUrl', 'imageUrl', 'summary', 'notes', 'address', 'hasCoords', 'lat', 'lng',
    'voterIdsJson', 'voteCount', 'createdAt', 'updatedAt',
  ],
  Comments: ['id', 'spotId', 'circleId', 'authorId', 'authorName', 'text', 'createdAt'],
  Trips: [
    'id', 'circleId', 'ownerId', 'title', 'destination', 'startDate', 'daysCount',
    'isPublicGuide', 'includeCodesInGuide', 'guideTokenHash',
    'scheduleJson', 'checklistJson', 'logisticsJson', 'createdAt', 'updatedAt', 'expensesJson',
  ],
  AuditLog: ['timestamp', 'action', 'actor', 'targetId', 'detail'],
};

var MAX_FAILED_ATTEMPTS = 8;
var LOCKOUT_SECONDS = 600;

/**
 * 0. 一鍵快速初始化（推薦首次使用！改完下方單引號內的通行碼後，點「儲存」再按一次「執行」即可）
 *    會一次完成：建立 5 個工作表 ＋ 產生隨機加密鹽值 ＋ 設定 SHA-256 親友通行碼
 */
function quickSetupTripCircle() {
  initTripCircle();
  setFamilyPasscode('trip-circle-2027');
}

/**
 * 1. 首次初始化：建立資料表、凍結標題列並產生隨機加鹽金鑰
 */
function initTripCircle() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEET_DEFS).forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
    }
    var headers = SHEET_DEFS[name];
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    }
  });

  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('PASSCODE_SALT')) {
    props.setProperty('PASSCODE_SALT', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  }
  var owner = Session.getEffectiveUser().getEmail();
  if (owner) {
    props.setProperty('OWNER_EMAIL', owner.toLowerCase());
  }
  Logger.log('TripCircle 初始化完成！擁有者：' + (owner || '未取得'));
}

/**
 * 2. 設定親友共編通行碼（只儲存 SHA-256 加鹽雜湊，絕不儲存明文密碼）
 *    使用方式：將下方 'CHANGE-ME-TO-YOUR-SECRET' 改成你的專屬通行碼後執行一次。
 */
function setFamilyPasscode(passcode) {
  var raw = typeof passcode === 'string' && passcode.trim() ? passcode.trim() : '';
  if (!raw || raw.length < 6) {
    throw new Error('請在呼叫參數填入至少 6 個字元的親友通行碼，例如：setFamilyPasscode("family-trip-2027")');
  }
  var props = PropertiesService.getScriptProperties();
  var salt = props.getProperty('PASSCODE_SALT');
  if (!salt) {
    initTripCircle();
    salt = props.getProperty('PASSCODE_SALT');
  }
  var hash = sha256Hex(salt + ':passcode:' + raw);
  props.setProperty('GLOBAL_PASSCODE_HASH', hash);
  Logger.log('親友通行碼雜湊已安全更新（已啟用 SHA-256 加鹽防護）。');
}

/**
 * 快速設定範例（請修改引號內密碼後點選「執行」setMyCustomPasscode）
 */
function setMyCustomPasscode() {
  setFamilyPasscode('trip-circle-2027');
}

/**
 * 3. （選填）設定 Google 登入 OAuth Client ID 以啟用 Email 白名單驗證
 */
function setGoogleClientId(clientId) {
  var props = PropertiesService.getScriptProperties();
  props.setProperty('GOOGLE_CLIENT_ID', String(clientId || '').trim());
  Logger.log('Google Client ID 已更新。');
}

function doGet() {
  return jsonResponse({
    ok: true,
    service: 'TripCircle Google Sheets API',
    apiVersion: 2,
    authConfigured: Boolean(PropertiesService.getScriptProperties().getProperty('GLOBAL_PASSCODE_HASH')),
    googleLoginConfigured: Boolean(PropertiesService.getScriptProperties().getProperty('GOOGLE_CLIENT_ID')),
  });
}

function doPost(e) {
  try {
    var rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var payload = JSON.parse(rawBody);
    var action = String(payload.action || '').trim();

    if (action === 'ping') {
      return jsonResponse({
        ok: true,
        apiVersion: 2,
        googleClientId: PropertiesService.getScriptProperties().getProperty('GOOGLE_CLIENT_ID') || '',
      });
    }

    // 安全鎖 2：唯讀長輩手冊路由（獨立 guideToken，完全隔離其他資料表且禁止寫入）
    if (action === 'getPublicGuide') {
      return jsonResponse(handleGetPublicGuide(payload));
    }

    // 安全鎖 1：防暴力破解限流 + 雙重身分驗證
    var authResult = verifyCaller(payload);
    if (!authResult.ok) {
      return jsonResponse({ ok: false, error: authResult.error });
    }
    var actor = authResult.actor;

    if (action === 'bootstrap') {
      return jsonResponse(handleBootstrap(actor));
    }
    if (action === 'unfurlUrl') {
      return jsonResponse(handleUnfurlUrl(payload.url, actor));
    }
    if (action === 'extractItinerary') {
      return jsonResponse(handleExtractItinerary(payload.url, actor));
    }

    // 安全鎖 3：所有寫入操作一律加上 ScriptLock 避免親友同時操作互相覆蓋
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      switch (action) {
        case 'createCircle':
          return jsonResponse(handleCreateCircle(payload, actor));
        case 'updateCircle':
          return jsonResponse(handleUpdateCircle(payload, actor));
        case 'updateCircleAccess':
          return jsonResponse(handleUpdateCircleAccess(payload, actor));
        case 'deleteCircle':
          return jsonResponse(handleDeleteCircle(payload, actor));
        case 'addSpot':
          return jsonResponse(handleAddSpot(payload, actor));
        case 'updateSpot':
          return jsonResponse(handleUpdateSpot(payload, actor));
        case 'toggleVote':
          return jsonResponse(handleToggleVote(payload, actor));
        case 'deleteSpot':
          return jsonResponse(handleDeleteSpot(payload, actor));
        case 'addComment':
          return jsonResponse(handleAddComment(payload, actor));
        case 'deleteComment':
          return jsonResponse(handleDeleteComment(payload, actor));
        case 'saveTrip':
          return jsonResponse(handleSaveTrip(payload, actor));
        case 'togglePublicGuide':
          return jsonResponse(handleTogglePublicGuide(payload, actor));
        case 'deleteTrip':
          return jsonResponse(handleDeleteTrip(payload, actor));
        default:
          return jsonResponse({ ok: false, error: '不支援的操作指令：' + action });
      }
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({ ok: false, error: err && err.message ? err.message : '伺服器處理失敗。' });
  }
}

// --- 安全性與工具函式 ---

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function sha256Hex(input) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, input, Utilities.Charset.UTF_8);
  var out = '';
  for (var i = 0; i < raw.length; i += 1) {
    var b = raw[i];
    if (b < 0) b += 256;
    var h = b.toString(16);
    out += h.length === 1 ? '0' + h : h;
  }
  return out;
}

function timingSafeEquals(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa.length !== sb.length || sa.length === 0) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i += 1) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function sanitizeCell(value, maxLen) {
  var limit = maxLen || 500;
  var s = String(value === undefined || value === null ? '' : value).trim().slice(0, limit);
  if (!s) return '';
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function unsanitizeCell(value) {
  var s = String(value === undefined || value === null ? '' : value);
  if (s.length >= 2 && s[0] === "'" && /^[=+\-@\t\r]/.test(s[1])) {
    return s.slice(1);
  }
  return s;
}

function sanitizeHttpUrl(rawUrl) {
  var s = String(rawUrl || '').trim();
  if (!s || s.length > 2000) return '';
  if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(s)) return '';
  if (/^https?:\/\/[^/]*@/i.test(s)) return '';
  return s;
}

function isBlockedHostname(urlStr) {
  var match = String(urlStr || '').match(/^https?:\/\/([^/:?#]+)/i);
  if (!match) return true;
  var host = match[1].toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  var ipMatch = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipMatch) {
    var a = Number(ipMatch[1]);
    var b = Number(ipMatch[2]);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (host === '::1' || host === '::' || host.indexOf('fe80:') === 0 || host.indexOf('fc') === 0 || host.indexOf('fd') === 0) {
    return true;
  }
  return false;
}

function recordAuthFailure() {
  var cache = CacheService.getScriptCache();
  var count = Number(cache.get('auth_fail_count') || '0') + 1;
  cache.put('auth_fail_count', String(count), LOCKOUT_SECONDS);
  if (count >= MAX_FAILED_ATTEMPTS) {
    cache.put('auth_locked', '1', LOCKOUT_SECONDS);
  }
}

function clearAuthFailures() {
  var cache = CacheService.getScriptCache();
  cache.remove('auth_fail_count');
  cache.remove('auth_locked');
}

function verifyCaller(payload) {
  var cache = CacheService.getScriptCache();
  if (cache.get('auth_locked') === '1') {
    return { ok: false, error: '驗證失敗次數過多，系統已暫時鎖定 10 分鐘以防暴力猜測。' };
  }

  var props = PropertiesService.getScriptProperties();
  var salt = props.getProperty('PASSCODE_SALT') || '';
  var savedHash = props.getProperty('GLOBAL_PASSCODE_HASH') || '';
  var ownerEmail = (props.getProperty('OWNER_EMAIL') || '').toLowerCase();
  var clientId = props.getProperty('GOOGLE_CLIENT_ID') || '';

  // 路徑 A：驗證 Google 登入 id_token（若前端有傳入）
  if (payload.idToken) {
    try {
      var tokenResp = UrlFetchApp.fetch(
        'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(String(payload.idToken)),
        { muteHttpExceptions: true },
      );
      if (tokenResp.getResponseCode() === 200) {
        var info = JSON.parse(tokenResp.getContentText());
        var audOk = !clientId || info.aud === clientId;
        var emailVerified = String(info.email_verified) === 'true';
        var email = String(info.email || '').toLowerCase();
        if (audOk && emailVerified && email) {
          var isOwner = ownerEmail && email === ownerEmail;
          var inWhitelist = isOwner || isEmailInAnyCircle(email);
          if (inWhitelist) {
            clearAuthFailures();
            return {
              ok: true,
              actor: {
                id: email,
                email: email,
                name: sanitizeCell(info.name || email.split('@')[0], 40),
                isOwner: Boolean(isOwner),
              },
            };
          }
          recordAuthFailure();
          return { ok: false, error: '此 Google 帳號（' + email + '）尚未被加入任何旅遊圈白名單。' };
        }
      }
    } catch (e) {
      // Fall through to passcode check
    }
  }

  // 路徑 B：驗證 SHA-256 加鹽親友通行碼
  if (!savedHash) {
    return {
      ok: false,
      error: '尚未設定親友通行碼，請先於 Apps Script 執行 setMyCustomPasscode() 或 setFamilyPasscode()。',
    };
  }
  var givenPasscode = typeof payload.passcode === 'string' ? payload.passcode.trim() : '';
  if (!givenPasscode) {
    return { ok: false, error: '請輸入親友通行碼以存取雲端試算表。' };
  }
  var computedHash = sha256Hex(salt + ':passcode:' + givenPasscode);
  if (!timingSafeEquals(computedHash, savedHash)) {
    recordAuthFailure();
    return { ok: false, error: '親友通行碼錯誤，請確認後再試。' };
  }
  clearAuthFailures();
  var displayName = sanitizeCell(payload.displayName || '旅伴', 40) || '旅伴';
  var memberId = sanitizeCell(payload.memberId || displayName, 60) || 'member';
  return {
    ok: true,
    actor: {
      id: 'pass:' + memberId,
      email: '',
      name: displayName,
      isOwner: true,
    },
  };
}

function getTable(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    initTripCircle();
    sheet = ss.getSheetByName(name);
  }
  var headers = SHEET_DEFS[name];
  var lastCol = sheet.getLastColumn();
  if (sheet.getLastRow() > 0 && lastCol < headers.length) {
    sheet.getRange(1, lastCol + 1, 1, headers.length - lastCol).setValues([headers.slice(lastCol)]);
  }
  var values = sheet.getDataRange().getValues();
  var rows = [];
  for (var r = 1; r < values.length; r += 1) {
    var rowObj = { _rowIndex: r + 1 };
    var hasId = false;
    for (var c = 0; c < headers.length; c += 1) {
      var val = c < values[r].length ? values[r][c] : '';
      if (headers[c] === 'id' && String(val || '').trim()) hasId = true;
      rowObj[headers[c]] = val;
    }
    if (hasId || name === 'AuditLog') rows.push(rowObj);
  }
  return { sheet: sheet, headers: headers, rows: rows };
}

function appendRowObj(sheet, headers, obj) {
  var row = headers.map(function (h) {
    return obj[h] !== undefined ? obj[h] : '';
  });
  sheet.appendRow(row);
}

function updateRowObj(sheet, headers, rowIndex, obj) {
  var row = headers.map(function (h) {
    return obj[h] !== undefined ? obj[h] : '';
  });
  sheet.getRange(rowIndex, 1, 1, headers.length).setValues([row]);
}

function deleteRowsByIndices(sheet, indices) {
  indices.sort(function (a, b) {
    return b - a;
  });
  for (var i = 0; i < indices.length; i += 1) {
    sheet.deleteRow(indices[i]);
  }
}

function logAudit(action, actor, targetId, detail) {
  var t = getTable('AuditLog');
  appendRowObj(t.sheet, t.headers, {
    timestamp: new Date().toISOString(),
    action: sanitizeCell(action, 40),
    actor: sanitizeCell(actor.email || actor.name, 80),
    targetId: sanitizeCell(targetId, 80),
    detail: sanitizeCell(detail, 200),
  });
}

function isEmailInAnyCircle(email) {
  var circles = getTable('Circles').rows;
  for (var i = 0; i < circles.length; i += 1) {
    var allowed = String(circles[i].allowedEmailsCsv || '').toLowerCase().split(',');
    for (var j = 0; j < allowed.length; j += 1) {
      if (allowed[j].trim() === email) return true;
    }
  }
  return false;
}

function parseJsonSafe(raw, fallback) {
  try {
    return JSON.parse(String(raw || ''));
  } catch (e) {
    return fallback;
  }
}

function newId(prefix) {
  return prefix + '-' + Utilities.getUuid().slice(0, 8);
}

// --- 業務資料路由 ---

function handleBootstrap(actor) {
  var circles = getTable('Circles').rows
    .filter(function (c) {
      if (actor.isOwner || !actor.email) return true;
      var csv = String(c.allowedEmailsCsv || '').toLowerCase();
      return String(c.ownerEmail || '').toLowerCase() === actor.email || csv.indexOf(actor.email) >= 0;
    })
    .map(function (c) {
      return {
        id: String(c.id),
        name: unsanitizeCell(c.name),
        emoji: unsanitizeCell(c.emoji) || '🧭',
        description: unsanitizeCell(c.description),
        allowedEmailsCsv: unsanitizeCell(c.allowedEmailsCsv),
        createdAt: String(c.createdAt || ''),
      };
    });

  var allowedCircleIds = {};
  circles.forEach(function (c) {
    allowedCircleIds[c.id] = true;
  });

  var spots = getTable('Spots').rows
    .filter(function (s) {
      return allowedCircleIds[String(s.circleId)];
    })
    .map(function (s) {
      var voters = parseJsonSafe(s.voterIdsJson, []);
      if (!Array.isArray(voters)) voters = [];
      return {
        id: String(s.id),
        circleId: String(s.circleId),
        authorName: unsanitizeCell(s.authorName),
        authorId: String(s.authorId || ''),
        title: unsanitizeCell(s.title),
        destination: unsanitizeCell(s.destination),
        category: String(s.category || 'sight'),
        sourceUrl: sanitizeHttpUrl(unsanitizeCell(s.sourceUrl)),
        imageUrl: sanitizeHttpUrl(unsanitizeCell(s.imageUrl)),
        summary: unsanitizeCell(s.summary),
        notes: unsanitizeCell(s.notes),
        address: unsanitizeCell(s.address),
        hasCoords: String(s.hasCoords) === 'true' || s.hasCoords === true,
        lat: Number(s.lat) || 0,
        lng: Number(s.lng) || 0,
        voterIds: voters,
        voteCount: voters.length,
        createdAt: String(s.createdAt || ''),
      };
    });

  var comments = getTable('Comments').rows
    .filter(function (cm) {
      return allowedCircleIds[String(cm.circleId)];
    })
    .map(function (cm) {
      return {
        id: String(cm.id),
        spotId: String(cm.spotId),
        circleId: String(cm.circleId),
        authorId: String(cm.authorId || ''),
        authorName: unsanitizeCell(cm.authorName),
        text: unsanitizeCell(cm.text),
        createdAt: String(cm.createdAt || ''),
      };
    });

  var trips = getTable('Trips').rows
    .filter(function (tr) {
      return allowedCircleIds[String(tr.circleId)];
    })
    .map(function (tr) {
      var days = parseJsonSafe(tr.scheduleJson, []);
      if (!Array.isArray(days)) days = [];
      return {
        id: String(tr.id),
        circleId: String(tr.circleId),
        ownerId: String(tr.ownerId || ''),
        title: unsanitizeCell(tr.title),
        destination: unsanitizeCell(tr.destination),
        startDate: unsanitizeCell(tr.startDate),
        daysCount: Math.max(Number(tr.daysCount) || 1, days.length),
        isPublicGuide: String(tr.isPublicGuide) === 'true' || tr.isPublicGuide === true,
        includeCodesInGuide: String(tr.includeCodesInGuide) === 'true' || tr.includeCodesInGuide === true,
        days: days,
        checklist: parseJsonSafe(tr.checklistJson, []),
        logistics: parseJsonSafe(tr.logisticsJson, []),
        expenses: parseJsonSafe(tr.expensesJson, []),
        updatedAt: String(tr.updatedAt || ''),
      };
    });

  return {
    ok: true,
    apiVersion: 2,
    actor: actor,
    data: { circles: circles, spots: spots, comments: comments, trips: trips },
  };
}

function handleCreateCircle(payload, actor) {
  var name = sanitizeCell(payload.name, 60);
  if (!name) return { ok: false, error: '請輸入旅遊圈名稱。' };
  var now = new Date().toISOString();
  var id = newId('cir');
  var t = getTable('Circles');
  var obj = {
    id: id,
    name: name,
    emoji: sanitizeCell(payload.emoji || '🧭', 16),
    description: sanitizeCell(payload.description || '', 160),
    ownerEmail: actor.email || 'owner',
    allowedEmailsCsv: sanitizeCell(payload.allowedEmailsCsv || actor.email || '', 500),
    createdAt: now,
    updatedAt: now,
  };
  appendRowObj(t.sheet, t.headers, obj);
  logAudit('createCircle', actor, id, name);
  return { ok: true, id: id };
}

function handleUpdateCircle(payload, actor) {
  var id = String(payload.circleId || payload.id || '').trim();
  var name = sanitizeCell(payload.name, 60);
  if (!id || !name) return { ok: false, error: '缺少旅遊圈 ID 或名稱。' };
  var t = getTable('Circles');
  var row = t.rows.find(function (r) {
    return String(r.id) === id;
  });
  if (!row) return { ok: false, error: '找不到旅遊圈。' };
  row.name = name;
  row.emoji = sanitizeCell(payload.emoji || '🧭', 16);
  row.description = sanitizeCell(payload.description || '', 160);
  row.ownerEmail = sanitizeCell(row.ownerEmail || '', 120);
  row.allowedEmailsCsv = sanitizeCell(row.allowedEmailsCsv || '', 500);
  row.updatedAt = new Date().toISOString();
  updateRowObj(t.sheet, t.headers, row._rowIndex, row);
  logAudit('updateCircle', actor, id, name);
  return { ok: true };
}

function handleUpdateCircleAccess(payload, actor) {
  var id = String(payload.circleId || '').trim();
  var t = getTable('Circles');
  var row = t.rows.find(function (r) {
    return String(r.id) === id;
  });
  if (!row) return { ok: false, error: '找不到旅遊圈。' };
  row.allowedEmailsCsv = sanitizeCell(payload.allowedEmailsCsv || '', 500);
  row.updatedAt = new Date().toISOString();
  updateRowObj(t.sheet, t.headers, row._rowIndex, row);
  logAudit('updateCircleAccess', actor, id, 'Updated email whitelist');
  return { ok: true };
}

function handleDeleteCircle(payload, actor) {
  var circleId = String(payload.circleId || '').trim();
  var cTable = getTable('Circles');
  var cMatches = cTable.rows.filter(function (r) {
    return String(r.id) === circleId;
  }).map(function (r) {
    return r._rowIndex;
  });
  if (cMatches.length === 0) return { ok: false, error: '找不到旅遊圈。' };

  var trTable = getTable('Trips');
  deleteRowsByIndices(
    trTable.sheet,
    trTable.rows.filter(function (r) { return String(r.circleId) === circleId; }).map(function (r) { return r._rowIndex; }),
  );
  var cmTable = getTable('Comments');
  deleteRowsByIndices(
    cmTable.sheet,
    cmTable.rows.filter(function (r) { return String(r.circleId) === circleId; }).map(function (r) { return r._rowIndex; }),
  );
  var spTable = getTable('Spots');
  deleteRowsByIndices(
    spTable.sheet,
    spTable.rows.filter(function (r) { return String(r.circleId) === circleId; }).map(function (r) { return r._rowIndex; }),
  );
  deleteRowsByIndices(cTable.sheet, cMatches);
  logAudit('deleteCircle', actor, circleId, 'Cascaded delete');
  return { ok: true };
}

function handleAddSpot(payload, actor) {
  var s = payload.spot || {};
  var circleId = String(s.circleId || '').trim();
  var title = sanitizeCell(s.title, 120);
  if (!circleId || !title) return { ok: false, error: '缺少旅遊圈或靈感名稱。' };
  var now = new Date().toISOString();
  var id = newId('spt');
  var hasCoords = Boolean(s.hasCoords && isFinite(Number(s.lat)) && isFinite(Number(s.lng)));
  var t = getTable('Spots');
  appendRowObj(t.sheet, t.headers, {
    id: id,
    circleId: sanitizeCell(circleId, 60),
    authorName: sanitizeCell(actor.name, 40),
    authorId: sanitizeCell(actor.id, 80),
    title: title,
    destination: sanitizeCell(s.destination || '未分類地區', 60),
    category: sanitizeCell(s.category || 'sight', 24),
    sourceUrl: sanitizeCell(sanitizeHttpUrl(s.sourceUrl), 2000),
    imageUrl: sanitizeCell(sanitizeHttpUrl(s.imageUrl), 2000),
    summary: sanitizeCell(s.summary || '', 400),
    notes: sanitizeCell(s.notes || '', 1000),
    address: sanitizeCell(s.address || '', 200),
    hasCoords: hasCoords ? 'true' : 'false',
    lat: hasCoords ? Number(s.lat) : 0,
    lng: hasCoords ? Number(s.lng) : 0,
    voterIdsJson: JSON.stringify([actor.id]),
    voteCount: 1,
    createdAt: now,
    updatedAt: now,
  });
  logAudit('addSpot', actor, id, title);
  return { ok: true, id: id };
}

function handleUpdateSpot(payload, actor) {
  var s = payload.spot || {};
  var spotId = String(payload.spotId || s.id || '').trim();
  var title = sanitizeCell(s.title, 120);
  if (!spotId || !title) return { ok: false, error: '缺少靈感 ID 或名稱。' };
  var t = getTable('Spots');
  var row = t.rows.find(function (r) {
    return String(r.id) === spotId;
  });
  if (!row) return { ok: false, error: '找不到此靈感卡片。' };
  var hasCoords = Boolean(s.hasCoords && isFinite(Number(s.lat)) && isFinite(Number(s.lng)));
  row.circleId = sanitizeCell(row.circleId || '', 60);
  row.authorName = sanitizeCell(row.authorName || '', 40);
  row.authorId = sanitizeCell(row.authorId || '', 80);
  row.title = title;
  row.destination = sanitizeCell(s.destination || '未分類地區', 60);
  row.category = sanitizeCell(s.category || 'sight', 24);
  row.sourceUrl = sanitizeCell(sanitizeHttpUrl(s.sourceUrl), 2000);
  row.imageUrl = sanitizeCell(sanitizeHttpUrl(s.imageUrl), 2000);
  row.summary = sanitizeCell(s.summary || '', 400);
  row.notes = sanitizeCell(s.notes || '', 1000);
  row.address = sanitizeCell(s.address || '', 200);
  row.hasCoords = hasCoords ? 'true' : 'false';
  row.lat = hasCoords ? Number(s.lat) : 0;
  row.lng = hasCoords ? Number(s.lng) : 0;
  row.updatedAt = new Date().toISOString();
  updateRowObj(t.sheet, t.headers, row._rowIndex, row);
  logAudit('updateSpot', actor, spotId, title);
  return { ok: true };
}

function handleToggleVote(payload, actor) {
  var spotId = String(payload.spotId || '').trim();
  var t = getTable('Spots');
  var row = t.rows.find(function (r) {
    return String(r.id) === spotId;
  });
  if (!row) return { ok: false, error: '找不到此靈感卡片。' };
  var voters = parseJsonSafe(row.voterIdsJson, []);
  if (!Array.isArray(voters)) voters = [];
  var idx = voters.indexOf(actor.id);
  if (idx >= 0) {
    voters.splice(idx, 1);
  } else if (voters.length < 100) {
    voters.push(actor.id);
  }
  row.voterIdsJson = JSON.stringify(voters);
  row.voteCount = voters.length;
  row.updatedAt = new Date().toISOString();
  updateRowObj(t.sheet, t.headers, row._rowIndex, row);
  return { ok: true, voterIds: voters, voteCount: voters.length };
}

function handleDeleteSpot(payload, actor) {
  var spotId = String(payload.spotId || '').trim();
  var spTable = getTable('Spots');
  var spMatches = spTable.rows.filter(function (r) { return String(r.id) === spotId; }).map(function (r) { return r._rowIndex; });
  if (spMatches.length === 0) return { ok: false, error: '找不到此靈感。' };
  var cmTable = getTable('Comments');
  deleteRowsByIndices(
    cmTable.sheet,
    cmTable.rows.filter(function (r) { return String(r.spotId) === spotId; }).map(function (r) { return r._rowIndex; }),
  );
  deleteRowsByIndices(spTable.sheet, spMatches);
  logAudit('deleteSpot', actor, spotId, 'Deleted spot & comments');
  return { ok: true };
}

function handleAddComment(payload, actor) {
  var spotId = String(payload.spotId || '').trim();
  var circleId = String(payload.circleId || '').trim();
  var text = sanitizeCell(payload.text, 500);
  if (!spotId || !circleId || !text) return { ok: false, error: '留言內容不得為空。' };
  var id = newId('cmt');
  var t = getTable('Comments');
  appendRowObj(t.sheet, t.headers, {
    id: id,
    spotId: sanitizeCell(spotId, 60),
    circleId: sanitizeCell(circleId, 60),
    authorId: sanitizeCell(actor.id, 80),
    authorName: sanitizeCell(actor.name, 40),
    text: text,
    createdAt: new Date().toISOString(),
  });
  return { ok: true, id: id };
}

function handleDeleteComment(payload, actor) {
  var commentId = String(payload.commentId || '').trim();
  var cmTable = getTable('Comments');
  var rows = cmTable.rows.filter(function (r) { return String(r.id) === commentId; }).map(function (r) { return r._rowIndex; });
  if (rows.length > 0) deleteRowsByIndices(cmTable.sheet, rows);
  logAudit('deleteComment', actor, commentId, 'Deleted comment');
  return { ok: true };
}

function handleSaveTrip(payload, actor) {
  var tr = payload.trip || {};
  var t = getTable('Trips');
  var now = new Date().toISOString();
  var existingId = String(tr.id || '').trim();
  var existing = existingId
    ? t.rows.find(function (r) { return String(r.id) === existingId; })
    : null;

  var safeDaysJson = safeJsonForSheet(Array.isArray(tr.days) ? tr.days : [], 48000);
  var safeChkJson = safeJsonForSheet(Array.isArray(tr.checklist) ? tr.checklist : [], 48000);
  var safeLogJson = safeJsonForSheet(Array.isArray(tr.logistics) ? tr.logistics : [], 48000);
  var safeExpJson = safeJsonForSheet(Array.isArray(tr.expenses) ? tr.expenses : [], 48000);

  if (existing) {
    existing.title = sanitizeCell(tr.title || existing.title, 100);
    existing.destination = sanitizeCell(tr.destination || existing.destination, 60);
    existing.startDate = sanitizeCell(tr.startDate || '', 12);
    existing.daysCount = Math.max(1, Math.min(90, Number(tr.daysCount) || 1));
    existing.scheduleJson = safeDaysJson;
    existing.checklistJson = safeChkJson;
    existing.logisticsJson = safeLogJson;
    existing.expensesJson = safeExpJson;
    existing.updatedAt = now;
    updateRowObj(t.sheet, t.headers, existing._rowIndex, existing);
    return { ok: true, id: existing.id, expensesSaved: true };
  }

  var id = newId('trp');
  appendRowObj(t.sheet, t.headers, {
    id: id,
    circleId: sanitizeCell(tr.circleId || '', 60),
    ownerId: sanitizeCell(actor.id, 80),
    title: sanitizeCell(tr.title || '共同出遊計畫', 100),
    destination: sanitizeCell(tr.destination || '未分類', 60),
    startDate: sanitizeCell(tr.startDate || '', 12),
    daysCount: Math.max(1, Math.min(90, Number(tr.daysCount) || 1)),
    isPublicGuide: 'false',
    includeCodesInGuide: 'false',
    guideTokenHash: '',
    scheduleJson: safeDaysJson,
    checklistJson: safeChkJson,
    logisticsJson: safeLogJson,
    createdAt: now,
    updatedAt: now,
    expensesJson: safeExpJson,
  });
  logAudit('createTrip', actor, id, tr.title || '');
  return { ok: true, id: id, expensesSaved: true };
}

function handleTogglePublicGuide(payload, actor) {
  var tripId = String(payload.tripId || '').trim();
  var enable = Boolean(payload.enable);
  var includeCodes = Boolean(payload.includeCodesInGuide);
  var t = getTable('Trips');
  var row = t.rows.find(function (r) { return String(r.id) === tripId; });
  if (!row) return { ok: false, error: '找不到此出遊計畫。' };

  var salt = PropertiesService.getScriptProperties().getProperty('PASSCODE_SALT') || '';
  var newToken = '';
  if (enable) {
    newToken = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    row.isPublicGuide = 'true';
    row.includeCodesInGuide = includeCodes ? 'true' : 'false';
    row.guideTokenHash = sha256Hex(salt + ':guide:' + newToken);
  } else {
    row.isPublicGuide = 'false';
    row.includeCodesInGuide = 'false';
    row.guideTokenHash = '';
  }
  row.updatedAt = new Date().toISOString();
  updateRowObj(t.sheet, t.headers, row._rowIndex, row);
  logAudit('togglePublicGuide', actor, tripId, enable ? 'Published guide' : 'Revoked guide');
  return { ok: true, isPublicGuide: enable, includeCodesInGuide: includeCodes, guideToken: newToken };
}

function handleDeleteTrip(payload, actor) {
  var tripId = String(payload.tripId || '').trim();
  var t = getTable('Trips');
  var rows = t.rows.filter(function (r) { return String(r.id) === tripId; }).map(function (r) { return r._rowIndex; });
  if (rows.length > 0) deleteRowsByIndices(t.sheet, rows);
  logAudit('deleteTrip', actor, tripId, 'Deleted trip');
  return { ok: true };
}

/**
 * 安全鎖 2：獨立唯讀手冊查詢（免通行碼，僅驗證單趟 guideToken）
 */
function handleGetPublicGuide(payload) {
  var tripId = String(payload.tripId || '').trim();
  var guideToken = String(payload.guideToken || '').trim();
  if (!tripId || !guideToken || guideToken.length < 10) {
    return { ok: false, error: '手冊連結無效或缺少存取碼。' };
  }
  var t = getTable('Trips');
  var row = t.rows.find(function (r) { return String(r.id) === tripId; });
  if (!row || String(row.isPublicGuide) !== 'true') {
    return { ok: false, error: '此出遊手冊尚未公開或已被主辦人關閉。' };
  }
  var salt = PropertiesService.getScriptProperties().getProperty('PASSCODE_SALT') || '';
  var computed = sha256Hex(salt + ':guide:' + guideToken);
  if (!timingSafeEquals(computed, String(row.guideTokenHash || ''))) {
    return { ok: false, error: '手冊驗證碼無效或已更新，請向主辦人索取最新連結。' };
  }

  var includeCodes = String(row.includeCodesInGuide) === 'true';
  var logistics = parseJsonSafe(row.logisticsJson, []);
  if (!Array.isArray(logistics)) logistics = [];
  var sanitizedLogistics = logistics.map(function (item) {
    return {
      id: String(item.id || ''),
      kind: String(item.kind || 'reservation'),
      title: String(item.title || ''),
      dateTimeLabel: String(item.dateTimeLabel || ''),
      confirmationCode: includeCodes ? String(item.confirmationCode || '') : '',
      address: String(item.address || ''),
      notes: String(item.notes || ''),
    };
  });

  var days = parseJsonSafe(row.scheduleJson, []);
  if (!Array.isArray(days)) days = [];

  // 嚴格只回傳單趟公開資訊，絕不回傳 checklist、ownerId、circleId 或任何靈感庫資料
  return {
    ok: true,
    guide: {
      title: unsanitizeCell(row.title),
      destination: unsanitizeCell(row.destination),
      startDate: unsanitizeCell(row.startDate),
      daysCount: Math.max(Number(row.daysCount) || 1, days.length),
      days: days,
      logistics: sanitizedLogistics,
    },
  };
}

/**
 * 安全鎖 4：網址預覽擷取器（阻擋私有網段與危險協定，逐跳檢查轉址）
 */
function handleUnfurlUrl(rawUrl) {
  var safe = sanitizeHttpUrl(rawUrl);
  if (!safe || isBlockedHostname(safe)) {
    return { ok: false, error: '不支援的網址格式或內部網路位址。' };
  }

  var current = safe;
  try {
    var resp = null;
    for (var hop = 0; hop <= 3; hop += 1) {
      resp = UrlFetchApp.fetch(current, {
        muteHttpExceptions: true,
        followRedirects: false,
        headers: {
          'User-Agent': 'TripCircleLinkPreview/1.0',
          Accept: 'text/html,application/xhtml+xml',
        },
      });
      var code = resp.getResponseCode();
      if (code >= 300 && code < 400) {
        var headers = resp.getAllHeaders();
        var loc = headers.Location || headers.location || '';
        if (!loc || hop === 3) break;
        if (!/^https?:\/\//i.test(loc)) break;
        if (!sanitizeHttpUrl(loc) || isBlockedHostname(loc)) break;
        current = loc;
        continue;
      }
      break;
    }
    var html = resp ? String(resp.getContentText() || '').slice(0, 150000) : '';
    var title = extractMeta(html, 'og:title') || extractTitle(html);
    var summary = extractMeta(html, 'og:description') || extractMeta(html, 'description');
    var rawImg =
      extractMeta(html, 'og:image') ||
      extractMeta(html, 'og:image:secure_url') ||
      extractMeta(html, 'twitter:image') ||
      extractMeta(html, 'twitter:image:src');
    var resolvedImg = resolveRelativeHttpUrl(current, rawImg);
    var imageUrl = !isBlockedHostname(resolvedImg) ? sanitizeHttpUrl(resolvedImg) : '';
    return {
      ok: true,
      meta: {
        title: sanitizeCell(title, 120),
        summary: sanitizeCell(summary, 400),
        imageUrl: imageUrl,
        finalUrl: sanitizeHttpUrl(current),
      },
    };
  } catch (e) {
    return { ok: false, error: '該網站目前阻擋自動擷取，您可直接手動填入標題儲存。' };
  }
}

function resolveRelativeHttpUrl(baseUrl, rawCandidate) {
  var c = String(rawCandidate || '').trim();
  if (!c) return '';
  if (/^https?:\/\//i.test(c)) return c;
  if (/^\/\//.test(c)) return 'https:' + c;
  var baseMatch = String(baseUrl || '').match(/^(https?:\/\/[^/?#]+)(\/[^?#]*)?/i);
  if (!baseMatch) return '';
  var origin = baseMatch[1];
  if (c.charAt(0) === '/') return origin + c;
  var path = baseMatch[2] || '/';
  var dir = path.slice(0, path.lastIndexOf('/') + 1);
  return origin + dir + c;
}

function extractMeta(html, key) {
  var esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  var r1 = new RegExp('<meta[^>]+(?:property|name)=["\']' + esc + '["\'][^>]+content=["\']([^"\']+)["\']', 'i');
  var r2 = new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']' + esc + '["\']', 'i');
  var m = html.match(r1) || html.match(r2);
  return m ? m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim() : '';
}

function extractTitle(html) {
  var m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

function safeJsonForSheet(arr, maxLen) {
  var limit = maxLen || 48000;
  var source = Array.isArray(arr) ? arr : [];
  var encoded = JSON.stringify(source);
  if (encoded.length <= limit) return encoded;

  // Progressively compact long stop notes/transportNotes without breaking valid JSON
  var levels = [
    { notesMax: 120, transportMax: 90 },
    { notesMax: 40, transportMax: 60 },
    { notesMax: 0, transportMax: 40 },
  ];
  for (var lv = 0; lv < levels.length; lv += 1) {
    var cfg = levels[lv];
    var compacted = source.map(function (item) {
      if (!item || !Array.isArray(item.stops)) return item;
      return {
        dayNumber: item.dayNumber,
        title: String(item.title || '').slice(0, 100),
        stops: item.stops.map(function (st) {
          var copy = {};
          Object.keys(st || {}).forEach(function (k) {
            copy[k] = st[k];
          });
          if (typeof copy.notes === 'string') {
            copy.notes = cfg.notesMax > 0 ? copy.notes.slice(0, cfg.notesMax) : '';
          }
          if (typeof copy.transportNote === 'string') {
            copy.transportNote = cfg.transportMax > 0 ? copy.transportNote.slice(0, cfg.transportMax) : '';
          }
          return copy;
        }),
      };
    });
    encoded = JSON.stringify(compacted);
    if (encoded.length <= limit) return encoded;
  }

  // Final safety fallback: trim tail items so JSON always stays valid
  var trimmed = source.slice();
  while (trimmed.length > 0) {
    trimmed.pop();
    encoded = JSON.stringify(trimmed);
    if (encoded.length <= limit) return encoded;
  }
  return '[]';
}

function extractCleanTextFromHtml(html) {
  var raw = String(html || '');
  if (!raw) return '';
  var stripped = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|iframe|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|blockquote|dt|dd)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, '  ')
    .replace(/<[^>]+>/g, '');

  var named = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    ndash: '–',
    mdash: '—',
    hellip: '…',
    rarr: '→',
    larr: '←',
  };

  var decoded = stripped
    .replace(/&([a-zA-Z]+);/g, function (full, name) {
      var key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(named, key) ? named[key] : full;
    })
    .replace(/&#(\d+);/g, function (full, num) {
      var code = Number(num);
      return code >= 9 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, function (full, hex) {
      var code = parseInt(hex, 16);
      return code >= 9 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    });

  return decoded
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(function (line) {
      return line.replace(/[ \t\u00A0]+/g, ' ').trim();
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 安全鎖 4 延伸：旅行社團體行程純文字擷取器（逐跳驗證轉址、阻擋內部網段、回傳結構化純文字）
 */
function handleExtractItinerary(rawUrl) {
  var safe = sanitizeHttpUrl(rawUrl);
  if (!safe || isBlockedHostname(safe)) {
    return { ok: false, error: '不支援的網址格式或內部網路位址。' };
  }

  var current = safe;
  try {
    var resp = null;
    for (var hop = 0; hop <= 3; hop += 1) {
      resp = UrlFetchApp.fetch(current, {
        muteHttpExceptions: true,
        followRedirects: false,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; TripCircleItineraryImporter/1.0)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
        },
      });
      var code = resp.getResponseCode();
      if (code >= 300 && code < 400) {
        var headers = resp.getAllHeaders();
        var loc = headers.Location || headers.location || '';
        if (!loc || hop === 3) break;
        if (!/^https?:\/\//i.test(loc)) break;
        if (!sanitizeHttpUrl(loc) || isBlockedHostname(loc)) break;
        current = loc;
        continue;
      }
      break;
    }

    var finalCode = resp ? resp.getResponseCode() : 0;
    if (!resp || finalCode < 200 || finalCode >= 400) {
      return {
        ok: false,
        error: '該網站目前回應 HTTP ' + finalCode + '，可能阻擋自動抓取，請改用下方「直接貼上行程文字」功能即可立即解析！',
      };
    }

    var html = String(resp.getContentText() || '').slice(0, 450000);
    var title = extractMeta(html, 'og:title') || extractTitle(html);
    var fullText = extractCleanTextFromHtml(html);

    var focusedText = fullText;
    if (fullText.length > 40000) {
      var markerMatch = fullText.match(/(?:參考航班|每日行程|行程說明|第\s*0?1\s*(?:[~～\-－]\s*\d+\s*)?天|Day\s*0?1\b)/i);
      var idx = markerMatch && typeof markerMatch.index === 'number' ? markerMatch.index : -1;
      if (idx > 3000) {
        focusedText = fullText.slice(0, 1500) + '\n' + fullText.slice(Math.max(1500, idx - 1200), idx + 38000);
      } else {
        focusedText = fullText.slice(0, 40000);
      }
    }

    return {
      ok: true,
      title: sanitizeCell(title, 150),
      finalUrl: sanitizeHttpUrl(current),
      text: focusedText,
    };
  } catch (e) {
    return {
      ok: false,
      error: '該網站目前阻擋自動抓取，請改用下方「直接貼上行程文字」功能即可立即解析！',
    };
  }
}
