-- ============================================================================
-- 2026-12-09 · POD Tracker (Bill Ack Tracker) · Step 2 — schema
--
-- POD Tracker: the back office tracks the signed copy (POD / ack) of every
-- delivered SAP invoice. Phone app /pod (page key pod_tracker), dashboard
-- /pod/desk (page key pod_desk) — both keys are added in a LATER step.
--
-- This file creates:
--   bill_acks        one row per SAP invoice row (order_invoices) whose signed
--                    copy we must get back
--   bill_ack_events  insert-only history: every press, every edit after Done
--   trip_ack_items   an ack paper riding a LATER Floor trip ("ack only" — no
--                    material, never in a trip's totals, never to picking/billing)
-- and widens two existing CHECKs (trip_activity actions, live_changes entity),
-- adds live-feed triggers (topic 'pod') and the switch live.feed.pod = OFF.
--
-- Discovery: docs/prompts/drafts/code-discovery-2026-12-09-bill-ack-tracker.md
--            (§4 data model, §5 risks). Decisions by Smart Flow, 2026-12-09.
--
-- ── HOW TO RUN ──────────────────────────────────────────────────────────────
--   Supabase SQL Editor, AS ONE PASTE. No BEGIN/COMMIT (CORE §3). The editor
--   sends the whole paste as one query = one implicit transaction: if ANY
--   statement fails (including the STEP 0 guards), everything rolls back and
--   the database is exactly as before.
--   🔴 RUN BEFORE ANY CODE THAT WRITES THESE TABLES DEPLOYS — the trip activity
--   writer (lib/trips/activity.ts writeActivity) and the live-feed triggers
--   both SWALLOW their failures, so code first = silently lost history.
--   The editor shows only the LAST result: the proof at the foot (STEP 6).
--
--   NOT RE-RUNNABLE AS-IS: the CREATE TABLEs (no IF NOT EXISTS, on purpose)
--   fail on a second run, which rolls the whole paste back. Harmless.
--
-- ── WHAT THIS FILE DOES NOT DO ──────────────────────────────────────────────
--   · No back-fill (decision 5). Every table starts EMPTY; no row is created
--     for any bill that existed before go-live.
--   · Touches NO column of orders, order_invoices, order_status_logs,
--     trip_drops, area_master or delivery_point_master. Only FKs point at them.
--   · No DELETE, no UPDATE of existing rows. The only row written is ONE new
--     app_settings row (live.feed.pod, OFF).
--   · No page keys (a later step). No GRANT / RLS (the trips DDL issued none).
--
-- Conventions: camelCase quoted columns (no @map). Timestamps timestamptz(6)
-- (= Prisma @db.Timestamptz(6)). id serial like trips / trip_redeliveries.
-- FK and unique names = Prisma's default names ("<table>_<column>_fkey" /
-- "_key"), so schema.prisma needs no `map:` for them. Partial indexes and
-- CHECKs are invisible to Prisma — recorded as comments in schema.prisma.
-- ============================================================================


-- ============================================================================
-- STEP 0 — GUARDS. Refuse (and roll back the whole paste) unless the two
-- CHECKs this file widens still read EXACTLY as they did on the read-only
-- SELECT of 2026-12-10. If either moved, re-read it and rewrite STEP 4 / 5a.
-- ============================================================================

