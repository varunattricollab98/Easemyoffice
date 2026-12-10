import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Users, UserCheck, BriefcaseBusiness, IndianRupee, TrendingUp, Percent, ArrowUpRight, ArrowDownRight, Minus, CalendarDays } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { leadPeriodBounds } from "@/lib/lead-periods";
import { fetchAllReportRows } from "@/lib/report-pagination";
type DemoLeadEvent = { event_id: string; event_kind: "received" | "catered"; lead_key: string; created_at: string };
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
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["id"] | "custom">("this_month");
  const [custom, setCustom] = useState({from:"",to:""});
  const [draftFrom,setDraftFrom] = useState(()=>istDate(leadPeriodBounds("this_month")!.from));
  const [draftTo,setDraftTo] = useState(()=>istDate(new Date().toISOString()));
  const [calendarOpen,setCalendarOpen] = useState(false);
  const [monthCount,setMonthCount] = useState(6);
  const today = istDate(new Date().toISOString());
  const validRange = !!draftFrom && !!draftTo && draftFrom <= draftTo && draftTo <= today;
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
    queryKey: ["simple-sales-performance", user?.id, uid, "date-comparison-v2", custom.from, custom.to],
    enabled: allowed && !!uid && !!user,
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!uid) throw new Error("Select a salesperson");
      const now = new Date();
      const { until } = leadPeriodBounds("today", now)!;
      const [activities, ownBookingRows, sync, undated, receivedLeads, mirrorRows, mirrorLeadEvents] = await Promise.all([
        fetchAllReportRows((start, end) => supabase.from("lead_activities").select("id, lead_id, type, title, created_at").eq("actor_id", uid).in("type", ["call", "whatsapp", "email", "followup"]).lt("created_at", until).order("id").range(start,end)),
        fetchAllReportRows<SheetBooking>((start,end) => reportingDb.from("fresh_sales_sheet_bookings").select("booking_id, booking_date, lead_id, sales_amount, profit, vo_status").eq("sales_agent_id", uid).lt("booking_date", istDate(until)).order("booking_id").range(start,end)),
        reportingDb.from("fresh_sales_sheet_sync_state").select("last_synced_at").eq("singleton",true).single(),
        reportingDb.from("fresh_sales_sheet_bookings").select("booking_id",{count:"exact",head:true}).eq("sales_agent_id",uid).is("booking_date",null),
        fetchAllReportRows((start,end) => supabase.from("leads").select("id, created_at").or(`assigned_to.eq.${uid},and(assigned_to.is.null,created_by.eq.${uid})`).lt("created_at",until).order("id").range(start,end)),
        !canSelect && uid===user?.id ? fetchAllReportRows<SheetBooking>((start,end)=>reportingDb.rpc("demo_sales_booking_mirror").order("booking_id").range(start,end)) : Promise.resolve([] as SheetBooking[]),
        !canSelect && uid===user?.id ? fetchAllReportRows<DemoLeadEvent>((start,end)=>reportingDb.rpc("demo_sales_lead_mirror").order("event_id").range(start,end)) : Promise.resolve([] as DemoLeadEvent[]),
      ]);
      if (sync.error || undated.error || !sync.data?.last_synced_at) throw new Error("Booking sheet has not synced");
      const isMirror = mirrorRows.length > 0;
      const bookingRows = isMirror ? mirrorRows.filter(b=>!!b.booking_date && b.booking_date<istDate(until)) : ownBookingRows;
      const eligibleBookings = bookingRows.filter(b => !/^(cancelled|canceled)$/i.test(b.vo_status?.trim() ?? ""));
      const eligibleActivities = activities.filter(a => ["call","whatsapp","email"].includes(a.type) || (a.type === "followup" && a.title === "Follow-up completed"));
      const summarize = (from?: string, end = until) => {
        const inPeriod = (date: string) => (!from || Date.parse(date) >= Date.parse(from)) && Date.parse(date) < Date.parse(end);
        const bookings = eligibleBookings.filter(b => (!from || b.booking_date >= istDate(from)) && b.booking_date < istDate(end));
        const touches = eligibleActivities.filter(a => inPeriod(a.created_at));
        const received = isMirror ? new Set(mirrorLeadEvents.filter(e=>e.event_kind==="received" && inPeriod(e.created_at)).map(e=>e.lead_key)).size : receivedLeads.filter(l => inPeriod(l.created_at)).length;
        const handled = new Set(isMirror ? mirrorLeadEvents.filter(e=>e.event_kind==="catered" && inPeriod(e.created_at)).map(e=>e.lead_key) : touches.map(a => a.lead_id).filter((id): id is string => typeof id === "string" && id.length > 0));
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
      const customResult = custom.from && custom.to ? {
        id:"custom" as const, label:"Custom range",
        ...summarize(new Date(custom.from+"T00:00:00+05:30").toISOString(), new Date(Date.parse(custom.to+"T00:00:00+05:30")+86_400_000).toISOString()),
      } : undefined;
      const local = new Date(now.getTime() + 330 * 60_000);
      const y = local.getUTCFullYear(), m = local.getUTCMonth(), day = local.getUTCDate();
      const boundary = (month: number, date = 1) => new Date(Date.UTC(y,month,date) - 330 * 60_000).toISOString();
      const months = Array.from({length:24}, (_,i) => {
        const month = m - 23 + i;
        const date = new Date(Date.UTC(y,month,1));
        return { id: date.toISOString().slice(0,7), label: new Intl.DateTimeFormat("en-IN",{month:"short",year:"2-digit",timeZone:"UTC"}).format(date), current: i===23, ...summarize(boundary(month), i===23 ? until : boundary(month+1)) };
      });
      const previousDays = new Date(Date.UTC(y,m,0)).getUTCDate();
      const previousMtd = summarize(boundary(m-1), boundary(m-1, Math.min(day,previousDays)+1));
      return { periods, months, customResult, previousMtd, isMirror, undated: isMirror ? mirrorRows.filter(b=>!b.booking_date).length : undated.count ?? 0, lastSynced: String(sync.data.last_synced_at) };
    },
  });
  if (!allowed) return null;
  const d = stats.data;
  const total = d?.periods.find(p => p.id === "all");
  const current = d?.months[d.months.length-1];
  const previous = d?.previousMtd;
  const growth = (value: number, prior: number, incomplete = false) => {
    if (incomplete) return { text: "Incomplete", color: "text-amber-600" };
    if (prior <= 0) return { text: value === prior ? "No change" : "No prior baseline", color: "text-muted-foreground" };
    const pct = (value-prior)/prior*100;
    return { text: (pct>0?"+":"")+pct.toFixed(1)+"%", color: pct>0?"text-emerald-600":pct<0?"text-rose-600":"text-muted-foreground" };
  };
  const active = period==="custom" ? d?.customResult : d?.periods.find(p => p.id === period);
  const trendMonths = d?.months.slice(-6) ?? [];
  const comparisonMonths = d?.months.slice(-monthCount) ?? [];
  const maxSales = Math.max(1,...(trendMonths.map(m=>m.missingSales?0:Math.abs(m.sales))));
  const hasSales = trendMonths.some(m=>!m.missingSales && m.sales!==0);
  const hasNegativeSales = trendMonths.some(m=>!m.missingSales && m.sales<0);
  const rate = (catered:number, converted:number) => catered ? (100*converted/catered).toFixed(1)+"%" : "—";
  const kpis = active ? [
    {label:"Leads received", value:String(active.received), icon:Users, tone:"bg-blue-500/10 text-blue-600"},
    {label:"Leads converted", value:String(active.converted), icon:UserCheck, tone:"bg-teal-500/10 text-teal-600"},
    {label:"Bookings", value:String(active.bookings), icon:BriefcaseBusiness, tone:"bg-violet-500/10 text-violet-600"},
    {label:"Sales", value:active.missingSales?"Incomplete":money(active.sales), icon:IndianRupee, tone:"bg-indigo-500/10 text-indigo-600"},
    {label:"Profit", value:active.missingProfit?"Incomplete":money(active.profit), icon:TrendingUp, tone:"bg-emerald-500/10 text-emerald-600"},
    {label:"Conversion rate", value:rate(active.catered,active.converted), icon:Percent, tone:"bg-amber-500/10 text-amber-600"},
  ] : [];
  const comparisons = current && previous ? [
    {label:"Sales", value:current.missingSales?"Incomplete":money(current.sales), prior:previous.missingSales?"Incomplete":money(previous.sales), icon:IndianRupee, ...growth(current.sales,previous.sales,!!(current.missingSales||previous.missingSales))},
    {label:"Profit", value:current.missingProfit?"Incomplete":money(current.profit), prior:previous.missingProfit?"Incomplete":money(previous.profit), icon:TrendingUp, ...growth(current.profit,previous.profit,!!(current.missingProfit||previous.missingProfit))},
    {label:"Bookings", value:String(current.bookings), prior:String(previous.bookings), icon:BriefcaseBusiness, ...growth(current.bookings,previous.bookings)},
  ] : [];
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{canSelect ? "Individual sales dashboard" : "My Sales Dashboard"}</h1>
          <p className="text-sm text-muted-foreground">{canSelect ? "Select a salesperson" : `Welcome, ${profile?.full_name || "Sales"}`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canSelect && <Select value={selected} onValueChange={setSelected}><SelectTrigger className="w-52"><SelectValue placeholder="Select salesperson" /></SelectTrigger><SelectContent>{agents.data?.map(p => <SelectItem key={p.id} value={p.id}>{p.full_name || p.id}</SelectItem>)}</SelectContent></Select>}
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-muted/70 p-1" role="group" aria-label="Performance period">
            {PERIODS.filter(p=>p.id!=="all").map(p=><Button key={p.id} variant="ghost" size="sm" aria-pressed={period===p.id} onClick={()=>setPeriod(p.id)} className={`h-7 px-2.5 text-xs rounded-md ${period===p.id?"bg-background shadow-sm text-foreground font-semibold":"text-muted-foreground"}`}>{p.label}</Button>)}
            <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
              <PopoverTrigger asChild><Button variant="ghost" size="sm" aria-pressed={period==="custom"} className={`h-7 px-2.5 gap-1.5 text-xs rounded-md ${period==="custom"?"bg-background shadow-sm text-foreground font-semibold":"text-muted-foreground"}`}><CalendarDays className="h-3.5 w-3.5"/>Custom dates</Button></PopoverTrigger>
              <PopoverContent align="end" className="w-72 space-y-3">
                <div className="text-sm font-semibold">Select performance dates</div>
                <label className="block text-xs text-muted-foreground">From<input type="date" value={draftFrom} max={draftTo||today} onChange={e=>setDraftFrom(e.target.value)} className="mt-1 w-full rounded-md border bg-background px-2 py-2 text-sm text-foreground"/></label>
                <label className="block text-xs text-muted-foreground">To<input type="date" value={draftTo} min={draftFrom} max={today} onChange={e=>setDraftTo(e.target.value)} className="mt-1 w-full rounded-md border bg-background px-2 py-2 text-sm text-foreground"/></label>
                {!validRange && <p className="text-xs text-destructive">Choose a valid range ending no later than today.</p>}
                <Button size="sm" className="w-full" disabled={!validRange} onClick={()=>{setCustom({from:draftFrom,to:draftTo});setPeriod("custom");setCalendarOpen(false);}}>Apply date range</Button>
              </PopoverContent>
            </Popover>
          </div>
          <Button variant="ghost" size="icon" title="Refresh" aria-label="Refresh performance" disabled={!uid || stats.isFetching} onClick={() => stats.refetch()}><RefreshCw className={"h-4 w-4 "+(stats.isFetching?"animate-spin":"")} /></Button>
        </div>
      </div>
      {agents.isError && canSelect && <p className="text-sm text-destructive">Unable to load salespeople.</p>}
      {!uid ? <p className="text-sm text-muted-foreground">Choose a salesperson to view their figures.</p> : stats.isError ? <Card><CardContent className="p-4 text-sm text-destructive">Unable to load complete performance data. <Button variant="outline" size="sm" onClick={() => stats.refetch()}>Retry</Button></CardContent></Card> : !d || !active ? <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">{Array.from({length:6},(_,i)=><div key={i} className="h-24 rounded-xl border bg-muted/30 animate-pulse"/>)}</div> : <>
        {period==="custom" && <p className="text-xs text-muted-foreground">Overview: {custom.from} to {custom.to} (inclusive · IST)</p>}
        {d.isMirror && <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 font-medium">Demo mode · Read-only performance mirror for testing. Sales, profit, bookings and lead metrics are mirrored; original customer records are not exposed.</div>}
        <div className="space-y-2">
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {kpis.map(k=><Card key={k.label} className="min-w-0 rounded-xl shadow-sm border-border/60"><CardContent className="p-3 md:p-4">
              <div className="flex justify-between items-center gap-2"><span className="text-xs font-medium text-muted-foreground leading-tight">{k.label}</span><span className={`rounded-lg p-1.5 shrink-0 ${k.tone}`}><k.icon className="h-4 w-4" aria-hidden="true"/></span></div>
              <div className={`mt-2 font-semibold tabular-nums tracking-tight break-words ${k.value==="Incomplete"?"text-sm text-amber-600":"text-xl md:text-2xl"}`}>{k.value}</div>
            </CardContent></Card>)}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-4 gap-y-1 rounded-lg border border-border/60 bg-card px-3 py-2 text-xs">
            <div className="flex justify-between items-center gap-2"><span className="text-muted-foreground">Leads catered</span><strong className="tabular-nums">{active.catered}</strong></div>
            <div className="flex justify-between items-center gap-2 sm:border-l sm:pl-4"><span className="text-muted-foreground">Profit per booking</span><strong className="tabular-nums">{active.missingProfit?"Incomplete":active.bookings?money(active.profit/active.bookings):"—"}</strong></div>
            <div className="flex justify-between items-center gap-2 sm:border-l sm:pl-4"><span className="text-muted-foreground">Lead cost</span><strong className="tabular-nums">{money(active.received*LEAD_COST)}</strong></div>
          </div>
        </div>
        <div className="space-y-2">
          <div className="flex items-baseline flex-wrap gap-x-3 gap-y-1"><h2 className="text-sm font-semibold">This month’s performance</h2><span className="text-xs text-muted-foreground">Compared with the same dates last month</span></div>
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(200px,1.15fr)_minmax(0,3fr)] gap-3">
            <Card className="rounded-xl shadow-sm border-border/60"><CardContent className="p-3">
              <div className="flex items-center justify-between gap-2"><span className="text-xs font-semibold">Monthly sales</span><span className="text-[11px] text-muted-foreground">Last 6 months</span></div>
              {!hasSales && !trendMonths.some(m=>m.missingSales) ? <div className="h-[90px] flex items-center justify-center text-xs text-muted-foreground">No sales recorded yet</div> :
                <div className="mt-2 space-y-1" aria-label="Monthly sales comparison">
                  {trendMonths.map(m=><div key={m.id} className="grid grid-cols-[3.4rem_minmax(0,1fr)_5.6rem] items-center gap-2 text-[10px] tabular-nums">
                    <span className={m.current?"font-semibold text-primary":"text-muted-foreground"}>{m.label.split(" ")[0]}{m.current?" MTD":""}</span>
                    <div className="h-2 rounded-full bg-muted/60 overflow-hidden" aria-hidden="true">
                      {!m.missingSales && <div className={`h-full rounded-full ${m.sales<0?"bg-rose-500":m.current?"bg-primary":"bg-primary/40"}`} style={{width:`${Math.abs(m.sales)/maxSales*100}%`}}/>}
                    </div>
                    <span className={`text-right whitespace-nowrap ${m.missingSales?"text-amber-600":m.current?"font-semibold text-primary":"font-medium"}`} title={m.missingSales?"Sales amount missing in sheet":money(m.sales)}>{m.missingSales?"Incomplete":money(m.sales)}</span>
                  </div>)}
                </div>}
              <div className="mt-1.5 text-[10px] text-muted-foreground">MTD = month to date{hasNegativeSales?" · Red = negative sales":""}</div>
            </CardContent></Card>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {comparisons.map(k=>{const Icon=k.text.startsWith("+")?ArrowUpRight:k.text.startsWith("-")?ArrowDownRight:Minus;return <Card key={k.label} className="rounded-xl shadow-sm border-border/60"><CardContent className="p-3 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground font-medium">{k.label}</span><k.icon className="h-4 w-4 text-muted-foreground"/></div>
                <div className="text-xl font-semibold tabular-nums tracking-tight break-words">{k.value}</div>
                <div className={`flex items-center gap-1 text-xs font-medium ${k.color}`}><Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true"/>{k.text}</div>
                <div className="text-[11px] text-muted-foreground">Prior MTD: {k.prior}</div>
              </CardContent></Card>})}
            </div>
          </div>
        </div>
        <Card className="rounded-xl shadow-sm overflow-hidden border-border/60">
          <div className="px-4 py-2.5 flex flex-wrap justify-between items-center gap-1"><h2 className="text-sm font-semibold">{monthCount}-month comparison</h2><div className="flex items-center gap-2 flex-wrap"><span className="text-[11px] text-muted-foreground">Rolling period · Current month to date</span><Select value={String(monthCount)} onValueChange={v=>setMonthCount(Number(v))}><SelectTrigger className="h-7 w-28 text-xs" aria-label="Number of comparison months"><SelectValue/></SelectTrigger><SelectContent>{Array.from({length:19},(_,i)=>i+6).map(n=><SelectItem key={n} value={String(n)}>{n} months</SelectItem>)}</SelectContent></Select></div></div>
          <div className="overflow-auto max-h-[255px]">
            <table className="w-full min-w-[740px] text-xs tabular-nums">
              <thead className="sticky top-0 z-10 bg-card text-muted-foreground"><tr>{["Month","Leads received","Catered","Converted","Bookings","Conversion","Sales","Profit"].map((k,i)=><th scope="col" key={k} className={`px-3 py-2 font-medium whitespace-nowrap ${i===0?"text-left":"text-right"}`}>{k}</th>)}</tr></thead>
              <tbody>{comparisonMonths.map(m=><tr key={m.id} className={m.current?"bg-primary/5 font-semibold":"hover:bg-muted/20"}>
                <th scope="row" className={`text-left px-3 py-1.5 whitespace-nowrap font-medium ${m.current?"text-primary":""}`}>{m.label}{m.current?" · MTD":""}</th>
                {[String(m.received),String(m.catered),String(m.converted),String(m.bookings),rate(m.catered,m.converted),m.missingSales?"Incomplete":money(m.sales),m.missingProfit?"Incomplete":money(m.profit)].map((v,i)=><td key={i} className={`text-right px-3 py-1.5 whitespace-nowrap ${v==="Incomplete"?"text-amber-600":i===6?"text-emerald-600":""}`}>{v}</td>)}
              </tr>)}</tbody>
            </table>
          </div>
        </Card>
        {total && (total.missingSales > 0 || total.missingProfit > 0 || d.undated > 0) && <p className="text-xs text-amber-600">Sheet review: {total.missingSales} missing sales amounts, {total.missingProfit} missing profit amounts; {d.undated} undated booking(s) excluded.</p>}
        {Date.now() - new Date(d.lastSynced).getTime() > 60*60_000 && <p className="text-xs text-amber-600">Booking sheet data may be stale.</p>}
        <div className="flex flex-wrap items-start justify-between gap-2 text-[11px] text-muted-foreground"><span>India time · Source: VO Sales FY 26-27 · Last synced: {new Date(d.lastSynced).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})}</span><details><summary className="cursor-pointer">How figures are calculated</summary><p className="mt-2 max-w-xl">Custom dates are inclusive and use India time. Monthly comparison rolls forward automatically; historical figures reflect available CRM and sheet records. {total?.unlinked ?? 0} unlinked bookings contribute to bookings and financial figures, not conversions. Sales are recorded after TDS. Lead cost uses newly entered leads currently assigned to this salesperson, or created by them if unassigned, by creation date. Reassignment can change historical attribution. Lead cost is not deducted from profit. Undated and cancelled bookings are excluded.</p></details></div>
      </>}
    </section>
  );
}
