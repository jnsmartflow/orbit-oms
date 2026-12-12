// lib/pod/ride-match.ts — the PURE rules for ack-only rides (step 5, 2026-12-12).
// lib/pod/rides.ts loads the rows and asks these; tested in ride-match.test.ts.
//
//   WHICH TRIP      L or U, not Hand, not cancelled, tripDate ≥ pod.startFrom
//                   (ack papers go with OUR driver — rule 4).
//   WHICH PAPER     status resend / bill_to_sign, no live ride anywhere, not
//                   delivered on this very trip, its BILL-TO matches a bill-to
//                   of a bill now on the trip, and its status was SET before the
//                   trip was created (rule 3 — a paper marked after the trip was
//                   made waits for the next one).
//   MATCH           customer id when BOTH sides resolved; else trimmed code.
//                   Never a name.
//   CLOSE           a live ride whose paper matches no bill-to still on the trip
//                   (the dealer's last bill left — rule 7).
//
// PURE — no Prisma, no clock.

import { POD_OUR_TRIP_TYPES, POD_STATUS, type PodStatus } from "./vocab";

/** A bill-to as both sides know it: the master row id (if resolved) and SAP's raw code. */
export interface BillToKey {
  id: number | null;
  code: string | null;
}

function cleanCode(c: string | null | undefined): string | null {
  const t = c?.trim();
  return t ? t : null;
}

export function billToMatches(a: BillToKey, b: BillToKey): boolean {
  if (a.id !== null && b.id !== null) return a.id === b.id;
  const ca = cleanCode(a.code);
  const cb = cleanCode(b.code);
  return ca !== null && ca === cb;
}

export function matchesAnyBillTo(paper: BillToKey, keys: readonly BillToKey[]): boolean {
  return keys.some((k) => billToMatches(paper, k));
}

/** The statuses that wait for a ride. */
export const RIDE_WAITING_STATUSES: readonly PodStatus[] = [POD_STATUS.RESEND, POD_STATUS.BILL_TO_SIGN];

export function isRideTrip(
  trip: { typeCode: string; isHand: boolean; status: string; tripDate: Date },
  startFromDate: Date | null,
): boolean {
  if (startFromDate === null) return false;
  if (!(POD_OUR_TRIP_TYPES as readonly string[]).includes(trip.typeCode)) return false;
  if (trip.isHand || trip.status === "cancelled") return false;
  return trip.tripDate.getTime() >= startFromDate.getTime();
}

/**
 * Was the paper's status set BEFORE the trip was created? `lastSetAt` = the
 * latest check event that set the CURRENT status; `checkedAt` stands in when
 * that event is missing (an event write that failed). Neither = not provable,
 * so no.
 */
export function setBeforeTrip(lastSetAt: Date | null, checkedAt: Date | null, tripCreatedAt: Date): boolean {
  const at = lastSetAt ?? checkedAt;
  return at !== null && at.getTime() < tripCreatedAt.getTime();
}

export interface RideCandidate {
  ackId: number;
  status: PodStatus;
  billTo: BillToKey;
  deliveryTripId: number | null;
  hasLiveRide: boolean;
  lastSetAt: Date | null;
  checkedAt: Date | null;
}

/** The ack ids to put on the trip. */
export function papersToAdd(
  candidates: readonly RideCandidate[],
  trip: { id: number; createdAt: Date },
  keys: readonly BillToKey[],
): number[] {
  return candidates
    .filter(
      (c) =>
        RIDE_WAITING_STATUSES.includes(c.status) &&
        !c.hasLiveRide &&
        c.deliveryTripId !== trip.id &&
        matchesAnyBillTo(c.billTo, keys) &&
        setBeforeTrip(c.lastSetAt, c.checkedAt, trip.createdAt),
    )
    .map((c) => c.ackId);
}

/** The live rides on a trip whose dealer no longer has a bill on it. */
export function ridesToClose(
  rides: ReadonlyArray<{ rideId: number; billTo: BillToKey }>,
  remainingKeys: readonly BillToKey[],
): number[] {
  return rides.filter((r) => !matchesAnyBillTo(r.billTo, remainingKeys)).map((r) => r.rideId);
}
