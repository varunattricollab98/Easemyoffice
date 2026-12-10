import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Users, UserCheck, BriefcaseBusiness, Percent, IndianRupee, TrendingUp, Wallet, Calculator, RefreshCw } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { leadPeriodBounds, type LeadPeriod } from "@/lib/lead-periods";
import { fetchAllReportRows } from "@/lib/report-pagination";
type SheetBooking = { booking_id: string; lead_id: string | null; sales_amount: number | null; profit: number | null; vo_status: string | null };
// Reporting tables were added separately from the generated CRM types.
const reportingDb = supabase as any;

const LEAD_COST = 900;
const PERIODS = [{ id: "today", label: "Today" }, { id: "this_week", label: "This week" }, { id: "this_month", label: "This month" }] as const;
const money = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(value);
const istDate = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10);

export function SimpleSalesDashboard({ adminView = false }: { adminView?: boolean }) {
  const { user, profile, isAdmin, roles } = useAuth();
  const [period, setPeriod] = useState<LeadPeriod>("this_month");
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
    queryKey: ["simple-sales-performance", user?.id, uid, period],
    enabled: allowed && !!uid && !!user,
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!uid) throw new Error("Select a salesperson");
      const { from, until } = leadPeriodBounds(period)!;
      const [activities, bookingRows, sync, undated] = await Promise.all([
        fetchAllReportRows((start, end) => supabase.from("lead_activities").select("id, lead_id, type, title").eq("actor_id", uid).gte("created_at", from).lt("created_at", until).order("id").range(start,end)),
        fetchAllReportRows<SheetBooking>((start,end) => reportingDb.from("fresh_sales_sheet_bookings").select("booking_id, lead_id, sales_amount, profit, vo_status").eq("sales_agent_id", uid).gte("booking_date", istDate(from)).lt("booking_date", istDate(until)).order("booking_id").range(start,end)),
        reportingDb.from("fresh_sales_sheet_sync_state").select("last_synced_at").eq("singleton",true).single(),
        reportingDb.from("fresh_sales_sheet_bookings").select("booking_id",{count:"exact",head:true}).eq("sales_agent_id",uid).is("booking_date",null),
      ]);
      if (sync.error || undated.error || !sync.data?.last_synced_at) throw new Error("Booking sheet has not synced");
      const bookings = bookingRows.filter(b => !/^(cancelled|canceled)$/i.test(b.vo_status?.trim() ?? ""));
      const handled = new Set(activities.filter(a => ["call","whatsapp","email"].includes(a.type) || (a.type === "followup" && a.title === "Follow-up completed")).map(a => a.lead_id).filter((id): id is string => typeof id === "string" && id.length > 0));
      const converted = new Set(bookings.map(b => b.lead_id).filter((id): id is string => typeof id === "string" && id.length > 0));
      converted.forEach(id => handled.add(id));
      const missingSales = bookings.filter(b => b.sales_amount == null).length;
      const missingProfit = bookings.filter(b => b.profit == null).length;
      const sales = bookings.reduce((sum,b) => sum + Number(b.sales_amount ?? 0),0);
      const profit = bookings.reduce((sum,b) => sum + Number(b.profit ?? 0),0);
      return { catered: handled.size, converted: converted.size, bookings: bookings.length, sales, profit, missingSales, missingProfit, undated: undated.count ?? 0, lastSynced: String(sync.data.last_synced_at), unlinked: bookings.filter(b => !b.lead_id).length };
    },
  });
  if (!allowed) return null;
  const d = stats.data;
  const cards = d ? [
    { label: "Leads catered", value: String(d.catered), icon: Users, color: "text-blue-600" },
    { label: "Leads converted", value: String(d.converted), icon: UserCheck, color: "text-emerald-600" },
    { label: "Total bookings", value: String(d.bookings), icon: BriefcaseBusiness, color: "text-blue-600" },
    { label: "Conversion rate", value: d.catered ? (100*d.converted/d.catered).toFixed(1)+"%" : "—", icon: Percent, color: "text-emerald-600" },
    { label: "Total sales", value: d.missingSales ? "Incomplete" : money(d.sales), icon: IndianRupee, color: "text-blue-600" },
    { label: "Total profit", value: d.missingProfit ? "Incomplete" : money(d.profit), icon: TrendingUp, color: "text-emerald-600" },
    { label: "Profit per booking", value: d.missingProfit ? "Incomplete" : d.bookings ? money(d.profit/d.bookings) : "—", icon: Wallet, color: "text-violet-600" },
    { label: "Cost of catered leads", value: money(d.catered*LEAD_COST), icon: Calculator, color: "text-amber-600", hint: d.catered+" leads × "+money(LEAD_COST) },
  ] : [];
  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-2xl font-semibold tracking-tight">{canSelect ? "Individual sales dashboard" : "My Sales Dashboard"}</h1><p className="text-sm text-muted-foreground">{canSelect ? "Select a salesperson" : `Welcome, ${profile?.full_name || "Sales"}`}</p></div>
        <div className="flex items-center gap-2 flex-wrap">
          {canSelect && <Select value={selected} onValueChange={setSelected}><SelectTrigger className="w-52"><SelectValue placeholder="Select salesperson" /></SelectTrigger><SelectContent>{agents.data?.map(p => <SelectItem key={p.id} value={p.id}>{p.full_name || p.id}</SelectItem>)}</SelectContent></Select>}
          <div className="inline-flex rounded-full border bg-muted/40 p-1 gap-1">{PERIODS.map(p => <Button key={p.id} size="sm" className="rounded-full" variant={p.id === period ? "default" : "ghost"} onClick={() => setPeriod(p.id)}>{p.label}</Button>)}</div>
          <Button variant="ghost" size="icon" title="Refresh" aria-label="Refresh performance" disabled={!uid || stats.isFetching} onClick={() => stats.refetch()}><RefreshCw className={"h-4 w-4 "+(stats.isFetching?"animate-spin":"")} /></Button>
        </div>
      </div>
      {agents.isError && canSelect && <p className="text-sm text-destructive">Unable to load salespeople.</p>}
      {!uid ? <p className="text-sm text-muted-foreground">Choose a salesperson to view their figures.</p> : stats.isError ? <Card><CardContent className="p-5 text-sm text-destructive">Unable to load complete performance data. <Button variant="outline" size="sm" onClick={() => stats.refetch()}>Retry</Button></CardContent></Card> : !d ? <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">{Array.from({length:8},(_,i)=><div key={i} className="h-28 rounded-2xl border bg-muted/30 animate-pulse"/>)}</div> : <>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">{cards.map(k => <Card key={k.label} className="rounded-2xl shadow-sm"><CardContent className="p-4 md:p-5 space-y-3"><div className="flex justify-between items-center gap-2"><span className="text-xs md:text-sm font-medium text-muted-foreground">{k.label}</span><k.icon className={`h-5 w-5 shrink-0 ${k.color}`}/></div><div className="text-xl md:text-2xl font-semibold tabular-nums break-words">{k.value}</div>{k.hint && <div className="text-xs text-muted-foreground">{k.hint}</div>}</CardContent></Card>)}</div>
        {(d.missingSales > 0 || d.missingProfit > 0 || d.undated > 0) && <p className="text-sm text-amber-600">Sheet data needs review: {d.missingSales} missing sales amounts, {d.missingProfit} missing profit amounts in this period; {d.undated} undated booking(s) excluded from date filters.</p>}
        {Date.now() - new Date(d.lastSynced).getTime() > 60*60_000 && <p className="text-sm text-amber-600">Booking sheet data may be stale. Last synchronization was over an hour ago.</p>}
        <p className="text-xs text-muted-foreground">India time · Unique leads with a logged call, WhatsApp, email, completed follow-up or linked fresh booking in the selected period. Converted leads are distinct linked bookings; {d.unlinked} unlinked booking(s) count toward bookings and sales, not conversions. Sales use recorded booking value after TDS; profit is unchanged. Lead cost is indicative, not deducted from profit. Source: VO Sales FY 26-27. Last synced: {new Date(d.lastSynced).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})}.</p>
      </>}
    </section>
  );
}