DO $$
DECLARE
  v_act text;
  v_ent text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_act
    FROM pg_constraint c
   WHERE c.conrelid = 'trip_activity'::regclass AND c.conname = 'chk_trip_activity_action';
  IF v_act IS DISTINCT FROM
     'CHECK ((action = ANY (ARRAY[''created''::text, ''bills_added''::text, ''bills_removed''::text, ''vehicle_changed''::text, ''details_changed''::text, ''cancelled''::text, ''renamed''::text, ''shown''::text, ''taken_back''::text, ''sent_to_billing''::text, ''taken_back_from_billing''::text, ''invoices_copied''::text, ''released''::text, ''dispatched''::text, ''redelivery_added''::text, ''redelivery_removed''::text, ''bills_copied''::text, ''billing_done''::text, ''ship_to_changed''::text, ''stops_refreshed''::text])))'
  THEN
    RAISE EXCEPTION 'POD guard: chk_trip_activity_action is not the 20-value text read on 2026-12-10. Live: %', v_act;
  END IF;

  SELECT pg_get_constraintdef(c.oid) INTO v_ent
    FROM pg_constraint c
   WHERE c.conrelid = 'live_changes'::regclass AND c.conname = 'chk_live_changes_entity';
  IF v_ent IS DISTINCT FROM
     'CHECK ((entity = ANY (ARRAY[''order''::text, ''trip''::text, ''config''::text, ''mail_order''::text, ''so_tag''::text])))'
  THEN
    RAISE EXCEPTION 'POD guard: chk_live_changes_entity is not the 5-value text read on 2026-12-10. Live: %', v_ent;
  END IF;

  IF EXISTS (SELECT 1 FROM app_settings WHERE "settingKey" = 'live.feed.pod') THEN
    RAISE EXCEPTION 'POD guard: app_settings already has live.feed.pod — this file has run before?';
  END IF;
END
$$;


-- ============================================================================
-- STEP 1 — bill_acks: one row per SAP invoice row that needs a signed copy back
--
-- Keyed on order_invoices (UNIQUE), like trip_redeliveries / trip_bill_copies
-- since v27.74: a split OBD has one ack per invoice row.
--
-- PARTIES — snapshots taken when the row is created, never re-read:
--   billTo*   = import_raw_summary."billToCustomerId" (latest row per OBD),
--               resolved customerCode → saturnCustomerCode → customer_dedupe_map
--               (decision 1). NEVER orders."customerId" (that is the SHIP-TO).
--               billToCustomerId is the master row it resolved to (NULL = not
--               found in master; the code is still kept).
--   shipTo*   = the EFFECTIVE ship-to of the row (lib/ship-to/effective.ts).
--   needsBillToSign = ship-to code differs from bill-to code ("Bill-to sign").
--   groupType = the BILL-TO's type, COALESCE(dispatchDeliveryTypeId,
--               area.deliveryTypeId), as its delivery_type_master name
--               (decision 2). Snapshot, so a later master edit moves no history.
--
-- caseType (decisions 3, 4):
--   local_driver     Local / Upcountry bill-to → case 1
--   xd_transporter   Cross / IGT bill-to on an I or C trip → case 2
--   xd_our_tempo     Cross / IGT bill-to on an L or U trip → case 3
--   other_depot      orders.isObdImport AND warehouse <> 'IN53', our L/U trip → case 4
--   hand_or_no_trip  hand bill (dealer collects) or no trip; screen designed later
--
-- status — the STORED vocabulary. The dashboard words are a mapping over it:
--   to_check      phone has not pressed yet (cases 1 / 3 / 4 / hand)   — phone "To check"
--   with_driver   not received, reason with_driver; trip stays open    — "With driver"
--   resend        not received, other reason; rides the bill-to's next
--                 trip as an ack-only paper (trip_ack_items)            — "Resend"
--   bill_to_sign  ship-to signed, paper must ride to the bill-to dealer — "Bill-to sign"
--   get_pdf       case 2: chasing the PDF                               — "Get ack"
--   get_courier   case 2: PDF in, chasing the courier copy              — "Get ack"
--   send_pdf      case 3: checked, PDF to send                          — "Send ack"
--   send_courier  case 3 after PDF / case 4 after check: courier the
--                 original                                              — "Send ack"
--   done          closed: received (case 1), courier copy in (case 2),
--                 courier sent (cases 3 / 4)                            — "Done"
--
-- Stamps: each …At / …ById pair → users, ON DELETE SET NULL like the trips
-- stamps. createdById NULL = created automatically.
--
-- reach* (decision 7) and depot* (decision 8): nullable slots, nothing reads
-- them yet. reachType deliberately has NO CHECK yet.
-- ============================================================================

