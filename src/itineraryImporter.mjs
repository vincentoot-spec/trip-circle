import { sanitizeHttpUrl } from './securityUtils.mjs';
import { classifyCategory, detectDestination } from './smartClassifier.mjs';

const AGENCY_SUFFIX_RE =
  /\s*[-–—|｜]\s*(?:丘山行|雄獅旅遊|可樂旅遊|東南旅遊|鳳凰旅遊|山富旅遊|晴天旅遊|加利利旅遊|太一國際旅行社|五福旅遊|百威旅遊|易遊網).*$/i;

const FLIGHT_SECTION_RE =
  /^[■◆●★▶►•\-–—\s]*(?:參考航班|航班資訊|航班時刻|去回程航班|預計航班|搭機資訊|Flight\s*Info)/i;

const ITINERARY_SECTION_RE =
  /^[■◆●★▶►•\-–—\s]*(?:每日行程|行程說明|詳細行程|行程介紹|行程表|行程內容|旅遊行程|Daily\s*Itinerary)/i;

const STOP_SECTION_RE =
  /^[■◆●★▶►•\-–—\s]*(?:注\s*\/?\s*意\s*\/?\s*事\s*\/?\s*項|注意事項|取消規定|退費規定|費用說明|費用包含|費用不包含|團費說明|報名須知|報名方式|相關活動|推薦行程|延伸閱讀|You may(?:be)? also like|Related (?:Posts|Tours|Activities)|聯絡我們|隱私權政策)(?:\s|$|[:：])/i;

const IATA_FLIGHT_RE = /\b(?:[A-Z]{2}|[A-Z]\d|\d[A-Z])\s?\d{2,4}\b/g;
const TIME_RE = /\d{1,2}:\d{2}/;
const PLACEHOLDER_HOTEL_RE =
  /^(?:機上|豪華客機|飛機上|夜宿機上|溫暖的家|可愛的家|甜蜜的家|自理|敬請自理|無|X|-|—|\/)$/i;
const PLACEHOLDER_HOTEL_CONTAINS_RE = /豪華客機|夜宿機上|溫暖的家|甜蜜的家|機上休息/;

const DEFAULT_STOP_SLOTS = ['08:30', '10:30', '13:00', '15:30', '17:30', '18:30'];

