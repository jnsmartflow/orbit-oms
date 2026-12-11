"use client";

// components/pod/pod-shell.tsx — POD Tracker, the phone app (/pod, step 3).
//
// FOUR TABS in the shared bottom bar (RoleLayoutClient workflowTabs, the CI
// pattern): To Driver · From Driver · Done · Cross / IGT (step 4: plain
// Received / Pending lists, components/pod/cross-tab.tsx). Badges come from
// the boards' OWN fetches, never a guessed increment.
//
// FULL-SCREEN STEPS (bar hidden, like a bill on /ci): Open trip → Given to
// driver; Check bills → Save → Sort → Done. Edit from Done reuses Check bills
// in "edit" mode.
//
// Refresh: 30 s poll while visible + pull-to-refresh + after every press. The
// live feed (live.feed.pod) stays OFF in step 3.
//
// ONE face at every width: ≥768px the same screen sits in a centred 480px
// column with the sidebar beside it (the stock-count / CI layout).

import { useCallback, useEffect, useState } from "react";
import { ArrowLeftRight, CheckCheck, ClipboardCheck, Truck } from "lucide-react";
import { RoleLayoutClient } from "@/components/shared/role-layout-client";
import { ModuleMobileHeader } from "@/components/shared/module-mobile-header";
import { useMobileShell } from "@/components/shared/mobile-shell-context";
import type { RoleSidebarRole } from "@/components/shared/role-sidebar";
import type { WorkflowTab } from "@/components/shared/workflow-tab-bar";
import type { NavItemConfig } from "@/lib/permissions";
import { CheckBills, type CheckSaved } from "./check-bills";
import { CrossTab } from "./cross-tab";
import { DoneTab } from "./done-tab";
import { FromDriverTab } from "./from-driver";
import { PullToRefresh } from "./pull-to-refresh";
import { SortView } from "./sort-view";
import { ToDriverTab } from "./to-driver";
import { ListNote } from "./trip-card";
import { TripOut } from "./trip-out";
import { usePodBoard } from "./use-pod-board";
import { useCrossBoard } from "./use-cross-board";
import type { PodListItem } from "@/lib/pod/types";

type TabKey = "to" | "from" | "done" | "cross";
const TAB_KEYS: TabKey[] = ["to", "from", "done", "cross"];
const TAB_LABEL: Record<TabKey, string> = { to: "To Driver", from: "From Driver", done: "Done", cross: "Cross / IGT" };

type Screen =
  | { kind: "board" }
  | { kind: "out"; tripId: number }
  | { kind: "check"; tripId: number; mode: "check" | "edit" }
  | { kind: "sort"; saved: CheckSaved; back: TabKey };

function isTabKey(k: string): k is TabKey {
  return (TAB_KEYS as string[]).includes(k);
}

