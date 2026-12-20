import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { Bookmark, Map as MapIcon, LogOut, ExternalLink } from 'lucide-react';
import {
  auth,
  db,
  ensureSignedIn,
  getAuthHeader,
  handleFirestoreError,
  isAuthPopupFallbackError,
  isEmbeddedFrame,
  isFirebaseConfigured,
  OperationType,
} from './lib/firebase';
import {
  serializeTripArrays,
  type ChecklistItem,
  type Circle,
  type LogisticsItem,
  type Spot,
  type SpotComment,
  type Trip,
  type TripDay,
} from './types';
import { CircleWorkspace } from './components/CircleWorkspace';
import { TripPlannerView } from './components/TripPlannerView';
import { PublicGuideView } from './components/PublicGuideView';
import type { NewSpotPayload } from './components/AddSpotModal';

function parseRoute() {
  const path = window.location.pathname;
  const guideMatch = path.match(/^\/guide\/([^/]+)\/?$/);
  if (guideMatch) return { kind: 'guide' as const, id: decodeURIComponent(guideMatch[1]) };
  const joinMatch = path.match(/^\/join\/([^/]+)\/?$/);
  if (joinMatch) return { kind: 'join' as const, code: decodeURIComponent(joinMatch[1]) };
  return { kind: 'home' as const };
}

