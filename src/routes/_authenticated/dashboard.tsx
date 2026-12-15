import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { QuickPunch } from "@/components/hrms/quick-punch";
import { Plus, LayoutDashboard, RotateCcw, Volume2, VolumeX, Check } from "lucide-react";
import { KpiStrip, resetWidgetLayout } from "@/components/dashboard/widget-grid";
// Imported eagerly, not lazily: it now sits above the fold as the dashboard's
// primary block, and it only depends on react-query + shadcn/lucide, all of
// which are already in this bundle. Lazy-loading it just bought a skeleton
// flash on the one section the team opens the dashboard to see.
import { SimpleSalesDashboard } from "@/components/dashboard/simple-sales-dashboard";
import { ManagementLeadCounts } from "@/components/dashboard/management-lead-counts";
import { HeroOfMonth } from "@/components/dashboard/hero-of-month";

// Lazy-load WidgetGrid — it pulls in react-grid-layout (~60KB) which is only
// needed once the grid section scrolls into view / mounts. KpiStrip is lightweight
// and renders immediately.
const WidgetGrid = lazy(() =>
  import("@/components/dashboard/widget-grid").then((m) => ({ default: m.WidgetGrid })),
);

// Lazy-load below-fold / interaction-gated components
const NewBookingDialog = lazy(() =>
  import("@/components/dashboard/new-booking-dialog").then((m) => ({
    default: m.NewBookingDialog,
  })),
);
import { getSheetPlans, getNextBookingIdFromSheet } from "@/lib/bookings-sheet";
import { LivePulsePill } from "@/components/dashboard/live-pulse-pill";
import { AddWidgetPanel } from "@/components/dashboard/add-widget-panel";
import { useQuietMode, useVisibleWidgets, useVisibleKpis } from "@/lib/dashboard-prefs";
import { useAuth } from "@/lib/auth";
import { pushPulse } from "@/lib/realtime-pulse";
import { subscribeRealtime } from "@/lib/realtime-manager";
import { usePagePerf } from "@/lib/perf";
import { RenewalDashboardInline } from "@/components/dashboard/renewal-dashboard-inline";
import { DocumentationDashboardInline } from "@/components/dashboard/documentation-dashboard-inline";

// Admin-only cross-module command center (spec section 23). Lazy so it (and its
// cross-module query bundle) never ships to non-admins.
const AdminCommandCenter = lazy(() =>
  import("@/components/dashboard/admin-command-center").then((m) => ({
    default: m.AdminCommandCenter,
  })),
);
import {
  affectedKeysFor,
  resolveScope,
  dashboardStatsQuery,
  heroTodayQuery,
  needsAttentionQuery,
  todayFollowupsQuery,
  overdueFollowupsQuery,
  activityTickerQuery,
} from "@/lib/dashboard-queries";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({ meta: [{ title: "Dashboard — EaseMyOffice CRM" }] }),
  // Prefetch the most important queries on navigation so the dashboard is
  // already warm by the time the component mounts. Fire-and-forget — this
  // does not block navigation; cache freshness is governed by each query's
  // staleTime, so revisiting within the window is instant.
  loader: ({ context }) => {
    const qc = context.queryClient;
    // Scope-aware prefetch (fire-and-forget) so caches match the widgets' keys
    // once the user's scope resolves. Does not block navigation.
    void resolveScope().then((scope) => {
      qc.prefetchQuery(dashboardStatsQuery(scope));
      qc.prefetchQuery(heroTodayQuery(scope));
      qc.prefetchQuery(needsAttentionQuery(scope));
      // pipelineCountsQuery now shares the same cache key as dashboardStatsQuery,
      // so prefetching it separately is unnecessary.
      qc.prefetchQuery(activityTickerQuery(scope));
    });
    // Follow-up queries are scoped by RLS already — no scope param needed.
    qc.prefetchQuery(todayFollowupsQuery());
    qc.prefetchQuery(overdueFollowupsQuery());
    // Warm the plans list so the New Booking form's dropdown is ready instantly.
    // The next Booking ID is not prefetched on purpose: it must be fresh, so the
    // form fetches it when it actually opens.
    qc.prefetchQuery({
      queryKey: ["booking-sheet-plans"],
      queryFn: getSheetPlans,
      staleTime: 30 * 60 * 1000,
    });
    // Warm the next Booking ID too. The Apps Script needs ~2.2s to scan the
    // used-id column, so fetching it only when the form opens is what left
    // people looking at (and saving) the local fallback id.
    qc.prefetchQuery({
      queryKey: ["booking-next-id"],
      queryFn: getNextBookingIdFromSheet,
      staleTime: 60 * 1000,
    });
  },
  component: DashboardPage,
});

