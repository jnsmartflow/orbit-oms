"use client";

// components/pod/use-trip-detail.ts — GET /api/pod/trips/[id] for Open trip and
// Check bills. Read-only; previews of not-yet-given bills come back with
// ackId null.

import { useCallback, useEffect, useState } from "react";
import type { PodTripDetail } from "@/lib/pod/types";
import { podGet } from "./api";

export function useTripDetail(tripId: number) {
  const [detail, setDetail] = useState<PodTripDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setDetail(await podGet<PodTripDetail>(`/api/pod/trips/${tripId}`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load");
    } finally {
      setLoading(false);
    }
  }, [tripId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { detail, error, loading, reload };
}
