// lib/pod/types.ts — the shapes app/api/pod/* hands to components/pod/*.
// PURE types — safe in client components. Dates are ISO strings.

import type { PodCase, PodReason, PodSortFile, PodStatus } from "./vocab";

export type PodErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "INVALID"
  | "NOT_FOUND"
  | "NOT_OUR_TRIP"
  | "NOT_STARTED"
  | "BEFORE_START"
  | "NOTHING_TO_GIVE"
  | "NOT_ON_LIST"
  | "CONFLICT";

export interface PodErrorBody {
  error: string;
  code: PodErrorCode;
}

/** our = L / U truck (Check bills) · transporter = I / C · hand = dealer collects. */
export type PodTripKind = "our" | "transporter" | "hand";

/** One trip card, on any of the three tabs. */
export interface PodTripCard {
  tripId: number;
  tripKind: PodTripKind;
  tripNumber: string;
  /** YYYY-MM-DD */
  tripDate: string;
  typeCode: string;
  deliveryTypeName: string;
  routeLabel: string | null;
  driverName: string | null;
  vehicleNo: string | null;
  /** Delivery papers on this trip (invoice rows — one signed copy each). */
  billCount: number;
  /** Ack-only papers riding this trip (live rides). */
  ackCount: number;
  /** From Driver: papers still to check on this trip. */
  toCheckCount: number;
  /** From Driver: papers still with the driver. */
  withDriverCount: number;
  /** Done: stamps. */
  givenAt: string | null;
  givenBy: string | null;
  checkedAt: string | null;
  checkedBy: string | null;
  editCount: number;
}

export interface PodBoard {
  /** pod.startFrom, or null = the tracker has not started. */
  startFrom: string | null;
  toDriver: PodTripCard[];
  fromDriver: PodTripCard[];
  done: PodTripCard[];
}

export type PodPaperKind = "delivery" | "ride";

/** One paper (one invoice row's signed copy). */
export interface PodPaper {
  /** null = a delivery bill not yet given (Open trip preview only). */
  ackId: number | null;
  orderInvoiceId: number;
  kind: PodPaperKind;
  billToName: string;
  /** The bill (invoice) date, ISO, or null. */
  billDate: string | null;
  invoiceNo: string | null;
  obdNumber: string;
  shipToName: string | null;
  needsBillToSign: boolean;
  caseType: PodCase;
  status: PodStatus | null;
  reason: PodReason | null;
  remark: string | null;
  sortFile: PodSortFile | null;
  /** Ride papers going for the bill-to dealer's sign ("Dealer sign"). */
  signPaper: boolean;
  /** Ride papers that are resends: the Nth time it goes out. null otherwise. */
  resendTimes: number | null;
  /** Still to answer on THIS trip (false = already answered; a press is an edit). */
  open: boolean;
  /** A delivery paper now riding a LATER trip: read-only here, answered there. */
  onLaterTrip: boolean;
  /** The answer already stored for this trip, when not open. */
  answered: "received" | "not_received" | null;
}

export interface PodTripDetail {
  trip: PodTripCard;
  /** Delivery papers on this trip (given or not). */
  delivery: PodPaper[];
  /** Ack-only papers riding this trip (live, plus rides closed by a check here). */
  rides: PodPaper[];
  /** Open trip: rides still to pull from the file, by file. */
  pullResend: PodPaper[];
  pullShipTo: PodPaper[];
  /** Something still to hand over (a bill without a paper row, or a ride not given). */
  canGive: boolean;
  /** pod.startFrom allows this trip. */
  started: boolean;
}

export interface PodCheckAnswer {
  ackId: number;
  kind: PodPaperKind;
  result: "received" | "not_received";
  reason?: PodReason;
  remark?: string | null;
}

export interface PodCheckResult {
  saved: number;
  unchanged: number;
  conflicts: Array<{ ackId: number; message: string }>;
  /** Only the papers to keep aside. */
  sortShipTo: PodPaper[];
  sortResend: PodPaper[];
  checkedBy: string;
  checkedAt: string;
}

export interface PodGiveResult {
  created: number;
  ridesGiven: number;
}

// ── Cross / IGT tab (step 4) ───────────────────────────────────────────────

export type PodListSection = "transporter" | "hand" | "send";

export interface PodListItem {
  /** Stable key: `oi<id>` for transporter / hand, `ack<id>` for send. */
  key: string;
  section: PodListSection;
  /** transporter / hand: the invoice row pressed. */
  orderInvoiceId: number;
  ackId: number | null;
  billToName: string;
  billDate: string | null;
  invoiceNo: string | null;
  obdNumber: string;
  tripNumber: string | null;
  /** received = Received (Sent on the send list). */
  answer: "received" | "pending";
}

export interface PodListGroup {
  key: string;
  title: string;
  subtitle: string | null;
  items: PodListItem[];
}

export interface PodCrossBoard {
  startFrom: string | null;
  transporter: PodListGroup[];
  send: PodListGroup[];
  hand: PodListGroup[];
  /** Pending items across the three sections — the tab badge. */
  pendingCount: number;
}

export interface PodListPressBody {
  section: PodListSection;
  /** transporter / hand */
  orderInvoiceId?: number;
  /** send */
  ackId?: number;
  result: "received" | "pending";
}

export interface PodListPressResult {
  item: PodListItem;
  changed: boolean;
}
