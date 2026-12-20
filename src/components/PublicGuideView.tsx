import React, { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { Navigation, ArrowLeft, Copy, Check } from 'lucide-react';
import { db, isFirebaseConfigured } from '../lib/firebase';
import {
  CATEGORY_META,
  safeParseJson,
  type LogisticsItem,
  type TripDay,
} from '../types';

interface PublicGuideDoc {
  active: boolean;
  title: string;
  destination: string;
  startDate: string;
  daysCount: number;
  scheduleJson: string;
  logisticsJson: string;
}

interface PublicGuideViewProps {
  tripId: string;
}

export const PublicGuideView: React.FC<PublicGuideViewProps> = ({ tripId }) => {
  const [guide, setGuide] = useState<PublicGuideDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!isFirebaseConfigured) {
      setLoading(false);
      setErrorMsg('此站點尚未完成雲端資料庫連線設定，請參閱專案 README。');
      return;
    }

    (async () => {
      try {
        const snap = await getDoc(doc(db, 'publicGuides', tripId));
        if (!active) return;
        if (!snap.exists()) {
          setErrorMsg('找不到這份出遊手冊，可能尚未公開分享或已被主辦人關閉。');
          return;
        }
        const data = snap.data() as PublicGuideDoc;
        if (!data.active) {
          setErrorMsg('這份出遊手冊目前未開放公開瀏覽。');
          return;
        }
        setGuide(data);
      } catch {
        if (active) setErrorMsg('這份出遊手冊尚未開放免登入閱讀，請請主辦人開啟「公開唯讀手冊」。');
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [tripId]);

  const copyCode = async (id: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore
    }
  };

  if (loading) {
    return (
      <div className="guide-shell">
        <p className="ext-subtitle">正在載入出遊手冊...</p>
      </div>
    );
  }

  if (errorMsg || !guide) {
    return (
      <div className="guide-shell">
        <div role="alert" className="error-banner">
          {errorMsg || '無法載入出遊手冊。'}
        </div>
        <a href="/" className="btn-secondary">
          <ArrowLeft size={16} />
          回到旅伴圈首頁
        </a>
      </div>
    );
  }

  const days = safeParseJson<TripDay[]>(guide.scheduleJson, []);
  const logistics = safeParseJson<LogisticsItem[]>(guide.logisticsJson, []);

  return (
    <main className="guide-shell">
      <header className="guide-header">
        <div style={{ fontSize: '0.88rem', opacity: 0.9, marginBottom: 4 }}>旅伴圈 · 手機出遊手冊</div>
        <h1 className="guide-title">{guide.title}</h1>
        <p style={{ margin: 0, fontSize: '1.02rem', opacity: 0.95 }}>
          {guide.destination} · {guide.daysCount} 天行程
          {guide.startDate ? ` · ${guide.startDate} 出發` : ''}
        </p>
      </header>

      {logistics.length > 0 && (
        <section style={{ marginBottom: 24 }}>
          <h2 style={{ fontSize: '1.25rem', marginBottom: 10 }}>航班與住宿備忘</h2>
          {logistics.map((item) => (
            <div key={item.id} className="guide-stop-card">
              <div style={{ fontWeight: 700, fontSize: '1.08rem' }}>{item.title}</div>
              {item.dateTimeLabel && (
                <div style={{ color: '#0E5A5A', fontWeight: 600, marginTop: 2 }}>{item.dateTimeLabel}</div>
              )}
              {item.notes && <p style={{ margin: '6px 0 0', color: '#5c635f' }}>{item.notes}</p>}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                {item.confirmationCode && (
                  <button
                    type="button"
                    className="copy-code-btn"
                    onClick={() => copyCode(item.id, item.confirmationCode)}
                  >
                    {copiedId === item.id ? <Check size={14} /> : <Copy size={14} />}
                    訂位代號：{item.confirmationCode}
                  </button>
                )}
                {item.address && (
                  <a
                    className="copy-code-btn"
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.address)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Navigation size={14} />
                    導航至地址
                  </a>
                )}
              </div>
            </div>
          ))}
        </section>
      )}

      {days.map((day) => (
        <section key={day.dayNumber} style={{ marginBottom: 24 }}>
          <h2 style={{ fontSize: '1.25rem', marginBottom: 10 }}>{day.title}</h2>
          {day.stops.length === 0 ? (
            <div className="empty-box">當日尚未安排景點。</div>
          ) : (
            day.stops.map((stop, idx) => {
              const query = stop.hasCoords ? `${stop.lat},${stop.lng}` : stop.address || stop.title;
              const baseUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
              const mapUrl = stop.placeId
                ? `${baseUrl}&query_place_id=${encodeURIComponent(stop.placeId)}`
                : baseUrl;
              return (
                <article key={stop.id} className="guide-stop-card">
                  <div className="guide-stop-time">
                    {idx + 1}. {stop.timeSlot || ''} · {CATEGORY_META[stop.category]?.label || '景點'}
                  </div>
                  <h3 className="guide-stop-title">{stop.title}</h3>
                  {stop.address && <p style={{ margin: '0 0 6px', color: '#5c635f' }}>{stop.address}</p>}
                  {(stop.transportNote || stop.notes) && (
                    <p style={{ margin: 0, fontSize: '1rem' }}>{stop.transportNote || stop.notes}</p>
                  )}
                  <a
                    href={mapUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="guide-nav-btn"
                  >
                    <Navigation size={18} />
                    開啟地圖導航
                  </a>
                </article>
              );
            })
          )}
        </section>
      ))}
    </main>
  );
};
