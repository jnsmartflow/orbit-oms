"use client";

// components/pod/use-pod-board.ts — the board fetch: one GET drives the three
// lists AND the tab badges, so they never disagree. Polls every 30 s while the
// page is visible (the live feed, live.feed.pod, stays OFF in step 3), and
// refetches when the phone comes back to the page.

import { useCallback, useEffect, useRef, useState } from "react";
import type { PodBoard } from "@/lib/pod/types";
import { podGet } from "./api";

const POLL_MS = 30_000;

export function usePodBoard(paused: boolean) {
  const [board, setBoard] = useState<PodBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);

  const reload = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      setBoard(await podGet<PodBoard>("/api/pod/board"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load");
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (paused) return;
    void reload();
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, POLL_MS);
    const onVis = () => {
      if (document.visibilityState === "visible") void reload();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [paused, reload]);

  return { board, error, loading, reload };
}
