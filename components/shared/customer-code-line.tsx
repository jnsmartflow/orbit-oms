import { oldCodeToShow } from "@/lib/customers/old-code";

// "102425 → 81049550 · ADAJAN" — THE ONE RENDERER for a dealer's code line on
// every order page (/po2, /po9, /so-lab, /po, /place-order). JSW code switch,
// 2026-12-06.
//
// • Old code + arrow in the CALLER's muted token (each page passes its own —
//   FAINT on /po2 and /so-lab, text-gray-400 on /po and /place-order); new
//   code and area keep the line's own colour, exactly as before.
// • ONE LINE, NEVER WRAPS. Both codes are shrink-0; only the AREA truncates, so
//   on a 360px phone the area gives way first and the codes never do.
// • No old code (or SHOW_OLD_CODE_ARROW false) → exactly today's line.
//
// 🔴 /po2 + /so-lab CONTAINMENT EXCEPTION 3 — imported read-only. Keep this
// file dependency-free apart from lib/customers/old-code.ts.
//
// Spaces around → and the leading one before · are NO-BREAK SPACES (U+00A0):
// each piece is its own flex item, and a plain space at the edge of a flex
// item collapses away.
//
// Display only. Never feed its output into an email.

export function CustomerCodeLine({
  code, saturnCode, area, oldClassName, oldStyle, codeClassName, areaClassName, className, style,
}: {
  code: string;
  saturnCode?: string | null;
  area?: string | null;
  /** Muted token for the old code + arrow, as a class (Tailwind pages)… */
  oldClassName?: string;
  /** …or as an inline style (/po2 and /so-lab, which use inline colours). */
  oldStyle?: React.CSSProperties;
  /** A page that styles the code itself (e.g. /place-order recents: mono, darker). */
  codeClassName?: string;
  /** /place-order sets the area in font-sans; default inherits. */
  areaClassName?: string;
  /** The line's own classes — font, size, colour — as the caller had them. */
  className?: string;
  style?: React.CSSProperties;
}): React.JSX.Element {
  const old = oldCodeToShow(saturnCode);
  return (
    <span
      className={`flex min-w-0 items-baseline whitespace-nowrap ${className ?? ""}`}
      style={style}
    >
      {old && (
        <span className={`shrink-0 ${oldClassName ?? ""}`} style={oldStyle}>
          {old}{" → "}
        </span>
      )}
      <span className={`shrink-0 ${codeClassName ?? ""}`}>{code}</span>
      {area ? (
        <span className={`min-w-0 truncate ${areaClassName ?? ""}`}>{` · ${area}`}</span>
      ) : null}
    </span>
  );
}