CREATE TABLE bill_acks (
  id                  serial         PRIMARY KEY,
  "orderInvoiceId"    integer        NOT NULL,
  "orderId"           integer        NOT NULL,
  -- bill snapshots
  "obdNumber"         text           NOT NULL,
  "invoiceNo"         text           NULL,
  "invoiceDate"       timestamptz(6) NULL,
  "soNumber"          text           NULL,
  -- parties (snapshots)
  "billToCode"        text           NULL,
  "billToName"        text           NULL,
  "billToCustomerId"  integer        NULL,
  "shipToCode"        text           NULL,
  "shipToName"        text           NULL,
  "needsBillToSign"   boolean        NOT NULL DEFAULT false,
  -- classification (snapshots)
  "caseType"          text           NOT NULL,
  "groupType"         text           NULL,       -- NULL = bill-to not found in master
  "deliveryTripId"    integer        NULL,       -- the Floor trip that took the goods; NULL = hand / no trip
  -- case 3 / 4 depot (decision 8) — case 4 fills depotCode from orders.warehouse
  "depotCode"         text           NULL,
  "depotName"         text           NULL,
  -- whom to reach, cases 2 / 3 (decision 7) — undecided, no CHECK yet
  "reachType"         text           NULL,
  "reachName"         text           NULL,
  "reachContact"      text           NULL,
  -- state
  status              text           NOT NULL,
  reason              text           NULL,
  remark              text           NULL,
  "sortFile"          text           NULL,       -- ship_to_file | resend_file
  -- stamps
  "checkedAt"         timestamptz(6) NULL,       -- the Received / Not received press
  "checkedById"       integer        NULL,
  "billToSignedAt"    timestamptz(6) NULL,
  "billToSignedById"  integer        NULL,
  "pdfReceivedAt"     timestamptz(6) NULL,       -- case 2
  "pdfReceivedById"   integer        NULL,
  "pdfSentAt"         timestamptz(6) NULL,       -- case 3
  "pdfSentById"       integer        NULL,
  "courierSentAt"     timestamptz(6) NULL,       -- cases 3 / 4
  "courierSentById"   integer        NULL,
  "doneAt"            timestamptz(6) NULL,       -- set when status becomes 'done'
  "doneById"          integer        NULL,
  "sortedAt"          timestamptz(6) NULL,
  "sortedById"        integer        NULL,
  "createdAt"         timestamptz(6) NOT NULL DEFAULT now(),
  "createdById"       integer        NULL,       -- NULL = created automatically
  "updatedAt"         timestamptz(6) NOT NULL DEFAULT now()   -- @updatedAt in Prisma; no trigger
);

-- Identity. RESTRICT: an invoice row / bill with an ack must never vanish under it.
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_orderInvoiceId_fkey"
  FOREIGN KEY ("orderInvoiceId") REFERENCES order_invoices(id) ON DELETE RESTRICT;
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES orders(id) ON DELETE RESTRICT;
-- Snapshot pointer to the bill-to master row. SET NULL: the code + name stay.
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_billToCustomerId_fkey"
  FOREIGN KEY ("billToCustomerId") REFERENCES delivery_point_master(id) ON DELETE SET NULL;
-- RESTRICT, like trip_redeliveries: trips are cancelled, never deleted.
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_deliveryTripId_fkey"
  FOREIGN KEY ("deliveryTripId") REFERENCES trips(id) ON DELETE RESTRICT;
-- Eight FKs to users — every one is a NAMED relation on both sides in Prisma (CORE §7.3).
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_checkedById_fkey"
  FOREIGN KEY ("checkedById")      REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_billToSignedById_fkey"
  FOREIGN KEY ("billToSignedById") REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_pdfReceivedById_fkey"
  FOREIGN KEY ("pdfReceivedById")  REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_pdfSentById_fkey"
  FOREIGN KEY ("pdfSentById")      REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_courierSentById_fkey"
  FOREIGN KEY ("courierSentById")  REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_doneById_fkey"
  FOREIGN KEY ("doneById")         REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_sortedById_fkey"
  FOREIGN KEY ("sortedById")       REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_createdById_fkey"
  FOREIGN KEY ("createdById")      REFERENCES users(id) ON DELETE SET NULL;

-- One ack per invoice row.
ALTER TABLE bill_acks ADD CONSTRAINT "bill_acks_orderInvoiceId_key" UNIQUE ("orderInvoiceId");

