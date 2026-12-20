import test from 'node:test';
import assert from 'node:assert/strict';
import { isBlockedIpAddress, validatePublicHttpUrl } from '../src/lib/ssrfGuard.mjs';
import {
  generateSmartSchedule,
  optimizeSingleDayRoute,
  totalRouteDistanceKm,
} from '../src/lib/tripScheduler.mjs';

test('SSRF guard blocks private, loopback, link-local, metadata, and IPv4-mapped IPv6 addresses', () => {
  const blocked = [
    '127.0.0.1',
    '127.0.0.2',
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
  for (const ip of blocked) {
    assert.equal(isBlockedIpAddress(ip), true, `Expected ${ip} to be blocked`);
  }

  assert.equal(isBlockedIpAddress('8.8.8.8'), false);
  assert.equal(isBlockedIpAddress('1.1.1.1'), false);
  assert.equal(isBlockedIpAddress('2001:4860:4860::8888'), false);
});

test('validatePublicHttpUrl rejects non-HTTP schemes, internal hosts, and private DNS resolutions', async () => {
  await assert.rejects(() => validatePublicHttpUrl('file:///etc/passwd'));
  await assert.rejects(() => validatePublicHttpUrl('http://localhost:8080/secret'));
  await assert.rejects(() => validatePublicHttpUrl('http://metadata.google.internal/computeMetadata/v1/'));
  await assert.rejects(() =>
    validatePublicHttpUrl('https://evil.example.com', async () => [{ address: '10.1.2.3', family: 4 }]),
  );

  const okUrl = await validatePublicHttpUrl('https://travel.example.com/kyoto', async () => [
    { address: '93.184.216.34', family: 4 },
  ]);
  assert.equal(okUrl.hostname, 'travel.example.com');
});

test('optimizeSingleDayRoute shortens a zig-zag route and assigns ordered time slots', () => {
  // Synthetic Cartesian test points (not real place data)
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
  assert.ok(afterKm < beforeKm, `Expected optimized distance ${afterKm} < original ${beforeKm}`);
  assert.equal(optimized[0].timeSlot, '09:30');
  assert.equal(optimized[1].timeSlot, '11:30');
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

  const day1Ids = days[0].stops.map((s) => s.spotId);
  const day2Ids = days[1].stops.map((s) => s.spotId);
  assert.ok(day1Ids.includes('w1') && day1Ids.includes('w2'), 'West cluster should stay together on Day 1');
  assert.ok(day2Ids.includes('e1') && day2Ids.includes('e2'), 'East cluster should stay together on Day 2');
});
