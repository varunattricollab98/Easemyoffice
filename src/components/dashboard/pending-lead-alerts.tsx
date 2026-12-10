import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Clock, CalendarClock, PhoneOff, RefreshCw } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { leadPeriodBounds } from "@/lib/lead-periods";
import { fetchAllReportRows } from "@/lib/report-pagination";
import { STAGES, labelFor } from "@/lib/crm";

const OPEN_STAGES = ["new_lead","contacted","interested","quotation_shared","negotiation","followups","payment_pending"] as const;
type AlertKind = "uncontacted" | "overdue" | "inactive";
type AlertItem = { key: string; leadId: string; name: string; code: string; detail: string; time: string };
const formatTime = (value: string) => new Date(value).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"numeric",minute:"2-digit"});
const alerts = [
  {id:"uncontacted",label:"Today's uncontacted leads",description:"Open leads created today with no logged call, WhatsApp or email.",icon:PhoneOff,tone:"text-amber-600 dark:text-amber-300",bg:"bg-amber-500/10"},
  {id:"overdue",label:"Overdue follow-ups",description:"Pending follow-up tasks past their due time on open leads.",icon:CalendarClock,tone:"text-rose-600 dark:text-rose-300",bg:"bg-rose-500/10"},
  {id:"inactive",label:"Inactive for 48+ hours",description:"Open leads with no logged contact or completed follow-up in 48 hours, measured from the last such activity or lead creation.",icon:Clock,tone:"text-orange-600 dark:text-orange-300",bg:"bg-orange-500/10"},
] as const;