-- Value fences. A new value = ALTER the CHECK first, then the vocabulary constant in code.
ALTER TABLE bill_acks ADD CONSTRAINT chk_bill_acks_case_type CHECK (
  "caseType" IN ('local_driver', 'xd_transporter', 'xd_our_tempo', 'other_depot', 'hand_or_no_trip')
);
ALTER TABLE bill_acks ADD CONSTRAINT chk_bill_acks_status CHECK (
  status IN ('to_check', 'with_driver', 'resend', 'bill_to_sign',
             'get_pdf', 'get_courier', 'send_pdf', 'send_courier', 'done')
);
ALTER TABLE bill_acks ADD CONSTRAINT chk_bill_acks_reason CHECK (
  reason IS NULL OR reason IN ('with_driver', 'bill_with_dealer', 'shop_closed', 'other')
);
-- The four live delivery_type_master names (ids 1, 2, 5, 6), read 2026-12-10.
ALTER TABLE bill_acks ADD CONSTRAINT chk_bill_acks_group_type CHECK (
  "groupType" IS NULL OR "groupType" IN ('Local', 'Upcountry', 'IGT', 'Cross')
);
ALTER TABLE bill_acks ADD CONSTRAINT chk_bill_acks_sort_file CHECK (
  "sortFile" IS NULL OR "sortFile" IN ('ship_to_file', 'resend_file')
);
-- A done row always says when. One-directional on purpose: an edit after Done
-- that reopens the row may leave the old doneAt as a trace; the event log has the rest.
ALTER TABLE bill_acks ADD CONSTRAINT chk_bill_acks_done_complete CHECK (
  status <> 'done' OR "doneAt" IS NOT NULL
);

-- Hot reads. "Open" = status <> 'done'.
CREATE INDEX bill_acks_open_status_idx  ON bill_acks (status)       WHERE status <> 'done';  -- dashboard / phone tabs
CREATE INDEX bill_acks_open_bill_to_idx ON bill_acks ("billToCode") WHERE status <> 'done';  -- the auto-attach hook
CREATE INDEX "bill_acks_deliveryTripId_idx" ON bill_acks ("deliveryTripId");                -- per-trip view / "trip stays open"
CREATE INDEX "bill_acks_orderId_idx"        ON bill_acks ("orderId");                       -- from a bill

COMMENT ON TABLE bill_acks IS
  'POD Tracker: one row per SAP invoice row (order_invoices) whose signed copy (POD / ack) must come back. Bill-to from import_raw_summary, never orders.customerId. Never writes orders / order_invoices / order_status_logs. No back-fill: rows exist only from go-live.';


-- ============================================================================
-- STEP 2 — bill_ack_events: the INSERT-ONLY history
--
-- One row per press per ack, and one per edit after Done (decision 6). Read by
-- the timeline and the Excel history. Never updated, never deleted (like
-- order_status_logs). fromStatus / toStatus carry NO CHECK on purpose: history
-- must survive a later rename of a status value. action IS fenced.
--   tripId  = the trip the press concerns (delivery trip or the ride), if any.
--   actorId = NULL for automatic rows (auto-create, auto-attach to a trip).
-- ============================================================================

CREATE TABLE bill_ack_events (
  id            serial         PRIMARY KEY,
  "ackId"       integer        NOT NULL,
  action        text           NOT NULL,
  "fromStatus"  text           NULL,       -- NULL on 'created'
  "toStatus"    text           NOT NULL,   -- the status AFTER this event (unchanged for ride / sort rows)
  reason        text           NULL,
  remark        text           NULL,
  "tripId"      integer        NULL,
  "actorId"     integer        NULL,
  detail        jsonb          NULL,       -- machine facts; shape per action, see the code vocabulary
  "createdAt"   timestamptz(6) NOT NULL DEFAULT now()
);

ALTER TABLE bill_ack_events ADD CONSTRAINT "bill_ack_events_ackId_fkey"
  FOREIGN KEY ("ackId")   REFERENCES bill_acks(id) ON DELETE RESTRICT;
