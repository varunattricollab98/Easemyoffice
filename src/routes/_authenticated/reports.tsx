import { fetchAllReportRows } from "@/lib/report-pagination";
import { LeadQualityReport } from "@/components/lead-quality-report";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Download, FileSpreadsheet, AlertTriangle, BarChart3, Users, Loader2,
  FileText, ExternalLink, Mail,
} from "lucide-react";
import { useAuth, type AppRole } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { useEffect, useMemo, useState } from "react";
import { format, startOfDay, startOfMonth, endOfMonth, startOfWeek, subMonths } from "date-fns";
import { STAGES, SERVICES, labelFor } from "@/lib/crm";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
// jsPDF + autotable are lazy-loaded on first export to keep them out of the
// reports route's initial chunk (~250KB minified saved on first paint).

export const Route = createFileRoute("/_authenticated/reports")({
  head: () => ({ meta: [{ title: "Reports — EaseMyOffice CRM" }] }),
  component: ReportsPage,
});

type Lead = {
  id: string; lead_code: string; client_name: string; mobile: string; email: string | null;
  company_name: string | null; service_required: string; stage: string; interest: string;
  score: number; assigned_to: string | null; created_by: string | null;
  next_follow_up_at: string | null; last_activity_at: string; created_at: string;
};
type FollowUp = {
  id: string; lead_id: string; owner_id: string | null; action: string;
  due_at: string; status: string; completed_at: string | null; created_at: string;
};
type Profile = { id: string; full_name: string | null; email: string | null; department: string | null };
type RoleRow = { user_id: string; role: AppRole };
type LeadActivity = { actor_id: string | null; type: string; created_at: string };
type Booking = {
  sales_agent_name: string;
  profit: number;
  total_amount: number;
  booking_date: string | null;
  created_at: string;
};

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadCSV(filename: string, rows: Record<string, unknown>[]) {
  if (!rows.length) { toast.info("No data to export"); return; }
  const headers = Object.keys(rows[0]);
  const body = [
    headers.join(","),
    ...rows.map((r) => headers.map((h) => csvEscape(r[h])).join(",")),
  ].join("\n");
  const blob = new Blob([`\uFEFF${body}`], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}
async function downloadPDF(filename: string, title: string, subtitle: string, headers: string[], rows: string[][]) {
  if (!rows.length) { toast.info("No data to export"); return; }
  toast.message("Preparing PDF…");
  // Defer to next tick so the toast paints before the heavy chunk loads/parses.
  await new Promise((r) => setTimeout(r, 0));
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  doc.setFontSize(16); doc.text(title, 40, 40);
  doc.setFontSize(10); doc.setTextColor(120); doc.text(subtitle, 40, 58);
  autoTable(doc, {
    startY: 78,
    head: [headers],
    body: rows,
    styles: { fontSize: 8, cellPadding: 4 },
    headStyles: { fillColor: [37, 99, 235], textColor: 255 },
    alternateRowStyles: { fillColor: [245, 247, 250] },
  });
  doc.save(filename);
}
const today = () => new Date().toISOString().slice(0, 10);

function ReportsPage() {
  const { isAdmin, loading: authLoading } = useAuth();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [leadActivities, setLeadActivities] = useState<LeadActivity[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);

  // Sales performance individual download
  const [individualPerson, setIndividualPerson] = useState<string>("all");

  // Global filters
  // Opens on the current month: all-time totals mixed every month together
  // and hid how the team is doing now. "All time" is still one click away.
  const [from, setFrom] = useState<string>(() => format(startOfMonth(new Date()), "yyyy-MM-dd"));
  const [to, setTo] = useState<string>(() => format(new Date(), "yyyy-MM-dd"));
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [serviceFilter, setServiceFilter] = useState<string>("all");

  // Productivity filters
  const [empFilter, setEmpFilter] = useState<string>("all");
  const [roleFilter, setRoleFilter] = useState<string>("all");

  useEffect(() => {
    if (authLoading || !isAdmin) return;
    let active = true;
    setLoading(true);
    setLoadError(false);
    (async () => {
      try {
        const [l, f, p, r, la, bk] = await Promise.all([
          fetchAllReportRows((from, to) => supabase.from("leads").select(
            "id, lead_code, client_name, mobile, email, company_name, service_required, stage, interest, score, assigned_to, created_by, next_follow_up_at, last_activity_at, created_at",
          ).order("id").range(from, to)),
          fetchAllReportRows((from, to) => supabase.from("follow_ups").select(
            "id, lead_id, owner_id, action, due_at, status, completed_at, created_at",
          ).order("id").range(from, to)),
          fetchAllReportRows((from, to) => supabase.from("profiles").select("id, full_name, email, department").order("id").range(from, to)),
          fetchAllReportRows((from, to) => supabase.from("user_roles").select("user_id, role").order("id").range(from, to)),
          fetchAllReportRows((from, to) => supabase.from("lead_activities").select("actor_id, type, created_at").order("id").range(from, to)),
          fetchAllReportRows((from, to) => supabase.from("bookings").select("sales_agent_name, profit, total_amount, booking_date, created_at").order("id").range(from, to)),
        ]);
        if (!active) return;
        setLeads(l as Lead[]);
        setFollowUps(f as FollowUp[]);
        setProfiles(p as Profile[]);
        setRoles(r as RoleRow[]);
        setLeadActivities(la as LeadActivity[]);
        setBookings(bk as Booking[]);
      } catch (error) {
        if (!active) return;
        console.error("Operational reports failed to load", error);
        setLoadError(true);
        toast.error("Could not load complete reports. Please retry.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [authLoading, isAdmin, reload]);

  const nameOf = (id: string | null) => {
    const p = profiles.find((x) => x.id === id);
    return p?.full_name || p?.email || "—";
  };
  const rolesOf = (uid: string) => roles.filter((r) => r.user_id === uid).map((r) => r.role);

  const fromTs = from ? new Date(from + "T00:00:00").getTime() : null;
  const toTs = to ? new Date(to + "T23:59:59").getTime() : null;

  // ---------------------------------------------------------------------------
  // Period shortcuts. Every section on this page already derives from the
  // From/To pair, so these only write into that pair rather than introducing a
  // second filtering mechanism — the aggregations below stay untouched.
  // ---------------------------------------------------------------------------
  const ymd = (d: Date) => format(d, "yyyy-MM-dd");

  // Last 12 months, newest first, so a specific month can be picked directly
  // instead of typing both ends of its range.
  //
  // Deliberately NOT useMemo: everything from here down sits after this
  // component's `isAdmin` early return, so adding another hook here would be a
  // conditionally-called hook. Building 12 objects per render costs nothing.
  const monthOptions = Array.from({ length: 12 }, (_, i) => {
    const m = subMonths(startOfMonth(new Date()), i);
    return {
      value: format(m, "yyyy-MM"),
      label: format(m, "MMM yyyy"),
      from: ymd(startOfMonth(m)),
      // The current month runs to today, so picking it equals "This month".
      to: i === 0 ? ymd(new Date()) : ymd(endOfMonth(m)),
    };
  });

  // Derived, not stored: whichever month's bounds exactly match the current
  // From/To is the selected one. Keeps the dropdown honest when the date inputs
  // are edited by hand or another shortcut is used.
  const selectedMonth =
    monthOptions.find((m) => m.from === from && m.to === to)?.value ??
    (from || to ? "custom" : "any");

  const applyRange = (f: string, t: string) => {
    setFrom(f);
    setTo(t);
  };

  // NOTE: named todayDate, not `today` — a module-level `today()` helper already
  // exists and is called elsewhere in this component, so shadowing it here would
  // break those calls.
  const todayDate = new Date();
  const PERIOD_SHORTCUTS: { id: string; label: string; from: string; to: string }[] = [
    { id: "today", label: "Today", from: ymd(startOfDay(todayDate)), to: ymd(todayDate) },
    // Monday-first: the Indian business week, where date-fns defaults to Sunday.
    {
      id: "week",
      label: "This week",
      from: ymd(startOfWeek(todayDate, { weekStartsOn: 1 })),
      to: ymd(todayDate),
    },
    { id: "month", label: "This month", from: ymd(startOfMonth(todayDate)), to: ymd(todayDate) },
    {
      id: "last_month",
      label: "Last month",
      from: ymd(startOfMonth(subMonths(todayDate, 1))),
      to: ymd(endOfMonth(subMonths(todayDate, 1))),
    },
  ];

  const inDateRange = (iso: string | null | undefined) => {
    if (!iso) return true;
    const t = new Date(iso).getTime();
    if (fromTs && t < fromTs) return false;
    if (toTs && t > toTs) return false;
    return true;
  };

  // Filtered datasets
  const leadsF = useMemo(() => leads.filter((l) => {
    if (!inDateRange(l.created_at)) return false;
    if (stageFilter !== "all" && l.stage !== stageFilter) return false;
    if (serviceFilter !== "all" && l.service_required !== serviceFilter) return false;
    return true;
  }), [leads, fromTs, toTs, stageFilter, serviceFilter]);

  const followUpsF = useMemo(() => followUps.filter((f) => {
    if (!inDateRange(f.due_at)) return false;
    if (stageFilter !== "all" || serviceFilter !== "all") {
      const lead = leads.find((l) => l.id === f.lead_id);
      if (!lead) return false;
      if (stageFilter !== "all" && lead.stage !== stageFilter) return false;
      if (serviceFilter !== "all" && lead.service_required !== serviceFilter) return false;
    }
    return true;
  }), [followUps, leads, fromTs, toTs, stageFilter, serviceFilter]);

  const now = Date.now();
  const periodLabel = `${from || "all time"} → ${to || "today"}`;

  // Build name-to-id map for matching bookings (bookings use sales_agent_name not user_id)
  const nameToIdMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of profiles) {
      if (p.full_name) map.set(p.full_name.trim().toLowerCase(), p.id);
      if (p.email) map.set(p.email.trim().toLowerCase(), p.id);
    }
    return map;
  }, [profiles]);

  // Filtered lead activities and bookings for the selected date range
  const activitiesF = useMemo(
    () => leadActivities.filter((a) => inDateRange(a.created_at)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [leadActivities, fromTs, toTs],
  );
  // Bookings belong to the month they were booked in (booking_date), not the
  // day the row was created — sheet-imported bookings were all created on the
  // import date, which would pile every old booking into one month.
  const bookingsF = useMemo(
    () =>
      bookings.filter((b) => {
        const d = b.booking_date ?? b.created_at?.slice(0, 10);
        if (!d) return true;
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookings, fromTs, toTs],
  );

  // Sales Performance aggregation
  const salesPerformance = useMemo(() => {
    type PerfStats = {
      uid: string; name: string; calls: number; emails: number; whatsapp: number;
      stageChanges: number; followupsDone: number; leadsCreated: number;
      bookingsCount: number; revenue: number;
    };
    const statsMap = new Map<string, PerfStats>();
    const getStats = (uid: string): PerfStats => {
      if (!statsMap.has(uid)) {
        const p = profiles.find((x) => x.id === uid);
        statsMap.set(uid, {
          uid, name: p?.full_name || p?.email || uid.slice(0, 8),
          calls: 0, emails: 0, whatsapp: 0, stageChanges: 0,
          followupsDone: 0, leadsCreated: 0, bookingsCount: 0, revenue: 0,
        });
      }
      return statsMap.get(uid)!;
    };

    // Count activities by type
    for (const a of activitiesF) {
      if (!a.actor_id) continue;
      const s = getStats(a.actor_id);
      if (a.type === "call") s.calls++;
      else if (a.type === "email") s.emails++;
      else if (a.type === "whatsapp") s.whatsapp++;
      else if (a.type === "stage_change") s.stageChanges++;
    }

    // Follow-ups done
    for (const f of followUpsF) {
      if (f.status === "completed" && f.owner_id) {
        getStats(f.owner_id).followupsDone++;
      }
    }

    // Leads created
    for (const l of leadsF) {
      if (l.created_by) getStats(l.created_by).leadsCreated++;
    }

    // Bookings (matched by sales_agent_name)
    for (const b of bookingsF) {
      if (b.sales_agent_name) {
        const uid = nameToIdMap.get(b.sales_agent_name.trim().toLowerCase());
        if (uid) {
          const s = getStats(uid);
          s.bookingsCount++;
          s.revenue += Number(b.profit) || 0;
        }
      }
    }

    // Convert to array, calculate closing rate & rank
    const arr = Array.from(statsMap.values())
      .filter((s) => s.calls > 0 || s.emails > 0 || s.whatsapp > 0 || s.followupsDone > 0 || s.leadsCreated > 0 || s.bookingsCount > 0)
      .map((s) => ({
        ...s,
        closingRate: s.leadsCreated > 0 ? ((s.bookingsCount / s.leadsCreated) * 100).toFixed(1) + "%" : "0%",
        closingRateNum: s.leadsCreated > 0 ? (s.bookingsCount / s.leadsCreated) * 100 : 0,
      }))
      .sort((a, b) => {
        // Sort by revenue desc, then bookings, then closing rate
        if (b.revenue !== a.revenue) return b.revenue - a.revenue;
        if (b.bookingsCount !== a.bookingsCount) return b.bookingsCount - a.bookingsCount;
        return b.closingRateNum - a.closingRateNum;
      });

    return arr.map((s, i) => ({
      user_id: s.uid,
      name: s.name,
      calls: s.calls,
      emails: s.emails,
      whatsapp: s.whatsapp,
      stage_moves: s.stageChanges,
      followups_done: s.followupsDone,
      leads_created: s.leadsCreated,
      bookings: s.bookingsCount,
      revenue: s.revenue,
      closing_rate: s.closingRate,
      rank: i + 1,
    }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles, activitiesF, followUpsF, leadsF, bookingsF, nameToIdMap]);

  // KPIs
  const totalLeads = leadsF.length;
  const won = leadsF.filter((l) => l.stage === "completed").length;
  const lost = leadsF.filter((l) => l.stage === "lost").length;
  const conversionRate = totalLeads ? ((won / totalLeads) * 100).toFixed(1) + "%" : "0%";

  // Overdue follow-ups
  const overdue = useMemo(() => followUpsF
    .filter((f) => f.status === "pending" && f.due_at && new Date(f.due_at).getTime() < now)
    .map((f) => {
      const lead = leads.find((l) => l.id === f.lead_id);
      const overdueHrs = Math.round((now - new Date(f.due_at).getTime()) / 3.6e6);
      return {
        lead_id: lead?.id ?? "",
        lead_code: lead?.lead_code ?? "",
        client_name: lead?.client_name ?? "",
        mobile: lead?.mobile ?? "",
        company: lead?.company_name ?? "",
        service: labelFor(SERVICES, lead?.service_required),
        stage: labelFor(STAGES, lead?.stage),
        interest: lead?.interest ?? "",
        score: lead?.score ?? 0,
        action: f.action,
        due_at: new Date(f.due_at).toLocaleString(),
        overdue_hours: overdueHrs,
        owner: nameOf(f.owner_id),
        assigned_to: nameOf(lead?.assigned_to ?? null),
      };
    })
    .sort((a, b) => b.overdue_hours - a.overdue_hours),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [followUpsF]);

  // Pipeline health
  const pipelineHealth = STAGES.map((s) => {
    const inStage = leadsF.filter((l) => l.stage === s.id);
    const hot = inStage.filter((l) => l.interest === "hot").length;
    const stale = inStage.filter((l) => (now - new Date(l.last_activity_at).getTime()) / 8.64e7 > 7).length;
    const overdueCount = inStage.filter((l) => l.next_follow_up_at && new Date(l.next_follow_up_at).getTime() < now).length;
    return {
      stage_id: s.id,
      stage: s.label,
      total_leads: inStage.length,
      hot_leads: hot,
      overdue_followups: overdueCount,
      stale_over_7_days: stale,
      avg_score: inStage.length ? Math.round(inStage.reduce((a, b) => a + (b.score || 0), 0) / inStage.length) : 0,
    };
  });

  // Productivity (filtered)
  const productivity = useMemo(() => {
    const candidates = profiles.filter((p) => {
      if (empFilter !== "all" && p.id !== empFilter) return false;
      if (roleFilter !== "all" && !rolesOf(p.id).includes(roleFilter as AppRole)) return false;
      return true;
    });
    return candidates.map((p) => {
      const myLeads = leadsF.filter((l) => l.assigned_to === p.id);
      const myFus = followUpsF.filter((f) => f.owner_id === p.id);
      const completed = myFus.filter((f) => f.status === "completed").length;
      const overdueFu = myFus.filter((f) => f.status === "pending" && f.due_at && new Date(f.due_at).getTime() < now).length;
      const wonByMe = myLeads.filter((l) => l.stage === "completed").length;
      const lostByMe = myLeads.filter((l) => l.stage === "lost").length;
      const hotByMe = myLeads.filter((l) => l.interest === "hot").length;
      const userRoles = rolesOf(p.id).join(", ") || "—";
      return {
        user_id: p.id,
        employee: p.full_name || p.email || p.id.slice(0, 8),
        email: p.email ?? "",
        role: userRoles,
        department: p.department ?? "",
        assigned_leads: myLeads.length,
        hot_leads: hotByMe,
        followups_total: myFus.length,
        followups_completed: completed,
        followups_overdue: overdueFu,
        conversions_won: wonByMe,
        lost: lostByMe,
        win_rate: myLeads.length > 0 ? ((wonByMe / myLeads.length) * 100).toFixed(1) + "%" : "0%",
      };
    }).filter((r) => r.assigned_leads > 0 || r.followups_total > 0)
      .sort((a, b) => b.conversions_won - a.conversions_won);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles, roles, leadsF, followUpsF, empFilter, roleFilter]);

  // Compact month filter repeated in the per-person panels, so the period is
  // visible and changeable right where the numbers are. It drives the same
  // From/To as the filter card at the top, so every section stays in sync.
  const periodBar = (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        value={selectedMonth}
        onValueChange={(v) => {
          if (v === "any") {
            applyRange("", "");
            return;
          }
          const m = monthOptions.find((o) => o.value === v);
          if (m) applyRange(m.from, m.to);
        }}
      >
        <SelectTrigger className="h-8 w-[140px] text-xs">
          <SelectValue placeholder="Custom range" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="any">All time</SelectItem>
          {monthOptions.map((m) => (
            <SelectItem key={m.value} value={m.value}>
              {m.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {[
        PERIOD_SHORTCUTS.find((p) => p.id === "month")!,
        PERIOD_SHORTCUTS.find((p) => p.id === "last_month")!,
      ].map((p) => (
        <Button
          key={p.id}
          size="sm"
          className="h-8 text-xs"
          variant={from === p.from && to === p.to ? "default" : "outline"}
          onClick={() => applyRange(p.from, p.to)}
        >
          {p.label}
        </Button>
      ))}
      <Button
        size="sm"
        className="h-8 text-xs"
        variant={!from && !to ? "default" : "outline"}
        onClick={() => applyRange("", "")}
      >
        All time
      </Button>
      <span className="text-[11px] text-muted-foreground">{periodLabel}</span>
    </div>
  );
  const periodSlug = from || to ? `${from || "start"}_to_${to || "today"}` : "all-time";

  if (!authLoading && !isAdmin) return <Navigate to="/dashboard" />;
  if (loadError) return <div className="p-8 space-y-3"><h1 className="text-xl font-semibold">Unable to load complete reports</h1><p className="text-muted-foreground text-sm">Partial totals are not displayed. Please retry.</p><Button onClick={() => { setLoadError(false); setLoading(true); setReload(n => n+1); }}>Retry</Button></div>;
  if (loading || authLoading) {
    return (
      <div className="p-8 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const stripIds = <T extends Record<string, unknown>>(rows: T[]) =>
    rows.map((r) => {
      const { lead_id: _l, user_id: _u, stage_id: _s, ...rest } = r as Record<string, unknown>;
      void _l; void _u; void _s;
      return rest;
    });

  return (
    <div className="p-5 md:p-10 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Operational Reports</h1>
          <p className="text-[11px] text-muted-foreground/70 mt-1">
            Filter, export, and email reports. Period: <span className="font-medium">{periodLabel}</span>
          </p>
        </div>
        <Button asChild variant="outline" className="transition-all duration-200 ease-out hover:shadow-sm">
          <Link to="/settings"><Mail className="h-4 w-4 mr-2" />Email schedules</Link>
        </Button>
      </div>

      <LeadQualityReport />

      {/* Global filters */}
      <Card className="shadow-sm">
        <CardContent className="p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
          {/* Period shortcuts — these just set the From/To pair below. Spans the
            full grid width so the existing filter fields keep their layout. */}
          <div className="col-span-2 md:col-span-4 flex flex-wrap items-end gap-2">
            <div>
              <Label className="text-xs">Month</Label>
              <Select
                value={selectedMonth}
                onValueChange={(v) => {
                  if (v === "any") {
                    applyRange("", "");
                    return;
                  }
                  const m = monthOptions.find((o) => o.value === v);
                  if (m) applyRange(m.from, m.to);
                }}
              >
                <SelectTrigger className="w-[150px]">
                  <SelectValue placeholder="Custom range" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="any">All time</SelectItem>
                  {monthOptions.map((m) => (
                    <SelectItem key={m.value} value={m.value}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {PERIOD_SHORTCUTS.map((p) => (
                <Button
                  key={p.id}
                  size="sm"
                  variant={from === p.from && to === p.to ? "default" : "outline"}
                  onClick={() => applyRange(p.from, p.to)}
                >
                  {p.label}
                </Button>
              ))}
              <Button
                size="sm"
                variant={!from && !to ? "default" : "outline"}
                onClick={() => applyRange("", "")}
              >
                All time
              </Button>
            </div>
            <span className="ml-auto text-xs text-muted-foreground">Showing {periodLabel}</span>
          </div>

          <div>
            <Label className="text-xs">From</Label>
            <Input type="date" className="focus:ring-2 ring-primary/20 transition-all duration-200 ease-out" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input type="date" className="focus:ring-2 ring-primary/20 transition-all duration-200 ease-out" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">Stage</Label>
            <Select value={stageFilter} onValueChange={setStageFilter}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All stages</SelectItem>
                {STAGES.map((s) => <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Service</Label>
            <Select value={serviceFilter} onValueChange={setServiceFilter}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All services</SelectItem>
                {SERVICES.map((s) => <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* KPI strip with drill-down */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <KpiLink label="Total Leads" value={totalLeads} to="/leads" search={{ stage: stageFilter, service: serviceFilter }} />
        <KpiLink label="Won" value={won} tone="success" to="/leads" search={{ stage: "completed", service: serviceFilter }} />
        <KpiLink label="Lost" value={lost} tone="danger" to="/leads" search={{ stage: "lost", service: serviceFilter }} />
        <KpiLink label="Conversion" value={conversionRate} tone="primary" to="/leads" search={{ stage: "completed", service: serviceFilter }} />
      </div>

      {/* Overdue */}
      <ReportCard
        icon={<AlertTriangle className="h-5 w-5 text-amber-500" />}
        title="Overdue Follow-ups"
        description="All pending follow-ups past due date, sorted by most overdue."
        count={overdue.length} countLabel="overdue" countTone="danger"
        onCSV={() => downloadCSV(`overdue-followups-${today()}.csv`, stripIds(overdue))}
        onPDF={() => downloadPDF(
          `overdue-followups-${today()}.pdf`,
          "Overdue Follow-ups", `Period: ${periodLabel}`,
          ["Lead", "Client", "Action", "Owner", "Stage", "Overdue (hrs)"],
          overdue.map((r) => [r.lead_code, r.client_name, r.action, r.owner, r.stage, String(r.overdue_hours)]),
        )}
      >
        <PreviewTable
          headers={["Lead", "Client", "Action", "Owner", "Overdue", ""]}
          rows={overdue.slice(0, 6).map((r) => [
            r.lead_code, r.client_name, r.action, r.owner,
            `${r.overdue_hours}h`,
            <Link key={r.lead_id} to="/leads/$id" params={{ id: r.lead_id }} className="text-primary hover:underline inline-flex items-center gap-1">
              Open <ExternalLink className="h-3 w-3" />
            </Link>,
          ])}
        />
      </ReportCard>

      {/* Pipeline health */}
      <ReportCard
        icon={<BarChart3 className="h-5 w-5 text-primary" />}
        title="Pipeline Health"
        description="Lead counts, hot leads, overdue follow-ups, and stale leads per stage."
        count={STAGES.length} countLabel="stages"
        onCSV={() => downloadCSV(`pipeline-health-${today()}.csv`, stripIds(pipelineHealth))}
        onPDF={() => downloadPDF(
          `pipeline-health-${today()}.pdf`,
          "Pipeline Health", `Period: ${periodLabel}`,
          ["Stage", "Total", "Hot", "Overdue FU", "Stale 7d+", "Avg Score"],
          pipelineHealth.map((r) => [r.stage, String(r.total_leads), String(r.hot_leads), String(r.overdue_followups), String(r.stale_over_7_days), String(r.avg_score)]),
        )}
      >
        <PreviewTable
          headers={["Stage", "Total", "Hot", "Overdue", "Stale 7d+", ""]}
          rows={pipelineHealth.map((r) => [
            r.stage, String(r.total_leads), String(r.hot_leads),
            String(r.overdue_followups), String(r.stale_over_7_days),
            <Link key={r.stage_id} to="/leads" search={{ stage: r.stage_id }} className="text-primary hover:underline inline-flex items-center gap-1">
              View <ExternalLink className="h-3 w-3" />
            </Link>,
          ])}
        />
      </ReportCard>

      {/* Sales Performance */}
      <Card className="shadow-sm">
        <CardHeader className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-lg">
              <BarChart3 className="h-5 w-5 text-blue-500" /> Sales Performance
              <Badge variant="secondary" className="rounded-full">{salesPerformance.length} salespeople</Badge>
            </CardTitle>
            <CardDescription className="text-[11px] text-muted-foreground/70">Per-salesperson activity breakdown with revenue and closing rate.</CardDescription>
            <div className="mt-2">{periodBar}</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="transition-all duration-200 ease-out hover:shadow-sm" onClick={() => {
              const rows = salesPerformance.map(({ user_id: _, ...rest }) => rest);
              downloadCSV(`sales-performance-full-team-${periodSlug}.csv`, rows);
            }}>
              📥 Download Full Team
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* Individual download */}
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-56">
              <Label className="text-xs">Select Person</Label>
              <Select value={individualPerson} onValueChange={setIndividualPerson}>
                <SelectTrigger><SelectValue placeholder="Pick a person" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">-- Select person --</SelectItem>
                  {salesPerformance.map((p) => (
                    <SelectItem key={p.user_id} value={p.user_id}>{p.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              variant="outline"
              className="transition-all duration-200 ease-out hover:shadow-sm"
              disabled={individualPerson === "all"}
              onClick={() => {
                const person = salesPerformance.find((p) => p.user_id === individualPerson);
                if (!person) return;
                const { user_id: _, ...rest } = person;
                downloadCSV(`sales-performance-${person.name.replace(/\s+/g, "_")}-${periodSlug}.csv`, [rest]);
              }}
            >
              📥 Download Individual
            </Button>
          </div>

          {/* Preview table: top performers */}
          {salesPerformance.length === 0 ? (
            <div className="text-sm text-muted-foreground py-4 flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4" /> No sales performance data for this period.
            </div>
          ) : (
            <PreviewTable
              headers={["#", "Name", "Calls", "Emails", "WhatsApp", "Leads", "Bookings", "Revenue", "Closing %"]}
              rows={salesPerformance.slice(0, 10).map((r) => [
                String(r.rank),
                r.name,
                String(r.calls),
                String(r.emails),
                String(r.whatsapp),
                String(r.leads_created),
                String(r.bookings),
                `₹${r.revenue.toLocaleString("en-IN")}`,
                r.closing_rate,
              ])}
            />
          )}
        </CardContent>
      </Card>

      {/* Productivity with extra filters */}
      <Card className="shadow-sm">
        <CardHeader className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-lg">
              <Users className="h-5 w-5 text-emerald-500" /> Department Productivity
              <Badge variant="secondary" className="rounded-full">{productivity.length} employees</Badge>
            </CardTitle>
            <CardDescription className="text-[11px] text-muted-foreground/70">Filter by employee or role and export the filtered set.</CardDescription>
            <div className="mt-2">{periodBar}</div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" className="transition-all duration-200 ease-out hover:shadow-sm" onClick={() =>
              downloadCSV(`team-productivity-${periodSlug}.csv`, stripIds(productivity))
            }>
              <Download className="h-4 w-4 mr-2" /> CSV
            </Button>
            <Button variant="outline" className="transition-all duration-200 ease-out hover:shadow-sm" onClick={() => downloadPDF(
              `team-productivity-${periodSlug}.pdf`,
              "Department Productivity", `Period: ${periodLabel}`,
              ["Employee", "Role", "Leads", "Hot", "FU Done", "FU Overdue", "Won", "Win %"],
              productivity.map((r) => [r.employee, r.role, String(r.assigned_leads), String(r.hot_leads), String(r.followups_completed), String(r.followups_overdue), String(r.conversions_won), r.win_rate]),
            )}>
              <FileText className="h-4 w-4 mr-2" /> PDF
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <Select value={empFilter} onValueChange={setEmpFilter}>
              <SelectTrigger><SelectValue placeholder="Employee" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All employees</SelectItem>
                {profiles.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.full_name || p.email}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={roleFilter} onValueChange={setRoleFilter}>
              <SelectTrigger><SelectValue placeholder="Role" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All roles</SelectItem>
                {(["admin","sales","documentation","accounts","renewals","bd"] as AppRole[]).map((r) => (
                  <SelectItem key={r} value={r}>{r}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {productivity.length === 0 ? (
            <div className="text-sm text-muted-foreground py-4 flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4" /> No matching records.
            </div>
          ) : (
            <PreviewTable
              headers={["Employee", "Role", "Leads", "FU Done", "Overdue", "Won", "Win %", ""]}
              rows={productivity.map((r) => [
                r.employee, r.role, String(r.assigned_leads),
                String(r.followups_completed), String(r.followups_overdue),
                String(r.conversions_won), r.win_rate,
                <Link key={r.user_id} to="/leads" search={{ owner: r.user_id }} className="text-primary hover:underline inline-flex items-center gap-1">
                  Leads <ExternalLink className="h-3 w-3" />
                </Link>,
              ])}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function KpiLink({ label, value, tone, to, search }: {
  label: string; value: string | number; tone?: "primary" | "success" | "danger";
  to: string; search?: Record<string, string>;
}) {
  const toneCls =
    tone === "success" ? "text-emerald-600 dark:text-emerald-400" :
    tone === "danger" ? "text-rose-600 dark:text-rose-400" :
    tone === "primary" ? "text-primary" : "text-foreground";
  return (
    <Link to={to} search={search as never} className="block">
      <Card className="hover:border-primary/50 transition-all duration-200 ease-out shadow-sm hover:shadow-md rounded-xl">
        <CardContent className="p-4">
          <div className="flex items-center justify-between">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
            <ExternalLink className="h-3 w-3 text-muted-foreground" />
          </div>
          <div className={`text-2xl font-bold mt-1 ${toneCls}`}>{value}</div>
        </CardContent>
      </Card>
    </Link>
  );
}

function ReportCard(props: {
  icon: React.ReactNode; title: string; description: string;
  count: number; countLabel: string; countTone?: "danger";
  onCSV: () => void; onPDF: () => void;
  children: React.ReactNode;
}) {
  return (
    <Card className="shadow-sm">
      <CardHeader className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-lg">
            {props.icon} {props.title}
            <Badge variant={props.countTone === "danger" ? "destructive" : "secondary"} className="rounded-full">
              {props.count} {props.countLabel}
            </Badge>
          </CardTitle>
          <CardDescription className="text-[11px] text-muted-foreground/70">{props.description}</CardDescription>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" className="transition-all duration-200 ease-out hover:shadow-sm" onClick={props.onCSV}><Download className="h-4 w-4 mr-2" /> CSV</Button>
          <Button variant="outline" className="transition-all duration-200 ease-out hover:shadow-sm" onClick={props.onPDF}><FileText className="h-4 w-4 mr-2" /> PDF</Button>
        </div>
      </CardHeader>
      <CardContent>
        {props.count === 0 ? (
          <div className="text-sm text-muted-foreground flex items-center gap-2 py-4">
            <FileSpreadsheet className="h-4 w-4" /> No records.
          </div>
        ) : props.children}
      </CardContent>
    </Card>
  );
}

function PreviewTable({ headers, rows }: { headers: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50">
          <tr>
            {headers.map((h, i) => (
              <th key={i} className="text-left px-3 py-2 font-medium text-muted-foreground">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t">
              {r.map((c, j) => (
                <td key={j} className="px-3 py-2 truncate max-w-[200px]">{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