function DashboardPage() {
  const { user, roles, isAdmin, profile } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [quiet, setQuiet] = useQuietMode();
  const [visible, setVisible] = useVisibleWidgets(user?.id ?? "anon");
  const [kpis, setKpis] = useVisibleKpis(user?.id ?? "anon");
  const [pulseTick, setPulseTick] = useState(0);
  usePagePerf("Dashboard", false);

  // Renewal-only users default to Renewal view; admins can switch
  const isRenewalOnly =
    !isAdmin && roles.includes("renewals") && !roles.includes("sales") && !roles.includes("bd");
  // Documentation-only users get their own dashboard
  const isDocOnly =
    !isAdmin &&
    roles.includes("documentation") &&
    !roles.includes("sales") &&
    !roles.includes("bd") &&
    !roles.includes("renewals");
  const [dashView, setDashView] = useState<"fresh" | "renewals" | "command" | "individual">(
    isRenewalOnly ? "renewals" : "fresh",
  );

  // Available views based on role. The admin command center (cross-module KPIs)
  // is admin-only and leads the list for them.
  const availableViews = useMemo(() => {
    const views: { id: "fresh" | "renewals" | "command" | "individual"; label: string }[] = [];
    if (isAdmin) views.push({ id: "command", label: "Command Center" });
    if (isAdmin || roles.includes("sales") || roles.includes("bd"))
      views.push({ id: "fresh", label: "Fresh Sales" });
    if (isAdmin) views.push({ id: "individual", label: "Individual Performance" });
    if (isAdmin || roles.includes("renewals")) views.push({ id: "renewals", label: "Renewals" });
    return views;
  }, [isAdmin, roles]);

  // Realtime — payload-aware invalidation, debounced into a 600ms batched flush.
  // Only invalidates the queries actually impacted by the changed columns,
  // and never fires a refetch for unrelated field updates.
  // Uses the shared realtime manager (single WebSocket for all pages).
  useEffect(() => {
    const dirty = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      dirty.forEach((key) => qc.invalidateQueries({ queryKey: [key] }));
      dirty.clear();
    };
    const schedule = (keys: string[]) => {
      if (!keys.length) return;
      keys.forEach((k) => dirty.add(k));
      if (!timer) timer = setTimeout(flush, 600);
    };

    const unsub = subscribeRealtime(
      "dashboard",
      ["leads", "follow_ups", "lead_activities"],
      (event) => {
        if (event.table === "leads") {
          pushPulse({ kind: "lead" });
          setPulseTick((t) => (t + 1) % 1000);
        } else if (event.table === "follow_ups") {
          pushPulse({ kind: "follow_up" });
        } else if (event.table === "lead_activities") {
          pushPulse({ kind: "activity" });
        }
        schedule(
          affectedKeysFor({
            table: event.table as "leads" | "follow_ups" | "lead_activities",
            eventType: event.eventType,
            new: event.new,
            old: event.old,
          }),
        );
      },
    );
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [qc]);

  const dateLabel = useMemo(
    () =>
      new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }),
    [],
  );

  // Redirect renewal-only users before rendering the sales dashboard.
  if (isRenewalOnly && dashView === "fresh") {
    setDashView("renewals");
  }

  // Salespeople get the focused personal dashboard; admins retain their existing views.
  if (!isAdmin && roles.includes("sales") && dashView !== "renewals") {
    return <div className="p-5 md:p-10 max-w-[1400px] mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {roles.includes("renewals") && <Button variant="outline" size="sm" onClick={() => setDashView("renewals")}>Renewals</Button>}
        <QuickPunch />
        <Suspense fallback={null}><NewBookingDialog /></Suspense>
        <Button asChild><Link to="/leads/new"><Plus className="h-4 w-4 mr-1" />New Lead</Link></Button>
      </div>
      <SimpleSalesDashboard />
    </div>;
  }

  // Documentation-only users see their own dedicated dashboard
  if (isDocOnly) {
    return (
      <div className="min-h-full">
        <DocumentationDashboardInline />
      </div>
    );
  }

  // Admin command center — cross-module KPIs. Admin-only: the view is only
  // offered to admins (availableViews) and this render is additionally gated on
  // isAdmin so a non-admin can never reach it even by forcing the state.
  if (dashView === "command" && isAdmin) {
    return (
      <div className="min-h-full">
        {availableViews.length > 1 && (
          <div className="px-5 md:px-10 pt-4 max-w-[1400px] mx-auto">
            <div className="inline-flex rounded-lg border bg-muted/40 p-1 gap-1">
              {availableViews.map((view) => (
                <button
                  key={view.id}
                  onClick={() => setDashView(view.id)}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition-all duration-200 ease-out ${
                    dashView === view.id
                      ? "bg-background shadow-sm text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {view.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="p-5 md:p-10 max-w-[1400px] mx-auto">
          <Suspense fallback={<div className="p-8 text-sm text-muted-foreground">Loading…</div>}>
            <ManagementLeadCounts />
            <div className="mt-5"><AdminCommandCenter /></div>
          </Suspense>
        </div>
      </div>
    );
  }

  // Admin-only individual view uses the same sheet-backed dashboard as each sales rep.
  if ((dashView === "fresh" || dashView === "individual") && isAdmin) {
    return (
      <div className="p-5 md:p-10 max-w-[1400px] mx-auto space-y-5">
        <div className="inline-flex flex-wrap rounded-lg border bg-muted/40 p-1 gap-1" role="group" aria-label="Dashboard view">
          {availableViews.map(v => (
            <button key={v.id} onClick={() => setDashView(v.id)} aria-pressed={v.id === dashView}
              className={`px-4 py-1.5 rounded-md text-sm font-medium transition-all ${v.id === dashView ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              {v.label}
            </button>
          ))}
        </div>
        <SimpleSalesDashboard key={dashView} adminView teamDefault={dashView === "fresh"} />
      </div>
    );
  }

  // If viewing renewals, render the renewal dashboard inline
  if (dashView === "renewals") {
    return (
      <div className="min-h-full">
        {availableViews.length > 1 && (
          <div className="px-5 md:px-10 pt-4 max-w-[1400px] mx-auto">
            <div className="inline-flex rounded-lg border bg-muted/40 p-1 gap-1">
              {availableViews.map((v) => (
                <button
                  key={v.id}
                  onClick={() => setDashView(v.id)}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition-all duration-200 ease-out ${
                    dashView === v.id
                      ? "bg-background shadow-sm text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <Suspense fallback={<div className="p-8 text-sm text-muted-foreground">Loading…</div>}>
          <RenewalDashboardInline />
        </Suspense>
      </div>
    );
  }

  return (
    <div className="dash-canvas min-h-full">
      <div className="stagger relative p-5 md:p-10 max-w-[1400px] mx-auto space-y-5">
        {/* View switcher for admins */}
        {availableViews.length > 1 && (
          <div className="inline-flex rounded-lg border bg-muted/40 p-1 gap-1">
            {availableViews.map((v) => (
              <button
                key={v.id}
                onClick={() => setDashView(v.id)}
                className={`px-4 py-1.5 rounded-md text-sm font-medium transition-all duration-200 ease-out ${
                  dashView === v.id
                    ? "bg-background shadow-sm text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>
        )}
        {/* Personalized header — makes the salesperson feel ownership */}
        <div
          className="lift-in flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
          style={{ "--i": 0 } as React.CSSProperties}
        >
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">
              {profile?.full_name?.split(" ")[0] ?? "Your"}'s Dashboard
            </h1>
            <p className="text-sm text-muted-foreground">
              {dateLabel} · Your sales performance at a glance
            </p>
          </div>
          {/* Attendance LOGIN / LOGOUT right on Home, top right. */}
          <QuickPunch />
        </div>

        {isAdmin && <ManagementLeadCounts />}

        {/* Actions bar */}
        <div className="lift-in flex flex-wrap items-center justify-between gap-3" style={{ "--i": 1 } as React.CSSProperties}>
          <div className="flex items-center gap-3">
            <LivePulsePill />
          </div>
          {/* Two clusters, divided: things that change how the dashboard looks,
              then the actions that create records. Previously all six buttons sat
              in one undifferentiated row, so "Edit layout" read as equal in weight
              to "New Lead". */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                className="btn-elevate"
                onClick={() => setQuiet(!quiet)}
                title={quiet ? "Enable motion" : "Quiet / focus mode"}
                aria-pressed={quiet}
                aria-label={quiet ? "Enable animations" : "Enable quiet mode"}
              >
                {quiet ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                <span className="hidden sm:inline">{quiet ? "Quiet" : "Live"}</span>
              </Button>
              <AddWidgetPanel
                visible={visible}
                onChange={setVisible}
                kpis={kpis}
                onKpisChange={setKpis}
              />
              <Button
                variant={editing ? "default" : "outline"}
                size="sm"
                className="btn-elevate"
                onClick={() => setEditing((e) => !e)}
                aria-pressed={editing}
              >
                {editing ? (
                  <>
                    <Check className="h-4 w-4" /> Done
                  </>
                ) : (
                  <>
                    <LayoutDashboard className="h-4 w-4" />{" "}
                    <span className="hidden sm:inline">Edit layout</span>
                  </>
                )}
              </Button>
              {editing && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="btn-elevate"
                  onClick={() => {
                    resetWidgetLayout(user?.id ?? "anon");
                    window.location.reload();
                  }}
                >
                  <RotateCcw className="h-4 w-4" /> Reset
                </Button>
              )}
            </div>
            <div className="hidden sm:block h-6 w-px bg-border" aria-hidden="true" />
            <div className="flex items-center gap-2">
              <Suspense fallback={null}>
                <NewBookingDialog />
              </Suspense>
              <Button asChild size="sm" className="btn-elevate">
                <Link to="/leads/new">
                  <Plus className="h-4 w-4" /> New Lead
                </Link>
              </Button>
            </div>
          </div>
        </div>

        {/* Top KPI strip — configurable cards; drag to reorder in edit mode */}
        <div className="lift-in" style={{ "--i": 2 } as React.CSSProperties}>
          <KpiStrip pulseTick={pulseTick} editing={editing} kpis={kpis} onReorder={setKpis} />
        </div>

        {/* Hero of the Month leaderboard + monthly target.
            Sits directly under the KPI strip, ABOVE the widget grid, because
            this is the block the team actually opens the dashboard for. It has
            to stay outside the grid: the grid's widget order is per-user and
            draggable, so placing it in there could not guarantee it renders
            above the "% to this month's goal" hero widget. */}
        <div className="lift-in" style={{ "--i": 3 } as React.CSSProperties}>
          <HeroOfMonth />
        </div>

        {/* Customizable widget grid */}
        <div className="lift-in" style={{ "--i": 4 } as React.CSSProperties}>
        <Suspense
          fallback={
            <div className="grid gap-3 grid-cols-1 md:grid-cols-2 animate-pulse">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="h-64 rounded-xl bg-muted/40" />
              ))}
            </div>
          }
        >
          <WidgetGrid editing={editing} pulseTick={pulseTick} visible={visible} />
        </Suspense>
        </div>

        {/* The Pipeline board used to be embedded here. Removed: it duplicates
            the dedicated /pipeline route in the sidebar, and it pushed the
            dashboard's own content far above a very tall board. */}

        {/* Footer hint */}
        <p className="text-center text-[11px] text-muted-foreground/70 pt-2">
          Tip: tap "Widgets" to choose your stat cards, and "Edit layout" to drag stat cards and
          widgets into the order you want.
        </p>
      </div>
    </div>
  );
}
