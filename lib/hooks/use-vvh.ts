"use client";

import { useEffect } from "react";

/**
 * Write the visible viewport height into the `--vvh` CSS variable while
 * `active` — so a screen whose root is `height: var(--vvh, 100vh)` shrinks to
 * the area ABOVE the soft keyboard and its bottom-pinned footer sits just
 * above the keyboard (CLAUDE_UI §55, the `--vvh` keyboard fix).
 *
 * THE MECHANISM IS /po's, lifted verbatim from app/po/po-page.tsx (its
 * "Keyboard-aware viewport sizing" effect), minus the parts fused to that
 * page (its keyboardOpen state and focused-row refs). /po keeps its own copy —
 * this hook is NOT mounted there, and only one route is on screen at a time,
 * so the two writers never run together.
 *
 *   • straight to documentElement.style, never React state (no render storm)
 *   • listens to BOTH visualViewport "resize" AND "scroll" — on an iOS
 *     standalone PWA the keyboard's final geometry arrives as a scroll/offset
 *     adjustment, so "resize" alone leaves the height at the pre-keyboard value
 *   • GUARDED: writes only when the measured height changes (a plain scroll
 *     is a no-op), the fix for the iPhone drift in eb3482b1
 *   • on a shrink (keyboard opening) the focused field is re-scrolled to the
 *     NEAREST edge, after the shrink — scrollIntoView only, no offset math (§22)
 *
 * On deactivate / unmount the property is REMOVED, so `html { --vvh: 100vh }`
 * in app/globals.css is the value again for whatever renders next.
 */
export function useVvh(active: boolean): void {
  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    const vv = window.visualViewport;
    const root = document.documentElement;
    let lastH = -1;
    function update(): void {
      const h = vv ? vv.height : window.innerHeight;
      if (h === lastH) return;
      const shrank = lastH !== -1 && h < lastH;
      lastH = h;
      root.style.setProperty("--vvh", `${h}px`);
      const el = document.activeElement;
      if (shrank && el instanceof HTMLElement && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
        requestAnimationFrame(() => el.scrollIntoView({ block: "nearest", behavior: "auto" }));
      }
    }
    update(); // sync write so --vvh has a value before first paint
    if (vv) {
      vv.addEventListener("resize", update);
      vv.addEventListener("scroll", update);
    }
    return () => {
      if (vv) {
        vv.removeEventListener("resize", update);
        vv.removeEventListener("scroll", update);
      }
      root.style.removeProperty("--vvh");
    };
  }, [active]);
}
