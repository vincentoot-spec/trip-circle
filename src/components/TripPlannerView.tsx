import React, { useMemo, useState } from 'react';
import {
  Sparkles,
  ArrowUp,
  ArrowDown,
  Trash2,
  Share2,
  Copy,
  Check,
  ExternalLink,
  Route,
  Calendar,
} from 'lucide-react';
import {
  CATEGORY_META,
  parseTripArrays,
  type ChecklistItem,
  type Circle,
  type LogisticsItem,
  type Spot,
  type Trip,
  type TripDay,
} from '../types';
import { generateSmartSchedule, optimizeSingleDayRoute } from '../lib/tripScheduler';
import { TRIP_EXTENSIONS } from '../extensions/registry';
import { TripMapPanel } from './TripMapPanel';

interface TripPlannerViewProps {
  currentUserId: string | null;
  activeCircle: Circle | null;
  spots: Spot[];
  trips: Trip[];
  activeTrip: Trip | null;
  onSelectTrip: (tripId: string) => void;
  onCreateTrip: (data: {
    title: string;
    destination: string;
    startDate: string;
    daysCount: number;
    days: TripDay[];
  }) => Promise<void>;
  onUpdateTrip: (
    tripId: string,
    patch: Partial<{
      days: TripDay[];
      checklist: ChecklistItem[];
      logistics: LogisticsItem[];
      isPublicGuide: boolean;
      includeCodesInGuide: boolean;
    }>,
  ) => Promise<void>;
  onDeleteTrip: (tripId: string) => Promise<void>;
}

