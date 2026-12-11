// lib/pod/state.test.ts — npx tsx --test lib/pod/state.test.ts
//
// The POD Tracker state machine (state.ts) and the birth facts (classify.ts).

import test from "node:test";
import assert from "node:assert/strict";
import { applyListPress, applyPress, finalStatusFor, isOpenForCheck, isSignPaper, listAnswerOf, type AckState } from "./state";
import { caseTypeFor, groupTypeFor, isOtherDepotBill, needsBillToSignFor } from "./classify";
import { POD_CASE, POD_EVENT, POD_SORT_FILE, POD_STATUS } from "./vocab";

function ack(over: Partial<AckState> = {}): AckState {
  return {
    status: POD_STATUS.TO_CHECK,
    caseType: POD_CASE.LOCAL_DRIVER,
    needsBillToSign: false,
    reason: null,
    remark: null,
    sortFile: null,
    ...over,
  };
}

const OPEN = { open: true };
const RECEIVED = { result: "received" } as const;

// ── final status by case ────────────────────────────────────────────────────
test("final status by case", () => {
  assert.equal(finalStatusFor(POD_CASE.LOCAL_DRIVER), POD_STATUS.DONE);
  assert.equal(finalStatusFor(POD_CASE.HAND_OR_NO_TRIP), POD_STATUS.DONE);
  assert.equal(finalStatusFor(POD_CASE.XD_OUR_TEMPO), POD_STATUS.SEND_PDF);
  assert.equal(finalStatusFor(POD_CASE.OTHER_DEPOT), POD_STATUS.SEND_COURIER);
  assert.equal(finalStatusFor(POD_CASE.XD_TRANSPORTER), POD_STATUS.DONE);
});

// ── delivery · Received ─────────────────────────────────────────────────────
test("delivery received, same party, local → done, stamps done, no sort file", () => {
  const t = applyPress(ack(), "delivery", RECEIVED, OPEN);
  assert.equal(t.noop, false);
  assert.equal(t.toStatus, POD_STATUS.DONE);
  assert.equal(t.set.sortFile, null);
  assert.equal(t.stampDone, true);
  assert.equal(t.stampChecked, true);
  assert.equal(t.closeRide, false);
  assert.equal(t.event, POD_EVENT.RECEIVED);
});

test("delivery received, same party, by case", () => {
  assert.equal(applyPress(ack({ caseType: POD_CASE.XD_OUR_TEMPO }), "delivery", RECEIVED, OPEN).toStatus, POD_STATUS.SEND_PDF);
  assert.equal(applyPress(ack({ caseType: POD_CASE.OTHER_DEPOT }), "delivery", RECEIVED, OPEN).toStatus, POD_STATUS.SEND_COURIER);
  assert.equal(applyPress(ack({ caseType: POD_CASE.OTHER_DEPOT }), "delivery", RECEIVED, OPEN).stampDone, false);
});

test("delivery received, ship-to ≠ bill-to → bill_to_sign in the ship-to file", () => {
  const t = applyPress(ack({ needsBillToSign: true }), "delivery", RECEIVED, OPEN);
  assert.equal(t.toStatus, POD_STATUS.BILL_TO_SIGN);
  assert.equal(t.set.sortFile, POD_SORT_FILE.SHIP_TO);
  assert.equal(t.stampDone, false);
  assert.equal(t.event, POD_EVENT.RECEIVED);
});

test("with_driver paper later received on its delivery trip → normal received rules", () => {
  const t = applyPress(ack({ status: POD_STATUS.WITH_DRIVER, reason: "with_driver" }), "delivery", RECEIVED, OPEN);
  assert.equal(t.toStatus, POD_STATUS.DONE);
  assert.equal(t.set.reason, null);
  assert.equal(t.event, POD_EVENT.RECEIVED);
});

// ── Not received ────────────────────────────────────────────────────────────
test("not received · with driver → with_driver, sort file kept, ride stays live", () => {
  const a = ack({ needsBillToSign: true, status: POD_STATUS.BILL_TO_SIGN, sortFile: POD_SORT_FILE.SHIP_TO });
  const t = applyPress(a, "ride", { result: "not_received", reason: "with_driver" }, { open: true, rideLive: true });
  assert.equal(t.toStatus, POD_STATUS.WITH_DRIVER);
  assert.equal(t.set.sortFile, undefined);
  assert.equal(t.closeRide, false);
  assert.equal(t.reopenRide, false);
  assert.equal(t.event, POD_EVENT.NOT_RECEIVED);
  // still a sign paper afterwards
  assert.equal(isSignPaper({ status: POD_STATUS.WITH_DRIVER, sortFile: POD_SORT_FILE.SHIP_TO }), true);
});

