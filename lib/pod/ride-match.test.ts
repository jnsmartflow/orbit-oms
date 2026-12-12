// lib/pod/ride-match.test.ts — npx tsx --test lib/pod/ride-match.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import {
  billToMatches,
  isRideTrip,
  matchesAnyBillTo,
  papersToAdd,
  ridesToClose,
  setBeforeTrip,
  type RideCandidate,
} from "./ride-match";
import { POD_STATUS } from "./vocab";

const d = (s: string) => new Date(s);

test("billToMatches: ids when both resolved, else trimmed code, never blank", () => {
  assert.equal(billToMatches({ id: 5, code: "A" }, { id: 5, code: "B" }), true);
  assert.equal(billToMatches({ id: 5, code: "A" }, { id: 6, code: "A" }), false); // both ids win over the code
  assert.equal(billToMatches({ id: null, code: " 81000001 " }, { id: 6, code: "81000001" }), true);
  assert.equal(billToMatches({ id: null, code: "A" }, { id: null, code: "B" }), false);
  assert.equal(billToMatches({ id: null, code: "" }, { id: null, code: "  " }), false);
  assert.equal(billToMatches({ id: null, code: null }, { id: null, code: null }), false);
  assert.equal(matchesAnyBillTo({ id: 7, code: null }, [{ id: 1, code: "X" }, { id: 7, code: "Y" }]), true);
  assert.equal(matchesAnyBillTo({ id: 7, code: null }, []), false);
});

test("isRideTrip: L / U only, not hand, not cancelled, on or after the start", () => {
  const start = d("2026-12-11T00:00:00Z");
  const t = { typeCode: "L", isHand: false, status: "draft", tripDate: d("2026-12-11T00:00:00Z") };
  assert.equal(isRideTrip(t, start), true);
  assert.equal(isRideTrip({ ...t, typeCode: "U" }, start), true);
  assert.equal(isRideTrip({ ...t, typeCode: "C" }, start), false);
  assert.equal(isRideTrip({ ...t, typeCode: "I" }, start), false);
  assert.equal(isRideTrip({ ...t, isHand: true }, start), false);
  assert.equal(isRideTrip({ ...t, status: "cancelled" }, start), false);
  assert.equal(isRideTrip({ ...t, tripDate: d("2026-12-10T00:00:00Z") }, start), false);
  assert.equal(isRideTrip(t, null), false);
});

test("setBeforeTrip: strictly before; event time, else checkedAt; neither → no", () => {
  const made = d("2026-12-12T10:00:00Z");
  assert.equal(setBeforeTrip(d("2026-12-12T09:59:59Z"), null, made), true);
  assert.equal(setBeforeTrip(d("2026-12-12T10:00:00Z"), null, made), false);
  assert.equal(setBeforeTrip(d("2026-12-12T11:00:00Z"), d("2026-12-12T08:00:00Z"), made), false); // event wins
  assert.equal(setBeforeTrip(null, d("2026-12-12T08:00:00Z"), made), true);
  assert.equal(setBeforeTrip(null, null, made), false);
});

const base: RideCandidate = {
  ackId: 1,
  status: POD_STATUS.RESEND,
  billTo: { id: 10, code: "81000010" },
  deliveryTripId: 50,
  hasLiveRide: false,
  lastSetAt: d("2026-12-12T08:00:00Z"),
  checkedAt: d("2026-12-12T08:00:00Z"),
};
const trip = { id: 60, createdAt: d("2026-12-12T09:00:00Z") };
const keys = [{ id: 10, code: "81000010" }];

test("papersToAdd: resend and bill_to_sign papers of a dealer on the trip", () => {
  assert.deepEqual(papersToAdd([base], trip, keys), [1]);
  assert.deepEqual(papersToAdd([{ ...base, ackId: 2, status: POD_STATUS.BILL_TO_SIGN }], trip, keys), [2]);
});

test("papersToAdd: refuses every other case", () => {
  for (const c of [
    { ...base, status: POD_STATUS.WITH_DRIVER },
    { ...base, status: POD_STATUS.DONE },
    { ...base, status: POD_STATUS.TO_CHECK },
    { ...base, hasLiveRide: true }, // rule 10 — stays where it rides
    { ...base, deliveryTripId: 60 }, // its own delivery trip
    { ...base, billTo: { id: 11, code: "81000011" } }, // another dealer
    { ...base, lastSetAt: d("2026-12-12T09:30:00Z") }, // marked after the trip was made
  ]) {
    assert.deepEqual(papersToAdd([c], trip, keys), []);
  }
});

test("ridesToClose: only the rides whose dealer has no bill left", () => {
  const rides = [
    { rideId: 100, billTo: { id: 10, code: "A" } },
    { rideId: 101, billTo: { id: null, code: "B" } },
    { rideId: 102, billTo: { id: 12, code: "C" } },
  ];
  assert.deepEqual(ridesToClose(rides, [{ id: 10, code: "A" }, { id: null, code: "B" }]), [102]);
  assert.deepEqual(ridesToClose(rides, []), [100, 101, 102]);
});
