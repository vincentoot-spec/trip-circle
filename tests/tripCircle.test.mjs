import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  extractCoordsFromMapUrl,
  isBlockedHostname,
  isBlockedIpAddress,
  sanitizeHttpUrl,
  sanitizeSheetCell,
  unsanitizeSheetCell,
} from '../src/securityUtils.mjs';
import {
  buildSmartTripDraft,
  generateSmartSchedule,
  moveStopToIndex,
  optimizeSingleDayRoute,
  reconcileTripsWithSpots,
  totalRouteDistanceKm,
} from '../src/tripScheduler.mjs';
import {
  buildExpensesCsv,
  calculateExpenseSummary,
} from '../src/expenseSplitter.mjs';
import {
  addDaysIso,
  buildGeocodeQueries,
  buildTripIcs,
  clearGeocodeCacheForTests,
  computeFallbackLegs,
  describeWmoWeatherCode,
  findContextPlaceForStop,
  formatDurationMins,
  geocodeStopByName,
  isCoordInCountryBounds,
  isGeocodableStop,
  isStopOutOfScope,
  resolveGeoScopeSync,
  resolveStopGeoScope,
} from '../src/tripTools.mjs';
import {
  buildSpotFallbackCoverDataUri,
  clearSpotImageCacheForTests,
  detectCoverVisualTheme,
  enrichSpotsWithImages,
  extractDirectImageFromUrl,
  extractVisualTopics,
  findSpotImageCandidates,
  isGoodTravelPhotoCandidate,
  isUsableSpotImageUrl,
  resolveSpotCoverImage,
} from '../src/spotImageFinder.mjs';
import {
  autoClassifySpot,
  classifyCategory,
  detectDestination,
  extractUrlAndNote,
} from '../src/smartClassifier.mjs';
import {
  cleanAgencyHtmlToText,
  parseAgencyItineraryText,
} from '../src/itineraryImporter.mjs';
import { deflateRawSync } from 'node:zlib';
import {
  buildImportTemplate,
  cleanOcrExtractedText,
  extractFileForSpotLibrary,
  extractImageOcrContent,
  extractItineraryFromFile,
  extractPdfContent,
  parseCsvText,
  parseSpotListRows,
  parseTabularItineraryRows,
  reconstructPdfPageLines,
  reparseExtractedTextForSpotLibrary,
} from '../src/fileImporter.mjs';
import {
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
  packTripForSave,
  parseSpotVisitMeta,
  promoteBackupToDay,
  rerollGachaSlot,
  stashStopToBackup,
  swapBackupWithDayStop,
  tallyDatePoll,
  unpackTripFromSave,
  upsertPollOption,
} from '../src/retentionTools.mjs';

test('Formula injection defense neutralizes dangerous spreadsheet prefixes', () => {
  assert.equal(sanitizeSheetCell('=IMPORTXML("https://evil.example","//a")'), "'=IMPORTXML(\"https://evil.example\",\"//a\")");
  assert.equal(sanitizeSheetCell('+1+1'), "'+1+1");
  assert.equal(sanitizeSheetCell('-2+3'), "'-2+3");
  assert.equal(sanitizeSheetCell('@SUM(A1:A5)'), "'@SUM(A1:A5)");
  assert.equal(sanitizeSheetCell('京都清水寺散步'), '京都清水寺散步');
  assert.equal(unsanitizeSheetCell("'=SUM(A1)"), '=SUM(A1)');
  assert.equal(unsanitizeSheetCell('正常文字'), '正常文字');
});

test('XSS escaping and URL sanitization reject dangerous schemes', () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(sanitizeHttpUrl('file:///etc/passwd'), '');
  assert.equal(sanitizeHttpUrl('https://user:pass@example.com'), '');
  assert.equal(sanitizeHttpUrl('https://travel.example.com/spot'), 'https://travel.example.com/spot');
});

test('SSRF guard blocks private, loopback, link-local, metadata, and IPv4-mapped IPv6 addresses', () => {
  const blockedIps = [
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.10',
    '0.0.0.0',
    '::1',
    '::',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
  ];
  for (const ip of blockedIps) {
    assert.equal(isBlockedIpAddress(ip), true, `Expected ${ip} to be blocked`);
  }
  assert.equal(isBlockedIpAddress('8.8.8.8'), false);
  assert.equal(isBlockedIpAddress('2001:4860:4860::8888'), false);

  assert.equal(isBlockedHostname('localhost'), true);
  assert.equal(isBlockedHostname('metadata.google.internal'), true);
  assert.equal(isBlockedHostname('nas.local'), true);
  assert.equal(isBlockedHostname('travel.example.com'), false);
});

test('extractCoordsFromMapUrl parses Google Maps and OpenStreetMap coordinates cleanly', () => {
  assert.deepEqual(
    extractCoordsFromMapUrl('https://www.google.com/maps/place/Test/@25.033964,121.564468,17z'),
    { lat: 25.033964, lng: 121.564468 },
  );
  assert.deepEqual(
    extractCoordsFromMapUrl('https://www.google.com/maps/place/Pin/data=!3d35.0116!4d135.7681'),
    { lat: 35.0116, lng: 135.7681 },
  );
  assert.deepEqual(
    extractCoordsFromMapUrl('https://www.openstreetmap.org/#map=15/22.9997/120.2270'),
    { lat: 22.9997, lng: 120.227 },
  );
  assert.equal(extractCoordsFromMapUrl('https://www.google.com/maps/search/?api=1&query=Taipei'), null);
  assert.equal(extractCoordsFromMapUrl('javascript:alert(25.0,121.5)'), null);
});

test('optimizeSingleDayRoute shortens a zig-zag route and assigns ordered time slots', () => {
  const zigzag = [
    { id: '1', title: 'Stop A', category: 'sight', hasCoords: true, lat: 0.0, lng: 0.0 },
    { id: '2', title: 'Stop B', category: 'sight', hasCoords: true, lat: 0.0, lng: 0.3 },
    { id: '3', title: 'Stop C', category: 'sight', hasCoords: true, lat: 0.0, lng: 0.1 },
    { id: '4', title: 'Stop D', category: 'sight', hasCoords: true, lat: 0.0, lng: 0.2 },
  ];

  const beforeKm = totalRouteDistanceKm(zigzag);
  const optimized = optimizeSingleDayRoute(zigzag);
  const afterKm = totalRouteDistanceKm(optimized);

  assert.equal(optimized.length, 4);
  assert.ok(afterKm < beforeKm, `Expected ${afterKm} < ${beforeKm}`);
  assert.equal(optimized[0].timeSlot, '09:30');
  assert.deepEqual(
    optimized.map((s) => s.id),
    ['1', '3', '4', '2'],
  );
});

test('generateSmartSchedule clusters distant synthetic coordinates into separate days', () => {
  const spots = [
    { id: 'w1', title: 'West 1', destination: 'Area West', category: 'sight', voteCount: 5, hasCoords: true, lat: 1.0, lng: 1.0 },
    { id: 'w2', title: 'West 2', destination: 'Area West', category: 'food', voteCount: 3, hasCoords: true, lat: 1.01, lng: 1.01 },
    { id: 'e1', title: 'East 1', destination: 'Area East', category: 'sight', voteCount: 4, hasCoords: true, lat: 2.0, lng: 2.0 },
    { id: 'e2', title: 'East 2', destination: 'Area East', category: 'food', voteCount: 2, hasCoords: true, lat: 2.01, lng: 2.01 },
    { id: 'n1', title: 'Note Only', destination: 'Area East', category: 'shopping', voteCount: 1, hasCoords: false, lat: 0, lng: 0 },
  ];

  const days = generateSmartSchedule(spots, 2);
  assert.equal(days.length, 2);
  assert.ok(days[0].stops.some((s) => s.spotId === 'w1') && days[0].stops.some((s) => s.spotId === 'w2'));
  assert.ok(days[1].stops.some((s) => s.spotId === 'e1') && days[1].stops.some((s) => s.spotId === 'e2'));
});

test('optimizeSingleDayRoute preserves locked stops and timeSlots while sorting unlocked stops', () => {
  const stops = [
    { id: 'u1', title: 'Unlocked Far', category: 'sight', hasCoords: true, lat: 0.0, lng: 0.4, timeSlot: '09:00', locked: false },
    { id: 'lk', title: 'Reserved Lunch', category: 'food', hasCoords: true, lat: 0.0, lng: 0.2, timeSlot: '12:00', locked: true },
    { id: 'u2', title: 'Unlocked West', category: 'sight', hasCoords: true, lat: 0.0, lng: 0.0, timeSlot: '14:00', locked: false },
    { id: 'u3', title: 'Unlocked Mid', category: 'sight', hasCoords: true, lat: 0.0, lng: 0.1, timeSlot: '16:00', locked: false },
  ];

  const optimized = optimizeSingleDayRoute(stops);
  assert.equal(optimized.length, 4);
  assert.equal(optimized[1].id, 'lk');
  assert.equal(optimized[1].timeSlot, '12:00');
  assert.equal(optimized[1].locked, true);
  assert.deepEqual(
    optimized.map((s) => s.id),
    ['u2', 'lk', 'u3', 'u1'],
  );
});

test('calculateExpenseSummary handles multi-currency equal and custom splits with minimal transfers', () => {
  const expenses = [
    {
      id: 'e1',
      title: 'Hotel',
      amount: 10000,
      currency: 'JPY',
      rateToBase: 0.21,
      payer: 'Alice',
      splitMode: 'equal',
      participants: ['Alice', 'Bob', 'Carol'],
    },
    {
      id: 'e2',
      title: 'Dinner',
      amount: 900,
      currency: 'TWD',
      rateToBase: 1,
      payer: 'Bob',
      splitMode: 'custom',
      customShares: { Alice: 2, Bob: 1 },
    },
  ];

  const summary = calculateExpenseSummary(expenses);
  assert.equal(summary.totalBase, 3000);
  assert.equal(summary.byCurrency.JPY, 10000);
  assert.equal(summary.byCurrency.TWD, 900);

  // Alice paid 2100, share 700 + 600 = 1300 -> net +800
  // Bob paid 900, share 700 + 300 = 1000 -> net -100
  // Carol paid 0, share 700 -> net -700
  const byPerson = Object.fromEntries(summary.balances.map((b) => [b.person, b]));
  assert.equal(byPerson.Alice.net, 800);
  assert.equal(byPerson.Bob.net, -100);
  assert.equal(byPerson.Carol.net, -700);
  assert.equal(summary.transfers.length, 2);
  assert.deepEqual(summary.transfers[0], { from: 'Carol', to: 'Alice', amount: 700 });
  assert.deepEqual(summary.transfers[1], { from: 'Bob', to: 'Alice', amount: 100 });
});

test('buildExpensesCsv prepends UTF-8 BOM and neutralizes spreadsheet formula injection', () => {
  const csv = buildExpensesCsv('京都之旅', [
    {
      date: '2026-12-22',
      title: '=SUM(A1:A5)',
      category: 'food',
      payer: '@Alice',
      currency: 'TWD',
      amount: 300,
      rateToBase: 1,
      splitMode: 'equal',
      participants: ['Alice', 'Bob'],
      notes: '+malicious',
    },
  ]);

  assert.ok(csv.startsWith('\uFEFF'), 'Expected UTF-8 BOM prefix');
  assert.ok(csv.includes("'=SUM(A1:A5)"));
  assert.ok(csv.includes("'@Alice"));
  assert.ok(csv.includes("'+malicious"));
  assert.ok(csv.includes('結清建議'));
});

test('addDaysIso rolls over months/years in UTC and describeWmoWeatherCode maps codes cleanly', () => {
  assert.equal(addDaysIso('2026-12-30', 3), '2027-01-02');
  assert.equal(addDaysIso('2028-02-28', 1), '2028-02-29');
  assert.equal(addDaysIso('not-a-date', 2), '');
  assert.deepEqual(describeWmoWeatherCode(0), { emoji: '☀️', label: '晴朗' });
  assert.deepEqual(describeWmoWeatherCode(63), { emoji: '🌧️', label: '下雨' });
  assert.deepEqual(describeWmoWeatherCode(95), { emoji: '⛈️', label: '雷雨' });
});

