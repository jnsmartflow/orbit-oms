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
// FINAL by case: local_driver / hand_or_no_trip / xd_transporter → done ·
//                xd_our_tempo → send_pdf · other_depot → send_courier.
//                (xd_transporter was a get_pdf placeholder in step 3; step 4
//                made Received = done for it — no live path ever used the old one.)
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

// ══ THE CROSS / IGT TAB LISTS (step 4, 2026-12-11) ═══════════════════════════
// One press on a plain list: Received (Sent) or Pending. No reasons.
//
//   transporter / hand  no row    · Received → CREATE the row at 'done'
//                                                (events 'created', 'received')
//                       no row    · Pending  → nothing (Pending is the default)
//                       done      · Pending  → get_courier ("waiting to get
//                                                ack"), doneAt cleared ('edited')
//                       get_courier · Received → done ('edited')
//   send                send_pdf / send_courier · Sent → done + courierSentAt
//                                                ('courier_sent')
//                       done      · Pending  → back to the case's send_* status
//                                                (finalStatusFor), courierSentAt
//                                                and doneAt cleared ('edited')
// The same answer as stored → noop. A row of another case, or a send row at a
// status the list does not hold, is refused (invalid).

export type ListSection = "transporter" | "hand" | "send";
/** "received" = Received on the transporter / hand lists, Sent on the send list. */
export type ListPressResult = "received" | "pending";

export interface ListTransition {
  invalid: boolean;
  noop: boolean;
  /** Make the bill_acks row (no row yet). */
  create: boolean;
  toStatus: PodStatus | null;
  stampDone: boolean;
  clearDone: boolean;
  stampSent: boolean;
  clearSent: boolean;
  events: PodEvent[];
}

/** The caseType a list's row carries. */
export function caseForSection(section: ListSection): PodCase[] {
  if (section === "transporter") return [POD_CASE.XD_TRANSPORTER];
  if (section === "hand") return [POD_CASE.HAND_OR_NO_TRIP];
  return [POD_CASE.XD_OUR_TEMPO, POD_CASE.OTHER_DEPOT];
}

/** How a list shows a stored row. */
export function listAnswerOf(status: PodStatus | null): ListPressResult {
  return status === POD_STATUS.DONE ? "received" : "pending";
}

const LIST_NONE: ListTransition = {
  invalid: false,
  noop: true,
  create: false,
  toStatus: null,
  stampDone: false,
  clearDone: false,
  stampSent: false,
  clearSent: false,
  events: [],
};

export function applyListPress(
  section: ListSection,
  current: { status: PodStatus; caseType: PodCase } | null,
  press: ListPressResult,
): ListTransition {
  if (current !== null && !caseForSection(section).includes(current.caseType)) {
    return { ...LIST_NONE, invalid: true };
  }

  if (section === "send") {
    if (current === null) return { ...LIST_NONE, invalid: true };
    const sendStatus = finalStatusFor(current.caseType);
    const held = current.status === POD_STATUS.DONE || current.status === sendStatus;
    if (!held) return { ...LIST_NONE, invalid: true };
    if (listAnswerOf(current.status) === press) return LIST_NONE;
    if (press === "received") {
      return { ...LIST_NONE, noop: false, toStatus: POD_STATUS.DONE, stampDone: true, stampSent: true, events: [POD_EVENT.COURIER_SENT] };
    }
    return { ...LIST_NONE, noop: false, toStatus: sendStatus, clearDone: true, clearSent: true, events: [POD_EVENT.EDITED] };
  }

  // transporter / hand
  if (current === null) {
    if (press === "pending") return LIST_NONE;
    return {
      ...LIST_NONE,
      noop: false,
      create: true,
      toStatus: POD_STATUS.DONE,
      stampDone: true,
      events: [POD_EVENT.CREATED, POD_EVENT.RECEIVED],
    };
  }
  if (current.status !== POD_STATUS.DONE && current.status !== POD_STATUS.GET_COURIER) {
    return { ...LIST_NONE, invalid: true };
  }
  if (listAnswerOf(current.status) === press) return LIST_NONE;
  if (press === "received") {
    return { ...LIST_NONE, noop: false, toStatus: POD_STATUS.DONE, stampDone: true, events: [POD_EVENT.EDITED] };
  }
  return { ...LIST_NONE, noop: false, toStatus: POD_STATUS.GET_COURIER, clearDone: true, events: [POD_EVENT.EDITED] };
}