-- Default rule (NO ACTION), like trip_activity's FKs: history never loses its trip or actor.
ALTER TABLE bill_ack_events ADD CONSTRAINT "bill_ack_events_tripId_fkey"
  FOREIGN KEY ("tripId")  REFERENCES trips(id);
ALTER TABLE bill_ack_events ADD CONSTRAINT "bill_ack_events_actorId_fkey"
  FOREIGN KEY ("actorId") REFERENCES users(id);

ALTER TABLE bill_ack_events ADD CONSTRAINT chk_bill_ack_events_action CHECK (
  action IN ('created',
             'received', 'not_received', 'given_to_driver', 'bill_to_signed',
             'pdf_received', 'pdf_sent', 'courier_sent', 'courier_received',
             'sorted', 'ride_added', 'ride_removed', 'edited')
);
ALTER TABLE bill_ack_events ADD CONSTRAINT chk_bill_ack_events_reason CHECK (
  reason IS NULL OR reason IN ('with_driver', 'bill_with_dealer', 'shop_closed', 'other')
);

CREATE INDEX bill_ack_events_ack_idx     ON bill_ack_events ("ackId", "createdAt");  -- the timeline
CREATE INDEX bill_ack_events_created_idx ON bill_ack_events ("createdAt" DESC);      -- the Excel history by date

COMMENT ON TABLE bill_ack_events IS
  'POD Tracker history. INSERT-ONLY: one row per press, and per edit after Done. actorId NULL = automatic.';


-- ============================================================================
-- STEP 3 — trip_ack_items: an ack paper riding a LATER Floor trip
--
-- tripId ONLY — deliberately NO tripDropId (discovery A2 / §5 risk 4): a drop
-- FK would make the paper count as a stop, block deleteTripDropIfEmpty and pull
-- it into every re-delivery-shaped reader. No existing trip reader queries this
-- table, so an ack paper is invisible to counts, litres, isReady, the pick gate,
-- Send to billing and the desk carry — by construction.
--
-- Soft-remove: a ride is never deleted. removedAt closes it, with a reason:
--   checked            the ride ENDED — the phone pressed on the paper after
--                      this trip (received, or not received again → next ride)
--   trip_cancelled     the trip was cancelled; the paper goes back to open
--   bill_to_left_trip  the last bill of that bill-to left the trip
--   manual             taken off by hand
-- One LIVE ride per paper: partial UNIQUE ("ackId") WHERE "removedAt" IS NULL.
-- givenToDriver* is per ride (the back office hands the paper over per trip).
-- ============================================================================

CREATE TABLE trip_ack_items (
  id                  serial         PRIMARY KEY,
  "tripId"            integer        NOT NULL,
  "ackId"             integer        NOT NULL,
  "addedAt"           timestamptz(6) NOT NULL DEFAULT now(),
  "addedById"         integer        NULL,       -- NULL = attached automatically
  "givenToDriverAt"   timestamptz(6) NULL,
  "givenToDriverById" integer        NULL,
  "removedAt"         timestamptz(6) NULL,
  "removedById"       integer        NULL,       -- NULL = removed automatically
  "removedReason"     text           NULL
);

-- RESTRICT both, like trip_redeliveries.
ALTER TABLE trip_ack_items ADD CONSTRAINT "trip_ack_items_tripId_fkey"
  FOREIGN KEY ("tripId") REFERENCES trips(id)     ON DELETE RESTRICT;
ALTER TABLE trip_ack_items ADD CONSTRAINT "trip_ack_items_ackId_fkey"
  FOREIGN KEY ("ackId")  REFERENCES bill_acks(id) ON DELETE RESTRICT;