test('buildTripIcs emits RFC 5545 CRLF events with escaped fields, GEO, and proper duration math', () => {
  const ics = buildTripIcs({
    id: 'trp-demo',
    title: '京都, 家族; 之旅',
    startDate: '2026-12-31',
    days: [
      {
        dayNumber: 1,
        stops: [
          {
            title: '清水寺, 參拜; 行程',
            timeSlot: '23:30',
            durationMins: 90,
            address: '京都市東山區',
            transportNote: '搭公車\n早點出門',
            hasCoords: true,
            lat: 34.9949,
            lng: 135.785,
          },
        ],
      },
    ],
  });

  assert.ok(ics.includes('\r\n'), 'Expected CRLF line endings');
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(ics.includes('X-WR-CALNAME:京都\\, 家族\\; 之旅'));
  assert.ok(ics.includes('SUMMARY:[Day 1] 清水寺\\, 參拜\\; 行程'));
  assert.ok(ics.includes('DTSTART:20261231T233000'));
  assert.ok(ics.includes('DTEND:20270101T010000'));
  assert.ok(ics.includes('GEO:34.9949;135.785'));
  assert.ok(ics.includes('搭公車\\n早點出門'));
});

test('computeFallbackLegs and formatDurationMins estimate multi-stop distances and durations accurately', () => {
  const stops = [
    { title: 'Start', hasCoords: true, lat: 0.0, lng: 0.0 },
    { title: 'NoCoords', hasCoords: false, lat: 0, lng: 0 },
    { title: 'End', hasCoords: true, lat: 0.0, lng: 0.1 },
  ];
  const driving = computeFallbackLegs(stops, 'driving');
  const walking = computeFallbackLegs(stops, 'foot');

  assert.equal(driving.source, 'straight');
  assert.ok(driving.totalKm > 10 && driving.totalKm < 12, `Expected ~11.1 km, got ${driving.totalKm}`);
  assert.ok(driving.legsByStopIndex[0] && driving.legsByStopIndex[0].straight === true);
  assert.ok(walking.totalDurationSec > driving.totalDurationSec);
  assert.equal(formatDurationMins(25 * 60), '約 25 分鐘');
  assert.equal(formatDurationMins(120 * 60), '約 2 小時');
  assert.equal(formatDurationMins(95 * 60), '約 1 小時 35 分');
});

test('extractUrlAndNote extracts URLs from messy LINE messages and strips trailing punctuation', () => {
  const parsed = extractUrlAndNote('• 這家超適合長輩！\nhttps://example.com/kyoto-lunch。記得提前訂位');
  assert.equal(parsed.url, 'https://example.com/kyoto-lunch');
  assert.equal(parsed.suggestedTitle, '這家超適合長輩！');
  assert.ok(parsed.textWithoutUrl.includes('記得提前訂位'));

  const blocked = extractUrlAndNote('javascript:alert(1)');
  assert.equal(blocked.url, '');
});

test('detectDestination and classifyCategory match Spain, Japan, and Taiwan travel examples accurately', () => {
  assert.equal(detectDestination('西班牙聖雅各朝聖之路 15天 - 丘山行'), '西班牙');
  assert.equal(classifyCategory('西班牙聖雅各朝聖之路 15天行程'), 'experience');

  assert.equal(detectDestination('京都嵐山必吃拉麵老店'), '京都');
  assert.equal(classifyCategory('京都嵐山必吃拉麵老店'), 'food');

  assert.equal(detectDestination('箱根溫泉飯店推薦', 'https://www.booking.com/hotel/jp/hakone.html'), '箱根');
  assert.equal(classifyCategory('箱根溫泉飯店推薦', 'https://www.booking.com/hotel/jp/hakone.html'), 'stay');

  assert.equal(detectDestination('台南安平伴手禮必買'), '台南');
  assert.equal(classifyCategory('台南安平伴手禮必買'), 'shopping');

  assert.equal(detectDestination('清水寺風景打卡'), '待分類地區');
  assert.equal(classifyCategory('清水寺風景打卡'), 'sight');
});

test('autoClassifySpot prioritizes reverse geocode and falls back to LINE text when scraping fails', () => {
  const fromGeo = autoClassifySpot({
    rawInput: 'https://maps.google.com/?q=35.0116,135.7681',
    meta: { title: '京都錦市場美食' },
    coords: { lat: 35.0116, lng: 135.7681 },
    reverseGeo: { destination: '京都', address: '日本京都府京都市中京區' },
  });
  assert.equal(fromGeo.destination, '京都');
  assert.equal(fromGeo.category, 'food');
  assert.equal(fromGeo.hasCoords, true);
  assert.equal(fromGeo.address, '日本京都府京都市中京區');

  const fromLine = autoClassifySpot({
    rawInput: '【朋友推薦】花蓮太魯閣超平緩步道\nhttps://www.facebook.com/share/p/abc123/\n適合帶爸媽慢慢走',
    meta: null,
    coords: null,
    reverseGeo: null,
  });
  assert.equal(fromLine.title, '【朋友推薦】花蓮太魯閣超平緩步道');
  assert.equal(fromLine.destination, '花蓮');
  assert.equal(fromLine.category, 'experience');
  assert.ok(fromLine.notes.includes('適合帶爸媽慢慢走'));
  assert.equal(fromLine.hasCoords, false);
});

test('moveStopToIndex reorders stops across arbitrary positions without mutating input', () => {
  const original = ['A', 'B', 'C', 'D'];
  assert.deepEqual(moveStopToIndex(original, 3, 0), ['D', 'A', 'B', 'C']);
  assert.deepEqual(moveStopToIndex(original, 0, 2), ['B', 'C', 'A', 'D']);
  assert.deepEqual(moveStopToIndex(original, 1, 99), ['A', 'C', 'D', 'B']);
  assert.deepEqual(original, ['A', 'B', 'C', 'D']);
});

test('reconcileTripsWithSpots syncs updated coords and metadata while preserving trip-only fields', () => {
  const spots = [
    {
      id: 'spt-1',
      title: '大溪和平老街（新）',
      category: 'sight',
      destination: '桃園',
      sourceUrl: 'https://example.com/daxi',
      hasCoords: true,
      lat: 24.8832,
      lng: 121.2877,
      address: '桃園市大溪區和平路',
    },
  ];
  const trips = [
    {
      id: 'trp-1',
      days: [
        {
          dayNumber: 1,
          stops: [
            {
              id: 'stop-1',
              spotId: 'spt-1',
              title: '大溪老街',
              category: 'experience',
              destination: '桃園',
              sourceUrl: '',
              hasCoords: false,
              lat: 0,
              lng: 0,
              address: '',
              timeSlot: '10:00',
              transportNote: '停河濱停車場',
              locked: true,
            },
          ],
        },
      ],
    },
  ];

  const { changedTrips } = reconcileTripsWithSpots(trips, spots);
  assert.equal(changedTrips.length, 1);
  const stop = trips[0].days[0].stops[0];
  assert.equal(stop.hasCoords, true);
  assert.equal(stop.lat, 24.8832);
  assert.equal(stop.lng, 121.2877);
  assert.equal(stop.address, '桃園市大溪區和平路');
  assert.equal(stop.title, '大溪和平老街（新）');
  assert.equal(stop.category, 'sight');
  // Trip-specific fields must remain untouched
  assert.equal(stop.timeSlot, '10:00');
  assert.equal(stop.transportNote, '停河濱停車場');
  assert.equal(stop.locked, true);

  // Calling again should detect zero further changes
  assert.equal(reconcileTripsWithSpots(trips, spots).changedTrips.length, 0);
});

test('buildSmartTripDraft infers destination, daysCount, and title from filtered subset', () => {
  const taoyuanSpots = [
    { id: '1', destination: '桃園' },
    { id: '2', destination: '桃園' },
    { id: '3', destination: '桃園' },
  ];
  const draft = buildSmartTripDraft(taoyuanSpots, '桃園', 'Family');
  assert.equal(draft.destination, '桃園');
  assert.equal(draft.daysCount, 1);
  assert.ok(draft.title.includes('桃園'));

  const mixed = [
    { id: '1', destination: '日本' },
    { id: '2', destination: '京都' },
    { id: '3', destination: '京都' },
    { id: '4', destination: '大阪' },
  ];
  const mixedDraft = buildSmartTripDraft(mixed, 'all', 'Family');
  assert.equal(mixedDraft.destination, '京都');
  assert.equal(mixedDraft.daysCount, 2);
  assert.equal(mixedDraft.title, '京都 2日出遊計畫');
});

test('parseAgencyItineraryText parses Hillmont Camino 15-day tour with flights, ranges, meals, hotels, and policy guards', () => {
  const fixture = `
【心靈之旅】西班牙聖雅各朝聖之路15天- 丘山行
出發日期：2027/09/12(日)

■ 參考航班
第01 天：土耳其航空TK25 21:40(桃園)-05:05+1(伊斯坦堡) / TK1853 07:50+1(伊斯坦堡)-10:35+1(巴塞隆納)
第04 天：伏林航空VY1685 13:00(巴塞隆納)-14:50(聖地牙哥) (團費包含此段)
第14 天：西班牙航空IB0520 13:45(聖地牙哥)-15:00(馬德里) (團費包含此段)
第14天：土耳其航空TK1860 18:20(馬德里)-23:35(伊斯坦堡) / TK24 01:50+1(伊斯坦堡) – 17:55+1(桃園)

■ 每日行程
第1~2天 台北– 巴塞隆納– 奎爾公園– 蒙賽拉特山(Montserrat)
第2天抵達巴塞隆納機場後，專車前往奎爾公園與蒙賽拉特山朝聖。
餐食：早餐/機上 午餐/當地午餐 晚餐/旅館晚餐 旅館：Hostal Abat Cisneros

第3天 蒙賽拉特山– 巴塞隆納(聖家堂)
參觀高第傑作聖家堂。
餐食：早餐/旅館早餐 午餐/預作餐盒 晚餐/當地晚餐 旅館：Sercotel Hotel Rosellon

第4天 巴塞隆納✈聖地牙哥– O'Cebreiro
搭機飛往聖地牙哥並轉往朝聖起點。
餐食：早餐/旅館早餐 午餐/自理 晚餐/當地晚餐 旅館：Hotel O Cebreiro

第5天 聖雅各之路D1: O'Cebreiro – Triacastela (步程約21.2km)
今日正式踏上聖雅各朝聖之路第一天。
餐食：早餐/旅館早餐 午餐/沿途簡餐 晚餐/朝聖晚餐 旅館：Complexo Xacobeo

第6天 聖雅各之路D2: Triacastela – Sarria (步程約18.3km)
餐食：早餐/旅館早餐 午餐/沿途簡餐 晚餐/朝聖晚餐 旅館：Hotel Alfonso IX

第7天 聖雅各之路D3: Sarria – Portomarin (步程約22.4km)
餐食：早餐/旅館早餐 午餐/沿途簡餐 晚餐/朝聖晚餐 旅館：Hotel Ferramenteiro

第8天 聖雅各之路D4: Portomarin – Palas de Rei (步程約25km)
餐食：早餐/旅館早餐 午餐/沿途簡餐 晚餐/朝聖晚餐 旅館：Hotel Complejo La Cabana

第9天 聖雅各之路D5: Palas de Rei – Arzua (步程約28.8km)
餐食：早餐/旅館早餐 午餐/沿途簡餐 晚餐/朝聖晚餐 旅館：Hotel Suiza

第10天 聖雅各之路D6: Arzua – O Pedrouzo (步程約19.1km)
餐食：早餐/旅館早餐 午餐/沿途簡餐 晚餐/朝聖晚餐 旅館：Hotel O Pino

第11天 聖雅各之路D7: O Pedrouzo – Santiago (步程約19.4km)
抵達聖地牙哥大教堂領取朝聖證書。
餐食：早餐/旅館早餐 午餐/自理 晚餐/慶功晚餐 旅館：Parador de Santiago

第12天 聖地牙哥全日觀光
餐食：早餐/旅館早餐 午餐/自理 晚餐/當地晚餐 旅館：Parador de Santiago

第13天 聖地牙哥– 菲尼斯特雷(世界盡頭)– Muxia
餐食：早餐/旅館早餐 午餐/海鮮餐 晚餐/當地晚餐 旅館：Hotel Bela Muxia

第14~15天 Muxia – 聖地牙哥✈巴塞隆納/馬德里✈ 台北
前往機場搭機經轉機返回台北溫暖的家。
餐食：早餐/旅館早餐 午餐/自理 晚餐/機上 旅館：豪華客機

注/意/事/項
出發日前第31日~第40日以前取消扣活動費用10%。
`;

  const res = parseAgencyItineraryText(fixture, {
    fallbackTitle: '【心靈之旅】西班牙聖雅各朝聖之路15天- 丘山行',
    sourceUrl: 'https://hillmont.tw/activities/camino2/',
  });

  assert.equal(res.ok, true);
  assert.equal(res.title, '【心靈之旅】西班牙聖雅各朝聖之路15天');
  assert.equal(res.destination, '西班牙');
  assert.equal(res.startDate, '2027-09-12');
  assert.equal(res.daysCount, 15);
  assert.equal(res.days.length, 15);
  assert.deepEqual(res.days.map((d) => d.dayNumber), Array.from({ length: 15 }, (_, i) => i + 1));

  // Verify flights separated into logistics instead of polluting days
  const flights = res.logistics.filter((l) => l.kind === 'flight');
  assert.equal(flights.length, 4);
  assert.ok(flights.some((f) => f.title.includes('TK25')));
  assert.ok(flights.some((f) => f.title.includes('VY1685')));
  assert.ok(flights.some((f) => f.title.includes('IB0520')));
  assert.ok(flights.some((f) => f.title.includes('TK1860')));

  // Verify hotels aggregated cleanly and placeholder aircraft excluded
  const hotels = res.logistics.filter((l) => l.kind === 'hotel');
  assert.ok(hotels.some((h) => h.title === 'Hostal Abat Cisneros'));
  assert.ok(hotels.some((h) => h.title === 'Sercotel Hotel Rosellon'));
  assert.ok(hotels.some((h) => h.title === 'Parador de Santiago' && h.dateTimeLabel === 'Day 11–12 入住'));
  assert.ok(!hotels.some((h) => /豪華客機|溫暖的家/.test(h.title)));

  // Verify Day 2 stops & stay stop
  const day2 = res.days[1];
  assert.ok(day2.stops.some((s) => s.title.includes('奎爾公園')));
  assert.ok(day2.stops.some((s) => s.title.includes('蒙賽拉特山')));
  assert.equal(day2.stops[day2.stops.length - 1].category, 'stay');
  assert.equal(day2.stops[day2.stops.length - 1].title, 'Hostal Abat Cisneros');

  // Verify Day 5 preserves Camino endpoints and distance note
  const day5 = res.days[4];
  assert.ok(day5.stops.some((s) => s.title.includes("O'Cebreiro")));
  assert.ok(day5.stops.some((s) => s.title.includes('Triacastela')));
  assert.ok(day5.stops[0].transportNote.includes('21.2km'));

  // Verify policy clauses did not pollute days and JSON fits comfortably in Google Sheet cell
  assert.ok(res.days[14].stops[0].transportNote.includes('TK1860'));
  assert.ok(!res.days.some((d) => d.dayNumber > 15));
  assert.ok(JSON.stringify(res.days).length < 40000);
});