export const TripPlannerView: React.FC<TripPlannerViewProps> = ({
  currentUserId,
  activeCircle,
  spots,
  trips,
  activeTrip,
  onSelectTrip,
  onCreateTrip,
  onUpdateTrip,
  onDeleteTrip,
}) => {
  const [creating, setCreating] = useState(false);
  const [tripTitle, setTripTitle] = useState('');
  const [tripDestination, setTripDestination] = useState('');
  const [startDate, setStartDate] = useState('');
  const [daysCount, setDaysCount] = useState(3);
  const [selectedSpotIds, setSelectedSpotIds] = useState<string[]>([]);
  const [activeDayIdx, setActiveDayIdx] = useState(0);
  const [activeTab, setActiveTab] = useState<'itinerary' | 'checklist' | 'logistics' | 'expenses' | 'memories'>(
    'itinerary',
  );
  const [copiedGuide, setCopiedGuide] = useState(false);
  const [busyCreate, setBusyCreate] = useState(false);

  const sortedSpots = useMemo(
    () => [...spots].sort((a, b) => (b.voteCount || 0) - (a.voteCount || 0)),
    [spots],
  );

  const parsed = useMemo(
    () => (activeTrip ? parseTripArrays(activeTrip) : { days: [], checklist: [], logistics: [] }),
    [activeTrip],
  );

  const currentDay = parsed.days[Math.min(activeDayIdx, Math.max(0, parsed.days.length - 1))];

  const startWizard = () => {
    setCreating(true);
    setSelectedSpotIds(sortedSpots.slice(0, 9).map((s) => s.id));
    if (!tripDestination && sortedSpots[0]?.destination) {
      setTripDestination(sortedSpots[0].destination);
    }
    if (!tripTitle && sortedSpots[0]?.destination) {
      setTripTitle(`${sortedSpots[0].destination} ${daysCount} 天小旅行`);
    }
  };

  const toggleSpotSelection = (spotId: string) => {
    setSelectedSpotIds((prev) =>
      prev.includes(spotId) ? prev.filter((id) => id !== spotId) : [...prev, spotId],
    );
  };

  const handleGenerateTrip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tripTitle.trim()) return;
    setBusyCreate(true);
    try {
      const chosen = sortedSpots.filter((s) => selectedSpotIds.includes(s.id));
      const days = generateSmartSchedule(chosen, daysCount);
      await onCreateTrip({
        title: tripTitle.trim().slice(0, 100),
        destination: tripDestination.trim().slice(0, 60) || chosen[0]?.destination || '共同出遊',
        startDate: startDate.trim().slice(0, 20),
        daysCount: Math.max(1, Math.min(14, daysCount)),
        days,
      });
      setCreating(false);
      setActiveDayIdx(0);
      setActiveTab('itinerary');
    } finally {
      setBusyCreate(false);
    }
  };

  const mutateDays = async (nextDays: TripDay[]) => {
    if (!activeTrip) return;
    await onUpdateTrip(activeTrip.id, { days: nextDays });
  };

  const moveStop = (stopIdx: number, dir: -1 | 1) => {
    if (!currentDay) return;
    const targetIdx = stopIdx + dir;
    if (targetIdx < 0 || targetIdx >= currentDay.stops.length) return;
    const nextDays = parsed.days.map((d, idx) => {
      if (idx !== activeDayIdx) return d;
      const stopsCopy = [...d.stops];
      const [moved] = stopsCopy.splice(stopIdx, 1);
      stopsCopy.splice(targetIdx, 0, moved);
      return { ...d, stops: stopsCopy };
    });
    void mutateDays(nextDays);
  };

  const moveStopToDay = (stopIdx: number, targetDayIdx: number) => {
    if (!currentDay || targetDayIdx === activeDayIdx) return;
    const stop = currentDay.stops[stopIdx];
    if (!stop) return;
    const nextDays = parsed.days.map((d, idx) => {
      if (idx === activeDayIdx) return { ...d, stops: d.stops.filter((_, i) => i !== stopIdx) };
      if (idx === targetDayIdx) return { ...d, stops: [...d.stops, stop] };
      return d;
    });
    void mutateDays(nextDays);
  };

  const removeStop = (stopIdx: number) => {
    if (!currentDay) return;
    const nextDays = parsed.days.map((d, idx) =>
      idx === activeDayIdx ? { ...d, stops: d.stops.filter((_, i) => i !== stopIdx) } : d,
    );
    void mutateDays(nextDays);
  };

  const updateStopField = (stopIdx: number, field: 'timeSlot' | 'transportNote', value: string) => {
    if (!currentDay) return;
    const nextDays = parsed.days.map((d, idx) =>
      idx === activeDayIdx
        ? {
            ...d,
            stops: d.stops.map((s, i) => (i === stopIdx ? { ...s, [field]: value } : s)),
          }
        : d,
    );
    void mutateDays(nextDays);
  };

  const optimizeCurrentDay = () => {
    if (!currentDay) return;
    const nextDays = parsed.days.map((d, idx) =>
      idx === activeDayIdx ? { ...d, stops: optimizeSingleDayRoute(d.stops) } : d,
    );
    void mutateDays(nextDays);
  };

  const guideUrl = activeTrip ? `${window.location.origin}/guide/${activeTrip.id}` : '';
  const copyGuideUrl = async () => {
    if (!guideUrl) return;
    try {
      await navigator.clipboard.writeText(guideUrl);
      setCopiedGuide(true);
      setTimeout(() => setCopiedGuide(false), 1800);
    } catch {
      // Ignore clipboard error
    }
  };

  if (!activeCircle) {
    return (
      <div className="empty-box">
        請先回到「靈感庫」建立或加入一個旅遊圈，才能把大家的口袋名單排成出遊計畫！
      </div>
    );
  }

  return (
    <div>
      <div className="section-bar">
        <div className="circle-strip" aria-label="切換出遊計畫">
          {trips.map((trip) => (
            <button
              key={trip.id}
              type="button"
              className={`circle-chip ${activeTrip?.id === trip.id && !creating ? 'active' : ''}`}
              onClick={() => {
                setCreating(false);
                onSelectTrip(trip.id);
                setActiveDayIdx(0);
              }}
            >
              <Calendar size={14} />
              <span>{trip.title}</span>
            </button>
          ))}
        </div>

        <button id="btn-new-trip-wizard" type="button" className="btn-primary" onClick={startWizard}>
          <Sparkles size={15} />
          產出新出遊計畫
        </button>
      </div>

      {creating || !activeTrip ? (
        <div className="card-panel">
          <h2 style={{ margin: '0 0 6px', fontSize: '1.2rem' }}>智慧產出出遊計畫</h2>
          <p className="ext-subtitle" style={{ marginBottom: 16 }}>
            勾選旅遊圈中大家想去的地方（預設依票數排序），系統會依地理位置自動分天並排好順路動線。
          </p>
          <form className="form-stack" onSubmit={handleGenerateTrip}>
            <div className="form-grid-2">
              <div>
                <label className="field-label" htmlFor="input-trip-title">
                  旅程名稱 *
                </label>
                <input
                  id="input-trip-title"
                  type="text"
                  className="field-input"
                  placeholder="例如：2027 家族京都慢活之旅"
                  value={tripTitle}
                  onChange={(e) => setTripTitle(e.target.value)}
                  maxLength={100}
                  required
                />
              </div>
              <div>
                <label className="field-label" htmlFor="input-trip-dest">
                  主要目的地
                </label>
                <input
                  id="input-trip-dest"
                  type="text"
                  className="field-input"
                  placeholder="例如：京都"
                  value={tripDestination}
                  onChange={(e) => setTripDestination(e.target.value)}
                  maxLength={60}
                />
              </div>
              <div>
                <label className="field-label" htmlFor="input-trip-date">
                  出發日期（選填）
                </label>
                <input
                  id="input-trip-date"
                  type="date"
                  className="field-input"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label" htmlFor="input-trip-days">
                  出遊天數（1～14 天）
                </label>
                <input
                  id="input-trip-days"
                  type="number"
                  min={1}
                  max={14}
                  className="field-input"
                  value={daysCount}
                  onChange={(e) => setDaysCount(Math.max(1, Math.min(14, Number(e.target.value) || 1)))}
                />
              </div>
            </div>

            <div>
              <span className="field-label">勾選要排入的靈感（已選 {selectedSpotIds.length} 個）</span>
              {sortedSpots.length === 0 ? (
                <div className="empty-box">目前靈感庫尚無景點，可直接建立空白行程表稍後補上。</div>
              ) : (
                <div className="form-grid-2">
                  {sortedSpots.map((spot) => {
                    const checked = selectedSpotIds.includes(spot.id);
                    const meta = CATEGORY_META[spot.category] || CATEGORY_META.sight;
                    return (
                      <label
                        key={spot.id}
                        className={`select-spot-row ${checked ? 'selected' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSpotSelection(spot.id)}
                        />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>
                            {meta.emoji} {spot.title}
                          </div>
                          <div style={{ fontSize: '0.78rem', color: '#5c635f' }}>
                            {spot.destination} · ❤️ {spot.voteCount}
                            {spot.hasCoords ? ' · 已定位' : ' · 純筆記'}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              {activeTrip && (
                <button type="button" className="btn-secondary" onClick={() => setCreating(false)}>
                  取消
                </button>
              )}
              <button id="btn-generate-trip" type="submit" className="btn-primary btn-lg" disabled={busyCreate}>
                <Sparkles size={17} />
                {busyCreate ? '排程中...' : '一鍵智慧排程並建立計畫'}
              </button>
            </div>
          </form>
        </div>
      ) : (
        <>
          <div className="card-panel" style={{ marginBottom: 16 }}>
            <div className="section-bar" style={{ marginBottom: 10 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.25rem' }}>{activeTrip.title}</h2>
                <p className="ext-subtitle">
                  {activeTrip.destination} · {activeTrip.daysCount} 天行程
                  {activeTrip.startDate ? ` · ${activeTrip.startDate} 出發` : ''}
                </p>
              </div>
              {(() => {
                const canManageTrip = Boolean(
                  currentUserId &&
                    (activeTrip.ownerId === currentUserId || activeCircle.ownerId === currentUserId),
                );
                return (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    {canManageTrip && (
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.86rem', fontWeight: 600, cursor: 'pointer' }}>
                        <input
                          id="toggle-public-guide"
                          type="checkbox"
                          checked={activeTrip.isPublicGuide}
                          onChange={() =>
                            void onUpdateTrip(activeTrip.id, {
                              isPublicGuide: !activeTrip.isPublicGuide,
                              includeCodesInGuide: Boolean(activeTrip.includeCodesInGuide),
                            })
                          }
                        />
                        <Share2 size={14} />
                        公開唯讀手冊
                      </label>
                    )}
                    {canManageTrip && activeTrip.isPublicGuide && (
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.82rem', color: '#5c635f', cursor: 'pointer' }}>
                        <input
                          id="toggle-include-codes"
                          type="checkbox"
                          checked={Boolean(activeTrip.includeCodesInGuide)}
                          onChange={() =>
                            void onUpdateTrip(activeTrip.id, {
                              isPublicGuide: true,
                              includeCodesInGuide: !activeTrip.includeCodesInGuide,
                            })
                          }
                        />
                        含訂位代號
                      </label>
                    )}
                    {activeTrip.isPublicGuide && (
                      <>
                        <button id="btn-copy-guide" type="button" className="btn-ghost" onClick={copyGuideUrl}>
                          {copiedGuide ? <Check size={14} /> : <Copy size={14} />}
                          {copiedGuide ? '已複製手冊連結' : '複製手冊連結'}
                        </button>
                        <a
                          className="btn-secondary"
                          href={`/guide/${activeTrip.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <ExternalLink size={14} />
                          預覽手冊
                        </a>
                      </>
                    )}
                    {canManageTrip && (
                      <button
                        id="btn-delete-trip"
                        type="button"
                        className="btn-danger-ghost"
                        onClick={() => void onDeleteTrip(activeTrip.id)}
                      >
                        刪除
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="ext-tabs" role="tablist">
              <button
                id="tab-trip-itinerary"
                type="button"
                className={`filter-pill ${activeTab === 'itinerary' ? 'active' : ''}`}
                onClick={() => setActiveTab('itinerary')}
              >
                🗓️ 每日行程
              </button>
              {TRIP_EXTENSIONS.map((ext) => {
                const Icon = ext.icon;
                return (
                  <button
                    key={ext.id}
                    id={`tab-trip-${ext.id}`}
                    type="button"
                    className={`filter-pill ${activeTab === ext.id ? 'active' : ''}`}
                    onClick={() => setActiveTab(ext.id)}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  >
                    <Icon size={14} />
                    {ext.label}
                    {ext.status === 'coming_soon' && (
                      <span style={{ fontSize: '0.7rem', opacity: 0.75 }}>(預留)</span>
                    )}
                  </button>
                );
              })}
            </div>

            {activeTab === 'itinerary' ? (
              <div className="planner-layout">
                <div>
                  <div className="day-tab-strip">
                    {parsed.days.map((day, idx) => (
                      <button
                        key={day.dayNumber}
                        type="button"
                        className={`day-tab ${idx === activeDayIdx ? 'active' : ''}`}
                        onClick={() => setActiveDayIdx(idx)}
                      >
                        Day {day.dayNumber}（{day.stops.length}）
                      </button>
                    ))}
                  </div>

                  {currentDay && (
                    <>
                      <div className="section-bar" style={{ marginBottom: 10 }}>
                        <h3 style={{ margin: 0, fontSize: '1.05rem' }}>{currentDay.title}</h3>
                        {currentDay.stops.length >= 2 && (
                          <button
                            id="btn-optimize-day-route"
                            type="button"
                            className="btn-ghost"
                            onClick={optimizeCurrentDay}
                          >
                            <Route size={15} />
                            一鍵順路排序
                          </button>
                        )}
                      </div>

                      {currentDay.stops.length === 0 ? (
                        <div className="empty-box">這天還沒有安排景點。</div>
                      ) : (
                        <div className="timeline-list">
                          {currentDay.stops.map((stop, sIdx) => (
                            <div key={stop.id} className="stop-row">
                              <div className="stop-row-head">
                                <span className="stop-index-badge">{sIdx + 1}</span>
                                <div className="stop-main">
                                  <h4 className="stop-title">
                                    {CATEGORY_META[stop.category]?.emoji || '📍'} {stop.title}
                                  </h4>
                                  {(stop.address || stop.notes) && (
                                    <p className="stop-address">{stop.address || stop.notes}</p>
                                  )}
                                </div>
                                <div style={{ display: 'flex', gap: 2 }}>
                                  <button
                                    type="button"
                                    className="icon-btn"
                                    aria-label="上移"
                                    disabled={sIdx === 0}
                                    onClick={() => moveStop(sIdx, -1)}
                                  >
                                    <ArrowUp size={15} />
                                  </button>
                                  <button
                                    type="button"
                                    className="icon-btn"
                                    aria-label="下移"
                                    disabled={sIdx === currentDay.stops.length - 1}
                                    onClick={() => moveStop(sIdx, 1)}
                                  >
                                    <ArrowDown size={15} />
                                  </button>
                                  <button
                                    type="button"
                                    className="icon-btn"
                                    aria-label="移除景點"
                                    onClick={() => removeStop(sIdx)}
                                  >
                                    <Trash2 size={15} />
                                  </button>
                                </div>
                              </div>

                              <div className="stop-controls-row">
                                <input
                                  type="time"
                                  className="time-input"
                                  value={stop.timeSlot || '09:30'}
                                  onChange={(e) => updateStopField(sIdx, 'timeSlot', e.target.value)}
                                />
                                <input
                                  type="text"
                                  className="field-input"
                                  style={{ flex: 1, minWidth: 140, padding: '5px 9px', fontSize: '0.84rem' }}
                                  placeholder="交通或叮嚀備註..."
                                  value={stop.transportNote || ''}
                                  onChange={(e) => updateStopField(sIdx, 'transportNote', e.target.value)}
                                />
                                {parsed.days.length > 1 && (
                                  <select
                                    className="field-select"
                                    style={{ width: 102, padding: '5px 8px', fontSize: '0.84rem' }}
                                    value={activeDayIdx}
                                    onChange={(e) => moveStopToDay(sIdx, Number(e.target.value))}
                                  >
                                    {parsed.days.map((d, dIdx) => (
                                      <option key={d.dayNumber} value={dIdx}>
                                        移至 D{d.dayNumber}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>

                <TripMapPanel
                  stops={currentDay?.stops || []}
                  dayLabel={currentDay ? `Day ${currentDay.dayNumber}` : '行程'}
                />
              </div>
            ) : (
              (() => {
                const mod = TRIP_EXTENSIONS.find((m) => m.id === activeTab);
                if (!mod) return null;
                const ExtComponent = mod.Component;
                return (
                  <ExtComponent
                    checklist={parsed.checklist}
                    logistics={parsed.logistics}
                    onChangeChecklist={(next) => void onUpdateTrip(activeTrip.id, { checklist: next })}
                    onChangeLogistics={(next) => void onUpdateTrip(activeTrip.id, { logistics: next })}
                  />
                );
              })()
            )}
          </div>
        </>
      )}
    </div>
  );
};