export function PendingLeadAlerts({ uid, viewerId }: { uid: string; viewerId: string }) {
  const [open,setOpen] = useState<AlertKind|null>(null);
  const [page,setPage] = useState(0);
  const query = useQuery({
    queryKey:["personal-pending-leads",viewerId,uid],
    refetchInterval:30_000,
    queryFn:async () => {
      const now = new Date();
      const nowMs = now.getTime();
      const {from,until} = leadPeriodBounds("today",now)!;
      const owner = `assigned_to.eq.${uid},and(assigned_to.is.null,created_by.eq.${uid})`;
      const leads = await fetchAllReportRows((start,end)=>supabase.from("leads").select("id,lead_code,client_name,stage,created_at").or(owner).in("stage",[...OPEN_STAGES]).order("id").range(start,end));
      const byId = new Map(leads.map(l=>[l.id,l]));
      const ids = leads.map(l=>l.id);
      const lastTouch = new Map<string,number>();
      const contacted = new Set<string>();
      const overdue: AlertItem[] = [];
      // Batch scoped IDs rather than loading another salesperson's activity or tasks.
      for(let offset=0;offset<ids.length;offset+=100){
        const chunk=ids.slice(offset,offset+100);
        const [activities,tasks] = await Promise.all([
          fetchAllReportRows((start,end)=>supabase.from("lead_activities").select("id,lead_id,type,title,created_at").in("lead_id",chunk).in("type",["call","whatsapp","email","followup"]).lte("created_at",now.toISOString()).order("id").range(start,end)),
          fetchAllReportRows((start,end)=>supabase.from("follow_ups").select("id,lead_id,action,due_at").in("lead_id",chunk).eq("status","pending").lt("due_at",now.toISOString()).order("id").range(start,end)),
        ]);
        for(const activity of activities){
          if(!activity.lead_id) continue;
          const contact=["call","whatsapp","email"].includes(activity.type);
          if(contact) contacted.add(activity.lead_id);
          if(contact || (activity.type==="followup" && activity.title==="Follow-up completed")){
            lastTouch.set(activity.lead_id,Math.max(lastTouch.get(activity.lead_id)??0,Date.parse(activity.created_at)));
          }
        }
        for(const task of tasks){
          const lead=task.lead_id?byId.get(task.lead_id):undefined;
          if(lead) overdue.push({key:task.id,leadId:lead.id,name:lead.client_name||"Unnamed lead",code:lead.lead_code||"",detail:task.action||"Follow-up",time:task.due_at});
        }
      }
      const uncontacted: AlertItem[]=[];
      const inactive: AlertItem[]=[];
      for(const lead of leads){
        const created=Date.parse(lead.created_at);
        const last=Math.max(created,lastTouch.get(lead.id)??0);
        const item={key:lead.id,leadId:lead.id,name:lead.client_name||"Unnamed lead",code:lead.lead_code||"",detail:labelFor(STAGES,lead.stage),time:lead.created_at};
        if(created>=Date.parse(from)&&created<Date.parse(until)&&created<=nowMs&&!contacted.has(lead.id)) uncontacted.push(item);
        if(nowMs-last>=48*60*60_000) inactive.push({...item,time:new Date(last).toISOString()});
      }
      const oldestFirst=(a:AlertItem,b:AlertItem)=>Date.parse(a.time)-Date.parse(b.time)||a.key.localeCompare(b.key);
      return {uncontacted:uncontacted.sort(oldestFirst),overdue:overdue.sort(oldestFirst),inactive:inactive.sort(oldestFirst)};
    },
  });
  const selected=alerts.find(a=>a.id===open);
  const items=open?query.data?.[open]??[]:[];
  const visiblePage=Math.min(page,Math.max(0,Math.ceil(items.length/20)-1));
  return <section className="space-y-2" aria-label="Pending lead alerts">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-baseline gap-2"><h2 className="text-sm font-semibold">Needs your attention</h2><span className="text-[11px] text-muted-foreground">Live · independent of report dates</span></div>
      {query.isError && <Button size="sm" variant="ghost" onClick={()=>query.refetch()}><RefreshCw className="h-3.5 w-3.5 mr-1"/>Retry alerts</Button>}
    </div>
    {query.isError && <p className="text-xs text-destructive">Unable to refresh pending alerts. Try again.</p>}
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      {alerts.map(a=>{
        const count=query.isError?undefined:query.data?.[a.id].length;
        return <Card key={a.id} className="rounded-xl border-border/60 shadow-sm">
          <button type="button" disabled={count===undefined} onClick={()=>{setOpen(a.id);setPage(0);}} className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left rounded-xl hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60">
            <span className={`p-2 rounded-lg shrink-0 ${a.bg} ${a.tone}`}><a.icon className="h-4 w-4" aria-hidden="true"/></span>
            <span className="flex-1 min-w-0"><span className="block text-xs font-medium text-muted-foreground">{a.label}</span><strong className={`text-lg tabular-nums ${count?" "+a.tone:"text-foreground"}`}>{count??"—"}</strong></span>
            <ArrowRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" aria-hidden="true"/>
          </button>
        </Card>;
      })}
    </div>
    <Dialog open={!!open} onOpenChange={v=>{if(!v)setOpen(null);}}>
      <DialogContent className="max-w-xl">
        <DialogHeader><DialogTitle>{selected?.label} · {query.isError?"—":items.length}</DialogTitle><DialogDescription>{selected?.description}</DialogDescription></DialogHeader>
        <div className="max-h-[55vh] overflow-y-auto space-y-1">
          {query.isError?<p className="p-4 text-sm text-destructive">Unable to refresh alerts.</p>:items.length===0?<p className="p-4 text-sm text-muted-foreground">You're all caught up.</p>:items.slice(visiblePage*20,visiblePage*20+20).map(item=><Link key={item.key} to="/leads/$id" params={{id:item.leadId}} onClick={()=>setOpen(null)} className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2 hover:bg-muted/40">
            <div className="min-w-0"><div className="text-sm font-medium truncate">{item.name} <span className="text-xs font-normal text-muted-foreground">{item.code}</span></div><div className="text-xs text-muted-foreground truncate">{item.detail} · {open==="overdue"?"Due":open==="inactive"?"Last touch":"Created"} {formatTime(item.time)}</div></div>
            <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground"/>
          </Link>)}
        </div>
        {items.length>20 && <div className="flex items-center justify-between text-xs"><Button size="sm" variant="outline" disabled={visiblePage===0} onClick={()=>setPage(visiblePage-1)}>Previous</Button><span>{visiblePage*20+1}–{Math.min(items.length,(visiblePage+1)*20)} of {items.length}</span><Button size="sm" variant="outline" disabled={(visiblePage+1)*20>=items.length} onClick={()=>setPage(visiblePage+1)}>Next</Button></div>}
      </DialogContent>
    </Dialog>
  </section>;
}