test('cleanAgencyHtmlToText and parseAgencyItineraryText handle generic Day 1 / Day 2 HTML agency pages', () => {
  const html = `
    <html>
      <head><title>京都楓葉 5 日精選 - 雄獅旅遊</title><script>window.secret='ignore';</script></head>
      <body>
        <nav>首頁 國外旅遊 聯絡我們</nav>
        <header><h1>京都楓葉 5 日精選</h1></header>
        <section>
          <p>出發日：2026年11月20日</p>
          <div>Day 1：台北 ➔ 關西機場 ➔ 京都車站</div>
          <div>餐食：早餐/敬請自理 午餐/機上 晚餐/拉麵小路</div>
          <div>住宿：京都大倉飯店</div>
          <div>Day 2：清水寺 ➔ 二年坂 ➔ 嵐山竹林</div>
          <div>餐食：早餐/飯店內 午餐/湯豆腐 晚餐/會席料理</div>
          <div>住宿：京都大倉飯店</div>
        </section>
        <footer>版權所有 © 2026</footer>
      </body>
    </html>
  `;

  const cleaned = cleanAgencyHtmlToText(html);
  assert.ok(!cleaned.includes('window.secret'));
  assert.ok(!cleaned.includes('首頁 國外旅遊'));
  assert.ok(!cleaned.includes('版權所有'));
  assert.ok(cleaned.includes('京都楓葉 5 日精選'));

  const res = parseAgencyItineraryText(html, {
    fallbackTitle: '京都楓葉 5 日精選 - 雄獅旅遊',
  });
  assert.equal(res.ok, true);
  assert.equal(res.title, '京都楓葉 5 日精選');
  assert.equal(res.destination, '京都');
  assert.equal(res.startDate, '2026-11-20');
  assert.equal(res.daysCount, 2);
  assert.ok(res.days[1].stops.some((s) => s.title === '清水寺'));
  assert.ok(res.days[1].stops[0].transportNote.includes('湯豆腐'));
  assert.ok(res.logistics.some((l) => l.kind === 'hotel' && l.title === '京都大倉飯店' && l.dateTimeLabel === 'Day 1–2 入住'));
});

test('parseAgencyItineraryText rejects text without recognizable day headers', () => {
  const res = parseAgencyItineraryText('這只是一段普通旅遊介紹文字，沒有每日行程標題。');
  assert.equal(res.ok, false);
  assert.ok(res.error.includes('未偵測到每日行程'));
});

test('isGeocodableStop skips abstract flight/return stops, pure dates, and allows real places', () => {
  assert.equal(isGeocodableStop({ title: '台北 ✈ 巴塞隆納（搭機出發）' }), false);
  assert.equal(isGeocodableStop({ title: '返抵台灣／平安回家' }), false);
  assert.equal(isGeocodableStop({ title: '豪華客機' }), false);
  assert.equal(isGeocodableStop({ title: '自由活動' }), false);
  assert.equal(isGeocodableStop({ title: '2027/05/09 (日)' }), false);
  assert.equal(isGeocodableStop({ title: '09:30' }), false);
  assert.equal(isGeocodableStop({ title: '奎爾公園' }), true);
  assert.equal(isGeocodableStop({ title: "O'Cebreiro" }), true);
  assert.equal(isGeocodableStop({ title: 'Hotel Suiza' }), true);
});

test('parseAgencyItineraryText skips standalone date lines after Day headers and uses them as fallback startDate', () => {
  const txt = `
京都春櫻散步
Day 1
2027/05/09 (日)
台北 ➔ 京都清水寺 ➔ 二年坂
住宿：京都大倉飯店
`;
  const res = parseAgencyItineraryText(txt);
  assert.equal(res.ok, true);
  assert.equal(res.startDate, '2027-05-09');
  assert.ok(!res.days[0].title.includes('2027/05/09'));
  assert.ok(!res.days[0].stops.some((s) => s.title.includes('2027/05/09')));
  assert.ok(res.days[0].stops.some((s) => s.title.includes('京都清水寺')));
});

test('buildGeocodeQueries and findContextPlaceForStop strip travel noise and apply aliases cleanly', () => {
  const montserrat = buildGeocodeQueries(
    { title: '蒙賽拉特山(Montserrat)', destination: '西班牙', category: 'sight' },
  );
  assert.equal(montserrat.countryCode, 'es');
  assert.equal(montserrat.queries[0], 'Montserrat');

  const sagrada = buildGeocodeQueries(
    { title: '【世界遺產】參觀巴塞隆納(聖家堂)(入內參觀)', destination: '西班牙', category: 'sight' },
  );
  assert.equal(sagrada.countryCode, 'es');
  assert.equal(sagrada.queries[0], 'Sagrada Família');

  const guell = buildGeocodeQueries(
    { title: '奎爾公園', destination: '西班牙', category: 'sight' },
  );
  assert.equal(guell.queries[0], 'Park Güell');

  const santiago = buildGeocodeQueries(
    { title: '聖地牙哥全日觀光', destination: '西班牙', category: 'sight' },
  );
  assert.equal(santiago.queries[0], 'Santiago de Compostela');
  assert.ok(!santiago.queries[0].includes('全日觀光'));

  const cebreiro = buildGeocodeQueries(
    { title: "O'Cebreiro", destination: '西班牙', category: 'experience' },
  );
  assert.equal(cebreiro.queries[0], 'O Cebreiro');

  const dayStops = [
    { title: 'Palas de Rei', category: 'experience' },
    { title: 'Arzua', category: 'experience' },
    { title: 'Hotel Suiza（或同級）', category: 'stay' },
  ];
  const ctx = findContextPlaceForStop(dayStops, 2);
  assert.equal(ctx, 'Arzua');
  const hotel = buildGeocodeQueries(
    { title: 'Hotel Suiza（或同級）', category: 'stay' },
    { tripDestination: '西班牙', contextPlace: ctx },
  );
  assert.equal(hotel.countryCode, 'es');
  assert.equal(hotel.queries[0], 'Hotel Suiza Arzua');

  const parador = buildGeocodeQueries(
    { title: 'Parador de Santiago - Hostal dos Reis Catolicos（或同級）', destination: '西班牙', category: 'stay' },
  );
  assert.ok(parador.queries.includes('Parador de Santiago'));
  assert.ok(parador.queries.includes('Hostal dos Reis Catolicos'));
  assert.ok(!parador.queries.some((q) => q.includes('或同級')));

  const daxi = buildGeocodeQueries(
    { title: '大溪老街散步半日遊', destination: '桃園', category: 'sight' },
  );
  assert.equal(daxi.countryCode, 'tw');
  assert.equal(daxi.queries[0], '大溪老街 桃園');
});