-- Three FKs to users — NAMED on both sides in Prisma.
ALTER TABLE trip_ack_items ADD CONSTRAINT "trip_ack_items_addedById_fkey"
  FOREIGN KEY ("addedById")         REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE trip_ack_items ADD CONSTRAINT "trip_ack_items_givenToDriverById_fkey"
  FOREIGN KEY ("givenToDriverById") REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE trip_ack_items ADD CONSTRAINT "trip_ack_items_removedById_fkey"
  FOREIGN KEY ("removedById")       REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE trip_ack_items ADD CONSTRAINT chk_trip_ack_items_removed_reason CHECK (
  "removedReason" IS NULL OR "removedReason" IN ('checked', 'trip_cancelled', 'bill_to_left_trip', 'manual')
);
-- Same shape as chk_freight_trip_bills_removed_complete.
ALTER TABLE trip_ack_items ADD CONSTRAINT chk_trip_ack_items_removed_complete CHECK (
  ("removedAt" IS NULL) = ("removedReason" IS NULL)
);

-- One live ride per paper (invisible to Prisma — recorded as a comment there).
CREATE UNIQUE INDEX trip_ack_items_ack_live_key ON trip_ack_items ("ackId") WHERE "removedAt" IS NULL;
CREATE INDEX "trip_ack_items_tripId_idx" ON trip_ack_items ("tripId");   -- the sheet / trip card
CREATE INDEX "trip_ack_items_ackId_idx"  ON trip_ack_items ("ackId");    -- every ride of a paper

COMMENT ON TABLE trip_ack_items IS
  'POD Tracker: an ack-only paper riding a later Floor trip. tripId only, NO trip_drops FK: never a stop, never in totals, never to picking or billing. Soft-removed (removedAt + removedReason); one live ride per paper.';


-- ============================================================================
-- STEP 4 — trip_activity vocabulary 20 → 22: 'ack_items_added', 'ack_items_removed'
--
-- The 20 live values (read 2026-12-10, guarded in STEP 0) are kept in the
-- order of TRIP_ACTIONS (lib/trips/activity.ts). Fence-never-down, as in
-- sql/2026-10-03-trip-redelivery.sql STEP 2: add under a temporary name, drop
-- the old, rename. TypeScript twins go into TRIP_ACTIONS in the build step,
-- AFTER this has run.
-- ============================================================================

ALTER TABLE trip_activity ADD CONSTRAINT chk_trip_activity_action_v2 CHECK (
  action IN ('created', 'bills_added', 'bills_removed', 'vehicle_changed',
             'details_changed', 'cancelled', 'renamed',
             'shown', 'taken_back',
             'sent_to_billing', 'taken_back_from_billing', 'invoices_copied',
             'released', 'dispatched',
             'redelivery_added', 'redelivery_removed',
             'bills_copied', 'billing_done',
             'ship_to_changed', 'stops_refreshed',
             'ack_items_added', 'ack_items_removed')
);

ALTER TABLE trip_activity DROP CONSTRAINT chk_trip_activity_action;

ALTER TABLE trip_activity RENAME CONSTRAINT chk_trip_activity_action_v2 TO chk_trip_activity_action;


-- ============================================================================
-- STEP 5 — live feed: entity 'pod' (live_changes) + triggers + the switch
--
-- 5a. chk_live_changes_entity gains 'pod'. WITHOUT this the triggers below would
--     record nothing: the generic functions catch the CHECK refusal and only
--     RAISE WARNING. DROP + ADD in ONE ALTER TABLE, as
--     sql/2026-09-30-live-changes-billing.sql did (brief ACCESS EXCLUSIVE on
--     live_changes while the new CHECK validates).
-- ============================================================================

ALTER TABLE live_changes
  DROP CONSTRAINT chk_live_changes_entity,
  ADD CONSTRAINT chk_live_changes_entity CHECK (entity IN ('order', 'trip', 'config', 'mail_order', 'so_tag', 'pod'));

-- 5b. Triggers — the EXISTING generic functions live_changes_child_{ins,upd,del}()
--     (sql/2026-09-30-live-changes-step4.sql), AFTER, FOR EACH STATEMENT,
--     transition tables lc_new / lc_old. Copied from the trip_redeliveries
--     triggers. entityId is always the ACK id:
--       bill_acks        ('pod', 'self',   'id')     op = the row's own I / U / D
--       bill_ack_events  ('pod', 'parent', 'ackId')  op 'U' on the ack
--       trip_ack_items   ('pod', 'parent', 'ackId')  op 'U' on the ack
--     No new function. The functions swallow their own failure — a broken feed
--     never fails the write. Kill switch per table:
--       ALTER TABLE <table> DISABLE TRIGGER trg_live_changes_<table>_{ins,upd,del};
--     Note: trip_ack_items fires topic 'pod' only, not 'trip'. The trip card
--     learns of a ride through the bills route's own trip writes.