const NAMED_ENTITIES = {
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

function decodeHtmlEntities(input) {
  return String(input || '')
    .replace(/&([a-zA-Z]+);/g, (full, name) => {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : full;
    })
    .replace(/&#(\d+);/g, (full, num) => {
      const code = Number(num);
      if (Number.isInteger(code) && code >= 0x09 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return full;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (full, hex) => {
      const code = parseInt(hex, 16);
      if (Number.isInteger(code) && code >= 0x09 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return full;
    });
}

/**
 * Strips scripts, navigation, footer, and HTML tags while preserving
 * line breaks at block boundaries so day headers remain on their own lines.
 */
export function cleanAgencyHtmlToText(html) {
  const raw = String(html || '');
  if (!raw) return '';
  const stripped = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|iframe|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|blockquote|dt|dd)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, '  ')
    .replace(/<[^>]+>/g, '');

  return decodeHtmlEntities(stripped)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00A0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function truncateText(text, maxLen) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 1)).trim()}…`;
}

function extractDepartureDate(lines, limitIdx) {
  const scanLimit = Math.min(lines.length, Math.max(limitIdx, 40));
  const dateRe = /(20\d{2})\s*[/.\-年]\s*(\d{1,2})\s*[/.\-月]\s*(\d{1,2})\s*日?/;
  const parseMatch = (m) => {
    if (!m) return '';
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };

  for (let i = 0; i < scanLimit; i += 1) {
    if (/出發|梯次|日期|團期/.test(lines[i])) {
      const hit = parseMatch(lines[i].match(dateRe));
      if (hit) return hit;
    }
  }
  for (let i = 0; i < scanLimit; i += 1) {
    const hit = parseMatch(lines[i].match(dateRe));
    if (hit) return hit;
  }
  return '';
}

function cleanAgencyTitle(rawTitle) {
  return String(rawTitle || '')
    .replace(/\s+/g, ' ')
    .replace(AGENCY_SUFFIX_RE, '')
    .trim()
    .slice(0, 100);
}

function inferTitleFromLines(lines) {
  for (const line of lines.slice(0, 20)) {
    if (FLIGHT_SECTION_RE.test(line) || ITINERARY_SECTION_RE.test(line)) break;
    if (/^第\s*0?\d+/.test(line) || /^(?:Day|DAY|D)\s*0?\d+/i.test(line)) break;
    if (line.length < 4 || line.length > 80) continue;
    if (/^https?:\/\//i.test(line)) continue;
    if (/^20\d{2}[/.\-年]/.test(line)) continue;
    if (/[>＞/／].*[>＞/／]/.test(line) && line.length < 45) continue;
    if (/^(?:首頁|活動介紹|行程列表|聯絡我們|登入|註冊)/.test(line)) continue;
    return cleanAgencyTitle(line);
  }
  return '';
}

function isFlightLine(line, section) {
  const flightCodes = line.match(IATA_FLIGHT_RE) || [];
  const hasFlightCode = flightCodes.some((c) => !/^(?:D|NO)\d{1,2}$/i.test(c.trim()));
  const hasTime = TIME_RE.test(line);
  const hasFlightKeyword = /航空|起飛|抵達|飛行|直飛|轉機/.test(line);

  if (hasFlightCode && (hasTime || hasFlightKeyword)) return true;
  if (section === 'flights' && hasTime && /航空|機場|桃園|松山|高雄|起飛|抵達|飛行|第\s*\d+\s*天/.test(line)) {
    return true;
  }
  return false;
}

function parseFlightEntry(line, seqIdx) {
  const cleaned = line.replace(/^[•●◆■★▶►\-–—]\s*/, '').trim();
  const dayMatch = cleaned.match(/^(?:第\s*0?(\d{1,2})\s*天|(?:Day|DAY|D)\s*0?(\d{1,2}))\s*[:：\-–—.]?\s*(.*)$/i);
  const dayNum = dayMatch ? Number(dayMatch[1] || dayMatch[2]) : 0;
  const dayLabel = dayNum > 0 ? `Day ${dayNum}` : '';
  const body = (dayMatch && dayMatch[3] ? dayMatch[3] : cleaned).trim();

  const codes = [...new Set((body.match(IATA_FLIGHT_RE) || []).map((c) => c.replace(/\s+/g, '')))];
  const airlineMatch = body.match(/([\u4e00-\u9fffA-Za-z]+航空)/);
  const airline = airlineMatch ? airlineMatch[1] : '航班';

  let title = '';
  if (codes.length > 0) {
    title = `${airline} ${codes.join(' / ')}`;
  } else {
    title = airline !== '航班' ? airline : body.slice(0, 60);
  }

  let routeTime = body;
  if (airlineMatch) {
    routeTime = routeTime.replace(airlineMatch[0], '');
  }
  for (const code of codes) {
    routeTime = routeTime.replace(new RegExp(code.replace(/(\w{2})(\d+)/, '$1\\s?$2'), 'g'), '');
  }
  routeTime = routeTime
    .replace(/\([^)]*團費[^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\s*[:：\-–—/]+\s*/, '')
    .trim();

  const dateTimeLabel = truncateText(
    dayLabel ? `${dayLabel} · ${routeTime || body}` : (routeTime || body),
    140,
  );
  const sig = `${dayNum}|${codes.join(',')}|${(body.match(/\d{1,2}:\d{2}/g) || []).join(',')}`;

  return {
    sig,
    dayNum,
    entry: {
      id: `imp-flight-${seqIdx}`,
      kind: 'flight',
      title: truncateText(title, 90),
      dateTimeLabel,
      confirmationCode: '',
      address: '',
      notes: truncateText(cleaned, 240),
    },
  };
}

function matchDayHeader(line, lastMaxDay) {
  let startDay = 0;
  let endDay = 0;
  let headline = '';

  const zhWithHeadline = line.match(
    /^(?:[●◆■★▶►•【\[]\s*)?第\s*0?(\d{1,2})\s*(?:[~～\-－至到]\s*(?:第\s*)?0?(\d{1,2})\s*)?(?:天|日)(?:[】\]])?(?:\s*[:：\-–—.、|/]\s*|\s+)(.+)$/,
  );
  const zhStandalone = !zhWithHeadline
    ? line.match(
        /^(?:[●◆■★▶►•【\[]\s*)?第\s*0?(\d{1,2})\s*(?:[~～\-－至到]\s*(?:第\s*)?0?(\d{1,2})\s*)?(?:天|日)(?:[】\]])?\s*$/,
      )
    : null;
  const enMatch = !zhWithHeadline && !zhStandalone
    ? line.match(
        /^(?:[●◆■★▶►•【\[]\s*)?(?:Day|DAY|day|D)\s*0?(\d{1,2})\s*(?:[~～\-－]\s*(?:Day|DAY|D)?\s*0?(\d{1,2}))?(?:[】\]])?(?:(?:\s*[:：\-–—.、|/]\s*|\s+)(.+)|\s*)$/,
      )
    : null;

  const m = zhWithHeadline || zhStandalone || enMatch;
  if (!m) return null;

  startDay = Number(m[1]);
  endDay = m[2] ? Number(m[2]) : startDay;
  headline = (m[3] || '').trim();

  if (!Number.isInteger(startDay) || startDay < 1 || startDay > 90) return null;
  if (!Number.isInteger(endDay) || endDay < startDay || endDay - startDay > 5) return null;
  if (lastMaxDay > 0) {
    if (startDay > lastMaxDay + 5 || endDay <= lastMaxDay) return null;
  }

  return { startDay, endDay, headline };
}

function isMealOrHotelLine(line) {
  return /(?:餐食|餐點|膳食|旅館|住宿|飯店|酒店|下榻|Hotel)\s*[:：]/i.test(line)
    || /早餐\s*[/／:：].*(?:午餐|晚餐)/.test(line);
}

function isPlaceholderHotel(name) {
  const cleaned = String(name || '').trim();
  if (!cleaned) return true;
  if (PLACEHOLDER_HOTEL_RE.test(cleaned)) return true;
  if (PLACEHOLDER_HOTEL_CONTAINS_RE.test(cleaned)) return true;
  return false;
}

function extractDayDetails(bodyLines) {
  let mealsText = '';
  let hotelName = '';
  let stayNote = '';
  const narrative = [];

  for (const rawLine of bodyLines) {
    let line = rawLine.trim();
    if (!line) continue;

    // Extract hotel inline or standalone (e.g. "餐食：... 旅館：Sercotel Hotel Rosellon")
    const hotelMatch = line.match(/(?:旅館|住宿|飯店|酒店|下榻|Hotel)\s*[:：]\s*(.+)$/i);
    if (hotelMatch) {
      const rawHotel = hotelMatch[1]
        .replace(/^[•\s]+/, '')
        .replace(/[。；;，,\s]+$/, '')
        .replace(/\s*(?:或同級|（或同級）|\(或同級\))\s*$/g, '（或同級）')
        .trim();
      if (rawHotel) {
        if (isPlaceholderHotel(rawHotel)) {
          stayNote = rawHotel;
        } else if (!hotelName) {
          hotelName = truncateText(rawHotel, 100);
        }
      }
      line = line.slice(0, hotelMatch.index).trim();
      if (!line) continue;
    }

    const mealMatch = line.match(/^(?:餐食|餐點|膳食)\s*[:：]\s*(.+)$/);
    if (mealMatch) {
      const cleanedMeal = mealMatch[1].replace(/\s+/g, ' ').trim();
      if (cleanedMeal && !mealsText) {
        mealsText = truncateText(`🍽️ ${cleanedMeal}`, 140);
      }
      continue;
    }
    if (!mealsText && /早餐\s*[/／:：].*(?:午餐|晚餐)/.test(line)) {
      mealsText = truncateText(`🍽️ ${line.replace(/\s+/g, ' ').trim()}`, 140);
      continue;
    }

    narrative.push(line);
  }

  return {
    mealsText,
    hotelName,
    stayNote,
    bodySummary: truncateText(narrative.join(' '), 260),
  };
}

const PURE_DATE_LINE_RE =
  /^(?:20\d{2}\s*[/.\-年]\s*)?\d{1,2}\s*[/.\-月]\s*\d{1,2}\s*日?(?:\s*[（(][一二三四五六日天週周MonTueWedThuFriSatSun\s]+[）)])?\s*$/i;
const LEADING_DATE_RE =
  /^(?:20\d{2}\s*[/.\-年]\s*)?\d{1,2}\s*[/.\-月]\s*\d{1,2}\s*日?(?:\s*[（(][一二三四五六日天週周MonTueWedThuFriSatSun\s]+[）)])?\s*[:：\-–—•]?\s*/i;

function isPureDateLine(line) {
  return PURE_DATE_LINE_RE.test(String(line || '').trim());
}

function parseDateTokenToIso(line) {
  const m = String(line || '').match(/(20\d{2})\s*[/.\-年]\s*(\d{1,2})\s*[/.\-月]\s*(\d{1,2})\s*日?/);
  if (!m) return '';
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function splitRouteHeadline(headline) {
  const cleanHeadline = String(headline || '')
    .replace(/\s+/g, ' ')
    .replace(LEADING_DATE_RE, '')
    .trim();
  if (!cleanHeadline) {
    return { segments: [], distanceHint: '' };
  }

  // Extract trailing distance or duration hints such as (步程約21.2km)
  const hintMatch = cleanHeadline.match(/[（(][^）)]*(?:km|公里|步程|小時|分鐘|車程|航程)[^）)]*[）)]/i);
  const distanceHint = hintMatch ? hintMatch[0].replace(/^[（(]|[）)]$/g, '').trim() : '';

  // Strip phase prefix such as "聖雅各之路D1:" for clean stop splitting
  let routePart = cleanHeadline.replace(/^[^:：]{1,20}[DＤ]\d+\s*[:：]\s*/i, '');
  if (hintMatch) {
    routePart = routePart.replace(hintMatch[0], '');
  }

  const parts = routePart
    .split(/\s*(?:➔|→|➡|➜|➤|▶|✈️|✈|—|–|－|～|~)\s*|\s+-\s+|(?<=[\u4e00-\u9fff])-\s*|\s*-(?=[\u4e00-\u9fff])/)
    .map((seg) => seg.replace(/^[\s:：、，,]+|[\s:：、，,]+$/g, '').trim())
    .filter((seg) => seg && seg.length <= 80);

  const unique = [];
  for (const part of parts) {
    if (!unique.includes(part)) unique.push(part);
  }
  return { segments: unique, distanceHint };
}

function classifyStopCategory(title) {
  if (/朝聖|健行|步道|步程|徒步|登山|出發|返抵|搭機|自由活動/.test(title)) {
    return 'experience';
  }
  return classifyCategory(title);
}

function isBareOriginLabel(seg) {
  return /^(?:台北|臺北|桃園|松山|高雄|小港|台灣|臺灣)(?:機場|桃園機場)?$/.test(String(seg || '').trim());
}

function buildDayStops({ dayNum, segments, distanceHint, mealsText, bodySummary, hotelName, destination, sourceUrl }) {
  const maxRouteStops = 6;
  const trimmedSegs = segments.slice(0, maxRouteStops);
  const overflow = segments.length > maxRouteStops ? segments.slice(maxRouteStops).join(' → ') : '';
  const combinedNotes = truncateText(
    [overflow ? `其餘停靠：${overflow}` : '', bodySummary].filter(Boolean).join(' '),
    260,
  );
  const primaryTransport = truncateText(
    [distanceHint, mealsText].filter(Boolean).join(' · '),
    140,
  );

  const stops = trimmedSegs.map((segTitle, idx) => {
    const category = classifyStopCategory(segTitle);
    return {
      id: `imp-d${dayNum}-s${idx + 1}`,
      spotId: '',
      title: truncateText(segTitle, 100),
      category,
      destination,
      timeSlot: DEFAULT_STOP_SLOTS[idx] || `${String(Math.min(22, 8 + idx * 2)).padStart(2, '0')}:30`,
      durationMins: category === 'stay' ? 60 : 90,
      transportNote: idx === 0 ? primaryTransport : '',
      notes: idx === 0 ? combinedNotes : '',
      address: '',
      placeId: '',
      sourceUrl,
      hasCoords: false,
      lat: 0,
      lng: 0,
      locked: false,
    };
  });

  if (stops.length === 0) {
    stops.push({
      id: `imp-d${dayNum}-s1`,
      spotId: '',
      title: `Day ${dayNum} 團體行程`,
      category: 'experience',
      destination,
      timeSlot: '09:00',
      durationMins: 120,
      transportNote: primaryTransport,
      notes: combinedNotes,
      address: '',
      placeId: '',
      sourceUrl,
      hasCoords: false,
      lat: 0,
      lng: 0,
      locked: false,
    });
  }

  if (hotelName) {
    stops.push({
      id: `imp-d${dayNum}-stay`,
      spotId: '',
      title: hotelName,
      category: 'stay',
      destination,
      timeSlot: '19:30',
      durationMins: 60,
      transportNote: '團體安排住宿',
      notes: '',
      address: '',
      placeId: '',
      sourceUrl,
      hasCoords: false,
      lat: 0,
      lng: 0,
      locked: false,
    });
  }

  return stops;
}

function aggregateHotelLogistics(hotelNights) {
  if (hotelNights.length === 0) return [];
  const merged = [];
  for (const item of hotelNights) {
    const prev = merged[merged.length - 1];
    if (prev && prev.name.toLowerCase() === item.name.toLowerCase() && item.dayNum === prev.endDay + 1) {
      prev.endDay = item.dayNum;
    } else {
      merged.push({ name: item.name, startDay: item.dayNum, endDay: item.dayNum });
    }
  }
  return merged.map((h, idx) => ({
    id: `imp-hotel-${idx + 1}`,
    kind: 'hotel',
    title: h.name,
    dateTimeLabel: h.startDay === h.endDay ? `Day ${h.startDay} 入住` : `Day ${h.startDay}–${h.endDay} 入住`,
    confirmationCode: '',
    address: h.name,
    notes: '旅行社行程表安排住宿',
  }));
}

/**
 * Parses a Taiwanese or international travel agency itinerary (plain text or HTML)
 * into TripCircle's day-by-day schedule and flight/hotel logistics arrays.
 */
export function parseAgencyItineraryText(rawInput, options = {}) {
  const safeSourceUrl = sanitizeHttpUrl(options.sourceUrl || '');
  const rawStr = String(rawInput || '');
  const normalizedText = /<(?:div|p|html|body|section|article|table|li|h[1-6])\b/i.test(rawStr)
    ? cleanAgencyHtmlToText(rawStr)
    : rawStr.replace(/\r\n?/g, '\n');

  const lines = normalizedText
    .split('\n')
    .map((line) => line.replace(/[ \t\u00A0]+/g, ' ').trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return {
      ok: false,
      error: '請貼上旅行社行程文字或網址後再進行解析。',
      title: '',
      destination: '',
      startDate: '',
      daysCount: 0,
      days: [],
      logistics: [],
      sourceUrl: safeSourceUrl,
      summaryStats: { daysCount: 0, stopsCount: 0, flightsCount: 0, hotelsCount: 0 },
    };
  }

  let section = 'preamble';
  const flights = [];
  const flightSigs = new Set();
  const dayBlocks = [];
  let currentBlock = null;
  let awaitingHeadline = false;
  let firstDayLineIdx = lines.length;
  let lastMaxDay = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (dayBlocks.length > 0 && STOP_SECTION_RE.test(line)) {
      break;
    }

    if (FLIGHT_SECTION_RE.test(line)) {
      section = 'flights';
      currentBlock = null;
      awaitingHeadline = false;
      continue;
    }

    if (ITINERARY_SECTION_RE.test(line)) {
      section = 'itinerary';
      awaitingHeadline = false;
      continue;
    }

    // Check flights before day headers so "第01 天：土耳其航空 TK25 ..." never becomes a day block
    if (isFlightLine(line, section) && (section === 'flights' || dayBlocks.length === 0 || /航空/.test(line))) {
      const parsedFlight = parseFlightEntry(line, flights.length + 1);
      if (!flightSigs.has(parsedFlight.sig)) {
        flightSigs.add(parsedFlight.sig);
        flights.push(parsedFlight);
      }
      continue;
    }

    const dayHeader = matchDayHeader(line, lastMaxDay);
    if (dayHeader) {
      if (firstDayLineIdx === lines.length) firstDayLineIdx = i;
      section = 'itinerary';
      lastMaxDay = Math.max(lastMaxDay, dayHeader.endDay);
      currentBlock = {
        startDay: dayHeader.startDay,
        endDay: dayHeader.endDay,
        headline: dayHeader.headline,
        bodyLines: [],
      };
      dayBlocks.push(currentBlock);
      awaitingHeadline = !dayHeader.headline;
      continue;
    }

    if (currentBlock) {
      if (awaitingHeadline && isPureDateLine(line)) {
        if (!currentBlock.dateIso) currentBlock.dateIso = parseDateTokenToIso(line);
        continue;
      }
      if (awaitingHeadline && !isMealOrHotelLine(line)) {
        currentBlock.headline = line;
        awaitingHeadline = false;
      } else {
        awaitingHeadline = false;
        currentBlock.bodyLines.push(line);
      }
    }
  }

  if (dayBlocks.length === 0) {
    return {
      ok: false,
      error: '未偵測到每日行程（例如「第1天」「Day 1」），請確認貼上的文字包含完整每日行程表。',
      title: cleanAgencyTitle(options.fallbackTitle || ''),
      destination: '',
      startDate: '',
      daysCount: 0,
      days: [],
      logistics: [],
      sourceUrl: safeSourceUrl,
      summaryStats: { daysCount: 0, stopsCount: 0, flightsCount: 0, hotelsCount: 0 },
    };
  }

  const startDate = extractDepartureDate(lines, firstDayLineIdx) || dayBlocks[0]?.dateIso || '';
  const rawTitle = cleanAgencyTitle(options.fallbackTitle || '') || inferTitleFromLines(lines);
  const destinationSource = [
    rawTitle,
    ...dayBlocks.slice(0, 5).map((b) => b.headline),
  ].join(' ');
  const detectedDest = detectDestination(destinationSource, safeSourceUrl);
  const destination = detectedDest !== '待分類地區' ? detectedDest : '共同出遊';

  const flightByDay = new Map();
  for (const f of flights) {
    if (f.dayNum > 0) {
      const existing = flightByDay.get(f.dayNum) || [];
      existing.push(`${f.entry.title} ${f.entry.dateTimeLabel}`.trim());
      flightByDay.set(f.dayNum, existing);
    }
  }

  const dayMap = new Map();
  const hotelNights = [];

  for (let bIdx = 0; bIdx < dayBlocks.length; bIdx += 1) {
    const block = dayBlocks[bIdx];
    const isLastBlock = bIdx === dayBlocks.length - 1;
    const details = extractDayDetails(block.bodyLines);
    const { segments, distanceHint } = splitRouteHeadline(block.headline);
    const headlineText = block.headline || `Day ${block.startDay}`;

    if (block.endDay > block.startDay) {
      const isDepartureRange = block.startDay === 1 && block.endDay - block.startDay === 1;
      const isReturnRange = !isDepartureRange && (
        isLastBlock || /台北|臺北|桃園|高雄|返抵|溫暖的家|甜蜜的家/.test(headlineText)
      );

      if (isDepartureRange) {
        const originSeg = segments.length > 0 && isBareOriginLabel(segments[0]) ? segments[0] : '';
        const arrivalSeg = segments.length > 1 ? segments[1] : '';
        const day1Flight = flightByDay.get(1)?.[0] || '';
        const day1Title = originSeg && arrivalSeg
          ? `${originSeg} ✈ ${arrivalSeg}（搭機出發）`
          : '集合出發／搭機前往';

        dayMap.set(1, {
          dayNumber: 1,
          title: 'Day 1 · 出發／搭機前往目的地',
          stops: [{
            id: 'imp-d1-s1',
            spotId: '',
            title: truncateText(day1Title, 100),
            category: 'experience',
            destination,
            timeSlot: '20:00',
            durationMins: 120,
            transportNote: truncateText(day1Flight || '夜宿機上', 140),
            notes: '搭乘國際航班出發，夜宿機上。',
            address: '',
            placeId: '',
            sourceUrl: safeSourceUrl,
            hasCoords: false,
            lat: 0,
            lng: 0,
            locked: false,
          }],
        });

        const day2Segs = originSeg ? segments.slice(1) : segments;
        dayMap.set(2, {
          dayNumber: 2,
          title: `Day 2 · ${headlineText}`,
          stops: buildDayStops({
            dayNum: 2,
            segments: day2Segs,
            distanceHint,
            mealsText: details.mealsText,
            bodySummary: details.bodySummary,
            hotelName: details.hotelName,
            destination,
            sourceUrl: safeSourceUrl,
          }),
        });
        if (details.hotelName) hotelNights.push({ dayNum: 2, name: details.hotelName });
      } else if (isReturnRange) {
        const outboundSegs = segments.filter((seg, sIdx) => !(sIdx === segments.length - 1 && isBareOriginLabel(seg)));
        dayMap.set(block.startDay, {
          dayNumber: block.startDay,
          title: `Day ${block.startDay} · ${headlineText}`,
          stops: buildDayStops({
            dayNum: block.startDay,
            segments: outboundSegs,
            distanceHint,
            mealsText: details.mealsText,
            bodySummary: details.bodySummary,
            hotelName: details.hotelName,
            destination,
            sourceUrl: safeSourceUrl,
          }),
        });
        if (details.hotelName) hotelNights.push({ dayNum: block.startDay, name: details.hotelName });

        const startDayFlights = flightByDay.get(block.startDay) || [];
        const endDayFlights = flightByDay.get(block.endDay) || [];
        const returnFlight =
          endDayFlights[endDayFlights.length - 1]
          || startDayFlights[startDayFlights.length - 1]
          || '';
        for (let d = block.startDay + 1; d <= block.endDay; d += 1) {
          dayMap.set(d, {
            dayNumber: d,
            title: `Day ${d} · 返抵台灣（溫暖的家）`,
            stops: [{
              id: `imp-d${d}-s1`,
              spotId: '',
              title: '返抵台灣／平安回家',
              category: 'experience',
              destination,
              timeSlot: '18:00',
              durationMins: 60,
              transportNote: truncateText(returnFlight || '班機抵達溫暖的家', 140),
              notes: details.stayNote || '平安返抵，圓滿結束旅程。',
              address: '',
              placeId: '',
              sourceUrl: safeSourceUrl,
              hasCoords: false,
              lat: 0,
              lng: 0,
              locked: false,
            }],
          });
        }
      } else {
        dayMap.set(block.startDay, {
          dayNumber: block.startDay,
          title: `Day ${block.startDay} · ${headlineText}`,
          stops: buildDayStops({
            dayNum: block.startDay,
            segments,
            distanceHint,
            mealsText: details.mealsText,
            bodySummary: details.bodySummary,
            hotelName: details.hotelName,
            destination,
            sourceUrl: safeSourceUrl,
          }),
        });
        if (details.hotelName) hotelNights.push({ dayNum: block.startDay, name: details.hotelName });

        for (let d = block.startDay + 1; d <= block.endDay; d += 1) {
          dayMap.set(d, {
            dayNumber: d,
            title: `Day ${d} · 續行：${headlineText}`,
            stops: [{
              id: `imp-d${d}-s1`,
              spotId: '',
              title: truncateText(headlineText, 100),
              category: classifyStopCategory(headlineText),
              destination,
              timeSlot: '09:30',
              durationMins: 120,
              transportNote: details.mealsText,
              notes: details.bodySummary,
              address: '',
              placeId: '',
              sourceUrl: safeSourceUrl,
              hasCoords: false,
              lat: 0,
              lng: 0,
              locked: false,
            }],
          });
          if (details.hotelName) hotelNights.push({ dayNum: d, name: details.hotelName });
        }
      }
    } else {
      const dayNum = block.startDay;
      dayMap.set(dayNum, {
        dayNumber: dayNum,
        title: `Day ${dayNum} · ${headlineText}`,
        stops: buildDayStops({
          dayNum,
          segments,
          distanceHint,
          mealsText: details.mealsText,
          bodySummary: details.bodySummary,
          hotelName: details.hotelName,
          destination,
          sourceUrl: safeSourceUrl,
        }),
      });
      if (details.hotelName) hotelNights.push({ dayNum, name: details.hotelName });
    }
  }

  const maxDayNum = Math.min(90, Math.max(...dayMap.keys()));
  const days = [];
  for (let d = 1; d <= maxDayNum; d += 1) {
    if (dayMap.has(d)) {
      days.push(dayMap.get(d));
    } else {
      days.push({
        dayNumber: d,
        title: `Day ${d}`,
        stops: [],
      });
    }
  }

  const flightLogistics = flights.map((f) => f.entry);
  const hotelLogistics = aggregateHotelLogistics(hotelNights);
  const logistics = [...flightLogistics, ...hotelLogistics];
  const title = rawTitle || `${destination} ${days.length}日團體行程`;

  return {
    ok: true,
    error: '',
    title,
    destination,
    startDate,
    daysCount: days.length,
    days,
    logistics,
    sourceUrl: safeSourceUrl,
    summaryStats: {
      daysCount: days.length,
      stopsCount: days.reduce((sum, d) => sum + d.stops.length, 0),
      flightsCount: flightLogistics.length,
      hotelsCount: hotelLogistics.length,
    },
  };
}