test('geocodeStopByName cascades Photon (country filtered) -> Nominatim -> Wikipedia (anchor guarded) -> hotel town fallback', async () => {
  clearGeocodeCacheForTests();
  const seenUrls = [];
  const fakeFetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes('photon.komoot.io')) {
      if (u.includes('Montserrat')) {
        return {
          ok: true,
          json: async () => ({
            features: [
              // Wrong country (CL) should be filtered out
              { geometry: { coordinates: [-70.6, -33.4] }, properties: { name: 'Wrong Montserrat', countrycode: 'CL', country: 'Chile' } },
              { geometry: { coordinates: [1.8376, 41.5934] }, properties: { name: 'Montserrat', countrycode: 'ES', state: 'Catalonia', country: 'Spain' } },
            ],
          }),
        };
      }
      if (u.includes('Arzua') && !u.includes('TinyCasa')) {
        return {
          ok: true,
          json: async () => ({
            features: [
              { geometry: { coordinates: [-8.1636, 42.9269] }, properties: { name: 'Arzúa', countrycode: 'ES', state: 'Galicia', country: 'Spain' } },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({ features: [] }) };
    }
    if (u.includes('nominatim.openstreetmap.org')) {
      return { ok: true, json: async () => [] };
    }
    if (u.includes('wikipedia.org')) {
      if (u.includes('Santiago') || u.includes('%E8%81%96%E5%9C%B0%E7%89%99%E5%93%A5')) {
        return {
          ok: true,
          json: async () => ({
            query: {
              pages: {
                1: { index: 1, title: 'Santiago de Chile', description: 'Chile', coordinates: [{ lat: -33.45, lon: -70.66 }] },
                2: { index: 2, title: 'Santiago de Compostela', description: 'Spain', coordinates: [{ lat: 42.88, lon: -8.54 }] },
              },
            },
          }),
        };
      }
      return { ok: true, json: async () => ({ query: { pages: {} } }) };
    }
    return { ok: false, status: 500, json: async () => ({}) };
  };

  // 1) Photon fuzzy hit with ES country filter (rejects CL) + cache hit
  const stop = { title: '蒙賽拉特山(Montserrat)', destination: '西班牙', category: 'sight' };
  const first = await geocodeStopByName(stop, { minDelayMs: 0, nominatimDelayMs: 0, fetchImpl: fakeFetch });
  assert.equal(first.ok, true);
  assert.equal(first.engine, 'photon');
  assert.equal(first.lat, 41.5934);
  assert.equal(first.lng, 1.8376);
  const countAfterFirst = seenUrls.length;
  const second = await geocodeStopByName(stop, { minDelayMs: 0, nominatimDelayMs: 0, fetchImpl: fakeFetch });
  assert.equal(second.ok, true);
  assert.equal(second.fromCache, true);
  assert.equal(seenUrls.length, countAfterFirst);

  // 2) Wikipedia fallback rejects far-away Chile hit and keeps Spain hit
  const wikiRes = await geocodeStopByName(
    { title: '聖地牙哥全日觀光', destination: '西班牙', category: 'sight' },
    { minDelayMs: 0, nominatimDelayMs: 0, fetchImpl: fakeFetch },
  );
  assert.equal(wikiRes.ok, true);
  assert.equal(wikiRes.engine, 'wikipedia');
  assert.equal(wikiRes.lat, 42.88);
  assert.equal(wikiRes.lng, -8.54);

  // 3) Rural hotel falls back to same-day town Arzua
  const hotelRes = await geocodeStopByName(
    { title: 'TinyCasaRural', destination: '西班牙', category: 'stay' },
    { contextPlace: 'Arzua', minDelayMs: 0, nominatimDelayMs: 0, fetchImpl: fakeFetch },
  );
  assert.equal(hotelRes.ok, true);
  assert.equal(hotelRes.lat, 42.9269);
  assert.ok(hotelRes.address.includes('依所在城鎮定位'));

  clearGeocodeCacheForTests();
});

function buildTestZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const plainBuf = Buffer.from(content, 'utf8');
    const compBuf = deflateRawSync(plainBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(plainBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(plainBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  const full = Buffer.concat([...localParts, cdBuf, eocd]);
  return full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
}

test('extractItineraryFromFile extracts Word .docx paragraphs and tables', async () => {
  const docXml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:document><w:body>
      <w:p><w:r><w:t>京都紅葉慢活 2 日行程</w:t></w:r></w:p>
      <w:tbl>
        <w:tr><w:tc><w:p><w:r><w:t>Day 1：清水寺 ➔ 二年坂</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>餐食：早餐/自理 午餐/湯豆腐 晚餐/拉麵</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>住宿：京都大倉飯店</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>Day 2：嵐山竹林 ➔ 金閣寺</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>住宿：京都大倉飯店</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
    </w:body></w:document>`;
  const ab = buildTestZip([['word/document.xml', docXml]]);
  const res = await extractItineraryFromFile({ name: 'kyoto_tour.docx', size: ab.byteLength, arrayBuffer: async () => ab });

  assert.equal(res.formatLabel, 'Word');
  assert.equal(res.parsed.ok, true);
  assert.equal(res.parsed.destination, '京都');
  assert.equal(res.parsed.daysCount, 2);
  assert.ok(res.parsed.days[0].stops.some((s) => s.title === '清水寺'));
  assert.ok(res.parsed.logistics.some((l) => l.kind === 'hotel' && l.title === '京都大倉飯店' && l.dateTimeLabel === 'Day 1–2 入住'));
});

test('extractItineraryFromFile extracts PowerPoint .pptx slides in numeric order (slide10 after slide2)', async () => {
  const slideEntries = [];
  for (let i = 1; i <= 10; i += 1) {
    slideEntries.push([
      `ppt/slides/slide${i}.xml`,
      `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第${i}天 巴塞隆納 ➔ 景點${i}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    ]);
  }
  const ab = buildTestZip(slideEntries);
  const res = await extractItineraryFromFile({ name: 'spain_slides.pptx', size: ab.byteLength, arrayBuffer: async () => ab });

  assert.equal(res.formatLabel, 'PowerPoint');
  assert.equal(res.parsed.ok, true);
  assert.equal(res.parsed.daysCount, 10);
  assert.deepEqual(res.parsed.days.map((d) => d.dayNumber), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(res.parsed.days[9].title.includes('景點10'));
});

test('extractItineraryFromFile parses structured Excel .xlsx tables with skipped empty cells and sharedStrings', async () => {
  const sharedStrings = `<?xml version="1.0" encoding="UTF-8"?>
    <sst>
      <si><t>天</t></si>
      <si><t>時間</t></si>
      <si><t>景點</t></si>
      <si><t>地址</t></si>
      <si><t>餐食</t></si>
      <si><t>住宿</t></si>
      <si><t>Day 1</t></si>
      <si><t>09:30</t></si>
      <si><t>奎爾公園</t></si>
      <si><t>Carrer d'Olot</t></si>
      <si><t>Sercotel Hotel Rosellon</t></si>
      <si><t>14:00</t></si>
      <si><t>聖家堂</t></si>
      <si><t>Day 2</t></si>
      <si><t>蒙賽拉特山</t></si>
    </sst>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet><sheetData>
      <row r="1">
        <c r="A1" t="s"><v>0</v></c>
        <c r="B1" t="s"><v>1</v></c>
        <c r="C1" t="s"><v>2</v></c>
        <c r="D1" t="s"><v>3</v></c>
        <c r="E1" t="s"><v>4</v></c>
        <c r="F1" t="s"><v>5</v></c>
      </row>
      <row r="2">
        <c r="A2" t="s"><v>6</v></c>
        <c r="B2" t="s"><v>7</v></c>
        <c r="C2" t="s"><v>8</v></c>
        <c r="D2" t="s"><v>9</v></c>
        <c r="F2" t="s"><v>10</v></c>
      </row>
      <row r="3">
        <c r="B3" t="s"><v>11</v></c>
        <c r="C3" t="s"><v>12</v></c>
      </row>
      <row r="4">
        <c r="A4" t="s"><v>13</v></c>
        <c r="C4" t="s"><v>14</v></c>
        <c r="F4" t="s"><v>10</v></c>
      </row>
    </sheetData></worksheet>`;
  const ab = buildTestZip([
    ['xl/sharedStrings.xml', sharedStrings],
    ['xl/worksheets/sheet1.xml', sheet1],
  ]);
  const res = await extractItineraryFromFile({ name: '西班牙行程表.xlsx', size: ab.byteLength, arrayBuffer: async () => ab });

  assert.equal(res.formatLabel, 'Excel');
  assert.equal(res.parsed.ok, true);
  assert.equal(res.parsed.destination, '西班牙');
  assert.equal(res.parsed.daysCount, 2);
  assert.equal(res.parsed.days[0].stops[0].title, '奎爾公園');
  assert.equal(res.parsed.days[0].stops[0].timeSlot, '09:30');
  assert.equal(res.parsed.days[0].stops[0].address, "Carrer d'Olot");
  // Blank day cell inherits Day 1
  assert.equal(res.parsed.days[0].stops[1].title, '聖家堂');
  assert.equal(res.parsed.days[0].stops[1].timeSlot, '14:00');
  assert.ok(res.parsed.logistics.some((l) => l.kind === 'hotel' && l.title === 'Sercotel Hotel Rosellon' && l.dateTimeLabel === 'Day 1–2 入住'));
});

test('extractItineraryFromFile parses quoted CSV tables and handles UTF-8 BOM cleanly', async () => {
  const csv = '\ufeff天,時間,景點,備註,住宿\n第1天,10:00,"大溪老街, 和平路",記得買豆干,桃園景觀旅店\n,14:00,石門水庫,傍晚散步,桃園景觀旅店\n第2天,09:30,拉拉山神木步道,帶外套,';
  const buf = Buffer.from(csv, 'utf8');
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  assert.equal(parseCsvText('"a, b","c""d"')[0][0], 'a, b');
  assert.equal(parseCsvText('"a, b","c""d"')[0][1], 'c"d');

  const res = await extractItineraryFromFile({ name: 'taoyuan.csv', size: ab.byteLength, arrayBuffer: async () => ab });
  assert.equal(res.formatLabel, 'CSV');
  assert.equal(res.parsed.ok, true);
  assert.equal(res.parsed.destination, '桃園');
  assert.equal(res.parsed.daysCount, 2);
  assert.equal(res.parsed.days[0].stops[0].title, '大溪老街, 和平路');
  assert.equal(res.parsed.days[0].stops[1].title, '石門水庫');
});

test('extractItineraryFromFile handles PDF line reconstruction, scanned PDF error, and legacy Office rejection', async () => {
  const lines = reconstructPdfPageLines([
    { str: '清水寺', transform: [1, 0, 0, 1, 100, 700] },
    { str: 'Day 1:', transform: [1, 0, 0, 1, 40, 701] },
    { str: '京都大倉飯店', transform: [1, 0, 0, 1, 80, 660] },
    { str: '住宿：', transform: [1, 0, 0, 1, 40, 660] },
  ]);
  assert.deepEqual(lines, ['Day 1: 清水寺', '住宿：京都大倉飯店']);

  const fakePdfBytes = Buffer.from('%PDF-1.7\n%mock', 'utf8');
  const fakePdfAb = fakePdfBytes.buffer.slice(fakePdfBytes.byteOffset, fakePdfBytes.byteOffset + fakePdfBytes.byteLength);
  const res = await extractItineraryFromFile(
    { name: 'kyoto_agency.pdf', size: fakePdfAb.byteLength, arrayBuffer: async () => fakePdfAb },
    {
      pdfjsLoader: async () => ({
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 1,
            getPage: async () => ({
              getTextContent: async () => ({
                items: [
                  { str: '第1天 台北 ➔ 京都清水寺 ➔ 二年坂', transform: [1, 0, 0, 1, 40, 760] },
                  { str: '餐食：早餐/機上 晚餐/湯豆腐 旅館：京都大倉飯店', transform: [1, 0, 0, 1, 40, 730] },
                  { str: '第2天 嵐山渡月橋 ➔ 金閣寺', transform: [1, 0, 0, 1, 40, 690] },
                ],
              }),
            }),
          }),
        }),
      }),
    },
  );
  assert.equal(res.formatLabel, 'PDF');
  assert.equal(res.parsed.ok, true);
  assert.equal(res.parsed.destination, '京都');
  assert.equal(res.parsed.daysCount, 2);

  await assert.rejects(
    () => extractItineraryFromFile(
      { name: 'scanned.pdf', size: fakePdfAb.byteLength, arrayBuffer: async () => fakePdfAb },
      {
        pdfjsLoader: async () => ({
          getDocument: () => ({
            promise: Promise.resolve({
              numPages: 1,
              getPage: async () => ({ getTextContent: async () => ({ items: [] }) }),
            }),
          }),
        }),
      },
    ),
    /掃描圖片型 PDF/,
  );

  const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x00]);
  const oleAb = ole.buffer.slice(ole.byteOffset, ole.byteOffset + ole.byteLength);
  await assert.rejects(
    () => extractItineraryFromFile({ name: 'old.xls', size: oleAb.byteLength, arrayBuffer: async () => oleAb }),
    /另存為新版/,
  );
});

test('extractFileForSpotLibrary parses generic CSV spot lists without a Day column', async () => {
  const csv = '\ufeff餐廳名稱,地區,分類,地址,備註\n一蘭拉麵京都,京都,美食,京都市中京區,開到很晚\n京都大倉飯店,京都,住宿,京都市役所前,近地鐵站\n清水寺,京都,景點,東山區,賞楓必去';
  const buf = Buffer.from(csv, 'utf8');
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  const direct = parseSpotListRows([
    ['名稱', '地區', '分類', '地址', '備註'],
    ['一蘭拉麵京都', '京都', '美食', '京都市中京區', '開到很晚'],
  ]);
  assert.equal(direct.length, 1);
  assert.equal(direct[0].category, 'food');

  const res = await extractFileForSpotLibrary({
    name: 'kyoto_wishlist.csv',
    size: ab.byteLength,
    arrayBuffer: async () => ab,
  });
  assert.equal(res.formatLabel, 'CSV');
  assert.equal(res.itinerary.ok, false);
  assert.equal(res.candidateSpots.length, 3);
  assert.equal(res.candidateSpots[0].category, 'food');
  assert.equal(res.candidateSpots[1].category, 'stay');
  assert.equal(res.candidateSpots[2].category, 'sight');
  assert.equal(res.candidateSpots[0].destination, '京都');
  assert.equal(res.summarySpot.destination, '京都');
  assert.ok(res.summarySpot.summary.includes('3 筆地點清單'));
});

