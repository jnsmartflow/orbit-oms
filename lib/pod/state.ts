// lib/pod/state.ts — THE POD Tracker state machine for one Check-bills press.
//
// PURE: no Prisma, no clock. lib/pod/check.ts loads the row, asks this what
// the press means, then writes it (ack row first, event second). Tested in
// lib/pod/state.test.ts (npx tsx --test lib/pod/state.test.ts).
//
// A paper is checked in one of two ways:
//   delivery — on its OWN delivery trip (bill_acks.deliveryTripId)
//   ride     — as an ack-only paper riding a LATER trip (trip_ack_items)
//
// THE RULES (owner, step 3, 2026-12-10):
//   delivery · Received · ship-to ≠ bill-to → bill_to_sign, sortFile ship_to_file
//   delivery · Received · same party        → the case's FINAL status
//   ride     · Received                     → the FINAL status (the last sign is in);
//                                             billToSigned stamped on a sign ride;
//                                             the ride closes ('checked')
//   Not received · with_driver              → with_driver (a ride stays live;
//                                             the trip stays in From Driver)
//   Not received · any other reason         → resend, sortFile resend_file;
//                                             a live ride closes ('checked')
// FINAL by case: local_driver / hand_or_no_trip → done · xd_our_tempo → send_pdf
//                · other_depot → send_courier · xd_transporter → get_pdf (step 6).
//
// An EDIT = answering a paper that was already answered (not open on this
// trip). Its event action is 'edited' (decision 6: every edit after Done is
// logged). Leaving 'done' clears doneAt / doneById.

import {
  POD_CASE,
  POD_EVENT,
  POD_REASON,
  POD_SORT_FILE,
  POD_STATUS,
  type PodCase,
  type PodEvent,
  type PodReason,
  type PodSortFile,
  type PodStatus,
} from "./vocab";

export type CheckKind = "delivery" | "ride";

export type Press =
  | { result: "received" }
  | { result: "not_received"; reason: PodReason; remark?: string | null };

/** The ack row as the machine needs it. */
export interface AckState {
  status: PodStatus;
  caseType: PodCase;
  needsBillToSign: boolean;
  reason: PodReason | null;
  remark: string | null;
  sortFile: PodSortFile | null;
}

/** What a press does. `null` fields in `set` are written as NULL. */
export interface Transition {
  /** Nothing would change — write nothing, log nothing. */
  noop: boolean;
  toStatus: PodStatus;
  set: {
    status: PodStatus;
    reason: PodReason | null;
    remark: string | null;
    /** undefined = leave as stored. */
    sortFile?: PodSortFile | null;
  };
  stampChecked: boolean;
  stampBillToSigned: boolean;
  stampDone: boolean;
  clearDone: boolean;
  /** ride only: close the ride with removedReason 'checked'. */
  closeRide: boolean;
  /** ride only: a with_driver answer on a CLOSED ride must reopen it (D8). */
  reopenRide: boolean;
  event: PodEvent;
}

/** The status a paper reaches once its last sign is in, by case. */
export function finalStatusFor(caseType: PodCase): PodStatus {
  switch (caseType) {
    case POD_CASE.XD_OUR_TEMPO:
      return POD_STATUS.SEND_PDF;
    case POD_CASE.OTHER_DEPOT:
      return POD_STATUS.SEND_COURIER;
    case POD_CASE.XD_TRANSPORTER:
      return POD_STATUS.GET_PDF;
    default:
      return POD_STATUS.DONE;
  }
}

/** Is this paper waiting for the bill-to dealer's sign (a "Dealer sign" ride)? */
export function isSignPaper(a: Pick<AckState, "status" | "sortFile">): boolean {
  return (
    a.sortFile === POD_SORT_FILE.SHIP_TO &&
    (a.status === POD_STATUS.BILL_TO_SIGN || a.status === POD_STATUS.WITH_DRIVER)
  );
}

/**
 * Is the paper still OPEN for the check in hand?
 *   delivery — to_check / with_driver on its own trip, with no live ride
 *              elsewhere (the caller passes hasLiveRide)
 *   ride     — the ride is live (not closed)
 * Anything else is already answered: a press on it is an EDIT.
 */
export function isOpenForCheck(
  a: Pick<AckState, "status">,
  kind: CheckKind,
  ctx: { hasLiveRide: boolean; rideLive?: boolean },
): boolean {
  if (kind === "ride") return ctx.rideLive === true;
  if (ctx.hasLiveRide) return false;
  return a.status === POD_STATUS.TO_CHECK || a.status === POD_STATUS.WITH_DRIVER;
}

function cleanRemark(r: string | null | undefined): string | null {
  const t = r?.trim();
  return t ? t : null;
}

export function applyPress(
  a: AckState,
  kind: CheckKind,
  press: Press,
  ctx: { open: boolean; rideLive?: boolean },
): Transition {
  const isEdit = !ctx.open;
  let toStatus: PodStatus;
  let reason: PodReason | null = null;
  let remark: string | null = null;
  let sortFile: PodSortFile | null | undefined;
  let stampBillToSigned = false;
  let closeRide = false;
  let reopenRide = false;
  let event: PodEvent;

  if (press.result === "received") {
    if (kind === "delivery" && a.needsBillToSign) {
      toStatus = POD_STATUS.BILL_TO_SIGN;
      sortFile = POD_SORT_FILE.SHIP_TO;
      event = POD_EVENT.RECEIVED;
    } else if (kind === "ride") {
      const signRide = isSignPaper(a);
      toStatus = finalStatusFor(a.caseType);
      sortFile = null;
      stampBillToSigned = signRide;
      closeRide = ctx.rideLive === true;
      event = signRide ? POD_EVENT.BILL_TO_SIGNED : POD_EVENT.RECEIVED;
    } else {
      toStatus = finalStatusFor(a.caseType);
      sortFile = null;
      event = POD_EVENT.RECEIVED;
    }
  } else {
    reason = press.reason;
    remark = cleanRemark(press.remark);
    event = POD_EVENT.NOT_RECEIVED;
    if (press.reason === POD_REASON.WITH_DRIVER) {
      toStatus = POD_STATUS.WITH_DRIVER;
      sortFile = undefined; // keep: a sign paper with the driver is still a sign paper
      if (kind === "ride" && ctx.rideLive !== true) reopenRide = true;
    } else {
      toStatus = POD_STATUS.RESEND;
      sortFile = POD_SORT_FILE.RESEND;
      closeRide = kind === "ride" && ctx.rideLive === true;
    }
  }

  const nextSortFile = sortFile === undefined ? a.sortFile : sortFile;
  const unchanged =
    toStatus === a.status && reason === a.reason && remark === a.remark && nextSortFile === a.sortFile;
  // An OPEN paper answered "with driver" again is still a real check of the
  // returned truck (stamp + log) — only an edit that changes nothing is a no-op.
  const noop = isEdit && unchanged && !reopenRide;

  return {
    noop,
    toStatus,
    set: { status: toStatus, reason, remark, sortFile },
    stampChecked: true,
    stampBillToSigned,
    stampDone: toStatus === POD_STATUS.DONE && a.status !== POD_STATUS.DONE,
    clearDone: toStatus !== POD_STATUS.DONE && a.status === POD_STATUS.DONE,
    closeRide,
    reopenRide,
    event: isEdit ? POD_EVENT.EDITED : event,
  };
}
