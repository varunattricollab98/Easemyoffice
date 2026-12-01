import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { LEAD_PERIODS, leadPeriodBounds } from "@/lib/lead-periods";
import { ArrowUpRight, CalendarDays, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ManagementLeadCounts() {
  const { user, isAdmin } = useAuth();
  const counts = useQuery({
    queryKey: ["management-lead-counts", user?.id],
    enabled: !!user && isAdmin,
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const now = new Date();
      return Promise.all(LEAD_PERIODS.map(async ({id}) => {
        const bounds = leadPeriodBounds(id, now)!;
        const {count,error} = await supabase.from("leads")
          .select("id", {count:"exact",head:true})
          .gte("created_at",bounds.from).lt("created_at",bounds.until);
        if (error) throw error;
        if (count === null) throw new Error("Lead count unavailable");
        return count;
      }));
    },
  });
  if (!isAdmin || !user) return null;
  return <section className="space-y-2">
    <div className="flex items-center justify-between gap-2">
      <div><h2 className="font-semibold">Lead intake</h2><p className="text-xs text-muted-foreground">All CRM leads added · IST · Week starts Monday</p></div>
      <Button variant="ghost" size="sm" onClick={()=>counts.refetch()} disabled={counts.isFetching} aria-label="Refresh lead counts"><RefreshCw className={"h-4 w-4 "+(counts.isFetching?"animate-spin":"")}/></Button>
    </div>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {LEAD_PERIODS.map(({id,label},i)=><Link key={id} to="/leads" search={{dateRange:id}} className="group rounded-xl border bg-card p-4 shadow-sm hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <div className="flex items-center justify-between gap-1 text-xs text-muted-foreground"><span>{label}</span><CalendarDays className="h-4 w-4 shrink-0"/></div>
        <div className="flex items-end justify-between mt-2"><span className="text-3xl font-bold tabular-nums">{counts.isError?"—":counts.data?.[i]?.toLocaleString("en-IN")??"…"}</span><ArrowUpRight className="h-4 w-4 text-muted-foreground group-hover:text-primary"/></div>
        <div className="text-xs text-muted-foreground mt-1">View leads</div>
      </Link>)}
    </div>
    {counts.isError && <p role="alert" className="text-xs text-destructive">Unable to load lead counts. Use refresh to retry.</p>}
  </section>;
}