DROP TRIGGER IF EXISTS trg_live_changes_bill_acks_ins ON bill_acks;
CREATE TRIGGER trg_live_changes_bill_acks_ins AFTER INSERT ON bill_acks REFERENCING NEW TABLE AS lc_new
  FOR EACH STATEMENT EXECUTE FUNCTION live_changes_child_ins('pod', 'self', 'id');
DROP TRIGGER IF EXISTS trg_live_changes_bill_acks_upd ON bill_acks;
CREATE TRIGGER trg_live_changes_bill_acks_upd AFTER UPDATE ON bill_acks REFERENCING OLD TABLE AS lc_old NEW TABLE AS lc_new
  FOR EACH STATEMENT EXECUTE FUNCTION live_changes_child_upd('pod', 'self', 'id');
DROP TRIGGER IF EXISTS trg_live_changes_bill_acks_del ON bill_acks;
CREATE TRIGGER trg_live_changes_bill_acks_del AFTER DELETE ON bill_acks REFERENCING OLD TABLE AS lc_old
  FOR EACH STATEMENT EXECUTE FUNCTION live_changes_child_del('pod', 'self', 'id');

DROP TRIGGER IF EXISTS trg_live_changes_bill_ack_events_ins ON bill_ack_events;
CREATE TRIGGER trg_live_changes_bill_ack_events_ins AFTER INSERT ON bill_ack_events REFERENCING NEW TABLE AS lc_new
  FOR EACH STATEMENT EXECUTE FUNCTION live_changes_child_ins('pod', 'parent', 'ackId');
DROP TRIGGER IF EXISTS trg_live_changes_bill_ack_events_upd ON bill_ack_events;
CREATE TRIGGER trg_live_changes_bill_ack_events_upd AFTER UPDATE ON bill_ack_events REFERENCING OLD TABLE AS lc_old NEW TABLE AS lc_new
  FOR EACH STATEMENT EXECUTE FUNCTION live_changes_child_upd('pod', 'parent', 'ackId');
DROP TRIGGER IF EXISTS trg_live_changes_bill_ack_events_del ON bill_ack_events;
CREATE TRIGGER trg_live_changes_bill_ack_events_del AFTER DELETE ON bill_ack_events REFERENCING OLD TABLE AS lc_old
  FOR EACH STATEMENT EXECUTE FUNCTION live_changes_child_del('pod', 'parent', 'ackId');

DROP TRIGGER IF EXISTS trg_live_changes_trip_ack_items_ins ON trip_ack_items;
CREATE TRIGGER trg_live_changes_trip_ack_items_ins AFTER INSERT ON trip_ack_items REFERENCING NEW TABLE AS lc_new
  FOR EACH STATEMENT EXECUTE FUNCTION live_changes_child_ins('pod', 'parent', 'ackId');
DROP TRIGGER IF EXISTS trg_live_changes_trip_ack_items_upd ON trip_ack_items;
CREATE TRIGGER trg_live_changes_trip_ack_items_upd AFTER UPDATE ON trip_ack_items REFERENCING OLD TABLE AS lc_old NEW TABLE AS lc_new
  FOR EACH STATEMENT EXECUTE FUNCTION live_changes_child_upd('pod', 'parent', 'ackId');
DROP TRIGGER IF EXISTS trg_live_changes_trip_ack_items_del ON trip_ack_items;
CREATE TRIGGER trg_live_changes_trip_ack_items_del AFTER DELETE ON trip_ack_items REFERENCING OLD TABLE AS lc_old
  FOR EACH STATEMENT EXECUTE FUNCTION live_changes_child_del('pod', 'parent', 'ackId');

-- 5c. The switch, OFF. Same AND-with-the-global rule as live.feed.billing /
--     .picking / .tint (lib/live/cursor.ts). STEP 0 proved the key is absent;
--     ON CONFLICT is belt and braces on the live UNIQUE app_settings_settingKey_key.
INSERT INTO app_settings ("settingKey", "isEnabled")
VALUES ('live.feed.pod', false)
ON CONFLICT ("settingKey") DO NOTHING;