test("not received · shop closed → resend in the resend file; remark trimmed", () => {
  const t = applyPress(ack(), "delivery", { result: "not_received", reason: "shop_closed", remark: "  shutter down " }, OPEN);
  assert.equal(t.toStatus, POD_STATUS.RESEND);
  assert.equal(t.set.sortFile, POD_SORT_FILE.RESEND);
  assert.equal(t.set.reason, "shop_closed");
  assert.equal(t.set.remark, "shutter down");
  assert.equal(t.closeRide, false); // delivery: no ride to close
});

test("not received · other reason on a live ride → resend, ride closed", () => {
  const a = ack({ status: POD_STATUS.RESEND, reason: "shop_closed", sortFile: POD_SORT_FILE.RESEND });
  const t = applyPress(a, "ride", { result: "not_received", reason: "bill_with_dealer" }, { open: true, rideLive: true });
  assert.equal(t.toStatus, POD_STATUS.RESEND);
  assert.equal(t.closeRide, true);
  assert.equal(t.noop, false); // an open ride is always a real check
});

test("blank remark → null", () => {
  const t = applyPress(ack(), "delivery", { result: "not_received", reason: "other", remark: "   " }, OPEN);
  assert.equal(t.set.remark, null);
});

// ── ack-only rides · Received ───────────────────────────────────────────────
test("sign ride received → final status, billToSigned stamped, ride closed", () => {
  const a = ack({ needsBillToSign: true, status: POD_STATUS.BILL_TO_SIGN, sortFile: POD_SORT_FILE.SHIP_TO });
  const t = applyPress(a, "ride", RECEIVED, { open: true, rideLive: true });
  assert.equal(t.toStatus, POD_STATUS.DONE);
  assert.equal(t.stampBillToSigned, true);
  assert.equal(t.closeRide, true);
  assert.equal(t.set.sortFile, null);
  assert.equal(t.event, POD_EVENT.BILL_TO_SIGNED);
});

test("sign ride received, case 3 → send_pdf (the bill-to sign does not finish it)", () => {
  const a = ack({ caseType: POD_CASE.XD_OUR_TEMPO, needsBillToSign: true, status: POD_STATUS.BILL_TO_SIGN, sortFile: POD_SORT_FILE.SHIP_TO });
  assert.equal(applyPress(a, "ride", RECEIVED, { open: true, rideLive: true }).toStatus, POD_STATUS.SEND_PDF);
});

test("resend ride received → final even when ship-to ≠ bill-to (the bill-to signed it)", () => {
  const a = ack({ needsBillToSign: true, status: POD_STATUS.RESEND, reason: "shop_closed", sortFile: POD_SORT_FILE.RESEND });
  const t = applyPress(a, "ride", RECEIVED, { open: true, rideLive: true });
  assert.equal(t.toStatus, POD_STATUS.DONE);
  assert.equal(t.stampBillToSigned, false);
  assert.equal(t.event, POD_EVENT.RECEIVED);
  assert.equal(t.set.reason, null);
});

// ── edits ───────────────────────────────────────────────────────────────────
test("edit after done: same answer → noop", () => {
  const t = applyPress(ack({ status: POD_STATUS.DONE }), "delivery", RECEIVED, { open: false });
  assert.equal(t.noop, true);
});

test("edit after done: received → shop closed is logged as 'edited' and clears done", () => {
  const t = applyPress(ack({ status: POD_STATUS.DONE }), "delivery", { result: "not_received", reason: "shop_closed" }, { open: false });
  assert.equal(t.noop, false);
  assert.equal(t.toStatus, POD_STATUS.RESEND);
  assert.equal(t.event, POD_EVENT.EDITED);
  assert.equal(t.clearDone, true);
  assert.equal(t.stampDone, false);
});

test("edit: resend → received on the delivery trip → done again, stamps done", () => {
  const a = ack({ status: POD_STATUS.RESEND, reason: "shop_closed", sortFile: POD_SORT_FILE.RESEND });
  const t = applyPress(a, "delivery", RECEIVED, { open: false });
  assert.equal(t.toStatus, POD_STATUS.DONE);
  assert.equal(t.stampDone, true);
  assert.equal(t.event, POD_EVENT.EDITED);
});

test("edit of a CLOSED ride to with driver → reopen", () => {
  const t = applyPress(ack({ status: POD_STATUS.DONE }), "ride", { result: "not_received", reason: "with_driver" }, { open: false, rideLive: false });
  assert.equal(t.reopenRide, true);
  assert.equal(t.closeRide, false);
  assert.equal(t.event, POD_EVENT.EDITED);
});