test('extractFileForSpotLibrary supports free-form Word notes and multi-day tours', async () => {
  const freeDocXml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:document><w:body>
      <w:p><w:r><w:t>台南週末必吃美食筆記</w:t></w:r></w:p>
      <w:p><w:r><w:t>國華街小卷米粉、牛肉湯跟老宅咖啡廳都很值得帶家人去吃。</w:t></w:r></w:p>
    </w:body></w:document>`;
  const freeAb = buildTestZip([['word/document.xml', freeDocXml]]);
  const freeRes = await extractFileForSpotLibrary({
    name: 'tainan_food.docx',
    size: freeAb.byteLength,
    arrayBuffer: async () => freeAb,
  });
  assert.equal(freeRes.itinerary.ok, false);
  assert.equal(freeRes.candidateSpots.length, 0);
  assert.equal(freeRes.summarySpot.destination, '台南');
  assert.equal(freeRes.summarySpot.category, 'food');
  assert.ok(freeRes.summarySpot.summary.includes('小卷米粉'));

  const tourDocXml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:document><w:body>
      <w:p><w:r><w:t>西班牙朝聖之路精華</w:t></w:r></w:p>
      <w:p><w:r><w:t>第1~2天 台北 ➔ 巴塞隆納 ➔ 奎爾公園</w:t></w:r></w:p>
      <w:p><w:r><w:t>旅館：Sercotel Hotel Rosellon</w:t></w:r></w:p>
      <w:p><w:r><w:t>第3天 聖家堂 ➔ 巴特婁之家</w:t></w:r></w:p>
    </w:body></w:document>`;
  const tourAb = buildTestZip([['word/document.xml', tourDocXml]]);
  const tourRes = await extractFileForSpotLibrary({
    name: 'spain_tour.docx',
    size: tourAb.byteLength,
    arrayBuffer: async () => tourAb,
  });
  assert.equal(tourRes.itinerary.ok, true);
  assert.equal(tourRes.summarySpot.destination, '西班牙');
  assert.ok(tourRes.summarySpot.notes.includes('Day 1'));
  // Abstract departure flight stop should be excluded from candidateSpots
  assert.ok(!tourRes.candidateSpots.some((s) => s.title.includes('搭機出發')));
  assert.ok(tourRes.candidateSpots.some((s) => s.title.includes('奎爾公園')));
  assert.ok(tourRes.candidateSpots.some((s) => s.title.includes('聖家堂')));
});

test('buildImportTemplate round-trips through parsers and Excel fractional times decode cleanly', async () => {
  const csvTpl = buildImportTemplate('itinerary_csv');
  assert.ok(csvTpl.content.startsWith('\ufeff'));
  const csvBuf = Buffer.from(csvTpl.content, 'utf8');
  const csvAb = csvBuf.buffer.slice(csvBuf.byteOffset, csvBuf.byteOffset + csvBuf.byteLength);
  const csvRes = await extractItineraryFromFile({
    name: csvTpl.fileName,
    size: csvAb.byteLength,
    arrayBuffer: async () => csvAb,
  });
  assert.equal(csvRes.parsed.ok, true);
  assert.equal(csvRes.parsed.startDate, '2027-04-05');
  assert.equal(csvRes.parsed.daysCount, 3);
  assert.equal(csvRes.parsed.destination, '京都');
  assert.equal(csvRes.parsed.logistics.length, 1);
  assert.equal(csvRes.parsed.days[0].stops[0].timeSlot, '14:00');
  assert.equal(csvRes.parsed.days[0].stops[1].timeSlot, '16:30');
  assert.ok(!csvRes.parsed.days[2].stops.some((s) => s.title.includes('溫暖的家')));

  const txtTpl = buildImportTemplate('itinerary_txt');
  assert.ok(txtTpl.content.startsWith('\ufeff'));
  const txtBuf = Buffer.from(txtTpl.content, 'utf8');
  const txtAb = txtBuf.buffer.slice(txtBuf.byteOffset, txtBuf.byteOffset + txtBuf.byteLength);
  const txtRes = await extractItineraryFromFile({
    name: txtTpl.fileName,
    size: txtAb.byteLength,
    arrayBuffer: async () => txtAb,
  });
  assert.equal(txtRes.parsed.ok, true);
  assert.equal(txtRes.parsed.startDate, '2027-05-09');
  assert.equal(txtRes.parsed.daysCount, 5);
  assert.equal(txtRes.parsed.destination, '西班牙');
  assert.equal(txtRes.parsed.summaryStats.flightsCount, 3);
  assert.equal(txtRes.parsed.summaryStats.hotelsCount, 1);
  const allDayText = JSON.stringify(txtRes.parsed.days);
  assert.ok(!allDayText.includes('注意事項'));
  assert.ok(!allDayText.includes('勿設密碼'));

  const spotsTpl = buildImportTemplate('spots_csv');
  assert.ok(spotsTpl.content.startsWith('\ufeff'));
  const spotsBuf = Buffer.from(spotsTpl.content, 'utf8');
  const spotsAb = spotsBuf.buffer.slice(spotsBuf.byteOffset, spotsBuf.byteOffset + spotsBuf.byteLength);
  const spotsRes = await extractFileForSpotLibrary({
    name: spotsTpl.fileName,
    size: spotsAb.byteLength,
    arrayBuffer: async () => spotsAb,
  });
  assert.equal(spotsRes.itinerary.ok, false);
  assert.equal(spotsRes.candidateSpots.length, 3);
  assert.equal(spotsRes.candidateSpots[0].category, 'sight');
  assert.equal(spotsRes.candidateSpots[1].category, 'stay');
  assert.equal(spotsRes.candidateSpots[2].category, 'food');
  assert.equal(spotsRes.candidateSpots[0].destination, '桃園');

  const fallbackTpl = buildImportTemplate('unknown_kind');
  assert.equal(fallbackTpl.kind, 'itinerary_csv');

  const excelTimeParsed = parseTabularItineraryRows([
    ['天', '時間', '景點'],
    ['Day 1', '0.3958333333', '清水寺'],
    ['', '0.5833333334', '錦市場'],
  ]);
  assert.equal(excelTimeParsed.ok, true);
  assert.equal(excelTimeParsed.days[0].stops[0].timeSlot, '09:30');
  assert.equal(excelTimeParsed.days[0].stops[1].timeSlot, '14:00');
});

test('parseSpotVisitMeta, applySpotVisitMeta, and matchesSpotVisitFilter round-trip cleanly', () => {
  const stamped = applySpotVisitMeta('平日下午免排隊，必吃豆干', {
    verdict: 'revisit',
    rating: 5,
    visitedDate: '2026-12-25',
  });
  assert.ok(stamped.startsWith('【踩點:必二訪|5★|2026-12-25】'));
  const parsed = parseSpotVisitMeta(stamped);
  assert.equal(parsed.verdict, 'revisit');
  assert.equal(parsed.visited, true);
  assert.equal(parsed.rating, 5);
  assert.equal(parsed.visitedDate, '2026-12-25');
  assert.equal(parsed.cleanNotes, '平日下午免排隊，必吃豆干');

  assert.equal(matchesSpotVisitFilter({ notes: stamped }, 'revisit'), true);
  assert.equal(matchesSpotVisitFilter({ notes: stamped }, 'visited'), true);
  assert.equal(matchesSpotVisitFilter({ notes: stamped }, 'unvisited'), false);

  const priority = applySpotVisitMeta('備案轉回', { verdict: 'priority' });
  assert.equal(priority, '【踩點:下次優先】\n備案轉回');
  assert.equal(matchesSpotVisitFilter({ notes: priority }, 'priority'), true);
  assert.equal(matchesSpotVisitFilter({ notes: priority }, 'unvisited'), true);

  const cleared = applySpotVisitMeta(stamped, { verdict: 'unvisited' });
  assert.equal(cleared, '平日下午免排隊，必吃豆干');
});

test('packTripForSave and unpackTripFromSave persist extras without polluting normal checklist', () => {
  const original = {
    id: 'trp-1',
    title: '京都賞櫻',
    checklist: [{ id: 'c1', title: '護照', category: 'documents', assignee: '每人', done: false }],
    backupStops: [{ id: 'b1', title: '錦市場', reason: 'rain' }],
    datePoll: { options: [{ id: 'o1', startDate: '2027-04-03', endDate: '2027-04-07', label: '連假', votes: { 小明: 'yes' } }] },
    memories: {
      sharedAlbumUrl: 'https://photos.app.goo.gl/example123',
      summaryNote: '超難忘的一趟旅行',
      dayHighlights: { 1: { mvp: '清水寺', quote: '櫻花開爆！' } },
    },
  };

  const packed = packTripForSave(original);
  assert.equal(packed.checklist.length, 2);
  assert.equal(original.checklist.length, 1);
  assert.equal('backupStops' in packed, false);
  assert.equal('datePoll' in packed, false);
  assert.equal('memories' in packed, false);

  const roundTripped = unpackTripFromSave(JSON.parse(JSON.stringify(packed)));
  assert.equal(roundTripped.checklist.length, 1);
  assert.equal(roundTripped.checklist[0].title, '護照');
  assert.equal(roundTripped.backupStops.length, 1);
  assert.equal(roundTripped.backupStops[0].title, '錦市場');
  assert.equal(roundTripped.datePoll.options.length, 1);
  assert.equal(roundTripped.memories.summaryNote, '超難忘的一趟旅行');
  assert.equal(roundTripped.memories.dayHighlights['1'].mvp, '清水寺');
});

test('appendStopToTripDay, stashStopToBackup, promoteBackupToDay, and swapBackupWithDayStop preserve stay ordering and timeSlot', () => {
  const trip = {
    destination: '京都',
    days: [
      {
        dayNumber: 1,
        stops: [
          { id: 's1', title: '清水寺', category: 'sight', timeSlot: '09:30', notes: '' },
          { id: 's2', title: '京都飯店', category: 'stay', timeSlot: '19:30', notes: '' },
        ],
      },
    ],
    backupStops: [],
  };

  const added = appendStopToTripDay(trip, 0, {
    id: 'sp-9',
    circleId: 'cir-1',
    title: '祇園湯豆腐',
    category: 'food',
    notes: '【踩點:必二訪|5★】要預約',
  });
  assert.equal(trip.days[0].stops[1].id, added.id);
  assert.equal(trip.days[0].stops[1].notes, '要預約');
  assert.equal(trip.days[0].stops[2].category, 'stay');

  const stashed = stashStopToBackup(trip, 0, 1, 'crowd');
  assert.equal(stashed.reason, 'crowd');
  assert.equal(trip.backupStops.length, 1);
  assert.equal(trip.days[0].stops.length, 2);

  addSpotDirectlyToBackup(trip, { title: '京都博物館', category: 'sight' }, 'rain');
  assert.equal(trip.backupStops.length, 2);

  const museumBackupId = trip.backupStops[1].id;
  const swapped = swapBackupWithDayStop(trip, museumBackupId, 0, 0);
  assert.equal(swapped.placed.title, '京都博物館');
  assert.equal(swapped.placed.timeSlot, '09:30');
  assert.equal(trip.days[0].stops[0].title, '京都博物館');
  assert.ok(trip.backupStops.some((b) => b.title === '清水寺'));

  const tofuBackupId = trip.backupStops.find((b) => b.title === '祇園湯豆腐').id;
  const promoted = promoteBackupToDay(trip, tofuBackupId, 0);
  assert.equal(promoted.title, '祇園湯豆腐');
  assert.equal(trip.days[0].stops[trip.days[0].stops.length - 1].category, 'stay');
});

test('drawWeekendGacha and rerollGachaSlot exclude avoid spots and pick varied categories', () => {
  const spots = [
    { id: '1', title: '大溪老街', destination: '桃園', category: 'sight', voteCount: 5, notes: '', hasCoords: true, lat: 24.88, lng: 121.28 },
    { id: '2', title: '阿美米干', destination: '桃園', category: 'food', voteCount: 4, notes: '', hasCoords: true, lat: 24.92, lng: 121.25 },
    { id: '3', title: '踩雷牛肉麵', destination: '桃園', category: 'food', voteCount: 9, notes: '【踩點:避雷|1★】太鹹', hasCoords: true, lat: 24.90, lng: 121.26 },
    { id: '4', title: '中壢夜市小吃', destination: '桃園', category: 'food', voteCount: 3, notes: '【踩點:下次優先】', hasCoords: true, lat: 24.95, lng: 121.22 },
  ];
  const picks = drawWeekendGacha(spots, { destination: '桃園', mode: 'half_day', rng: () => 0.1 });
  assert.equal(picks.length, 2);
  assert.ok(!picks.some((p) => p.spot.id === '3'));
  assert.equal(picks[0].spot.category, 'sight');
  assert.equal(picks[1].spot.category, 'food');

  const rerolled = rerollGachaSlot(spots, picks, 1, { destination: '桃園', rng: () => 0.9 });
  assert.notEqual(rerolled[1].spot.id, picks[1].spot.id);
  assert.ok(rerolled[1].spot.id !== '3');
});

