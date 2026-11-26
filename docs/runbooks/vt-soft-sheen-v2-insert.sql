-- ============================================================================
-- VT SOFT SHEEN → order-entry tables (mo_sku_lookup_v2 + mo_order_form_index_v2)
-- 2026-11-26 · Smart Flow runs this in the Supabase SQL Editor. NO reseed.
--
-- Why SQL and not a reseed: both v2 seeds have drifted from live (a full reseed
-- would delete 33 SKU rows / 14 menu rows and undo past fixes). The seeds were
-- edited in the same commit so they WOULD produce exactly these rows; DRY_RUN=1
-- proved it (SKU 1710 → 1724, +14, 0 changed; menu 465 → 469, +4, 0 changed).
-- The values below are copied from that dry-run output.
--
-- Safe to re-run: every insert is guarded by WHERE NOT EXISTS.
-- Undo:  DELETE FROM mo_order_form_index_v2 WHERE family = 'VELVET TOUCH' AND "subProduct" = 'SOFT SHEEN';
--        DELETE FROM mo_sku_lookup_v2 WHERE material BETWEEN '9079905' AND '9079918' AND product = 'VT SOFT SHEEN';
-- ============================================================================

-- 1) 14 SKU rows, copied from the legacy rows (category VT / product SOFT SHEEN)
INSERT INTO mo_sku_lookup_v2
  ("material", "description", "category", "product", "baseColour", "packCode", "unit",
   "refMaterial", "refDescription", "paintType", "materialType", "piecesPerCarton", "isPrimary")
SELECT l."material", l."description", 'VELVET TOUCH', 'VT SOFT SHEEN', l."baseColour", l."packCode", l."unit",
       l."refMaterial", l."refDescription", l."paintType", l."materialType", l."piecesPerCarton", true
FROM mo_sku_lookup l
WHERE l."category" = 'VT'
  AND l."product"  = 'SOFT SHEEN'
  AND l."material" IN ('9079905','9079906','9079907','9079908','9079909','9079910','9079911',
                       '9079912','9079913','9079914','9079915','9079916','9079917','9079918')
  AND NOT EXISTS (SELECT 1 FROM mo_sku_lookup_v2 v WHERE v."material" = l."material");

-- 2) 4 menu rows (the Soft Sheen tab, last in Velvet Touch, sortOrder 2230–2233).
--    searchTokens include the 90/92 base-alias words the seed bakes in (step 7.8).
INSERT INTO mo_order_form_index_v2
  ("family", "subProduct", "baseColour", "displayName", "searchTokens", "tinterType", "productType",
   "sortOrder", "isActive", "section", "subgroup", "product", "uiGroup", "mobileFamily", "region")
SELECT n.* FROM (VALUES
  ('VELVET TOUCH', 'SOFT SHEEN', 'BRILLIANT WHITE', 'Soft Sheen',
   'SOFT SHEEN, VT SOFT SHEEN, SOFTSHEEN, VT SOFTSHEEN, VELVET TOUCH, VT, DULUX VT',
   NULL::text, 'BASE_VARIANT', 2230, true, 'INTERIORS', 'VT (Dulux Velvet Touch)', 'VT SOFT SHEEN', 'Soft Sheen', 'VELVET TOUCH', NULL::text),
  ('VELVET TOUCH', 'SOFT SHEEN', '90 BASE', 'Soft Sheen',
   'SOFT SHEEN, VT SOFT SHEEN, SOFTSHEEN, VT SOFTSHEEN, VELVET TOUCH, VT, DULUX VT, white, white base',
   NULL::text, 'BASE_VARIANT', 2231, true, 'INTERIORS', 'VT (Dulux Velvet Touch)', 'VT SOFT SHEEN', 'Soft Sheen', 'VELVET TOUCH', NULL::text),
  ('VELVET TOUCH', 'SOFT SHEEN', '92 BASE', 'Soft Sheen',
   'SOFT SHEEN, VT SOFT SHEEN, SOFTSHEEN, VT SOFTSHEEN, VELVET TOUCH, VT, DULUX VT, intermediate, intermediate base',
   NULL::text, 'BASE_VARIANT', 2232, true, 'INTERIORS', 'VT (Dulux Velvet Touch)', 'VT SOFT SHEEN', 'Soft Sheen', 'VELVET TOUCH', NULL::text),
  ('VELVET TOUCH', 'SOFT SHEEN', '93 BASE', 'Soft Sheen',
   'SOFT SHEEN, VT SOFT SHEEN, SOFTSHEEN, VT SOFTSHEEN, VELVET TOUCH, VT, DULUX VT',
   NULL::text, 'BASE_VARIANT', 2233, true, 'INTERIORS', 'VT (Dulux Velvet Touch)', 'VT SOFT SHEEN', 'Soft Sheen', 'VELVET TOUCH', NULL::text)
) AS n("family", "subProduct", "baseColour", "displayName", "searchTokens", "tinterType", "productType",
       "sortOrder", "isActive", "section", "subgroup", "product", "uiGroup", "mobileFamily", "region")
