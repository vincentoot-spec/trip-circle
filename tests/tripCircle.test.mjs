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
  generateSmartSchedule,
  optimizeSingleDayRoute,
  totalRouteDistanceKm,
} from '../src/tripScheduler.mjs';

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
