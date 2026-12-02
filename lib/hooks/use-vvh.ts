"use client";

import { useEffect } from "react";

/**
 * While `active`: write the visible viewport height into the `--vvh` CSS
 * variable, and keep the PAGE ITSELF from scrolling — so a screen whose root
 * is `height: var(--vvh, 100vh)` shrinks to the area above the soft keyboard,
 * its bottom bar sits on top of the keyboard, and only its own inner area
 * scrolls (CLAUDE_UI §55, the `--vvh` keyboard fix).
 *
 * THE HEIGHT WRITE IS /po's, lifted from app/po/po-page.tsx (its
 * "Keyboard-aware viewport sizing" effect), minus the parts fused to that
 * page. /po keeps its own copy — this hook is not mounted there, and only one
 * route is on screen at a time, so the two writers never run together.
 *   • straight to documentElement.style, never React state (no render storm)
 *   • visualViewport "resize" AND "scroll" — on an iOS standalone PWA the
 *     keyboard's final geometry arrives as a scroll/offset adjustment
 *   • GUARDED: writes only when the height changes (eb3482b1's iPhone drift)
 *
 * THE PAGE LOCK is what /po gets for free and a shelled screen does not.
 * /po's `<main>` IS the document and is exactly `var(--vvh)` tall, so the
 * window has nothing to scroll. A screen inside RoleLayoutClient sits on a
 * `min-h-screen … pb-[76px]` wrapper, so the document is TALLER than the
 * phone and the window CAN scroll — and when an input near the bottom is
 * focused, iOS scrolls it to reveal the field, carrying a `position: fixed`
 * root (masthead and all) up under the status bar and leaving a blank band
 * above the keyboard (owner's iPhone, 2026-12-02). So, while active:
 *   • html + body get `overflow: hidden` (restored exactly on release)
 *   • any window scroll that still happens (iOS focus-scroll ignores
 *     overflow) is put back to 0 on the same visualViewport events
 * No offset arithmetic, no translateY (UI §22).
 *
 * On release the `--vvh` property is REMOVED, so `html { --vvh: 100vh }` in
 * app/globals.css is the value again for whatever renders next.
 */
export function useVvh(active: boolean): void {
  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    const vv = window.visualViewport;
    const html = document.documentElement;
    const body = document.body;
    const prev = { html: html.style.overflow, body: body.style.overflow };
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";

    let lastH = -1;
    function pin(): void {
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    }
    function update(): void {
      pin();
      const h = vv ? vv.height : window.innerHeight;
      if (h === lastH) return;
      lastH = h;
      html.style.setProperty("--vvh", `${h}px`);
    }
    update(); // sync write so --vvh has a value before first paint
    if (vv) {
      vv.addEventListener("resize", update);
      vv.addEventListener("scroll", update);
    }
    window.addEventListener("scroll", pin);
    return () => {
      if (vv) {
        vv.removeEventListener("resize", update);
        vv.removeEventListener("scroll", update);
      }
      window.removeEventListener("scroll", pin);
      html.style.removeProperty("--vvh");
      html.style.overflow = prev.html;
      body.style.overflow = prev.body;
    };
  }, [active]);
}
