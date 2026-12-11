"use client";

// components/pod/use-cross-board.ts — GET /api/pod/cross[?q=]: the Cross / IGT
// tab's lists and its Pending count (the tab badge). Polls every 30 s while
// the page is visible, like the main board; a search term refetches at once
// and reaches all time.

import { useCallback, useEffect, useRef, useState } from "react";
import type { PodCrossBoard } from "@/lib/pod/types";
import { podGet } from "./api";

const POLL_MS = 30_000;

export function useCrossBoard(paused: boolean, q: string) {
  const [board, setBoard] = useState<PodCrossBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const url = q ? `/api/pod/cross?q=${encodeURIComponent(q)}` : "/api/pod/cross";
      const b = await podGet<PodCrossBoard>(url);
      if (mine === seq.current) {
        setBoard(b);
        setError(null);
      }
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : "Could not load");
    }
  }, [q]);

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

  return { board, setBoard, error, reload };
}
