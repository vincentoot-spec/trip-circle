const DEFAULT_SLOTS = ['09:30', '11:30', '13:30', '15:30', '17:30', '19:30', '21:00'];

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle distance in kilometers between two coordinate points.
 */
export function haversineKm(a, b) {
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function totalRouteDistanceKm(items) {
  const geo = items.filter((item) => item && item.hasCoords && Number.isFinite(item.lat) && Number.isFinite(item.lng));
  let sum = 0;
  for (let i = 1; i < geo.length; i += 1) {
    sum += haversineKm(geo[i - 1], geo[i]);
  }
  return sum;
}

function assignTimeSlots(items) {
  return items.map((item, idx) => ({
    ...item,
    timeSlot: DEFAULT_SLOTS[idx] || `${String(Math.min(22, 9 + idx * 2)).padStart(2, '0')}:00`,
  }));
}

function twoOptOptimize(route) {
  if (route.length < 4) return route;
  const best = [...route];
  let improved = true;
  let iterations = 0;
  while (improved && iterations < 20) {
    improved = false;
    iterations += 1;
    for (let i = 1; i < best.length - 1; i += 1) {
      for (let j = i + 1; j < best.length; j += 1) {
        const beforeA = best[i - 1];
        const a = best[i];
        const b = best[j];
        const afterB = j + 1 < best.length ? best[j + 1] : null;
        const currentDist =
          haversineKm(beforeA, a) + (afterB ? haversineKm(b, afterB) : 0);
        const swappedDist =
          haversineKm(beforeA, b) + (afterB ? haversineKm(a, afterB) : 0);
        if (swappedDist + 0.001 < currentDist) {
          const reversed = best.slice(i, j + 1).reverse();
          best.splice(i, reversed.length, ...reversed);
          improved = true;
        }
      }
    }
  }
  return best;
}

/**
 * Re-orders a single day's stops to minimize travel distance via
 * Nearest-Neighbor followed by 2-Opt refinement. Places stays at the end
 * when multiple stops exist, and preserves non-geocoded notes smoothly.
 */
export function optimizeSingleDayRoute(items) {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? [...items] : [];

  const hasLocked = items.some((i) => i && i.locked === true);
  const optimizeUnlocked = (unlockedItems, anchorStart) => {
    const stays = unlockedItems.filter((i) => i.category === 'stay');
    const active = unlockedItems.filter((i) => i.category !== 'stay');
    const geo = active.filter((i) => i.hasCoords && Number.isFinite(i.lat) && Number.isFinite(i.lng));
    const nonGeo = active.filter((i) => !(i.hasCoords && Number.isFinite(i.lat) && Number.isFinite(i.lng)));

    let orderedGeo = [];
    if (geo.length <= 2) {
      orderedGeo = [...geo];
    } else {
      const remaining = [...geo].sort((a, b) => a.lng - b.lng || b.lat - a.lat);
      let startIdx = 0;
      if (anchorStart) {
        let bestAnchorDist = Infinity;
        for (let i = 0; i < remaining.length; i += 1) {
          const d = haversineKm(anchorStart, remaining[i]);
          if (d < bestAnchorDist) {
            bestAnchorDist = d;
            startIdx = i;
          }
        }
      }
      const route = [remaining.splice(startIdx, 1)[0]];
      while (remaining.length > 0) {
        const last = route[route.length - 1];
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < remaining.length; i += 1) {
          const d = haversineKm(last, remaining[i]);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        route.push(remaining.splice(bestIdx, 1)[0]);
      }
      orderedGeo = twoOptOptimize(route);
    }

    return [...orderedGeo, ...nonGeo, ...stays];
  };

  if (!hasLocked) {
    return assignTimeSlots(optimizeUnlocked(items, null));
  }

  const lockedMap = new Map();
  const unlocked = [];
  items.forEach((item, idx) => {
    if (item && item.locked === true) {
      lockedMap.set(idx, { ...item });
    } else if (item) {
      unlocked.push(item);
    }
  });

  const firstLocked = lockedMap.get(0);
  const anchorStart =
    firstLocked && firstLocked.hasCoords && Number.isFinite(firstLocked.lat) && Number.isFinite(firstLocked.lng)
      ? firstLocked
      : null;

  const unlockedOrdered = optimizeUnlocked(unlocked, anchorStart);
  const result = [];
  let uIdx = 0;
  for (let idx = 0; idx < items.length; idx += 1) {
    if (lockedMap.has(idx)) {
      result.push(lockedMap.get(idx));
    } else {
      const next = unlockedOrdered[uIdx];
      uIdx += 1;
      if (next) {
        result.push({
          ...next,
          timeSlot: DEFAULT_SLOTS[idx] || `${String(Math.min(22, 9 + idx * 2)).padStart(2, '0')}:00`,
        });
      }
    }
  }
  return result;
}

function kMeansCluster(points, k) {
  if (k <= 1 || points.length <= 1) {
    return [points];
  }
  const effectiveK = Math.min(k, points.length);
  // Deterministic farthest-first seeding for balanced geographic separation
  const sorted = [...points].sort((a, b) => a.lat - b.lat || a.lng - b.lng);
  const centroids = [{ lat: sorted[0].lat, lng: sorted[0].lng }];
  while (centroids.length < effectiveK) {
    let farthest = sorted[0];
    let bestMinDist = -1;
    for (const p of sorted) {
      const minD = Math.min(...centroids.map((c) => haversineKm(p, c)));
      if (minD > bestMinDist) {
        bestMinDist = minD;
        farthest = p;
      }
    }
    centroids.push({ lat: farthest.lat, lng: farthest.lng });
  }

  let assignments = new Array(points.length).fill(0);
  for (let iter = 0; iter < 12; iter += 1) {
    let changed = false;
    for (let i = 0; i < points.length; i += 1) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < effectiveK; c += 1) {
        const d = haversineKm(points[i], centroids[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      if (assignments[i] !== bestC) {
        assignments[i] = bestC;
        changed = true;
      }
    }
    if (!changed) break;

    for (let c = 0; c < effectiveK; c += 1) {
      let sumLat = 0;
      let sumLng = 0;
      let count = 0;
      for (let i = 0; i < points.length; i += 1) {
        if (assignments[i] === c) {
          sumLat += points[i].lat;
          sumLng += points[i].lng;
          count += 1;
        }
      }
      if (count > 0) {
        centroids[c] = { lat: sumLat / count, lng: sumLng / count };
      }
    }
  }

  const buckets = Array.from({ length: k }, () => []);
  for (let i = 0; i < points.length; i += 1) {
    buckets[assignments[i]].push(points[i]);
  }
  return buckets;
}

function spotToStopItem(spot, idx) {
  return {
    id: `${spot.id || 'stop'}-${idx}`,
    spotId: spot.id || '',
    title: spot.title || '未命名景點',
    category: spot.category || 'sight',
    destination: spot.destination || '',
    timeSlot: '09:30',
    durationMins: spot.category === 'food' ? 75 : spot.category === 'stay' ? 60 : 90,
    transportNote: '',
    notes: String(spot.notes || spot.summary || '').replace(/^【踩點:[^】]+】\s*/, '').trim(),
    address: spot.address || '',
    placeId: spot.placeId || '',
    sourceUrl: spot.sourceUrl || '',
    hasCoords: Boolean(spot.hasCoords && Number.isFinite(spot.lat) && Number.isFinite(spot.lng)),
    lat: Number.isFinite(spot.lat) ? spot.lat : 0,
    lng: Number.isFinite(spot.lng) ? spot.lng : 0,
    locked: false,
  };
}

/**
 * Generates a multi-day itinerary from selected inspiration spots:
 * 1. Prioritizes higher voteCount spots.
 * 2. Clusters geocoded non-stay spots into geographic days via K-Means.
 * 3. Optimizes each day's stop ordering via Nearest-Neighbor + 2-Opt.
 * 4. Evenly interleaves non-geocoded notes and anchors stays cleanly.
 */
export function generateSmartSchedule(spots, daysCount) {
  const safeDays = Math.max(1, Math.min(90, Math.floor(Number(daysCount) || 1)));
  const ranked = [...(Array.isArray(spots) ? spots : [])].sort(
    (a, b) => (Number(b.voteCount) || 0) - (Number(a.voteCount) || 0),
  );

  const stops = ranked.map((spot, idx) => spotToStopItem(spot, idx));
  const stays = stops.filter((s) => s.category === 'stay');
  const activeGeo = stops.filter((s) => s.category !== 'stay' && s.hasCoords);
  const activeNonGeo = stops.filter((s) => s.category !== 'stay' && !s.hasCoords);

  const dayBuckets = kMeansCluster(activeGeo, safeDays);

  // Distribute non-geocoded notes to whichever day currently has fewest stops
  for (const item of activeNonGeo) {
    let minIdx = 0;
    for (let i = 1; i < dayBuckets.length; i += 1) {
      if (dayBuckets[i].length < dayBuckets[minIdx].length) {
        minIdx = i;
      }
    }
    dayBuckets[minIdx].push(item);
  }

  // Spread stays evenly (defaulting last day if fewer nights than days)
  stays.forEach((stay, idx) => {
    const dayIdx = Math.min(safeDays - 1, idx);
    dayBuckets[dayIdx].push(stay);
  });

  // Sort buckets by mean longitude/latitude for coherent multi-day progression
  const nonEmptyMeta = dayBuckets
    .map((bucket) => {
      const geoItems = bucket.filter((b) => b.hasCoords);
      const meanLat =
        geoItems.length > 0
          ? geoItems.reduce((acc, g) => acc + g.lat, 0) / geoItems.length
          : 0;
      const meanLng =
        geoItems.length > 0
          ? geoItems.reduce((acc, g) => acc + g.lng, 0) / geoItems.length
          : 0;
      return { bucket, hasGeo: geoItems.length > 0, meanLat, meanLng };
    })
    .sort((a, b) => {
      if (a.hasGeo !== b.hasGeo) return a.hasGeo ? -1 : 1;
      return a.meanLng - b.meanLng || b.meanLat - a.meanLat;
    });

  return nonEmptyMeta.map(({ bucket }, idx) => {
    const optimized = optimizeSingleDayRoute(bucket);
    const primaryDest =
      optimized.find((s) => s.destination)?.destination || '';
    return {
      dayNumber: idx + 1,
      title: primaryDest ? `Day ${idx + 1} · ${primaryDest}` : `Day ${idx + 1} 精彩行程`,
      stops: optimized,
    };
  });
}

export function moveStopToIndex(stops, fromIdx, toIdx) {
  if (!Array.isArray(stops)) return [];
  const next = [...stops];
  if (next.length <= 1) return next;
  const from = Math.trunc(Number(fromIdx));
  const clampedTo = Math.max(0, Math.min(next.length - 1, Math.trunc(Number(toIdx))));
  if (!Number.isFinite(from) || from < 0 || from >= next.length || from === clampedTo) {
    return next;
  }
  const [item] = next.splice(from, 1);
  next.splice(clampedTo, 0, item);
  return next;
}

export function reconcileTripsWithSpots(trips, spots) {
  const spotMap = new Map();
  for (const s of Array.isArray(spots) ? spots : []) {
    if (s && s.id) spotMap.set(s.id, s);
  }
  const changedTrips = [];
  for (const trip of Array.isArray(trips) ? trips : []) {
    let tripChanged = false;
    for (const day of Array.isArray(trip?.days) ? trip.days : []) {
      for (const stop of Array.isArray(day?.stops) ? day.stops : []) {
        if (!stop || !stop.spotId) continue;
        const src = spotMap.get(stop.spotId);
        if (!src) continue;
        const nextHasCoords = Boolean(
          src.hasCoords && Number.isFinite(Number(src.lat)) && Number.isFinite(Number(src.lng)),
        );
        const nextLat = nextHasCoords ? Number(src.lat) : 0;
        const nextLng = nextHasCoords ? Number(src.lng) : 0;
        const nextAddress = src.address || '';
        const nextTitle = src.title || stop.title || '未命名景點';
        const nextCategory = src.category || stop.category || 'sight';
        const nextDestination = src.destination || '';
        const nextSourceUrl = src.sourceUrl || '';

        if (
          Boolean(stop.hasCoords) !== nextHasCoords ||
          Number(stop.lat || 0) !== nextLat ||
          Number(stop.lng || 0) !== nextLng ||
          String(stop.address || '') !== nextAddress ||
          String(stop.title || '') !== nextTitle ||
          String(stop.category || 'sight') !== nextCategory ||
          String(stop.destination || '') !== nextDestination ||
          String(stop.sourceUrl || '') !== nextSourceUrl
        ) {
          stop.hasCoords = nextHasCoords;
          stop.lat = nextLat;
          stop.lng = nextLng;
          stop.address = nextAddress;
          stop.title = nextTitle;
          stop.category = nextCategory;
          stop.destination = nextDestination;
          stop.sourceUrl = nextSourceUrl;
          tripChanged = true;
        }
      }
    }
    if (tripChanged) {
      changedTrips.push(trip);
    }
  }
  return { changedTrips };
}

export function buildSmartTripDraft(selectedSpots, scopeDest = 'all', circleName = '') {
  const list = Array.isArray(selectedSpots) ? selectedSpots : [];
  let destination = '';
  if (scopeDest && scopeDest !== 'all') {
    destination = String(scopeDest).trim();
  } else {
    const counts = new Map();
    for (const s of list) {
      const d = String(s?.destination || '').trim();
      if (!d || d === '待分類地區' || d === '未分類地區') continue;
      counts.set(d, (counts.get(d) || 0) + 1);
    }
    let bestCount = 0;
    for (const [d, c] of counts.entries()) {
      if (c > bestCount) {
        bestCount = c;
        destination = d;
      }
    }
  }

  let daysCount = 3;
  if (list.length > 0 && list.length <= 3) {
    daysCount = 1;
  } else if (list.length > 3) {
    daysCount = Math.min(7, Math.ceil(list.length / 3));
  }

  const title = destination
    ? `${destination} ${daysCount}日出遊計畫`
    : `${String(circleName || '').trim() || '共同'}出遊計畫`;

  return { title, destination, daysCount };
}