test('upsertPollOption, castPollVote, and tallyDatePoll rank consensus option first', () => {
  const trip = { title: '花蓮行', datePoll: { options: [] } };
  const o1 = upsertPollOption(trip, { startDate: '2027-05-01', endDate: '2027-05-03', label: '勞動節' });
  const o2 = upsertPollOption(trip, { startDate: '2027-05-08', endDate: '2027-05-10', label: '母親節' });

  castPollVote(trip, o1.id, '爸爸', 'no');
  castPollVote(trip, o2.id, '爸爸', 'yes');
  castPollVote(trip, o2.id, '媽媽', 'yes');
  castPollVote(trip, o1.id, '媽媽', 'maybe');

  const tally = tallyDatePoll(trip.datePoll);
  assert.equal(tally.winnerId, o2.id);
  assert.equal(tally.totalVoters, 2);
  assert.equal(tally.options[0].daysSpan, 3);
  assert.equal(tally.options[0].yes.length, 2);

  // Toggling same choice removes vote
  castPollVote(trip, o2.id, '媽媽', 'yes');
  const afterToggle = tallyDatePoll(trip.datePoll);
  assert.equal(afterToggle.options[0].yes.length, 1);
});

test('buildDriverCardSpec detects languages and buildLineShareText formats clean LINE digests', () => {
  const jp = buildDriverCardSpec({ title: '清水寺', address: '京都市東山區清水1-294', hasCoords: true, lat: 34.9949, lng: 135.785 }, '京都');
  assert.equal(jp.lang, 'ja-JP');
  assert.ok(jp.greeting.includes('運転手さん'));
  assert.ok(jp.coordsText.includes('34.99490'));

  const es = buildDriverCardSpec({ title: 'Sagrada Família', address: 'Barcelona' }, '西班牙');
  assert.equal(es.lang, 'es-ES');
  assert.ok(es.greeting.includes('Por favor'));

  const tw = buildDriverCardSpec({ title: '大溪老街', address: '桃園市大溪區和平路' }, '桃園');
  assert.equal(tw.lang, 'zh-TW');

  const kr = buildDriverCardSpec({ title: '경복궁', address: 'Seoul' }, '韓國');
  assert.equal(kr.lang, 'ko-KR');

  const lineTop = buildLineShareText('spots_top', {
    circleName: '家庭旅遊圈',
    spots: [{ title: '清水寺', destination: '京都', voteCount: 4, notes: '【踩點:必二訪|5★】' }],
    appUrl: 'https://example.com',
  });
  assert.ok(lineTop.includes('家庭旅遊圈'));
  assert.ok(lineTop.includes('清水寺'));
  assert.ok(lineTop.includes('必二訪'));
});

test('computeLiveTripFocus, computeCirclePassport, and buildRolloverUpdatesFromBackups work accurately', () => {
  const trip = {
    title: '京都3日',
    destination: '京都',
    startDate: '2026-12-24',
    daysCount: 3,
    days: [
      { dayNumber: 1, stops: [{ id: 'a', title: '嵐山', timeSlot: '10:00', hasCoords: true, lat: 35.01, lng: 135.67 }] },
      {
        dayNumber: 2,
        stops: [
          { id: 'b', title: '清水寺', timeSlot: '09:00', hasCoords: true, lat: 34.9949, lng: 135.785 },
          { id: 'c', title: '伏見稻荷', timeSlot: '15:00', hasCoords: true, lat: 34.9671, lng: 135.7727 },
        ],
      },
      { dayNumber: 3, stops: [] },
    ],
    backupStops: [
      { id: 'bak1', spotId: 'sp-unvisited', title: '錦市場', category: 'food' },
      { id: 'bak2', spotId: '', title: '宇治平等院', category: 'sight', destination: '京都' },
    ],
  };

  const live = computeLiveTripFocus(trip, new Date(2026, 11, 25, 11, 30));
  assert.equal(live.isLiveToday, true);
  assert.equal(live.dayIdx, 1);
  assert.equal(live.nextStop.title, '伏見稻荷');

  const upcoming = computeLiveTripFocus(trip, new Date(2026, 11, 20, 9, 0));
  assert.equal(upcoming.isUpcoming, true);
  assert.equal(upcoming.daysUntilStart, 4);

  const circleSpots = [
    { id: 'sp-visited', title: '清水寺', destination: '京都', notes: '【踩點:必二訪|5★】' },
    { id: 'sp-unvisited', title: '錦市場', destination: '京都', notes: '' },
  ];
  const passport = computeCirclePassport({ name: '家庭圈', emoji: '🏠' }, circleSpots, [trip]);
  assert.equal(passport.visitedCount, 1);
  assert.equal(passport.unvisitedCount, 1);
  assert.equal(passport.revisitSpots.length, 1);
  assert.equal(passport.totalTripDays, 3);
  assert.ok(passport.totalRouteKm > 0);

  const rollover = buildRolloverUpdatesFromBackups(trip, circleSpots);
  assert.equal(rollover.toUpdate.length, 1);
  assert.ok(rollover.toUpdate[0].nextNotes.includes('【踩點:下次優先】'));
  assert.equal(rollover.toCreate.length, 1);
  assert.equal(rollover.toCreate[0].title, '宇治平等院');
  assert.ok(rollover.toCreate[0].notes.includes('【踩點:下次優先】'));
});

test('isCoordInCountryBounds and Wikipedia/Photon reject cross-sea China leaks and empty countrycodes', async () => {
  clearGeocodeCacheForTests();
  // Taiwan bounds accept main island + offshore islands (Penghu, Kinmen, Matsu)
  assert.equal(isCoordInCountryBounds(25.033, 121.5654, ['tw']), true); // Taipei
  assert.equal(isCoordInCountryBounds(24.9936, 121.301, ['tw']), true); // Taoyuan
  assert.equal(isCoordInCountryBounds(23.5712, 119.5793, ['tw']), true); // Penghu
  assert.equal(isCoordInCountryBounds(24.4321, 118.3171, ['tw']), true); // Kinmen
  assert.equal(isCoordInCountryBounds(26.1505, 119.9288, ['tw']), true); // Matsu
  // Taiwan bounds reject Fujian coast cities (Xiamen, Quanzhou, Fuzhou)
  assert.equal(isCoordInCountryBounds(24.4798, 118.0894, ['tw']), false); // Xiamen
  assert.equal(isCoordInCountryBounds(24.8741, 118.6757, ['tw']), false); // Quanzhou
  assert.equal(isCoordInCountryBounds(26.0745, 119.2965, ['tw']), false); // Fuzhou

  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('photon.komoot.io')) {
      return {
        ok: true,
        json: async () => ({
          features: [
            // Missing countrycode + outside Taiwan (Xiamen) MUST be rejected
            { geometry: { coordinates: [118.0894, 24.4798] }, properties: { name: '神秘老街' } },
          ],
        }),
      };
    }
    if (u.includes('nominatim.openstreetmap.org')) {
      return { ok: true, json: async () => [] };
    }
    if (u.includes('wikipedia.org')) {
      return {
        ok: true,
        json: async () => ({
          query: {
            pages: {
              1: { index: 1, title: '廈門同名景點', description: '中國福建', coordinates: [{ lat: 24.4798, lon: 118.0894 }] },
              2: { index: 2, title: '福州同名景點', description: '中國福建', coordinates: [{ lat: 26.0745, lon: 119.2965 }] },
              3: { index: 3, title: '泉州同名景點', description: '中國福建', coordinates: [{ lat: 24.8741, lon: 118.6757 }] },
            },
          },
        }),
      };
    }
    return { ok: false, status: 500, json: async () => ({}) };
  };

  const res = await geocodeStopByName(
    { title: '神秘老街', destination: '桃園', category: 'sight' },
    { minDelayMs: 0, nominatimDelayMs: 0, fetchImpl: fakeFetch },
  );
  assert.equal(res.ok, false);
  clearGeocodeCacheForTests();
});

test('sub-region distance guard rejects far-away homonyms and prefers local city match', async () => {
  clearGeocodeCacheForTests();
  const farOnlyFetch = async (url) => {
    const u = String(url);
    if (u.includes('photon.komoot.io')) {
      return {
        ok: true,
        json: async () => ({
          features: [
            // Pingtung / Kaohsiung homonyms (> 250 km from Taoyuan) must be rejected
            { geometry: { coordinates: [120.4879, 22.6719] }, properties: { name: '東門市場', countrycode: 'TW', city: '屏東市' } },
            { geometry: { coordinates: [120.3014, 22.6273] }, properties: { name: '東門市場', countrycode: 'TW', city: '高雄市' } },
          ],
        }),
      };
    }
    if (u.includes('nominatim.openstreetmap.org')) return { ok: true, json: async () => [] };
    if (u.includes('wikipedia.org')) return { ok: true, json: async () => ({ query: { pages: {} } }) };
    return { ok: false, status: 500, json: async () => ({}) };
  };

  const rejected = await geocodeStopByName(
    { title: '東門市場', destination: '桃園', category: 'food' },
    { minDelayMs: 0, nominatimDelayMs: 0, fetchImpl: farOnlyFetch },
  );
  assert.equal(rejected.ok, false);

  clearGeocodeCacheForTests();
  const taoyuanVsTaipeiFetch = async (url) => {
    const u = String(url);
    if (u.includes('photon.komoot.io')) {
      return {
        ok: true,
        json: async () => ({
          features: [
            { geometry: { coordinates: [121.5654, 25.033] }, properties: { name: '成功路市場', countrycode: 'TW', city: '台北市' } },
            { geometry: { coordinates: [121.312, 24.991] }, properties: { name: '成功路市場', countrycode: 'TW', city: '桃園市' } },
          ],
        }),
      };
    }
    return { ok: true, json: async () => [] };
  };

  const picked = await geocodeStopByName(
    { title: '成功路市場', destination: '桃園', category: 'food' },
    { minDelayMs: 0, nominatimDelayMs: 0, fetchImpl: taoyuanVsTaipeiFetch },
  );
  assert.equal(picked.ok, true);
  assert.equal(picked.lat, 24.991);
  assert.equal(picked.lng, 121.312);
  clearGeocodeCacheForTests();
});

test('4-layer scope hierarchy isolates Taiwan origin airports, infers trip title, and qualifies parentheticals', () => {
  const spainScope = resolveGeoScopeSync(
    { destination: '' },
    { tripDestination: '西班牙', dayTitle: 'Day 1~2 · 台北 → 巴塞隆納', tripTitle: '西班牙朝聖之路' },
  );
  assert.deepEqual(spainScope.countryCodes, ['es']);
  assert.equal(spainScope.scopeLabel, '巴塞隆納');
  assert.equal(spainScope.isSubRegion, true);

  const kentingScope = resolveGeoScopeSync(
    { destination: '' },
    { tripDestination: '共同出遊', tripTitle: '2027 墾丁家族三日遊' },
  );
  assert.deepEqual(kentingScope.countryCodes, ['tw']);
  assert.equal(kentingScope.scopeLabel, '墾丁');
  assert.equal(kentingScope.isSubRegion, true);

  const paren = buildGeocodeQueries(
    { title: '老街溪步道(河岸公園)', destination: '桃園', category: 'sight' },
  );
  assert.equal(paren.countryCode, 'tw');
  assert.ok(paren.queries[0].includes('桃園'));
  assert.ok(paren.queries[0].includes('老街溪步道'));
});

test('resolveStopGeoScope dynamically resolves and caches unlisted countries via Nominatim', async () => {
  clearGeocodeCacheForTests();
  let calls = 0;
  const fakeFetch = async (url) => {
    calls += 1;
    assert.ok(String(url).includes('nominatim.openstreetmap.org'));
    return {
      ok: true,
      json: async () => ([{
        lat: '31.7917',
        lon: '-7.0926',
        addresstype: 'country',
        type: 'country',
        boundingbox: ['27.66', '35.92', '-13.17', '-0.99'],
        address: { country_code: 'ma' },
      }]),
    };
  };

  const first = await resolveStopGeoScope({}, { tripDestination: '摩洛哥', fetchImpl: fakeFetch });
  assert.deepEqual(first.countryCodes, ['ma']);
  assert.equal(first.countryCode, 'ma');
  assert.equal(first.needsDynamicLookup, false);
  assert.equal(calls, 1);

  const second = await resolveStopGeoScope({}, { tripDestination: '摩洛哥', fetchImpl: fakeFetch });
  assert.deepEqual(second.countryCodes, ['ma']);
  assert.equal(calls, 1); // Cached!
  clearGeocodeCacheForTests();
});

