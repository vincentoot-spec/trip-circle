import React, { useEffect, useMemo, useState } from 'react';
import {
  APIProvider,
  Map as GoogleMap,
  AdvancedMarker,
  Pin,
  InfoWindow,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { Navigation, ExternalLink } from 'lucide-react';
import type { TripStopItem } from '../types';

interface TripMapPanelProps {
  stops: TripStopItem[];
  dayLabel: string;
}

interface RouteOverlayProps {
  stops: TripStopItem[];
  onRouteError: (msg: string | null) => void;
  onRouteStats: (stats: { distanceText: string; durationText: string } | null) => void;
}

function buildPlaceNavUrl(stop: TripStopItem): string {
  const query = stop.hasCoords
    ? `${stop.lat},${stop.lng}`
    : stop.address || stop.title;
  const base = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  return stop.placeId ? `${base}&query_place_id=${encodeURIComponent(stop.placeId)}` : base;
}

function buildMultiStopNavUrl(stops: TripStopItem[]): string {
  const valid = stops.filter((s) => s.hasCoords || s.address);
  if (valid.length < 2) {
    return valid.length === 1 ? buildPlaceNavUrl(valid[0]) : 'https://www.google.com/maps';
  }
  const fmt = (s: TripStopItem) => (s.hasCoords ? `${s.lat},${s.lng}` : s.address);
  const origin = fmt(valid[0]);
  const destination = fmt(valid[valid.length - 1]);
  const waypoints = valid.slice(1, -1).slice(0, 8).map(fmt).join('|');
  const params = new URLSearchParams({
    api: '1',
    origin,
    destination,
    travelmode: 'driving',
  });
  if (waypoints) params.set('waypoints', waypoints);
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

function formatDurationSeconds(rawDuration: string | undefined): string {
  if (!rawDuration) return '';
  const match = rawDuration.match(/^(\d+)s$/);
  if (!match) return rawDuration;
  const mins = Math.round(Number(match[1]) / 60);
  if (mins < 60) return `約 ${mins} 分鐘`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `約 ${h} 小時 ${m} 分` : `約 ${h} 小時`;
}

const RouteSegmentsOverlay: React.FC<RouteOverlayProps> = ({
  stops,
  onRouteError,
  onRouteStats,
}) => {
  const map = useMap();
  const geometryLib = useMapsLibrary('geometry');
  const geoStops = useMemo(
    () => stops.filter((s) => s.hasCoords && Number.isFinite(s.lat) && Number.isFinite(s.lng)),
    [stops],
  );

  useEffect(() => {
    if (!map || geoStops.length === 0) return;
    const bounds = new google.maps.LatLngBounds();
    geoStops.forEach((s) => bounds.extend({ lat: s.lat, lng: s.lng }));
    if (geoStops.length === 1) {
      map.setCenter({ lat: geoStops[0].lat, lng: geoStops[0].lng });
      map.setZoom(14);
    } else {
      map.fitBounds(bounds, 48);
    }
  }, [map, geoStops]);

  useEffect(() => {
    if (!map || !geometryLib || geoStops.length < 2) {
      onRouteStats(null);
      onRouteError(null);
      return;
    }

    let cancelled = false;
    const polylines: google.maps.Polyline[] = [];

    (async () => {
      try {
        let totalMeters = 0;
        let totalSeconds = 0;
        for (let i = 0; i < Math.min(geoStops.length - 1, 8); i += 1) {
          const from = geoStops[i];
          const to = geoStops[i + 1];
          const resp = await fetch('/api/routes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              origin: from.placeId ? { placeId: from.placeId } : { lat: from.lat, lng: from.lng },
              destination: to.placeId ? { placeId: to.placeId } : { lat: to.lat, lng: to.lng },
              travelMode: 'DRIVE',
            }),
          });
          const data = await resp.json().catch(() => null);
          if (!resp.ok) {
            if (!cancelled) {
              onRouteError(data?.error || `路線計算失敗（${resp.status}）`);
              onRouteStats(null);
            }
            return;
          }
          const route = data?.routes?.[0];
          const encoded = route?.polyline?.encodedPolyline;
          if (typeof route?.distanceMeters === 'number') totalMeters += route.distanceMeters;
          const secMatch = typeof route?.duration === 'string' ? route.duration.match(/^(\d+)s$/) : null;
          if (secMatch) totalSeconds += Number(secMatch[1]);
          if (encoded && !cancelled) {
            const path = geometryLib.encoding.decodePath(encoded);
            polylines.push(
              new google.maps.Polyline({
                path,
                map,
                strokeColor: '#0E5A5A',
                strokeOpacity: 0.85,
                strokeWeight: 5,
              }),
            );
          }
        }
        if (!cancelled) {
          onRouteError(null);
          onRouteStats({
            distanceText: `${(totalMeters / 1000).toFixed(1)} 公里`,
            durationText: formatDurationSeconds(`${totalSeconds}s`),
          });
        }
      } catch {
        if (!cancelled) {
          onRouteError('無法連線至後端路線服務，請稍後再試。');
          onRouteStats(null);
        }
      }
    })();

    return () => {
      cancelled = true;
      polylines.forEach((p) => p.setMap(null));
    };
  }, [map, geometryLib, geoStops, onRouteError, onRouteStats]);

  return null;
};

