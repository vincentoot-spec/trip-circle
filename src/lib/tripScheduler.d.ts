import type { Spot, TripDay, TripStopItem } from '../types';

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number;
export function totalRouteDistanceKm(items: TripStopItem[]): number;
export function optimizeSingleDayRoute(items: TripStopItem[]): TripStopItem[];
export function generateSmartSchedule(spots: Spot[], daysCount: number): TripDay[];
