// JSW customer-code switch (2026-12-06) — the OLD ("Saturn") code on the order
// pages: the display switch, the search rule and the phone-storage remap.
//
// 🔴 PURE AND IMPORT-FREE ON PURPOSE. /po2 and /so-lab may import nothing
// outside their own folder except DOCUMENTED, read-only exceptions; this file
// and components/shared/customer-code-line.tsx are exception 3. Keep them free
// of React state, Prisma, fetch and app imports so that stays cheap to allow.
//
// Two lifetimes, kept apart:
//   • THE ARROW ("102425 → 81049550 · ADAJAN") is a transition aid, planned for
//     removal ~March 2027. Removing it = set SHOW_OLD_CODE_ARROW to false.
//   • OLD-CODE SEARCH and the storage remap stay FOREVER — salesmen remember
//     old codes, and a phone can sit unopened for months.
//
// 🔴 NEVER IN AN EMAIL. Every order email carries `code` (the new code) only;
// nothing here is read by any email builder.

/** The one switch for the grey "old →" prefix. false = every line looks as it did before the switch. */
export const SHOW_OLD_CODE_ARROW = true;

/** The old code to draw before the new one, or null — honours the switch. */
export function oldCodeToShow(saturnCode: string | null | undefined): string | null {
  if (!SHOW_OLD_CODE_ARROW) return null;
  const s = (saturnCode ?? "").trim();
  return s === "" ? null : s;
}

/** Does `q` (already trimmed + lower-cased) match the old code? Same `includes` rule the pages use for the new code. */
export function saturnIncludes(saturnCode: string | null | undefined, q: string): boolean {
  return !!saturnCode && q !== "" && saturnCode.toLowerCase().includes(q);
}

/** Does `q` start the old code? For /po2's code-prefix tier. */
export function saturnStartsWith(saturnCode: string | null | undefined, q: string): boolean {
  return !!saturnCode && q !== "" && saturnCode.toLowerCase().startsWith(q);
}

/**
 * { name, code, area } and nothing else — what a STORED order may hold. The
 * payload's saturnCode is display data; this is how every order writer keeps it
 * out of storage (and, on /so-lab, out of what goes to the server).
 */
export function plainCustomer(c: { name: string; code: string; area?: string | null }): { name: string; code: string; area: string | null } {
  return { name: c.name, code: c.code, area: c.area ?? null };
}

// ── The remap ──────────────────────────────────────────────────────────────

/** Anything carrying a code; the dealer-list entries carry saturnCode too. */
export type CodeEntry = { name: string; code: string; area?: string | null; saturnCode?: string | null };

export type CodeIndex<T extends CodeEntry> = {
  /** current code → list entry */
  byCode: Map<string, T>;
  /** old code → list entry (only for entries that have one) */
  byOld:  Map<string, T>;
};

export function buildCodeIndex<T extends CodeEntry>(list: T[]): CodeIndex<T> {
  const byCode = new Map<string, T>();
  const byOld  = new Map<string, T>();
  for (const c of list) {
    byCode.set(c.code, c);
    if (c.saturnCode) byOld.set(c.saturnCode, c);
  }
  return { byCode, byOld };
}

/**
 * The fresh list entry a stored OLD code now belongs to, or null.
 * 🔴 A code still in the list is NOT remapped (null) — it is either already
 * new, or one of the customers who never got a JSW code. A code in neither
 * list is also null: the caller leaves that stored data exactly as it is.
 */
export function remapTarget<T extends CodeEntry>(code: string | null | undefined, index: CodeIndex<T>): T | null {
  if (!code || index.byCode.has(code)) return null;
  return index.byOld.get(code) ?? null;
}

/**
 * A list of stored rows keyed by code (stars, favourites, recents): each OLD
 * code becomes the fresh entry via `rebuild`, then the list is de-duplicated by
 * code keeping the FIRST occurrence (callers' lists are newest- or curated-
 * first). Returns null when nothing changed — the caller then writes nothing.
 */
export function remapCodeRows<R extends { code: string }, T extends CodeEntry>(
  rows: R[], index: CodeIndex<T>, rebuild: (row: R, hit: T) => R,
): R[] | null {
  let changed = false;
  const mapped = rows.map((r) => {
    const t = remapTarget(r.code, index);
    if (!t) return r;
    changed = true;
    return rebuild(r, t);
  });
  if (!changed) return null;
  const seen = new Set<string>();
  return mapped.filter((r) => (seen.has(r.code) ? false : (seen.add(r.code), true)));
}

/**
 * A stored /po or /place-order order: `customer` object + free-text `shipTo`
 * ("Name (code)"). Returns the SAME object when nothing changed. The remapped
 * customer is { name, code, area } only — never a saturnCode.
 */
export function remapOrderSnapshot<
  S extends { customer?: { name: string; code: string; area?: string | null } | null; shipTo?: string | null },
  T extends CodeEntry,
>(snap: S, index: CodeIndex<T>): S {
  const hit  = snap.customer ? remapTarget(snap.customer.code, index) : null;
  const ship = typeof snap.shipTo === "string" ? remapShipToText(snap.shipTo, index) : null;
  if (!hit && ship === null) return snap;
  return {
    ...snap,
    ...(hit ? { customer: { name: hit.name, code: hit.code, area: hit.area ?? null } } : {}),
    ...(ship !== null ? { shipTo: ship } : {}),
  };
}

/** "Name (OLD)" → "Name (NEW)" for /po and /place-order's free-text ship-to; null = leave it alone. */
export function remapShipToText<T extends CodeEntry>(text: string | null | undefined, index: CodeIndex<T>): string | null {
  if (!text) return null;
  const m = text.match(/^(.*)\((\s*[^()\s]+\s*)\)\s*$/);
  if (!m) return null;
  const hit = remapTarget(m[2].trim(), index);
  return hit ? `${hit.name} (${hit.code})` : null;
}

// ── Same dealer under either code (challan checks) ─────────────────────────

/**
 * Is `code` this dealer — its NEW code or its OLD (Saturn) code? For the
 * challan dealer checks (JSW switch, 2026-12-06): bills / OBDs / mail orders
 * from before the switch carry the old code text, the customer row the new
 * one, and both mean the same dealer. Trimmed; a null / empty code is false.
 */
export function sameDealer(
  code: string | null | undefined,
  customer: { customerCode: string; saturnCustomerCode?: string | null },
): boolean {
  const c = (code ?? "").trim();
  if (c === "") return false;
  if (c === customer.customerCode) return true;
  const old = (customer.saturnCustomerCode ?? "").trim();
  return old !== "" && c === old;
}