-- ============================================================================
-- STEP 6 — PROOF (read-only). ONE result: sec / k / v, all text.
-- Expect:
--   1 table        3 rows   bill_acks · bill_ack_events · trip_ack_items, each rows=0
--   2a col count   3 rows   bill_acks 42 · bill_ack_events 11 · trip_ack_items 10
--   3 constraint   34 rows  bill_acks 20 (pkey, 12 FK, 1 UNIQUE, 6 CHECK)
--                           bill_ack_events 6 (pkey, 3 FK, 2 CHECK)
--                           trip_ack_items 8 (pkey, 5 FK, 2 CHECK)
--   4 index        13 rows  bill_acks 6 · bill_ack_events 3 · trip_ack_items 4
--                  (incl. trip_ack_items_ack_live_key … WHERE ("removedAt" IS NULL))
--   5 trigger      9 rows, each enabled 'O'
--   6 activity     1 row, 22 values ending 'ack_items_added', 'ack_items_removed'
--   7 entity       1 row, 6 values ending 'pod'
--   8 setting      live.feed.pod · false
-- ============================================================================

SELECT sec, k, v FROM (
  SELECT '1 table'::text AS sec, c.relname::text AS k,
         ('rows=' || (CASE c.relname
                        WHEN 'bill_acks'       THEN (SELECT count(*) FROM bill_acks)
                        WHEN 'bill_ack_events' THEN (SELECT count(*) FROM bill_ack_events)
                        WHEN 'trip_ack_items'  THEN (SELECT count(*) FROM trip_ack_items)
                      END)::text)::text AS v
    FROM pg_class c
   WHERE c.relkind = 'r' AND c.relname IN ('bill_acks', 'bill_ack_events', 'trip_ack_items')
  UNION ALL
  SELECT '2a col count'::text, col.table_name::text, count(*)::text
    FROM information_schema.columns col
   WHERE col.table_schema = 'public' AND col.table_name IN ('bill_acks', 'bill_ack_events', 'trip_ack_items')
   GROUP BY col.table_name
  UNION ALL
  SELECT '3 constraint'::text,
         (c.conrelid::regclass::text || ' · ' || c.conname::text)::text,
         pg_get_constraintdef(c.oid)::text
    FROM pg_constraint c
   WHERE c.conrelid IN ('bill_acks'::regclass, 'bill_ack_events'::regclass, 'trip_ack_items'::regclass)
  UNION ALL
  SELECT '4 index'::text, (i.tablename::text || ' · ' || i.indexname::text)::text, i.indexdef::text
    FROM pg_indexes i
   WHERE i.schemaname = 'public' AND i.tablename IN ('bill_acks', 'bill_ack_events', 'trip_ack_items')
  UNION ALL
  SELECT '5 trigger'::text,
         ((t.tgrelid::regclass)::text || ' · ' || t.tgname::text)::text,
         ('enabled=' || t.tgenabled::text)::text
    FROM pg_trigger t
   WHERE NOT t.tgisinternal
     AND t.tgrelid IN ('bill_acks'::regclass, 'bill_ack_events'::regclass, 'trip_ack_items'::regclass)
  UNION ALL
  SELECT '6 activity'::text, c.conname::text, pg_get_constraintdef(c.oid)::text
    FROM pg_constraint c
   WHERE c.conrelid = 'trip_activity'::regclass AND c.conname::text LIKE 'chk_trip_activity_action%'
  UNION ALL
  SELECT '7 entity'::text, c.conname::text, pg_get_constraintdef(c.oid)::text
    FROM pg_constraint c
   WHERE c.conrelid = 'live_changes'::regclass AND c.conname = 'chk_live_changes_entity'
  UNION ALL
  SELECT '8 setting'::text, s."settingKey"::text, s."isEnabled"::text
    FROM app_settings s
   WHERE s."settingKey" = 'live.feed.pod'
) x
ORDER BY sec, k;