function todayLabel(): string {
  return new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

export function PodShell({
  role,
  userName,
  userInitials,
  navItems,
  canEdit,
}: {
  role: RoleSidebarRole;
  userName: string;
  userInitials: string;
  navItems: NavItemConfig[];
  canEdit: boolean;
}): React.JSX.Element {
  const [tab, setTab] = useState<TabKey>("to");
  const [screen, setScreen] = useState<Screen>({ kind: "board" });
  const onBoard = screen.kind === "board";
  const { board, error, reload } = usePodBoard(!onBoard);
  const [crossQ, setCrossQ] = useState("");
  const cross = useCrossBoard(!onBoard, crossQ);
  // The badge counts the UNSEARCHED lists — a search must not change it.
  const [crossCount, setCrossCount] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (cross.board && crossQ === "") setCrossCount(cross.board.pendingCount);
  }, [cross.board, crossQ]);
  const setCrossBoard = cross.setBoard;
  const reloadCross = cross.reload;
  const onCrossItem = useCallback(
    (item: PodListItem) => {
      // Swap the pressed item in place at once, then refetch the truth.
      setCrossBoard((b) => {
        if (!b) return b;
        const swap = (gs: typeof b.transporter) =>
          gs.map((g) => ({ ...g, items: g.items.map((i) => (i.key === item.key ? item : i)) }));
        return { ...b, transporter: swap(b.transporter), send: swap(b.send), hand: swap(b.hand) };
      });
      void reloadCross();
    },
    [setCrossBoard, reloadCross],
  );
  // The spinner shows for a PULL only — the 30 s poll refreshes silently.
  const [pulling, setPulling] = useState(false);
  const pullRefresh = useCallback(async () => {
    setPulling(true);
    try {
      await reload();
      await reloadCross();
    } finally {
      setPulling(false);
    }
  }, [reload, reloadCross]);

  const workflowTabs: WorkflowTab[] = [
    { key: "to", label: TAB_LABEL.to, icon: Truck, count: board?.toDriver.length },
    { key: "from", label: TAB_LABEL.from, icon: ClipboardCheck, count: board?.fromDriver.length },
    { key: "done", label: TAB_LABEL.done, icon: CheckCheck },
    { key: "cross", label: TAB_LABEL.cross, icon: ArrowLeftRight, count: crossCount },
  ];

  const backToBoard = useCallback((to?: TabKey) => {
    if (to) setTab(to);
    setScreen({ kind: "board" });
  }, []);

  return (
    <RoleLayoutClient
      role={role}
      userName={userName}
      userInitials={userInitials}
      navItems={navItems}
      workflowTabs={workflowTabs}
      activeTabKey={tab}
      onTabChange={(k) => {
        if (isTabKey(k)) setTab(k);
      }}
      hideBar={!onBoard}
    >
      <div className="fixed inset-0 flex flex-col overflow-hidden bg-ink-25 md:left-[72px] md:bg-ink-50">
        <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-white md:mx-auto md:my-6 md:max-w-[480px] md:rounded-[14px] md:border md:border-ink-100">
          {screen.kind === "board" && (
            <BoardFrame
              tab={tab}
              onTab={setTab}
              userInitials={userInitials}
              refreshing={pulling}
              onRefresh={pullRefresh}
            >
              {tab !== "cross" && error && !board && <ListNote>{error}</ListNote>}
              {tab !== "cross" && !board && !error && <ListNote>Loading…</ListNote>}
              {board && tab === "to" && (
                <ToDriverTab
                  trips={board.toDriver}
                  started={board.startFrom !== null}
                  canEdit={canEdit}
                  onOpen={(tripId) => setScreen({ kind: "out", tripId })}
                  onChanged={() => void reload()}
                />
              )}
              {board && tab === "from" && (
                <FromDriverTab trips={board.fromDriver} canEdit={canEdit} onCheck={(tripId) => setScreen({ kind: "check", tripId, mode: "check" })} />
              )}
              {board && tab === "done" && (
                <DoneTab
                  trips={board.done}
                  canEdit={canEdit}
                  onEdit={(tripId) => setScreen({ kind: "check", tripId, mode: "edit" })}
                  onOpenCross={(tripNumber) => {
                    setCrossQ(tripNumber);
                    setTab("cross");
                  }}
                />
              )}
              {tab === "cross" && (
                <CrossTab board={cross.board} error={cross.error} q={crossQ} onQ={setCrossQ} canEdit={canEdit} onItem={onCrossItem} />
              )}
            </BoardFrame>
          )}
          {screen.kind === "out" && (
            <TripOut tripId={screen.tripId} canEdit={canEdit} onBack={() => backToBoard()} onGiven={() => backToBoard("to")} />
          )}
          {screen.kind === "check" && (
            <CheckBills
              tripId={screen.tripId}
              mode={screen.mode}
              canEdit={canEdit}
              onBack={() => backToBoard()}
              onSaved={(saved) => {
                const back: TabKey = screen.mode === "edit" ? "done" : "from";
                const r = saved.result;
                if (r.sortShipTo.length + r.sortResend.length + r.conflicts.length > 0) {
                  setScreen({ kind: "sort", saved, back });
                } else {
                  backToBoard(back);
                }
              }}
            />
          )}
          {screen.kind === "sort" && <SortView saved={screen.saved} onDone={() => backToBoard(screen.back)} />}
        </div>
      </div>
    </RoleLayoutClient>
  );

}

function BoardFrame({
  tab,
  onTab,
  userInitials,
  refreshing,
  onRefresh,
  children,
}: {
  tab: TabKey;
  onTab: (k: TabKey) => void;
  userInitials: string;
  refreshing: boolean;
  onRefresh: () => void | Promise<void>;
  children: React.ReactNode;
}): React.JSX.Element {
  const { openMenu, openYou } = useMobileShell();
  return (
    <>
      <div className="md:hidden">
        <ModuleMobileHeader
          title="POD Tracker"
          subtitle={todayLabel()}
          avatarInitials={userInitials}
          onAvatarClick={openYou}
          onMenuClick={openMenu}
          showSearch={false}
        />
      </div>
      <div className="hidden flex-none border-b border-ink-100 px-4 py-3 md:block">
        <h1 className="text-[17px] font-bold text-brand-600">POD Tracker</h1>
        <p className="text-[12.5px] text-ink-500">{todayLabel()}</p>
      </div>
      {/* ≥768px: segmented tabs. The phone uses the bottom bar. */}
      <div className="hidden flex-none gap-1 px-4 pt-3 md:flex" role="tablist" aria-label="POD Tracker">
        {TAB_KEYS.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => onTab(k)}
            className={`flex-1 rounded-[10px] px-2 py-2 text-[13px] font-semibold ${tab === k ? "bg-brand-600 text-white" : "bg-ink-50 text-ink-600"}`}
          >
            {TAB_LABEL[k]}
          </button>
        ))}
      </div>
      <PullToRefresh onRefresh={onRefresh} refreshing={refreshing}>
        {children}
      </PullToRefresh>
    </>
  );
}
