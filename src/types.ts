export type SpotCategory = 'food' | 'sight' | 'stay' | 'experience' | 'shopping';

export const CATEGORY_META: Record<
  SpotCategory,
  { label: string; emoji: string; badgeBg: string; badgeText: string }
> = {
  food: { label: '美食', emoji: '🍜', badgeBg: '#FDECE8', badgeText: '#A63A28' },
  sight: { label: '景點', emoji: '⛰️', badgeBg: '#E7F3F2', badgeText: '#0E5A5A' },
  stay: { label: '住宿', emoji: '🛏️', badgeBg: '#F2EFE9', badgeText: '#5A4A36' },
  experience: { label: '體驗', emoji: '🎟️', badgeBg: '#FEF4E2', badgeText: '#945F12' },
  shopping: { label: '購物', emoji: '🛍️', badgeBg: '#EFEBF6', badgeText: '#524075' },
};

export interface Circle {
  id: string;
  name: string;
  emoji: string;
  description: string;
  ownerId: string;
  memberIds: string[];
  memberLabels: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Spot {
  id: string;
  circleId: string;
  ownerId: string;
  authorName: string;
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
  voterIds: string[];
  voteCount: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SpotComment {
  id: string;
  spotId: string;
  circleId: string;
  authorId: string;
  authorName: string;
  text: string;
  createdAt?: unknown;
}

export interface TripStopItem {
  id: string;
  spotId: string;
  title: string;
  category: SpotCategory;
  destination: string;
  timeSlot: string;
  durationMins: number;
  transportNote: string;
  notes: string;
  address: string;
  placeId: string;
  sourceUrl: string;
  hasCoords: boolean;
  lat: number;
  lng: number;
}

export interface TripDay {
  dayNumber: number;
  title: string;
  stops: TripStopItem[];
}

export interface ChecklistItem {
  id: string;
  title: string;
  category: 'documents' | 'clothing' | 'electronics' | 'health' | 'todo';
  assignee: string;
  done: boolean;
}

export interface LogisticsItem {
  id: string;
  kind: 'flight' | 'hotel' | 'transport' | 'reservation';
  title: string;
  dateTimeLabel: string;
  confirmationCode: string;
  address: string;
  notes: string;
}

export interface Trip {
  id: string;
  circleId: string;
  ownerId: string;
  title: string;
  destination: string;
  startDate: string;
  daysCount: number;
  isPublicGuide: boolean;
  includeCodesInGuide: boolean;
  enabledExtensions: string[];
  scheduleJson: string;
  checklistJson: string;
  logisticsJson: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export function safeParseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseTripArrays(trip: Pick<Trip, 'scheduleJson' | 'checklistJson' | 'logisticsJson'>): {
  days: TripDay[];
  checklist: ChecklistItem[];
  logistics: LogisticsItem[];
} {
  return {
    days: safeParseJson<TripDay[]>(trip.scheduleJson, []),
    checklist: safeParseJson<ChecklistItem[]>(trip.checklistJson, []),
    logistics: safeParseJson<LogisticsItem[]>(trip.logisticsJson, []),
  };
}

export function serializeTripArrays(data: {
  days?: TripDay[];
  checklist?: ChecklistItem[];
  logistics?: LogisticsItem[];
}): Partial<Pick<Trip, 'scheduleJson' | 'checklistJson' | 'logisticsJson'>> {
  const out: Partial<Pick<Trip, 'scheduleJson' | 'checklistJson' | 'logisticsJson'>> = {};
  if (data.days !== undefined) out.scheduleJson = JSON.stringify(data.days);
  if (data.checklist !== undefined) out.checklistJson = JSON.stringify(data.checklist);
  if (data.logistics !== undefined) out.logisticsJson = JSON.stringify(data.logistics);
  return out;
}