test('isStopOutOfScope flags wrong-country and far wrong-county pins while exempting airports', () => {
  const kyotoTrip = { title: '京都紅葉之旅', destination: '京都' };
  assert.equal(
    isStopOutOfScope({ title: '清水寺', hasCoords: true, lat: 25.033, lng: 121.5654, address: '台北市' }, kyotoTrip),
    true,
  );
  assert.equal(
    isStopOutOfScope({ title: '金閣寺', hasCoords: true, lat: 40.7128, lng: -74.006, address: 'New York, USA' }, kyotoTrip),
    true,
  );
  assert.equal(
    isStopOutOfScope({ title: '清水寺', hasCoords: true, lat: 34.9949, lng: 135.785, address: '京都市' }, kyotoTrip),
    false,
  );
  assert.equal(
    isStopOutOfScope({ title: '桃園國際機場', hasCoords: true, lat: 25.0797, lng: 121.2342, address: '桃園市大園區' }, kyotoTrip),
    false,
  );

  const taoyuanTrip = { title: '桃園親子小旅行', destination: '桃園' };
  assert.equal(
    isStopOutOfScope({ title: '東門市場', hasCoords: true, lat: 22.6273, lng: 120.3014, address: '高雄市' }, taoyuanTrip),
    true,
  );
  assert.equal(
    isStopOutOfScope({ title: '大溪老街', hasCoords: true, lat: 24.8835, lng: 121.2877, address: '桃園市大溪區' }, taoyuanTrip),
    false,
  );
});

test('extractDirectImageFromUrl, isUsableSpotImageUrl, and isGoodTravelPhotoCandidate filter bad assets cleanly', () => {
  assert.equal(
    extractDirectImageFromUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
  );
  assert.equal(
    extractDirectImageFromUrl('https://youtu.be/abc123DEF45'),
    'https://i.ytimg.com/vi/abc123DEF45/hqdefault.jpg',
  );
  assert.equal(
    extractDirectImageFromUrl('https://www.youtube.com/shorts/xyz987UVW12'),
    'https://i.ytimg.com/vi/xyz987UVW12/hqdefault.jpg',
  );
  assert.equal(
    extractDirectImageFromUrl('https://example.com/photos/kyoto.webp?w=800'),
    'https://example.com/photos/kyoto.webp?w=800',
  );

  // Reject Google Maps pins, favicons, SVGs, flags, and locator maps
  assert.equal(isUsableSpotImageUrl('https://maps.gstatic.com/tactile/pane/default_geocode-2x.png'), false);
  assert.equal(isUsableSpotImageUrl('https://example.com/favicon.ico'), false);
  assert.equal(isUsableSpotImageUrl('https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Flag_of_Tainan.svg/640px-Flag_of_Tainan.svg.png'), false);
  assert.equal(
    isGoodTravelPhotoCandidate({
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/a1/Taoyuan_map.jpg',
      title: 'File:桃園市行政區位置圖.jpg',
      mime: 'image/jpeg',
      width: 640,
      height: 480,
    }),
    false,
  );
  assert.equal(
    isGoodTravelPhotoCandidate({
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/a1/Daxi_Old_Street.jpg',
      title: 'File:Daxi_Old_Street.jpg',
      mime: 'image/jpeg',
      width: 640,
      height: 427,
    }),
    true,
  );
});

test('resolveSpotCoverImage enforces country bounds on Wikipedia and skips SVGs/maps', async () => {
  clearSpotImageCacheForTests();
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('zh.wikipedia.org')) {
      return {
        ok: true,
        json: async () => ({
          query: {
            pages: {
              1: {
                index: 1,
                title: '廈門同名老街',
                pageimage: 'Xiamen_Street.jpg',
                coordinates: [{ lat: 24.4798, lon: 118.0894 }], // Fujian, outside Taiwan bounds
                thumbnail: { source: 'https://upload.wikimedia.org/xiamen_wrong.jpg', width: 640, height: 420 },
              },
              2: {
                index: 2,
                title: '桃園市行政區位置圖',
                pageimage: 'Taoyuan_location.svg',
                coordinates: [{ lat: 24.99, lon: 121.3 }],
                thumbnail: { source: 'https://upload.wikimedia.org/Taoyuan_location.svg.png', width: 640, height: 480 },
              },
              3: {
                index: 3,
                title: '大溪老街',
                pageimage: 'Daxi_Old_Street.jpg',
                coordinates: [{ lat: 24.8835, lon: 121.2877 }],
                thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/Daxi_Old_Street.jpg/640px-Daxi_Old_Street.jpg', width: 640, height: 427 },
              },
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ query: { pages: {} } }) };
  };

  const img = await resolveSpotCoverImage(
    { title: '大溪老街', destination: '桃園', category: 'sight' },
    { fetchImpl: fakeFetch, allowMicrolink: false },
  );
  assert.ok(img.includes('Daxi_Old_Street.jpg'));
  clearSpotImageCacheForTests();
});

test('extractVisualTopics and Wikimedia Commons fallback fetch topic photos for obscure local shops', async () => {
  clearSpotImageCacheForTests();
  const douhuaSpot = {
    title: '巷口阿婆手工豆花',
    destination: '台南',
    category: 'food',
    notes: '夏天必吃冰涼傳統刨冰豆花',
  };
  const topics = extractVisualTopics(douhuaSpot);
  assert.ok(topics.some((t) => t.en.toLowerCase().includes('tofu pudding') || t.en.toLowerCase().includes('shaved ice')));

  const onsenSpot = {
    title: '礁溪包棟秘境',
    destination: '宜蘭',
    category: 'stay',
    notes: '可以泡溫泉看山景',
  };
  assert.equal(detectCoverVisualTheme(onsenSpot), 'stay_onsen');

  const seenUrls = [];
  const fakeFetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes('wikipedia.org')) {
      return { ok: true, json: async () => ({ query: { pages: {} } }) };
    }
    if (u.includes('commons.wikimedia.org')) {
      assert.ok(decodeURIComponent(u).includes('filetype:bitmap'));
      return {
        ok: true,
        json: async () => ({
          query: {
            pages: {
              10: {
                index: 1,
                title: 'File:Flag_of_Tainan.svg',
                imageinfo: [{ mime: 'image/svg+xml', thumburl: 'https://upload.wikimedia.org/flag.svg.png', thumbwidth: 640, thumbheight: 400 }],
              },
              11: {
                index: 2,
                title: 'File:Taiwan_Douhua_Dessert.jpg',
                imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/d/d1/Taiwan_Douhua_Dessert.jpg/640px-Taiwan_Douhua_Dessert.jpg', thumbwidth: 640, thumbheight: 480 }],
              },
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };

  const resolved = await resolveSpotCoverImage(douhuaSpot, { fetchImpl: fakeFetch, allowMicrolink: false });
  assert.ok(resolved.includes('Taiwan_Douhua_Dessert.jpg'));
  assert.ok(seenUrls.some((u) => u.includes('commons.wikimedia.org')));

  const batch = [{ ...douhuaSpot, imageUrl: '' }];
  await enrichSpotsWithImages(batch, { fetchImpl: fakeFetch, allowMicrolink: false, concurrency: 2 });
  assert.ok(batch[0].imageUrl.includes('Taiwan_Douhua_Dessert.jpg'));
  clearSpotImageCacheForTests();
});

test('findSpotImageCandidates deduplicates results and buildSpotFallbackCoverDataUri covers all themes safely', async () => {
  clearSpotImageCacheForTests();
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('zh.wikipedia.org')) {
      return {
        ok: true,
        json: async () => ({
          query: {
            pages: {
              1: { index: 1, title: '清水寺', thumbnail: { source: 'https://upload.wikimedia.org/kiyomizu_1.jpg', width: 640, height: 420 } },
              2: { index: 2, title: '清水寺舞台', thumbnail: { source: 'https://upload.wikimedia.org/kiyomizu_1.jpg', width: 640, height: 420 } },
              3: { index: 3, title: '東山', thumbnail: { source: 'https://upload.wikimedia.org/kiyomizu_2.jpg', width: 640, height: 420 } },
            },
          },
        }),
      };
    }
    if (u.includes('commons.wikimedia.org')) {
      return {
        ok: true,
        json: async () => ({
          query: {
            pages: {
              4: { index: 1, title: 'File:Kiyomizu_Autumn.jpg', imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://upload.wikimedia.org/kiyomizu_3.jpg', thumbwidth: 640, thumbheight: 420 }] },
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ query: { pages: {} } }) };
  };

  const cands = await findSpotImageCandidates(
    { title: '清水寺', destination: '京都', category: 'sight' },
    { fetchImpl: fakeFetch, allowMicrolink: false, limit: 5 },
  );
  assert.equal(cands.length, 3);
  assert.deepEqual(cands, [
    'https://upload.wikimedia.org/kiyomizu_1.jpg',
    'https://upload.wikimedia.org/kiyomizu_2.jpg',
    'https://upload.wikimedia.org/kiyomizu_3.jpg',
  ]);

  const themeSamples = [
    [{ title: '台南牛肉湯', category: 'food' }, 'food'],
    [{ title: '京都巷弄咖啡店', category: 'food' }, 'cafe'],
    [{ title: '礁溪溫泉旅館', category: 'stay' }, 'stay_onsen'],
    [{ title: '森林露營營地', category: 'stay' }, 'camping'],
    [{ title: '大溪老街', category: 'sight' }, 'temple_heritage'],
    [{ title: '墾丁白沙海灘', category: 'sight' }, 'coast_island'],
  ];
  for (const [sample, expectedTheme] of themeSamples) {
    assert.equal(detectCoverVisualTheme(sample), expectedTheme);
    const uri = buildSpotFallbackCoverDataUri(sample);
    assert.ok(uri.startsWith('data:image/svg+xml;charset=utf-8,'));
  }

  // Ensure XML/XSS characters in user titles are safely escaped
  const xssUri = buildSpotFallbackCoverDataUri({ title: '<script>alert("x")</script>', destination: '台南', category: 'food' });
  const decoded = decodeURIComponent(xssUri);
  assert.ok(!decoded.includes('<script>'));
  assert.ok(decoded.includes('&lt;script&gt;'));
  clearSpotImageCacheForTests();
});

test('cleanOcrExtractedText repairs CJK spacing, full-width chars, Day headers, time colons, and arrows', () => {
  const raw = 'Ｄａｙ １ ： 09 : 30  台 北 -> 京 都 清 水 寺 （ 入 內 參 觀 ）\n餐 食 ： 早 餐 / 機 上   晚 餐 / 湯 豆 腐\n住 宿 ： 京 都 大 倉 飯 店\n第 二 天   嵐 山 渡 月 橋 —> 金 閣 寺';
  const cleaned = cleanOcrExtractedText(raw);
  assert.ok(cleaned.includes('Day 1：09:30'));
  assert.ok(cleaned.includes('台北 → 京都清水寺（入內參觀）'));
  assert.ok(cleaned.includes('住宿：京都大倉飯店'));
  assert.ok(cleaned.includes('第2天'));
  assert.ok(cleaned.includes('嵐山渡月橋 → 金閣寺'));

  const parsed = parseAgencyItineraryText(cleaned);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.destination, '京都');
  assert.equal(parsed.daysCount, 2);
  assert.ok(parsed.days[0].stops.some((s) => s.title.includes('清水寺')));
  assert.ok(parsed.days[1].stops.some((s) => s.title.includes('嵐山渡月橋')));
  assert.ok(parsed.days[1].stops.some((s) => s.title.includes('金閣寺')));
  assert.ok(parsed.logistics.some((l) => l.kind === 'hotel' && l.title.includes('京都大倉飯店')));
});

test('hybrid PDF runs OCR only on image pages and merges native + OCR pages cleanly', async () => {
  const fakePdfBytes = Buffer.from('%PDF-1.7\n%hybrid', 'utf8');
  const fakePdfAb = fakePdfBytes.buffer.slice(fakePdfBytes.byteOffset, fakePdfBytes.byteOffset + fakePdfBytes.byteLength);
  const ocrPagesCalled = [];

  const res = await extractItineraryFromFile(
    { name: 'kyoto_hybrid.pdf', size: fakePdfAb.byteLength, arrayBuffer: async () => fakePdfAb },
    {
      pdfjsLoader: async () => ({
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 2,
            getPage: async (pageNum) => ({
              pageNum,
              getTextContent: async () => ({
                items: pageNum === 1
                  ? [
                      { str: '京都紅葉慢活之旅', transform: [1, 0, 0, 1, 40, 760] },
                      { str: '第1天 台北 → 清水寺 → 二年坂', transform: [1, 0, 0, 1, 40, 730] },
                      { str: '住宿：京都大倉飯店', transform: [1, 0, 0, 1, 40, 700] },
                    ]
                  : [],
              }),
            }),
          }),
        }),
      }),
      ocrRecognizer: async (_source, ctx) => {
        ocrPagesCalled.push(ctx.pageNumber);
        return '第 2 天  嵐 山 竹 林 -> 金 閣 寺\n住 宿 ： 京 都 大 倉 飯 店';
      },
    },
  );

  assert.deepEqual(ocrPagesCalled, [2]);
  assert.equal(res.wasOcr, true);
  assert.equal(res.ocrPagesCount, 1);
  assert.equal(res.formatLabel, 'PDF (圖形 OCR)');
  assert.equal(res.parsed.ok, true);
  assert.equal(res.parsed.daysCount, 2);
  assert.ok(res.parsed.days[0].stops.some((s) => s.title.includes('清水寺')));
  assert.ok(res.parsed.days[1].stops.some((s) => s.title.includes('金閣寺')));
});

test('direct PNG/JPG screenshot import runs OCR and supports live text reparse in spot library', async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const pngAb = pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength);
  const ocrText = '台南兩日美食\nDay 1：國華街牛肉湯 -> 神農街\nDay 2：安平古堡 -> 奇美博物館';

  const tourRes = await extractItineraryFromFile(
    { name: 'tainan_poster.png', size: pngAb.byteLength, arrayBuffer: async () => pngAb },
    { ocrRecognizer: async () => ocrText },
  );
  assert.equal(tourRes.formatLabel, '圖片 OCR');
  assert.equal(tourRes.wasOcr, true);
  assert.equal(tourRes.parsed.ok, true);
  assert.equal(tourRes.parsed.daysCount, 2);

  const spotRes = await extractFileForSpotLibrary(
    { name: 'tainan_poster.png', size: pngAb.byteLength, arrayBuffer: async () => pngAb },
    { ocrRecognizer: async () => ocrText },
  );
  assert.equal(spotRes.formatLabel, '圖片 OCR');
  assert.equal(spotRes.wasOcr, true);
  assert.equal(spotRes.candidateSpots.length, 4);

  const editedText = spotRes.extractedText.replace('神農街', '赤崁樓');
  const reparsed = reparseExtractedTextForSpotLibrary(editedText, {
    fileName: 'tainan_poster.png',
    formatLabel: '圖片 OCR',
    wasOcr: true,
  });
  assert.equal(reparsed.candidateSpots.length, 4);
  assert.ok(reparsed.candidateSpots.some((s) => s.title.includes('赤崁樓')));
  assert.ok(!reparsed.candidateSpots.some((s) => s.title.includes('神農街')));
});

