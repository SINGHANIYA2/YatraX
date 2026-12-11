import { haversineKm } from "./fare";

export function buildEmptySegmentSeats(stopCount: number): number[][] {
  return Array.from({ length: Math.max(stopCount - 1, 0) }, () => []);
}

export function buildEmptySegmentOccupancy(stopCount: number): number[] {
  return new Array(Math.max(stopCount - 1, 0)).fill(0);
}

/**
 * Parses a YYYY-MM-DD (or ISO) date string into local midnight without
 * UTC-offset shifts so scheduledDate equality matches startOfDay(new Date()).
 */
export function parseLocalDateOnly(dateParam?: string | null): Date {
  if (!dateParam) {
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    return now;
  }

  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateParam.trim());
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]) - 1;
    const day = Number(ymd[3]);
    return new Date(year, month, day, 0, 0, 0, 0);
  }

  const parsed = new Date(dateParam);
  if (Number.isNaN(parsed.getTime())) {
    const fallback = new Date();
    fallback.setHours(0, 0, 0, 0);
    return fallback;
  }
  parsed.setHours(0, 0, 0, 0);
  return parsed;
}

/**
 * Normalizes per-segment seat arrays for a Trip, gracefully synthesizing
 * placeholder seat occupancy if a legacy Trip document only has
 * `segmentOccupancy` counts and no `segmentSeats` yet.
 */
export function normalizeSegmentSeats(
  stopCount: number,
  seatingCapacity: number,
  segmentSeats?: number[][],
  segmentOccupancy?: number[]
): number[][] {
  const numSegments = Math.max(stopCount - 1, 0);
  const capacity = Math.max(Number(seatingCapacity) || 0, 0);
  const result: number[][] = [];

  for (let i = 0; i < numSegments; i++) {
    const rawSeats = Array.isArray(segmentSeats?.[i])
      ? segmentSeats[i].filter(
          (n) => Number.isInteger(n) && n >= 1 && n <= capacity
        )
      : [];
    const deduped = Array.from(new Set(rawSeats));
    const count = Math.max(Number(segmentOccupancy?.[i]) || 0, 0);

    // If a legacy booking incremented segmentOccupancy without recording seat
    // numbers, reserve deterministic placeholder seat numbers so capacity is
    // still strictly respected.
    if (count > deduped.length) {
      for (let s = 1; s <= capacity && deduped.length < count; s++) {
        if (!deduped.includes(s)) {
          deduped.push(s);
        }
      }
    }

    result.push(deduped.sort((a, b) => a - b));
  }

  return result;
}

/**
 * Returns the exact physical seat numbers available across every segment in
 * [boardIndex, alightIndex - 1]. A seat booked on A->B is completely free on
 * B->C and C->D, and can be booked multiple times on non-overlapping legs.
 */
export function getAvailableSeatsForRange(params: {
  stopCount: number;
  seatingCapacity: number;
  segmentSeats?: number[][];
  segmentOccupancy?: number[];
  boardIndex: number;
  alightIndex: number;
}): {
  availableSeatNumbers: number[];
  occupiedSeatNumbers: number[];
  availableSeats: number;
  normalizedSegmentSeats: number[][];
} {
  const {
    stopCount,
    seatingCapacity,
    segmentSeats,
    segmentOccupancy,
    boardIndex,
    alightIndex,
  } = params;

  const capacity = Math.max(Number(seatingCapacity) || 0, 0);
  const normalizedSegmentSeats = normalizeSegmentSeats(
    stopCount,
    capacity,
    segmentSeats,
    segmentOccupancy
  );

  if (
    boardIndex < 0 ||
    alightIndex <= boardIndex ||
    alightIndex >= stopCount
  ) {
    return {
      availableSeatNumbers: [],
      occupiedSeatNumbers: [],
      availableSeats: 0,
      normalizedSegmentSeats,
    };
  }

  const occupiedSet = new Set<number>();
  for (let i = boardIndex; i < alightIndex; i++) {
    for (const seat of normalizedSegmentSeats[i] ?? []) {
      occupiedSet.add(seat);
    }
  }

  const availableSeatNumbers: number[] = [];
  const occupiedSeatNumbers: number[] = [];

  for (let seat = 1; seat <= capacity; seat++) {
    if (occupiedSet.has(seat)) {
      occupiedSeatNumbers.push(seat);
    } else {
      availableSeatNumbers.push(seat);
    }
  }

  return {
    availableSeatNumbers,
    occupiedSeatNumbers,
    availableSeats: availableSeatNumbers.length,
    normalizedSegmentSeats,
  };
}

/**
 * Computes stop-by-stop distance (km) along a trip from boardIndex to alightIndex.
 */
export function computeLegDistanceKm(
  stops: Array<{ latitude?: number; longitude?: number }>,
  boardIndex: number,
  alightIndex: number
): number {
  if (!stops || boardIndex < 0 || alightIndex <= boardIndex || alightIndex >= stops.length) {
    return 0;
  }

  let total = 0;
  for (let i = boardIndex; i < alightIndex; i++) {
    const from = stops[i];
    const to = stops[i + 1];
    if (
      typeof from?.latitude === "number" &&
      typeof from?.longitude === "number" &&
      typeof to?.latitude === "number" &&
      typeof to?.longitude === "number"
    ) {
      total += haversineKm([from.latitude, from.longitude], [to.latitude, to.longitude]);
    }
  }

  return Math.round(total * 10) / 10;
}
