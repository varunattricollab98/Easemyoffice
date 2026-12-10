import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { leadPeriodBounds } from "@/lib/lead-periods";
import { fetchAllReportRows } from "@/lib/report-pagination";
type SheetBooking = { booking_id: string; booking_date: string; lead_id: string | null; sales_amount: number | null; profit: number | null; vo_status: string | null };
// Reporting tables were added separately from the generated CRM types.
const reportingDb = supabase as any;

const LEAD_COST = 900;
const PERIODS = [{ id: "today", label: "Today" }, { id: "this_week", label: "This week" }, { id: "this_month", label: "This month" }, { id: "all", label: "Total (available history)" }] as const;
const money = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(value);
const istDate = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10);

export function SimpleSalesDashboard({ adminView = false }: { adminView?: boolean }) {
  const { user, profile, isAdmin, roles } = useAuth();
  const [selected, setSelected] = useState("");
  const canSelect = adminView && isAdmin;
  const agents = useQuery({
    queryKey: ["simple-sales-agents", user?.id],
    enabled: canSelect && !!user,
    queryFn: async () => {
      const roleRows = await fetchAllReportRows((from, to) => supabase.from("user_roles").select("user_id").eq("role", "sales").order("user_id").range(from, to));
      const profiles = await fetchAllReportRows((from, to) => supabase.from("profiles").select("id, full_name").order("id").range(from, to));
      const ids = new Set(roleRows.map(r => r.user_id));
      return profiles.filter(p => ids.has(p.id)).sort((a,b) => (a.full_name ?? "").localeCompare(b.full_name ?? ""));
    },
  });
  const uid = canSelect ? selected : user?.id;
  const allowed = canSelect || (!isAdmin && roles.includes("sales"));
  const stats = useQuery({
    queryKey: ["simple-sales-performance", user?.id, uid, "all-periods"],
    enabled: allowed && !!uid && !!user,
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!uid) throw new Error("Select a salesperson");
      const now = new Date();
      const { until } = leadPeriodBounds("today", now)!;
      const [activities, bookingRows, sync, undated, receivedLeads] = await Promise.all([
        fetchAllReportRows((start, end) => supabase.from("lead_activities").select("id, lead_id, type, title, created_at").eq("actor_id", uid).in("type", ["call", "whatsapp", "email", "followup"]).lt("created_at", until).order("id").range(start,end)),
        fetchAllReportRows<SheetBooking>((start,end) => reportingDb.from("fresh_sales_sheet_bookings").select("booking_id, booking_date, lead_id, sales_amount, profit, vo_status").eq("sales_agent_id", uid).lt("booking_date", istDate(until)).order("booking_id").range(start,end)),
        reportingDb.from("fresh_sales_sheet_sync_state").select("last_synced_at").eq("singleton",true).single(),
        reportingDb.from("fresh_sales_sheet_bookings").select("booking_id",{count:"exact",head:true}).eq("sales_agent_id",uid).is("booking_date",null),
        fetchAllReportRows((start,end) => supabase.from("leads").select("id, created_at").or(`assigned_to.eq.${uid},and(assigned_to.is.null,created_by.eq.${uid})`).lt("created_at",until).order("id").range(start,end)),
      ]);
      if (sync.error || undated.error || !sync.data?.last_synced_at) throw new Error("Booking sheet has not synced");
      const eligibleBookings = bookingRows.filter(b => !/^(cancelled|canceled)$/i.test(b.vo_status?.trim() ?? ""));
      const eligibleActivities = activities.filter(a => ["call","whatsapp","email"].includes(a.type) || (a.type === "followup" && a.title === "Follow-up completed"));
      const summarize = (from?: string, end = until) => {
        const inPeriod = (date: string) => (!from || Date.parse(date) >= Date.parse(from)) && Date.parse(date) < Date.parse(end);
        const bookings = eligibleBookings.filter(b => (!from || b.booking_date >= istDate(from)) && b.booking_date < istDate(end));
        const touches = eligibleActivities.filter(a => inPeriod(a.created_at));
        const received = receivedLeads.filter(l => inPeriod(l.created_at)).length;
        const handled = new Set(touches.map(a => a.lead_id).filter((id): id is string => typeof id === "string" && id.length > 0));
        const converted = new Set(bookings.map(b => b.lead_id).filter((id): id is string => typeof id === "string" && id.length > 0));
        converted.forEach(id => handled.add(id));
        return { received, catered: handled.size, converted: converted.size, bookings: bookings.length,
          sales: bookings.reduce((sum,b) => sum + Number(b.sales_amount ?? 0),0),
          profit: bookings.reduce((sum,b) => sum + Number(b.profit ?? 0),0),
          missingSales: bookings.filter(b => b.sales_amount == null).length,
          missingProfit: bookings.filter(b => b.profit == null).length,
          unlinked: bookings.filter(b => !b.lead_id).length };
      };
      const periods = PERIODS.map(p => ({...p, ...summarize(leadPeriodBounds(p.id, now)?.from)}));
      const local = new Date(now.getTime() + 330 * 60_000);
      const y = local.getUTCFullYear(), m = local.getUTCMonth(), day = local.getUTCDate();
      const boundary = (month: number, date = 1) => new Date(Date.UTC(y,month,date) - 330 * 60_000).toISOString();
      const months = Array.from({length:6}, (_,i) => {
        const month = m - 5 + i;
        const date = new Date(Date.UTC(y,month,1));
        return { id: date.toISOString().slice(0,7), label: new Intl.DateTimeFormat("en-IN",{month:"short",year:"2-digit",timeZone:"UTC"}).format(date), current: i===5, ...summarize(boundary(month), i===5 ? until : boundary(month+1)) };
      });
      const previousDays = new Date(Date.UTC(y,m,0)).getUTCDate();
      const previousMtd = summarize(boundary(m-1), boundary(m-1, Math.min(day,previousDays)+1));
      return { periods, months, previousMtd, undated: undated.count ?? 0, lastSynced: String(sync.data.last_synced_at) };
    },
  });
  if (!allowed) return null;
  const d = stats.data;
  const total = d?.periods.find(p => p.id === "all");
  const columns = [
    "Leads received", "Leads catered", "Leads converted", "Bookings", "Conversion rate",
    "Sales", "Profit", "Profit per booking", "Lead cost",
  ];
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h1 className="text-2xl font-semibold tracking-tight">{canSelect ? "Individual sales dashboard" : "My Sales Dashboard"}</h1><p className="text-sm text-muted-foreground">{canSelect ? "Select a salesperson" : `Welcome, ${profile?.full_name || "Sales"}`}</p></div>
        <div className="flex items-center gap-2 flex-wrap">
          {canSelect && <Select value={selected} onValueChange={setSelected}><SelectTrigger className="w-52"><SelectValue placeholder="Select salesperson" /></SelectTrigger><SelectContent>{agents.data?.map(p => <SelectItem key={p.id} value={p.id}>{p.full_name || p.id}</SelectItem>)}</SelectContent></Select>}
          <Button variant="ghost" size="icon" title="Refresh" aria-label="Refresh performance" disabled={!uid || stats.isFetching} onClick={() => stats.refetch()}><RefreshCw className={"h-4 w-4 "+(stats.isFetching?"animate-spin":"")} /></Button>
        </div>
      </div>
      {agents.isError && canSelect && <p className="text-sm text-destructive">Unable to load salespeople.</p>}
      {!uid ? <p className="text-sm text-muted-foreground">Choose a salesperson to view their figures.</p> : stats.isError ? <Card><CardContent className="p-4 text-sm text-destructive">Unable to load complete performance data. <Button variant="outline" size="sm" onClick={() => stats.refetch()}>Retry</Button></CardContent></Card> : !d ? <div className="h-64 rounded-xl border bg-muted/30 animate-pulse"/> : <>
        <Card className="rounded-xl shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-1">
            <h2 className="text-base font-semibold">Personal performance</h2>
            <span className="text-xs text-muted-foreground">India time</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] table-fixed text-sm tabular-nums">
              <thead className="bg-muted/40 text-muted-foreground"><tr>
                <th scope="col" className="w-[14%] text-left px-3 py-3 font-medium">Performance period</th>
                {columns.map(c => <th key={c} scope="col" className="text-right px-2 py-3 font-medium text-xs leading-tight whitespace-normal">{c}</th>)}
              </tr></thead>
              <tbody>
                {d.periods.map(p => {
                  const isTotal = p.id === "all";
                  const values = [
                    String(p.received), String(p.catered), String(p.converted), String(p.bookings),
                    p.catered ? (100*p.converted/p.catered).toFixed(1)+"%" : "—",
                    p.missingSales ? "Incomplete" : money(p.sales),
                    p.missingProfit ? "Incomplete" : money(p.profit),
                    p.missingProfit ? "Incomplete" : p.bookings ? money(p.profit/p.bookings) : "—",
                    money(p.received*LEAD_COST),
                  ];
                  return <tr key={p.id} className={isTotal ? "border-t-2 bg-primary/5 font-semibold" : "border-t hover:bg-muted/20"}>
                    <th scope="row" className="text-left px-3 py-2.5 text-sm font-semibold">{p.label}</th>
                    {values.map((v,i) => <td key={columns[i]} className={`text-right px-2 py-2.5 font-medium break-words ${v==="Incomplete"?"text-amber-600 text-xs":i===2||i===4||i===6?"text-emerald-600":""}`}>{v}</td>)}
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        </Card>
        {total && (total.missingSales > 0 || total.missingProfit > 0 || d.undated > 0) && <p className="text-xs text-amber-600">Sheet review: {total.missingSales} missing sales amounts, {total.missingProfit} missing profit amounts; {d.undated} undated booking(s) excluded.</p>}
        {Date.now() - new Date(d.lastSynced).getTime() > 60*60_000 && <p className="text-xs text-amber-600">Booking sheet data may be stale.</p>}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>Source: VO Sales FY 26-27 · Last synced: {new Date(d.lastSynced).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})}</span><details><summary className="cursor-pointer">How figures are calculated</summary><p className="mt-2 max-w-xl">Periods overlap; Total counts each unique lead once across available CRM activity and dated sheet history, not the sum of the rows. {total?.unlinked ?? 0} unlinked bookings contribute to bookings and financial figures, not conversions. Sales are recorded after TDS. Lead cost uses newly entered leads currently assigned to this salesperson, or created by them if unassigned, by creation date. Reassignment can change historical attribution. Lead cost is not deducted from profit. Undated and cancelled bookings are excluded.</p></details></div>
      </>}
    </section>
  );
}
