// lib/pod/vocab.ts — POD Tracker's stored vocabularies, in ONE place.
//
// 🔴 EVERY VALUE HERE MIRRORS A LIVE CHECK (Schema v27.84,
// sql/2026-12-09-bill-ack-tracker.sql). A value the CHECK lacks is refused by
// the database; a literal retyped elsewhere silently matches nothing (CORE §3,
// "a status string is not an enum"). Import these — never retype a literal.
// A new value = ALTER the CHECK first, then add it here.
//
// PURE — no Prisma, safe in client components.

/**
 * bill_acks.status — chk_bill_acks_status.
 *
 * WHAT EACH STATUS MEANS, BY caseType (the dashboard reads these — keep them):
 *   local_driver    to_check → (with_driver | resend | bill_to_sign) → done   (step 3, Check bills)
 *   xd_our_tempo    as local_driver, but the last sign lands on send_pdf; the
 *                   Cross / IGT tab's "Send to depot" press → done + courierSentAt
 *   other_depot     as local_driver, but lands on send_courier; "Send to depot"
 *                   → done + courierSentAt
 *   xd_transporter  (bills on an I / C trip, ANY bill-to — step 4 e1) the row is
 *                   born on the first Received press: done = received;
 *                   get_courier = "waiting to get ack" (Received undone). No row
 *                   = pending, never pressed.
 *   hand_or_no_trip (bills with orders.handAt — the dealer collected) same as
 *                   xd_transporter: done = received, get_courier = waiting, no
 *                   row = pending. "No trip" bills are not tracked (step 4 gate d).
 * 🔴 "Sent" stamps courierSentAt for BOTH send cases (step 4, Smart Flow) —
 *    pdfSentAt is unused until the PDF / courier split returns.
 * get_pdf is in the CHECK but written by nothing yet.
 */
export const POD_STATUS = {
  TO_CHECK: "to_check",
  WITH_DRIVER: "with_driver",
  RESEND: "resend",
  BILL_TO_SIGN: "bill_to_sign",
  GET_PDF: "get_pdf",
  GET_COURIER: "get_courier",
  SEND_PDF: "send_pdf",
  SEND_COURIER: "send_courier",
  DONE: "done",
} as const;
export type PodStatus = (typeof POD_STATUS)[keyof typeof POD_STATUS];
export const POD_STATUSES: readonly PodStatus[] = Object.values(POD_STATUS);

export function isPodStatus(v: string): v is PodStatus {
  return (POD_STATUSES as readonly string[]).includes(v);
}

/** bill_acks.reason / bill_ack_events.reason — chk_bill_acks_reason. */
export const POD_REASON = {
  WITH_DRIVER: "with_driver",
  BILL_WITH_DEALER: "bill_with_dealer",
  SHOP_CLOSED: "shop_closed",
  OTHER: "other",
} as const;
export type PodReason = (typeof POD_REASON)[keyof typeof POD_REASON];
export const POD_REASONS: readonly PodReason[] = Object.values(POD_REASON);

export function isPodReason(v: unknown): v is PodReason {
  return typeof v === "string" && (POD_REASONS as readonly string[]).includes(v);
}

/** The words on the phone, in the order the radios show them. */
export const POD_REASON_LABEL: Record<PodReason, string> = {
  with_driver: "With driver",
  bill_with_dealer: "Bill with dealer",
  shop_closed: "Shop closed",
  other: "Other",
};

/** bill_acks.caseType — chk_bill_acks_case_type. */
export const POD_CASE = {
  LOCAL_DRIVER: "local_driver",
  XD_TRANSPORTER: "xd_transporter",
  XD_OUR_TEMPO: "xd_our_tempo",
  OTHER_DEPOT: "other_depot",
  HAND_OR_NO_TRIP: "hand_or_no_trip",
} as const;
export type PodCase = (typeof POD_CASE)[keyof typeof POD_CASE];

/** bill_ack_events.action — chk_bill_ack_events_action. */
export const POD_EVENT = {
  CREATED: "created",
  RECEIVED: "received",
  NOT_RECEIVED: "not_received",
  GIVEN_TO_DRIVER: "given_to_driver",
  BILL_TO_SIGNED: "bill_to_signed",
  PDF_RECEIVED: "pdf_received",
  PDF_SENT: "pdf_sent",
  COURIER_SENT: "courier_sent",
  COURIER_RECEIVED: "courier_received",
  SORTED: "sorted",
  RIDE_ADDED: "ride_added",
  RIDE_REMOVED: "ride_removed",
  EDITED: "edited",
} as const;
export type PodEvent = (typeof POD_EVENT)[keyof typeof POD_EVENT];

/** The events that mean "a paper was checked" — Done tab stamps and the 7-day window. */
export const POD_CHECK_EVENTS: readonly PodEvent[] = [
  POD_EVENT.RECEIVED,
  POD_EVENT.NOT_RECEIVED,
  POD_EVENT.BILL_TO_SIGNED,
  POD_EVENT.EDITED,
];

/** bill_acks.sortFile — chk_bill_acks_sort_file. */
export const POD_SORT_FILE = {
  SHIP_TO: "ship_to_file",
  RESEND: "resend_file",
} as const;
export type PodSortFile = (typeof POD_SORT_FILE)[keyof typeof POD_SORT_FILE];

/**
 * trip_ack_items.removedReason — chk_trip_ack_items_removed_reason.
 * Rides are MADE only by lib/pod/rides.ts (step 5: the bills route, with
 * pod.tripAutoAdd on). checked = closed by a phone press on that trip
 * (lib/pod/check.ts) · bill_to_left_trip / trip_cancelled = lib/pod/rides.ts
 * (always on) · manual = no writer yet.
 */
export const POD_RIDE_CLOSE = {
  CHECKED: "checked",
  TRIP_CANCELLED: "trip_cancelled",
  BILL_TO_LEFT_TRIP: "bill_to_left_trip",
  MANUAL: "manual",
} as const;
export type PodRideClose = (typeof POD_RIDE_CLOSE)[keyof typeof POD_RIDE_CLOSE];

/** bill_acks.groupType — chk_bill_acks_group_type (the live delivery_type_master names). */
export const POD_GROUP_TYPES = ["Local", "Upcountry", "IGT", "Cross"] as const;
export type PodGroupType = (typeof POD_GROUP_TYPES)[number];

/** The SAP shipping point of this depot (lib/sap-parser/types.ts DEPOT_SHIPPING_POINT). */
export const POD_HOME_WAREHOUSE = "IN53";

/** The trip letters this step handles: our own Local / Upcountry trucks. */
export const POD_OUR_TRIP_TYPES = ["L", "U"] as const;

/** Transporter trips (IGT / Cross): every bill on one is an xd_transporter paper. */
export const POD_TRANSPORTER_TRIP_TYPES = ["I", "C"] as const;

/** A Received / Sent item stays on the Cross / IGT tab lists this long. */
export const POD_LIST_KEEP_MS = 24 * 60 * 60 * 1000;

/** app_settings keys (sql/2026-12-10-pod-settings.sql). */
export const POD_SETTING_START_FROM = "pod.startFrom";
export const POD_SETTING_TRIP_AUTO_ADD = "pod.tripAutoAdd";

/** Longest remark kept. */
export const POD_REMARK_MAX = 300;
