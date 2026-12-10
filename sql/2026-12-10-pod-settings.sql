-- ============================================================================
-- 2026-12-10 · POD Tracker step 3 · app_settings."value" + the two pod.* rows
-- Schema v27.85.
--
-- A RECORD. Smart Flow ran this text (from the step-3 gate report) in the
-- Supabase SQL Editor on 2026-12-10; the read-back at the foot was re-run
-- read-only the same day: column value · text · nullable YES · no default;
-- pod.startFrom NULL · enabled=false; pod.tripAutoAdd NULL · enabled=false.
--
-- WHY A COLUMN: app_settings held only on/off flags (settingKey, isEnabled,
-- updatedById, updatedAt). pod.startFrom is a DATE, so the table gains one
-- nullable text "value". NULL for every plain flag; existing rows unchanged.
--
--   pod.startFrom    value 'YYYY-MM-DD' (IST) = the first trip date the tracker
--                    covers. NULL or not a valid date = not started: no
--                    bill_acks row is ever made. isEnabled is ignored.
--   pod.tripAutoAdd  isEnabled — step 4 (auto-attach ack papers to new trips).
--                    Off. Nothing reads it in step 3.
-- Both editable by SQL only for now. To start the tracker:
--   UPDATE app_settings SET "value" = '2026-12-11', "updatedAt" = now()
--    WHERE "settingKey" = 'pod.startFrom';
--
-- Supabase SQL Editor, one paste (implicit transaction). No BEGIN/COMMIT.
-- NOT re-runnable: the guard refuses once the rows exist.
-- ============================================================================

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app_settings WHERE "settingKey" IN ('pod.startFrom','pod.tripAutoAdd')) THEN
    RAISE EXCEPTION 'pod settings already exist';
  END IF;
END $$;

ALTER TABLE app_settings ADD COLUMN "value" text NULL;   -- v27.85: a setting's value; NULL for plain on/off flags

INSERT INTO app_settings ("settingKey", "isEnabled", "value") VALUES
  ('pod.startFrom',   false, NULL),   -- 'YYYY-MM-DD' (IST) = first trip date tracked; NULL = not started
  ('pod.tripAutoAdd', false, NULL)    -- step 4: auto-attach ack papers to new trips
ON CONFLICT ("settingKey") DO NOTHING;

SELECT 'col'::text AS k, column_name::text AS a, data_type::text AS b
  FROM information_schema.columns WHERE table_name = 'app_settings' AND column_name = 'value'
UNION ALL
SELECT 'row', "settingKey"::text, coalesce("value", 'NULL') || ' · enabled=' || "isEnabled"::text
  FROM app_settings WHERE "settingKey" LIKE 'pod.%';
