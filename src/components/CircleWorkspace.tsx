import React, { useMemo, useState } from 'react';
import {
  Plus,
  Heart,
  MessageCircle,
  UserPlus,
  ExternalLink,
  Trash2,
  MapPin,
  Copy,
  Check,
  Sparkles,
  X,
} from 'lucide-react';
import {
  CATEGORY_META,
  type Circle,
  type Spot,
  type SpotCategory,
  type SpotComment,
} from '../types';
import { AddSpotModal, type NewSpotPayload } from './AddSpotModal';
import { getAuthHeader } from '../lib/firebase';

interface CircleWorkspaceProps {
  currentUserId: string | null;
  circles: Circle[];
  activeCircle: Circle | null;
  spots: Spot[];
  comments: SpotComment[];
  activeCommentSpotId: string | null;
  onSelectCircle: (circleId: string) => void;
  onCreateCircle: (name: string, emoji: string, description: string) => Promise<void>;
  onAddSpot: (payload: NewSpotPayload) => Promise<void>;
  onToggleVote: (spot: Spot) => Promise<void>;
  onDeleteSpot: (spot: Spot) => Promise<void>;
  onOpenComments: (spotId: string | null) => void;
  onAddComment: (spotId: string, text: string) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onEnsureAuth: () => Promise<boolean>;
  onGoToPlanner: () => void;
}

const CIRCLE_EMOJIS = ['🧭', '👨‍👩‍👧‍👦', '🧳', '🍜', '🏝️', '🗾'];