export const App: React.FC = () => {
  const [route, setRoute] = useState(parseRoute);
  const [user, setUser] = useState<User | null>(null);
  const [view, setView] = useState<'spots' | 'trips'>('spots');
  const [circles, setCircles] = useState<Circle[]>([]);
  const [activeCircleId, setActiveCircleId] = useState<string | null>(null);
  const [spots, setSpots] = useState<Spot[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [activeTripId, setActiveTripId] = useState<string | null>(null);
  const [activeCommentSpotId, setActiveCommentSpotId] = useState<string | null>(null);
  const [comments, setComments] = useState<SpotComment[]>([]);

  const [bannerError, setBannerError] = useState<string | null>(null);
  const [showPopupFallback, setShowPopupFallback] = useState(false);

  // Join invite state
  const [inviteInfo, setInviteInfo] = useState<{ circleName: string; circleEmoji: string } | null>(
    null,
  );
  const [inviteLoadErr, setInviteLoadErr] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Auth listener & strictly gated circles subscription
  useEffect(() => {
    if (!isFirebaseConfigured) return;
    let unsubCircles: Unsubscribe | null = null;

    const unsubAuth = onAuthStateChanged(auth, (current) => {
      setUser(current);
      unsubCircles?.();
      unsubCircles = null;

      if (!current) {
        setCircles([]);
        setActiveCircleId(null);
        setSpots([]);
        setTrips([]);
        setActiveTripId(null);
        setComments([]);
        return;
      }

      const q = query(collection(db, 'circles'), where('memberIds', 'array-contains', current.uid));
      unsubCircles = onSnapshot(
        q,
        (snap) => {
          const list = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Circle, 'id'>),
          }));
          setCircles(list);
          setActiveCircleId((prev) =>
            prev && list.some((c) => c.id === prev) ? prev : list[0]?.id || null,
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'circles'),
      );
    });

    return () => {
      unsubAuth();
      unsubCircles?.();
    };
  }, []);

  // Spots & Trips subscription scoped to active circleId
  useEffect(() => {
    if (!isFirebaseConfigured || !user || !activeCircleId) {
      setSpots([]);
      setTrips([]);
      return;
    }

    const spotsQ = query(collection(db, 'spots'), where('circleId', '==', activeCircleId));
    const unsubSpots = onSnapshot(
      spotsQ,
      (snap) => {
        setSpots(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Spot, 'id'>),
          })),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'spots'),
    );

    const tripsQ = query(collection(db, 'trips'), where('circleId', '==', activeCircleId));
    const unsubTrips = onSnapshot(
      tripsQ,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Trip, 'id'>),
        }));
        setTrips(list);
        setActiveTripId((prev) =>
          prev && list.some((t) => t.id === prev) ? prev : list[0]?.id || null,
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'trips'),
    );

    return () => {
      unsubSpots();
      unsubTrips();
    };
  }, [user, activeCircleId]);

  // Comments subscription scoped to active circleId + spotId
  useEffect(() => {
    if (!isFirebaseConfigured || !user || !activeCircleId || !activeCommentSpotId) {
      setComments([]);
      return;
    }
    const q = query(
      collection(db, 'spotComments'),
      where('circleId', '==', activeCircleId),
      where('spotId', '==', activeCommentSpotId),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setComments(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SpotComment, 'id'>),
          })),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'spotComments'),
    );
    return () => unsub();
  }, [user, activeCircleId, activeCommentSpotId]);

  // Load invite metadata on /join/:code
  useEffect(() => {
    if (route.kind !== 'join') return;
    let active = true;
    (async () => {
      try {
        const resp = await fetch(`/api/circles/invites/${encodeURIComponent(route.code)}`);
        const data = await resp.json().catch(() => null);
        if (!active) return;
        if (!resp.ok) {
          setInviteLoadErr(data?.error || '邀請連結無法使用。');
          return;
        }
        setInviteInfo({ circleName: data.circleName, circleEmoji: data.circleEmoji });
      } catch {
        if (active) setInviteLoadErr('無法連線至邀請服務。');
      }
    })();
    return () => {
      active = false;
    };
  }, [route]);

  const handleEnsureAuth = async (): Promise<boolean> => {
    setBannerError(null);
    setShowPopupFallback(false);
    if (!isFirebaseConfigured) {
      setBannerError('目前為離線程式碼預覽狀態，請依 README 完成雲端連線設定後即可登入與同步。');
      return false;
    }
    if (isEmbeddedFrame() && !auth.currentUser) {
      setShowPopupFallback(true);
    }
    try {
      await ensureSignedIn();
      return true;
    } catch (err) {
      if (isAuthPopupFallbackError(err)) {
        setShowPopupFallback(true);
      }
      setBannerError(err instanceof Error ? err.message : 'Google 登入未完成，請再試一次。');
      return false;
    }
  };

  const handleCreateCircle = async (name: string, emoji: string, description: string) => {
    const ok = await handleEnsureAuth();
    if (!ok || !auth.currentUser) return;
    const u = auth.currentUser;
    try {
      const ref = await addDoc(collection(db, 'circles'), {
        name: name.slice(0, 60),
        emoji: emoji.slice(0, 16),
        description: description.slice(0, 160),
        ownerId: u.uid,
        memberIds: [u.uid],
        memberLabels: [(u.displayName && u.displayName.length > 0 ? u.displayName : '旅伴').slice(0, 40)],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setActiveCircleId(ref.id);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'circles');
    }
  };

  const handleAddSpot = async (payload: NewSpotPayload) => {
    const ok = await handleEnsureAuth();
    if (!ok || !auth.currentUser || !activeCircleId) return;
    const u = auth.currentUser;
    try {
      await addDoc(collection(db, 'spots'), {
        circleId: activeCircleId,
        ownerId: u.uid,
        authorName: (u.displayName && u.displayName.length > 0 ? u.displayName : '旅伴').slice(0, 40),
        ...payload,
        voterIds: [u.uid],
        voteCount: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'spots');
    }
  };

  const handleToggleVote = async (spot: Spot) => {
    const ok = await handleEnsureAuth();
    if (!ok || !auth.currentUser) return;
    const uid = auth.currentUser.uid;
    const already = spot.voterIds.includes(uid);
    const nextVoterIds = already
      ? spot.voterIds.filter((id) => id !== uid)
      : [...spot.voterIds, uid];
    try {
      await updateDoc(doc(db, 'spots', spot.id), {
        voterIds: nextVoterIds,
        voteCount: nextVoterIds.length,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `spots/${spot.id}`);
    }
  };

  const handleDeleteSpot = async (spot: Spot) => {
    try {
      await deleteDoc(doc(db, 'spots', spot.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `spots/${spot.id}`);
    }
  };

  const handleAddComment = async (spotId: string, text: string) => {
    const ok = await handleEnsureAuth();
    if (!ok || !auth.currentUser || !activeCircleId) return;
    const u = auth.currentUser;
    try {
      await addDoc(collection(db, 'spotComments'), {
        spotId,
        circleId: activeCircleId,
        authorId: u.uid,
        authorName: (u.displayName && u.displayName.length > 0 ? u.displayName : '旅伴').slice(0, 40),
        text: text.slice(0, 500),
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'spotComments');
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    try {
      await deleteDoc(doc(db, 'spotComments', commentId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `spotComments/${commentId}`);
    }
  };

  const handleCreateTrip = async (data: {
    title: string;
    destination: string;
    startDate: string;
    daysCount: number;
    days: TripDay[];
  }) => {
    const ok = await handleEnsureAuth();
    if (!ok || !auth.currentUser || !activeCircleId) return;
    try {
      const ref = await addDoc(collection(db, 'trips'), {
        circleId: activeCircleId,
        ownerId: auth.currentUser.uid,
        title: data.title,
        destination: data.destination,
        startDate: data.startDate,
        daysCount: data.daysCount,
        isPublicGuide: false,
        includeCodesInGuide: false,
        enabledExtensions: ['checklist', 'logistics'],
        ...serializeTripArrays({ days: data.days, checklist: [], logistics: [] }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setActiveTripId(ref.id);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'trips');
    }
  };

  const handleUpdateTrip = async (
    tripId: string,
    patch: Partial<{
      days: TripDay[];
      checklist: ChecklistItem[];
      logistics: LogisticsItem[];
      isPublicGuide: boolean;
      includeCodesInGuide: boolean;
    }>,
  ) => {
    const targetTrip = trips.find((t) => t.id === tripId);
    const parentCircle = targetTrip ? circles.find((c) => c.id === targetTrip.circleId) : null;
    const isOrganizer = Boolean(
      user &&
        targetTrip &&
        (targetTrip.ownerId === user.uid || parentCircle?.ownerId === user.uid),
    );

    const serialized = serializeTripArrays({
      days: patch.days,
      checklist: patch.checklist,
      logistics: patch.logistics,
    });
    const updateData: Record<string, unknown> = {
      ...serialized,
      updatedAt: serverTimestamp(),
    };
    if (patch.isPublicGuide !== undefined && isOrganizer) {
      updateData.isPublicGuide = patch.isPublicGuide;
    }
    if (patch.includeCodesInGuide !== undefined && isOrganizer) {
      updateData.includeCodesInGuide = patch.includeCodesInGuide;
    }

    try {
      const batch = writeBatch(db);
      const tripRef = doc(db, 'trips', tripId);
      batch.update(tripRef, updateData);

      // Atomically sync or delete sanitized publicGuides/{tripId} snapshot for organizers
      const nextIsPublic = patch.isPublicGuide ?? targetTrip?.isPublicGuide ?? false;
      const nextIncludeCodes = patch.includeCodesInGuide ?? targetTrip?.includeCodesInGuide ?? false;
      if (isOrganizer && targetTrip) {
        const guideRef = doc(db, 'publicGuides', tripId);
        if (nextIsPublic) {
          let rawLogistics: LogisticsItem[] = [];
          if (patch.logistics) {
            rawLogistics = patch.logistics;
          } else {
            try {
              const parsedJson: unknown = JSON.parse(targetTrip.logisticsJson || '[]');
              rawLogistics = Array.isArray(parsedJson) ? (parsedJson as LogisticsItem[]) : [];
            } catch {
              rawLogistics = [];
            }
          }
          const sanitizedLogistics = nextIncludeCodes
            ? rawLogistics
            : rawLogistics.map((item) => ({ ...item, confirmationCode: '' }));
          batch.set(guideRef, {
            active: true,
            title: targetTrip.title,
            destination: targetTrip.destination,
            startDate: targetTrip.startDate,
            daysCount: targetTrip.daysCount,
            scheduleJson: serialized.scheduleJson ?? targetTrip.scheduleJson,
            logisticsJson: JSON.stringify(sanitizedLogistics),
            updatedAt: serverTimestamp(),
          });
        } else if (patch.isPublicGuide === false) {
          batch.delete(guideRef);
        }
      }

      await batch.commit();
    } catch (err) {
      setBannerError('更新出遊計畫失敗，請確認權限或網路狀態。');
      handleFirestoreError(err, OperationType.UPDATE, `trips/${tripId}`);
    }
  };

  const handleDeleteTrip = async (tripId: string) => {
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'publicGuides', tripId));
      batch.delete(doc(db, 'trips', tripId));
      await batch.commit();
      setActiveTripId(null);
    } catch (err) {
      setBannerError('只有主辦人或旅遊圈建立者可以刪除此出遊計畫。');
      handleFirestoreError(err, OperationType.DELETE, `trips/${tripId}`);
    }
  };

  const handleAcceptInvite = async () => {
    if (route.kind !== 'join') return;
    setJoining(true);
    setInviteLoadErr(null);
    try {
      const ok = await handleEnsureAuth();
      if (!ok) return;
      const headers = await getAuthHeader();
      const resp = await fetch('/api/circles/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ code: route.code }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.circleId) {
        setInviteLoadErr(data?.error || '加入旅遊圈失敗。');
        return;
      }
      setActiveCircleId(data.circleId);
      window.history.pushState({}, '', '/');
      setRoute({ kind: 'home' });
    } catch (err) {
      setInviteLoadErr(err instanceof Error ? err.message : '加入旅遊圈失敗。');
    } finally {
      setJoining(false);
    }
  };

  if (route.kind === 'guide') {
    return <PublicGuideView tripId={route.id} />;
  }

  const activeCircle = circles.find((c) => c.id === activeCircleId) || null;
  const activeTrip = trips.find((t) => t.id === activeTripId) || null;

  return (
    <div className="app-shell">
      <header className="top-header">
        <div className="top-header-inner">
          <div
            className="brand-group"
            role="button"
            tabIndex={0}
            onClick={() => {
              window.history.pushState({}, '', '/');
              setRoute({ kind: 'home' });
              setView('spots');
            }}
          >
            <div className="brand-mark">旅</div>
            <div>
              <p className="brand-name">旅伴圈 TripCircle</p>
              <p className="brand-tagline">親友共同旅遊靈感庫</p>
            </div>
          </div>

          <nav className="nav-tabs-desktop" aria-label="主要導覽">
            <button
              id="nav-desktop-spots"
              type="button"
              className={`nav-pill ${view === 'spots' ? 'active' : ''}`}
              onClick={() => setView('spots')}
            >
              <Bookmark size={15} />
              靈感庫
            </button>
            <button
              id="nav-desktop-trips"
              type="button"
              className={`nav-pill ${view === 'trips' ? 'active' : ''}`}
              onClick={() => setView('trips')}
            >
              <MapIcon size={15} />
              出遊計畫
            </button>
          </nav>

          <div className="header-actions">
            {user ? (
              <>
                <span style={{ fontSize: '0.84rem', fontWeight: 600, color: '#5c635f' }}>
                  {user.displayName || '已登入'}
                </span>
                <button
                  id="btn-sign-out"
                  type="button"
                  className="icon-btn"
                  aria-label="登出"
                  onClick={() => void signOut(auth)}
                >
                  <LogOut size={17} />
                </button>
              </>
            ) : (
              <button id="btn-google-signin" type="button" className="btn-secondary" onClick={() => void handleEnsureAuth()}>
                使用 Google 登入
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="main-content">
        {bannerError && (
          <div role="alert" className="error-banner">
            <span>{bannerError}</span>
            <button type="button" className="icon-btn" onClick={() => setBannerError(null)} aria-label="關閉提示">
              ×
            </button>
          </div>
        )}

        {showPopupFallback && (
          <div className="info-banner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <span>若登入視窗被瀏覽器阻擋，請點擊右側按鈕在新分頁開啟：</span>
            <a
              href={window.location.href}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary"
            >
              <ExternalLink size={14} />
              在新分頁開啟以完成 Google 登入
            </a>
          </div>
        )}

        {route.kind === 'join' ? (
          <section className="hero-card" style={{ maxWidth: 520, margin: '24px auto' }}>
            <h1 className="hero-title">
              {inviteInfo ? `${inviteInfo.circleEmoji} 邀請加入「${inviteInfo.circleName}」` : '加入旅遊圈'}
            </h1>
            {inviteLoadErr ? (
              <div role="alert" className="error-banner">
                {inviteLoadErr}
              </div>
            ) : (
              <>
                <p className="hero-desc">
                  加入後就能與家人朋友共同蒐集旅遊靈感、按讚投票、留言討論並一起規劃出遊計畫。
                </p>
                <button
                  id="btn-confirm-join"
                  type="button"
                  className="btn-primary btn-lg"
                  disabled={joining || !inviteInfo}
                  onClick={() => void handleAcceptInvite()}
                >
                  {joining ? '加入中...' : 'Google 登入並加入旅遊圈'}
                </button>
              </>
            )}
          </section>
        ) : view === 'spots' ? (
          <CircleWorkspace
            currentUserId={user?.uid || null}
            circles={circles}
            activeCircle={activeCircle}
            spots={spots}
            comments={comments}
            activeCommentSpotId={activeCommentSpotId}
            onSelectCircle={setActiveCircleId}
            onCreateCircle={handleCreateCircle}
            onAddSpot={handleAddSpot}
            onToggleVote={handleToggleVote}
            onDeleteSpot={handleDeleteSpot}
            onOpenComments={setActiveCommentSpotId}
            onAddComment={handleAddComment}
            onDeleteComment={handleDeleteComment}
            onEnsureAuth={handleEnsureAuth}
            onGoToPlanner={() => setView('trips')}
          />
        ) : (
          <TripPlannerView
            currentUserId={user?.uid || null}
            activeCircle={activeCircle}
            spots={spots}
            trips={trips}
            activeTrip={activeTrip}
            onSelectTrip={setActiveTripId}
            onCreateTrip={handleCreateTrip}
            onUpdateTrip={handleUpdateTrip}
            onDeleteTrip={handleDeleteTrip}
          />
        )}
      </main>

      {route.kind === 'home' && (
        <nav className="bottom-nav" aria-label="手機版主導覽">
          <button
            id="nav-mobile-spots"
            type="button"
            className={`bottom-nav-btn ${view === 'spots' ? 'active' : ''}`}
            onClick={() => setView('spots')}
          >
            <Bookmark size={20} />
            靈感庫
          </button>
          <button
            id="nav-mobile-trips"
            type="button"
            className={`bottom-nav-btn ${view === 'trips' ? 'active' : ''}`}
            onClick={() => setView('trips')}
          >
            <MapIcon size={20} />
            出遊計畫
          </button>
        </nav>
      )}
    </div>
  );
};
