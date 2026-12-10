"use client";

// components/pod/pull-to-refresh.tsx — the scroll area of a list screen. Pull
// down from the top past THRESHOLD and let go → onRefresh. Touch only; on a
// desktop the 30 s poll and tab switches refresh instead.

import { useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

const THRESHOLD = 70;
const MAX = 110;

export function PullToRefresh({
  onRefresh,
  refreshing,
  children,
}: {
  onRefresh: () => void | Promise<void>;
  refreshing: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const startY = useRef<number | null>(null);
  const [pull, setPull] = useState(0);

  return (
    <div
      ref={ref}
      className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
      onTouchStart={(e) => {
        startY.current = (ref.current?.scrollTop ?? 0) <= 0 ? e.touches[0].clientY : null;
      }}
      onTouchMove={(e) => {
        if (startY.current === null) return;
        const dy = e.touches[0].clientY - startY.current;
        setPull(dy > 0 ? Math.min(MAX, dy * 0.6) : 0);
      }}
      onTouchEnd={() => {
        if (pull >= THRESHOLD) void onRefresh();
        startY.current = null;
        setPull(0);
      }}
    >
      {(pull > 0 || refreshing) && (
        <div className="flex justify-center py-2 text-ink-400" style={{ height: refreshing ? 36 : pull }} aria-hidden="true">
          <RefreshCw
            className={`h-5 w-5 ${refreshing ? "animate-spin" : ""}`}
            style={refreshing ? undefined : { transform: `rotate(${pull * 3}deg)`, opacity: Math.min(1, pull / THRESHOLD) }}
          />
        </div>
      )}
      {children}
    </div>
  );
}