test("edit of a closed ride to received → no ride write", () => {
  const a = ack({ status: POD_STATUS.RESEND, reason: "shop_closed", sortFile: POD_SORT_FILE.RESEND });
  const t = applyPress(a, "ride", RECEIVED, { open: false, rideLive: false });
  assert.equal(t.closeRide, false);
  assert.equal(t.reopenRide, false);
  assert.equal(t.toStatus, POD_STATUS.DONE);
});

// ── open / edit detection ───────────────────────────────────────────────────
test("isOpenForCheck", () => {
  assert.equal(isOpenForCheck({ status: POD_STATUS.TO_CHECK }, "delivery", { hasLiveRide: false }), true);
  assert.equal(isOpenForCheck({ status: POD_STATUS.WITH_DRIVER }, "delivery", { hasLiveRide: false }), true);
  // with the driver of a LATER ride: not this trip's to check
  assert.equal(isOpenForCheck({ status: POD_STATUS.WITH_DRIVER }, "delivery", { hasLiveRide: true }), false);
  assert.equal(isOpenForCheck({ status: POD_STATUS.DONE }, "delivery", { hasLiveRide: false }), false);
  assert.equal(isOpenForCheck({ status: POD_STATUS.RESEND }, "ride", { hasLiveRide: true, rideLive: true }), true);
  assert.equal(isOpenForCheck({ status: POD_STATUS.DONE }, "ride", { hasLiveRide: false, rideLive: false }), false);
});

// ── classify ────────────────────────────────────────────────────────────────
test("groupTypeFor: customer override wins, else area; unknown → null", () => {
  assert.equal(groupTypeFor("IGT", "Local"), "IGT");
  assert.equal(groupTypeFor(null, "Upcountry"), "Upcountry");
  assert.equal(groupTypeFor(null, null), null);
  assert.equal(groupTypeFor(null, "Something"), null);
});

test("caseTypeFor: other depot first, then Cross/IGT, else local", () => {
  assert.equal(caseTypeFor({ isObdImport: true, warehouse: "IN12", groupType: "Cross" }), POD_CASE.OTHER_DEPOT);
  assert.equal(caseTypeFor({ isObdImport: true, warehouse: "IN53", groupType: "Local" }), POD_CASE.LOCAL_DRIVER);
  assert.equal(caseTypeFor({ isObdImport: false, warehouse: "IN12", groupType: "Local" }), POD_CASE.LOCAL_DRIVER);
  assert.equal(caseTypeFor({ isObdImport: false, warehouse: "IN53", groupType: "IGT" }), POD_CASE.XD_OUR_TEMPO);
  assert.equal(caseTypeFor({ isObdImport: false, warehouse: "IN53", groupType: "Cross" }), POD_CASE.XD_OUR_TEMPO);
  assert.equal(caseTypeFor({ isObdImport: false, warehouse: null, groupType: null }), POD_CASE.LOCAL_DRIVER);
  assert.equal(isOtherDepotBill({ isObdImport: true, warehouse: "  " }), false);
});

test("needsBillToSign: by row id, then by any shared code; never a name", () => {
  // same row
  assert.equal(needsBillToSignFor({ billTo: { id: 5, codes: ["81000001"] }, shipTo: { id: 5, codes: [] }, shipToTyped: false }), false);
  // different rows, no shared code
  assert.equal(needsBillToSignFor({ billTo: { id: 5, codes: ["81000001"] }, shipTo: { id: 6, codes: ["81000002"] }, shipToTyped: false }), true);
  // old code on one side, new on the other, joined by the master row's saturn code
  assert.equal(
    needsBillToSignFor({ billTo: { id: 5, codes: ["768119", "81000001", "768119"] }, shipTo: { id: null, codes: ["768119"] }, shipToTyped: false }),
    false,
  );
  // neither resolved, codes differ
  assert.equal(needsBillToSignFor({ billTo: { id: null, codes: ["A"] }, shipTo: { id: null, codes: ["B"] }, shipToTyped: false }), true);
  // a side with no code at all → no evidence
  assert.equal(needsBillToSignFor({ billTo: { id: null, codes: [] }, shipTo: { id: null, codes: ["B"] }, shipToTyped: false }), false);
  // typed site → always
  assert.equal(needsBillToSignFor({ billTo: { id: 5, codes: ["A"] }, shipTo: { id: 5, codes: ["A"] }, shipToTyped: true }), true);
});

// ── step 4: the Cross / IGT tab lists ───────────────────────────────────────
const T = POD_CASE.XD_TRANSPORTER;
const H = POD_CASE.HAND_OR_NO_TRIP;

