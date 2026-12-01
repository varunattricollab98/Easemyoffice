import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QUALITY_IDS, QUALITY_COLORS, qualityLabel } from "@/components/lead-quality";
import { SOURCES, labelFor } from "@/lib/crm";

const indiaDay = () => new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
type Row = {source:string; assigned_to:string|null; quality:string; total:number};
function summarize(rows:Row[]) {
  const counts: Record<string,number> = {};
  for (const q of QUALITY_IDS) counts[q]=0;
  for (const r of rows) counts[r.quality]=(counts[r.quality]??0)+Number(r.total);
  return counts;
}
export function LeadQualityReport() {
  const [from,setFrom]=useState(()=>indiaDay().slice(0,7)+"-01");
  const [to,setTo]=useState(indiaDay);
  const [group,setGroup]=useState<"source"|"employee">("source");
  const valid=!!from && !!to && from<=to;
  const report=useQuery({queryKey:["lead-quality-report",from,to],enabled:valid,queryFn:async()=>{
    const {data,error}=await supabase.rpc("lead_quality_report",{p_from:from,p_to:to});
    if(error) throw error;
    return data;
  }});
  const profiles=useQuery({queryKey:["lead-quality-profiles"],queryFn:async()=>{
    const {data,error}=await supabase.from("profiles").select("id,full_name");
    if(error) throw error;
    return data;
  }});
  const rows=report.data??[];
  const counts=summarize(rows);
  const total=rows.reduce((s,r)=>s+Number(r.total),0);
  const pct=(n:number)=>total?((100*n/total).toFixed(1)+"%"):"—";
  const groups=new Map<string,Row[]>();
  for(const r of rows){const k=group==="source"?r.source:r.assigned_to??"unassigned"; groups.set(k,[...(groups.get(k)??[]),r]);}
  const setPeriod=(p:string)=>{
    const today=indiaDay();
    const d=new Date(today+"T00:00:00Z");
    if(p==="week")d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));
    if(p==="month")d.setUTCDate(1);
    setFrom(d.toISOString().slice(0,10));setTo(today);
  };
  return <Card id="lead-quality-report">
    <CardHeader><CardTitle>Lead Quality Analytics</CardTitle><p className="text-xs text-muted-foreground">Latest assessment of leads created during the selected period (India time). Ratings may change as follow-ups progress.</p></CardHeader>
    <CardContent className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        {["today","week","month"].map(p=><Button key={p} variant="outline" size="sm" onClick={()=>setPeriod(p)}>{p==="today"?"Today":p==="week"?"This week":"This month"}</Button>)}
        <label className="text-xs">From<Input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
        <label className="text-xs">To<Input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
      </div>
      {!valid?<p>Select a valid date range.</p>:report.isError?<p className="text-destructive text-sm">Unable to load lead quality report. Check access or retry.</p>:report.isPending?<p>Loading lead quality…</p>:<>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          {[["Total enquiries",String(total)],["High-quality",pct(counts.excellent+counts.very_good)],["Poor / irrelevant",pct(counts.poor+counts.irrelevant)],["Rated coverage",pct(total-counts.unrated)]].map(([label,value])=><div key={label} className="rounded border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="text-xl font-semibold">{value}</p></div>)}
        </div>
        <div className="flex h-5 overflow-hidden rounded bg-muted">{QUALITY_IDS.map(q=><div key={q} title={qualityLabel(q)+": "+counts[q]} style={{width:total?100*counts[q]/total+"%":"0%",backgroundColor:QUALITY_COLORS[q]}}/>)}</div>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-2">{QUALITY_IDS.map(q=><div key={q} className="flex items-center gap-2 text-sm"><span className="h-3 w-3 rounded-full" style={{background:QUALITY_COLORS[q]}}/>{qualityLabel(q)}: <strong>{counts[q]}</strong> <span className="text-muted-foreground">{pct(counts[q])}</span></div>)}</div>
        <div className="flex gap-2"><Button variant={group==="source"?"default":"outline"} size="sm" onClick={()=>setGroup("source")}>By source</Button><Button variant={group==="employee"?"default":"outline"} size="sm" onClick={()=>setGroup("employee")}>By employee</Button></div>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b"><th className="p-2 text-left">{group==="source"?"Source":"Employee"}</th>{QUALITY_IDS.map(q=><th className="p-2 text-right" key={q}>{qualityLabel(q)}</th>)}<th className="p-2 text-right">Total</th></tr></thead><tbody>{[...groups.entries()].map(([k,rs])=>{const c=summarize(rs);return <tr key={k} className="border-b"><td className="p-2">{group==="source"?labelFor(SOURCES,k):k==="unassigned"?"Unassigned":profiles.data?.find(p=>p.id===k)?.full_name??k}</td>{QUALITY_IDS.map(q=><td key={q} className="p-2 text-right">{c[q]}</td>)}<td className="p-2 text-right">{rs.reduce((s,r)=>s+Number(r.total),0)}</td></tr>})}</tbody></table></div>
        {!total&&<p className="text-sm text-muted-foreground">No enquiries in this period.</p>}
      </>}
    </CardContent>
  </Card>;
}