test('AbortSignal stops multi-page scanned PDF OCR early and preserves completed pages', async () => {
  const fakePdfBytes = Buffer.from('%PDF-1.7\n%scanned4', 'utf8');
  const fakePdfAb = fakePdfBytes.buffer.slice(fakePdfBytes.byteOffset, fakePdfBytes.byteOffset + fakePdfBytes.byteLength);
  const ac = new AbortController();

  const res = await extractItineraryFromFile(
    { name: 'long_scan.pdf', size: fakePdfAb.byteLength, arrayBuffer: async () => fakePdfAb },
    {
      signal: ac.signal,
      pdfjsLoader: async () => ({
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 4,
            getPage: async (pageNum) => ({
              pageNum,
              getTextContent: async () => ({ items: [] }),
            }),
          }),
        }),
      }),
      ocrRecognizer: async (_source, ctx) => {
        if (ctx.pageNumber === 1) return '第1天 台北 → 清水寺 → 二年坂';
        if (ctx.pageNumber === 2) {
          ac.abort();
          return '第2天 嵐山竹林 → 金閣寺';
        }
        throw new Error('Should not OCR pages after abort');
      },
    },
  );

  assert.equal(res.abortedEarly, true);
  assert.equal(res.ocrPagesCount, 2);
  assert.equal(res.parsed.ok, true);
  assert.equal(res.parsed.daysCount, 2);
});

test('extractPdfContent passes isEvalSupported: false, cleans up pages, and destroys loadingTask on success and error', async () => {
  const fakePdfBytes = Buffer.from('%PDF-1.7\n%lifecycle', 'utf8');
  let capturedParams = null;
  let destroyCalls = 0;
  const cleanedPages = [];

  const res = await extractPdfContent(fakePdfBytes, {
    pdfjsLoader: async () => ({
      getDocument: (params) => {
        capturedParams = params;
        return {
          promise: Promise.resolve({
            numPages: 2,
            getPage: async (pageNum) => ({
              cleanup: () => cleanedPages.push(pageNum),
              getTextContent: async () => ({
                items: pageNum === 1
                  ? [{ str: '第1天 台北車站出發 → 京都清水寺 → 二年坂老街散步 → 晚餐湯豆腐料理', transform: [1, 0, 0, 1, 40, 760] }]
                  : [],
              }),
            }),
          }),
          destroy: async () => { destroyCalls += 1; },
        };
      },
    }),
    ocrRecognizer: async () => '第2天 嵐山渡月橋 → 金閣寺 → 京都車站',
  });

  assert.equal(capturedParams.isEvalSupported, false);
  assert.equal(res.wasOcr, true);
  assert.equal(destroyCalls, 1);
  assert.deepEqual(cleanedPages.sort((a, b) => a - b), [1, 2]);

  let errorDestroyCalls = 0;
  const errorCleaned = [];
  await assert.rejects(
    () => extractPdfContent(fakePdfBytes, {
      pdfjsLoader: async () => ({
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 1,
            getPage: async () => ({
              cleanup: () => errorCleaned.push(1),
              getTextContent: async () => ({ items: [] }),
            }),
          }),
          destroy: async () => { errorDestroyCalls += 1; },
        }),
      }),
    }),
    /掃描圖片型 PDF/,
  );
  assert.equal(errorDestroyCalls, 1);
  assert.deepEqual(errorCleaned, [1]);
});

test('extractPdfContent handles PasswordException immediately and reconstructPdfPageLines adapts to large headers and vertical CJK', async () => {
  const fakePdfBytes = Buffer.from('%PDF-1.7\n%encrypted', 'utf8');
  let loaderCalls = 0;
  let destroyCalls = 0;

  await assert.rejects(
    () => extractPdfContent(fakePdfBytes, {
      pdfjsLoader: async () => {
        loaderCalls += 1;
        return {
          getDocument: () => ({
            promise: Promise.reject(Object.assign(new Error('No password given'), { name: 'PasswordException' })),
            destroy: async () => { destroyCalls += 1; },
          }),
        };
      },
    }),
    /受密碼保護/,
  );
  assert.equal(loaderCalls, 1);
  assert.equal(destroyCalls, 1);

  // Large-font header (height: 24 -> adaptive tolerance ~10.8pt) keeps items 7pt apart on one line
  const headerLines = reconstructPdfPageLines([
    { str: '京都賞楓', height: 24, transform: [24, 0, 0, 24, 40, 700] },
    { str: '五日遊', height: 24, transform: [24, 0, 0, 24, 140, 707] },
    { str: 'Day 1: 清水寺', height: 12, transform: [12, 0, 0, 12, 40, 650] },
  ]);
  assert.deepEqual(headerLines, ['京都賞楓五日遊', 'Day 1: 清水寺']);

  // Predominantly vertical CJK (dir: 'ttb') groups by X column right-to-left, parts top-to-bottom
  const verticalLines = reconstructPdfPageLines([
    { str: '清水寺', dir: 'ttb', height: 12, transform: [12, 0, 0, 12, 200, 650] },
    { str: '第一天', dir: 'ttb', height: 12, transform: [12, 0, 0, 12, 200, 720] },
    { str: '金閣寺', dir: 'ttb', height: 12, transform: [12, 0, 0, 12, 160, 650] },
    { str: '第二天', dir: 'ttb', height: 12, transform: [12, 0, 0, 12, 160, 720] },
  ]);
  assert.deepEqual(verticalLines, ['第一天清水寺', '第二天金閣寺']);
});

test('AbortSignal cancels mid-page PDF renderTask and terminates hanging Tesseract worker while keeping completed pages', async () => {
  const fakePdfBytes = Buffer.from('%PDF-1.7\n%midabort', 'utf8');
  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: '',
        fillRect: () => {},
        getImageData: () => ({ data: new Uint8ClampedArray(4) }),
        putImageData: () => {},
      }),
    }),
  };

  try {
    // 1. Abort during page.render() cancels renderTask immediately
    const renderAc = new AbortController();
    let renderCanceled = false;
    let destroyCalls = 0;

    await assert.rejects(
      () => extractPdfContent(fakePdfBytes, {
        signal: renderAc.signal,
        pdfjsLoader: async () => ({
          getDocument: () => ({
            promise: Promise.resolve({
              numPages: 1,
              getPage: async () => ({
                getTextContent: async () => ({ items: [] }),
                getViewport: () => ({ width: 800, height: 1000 }),
                render: () => {
                  let rejectRender;
                  const promise = new Promise((_, rej) => { rejectRender = rej; });
                  setTimeout(() => renderAc.abort(), 10);
                  return {
                    promise,
                    cancel: () => {
                      renderCanceled = true;
                      rejectRender(Object.assign(new Error('Cancelled'), { name: 'RenderingCancelledException' }));
                    },
                  };
                },
              }),
            }),
            destroy: async () => { destroyCalls += 1; },
          }),
        }),
        tesseractLoader: async () => ({
          createWorker: async () => ({
            recognize: async () => ({ data: { text: '' } }),
            terminate: async () => {},
          }),
        }),
      }),
      /尚未完成任何頁面/,
    );
    assert.equal(renderCanceled, true);
    assert.equal(destroyCalls, 1);

    // 2. Abort during worker.recognize() on page 2 calls worker.terminate() and preserves page 1 text
    const ocrAc = new AbortController();
    let terminateCalls = 0;
    let callCount = 0;
    let destroyCalls2 = 0;

    const res = await extractPdfContent(fakePdfBytes, {
      signal: ocrAc.signal,
      pdfjsLoader: async () => ({
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 2,
            getPage: async () => ({
              getTextContent: async () => ({ items: [] }),
              getViewport: () => ({ width: 800, height: 1000 }),
              render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
            }),
          }),
          destroy: async () => { destroyCalls2 += 1; },
        }),
      }),
      tesseractLoader: async () => ({
        createWorker: async () => ({
          recognize: async () => {
            callCount += 1;
            if (callCount === 1) {
              return { data: { text: '第1天 台北 → 京都清水寺 → 二年坂老街' } };
            }
            setTimeout(() => ocrAc.abort(), 10);
            return new Promise(() => {}); // Hangs until terminated
          },
          terminate: async () => { terminateCalls += 1; },
        }),
      }),
    });

    assert.equal(terminateCalls, 1);
    assert.equal(destroyCalls2, 1);
    assert.equal(res.abortedEarly, true);
    assert.equal(res.ocrPagesCount, 1);
    assert.ok(res.text.includes('清水寺'));
  } finally {
    if (prevDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
  }
});

test('extractImageOcrContent propagates Tesseract errorHandler errors promptly and terminates worker', async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  let terminateCalls = 0;

  await assert.rejects(
    () => extractImageOcrContent(pngBytes, 'image/png', {
      tesseractLoader: async () => ({
        createWorker: async (_langs, _oem, opts) => ({
          recognize: async () => {
            setTimeout(() => opts?.errorHandler?.(new Error('WASM OOM')), 10);
            return new Promise(() => {});
          },
          terminate: async () => { terminateCalls += 1; },
        }),
      }),
    }),
    /WASM OOM/,
  );
  assert.equal(terminateCalls, 1);
});
