import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";

export const QUALITY = [
  { id: "excellent", label: "Excellent", hint: "Same-day payment / conversion" },
  { id: "very_good", label: "Very Good", hint: "Ready to pay within a day or converted next day" },
  { id: "average", label: "Average", hint: "Relevant enquiry, follow-up ongoing" },
  { id: "poor", label: "Poor", hint: "Significant budget mismatch or low purchase intent" },
  { id: "irrelevant", label: "Irrelevant", hint: "Unrelated enquiry or spam" },
] as const;
export const qualityLabel = (id: string) => QUALITY.find(q => q.id === id)?.label ?? "Unrated";
export const QUALITY_IDS = [...QUALITY.map(q => q.id), "unrated"] as const;
export const QUALITY_COLORS: Record<string, string> = { excellent: "#15803d", very_good: "#65a30d", average: "#ca8a04", poor: "#ea580c", irrelevant: "#dc2626", unrated: "#94a3b8" };

export function LeadQualityCard({ leadId, assignedTo, createdBy }: { leadId: string; assignedTo: string | null; createdBy: string | null }) {
  const { user, isAdmin } = useAuth();
  const qc = useQueryClient();
  const [quality, setQuality] = useState("");
  const [reason, setReason] = useState("");
  const allowed = isAdmin || (!!user && (assignedTo === user.id || (!assignedTo && createdBy === user.id)));
  const history = useQuery({
    queryKey: ["lead-quality", leadId],
    queryFn: async () => {
      const { data, error } = await supabase.from("lead_quality_assessments").select("*").eq("lead_id", leadId).order("rated_at", { ascending: false }).order("id", { ascending: false }).limit(30);
      if (error) throw error;
      return data;
    },
    enabled: allowed,
  });
  const profiles = useQuery({
    queryKey: ["lead-quality-profiles"],
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("id,full_name");
      if (error) throw error;
      return data;
    },
    enabled: allowed,
  });
  const save = useMutation({
    mutationFn: async () => {
      if (!QUALITY.some(q => q.id === quality)) throw new Error("Select a rating.");
      if (["poor","irrelevant"].includes(quality) && !reason.trim()) throw new Error("A reason is required.");
      const { error } = await supabase.from("lead_quality_assessments").insert({lead_id: leadId, quality, reason: reason.trim()});
      if (error) throw error;
    },
    onSuccess: () => {
      setQuality(""); setReason("");
      qc.invalidateQueries({queryKey:["lead-quality",leadId]});
      qc.invalidateQueries({queryKey:["lead-quality-report"]});
      toast.success("Lead quality saved");
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Could not save rating. Check permissions and try again."),
  });
  if (!allowed) return null;
  const latest = history.data?.[0];
  return <Card className="lg:col-span-3">
    <CardHeader><CardTitle className="text-base">Lead Quality {latest && <span className="ml-2 text-sm" style={{color:QUALITY_COLORS[latest.quality]}}>{qualityLabel(latest.quality)}</span>}</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      {history.isError ? <p className="text-sm text-destructive">Could not load ratings. Please retry later.</p> : history.isLoading ? <p className="text-sm text-muted-foreground">Loading ratings…</p> : <p className="text-sm text-muted-foreground">Current assessment: {qualityLabel(latest?.quality ?? "unrated")}. Assess after contacting the lead; quality is separate from sales stage.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label>Quality rating</Label><Select value={quality} onValueChange={setQuality}><SelectTrigger><SelectValue placeholder="Select rating"/></SelectTrigger><SelectContent>{QUALITY.map(q=><SelectItem key={q.id} value={q.id}>{q.label}</SelectItem>)}</SelectContent></Select><p className="text-xs text-muted-foreground">{QUALITY.find(q=>q.id===quality)?.hint}</p></div>
        <div className="space-y-1"><Label>Reason / remarks {["poor","irrelevant"].includes(quality) ? "(required)" : "(optional)"}</Label><Textarea value={reason} onChange={e=>setReason(e.target.value)} maxLength={1000} placeholder="Explain the assessment"/></div>
      </div>
      <Button size="sm" disabled={!quality || history.isLoading || history.isError || save.isPending || (["poor","irrelevant"].includes(quality) && !reason.trim())} onClick={()=>save.mutate()}>Save assessment</Button>
      {!!history.data?.length && <details className="text-sm"><summary className="cursor-pointer font-medium">Rating history (latest 30)</summary><div className="mt-2 space-y-2">{history.data.map(r=><div key={r.id} className="border-t pt-2"><span className="font-medium">{qualityLabel(r.quality)}</span> · {profiles.data?.find(p=>p.id===r.rated_by)?.full_name ?? "Employee"} · {new Date(r.rated_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})}{r.reason && <p className="text-muted-foreground whitespace-pre-wrap">{r.reason}</p>}</div>)}</div></details>}
    </CardContent>
  </Card>;
}
