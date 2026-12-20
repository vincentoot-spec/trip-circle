import React, { useRef, useState } from 'react';
import { X, Link2, MapPin, PenLine, Search, Loader2 } from 'lucide-react';
import { CATEGORY_META, type SpotCategory } from '../types';
import { getAuthHeader } from '../lib/firebase';

export interface NewSpotPayload {
  title: string;
  destination: string;
  category: SpotCategory;
  sourceUrl: string;
  imageUrl: string;
  summary: string;
  notes: string;
  placeId: string;
  address: string;
  hasCoords: boolean;
  lat: number;
  lng: number;
}

interface PlaceSuggestion {
  placeId: string;
  text: string;
}

interface SearchPlaceResult {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
}

interface AddSpotModalProps {
  onClose: () => void;
  onSave: (payload: NewSpotPayload) => Promise<void>;
  onEnsureAuth: () => Promise<boolean>;
}

export const AddSpotModal: React.FC<AddSpotModalProps> = ({
  onClose,
  onSave,
  onEnsureAuth,
}) => {
  const [mode, setMode] = useState<'url' | 'place' | 'manual'>('url');
  const [title, setTitle] = useState('');
  const [destination, setDestination] = useState('');
  const [category, setCategory] = useState<SpotCategory>('sight');
  const [sourceUrl, setSourceUrl] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [summary, setSummary] = useState('');
  const [notes, setNotes] = useState('');
  const [placeId, setPlaceId] = useState('');
  const [address, setAddress] = useState('');
  const [hasCoords, setHasCoords] = useState(false);
  const [lat, setLat] = useState(0);
  const [lng, setLng] = useState(0);

  const [placeQuery, setPlaceQuery] = useState('');
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searchResults, setSearchResults] = useState<SearchPlaceResult[]>([]);
  const [busyUnfurl, setBusyUnfurl] = useState(false);
  const [busyPlace, setBusyPlace] = useState(false);
  const [busySave, setBusySave] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const sessionTokenRef = useRef<string | null>(null);

  const handleUnfurl = async () => {
    const trimmed = sourceUrl.trim();
    if (!trimmed) return;
    setErrorMsg(null);
    setBusyUnfurl(true);
    try {
      const ok = await onEnsureAuth();
      if (!ok) return;
      const authHeaders = await getAuthHeader();
      const resp = await fetch('/api/unfurl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        setErrorMsg(data?.error || '無法擷取網址預覽，您仍可手動填寫標題儲存。');
        return;
      }
      if (data?.title && !title.trim()) setTitle(String(data.title).slice(0, 120));
      if (data?.summary && !summary.trim()) setSummary(String(data.summary).slice(0, 400));
      if (typeof data?.imageUrl === 'string') setImageUrl(data.imageUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '擷取預覽時發生錯誤。');
    } finally {
      setBusyUnfurl(false);
    }
  };

  const handleAutocompleteInput = async (value: string) => {
    setPlaceQuery(value);
    setSearchResults([]);
    if (value.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    sessionTokenRef.current ??= crypto.randomUUID();
    try {
      const resp = await fetch('/api/places/autocomplete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: value.trim(), sessionToken: sessionTokenRef.current }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        setErrorMsg(data?.error || `地點搜尋錯誤（${resp.status}）`);
        setSuggestions([]);
        return;
      }
      setErrorMsg(null);
      const list = (data?.suggestions ?? [])
        .map((s: { placePrediction?: { placeId?: string; text?: { text?: string } } }) => ({
          placeId: s.placePrediction?.placeId || '',
          text: s.placePrediction?.text?.text || '',
        }))
        .filter((s: PlaceSuggestion) => s.placeId && s.text);
      setSuggestions(list);
    } catch {
      setErrorMsg('無法連線至後端地點搜尋服務。');
    }
  };

  const selectSuggestion = async (item: PlaceSuggestion) => {
    setBusyPlace(true);
    setErrorMsg(null);
    const token = sessionTokenRef.current;
    sessionTokenRef.current = null;
    try {
      const qs = token ? `?sessionToken=${encodeURIComponent(token)}` : '';
      const resp = await fetch(`/api/places/${encodeURIComponent(item.placeId)}${qs}`);
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        setErrorMsg(data?.error || '無法讀取地點詳情。');
        return;
      }
      const displayName = data?.displayName?.text || item.text;
      const formattedAddress = data?.formattedAddress || '';
      const latitude = data?.location?.latitude;
      const longitude = data?.location?.longitude;
      setTitle(String(displayName).slice(0, 120));
      setAddress(String(formattedAddress).slice(0, 200));
      setPlaceId(String(data?.id || item.placeId).slice(0, 200));
      if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
        setHasCoords(true);
        setLat(latitude);
        setLng(longitude);
      }
      setSuggestions([]);
      setPlaceQuery(displayName);
    } catch {
      setErrorMsg('讀取地點詳情失敗。');
    } finally {
      setBusyPlace(false);
    }
  };

  const handleTextSearch = async () => {
    const q = placeQuery.trim();
    if (!q) return;
    setBusyPlace(true);
    setErrorMsg(null);
    setSuggestions([]);
    try {
      const resp = await fetch('/api/places/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        setErrorMsg(data?.error || '地點搜尋失敗，請改用手動筆記模式填寫。');
        return;
      }
      const results = (data?.places ?? []).flatMap(
        (p: {
          id?: string;
          displayName?: { text?: string };
          formattedAddress?: string;
          location?: { latitude?: number; longitude?: number };
        }) =>
          p.id && Number.isFinite(p.location?.latitude) && Number.isFinite(p.location?.longitude)
            ? [
                {
                  id: p.id,
                  name: p.displayName?.text || '未命名地點',
                  address: p.formattedAddress || '',
                  lat: p.location!.latitude!,
                  lng: p.location!.longitude!,
                },
              ]
            : [],
      );
      setSearchResults(results);
      if (results.length === 0) setErrorMsg('找不到符合的地點，請嘗試更完整關鍵字。');
    } catch {
      setErrorMsg('無法連線至地點搜尋服務。');
    } finally {
      setBusyPlace(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setErrorMsg('請先輸入靈感名稱或地點標題。');
      return;
    }
    setBusySave(true);
    setErrorMsg(null);
    try {
      await onSave({
        title: cleanTitle.slice(0, 120),
        destination: destination.trim().slice(0, 60) || '未分類地區',
        category,
        sourceUrl: sourceUrl.trim().slice(0, 2000),
        imageUrl: imageUrl.trim().slice(0, 2000),
        summary: summary.trim().slice(0, 400),
        notes: notes.trim().slice(0, 1000),
        placeId: placeId.slice(0, 200),
        address: address.slice(0, 200),
        hasCoords,
        lat: hasCoords ? lat : 0,
        lng: hasCoords ? lng : 0,
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '儲存靈感失敗，請再試一次。');
    } finally {
      setBusySave(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="add-spot-title">
      <div className="modal-sheet">
        <div className="modal-head">
          <h2 id="add-spot-title" className="modal-title">
            收藏旅遊靈感
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="關閉視窗">
            <X size={20} />
          </button>
        </div>

        <div className="mode-tabs" role="tablist">
          <button
            id="tab-add-url"
            type="button"
            className={`mode-tab ${mode === 'url' ? 'active' : ''}`}
            onClick={() => setMode('url')}
          >
            <Link2 size={14} style={{ verticalAlign: -2, marginRight: 4 }} />
            貼網址
          </button>
          <button
            id="tab-add-place"
            type="button"
            className={`mode-tab ${mode === 'place' ? 'active' : ''}`}
            onClick={() => setMode('place')}
          >
            <MapPin size={14} style={{ verticalAlign: -2, marginRight: 4 }} />
            搜地點
          </button>
          <button
            id="tab-add-manual"
            type="button"
            className={`mode-tab ${mode === 'manual' ? 'active' : ''}`}
            onClick={() => setMode('manual')}
          >
            <PenLine size={14} style={{ verticalAlign: -2, marginRight: 4 }} />
            寫筆記
          </button>
        </div>

        {errorMsg && (
          <div role="alert" className="error-banner">
            <span>{errorMsg}</span>
          </div>
        )}

        <form className="form-stack" onSubmit={handleSubmit}>
          {mode === 'url' && (
            <div>
              <label className="field-label" htmlFor="input-spot-url">
                貼上旅遊文章、IG、Threads 或 Google Maps 分享網址
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="input-spot-url"
                  type="url"
                  className="field-input"
                  placeholder="https://..."
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                />
                <button
                  id="btn-unfurl-url"
                  type="button"
                  className="btn-secondary"
                  disabled={busyUnfurl || !sourceUrl.trim()}
                  onClick={handleUnfurl}
                >
                  {busyUnfurl ? <Loader2 size={15} /> : '抓預覽'}
                </button>
              </div>
              {imageUrl && (
                <img
                  src={imageUrl}
                  alt="連結預覽圖"
                  style={{ width: '100%', height: 140, objectFit: 'cover', borderRadius: 10, marginTop: 8 }}
                />
              )}
            </div>
          )}

          {mode === 'place' && (
            <div>
              <label className="field-label" htmlFor="input-place-search">
                搜尋真實景點、餐廳或住宿（定位後將顯示在行程地圖）
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="input-place-search"
                  type="text"
                  className="field-input"
                  placeholder="輸入店名或景點名稱..."
                  value={placeQuery}
                  onChange={(e) => handleAutocompleteInput(e.target.value)}
                />
                <button
                  id="btn-search-places"
                  type="button"
                  className="btn-secondary"
                  disabled={busyPlace || !placeQuery.trim()}
                  onClick={handleTextSearch}
                >
                  {busyPlace ? <Loader2 size={15} /> : <Search size={15} />}
                </button>
              </div>

              {suggestions.length > 0 && (
                <ul className="place-results-list">
                  {suggestions.map((item) => (
                    <li key={item.placeId}>
                      <button
                        type="button"
                        className="place-result-btn"
                        onClick={() => selectSuggestion(item)}
                      >
                        📍 {item.text}
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {searchResults.length > 0 && (
                <ul className="place-results-list">
                  {searchResults.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        className="place-result-btn"
                        onClick={() => {
                          setTitle(r.name.slice(0, 120));
                          setAddress(r.address.slice(0, 200));
                          setPlaceId(r.id.slice(0, 200));
                          setHasCoords(true);
                          setLat(r.lat);
                          setLng(r.lng);
                          setSearchResults([]);
                        }}
                      >
                        <strong>{r.name}</strong>
                        <div style={{ fontSize: '0.8rem', color: '#5c635f' }}>{r.address}</div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {hasCoords && (
                <div className="info-banner" style={{ marginTop: 8, marginBottom: 0 }}>
                  已綁定地圖位置：{address || `${lat.toFixed(4)}, ${lng.toFixed(4)}`}
                </div>
              )}
            </div>
          )}

          <div>
            <label className="field-label" htmlFor="input-spot-title">
              靈感名稱 *
            </label>
            <input
              id="input-spot-title"
              type="text"
              className="field-input"
              placeholder="例如：嵐山小火車、超推拉麵店、溫泉旅館"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              required
            />
          </div>

          <div className="form-grid-2">
            <div>
              <label className="field-label" htmlFor="input-spot-destination">
                目的地／區域
              </label>
              <input
                id="input-spot-destination"
                type="text"
                className="field-input"
                placeholder="例如：京都、台南、北海道"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                maxLength={60}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="select-spot-category">
                分類
              </label>
              <select
                id="select-spot-category"
                className="field-select"
                value={category}
                onChange={(e) => setCategory(e.target.value as SpotCategory)}
              >
                {Object.entries(CATEGORY_META).map(([key, meta]) => (
                  <option key={key} value={key}>
                    {meta.emoji} {meta.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="field-label" htmlFor="textarea-spot-notes">
              推薦理由／筆記
            </label>
            <textarea
              id="textarea-spot-notes"
              className="field-textarea"
              placeholder="例如：適合帶長輩、記得先預約晚上場、招牌必點..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={1000}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn-secondary" onClick={onClose}>
              取消
            </button>
            <button id="btn-save-spot" type="submit" className="btn-primary" disabled={busySave}>
              {busySave ? '儲存中...' : '加入靈感庫'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