export const TripMapPanel: React.FC<TripMapPanelProps> = ({ stops, dayLabel }) => {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  const mapId = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID';

  const [selected, setSelected] = useState<TripStopItem | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [routeStats, setRouteStats] = useState<{ distanceText: string; durationText: string } | null>(
    null,
  );

  const geoStops = useMemo(
    () => stops.filter((s) => s.hasCoords && Number.isFinite(s.lat) && Number.isFinite(s.lng)),
    [stops],
  );

  useEffect(() => {
    (window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
      setAuthError('地圖驗證失敗（gm_authFailure），請確認金鑰網域限制與已啟用的服務。');
    };
  }, []);

  const navUrl = buildMultiStopNavUrl(stops);

  return (
    <div className="card-panel">
      <div className="section-bar" style={{ marginBottom: 10 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1.05rem' }}>{dayLabel} 動線地圖</h3>
          {routeStats ? (
            <p className="ext-subtitle">
              預估車程：{routeStats.distanceText} · {routeStats.durationText}
            </p>
          ) : (
            <p className="ext-subtitle">已標記 {geoStops.length} 個具座標地點</p>
          )}
        </div>
        {stops.length > 0 && (
          <a
            id="link-open-google-maps-route"
            href={navUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-ghost"
          >
            <Navigation size={15} />
            Google Maps 導航
          </a>
        )}
      </div>

      {(!apiKey || authError) && (
        <div role="alert" className="map-alert">
          {authError ??
            '尚未設定 VITE_GOOGLE_MAPS_API_KEY，因此目前不顯示內嵌互動地圖。您仍可點擊右上方「Google Maps 導航」直接開啟完整路線。'}
        </div>
      )}

      {routeError && (
        <div role="alert" className="map-alert">
          {routeError}
        </div>
      )}

      {apiKey && !authError && (
        <APIProvider apiKey={apiKey} language="zh-TW" region="TW">
          <div className="map-container">
            <GoogleMap
              defaultCenter={
                geoStops[0]
                  ? { lat: geoStops[0].lat, lng: geoStops[0].lng }
                  : { lat: 25.033964, lng: 121.564468 }
              }
              defaultZoom={geoStops.length > 0 ? 13 : 11}
              mapId={mapId}
              internalUsageAttributionIds={['gmp_git_agentskills_v1']}
              gestureHandling="greedy"
              style={{ width: '100%', height: '100%' }}
            >
              <RouteSegmentsOverlay
                stops={stops}
                onRouteError={setRouteError}
                onRouteStats={setRouteStats}
              />
              {geoStops.map((stop, idx) => (
                <AdvancedMarker
                  key={stop.id}
                  position={{ lat: stop.lat, lng: stop.lng }}
                  title={stop.title}
                  onClick={() => setSelected(stop)}
                >
                  <Pin
                    background="#0E5A5A"
                    glyphColor="#FFFFFF"
                    borderColor="#093B3B"
                    glyphText={String(idx + 1)}
                  />
                </AdvancedMarker>
              ))}
              {selected && (
                <InfoWindow
                  position={{ lat: selected.lat, lng: selected.lng }}
                  onCloseClick={() => setSelected(null)}
                >
                  <div style={{ maxWidth: 220 }}>
                    <strong style={{ display: 'block', marginBottom: 4 }}>{selected.title}</strong>
                    {selected.address && (
                      <p style={{ margin: '0 0 6px', fontSize: '0.82rem', color: '#5c635f' }}>
                        {selected.address}
                      </p>
                    )}
                    <a
                      href={buildPlaceNavUrl(selected)}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.82rem' }}
                    >
                      <ExternalLink size={13} />
                      開啟導航
                    </a>
                  </div>
                </InfoWindow>
              )}
            </GoogleMap>
          </div>
        </APIProvider>
      )}
    </div>
  );
};