export const CircleWorkspace: React.FC<CircleWorkspaceProps> = ({
  currentUserId,
  circles,
  activeCircle,
  spots,
  comments,
  activeCommentSpotId,
  onSelectCircle,
  onCreateCircle,
  onAddSpot,
  onToggleVote,
  onDeleteSpot,
  onOpenComments,
  onAddComment,
  onDeleteComment,
  onEnsureAuth,
  onGoToPlanner,
}) => {
  const [selectedCat, setSelectedCat] = useState<'all' | SpotCategory>('all');
  const [selectedDest, setSelectedDest] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'votes' | 'latest'>('votes');
  const [showAddSpot, setShowAddSpot] = useState(false);
  const [showCreateCircle, setShowCreateCircle] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);

  const [newCircleName, setNewCircleName] = useState('');
  const [newCircleEmoji, setNewCircleEmoji] = useState('👨‍👩‍👧‍👦');
  const [newCircleDesc, setNewCircleDesc] = useState('');
  const [inviteUrl, setInviteUrl] = useState('');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  const destinations = useMemo(() => {
    const set = new Set(spots.map((s) => s.destination).filter(Boolean));
    return Array.from(set);
  }, [spots]);

  const filteredSpots = useMemo(() => {
    const base = spots.filter((s) => {
      if (selectedCat !== 'all' && s.category !== selectedCat) return false;
      if (selectedDest !== 'all' && s.destination !== selectedDest) return false;
      return true;
    });
    if (sortBy === 'votes') {
      return [...base].sort((a, b) => (b.voteCount || 0) - (a.voteCount || 0));
    }
    return base;
  }, [spots, selectedCat, selectedDest, sortBy]);

  const activeCommentSpot = useMemo(
    () => spots.find((s) => s.id === activeCommentSpotId) || null,
    [spots, activeCommentSpotId],
  );

  const handleOpenAddSpot = async () => {
    if (!activeCircle) {
      setShowCreateCircle(true);
      return;
    }
    setShowAddSpot(true);
  };

  const handleSubmitCircle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCircleName.trim()) return;
    setBusyAction(true);
    try {
      await onCreateCircle(newCircleName.trim(), newCircleEmoji, newCircleDesc.trim());
      setNewCircleName('');
      setNewCircleDesc('');
      setShowCreateCircle(false);
    } finally {
      setBusyAction(false);
    }
  };

  const handleGenerateInvite = async () => {
    if (!activeCircle) return;
    setInviteError(null);
    setInviteUrl('');
    setShowInviteModal(true);
    try {
      const ok = await onEnsureAuth();
      if (!ok) return;
      const authHeaders = await getAuthHeader();
      const resp = await fetch('/api/circles/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ circleId: activeCircle.id }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.inviteCode) {
        setInviteError(data?.error || '產生邀請連結失敗。');
        return;
      }
      setInviteUrl(`${window.location.origin}/join/${data.inviteCode}`);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : '無法建立邀請連結。');
    }
  };

  const handleCopyInvite = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      // Ignore clipboard error
    }
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCommentSpot || !commentText.trim()) return;
    setBusyAction(true);
    try {
      await onAddComment(activeCommentSpot.id, commentText.trim());
      setCommentText('');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div>
      {circles.length === 0 && (
        <section className="hero-card">
          <h1 className="hero-title">和家人朋友一起收藏想去的風景，隨時變成一趟順路旅行</h1>
          <p className="hero-desc">
            平時在 LINE、IG 或部落格看到的私房好店，通通丟進「旅遊圈」共同累積與按讚投票；決定出發時，一鍵自動分天順路排程，並產出長輩免登入也能看的手機出遊手冊。
          </p>
          <div className="hero-cta-row">
            <button
              id="btn-hero-create-circle"
              type="button"
              className="btn-primary btn-lg"
              onClick={() => setShowCreateCircle(true)}
            >
              <Plus size={18} />
              建立第一個旅遊圈
            </button>
          </div>
          <div className="flow-steps">
            <div className="flow-step-item">
              <div className="flow-step-num">STEP 1</div>
              <h3 className="flow-step-title">隨手丟靈感＋投票</h3>
              <p className="flow-step-desc">貼網址自動抓標題、搜真實地圖景點，親友按「想去」投票並留言。</p>
            </div>
            <div className="flow-step-item">
              <div className="flow-step-num">STEP 2</div>
              <h3 className="flow-step-title">智慧分天順路排程</h3>
              <p className="flow-step-desc">依地理位置把同區域排在同一天，自動優化路線並支援手動微調。</p>
            </div>
            <div className="flow-step-item">
              <div className="flow-step-num">STEP 3</div>
              <h3 className="flow-step-title">分享手機出遊手冊</h3>
              <p className="flow-step-desc">附行前清單與航班備忘，開啟公開唯讀連結傳到 LINE 讓長輩輕鬆看。</p>
            </div>
          </div>
        </section>
      )}

      {circles.length > 0 && (
        <>
          <div className="section-bar">
            <div className="circle-strip" role="tablist" aria-label="切換旅遊圈">
              {circles.map((circle) => (
                <button
                  key={circle.id}
                  type="button"
                  className={`circle-chip ${activeCircle?.id === circle.id ? 'active' : ''}`}
                  onClick={() => onSelectCircle(circle.id)}
                >
                  <span>{circle.emoji}</span>
                  <span>{circle.name}</span>
                </button>
              ))}
              <button
                id="btn-new-circle-chip"
                type="button"
                className="circle-chip"
                onClick={() => setShowCreateCircle(true)}
              >
                <Plus size={15} />
                新增圈子
              </button>
            </div>

            {activeCircle && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button id="btn-invite-circle" type="button" className="btn-secondary" onClick={handleGenerateInvite}>
                  <UserPlus size={15} />
                  邀請親友
                </button>
                <button id="btn-open-add-spot" type="button" className="btn-primary" onClick={handleOpenAddSpot}>
                  <Plus size={16} />
                  收藏靈感
                </button>
              </div>
            )}
          </div>

          {activeCircle && (
            <div className="card-panel" style={{ marginBottom: 16, padding: '14px 16px' }}>
              <div className="section-bar" style={{ marginBottom: 0 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.15rem' }}>
                    {activeCircle.emoji} {activeCircle.name}
                  </h2>
                  <p className="ext-subtitle">
                    {activeCircle.description || '共同累積未來出遊口袋名單'} · 成員{' '}
                    {activeCircle.memberIds.length} 人（{activeCircle.memberLabels.slice(0, 5).join('、')}）
                  </p>
                </div>
                {spots.length > 0 && (
                  <button id="btn-turn-into-trip" type="button" className="btn-ghost" onClick={onGoToPlanner}>
                    <Sparkles size={15} />
                    排成出遊計畫
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="filter-bar">
            <button
              type="button"
              className={`filter-pill ${selectedCat === 'all' ? 'active' : ''}`}
              onClick={() => setSelectedCat('all')}
            >
              全部分類
            </button>
            {(Object.keys(CATEGORY_META) as SpotCategory[]).map((cat) => (
              <button
                key={cat}
                type="button"
                className={`filter-pill ${selectedCat === cat ? 'active' : ''}`}
                onClick={() => setSelectedCat(cat)}
              >
                {CATEGORY_META[cat].emoji} {CATEGORY_META[cat].label}
              </button>
            ))}

            {destinations.length > 1 && (
              <select
                id="select-filter-destination"
                className="field-select field-compact"
                value={selectedDest}
                onChange={(e) => setSelectedDest(e.target.value)}
              >
                <option value="all">所有地區</option>
                {destinations.map((dest) => (
                  <option key={dest} value={dest}>
                    {dest}
                  </option>
                ))}
              </select>
            )}

            <select
              id="select-sort-spots"
              className="field-select field-compact"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'votes' | 'latest')}
            >
              <option value="votes">按想去票數</option>
              <option value="latest">最新收藏</option>
            </select>
          </div>

          {filteredSpots.length === 0 ? (
            <div className="empty-box">
              這個旅遊圈還沒有符合條件的靈感卡片。點擊「收藏靈感」，貼上一篇旅遊文章網址或搜尋地點開始累積吧！
            </div>
          ) : (
            <div className="spots-grid">
              {filteredSpots.map((spot) => {
                const meta = CATEGORY_META[spot.category] || CATEGORY_META.sight;
                const voted = Boolean(currentUserId && spot.voterIds.includes(currentUserId));
                const canDelete =
                  Boolean(currentUserId) &&
                  (spot.ownerId === currentUserId || activeCircle?.ownerId === currentUserId);
                return (
                  <article key={spot.id} className="spot-card">
                    {spot.imageUrl && (
                      <img src={spot.imageUrl} alt={spot.title} className="spot-cover" loading="lazy" />
                    )}
                    <div className="spot-body">
                      <div className="spot-meta-top">
                        <span
                          className="cat-badge"
                          style={{ background: meta.badgeBg, color: meta.badgeText }}
                        >
                          {meta.emoji} {meta.label}
                        </span>
                        <span className="dest-tag">{spot.destination}</span>
                      </div>

                      <h3 className="spot-title">{spot.title}</h3>
                      {spot.summary && <p className="spot-summary">{spot.summary}</p>}
                      {spot.notes && <p className="spot-notes">{spot.notes}</p>}

                      {spot.hasCoords && (
                        <div className="dest-tag" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <MapPin size={13} />
                          <span>{spot.address || '已定位地圖座標'}</span>
                        </div>
                      )}

                      <div className="spot-footer">
                        <button
                          type="button"
                          className={`vote-btn ${voted ? 'voted' : ''}`}
                          onClick={() => onToggleVote(spot)}
                        >
                          <Heart size={15} fill={voted ? 'currentColor' : 'none'} />
                          想去 {spot.voteCount}
                        </button>
                        <div className="spot-footer-right">
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label="查看留言討論"
                            onClick={() => onOpenComments(spot.id)}
                          >
                            <MessageCircle size={17} />
                          </button>
                          {spot.sourceUrl && (
                            <a
                              className="icon-btn"
                              href={spot.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label="開啟原始連結"
                            >
                              <ExternalLink size={16} />
                            </a>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label="刪除靈感"
                              onClick={() => onDeleteSpot(spot)}
                            >
                              <Trash2 size={16} />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {showAddSpot && (
        <AddSpotModal
          onClose={() => setShowAddSpot(false)}
          onSave={onAddSpot}
          onEnsureAuth={onEnsureAuth}
        />
      )}

      {showCreateCircle && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="create-circle-title">
          <div className="modal-sheet">
            <div className="modal-head">
              <h2 id="create-circle-title" className="modal-title">
                建立旅遊圈
              </h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowCreateCircle(false)}
                aria-label="關閉"
              >
                <X size={20} />
              </button>
            </div>
            <form className="form-stack" onSubmit={handleSubmitCircle}>
              <div>
                <span className="field-label">選擇圖示</span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {CIRCLE_EMOJIS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      className={`circle-chip ${newCircleEmoji === em ? 'active' : ''}`}
                      onClick={() => setNewCircleEmoji(em)}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="input-circle-name">
                  旅遊圈名稱 *
                </label>
                <input
                  id="input-circle-name"
                  type="text"
                  className="field-input"
                  placeholder="例如：我們這一家旅遊圈、大學好友出遊團"
                  value={newCircleName}
                  onChange={(e) => setNewCircleName(e.target.value)}
                  maxLength={60}
                  required
                />
              </div>
              <div>
                <label className="field-label" htmlFor="input-circle-desc">
                  簡介（選填）
                </label>
                <input
                  id="input-circle-desc"
                  type="text"
                  className="field-input"
                  placeholder="例如：看到想吃的想玩的都丟進來！"
                  value={newCircleDesc}
                  onChange={(e) => setNewCircleDesc(e.target.value)}
                  maxLength={160}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-secondary" onClick={() => setShowCreateCircle(false)}>
                  取消
                </button>
                <button id="btn-submit-circle" type="submit" className="btn-primary" disabled={busyAction}>
                  {busyAction ? '建立中...' : '建立'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showInviteModal && activeCircle && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="invite-modal-title">
          <div className="modal-sheet">
            <div className="modal-head">
              <h2 id="invite-modal-title" className="modal-title">
                邀請親友加入「{activeCircle.name}」
              </h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowInviteModal(false)}
                aria-label="關閉"
              >
                <X size={20} />
              </button>
            </div>
            {inviteError ? (
              <div role="alert" className="error-banner">
                {inviteError}
              </div>
            ) : inviteUrl ? (
              <div className="form-stack">
                <p className="ext-subtitle">
                  把這個連結傳到 LINE 群組，親友用 Google 帳號一鍵登入就能共同收藏靈感與排行程（14 天內有效）：
                </p>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input id="input-invite-url" type="text" className="field-input" readOnly value={inviteUrl} />
                  <button id="btn-copy-invite" type="button" className="btn-primary" onClick={handleCopyInvite}>
                    {copiedInvite ? <Check size={16} /> : <Copy size={16} />}
                    {copiedInvite ? '已複製' : '複製'}
                  </button>
                </div>
              </div>
            ) : (
              <p className="ext-subtitle">正在產生專屬邀請連結...</p>
            )}
          </div>
        </div>
      )}

      {activeCommentSpot && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="comments-modal-title">
          <div className="modal-sheet">
            <div className="modal-head">
              <h2 id="comments-modal-title" className="modal-title">
                {activeCommentSpot.title} · 親友討論
              </h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => onOpenComments(null)}
                aria-label="關閉留言"
              >
                <X size={20} />
              </button>
            </div>

            {comments.length === 0 ? (
              <div className="empty-box" style={{ marginBottom: 12 }}>
                還沒有留言，快來討論這家值不值得排進行程！
              </div>
            ) : (
              <div style={{ marginBottom: 12 }}>
                {comments.map((c) => (
                  <div key={c.id} className="comment-item">
                    <div className="comment-head">
                      <strong>{c.authorName}</strong>
                      {currentUserId === c.authorId && (
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 24, height: 24 }}
                          aria-label="刪除留言"
                          onClick={() => onDeleteComment(c.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                    <div>{c.text}</div>
                  </div>
                ))}
              </div>
            )}

            <form style={{ display: 'flex', gap: 8 }} onSubmit={handleSubmitComment}>
              <input
                id="input-comment-text"
                type="text"
                className="field-input"
                placeholder="寫下想法（例如：第二天中午吃這家很順路！）"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                maxLength={500}
              />
              <button id="btn-send-comment" type="submit" className="btn-primary" disabled={busyAction || !commentText.trim()}>
                送出
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