WHERE NOT EXISTS (
  SELECT 1 FROM mo_order_form_index_v2 m
  WHERE m."family" = n."family" AND m."subProduct" = n."subProduct" AND m."baseColour" = n."baseColour"
);

-- 3) ONE result set. Expect: 14 'sku' rows, 4 'menu' rows, 4 'join' rows each with
--    packs ≥ 1 (BW/90/92 = 4, 93 = 2), and a final 'check' row reading PASS.
SELECT * FROM (
  SELECT '1 sku'::text AS kind, v."material"::text AS a, v."product"::text AS b, v."category"::text AS c,
         v."baseColour"::text AS d, v."packCode"::text AS e, v."isPrimary"::text AS f, v."description"::text AS g
  FROM mo_sku_lookup_v2 v
  WHERE v."product" = 'VT SOFT SHEEN'
  UNION ALL
  SELECT '2 menu', m."sortOrder"::text, m."product"::text, m."uiGroup"::text, m."baseColour"::text,
         m."section"::text, m."isActive"::text, m."searchTokens"::text
  FROM mo_order_form_index_v2 m
  WHERE m."family" = 'VELVET TOUCH' AND m."subProduct" = 'SOFT SHEEN'
  UNION ALL
  SELECT '3 join', m."sortOrder"::text, m."product"::text, m."baseColour"::text,
         'primary packs'::text, COUNT(v."id")::text, NULL::text, NULL::text
  FROM mo_order_form_index_v2 m
  LEFT JOIN mo_sku_lookup_v2 v
    ON v."product" = m."product" AND v."baseColour" = m."baseColour" AND v."isPrimary" = true
  WHERE m."family" = 'VELVET TOUCH' AND m."subProduct" = 'SOFT SHEEN'
  GROUP BY m."sortOrder", m."product", m."baseColour"
  UNION ALL
  SELECT '4 check',
         (SELECT COUNT(*) FROM mo_sku_lookup_v2 WHERE "product" = 'VT SOFT SHEEN' AND "isPrimary" = true)::text || ' sku',
         (SELECT COUNT(*) FROM mo_order_form_index_v2 WHERE "family" = 'VELVET TOUCH' AND "subProduct" = 'SOFT SHEEN' AND "isActive" = true)::text || ' menu',
         (SELECT COUNT(*) FROM mo_order_form_index_v2 m
            WHERE m."family" = 'VELVET TOUCH' AND m."subProduct" = 'SOFT SHEEN'
              AND NOT EXISTS (SELECT 1 FROM mo_sku_lookup_v2 v
                              WHERE v."product" = m."product" AND v."baseColour" = m."baseColour" AND v."isPrimary" = true)
         )::text || ' bases without stock',
         CASE WHEN (SELECT COUNT(*) FROM mo_sku_lookup_v2 WHERE "product" = 'VT SOFT SHEEN' AND "isPrimary" = true) = 14
               AND (SELECT COUNT(*) FROM mo_order_form_index_v2 WHERE "family" = 'VELVET TOUCH' AND "subProduct" = 'SOFT SHEEN' AND "isActive" = true) = 4
               AND NOT EXISTS (SELECT 1 FROM mo_order_form_index_v2 m
                                WHERE m."family" = 'VELVET TOUCH' AND m."subProduct" = 'SOFT SHEEN'
                                  AND NOT EXISTS (SELECT 1 FROM mo_sku_lookup_v2 v
                                                  WHERE v."product" = m."product" AND v."baseColour" = m."baseColour" AND v."isPrimary" = true))
              THEN 'PASS' ELSE 'FAIL' END,
         NULL::text, NULL::text, NULL::text
) r
ORDER BY r.kind, r.a, r.d;