test("list: no row · Received → create at done, events created + received", () => {
  for (const section of ["transporter", "hand"] as const) {
    const t = applyListPress(section, null, "received");
    assert.equal(t.invalid, false);
    assert.equal(t.noop, false);
    assert.equal(t.create, true);
    assert.equal(t.toStatus, POD_STATUS.DONE);
    assert.equal(t.stampDone, true);
    assert.deepEqual(t.events, [POD_EVENT.CREATED, POD_EVENT.RECEIVED]);
  }
});

test("list: no row · Pending → nothing written", () => {
  const t = applyListPress("transporter", null, "pending");
  assert.equal(t.noop, true);
  assert.equal(t.create, false);
  assert.deepEqual(t.events, []);
});

test("list: done · Pending → get_courier, done cleared, edited", () => {
  const t = applyListPress("hand", { status: POD_STATUS.DONE, caseType: H }, "pending");
  assert.equal(t.toStatus, POD_STATUS.GET_COURIER);
  assert.equal(t.clearDone, true);
  assert.equal(t.stampDone, false);
  assert.deepEqual(t.events, [POD_EVENT.EDITED]);
});

test("list: get_courier · Received → done, edited", () => {
  const t = applyListPress("transporter", { status: POD_STATUS.GET_COURIER, caseType: T }, "received");
  assert.equal(t.toStatus, POD_STATUS.DONE);
  assert.equal(t.stampDone, true);
  assert.deepEqual(t.events, [POD_EVENT.EDITED]);
});

test("list: same answer → noop", () => {
  assert.equal(applyListPress("transporter", { status: POD_STATUS.DONE, caseType: T }, "received").noop, true);
  assert.equal(applyListPress("transporter", { status: POD_STATUS.GET_COURIER, caseType: T }, "pending").noop, true);
  assert.equal(applyListPress("send", { status: POD_STATUS.SEND_PDF, caseType: POD_CASE.XD_OUR_TEMPO }, "pending").noop, true);
  assert.equal(applyListPress("send", { status: POD_STATUS.DONE, caseType: POD_CASE.OTHER_DEPOT }, "received").noop, true);
});

test("list: a row of another case is refused", () => {
  assert.equal(applyListPress("transporter", { status: POD_STATUS.DONE, caseType: H }, "pending").invalid, true);
  assert.equal(applyListPress("hand", { status: POD_STATUS.DONE, caseType: POD_CASE.LOCAL_DRIVER }, "pending").invalid, true);
  assert.equal(applyListPress("send", { status: POD_STATUS.DONE, caseType: POD_CASE.LOCAL_DRIVER }, "pending").invalid, true);
  assert.equal(applyListPress("send", null, "received").invalid, true);
});

test("list: transporter row at a step-3 status is refused", () => {
  assert.equal(applyListPress("transporter", { status: POD_STATUS.TO_CHECK, caseType: T }, "received").invalid, true);
});

test("send: Sent → done + courierSentAt, courier_sent", () => {
  for (const [caseType, status] of [
    [POD_CASE.XD_OUR_TEMPO, POD_STATUS.SEND_PDF],
    [POD_CASE.OTHER_DEPOT, POD_STATUS.SEND_COURIER],
  ] as const) {
    const t = applyListPress("send", { status, caseType }, "received");
    assert.equal(t.toStatus, POD_STATUS.DONE);
    assert.equal(t.stampSent, true);
    assert.equal(t.stampDone, true);
    assert.deepEqual(t.events, [POD_EVENT.COURIER_SENT]);
  }
});

test("send: done · Pending → back to the case's send status, sent + done cleared", () => {
  const a = applyListPress("send", { status: POD_STATUS.DONE, caseType: POD_CASE.XD_OUR_TEMPO }, "pending");
  assert.equal(a.toStatus, POD_STATUS.SEND_PDF);
  assert.equal(a.clearSent, true);
  assert.equal(a.clearDone, true);
  assert.deepEqual(a.events, [POD_EVENT.EDITED]);
  assert.equal(applyListPress("send", { status: POD_STATUS.DONE, caseType: POD_CASE.OTHER_DEPOT }, "pending").toStatus, POD_STATUS.SEND_COURIER);
});

test("send: a row still at bill_to_sign is not on the list", () => {
  assert.equal(applyListPress("send", { status: POD_STATUS.BILL_TO_SIGN, caseType: POD_CASE.XD_OUR_TEMPO }, "received").invalid, true);
});

test("listAnswerOf", () => {
  assert.equal(listAnswerOf(POD_STATUS.DONE), "received");
  assert.equal(listAnswerOf(POD_STATUS.GET_COURIER), "pending");
  assert.equal(listAnswerOf(null), "pending");
});
