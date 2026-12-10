import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ChevronLeft, ChevronRight, ArrowLeft, Phone, Mail, MessageCircle, Calendar, Plus, Check, Trash2, Send, Loader2, XCircle, Maximize2, Minimize2, AlarmClock, FileText, BriefcaseBusiness } from "lucide-react";
import { RichTextEditor, htmlToText } from "@/components/ui/rich-text-editor";
import { cn, getErrorMessage } from "@/lib/utils";
import { INTERESTS, INTENT_FLAGS, SERVICES, SOURCES, STAGES, calcScore, deriveInterest, labelFor } from "@/lib/crm";
import { useAuth } from "@/lib/auth";
import { handleStageChange, stopAllFollowUps, triggerStageReminder } from "@/lib/stage-reminders";
import { logAudit } from "@/lib/audit";
import { FollowupConfigDialog } from "@/components/followup-config-dialog";
import { SendQuotationDialog } from "@/components/send-quotation-dialog";
import { applyLeadFilters, leadCursorFilter, parseLeadNavigationSearch } from "@/lib/lead-navigation";
import { LeadQualityCard } from "@/components/lead-quality";
import { EmailStatusRow } from "@/components/email-status-row";
import type { EmailConfig } from "@/components/followup-config-dialog";
import { canConvertLead, leadToBookingPrefill } from "@/lib/lead-to-booking";
import { useState, useEffect, useMemo, lazy, Suspense } from "react";
import { toast } from "sonner";
import { format, formatDistanceToNow } from "date-fns";
import { LeadActivityTimeline, type LeadActivityRow } from "@/components/activity-timeline";
import { useEmailRecipients } from "@/components/email-recipients";

export const Route = createFileRoute("/_authenticated/leads/$id")({
  head: () => ({ meta: [{ title: "Lead — EaseMyOffice CRM" }] }),
  validateSearch: parseLeadNavigationSearch,
  component: LeadDetailPage,
});

// Outcome options for manual call/WhatsApp interaction logging (Option A).
const CALL_OUTCOMES = ["Connected", "No answer", "Busy", "Switched off", "Wrong number", "Call back later"] as const;
const WHATSAPP_OUTCOMES = ["Sent", "Delivered", "Read", "Replied", "No response"] as const;

// Lazy-loaded for "Convert to Booking": the booking dialog is a large component
// (plan sheet lookup, payment-ack email, documentation assignment) that most
// visits to a lead never open. Mirrors how Bookings and Dashboard import it.
const NewBookingDialog = lazy(() =>
  import("@/components/dashboard/new-booking-dialog").then((m) => ({
    default: m.NewBookingDialog,
  })),
);

// Stages at or past "payment received" — a lead that already reached one of
// these must not be dragged backwards when a(nother) booking is created.
const POST_PAYMENT_STAGES = new Set([
  "payment_received",
  "documents_pending",
  "draft_shared",
  "agreement_signed",
  "completed",
  "renewal_due",
]);

function LeadDetailPage() {
  const { id } = Route.useParams();
  return <LeadDetailContent key={id} id={id} />;
}

function LeadDetailContent({ id }: { id: string }) {
  const search = Route.useSearch();
  const { user, isAdmin } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  // Go back to wherever the user came from (notifications, leads list, pipeline,
  // etc.). Falls back to /leads if there is no history to go back to (e.g. the
  // lead was opened directly via a shared URL).
  const goBack = () => {
    if (search.page || search.size || search.q || search.stage || search.owner || search.interest || search.service || search.dateRange || search.sort) { navigate({ to: "/leads", search }); return; }
    if (window.history.length > 1) router.history.back();
    else navigate({ to: "/leads" });
  };
  const [emailOpen, setEmailOpen] = useState(false);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [quotationDialogOpen, setQuotationDialogOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  // Latches on first open and never clears, so the booking dialog's chunk is
  // fetched on demand but the component is not destroyed when the rep closes it.
  // That matters because conversions deliberately skip the localStorage draft —
  // keeping it mounted means an accidental Cancel doesn't lose a half-filled form.
  const [convertMounted, setConvertMounted] = useState(false);
  const [reasonStage, setReasonStage] = useState<string | null>(null);
  const [reasonText, setReasonText] = useState("");
  const [followupConfigOpen, setFollowupConfigOpen] = useState(false);
  const [followupPrevStage, setFollowupPrevStage] = useState<string>("");
  // Manual call/WhatsApp interaction logging (Option A: no external telephony/WhatsApp API).
  const [logInteraction, setLogInteraction] = useState<{ channel: "call" | "whatsapp" } | null>(null);
  const [logOutcome, setLogOutcome] = useState("");
  const [logDuration, setLogDuration] = useState("");
  const [logNotes, setLogNotes] = useState("");

  const { data: lead, isLoading } = useQuery({
    queryKey: ["lead", id],
    queryFn: async () => {
      const { data, error } = await supabase.from("leads").select("*").eq("id", id).single();
      if (error) throw error;
      return data;
    },
  });

  const navigation = useQuery({
    queryKey: ["lead-navigation", user?.id, id, lead?.created_at, search],
    enabled: !!user && !!lead?.created_at,
    staleTime: 0,
    queryFn: async () => {
      if (!lead?.created_at) throw new Error("Lead timestamp unavailable");
      const ascending = search.sort === "oldest";
      const filtered = () => applyLeadFilters(supabase.from("leads").select("id"), search);
      const count = () => applyLeadFilters(supabase.from("leads").select("id", { count: "exact", head: true }), search);
      const prevCursor = leadCursorFilter(lead.created_at, id, !ascending);
      const nextCursor = leadCursorFilter(lead.created_at, id, ascending);
      const [previous, next, before, total, current] = await Promise.all([
        filtered().or(prevCursor).order("created_at", { ascending: !ascending }).order("id", { ascending: !ascending }).limit(1),
        filtered().or(nextCursor).order("created_at", { ascending }).order("id", { ascending }).limit(1),
        count().or(prevCursor),
        count(),
        filtered().eq("id", id).limit(1),
      ]);
      for (const result of [previous, next, before, total, current]) if (result.error) throw result.error;
      const position = (before.count ?? 0) + 1;
      const matches = !!current.data?.length;
      return { previous: previous.data?.[0]?.id as string | undefined, next: next.data?.[0]?.id as string | undefined, position, matches, total: total.count ?? 0 };
    },
  });
  const moveLead = (direction: "previous" | "next") => {
    if (navigation.isFetching || updateLead.isPending || deleteLead.isPending || emailOpen || reminderOpen || quotationDialogOpen || convertOpen || reasonStage || followupConfigOpen || logInteraction) return;
    const target = navigation.data?.[direction];
    if (!target) return;
    const position = navigation.data!.position + (direction === "next" ? (navigation.data!.matches ? 1 : 0) : -1);
    const page = Math.max(1, Math.ceil(position / (search.size ?? 50)));
    navigate({ to: "/leads/$id", params: { id: target }, search: { ...search, page: page > 1 ? page : undefined }, replace: true, resetScroll: true });
  };

  const { data: activities } = useQuery({
    queryKey: ["activities", id],
    queryFn: async () => {
      const { data } = await supabase.from("lead_activities").select("*").eq("lead_id", id).order("created_at", { ascending: false }).limit(100);
      return data ?? [];
    },
  });

  const { data: followups } = useQuery({
    queryKey: ["followups", id],
    queryFn: async () => {
      const { data } = await supabase.from("follow_ups").select("*").eq("lead_id", id).order("due_at", { ascending: true });
      return data ?? [];
    },
  });

  // Fetch reminders linked to this lead for unified follow-up + email display
  const { data: leadReminders } = useQuery({
    queryKey: ["lead-reminders", id],
    refetchInterval: 30000,
    queryFn: async () => {
      const { data } = await supabase
        .from("reminders")
        .select("id, lead_id, subject, status, send_at, sent_at, repeat_interval_days, repeat_until, occurrences_sent")
        .eq("lead_id", id)
        .in("status", ["scheduled", "paused", "sent", "failed"]);
      return (data ?? []) as Array<{
        id: string;
        lead_id: string | null;
        subject: string;
        status: string;
        send_at: string;
        sent_at: string | null;
        repeat_interval_days: number;
        repeat_until: string | null;
        occurrences_sent: number;
      }>;
    },
  });

  // Emails actually sent to this lead, recorded by the send-client-email /
  // process-reminders edge functions in public.email_log. email_log is not in
  // the generated Supabase types, so the query is cast to keep tsc happy.
  const { data: emailLog } = useQuery({
    queryKey: ["email-log", id],
    refetchInterval: 30000,
    queryFn: async () => {
      const { data } = await (supabase as any)
        .from("email_log")
        .select("id, subject, sent_at, status, error, resend_message_id")
        .eq("lead_id", id)
        .order("sent_at", { ascending: false })
        .limit(50);
      return (data ?? []) as Array<{
        id: string;
        subject: string | null;
        sent_at: string;
        status: string;
        error: string | null;
        resend_message_id: string | null;
      }>;
    },
  });

  // Derived reminder states for display
  const activeReminder = useMemo(() => (leadReminders ?? []).find((r) => r.status === "scheduled"), [leadReminders]);
  const pausedReminder = useMemo(() => (leadReminders ?? []).find((r) => r.status === "paused"), [leadReminders]);
  const sentReminders = useMemo(() => (leadReminders ?? []).filter((r) => r.status === "sent"), [leadReminders]);
  const hasScheduledReminders = !!activeReminder;

  const { data: assignableUsers } = useQuery({
    queryKey: ["assignable-users"],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("id, full_name, email").order("full_name", { ascending: true });
      return data ?? [];
    },
  });

  const updateLead = useMutation({
    mutationFn: async (patch: any) => {
      const { error } = await supabase.from("leads").update(patch).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["lead", id] }); toast.success("Updated"); },
    onError: (e: unknown) => toast.error(getErrorMessage(e)),
  });

  const deleteLead = useMutation({
    mutationFn: async () => {
      // Record the deletion in the audit log BEFORE deleting (survives because
      // audit_log has no FK to the lead — unlike lead_activities which cascades).
      logAudit({
        actorId: user?.id, action: "delete", entity: "lead",
        entityId: id, entityLabel: lead?.client_name ?? null,
        detail: `Deleted lead${lead?.lead_code ? ` ${lead.lead_code}` : ""}${lead?.client_name ? ` (${lead.client_name})` : ""}`,
      });
      // Follow-ups and timeline activities are removed automatically via the
      // database's ON DELETE CASCADE on their lead_id foreign keys.
      const { error } = await supabase.from("leads").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      toast.success("Lead deleted");
      navigate({ to: "/leads" });
    },
    onError: (e: unknown) => toast.error(getErrorMessage(e)),
  });

  const logActivity = async (type: string, title: string, body?: string, payload?: Record<string, any>) => {
    if (!user) return;
    await supabase.from("lead_activities").insert({ lead_id: id, actor_id: user.id, type: type as any, title, body, payload: payload ?? {} });
    qc.invalidateQueries({ queryKey: ["activities", id] });
  };

  // Values to open the booking form with. Recomputed only when the lead row
  // changes; `undefined` while it loads, which also keeps the dialog out of
  // convert mode until there is something to convert.
  const bookingPrefill = useMemo(() => (lead ? leadToBookingPrefill(lead) : undefined), [lead]);

  /**
   * Runs once the booking row exists. There is no `lead_id` column on
   * `bookings`, so the link between the two is recorded here: a timeline entry
   * carrying the booking id, plus a provenance line the mapper already put in
   * the booking's remarks.
   */
  const handleConverted = async ({
    bookingId,
    bookingUuid,
  }: {
    bookingId: string;
    bookingUuid: string | null;
  }) => {
    if (!lead) return;

    // `activity_type` has no "conversion" value and lead_activities would reject
    // an unknown enum (the insert above swallows the error), so this is a note.
    await logActivity("note", `Converted to booking ${bookingId}`, undefined, {
      booking_id: bookingId,
      booking_uuid: bookingUuid,
      lead_code: lead.lead_code,
    });

    // Only ever move the stage FORWARD. A lead already at documents-pending or
    // completed (e.g. a second booking for the same client) must not be dragged
    // back to payment-received.
    const advance = !POST_PAYMENT_STAGES.has(lead.stage);
    const patch: { stage?: "payment_received"; converted_date?: string } = {};
    if (advance) patch.stage = "payment_received";
    // Stamp the first conversion only, so a repeat booking doesn't rewrite it.
    if (!lead.converted_date) patch.converted_date = new Date().toISOString().slice(0, 10);

    if (Object.keys(patch).length > 0) {
      const { error } = await supabase.from("leads").update(patch).eq("id", id);
      if (error) {
        // The booking is already saved — surface this without implying failure.
        toast.warning(`Booking ${bookingId} saved, but updating the lead failed: ${error.message}`);
        return;
      }
    }

    if (advance) {
      const prevStage = lead.stage;
      const prevLabel = STAGES.find((s) => s.id === prevStage)?.label ?? prevStage;
      logAudit({
        actorId: user?.id,
        action: "stage_change",
        entity: "lead",
        entityId: id,
        entityLabel: lead.client_name,
        detail: `Stage: ${prevLabel} → Payment Received (converted to booking ${bookingId})`,
        meta: { from: prevStage, to: "payment_received", booking_id: bookingId },
      });
      if (user) {
        // Reuses the shared stage handler so a converted lead stops chasing the
        // client with follow-ups and reminders, exactly as a manual stage change
        // would.
        const result = await handleStageChange({
          leadId: id,
          oldStage: prevStage,
          newStage: "payment_received",
          clientName: lead.client_name,
          clientEmail: lead.email,
          userId: user.id,
        });
        if (result.followUpsStopped > 0 || result.remindersStopped > 0) {
          toast.info(
            `Auto-stopped ${result.followUpsStopped} follow-up(s) and ${result.remindersStopped} reminder(s)`,
          );
        }
        if (result.warning) toast.warning(result.warning, { duration: 6000 });
      }
    }

    qc.invalidateQueries({ queryKey: ["lead", id] });
    qc.invalidateQueries({ queryKey: ["leads"] });
    toast.success(
      advance
        ? `Converted to booking ${bookingId} · stage set to Payment Received`
        : `Booking ${bookingId} created from this lead`,
    );
  };

  if (isLoading) return <div className="p-8 text-muted-foreground">Loading…</div>;
  if (!lead) return <div className="p-8 space-y-3"><p className="text-muted-foreground">Lead unavailable or you no longer have access.</p><Button variant="outline" onClick={goBack}>Back to leads</Button></div>;
  const navigationBlocked = navigation.isFetching || updateLead.isPending || deleteLead.isPending || emailOpen || reminderOpen || quotationDialogOpen || convertOpen || !!reasonStage || followupConfigOpen || !!logInteraction;

  const interestMeta = INTERESTS.find((i) => i.id === lead.interest);
  const stageMeta = STAGES.find((s) => s.id === lead.stage);
  const flags = (lead.intent_flags ?? {}) as Record<string, boolean>;

  const toggleFlag = (key: string) => {
    const next = { ...flags, [key]: !flags[key] };
    const score = calcScore(next);
    const interest = deriveInterest(score);
    updateLead.mutate({ intent_flags: next, score, interest });
  };

  return (
    <div className="p-4 md:p-8 space-y-5 max-w-6xl mx-auto">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Button variant="ghost" size="sm" onClick={goBack}><ArrowLeft className="h-4 w-4 mr-1" /> Back</Button>
        <nav aria-label="Lead navigation" className="flex items-center gap-2 rounded-full border bg-card p-1 shadow-sm ml-auto">
          <Button type="button" variant="ghost" size="icon" className="h-10 w-10 rounded-full" aria-label="Previous lead" title="Previous lead" disabled={navigationBlocked || !navigation.data?.previous} onClick={() => moveLead("previous")}><ChevronLeft className="h-5 w-5" /></Button>
          <div className="min-w-[88px] text-center" aria-live="polite">
            <div className="text-sm font-semibold tabular-nums">{navigation.isError ? "Unavailable" : navigation.isPending ? "…" : navigation.data?.matches ? `${navigation.data.position} / ${navigation.data.total}` : "Outside filter"}</div>
            <div className="text-[10px] text-muted-foreground">Lead navigation</div>
          </div>
          <Button type="button" size="icon" className="h-10 w-10 rounded-full" aria-label="Next lead" title="Next lead" disabled={navigationBlocked || !navigation.data?.next} onClick={() => moveLead("next")}><ChevronRight className="h-5 w-5" /></Button>
        </nav>
      </div>
      <div className="flex justify-end">
        {/* Wraps because this row now holds up to 7 actions — without it the
            last ones overflow the viewport on a phone. */}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {/* Fire the dialer/WhatsApp link, then open the manual log dialog immediately.
              ASSUMPTION: on mobile the browser tab stays open behind the phone/WhatsApp app,
              so the rep fills in the outcome when they return to the CRM. */}
          <Button variant="outline" size="sm" onClick={() => { window.location.href = `tel:${lead.mobile}`; setLogInteraction({ channel: "call" }); }}><Phone className="h-4 w-4 mr-1" /> Call</Button>
          <Button variant="outline" size="sm" onClick={() => { window.open(`https://wa.me/${lead.mobile.replace(/\D/g,"")}`, "_blank", "noopener,noreferrer"); setLogInteraction({ channel: "whatsapp" }); }}><MessageCircle className="h-4 w-4 mr-1" /> WhatsApp</Button>
          {lead.email && <Button variant="outline" size="sm" onClick={() => setEmailOpen(true)}><Mail className="h-4 w-4 mr-1" /> Email</Button>}
          {/* Always show Send Quotation. It needs an email to send to, so if the
              lead has none, tell the rep to add one instead of hiding the button. */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (!lead.email) { toast.error("Add an email to this lead first to send a quotation."); return; }
              setQuotationDialogOpen(true);
            }}
          >
            <FileText className="h-4 w-4 mr-1" /> Send Quotation
          </Button>
          {/* Convert to Booking: opens the normal booking form with this lead's
              details already filled in. Always shown — if the lead is missing
              something a booking requires, say what is wrong instead of hiding
              the button (same reasoning as Send Quotation above). */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const { ok, reason } = canConvertLead(lead);
              if (!ok) {
                toast.error(reason);
                return;
              }
              setConvertMounted(true);
              setConvertOpen(true);
            }}
          >
            <BriefcaseBusiness className="h-4 w-4 mr-1" /> Convert to Booking
          </Button>
          {lead.email && <Button variant="outline" size="sm" onClick={() => setReminderOpen(true)}><AlarmClock className="h-4 w-4 mr-1" /> Schedule Reminder</Button>}
          {isAdmin && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" title="Delete lead (admin only)">
                  <Trash2 className="h-4 w-4 mr-1" /> Delete
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete this lead?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This permanently removes <span className="font-medium">{lead.client_name}</span> ({lead.lead_code}) along with its
                    timeline and follow-ups. This action cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    onClick={() => deleteLead.mutate()}
                  >
                    Delete lead
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <LeadQualityCard key={id} leadId={id} assignedTo={lead.assigned_to} createdBy={lead.created_by} />
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-xs text-muted-foreground">{lead.lead_code}</div>
                <CardTitle className="text-2xl">{lead.client_name}</CardTitle>
                <div className="text-sm text-muted-foreground">{lead.company_name}</div>
              </div>
              <div className="flex flex-wrap gap-2">
                {interestMeta && <Badge className={interestMeta.className}>{interestMeta.emoji} {interestMeta.label}</Badge>}
                {stageMeta && <Badge variant="secondary"><span className={`h-2 w-2 rounded-full ${stageMeta.color} mr-1.5`} />{stageMeta.label}</Badge>}
                <Badge variant="outline">Score {lead.score}</Badge>
              </div>
            </div>
          </CardHeader>
          <CardContent className="grid sm:grid-cols-2 gap-3 text-sm">
            <Info label="Mobile" value={lead.mobile} />
            <Info label="Alt mobile" value={lead.alt_mobile} />
            <Info label="Email" value={lead.email} />
            <Info label="Service" value={labelFor(SERVICES, lead.service_required)} />
            <Info label="Source" value={labelFor(SOURCES, lead.source)} />
            <Info label="Budget" value={lead.budget ? `₹${Number(lead.budget).toLocaleString("en-IN")}` : "—"} />
            <Info label="Location" value={[lead.city, lead.state].filter(Boolean).join(", ") || "—"} />
            <Info label="Next follow-up" value={lead.next_follow_up_at ? format(new Date(lead.next_follow_up_at), "PPp") : "—"} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Quick actions</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1.5">
              <Label className="text-xs">Stage</Label>
              <Select
                value={lead.stage}
                onValueChange={(v) => {
                  if (v === "lost" || v === "not_interested") {
                    setReasonText(lead.lost_reason ?? "");
                    setReasonStage(v);
                  } else {
                    const stageLabel = STAGES.find((s) => s.id === v)?.label ?? v;
                    const prevStage = lead.stage;
                    const isFollowupTarget = v === "followups";
                    updateLead.mutate({ stage: v }, {
                      onSuccess: async () => {
                        logActivity("stage_change", `Stage changed to ${stageLabel}`);
                        const prevLabel = STAGES.find((s) => s.id === prevStage)?.label ?? prevStage;
                        logAudit({
                          actorId: user?.id, action: "stage_change", entity: "lead",
                          entityId: id, entityLabel: lead.client_name,
                          detail: `Stage: ${prevLabel} → ${stageLabel}`,
                          meta: { from: prevStage, to: v },
                        });
                        if (user) {
                          if (isFollowupTarget) {
                            // Open the config dialog for email reminders
                            setFollowupPrevStage(prevStage);
                            // Create follow-up task with defaults immediately
                            const result = await handleStageChange({
                              leadId: id,
                              oldStage: prevStage,
                              newStage: v,
                              clientName: lead.client_name,
                              clientEmail: lead.email,
                              userId: user.id,
                            });
                            if (result.followUpsStopped > 0 || result.remindersStopped > 0) {
                              toast.info(`Auto-stopped ${result.followUpsStopped} follow-up(s) and ${result.remindersStopped} reminder(s)`);
                            }
                            if (result.warning) toast.warning(result.warning, { duration: 6000 });
                            setFollowupConfigOpen(true);
                            qc.invalidateQueries();
                          } else {
                            const result = await handleStageChange({
                              leadId: id,
                              oldStage: prevStage,
                              newStage: v,
                              clientName: lead.client_name,
                              clientEmail: lead.email,
                              userId: user.id,
                            });
                            if (result.followUpsStopped > 0 || result.remindersStopped > 0) {
                              toast.info(`Auto-stopped ${result.followUpsStopped} follow-up(s) and ${result.remindersStopped} reminder(s)`);
                            }
                            if (result.warning) toast.warning(result.warning, { duration: 6000 });
                            qc.invalidateQueries();
                          }
                        }
                      },
                    });
                  }
                }}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {STAGES.map((s) => <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Interest</Label>
              <Select value={lead.interest} onValueChange={(v) => updateLead.mutate({ interest: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {INTERESTS.map((i) => <SelectItem key={i.id} value={i.id}>{i.emoji} {i.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Assigned to</Label>
              <Select
                value={lead.assigned_to ?? "unassigned"}
                onValueChange={(v) => {
                  const newId = v === "unassigned" ? null : v;
                  updateLead.mutate({ assigned_to: newId }, {
                    onSuccess: () => {
                      const nameOf = (uid: string | null) =>
                        uid ? (assignableUsers?.find((u: any) => u.id === uid)?.full_name ?? "someone") : "Unassigned";
                      logAudit({
                        actorId: user?.id, action: "assign", entity: "lead",
                        entityId: id, entityLabel: lead.client_name,
                        detail: `Assigned: ${nameOf(lead.assigned_to)} → ${nameOf(newId)}`,
                        meta: { from: lead.assigned_to, to: newId },
                      });
                    },
                  });
                }}
              >
                <SelectTrigger><SelectValue placeholder="Unassigned" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="unassigned">Unassigned</SelectItem>
                  {(assignableUsers ?? []).map((u: any) => (
                    <SelectItem key={u.id} value={u.id}>{u.full_name || u.email || "User"}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>
      </div>

      <ExtendedDetails lead={lead} />

      <Tabs defaultValue="timeline">
        <TabsList>
          <TabsTrigger value="timeline">Timeline</TabsTrigger>
          <TabsTrigger value="followups">Follow-ups</TabsTrigger>
          <TabsTrigger value="intent">Intent & Score</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
        </TabsList>

        <TabsContent value="timeline" className="space-y-3">
          <EmailLogSummary emails={emailLog ?? []} />
          <NoteComposer onSubmit={(text) => logActivity("note", "Note added", text)} />
          <Card><CardContent className="p-4">
            <LeadActivityTimeline activities={(activities ?? []) as LeadActivityRow[]} />
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="followups" className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <FollowUpComposer
              leadId={id}
              onFollowUpCreated={() => {
                // If lead has email and is in followup stage, open email config dialog
                const isFollowupStage = lead.stage === "followups";
                if (isFollowupStage && lead.email) {
                  setFollowupConfigOpen(true);
                }
              }}
            />
            <div className="flex items-center gap-2 shrink-0">
              {(lead.stage === "followups") && (
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={() => setFollowupConfigOpen(true)}
                >
                  <Mail className="h-4 w-4 mr-1" /> {hasScheduledReminders ? "Reconfigure Emails" : "Add Email Sequence"}
                </Button>
              )}
              {(followups ?? []).some((f: any) => f.status === "pending") && (
                <Button
                  variant="outline"
                  size="sm"
                  className="text-destructive hover:text-destructive shrink-0"
                  onClick={async () => {
                    const { stoppedFollowUps, stoppedReminders } = await stopAllFollowUps(id);
                    qc.invalidateQueries();
                    logActivity("followup", "Stopped all follow-ups", `Cancelled ${stoppedFollowUps} follow-up(s) and ${stoppedReminders} email reminder(s)`);
                    toast.success("All follow-ups stopped");
                  }}
                >
                  <XCircle className="h-4 w-4 mr-1" /> {hasScheduledReminders ? "Stop All (Task + Emails)" : "Stop Follow-ups"}
                </Button>
              )}
            </div>
          </div>
          <Card><CardContent className="p-4 space-y-2">
            {(followups ?? []).length === 0 && <div className="text-sm text-muted-foreground">No follow-ups scheduled.</div>}
            {followups?.map((f: any) => {
              const overdue = f.status === "pending" && new Date(f.due_at) < new Date();
              const isPending = f.status === "pending";
              return (
                <div key={f.id} className="flex flex-col gap-2 p-2.5 rounded-md border">
                  {/* Main task row */}
                  <div className="flex items-center gap-3">
                    <Calendar className={`h-4 w-4 ${overdue ? "text-destructive" : "text-muted-foreground"}`} />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium">{f.action}</div>
                      <div className="text-xs text-muted-foreground">{format(new Date(f.due_at), "PPp")} · {f.status}</div>
                    </div>
                    {f.status === "pending" && (
                      <Button size="sm" variant="outline" onClick={async () => {
                        await supabase.from("follow_ups").update({ status: "done", completed_at: new Date().toISOString() }).eq("id", f.id);
                        logActivity("followup", "Follow-up completed", f.action);
                        qc.invalidateQueries();
                        toast.success("Marked done");
                      }}><Check className="h-4 w-4" /></Button>
                    )}
                  </div>
                  {/* Email reminder status row - only shown for pending follow-ups */}
                  {isPending && (
                    <EmailStatusRow
                      activeReminder={activeReminder}
                      pausedReminder={pausedReminder}
                      sentReminders={sentReminders}
                      leadReminders={leadReminders ?? []}
                    />
                  )}
                </div>
              );
            })}
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="intent">
          <Card><CardContent className="p-4 grid sm:grid-cols-2 gap-3">
            {INTENT_FLAGS.map((f) => (
              <label key={f.key} className="flex items-center gap-3 rounded-md border p-3 hover:bg-accent/40 cursor-pointer">
                <Checkbox checked={!!flags[f.key]} onCheckedChange={() => toggleFlag(f.key)} />
                <div className="flex-1">
                  <div className="text-sm font-medium">{f.label}</div>
                  <div className="text-xs text-muted-foreground">+{f.weight} score</div>
                </div>
              </label>
            ))}
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="notes">
          <Card><CardContent className="p-4 space-y-3">
            <Textarea defaultValue={lead.notes ?? ""} rows={6} onBlur={(e) => updateLead.mutate({ notes: e.currentTarget.value })} placeholder="Permanent notes about this lead…" />
            <div className="text-xs text-muted-foreground">Auto-saves on blur.</div>
          </CardContent></Card>
        </TabsContent>
      </Tabs>

      {lead.email && (
        <EmailComposeDialog
          lead={lead}
          open={emailOpen}
          onOpenChange={setEmailOpen}
          onSent={(subject) => logActivity("email", `Emailed ${lead.email}`, subject)}
        />
      )}

      {lead.email && (
        <ScheduleReminderDialog
          lead={lead}
          open={reminderOpen}
          onOpenChange={setReminderOpen}
          userId={user?.id ?? ""}
          onScheduled={(subject) => logActivity("reminder", `Scheduled reminder for ${lead.email}`, subject)}
        />
      )}

      {lead.email && (
        <SendQuotationDialog
          open={quotationDialogOpen}
          onOpenChange={setQuotationDialogOpen}
          clientName={lead.client_name || ""}
          clientEmail={lead.email}
          defaultState={lead.state || ""}
          defaultCity={lead.city || ""}
          leadId={lead.id}
          // `kind: "quotation"` makes this countable without matching on the
          // title string — reporting needs "quotations shared" separated from
          // ordinary emails, and both are logged as type "email".
          onSent={(subject) =>
            logActivity("email", `Sent quotation to ${lead.email}`, subject, { kind: "quotation" })
          }
        />
      )}

      {convertMounted && (
        <Suspense fallback={null}>
          <NewBookingDialog
            open={convertOpen}
            onOpenChange={setConvertOpen}
            prefill={bookingPrefill}
            onSaved={handleConverted}
          />
        </Suspense>
      )}

      <Dialog open={!!reasonStage} onOpenChange={(o) => { if (!o) setReasonStage(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reason required</DialogTitle>
            <DialogDescription>
              Please note why this lead is marked{" "}
              <span className="font-medium text-foreground">{reasonStage === "lost" ? "Lost" : "Not interested"}</span>. This is mandatory.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            autoFocus
            rows={3}
            value={reasonText}
            onChange={(e) => setReasonText(e.target.value)}
            placeholder="e.g. Chose a competitor · budget too high · wrong fit · no response…"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReasonStage(null)}>Cancel</Button>
            <Button
              disabled={!reasonText.trim() || updateLead.isPending}
              onClick={() => {
                const stage = reasonStage!;
                const prevStage2 = lead.stage;
                updateLead.mutate({ stage, lost_reason: reasonText.trim() }, {
                  onSuccess: async () => {
                    if (user) {
                      const result = await handleStageChange({
                        leadId: id,
                        oldStage: prevStage2,
                        newStage: stage,
                        clientName: lead.client_name,
                        clientEmail: lead.email,
                        userId: user.id,
                      });
                      if (result.followUpsStopped > 0 || result.remindersStopped > 0) {
                        toast.info(`Auto-stopped ${result.followUpsStopped} follow-up(s) and ${result.remindersStopped} reminder(s)`);
                      }
                      qc.invalidateQueries();
                    }
                  },
                });
                logActivity("stage_change", `Marked ${stage === "lost" ? "Lost" : "Not interested"}`, reasonText.trim());
                setReasonStage(null);
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!logInteraction}
        onOpenChange={(o) => {
          if (!o) {
            setLogInteraction(null);
            setLogOutcome("");
            setLogDuration("");
            setLogNotes("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{logInteraction?.channel === "whatsapp" ? "Log WhatsApp" : "Log call"}</DialogTitle>
            <DialogDescription>
              Record what happened with {lead.client_name}. Outcome is required.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Outcome</Label>
              <RadioGroup value={logOutcome} onValueChange={setLogOutcome}>
                {(logInteraction?.channel === "whatsapp" ? WHATSAPP_OUTCOMES : CALL_OUTCOMES).map((o) => (
                  <label key={o} className="flex items-center gap-3 rounded-md border p-2.5 hover:bg-accent/40 cursor-pointer">
                    <RadioGroupItem value={o} id={`outcome-${o}`} />
                    <span className="text-sm">{o}</span>
                  </label>
                ))}
              </RadioGroup>
            </div>
            {logInteraction?.channel === "call" && (
              <div className="space-y-1.5">
                <Label htmlFor="call-duration">Duration (min)</Label>
                <Input
                  id="call-duration"
                  inputMode="numeric"
                  value={logDuration}
                  onChange={(e) => setLogDuration(e.target.value)}
                  placeholder="e.g. 3"
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="interaction-notes">Notes</Label>
              <Textarea
                id="interaction-notes"
                rows={3}
                value={logNotes}
                onChange={(e) => setLogNotes(e.target.value)}
                placeholder="What was discussed…"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setLogInteraction(null)}>Cancel</Button>
            <Button
              disabled={!logOutcome}
              onClick={() => {
                const channel = logInteraction!.channel;
                const outcome = logOutcome;
                const durationText = logDuration.trim();
                const parsed = Number.parseFloat(durationText);
                const durationMin = channel === "call" && durationText && Number.isFinite(parsed) ? parsed : undefined;
                const notes = logNotes.trim();
                const title = `${channel === "whatsapp" ? "WhatsApp" : "Call"} - ${outcome}`;
                const payload: Record<string, any> = {
                  channel,
                  outcome,
                  ...(durationText ? { durationText } : {}),
                  ...(durationMin != null ? { durationMin } : {}),
                };
                logActivity(channel, title, notes || undefined, payload);
                setLogInteraction(null);
                setLogOutcome("");
                setLogDuration("");
                setLogNotes("");
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {lead && (
        <FollowupConfigDialog
          open={followupConfigOpen}
          onOpenChange={setFollowupConfigOpen}
          leadId={id}
          clientName={lead.client_name}
          clientEmail={lead.email}
          userId={user?.id ?? ""}
          onConfirm={async (config: EmailConfig) => {
            // User chose custom settings - triggerStageReminder handles cancellation internally
            if (user && lead.email) {
              // Invalidate lead query to get fresh data before calling triggerStageReminder
              await qc.invalidateQueries({ queryKey: ["lead", id] });
              const created = await triggerStageReminder({
                leadId: id,
                newStage: lead.stage,
                clientName: lead.client_name,
                clientEmail: lead.email,
                userId: user.id,
                emailConfig: {
                  snippetId: config.snippetId,
                  intervalDays: config.intervalDays,
                  stopDays: config.stopDays,
                  sendAt: config.sendAt,
                },
              });
              if (created) {
                toast.success("Email reminders configured successfully");
              } else {
                toast.error("Could not create email reminder. The lead may have moved out of the followups stage or the trigger is disabled.");
              }
              qc.invalidateQueries();
            }
          }}
          onCancel={() => {
            // User cancelled - defaults already applied
          }}
        />
      )}
    </div>
  );
}

const EMAIL_TEMPLATES = [
  { id: "quotation", label: "Quotation" },
  { id: "welcome", label: "Welcome / Intro" },
  { id: "followup", label: "Follow-up" },
  { id: "documents", label: "Documents required" },
  { id: "payment", label: "Payment reminder" },
  { id: "thankyou", label: "Thank you" },
  { id: "custom", label: "Blank (write my own)" },
] as const;

function buildTemplate(id: string, lead: any, senderName: string) {
  const name = lead.client_name || "there";
  const service = labelFor(SERVICES, lead.service_required);
  const sign = `\n\nWarm regards,\n${senderName || "Team EaseMyOffice"}\nEaseMyOffice`;
  switch (id) {
    case "quotation":
      return {
        subject: `Quotation for ${service} — EaseMyOffice`,
        body: `Dear ${name},\n\nThank you for your interest in our ${service} service. As discussed, here is our quotation:\n\n• Service: ${service}\n• Price: [enter amount]\n• Inclusions: [enter what's included]\n• Validity: 15 days\n\nPlease let me know if you have any questions — we'd be glad to help you get started.${sign}`,
      };
    case "welcome":
      return {
        subject: `Welcome to EaseMyOffice, ${name}!`,
        body: `Dear ${name},\n\nThank you for choosing EaseMyOffice for your ${service} requirement. We're excited to work with you.\n\nI'll be your point of contact throughout the process. Feel free to reach out any time with questions.${sign}`,
      };
    case "followup":
      return {
        subject: `Following up — ${service}`,
        body: `Dear ${name},\n\nI hope you're doing well. I wanted to follow up regarding your ${service} enquiry. Please let me know if you'd like to move ahead or if there's anything I can clarify.\n\nHappy to help however I can.${sign}`,
      };
    case "documents":
      return {
        subject: `Documents required for ${service}`,
        body: `Dear ${name},\n\nTo proceed with your ${service}, please share the following documents:\n\n• [Document 1]\n• [Document 2]\n• [Document 3]\n\nYou can simply reply to this email with the files attached. Once received, we'll begin processing right away.${sign}`,
      };
    case "payment":
      return {
        subject: `Payment details for ${service}`,
        body: `Dear ${name},\n\nThank you for confirming your ${service} order. Please find the payment details below:\n\n• Amount: [enter amount]\n• Payment link / account: [enter details]\n\nOnce the payment is completed, kindly share the confirmation so we can proceed.${sign}`,
      };
    case "thankyou":
      return {
        subject: `Thank you, ${name}`,
        body: `Dear ${name},\n\nThank you for your time today. It was a pleasure speaking with you about your ${service} requirement. Please don't hesitate to reach out if you need anything further.${sign}`,
      };
    default:
      return { subject: "", body: `Dear ${name},\n\n${sign}` };
  }
}

const COMPOSE_EXPANDED_KEY = "lead:email-compose:expanded";

function textToHtml(text: string) {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1e293b;line-height:1.6;white-space:normal">${esc.replace(/\n/g, "<br>")}</div>`;
}

type EmailLogEntry = { id: string; subject: string | null; sent_at: string; status: string; error: string | null; resend_message_id: string | null };

// Provider acceptance is not proof of delivery to the recipient.
function EmailLogSummary({ emails }: { emails: EmailLogEntry[] }) {
  if (emails.length === 0) return null;
  const accepted = emails.filter((e) => e.status === "sent").length;
  const failed = emails.filter((e) => e.status === "failed").length;
  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="secondary" className="gap-1 text-xs font-normal">
            <Mail className="h-3 w-3 text-blue-500" />
            {accepted} accepted for delivery
          </Badge>
          {failed > 0 && <Badge variant="destructive">{failed} failed</Badge>}
        </div>
        <p className="text-xs text-muted-foreground">Recent email attempts. Provider acceptance does not confirm receipt.</p>
        <ul className="space-y-2">
          {emails.slice(0, 10).map((e) => (
            <li key={e.id} className="space-y-1 border-b pb-2 last:border-0">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant={e.status === "failed" ? "destructive" : "secondary"}>
                  {e.status === "sent" ? "Accepted" : e.status === "failed" ? "Failed" : e.status}
                </Badge>
                <span className="break-words">{e.subject || "(no subject)"}</span>
                <span className="text-muted-foreground">{format(new Date(e.sent_at), "dd MMM, h:mm a")}</span>
              </div>
              {e.error && <p className="text-xs text-destructive break-words">{e.error}</p>}
              {e.resend_message_id && <p className="text-xs text-muted-foreground break-all">Message ID: {e.resend_message_id}</p>}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function EmailComposeDialog({
  lead, open, onOpenChange, onSent,
}: {
  lead: any; open: boolean; onOpenChange: (v: boolean) => void; onSent: (subject: string) => void;
}) {
  const { profile, user } = useAuth();
  const senderName = profile?.full_name ?? "";
  const [templateId, setTemplateId] = useState<string>("quotation");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  // A lead can have a second address; the sender can add more plus CC/BCC.
  const mail = useEmailRecipients({
    primary: lead.email,
    alsoTo: [lead.alt_email],
    resetKey: open,
  });
  // Remembered across sessions: anyone who prefers composing full-screen almost
  // certainly wants it that way every time.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    try {
      setExpanded(localStorage.getItem(COMPOSE_EXPANDED_KEY) === "1");
    } catch {
      /* private mode / storage disabled — just use the default */
    }
  }, []);
  const toggleExpanded = () => {
    setExpanded((v) => {
      const next = !v;
      try {
        localStorage.setItem(COMPOSE_EXPANDED_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // Load the selected template's content into the subject/body fields.
  const applyTemplate = (id: string) => {
    setTemplateId(id);
    const t = buildTemplate(id, lead, senderName);
    setSubject(t.subject);
    setBody(t.body);
  };

  // Pre-fill with the Quotation template each time the dialog is opened.
  useEffect(() => {
    if (open) {
      const t = buildTemplate("quotation", lead, senderName);
      setTemplateId("quotation");
      setSubject(t.subject);
      setBody(t.body);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const send = async () => {
    if (!subject.trim()) return toast.error("Please add a subject");
    if (!body.trim()) return toast.error("Please write the email body");
    if (!mail.hasRecipients) return toast.error("Add at least one recipient email");
    setSending(true);
    try {
      const { data, error } = await supabase.functions.invoke("send-client-email", {
        body: {
          to: mail.recipients.to,
          cc: mail.recipients.cc.length ? mail.recipients.cc : undefined,
          bcc: mail.recipients.bcc.length ? mail.recipients.bcc : undefined,
          subject: subject.trim(),
          html: textToHtml(body),
          text: body,
          replyTo: user?.email,
          // Link the send in email_log (the edge function writes the row).
          lead_id: lead.id,
          created_by: user?.id,
        },
      });
      if (error) throw new Error(error.message);
      if (!data?.ok) throw new Error(data?.error || "Failed to send email");
      toast.success(`Email sent to ${mail.recipients.to.join(", ")}`);
      onSent(subject.trim());
      onOpenChange(false);
    } catch (e: unknown) {
      toast.error(getErrorMessage(e, "Could not send email"));
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* DialogContent is a `grid` by default, which can't give the textarea a
          growable track. Switching to a fixed-height flex column lets the header
          and footer stay put while the message field takes whatever is left —
          that's what makes the expanded mode actually usable. */}
      <DialogContent
        className={cn(
          "flex flex-col gap-0 p-0",
          expanded
            ? "h-[94vh] w-[96vw] max-w-6xl"
            : "max-h-[88vh] w-[calc(100vw-2rem)] sm:max-w-2xl",
        )}
      >
        <DialogHeader className="shrink-0 space-y-1.5 border-b px-6 py-4 pr-24">
          <DialogTitle>Send email to client</DialogTitle>
          <DialogDescription>Choose who it goes to below.</DialogDescription>
        </DialogHeader>

        {/* Sits left of DialogContent's own close button, which is at right-4. */}
        <button
          type="button"
          onClick={toggleExpanded}
          className="absolute right-12 top-4 rounded-sm p-0.5 text-muted-foreground opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-pressed={expanded}
          aria-label={expanded ? "Exit full screen" : "Expand to full screen"}
          title={expanded ? "Exit full screen" : "Expand to full screen"}
        >
          {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </button>

        {/* min-h-0 is what allows this flex child to shrink instead of forcing the
            dialog taller than its own max height. */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
            <div className="space-y-1.5">
              <Label className="text-xs">Template</Label>
              <Select value={templateId} onValueChange={applyTemplate}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {EMAIL_TEMPLATES.map((t) => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 md:col-span-2">{mail.fields}</div>
            <div className="space-y-1.5">
              <Label className="text-xs">Subject</Label>
              <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Email subject" />
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col space-y-1.5">
            <Label className="text-xs">Message</Label>
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write your message…"
              className={cn(
                "resize-none leading-relaxed",
                // Grow to fill when expanded; otherwise a fixed comfortable
                // height that still shows the sign-off without scrolling.
                expanded ? "min-h-0 flex-1" : "h-[42vh] min-h-[260px]",
              )}
            />
          </div>
        </div>

        <DialogFooter className="shrink-0 items-center gap-2 border-t px-6 py-4 sm:justify-between">
          <span className="text-xs text-muted-foreground sm:mr-auto">
            Replies from the client will go to {user?.email || "your email"}.
          </span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>Cancel</Button>
            <Button onClick={send} disabled={sending}>
              {sending ? <><Loader2 className="h-4 w-4 mr-1 animate-spin" /> Sending…</> : <><Send className="h-4 w-4 mr-1" /> Send email</>}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Info({ label, value }: { label: string; value: any }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value || "—"}</div>
    </div>
  );
}

function ExtendedDetails({ lead }: { lead: any }) {
  const revenue = lead.revenue != null && lead.revenue !== "" ? `₹${Number(lead.revenue).toLocaleString("en-IN")}` : null;
  const fields: [string, any][] = [
    ["Lead ID", lead.external_lead_id],
    ["Date Received", lead.received_date],
    ["Assigned To", lead.assigned_agent],
    ["Lead Status", lead.lead_status],
    ["Lead Outcome", lead.lead_outcome],
    ["Call Outcome", lead.call_outcome],
    ["Lost Reason", lead.lost_reason],
    ["Converted Date", lead.converted_date],
    ["Revenue", revenue],
    ["Last Follow-up", lead.last_follow_up],
    ["Next Follow-up", lead.next_follow_up],
    ["Follow-up 3", lead.follow_up_3],
    ["Latest Remark", lead.latest_remark],
    ["Remark Updated On", lead.remark_updated_on],
    ["Last Synced", lead.last_synced],
  ];
  const shown = fields.filter(([, v]) => v != null && String(v).trim() !== "");
  if (shown.length === 0) return null;
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Sales & pipeline details</CardTitle></CardHeader>
      <CardContent className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
        {shown.map(([label, value]) => (
          <div key={label}>
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="font-medium whitespace-pre-wrap break-words">{String(value)}</div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function NoteComposer({ onSubmit }: { onSubmit: (text: string) => Promise<void> | void }) {
  const [val, setVal] = useState("");
  return (
    <Card><CardContent className="p-3 flex gap-2">
      <Input placeholder="Quick note…" value={val} onChange={(e) => setVal(e.target.value)} />
      <Button onClick={async () => { if (!val.trim()) return; await onSubmit(val.trim()); setVal(""); }}>Add</Button>
    </CardContent></Card>
  );
}

function FollowUpComposer({ leadId, onFollowUpCreated }: { leadId: string; onFollowUpCreated?: () => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [action, setAction] = useState("");
  const [due, setDue] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() + 1); d.setMinutes(0); d.setSeconds(0);
    return d.toISOString().slice(0, 16);
  });

  const createFollowUp = async (openEmailConfig: boolean) => {
    if (!action.trim()) return toast.error("Please enter an action first (e.g. Call to confirm KYC)");
    if (!user) return toast.error("You must be signed in to schedule a follow-up");
    if (!due) return toast.error("Please pick a date and time");
    const { error } = await supabase.from("follow_ups").insert({ lead_id: leadId, owner_id: user.id, action: action.trim(), due_at: new Date(due).toISOString() });
    if (error) return toast.error(error.message);
    // Log the follow-up creation as an activity on the lead's timeline
    await supabase.from("lead_activities").insert({ lead_id: leadId, actor_id: user.id, type: "followup" as any, title: "Follow-up scheduled", body: `${action.trim()} — due ${new Date(due).toLocaleDateString()}` });
    setAction("");
    qc.invalidateQueries();
    toast.success("Follow-up scheduled");
    // Open email config dialog if requested
    if (openEmailConfig) onFollowUpCreated?.();
  };

  return (
    <Card><CardContent className="p-3 space-y-2">
      <div className="grid sm:grid-cols-[1fr_auto] gap-2 items-center">
        <Input placeholder="Next action (e.g. Call to confirm KYC)" value={action} onChange={(e) => setAction(e.target.value)} />
        <DateTimePicker value={due} onChange={setDue} />
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={() => createFollowUp(false)}>
          <Plus className="h-4 w-4 mr-1" /> Schedule Task Only
        </Button>
        <Button size="sm" onClick={() => createFollowUp(true)}>
          <Mail className="h-4 w-4 mr-1" /> Schedule + Email Client
        </Button>
      </div>
    </CardContent></Card>
  );
}

// ── Schedule Reminder Dialog ──

const SCHEDULE_REMINDER_TEMPLATES = [
  { id: "quotation", label: "Quotation" },
  { id: "welcome", label: "Welcome / Intro" },
  { id: "followup", label: "Follow-up" },
  { id: "documents", label: "Documents required" },
  { id: "payment", label: "Payment reminder" },
  { id: "thankyou", label: "Thank you" },
  { id: "custom", label: "Blank (write my own)" },
] as const;

function buildScheduleTemplate(id: string, clientName: string) {
  const name = clientName.trim() || "there";
  const sign = `<br><br>Warm regards,<br>Team EaseMyOffice<br><span style="color:#6b7280;font-size:13px">EaseMyOffice</span>`;
  const wrap = (html: string) =>
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1e293b;line-height:1.6">${html}</div>`;

  switch (id) {
    case "quotation":
      return { subject: "Quotation for your service - EaseMyOffice", body_html: wrap(`Dear ${name},<br><br>Thank you for your interest in our services. As discussed, here is our quotation:<br><br><ul style="margin:8px 0;padding-left:20px"><li><b>Service:</b> [enter service]</li><li><b>Price:</b> [enter amount]</li><li><b>Inclusions:</b> [enter details]</li><li><b>Validity:</b> 15 days</li></ul><br>Please let me know if you have any questions.${sign}`) };
    case "welcome":
      return { subject: `Welcome to EaseMyOffice, ${name}!`, body_html: wrap(`Dear ${name},<br><br>Thank you for choosing EaseMyOffice. We are excited to work with you.<br><br>I will be your point of contact throughout the process. Feel free to reach out any time with questions.${sign}`) };
    case "followup":
      return { subject: "Following up - EaseMyOffice", body_html: wrap(`Dear ${name},<br><br>I hope you are doing well. I wanted to follow up regarding your recent enquiry. Please let me know if you would like to move ahead or if there is anything I can clarify.<br><br>Happy to help however I can.${sign}`) };
    case "documents":
      return { subject: "Documents required - EaseMyOffice", body_html: wrap(`Dear ${name},<br><br>To proceed with your request, please share the following documents:<br><br><ul style="margin:8px 0;padding-left:20px"><li>[Document 1]</li><li>[Document 2]</li><li>[Document 3]</li></ul><br>You can simply reply to this email with the files attached.${sign}`) };
    case "payment":
      return { subject: "Payment reminder - EaseMyOffice", body_html: wrap(`Dear ${name},<br><br>This is a friendly reminder regarding the pending payment. Please find the details below:<br><br><ul style="margin:8px 0;padding-left:20px"><li><b>Amount:</b> [enter amount]</li><li><b>Payment link / account:</b> [enter details]</li></ul><br>Once the payment is completed, kindly share the confirmation so we can proceed.${sign}`) };
    case "thankyou":
      return { subject: `Thank you, ${name}`, body_html: wrap(`Dear ${name},<br><br>Thank you for your time. It was a pleasure speaking with you. Please do not hesitate to reach out if you need anything further.${sign}`) };
    default:
      return { subject: "", body_html: wrap(`Dear ${name},<br><br>${sign}`) };
  }
}

function defaultReminderSendAt() {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function ScheduleReminderDialog({
  lead, open, onOpenChange, userId, onScheduled,
}: {
  lead: any; open: boolean; onOpenChange: (v: boolean) => void; userId: string; onScheduled: (subject: string) => void;
}) {
  const { roles } = useAuth();
  const qc = useQueryClient();
  const isRenewalUser = roles.includes("renewals") && !roles.includes("sales") && !roles.includes("bd");
  const reminderFromEmail = isRenewalUser ? "EaseMyOffice Renewals <renewals@easemyoffice.in>" : null;

  const [templateId, setTemplateId] = useState<string>("followup");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [editorKey, setEditorKey] = useState(0);
  const [sendAt, setSendAt] = useState(defaultReminderSendAt);
  const [repeat, setRepeat] = useState(false);
  const [intervalDays, setIntervalDays] = useState("7");
  const [stopDays, setStopDays] = useState("30");
  const [submitting, setSubmitting] = useState(false);

  // Expand toggle — remembered so "full screen" preference sticks.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    try { setExpanded(localStorage.getItem("lead:schedule-reminder:expanded") === "1"); } catch { /* */ }
  }, []);
  const toggleExpanded = () => {
    setExpanded((v) => {
      const next = !v;
      try { localStorage.setItem("lead:schedule-reminder:expanded", next ? "1" : "0"); } catch { /* */ }
      return next;
    });
  };

  // Apply template when selected
  const applyTemplate = (id: string) => {
    setTemplateId(id);
    const t = buildScheduleTemplate(id, lead.client_name);
    setSubject(t.subject);
    setMessage(t.body_html);
    setEditorKey((k) => k + 1);
  };

  // Pre-fill when dialog opens
  useEffect(() => {
    if (open) {
      const t = buildScheduleTemplate("followup", lead.client_name);
      setTemplateId("followup");
      setSubject(t.subject);
      setMessage(t.body_html);
      setEditorKey((k) => k + 1);
      setSendAt(defaultReminderSendAt());
      setRepeat(false);
      setIntervalDays("7");
      setStopDays("30");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleSchedule = async () => {
    if (!subject.trim()) return toast.error("Subject is required.");
    if (!htmlToText(message).trim()) return toast.error("Message is required.");
    if (!sendAt) return toast.error("Pick a date & time to send.");

    setSubmitting(true);
    try {
      const start = new Date(sendAt);
      let interval = 0;
      let until: string | null = null;
      if (repeat) {
        interval = Math.max(1, parseInt(intervalDays, 10) || 7);
        const stopD = Math.max(1, parseInt(stopDays, 10) || 30);
        until = new Date(start.getTime() + stopD * 86400000).toISOString();
      }

      const { error } = await supabase.from("reminders").insert({
        to_email: lead.email.trim(),
        client_name: lead.client_name?.trim() || "",
        subject: subject.trim(),
        message,
        is_html: true,
        send_at: start.toISOString(),
        status: "scheduled",
        repeat_interval_days: interval,
        repeat_until: until,
        created_by: userId,
        assigned_to: userId,
        from_email: reminderFromEmail,
        lead_id: lead.id,
      });
      if (error) throw new Error(error.message);

      toast.success("Reminder scheduled");
      onScheduled(subject.trim());
      qc.invalidateQueries({ queryKey: ["reminders"] });
      qc.invalidateQueries({ queryKey: ["lead-reminders", lead.id] });
      onOpenChange(false);
    } catch (e: unknown) {
      toast.error(getErrorMessage(e, "Could not schedule reminder"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex flex-col gap-0 p-0",
          expanded
            ? "h-[94vh] w-[96vw] max-w-6xl"
            : "max-h-[90vh] w-[calc(100vw-2rem)] sm:max-w-2xl",
        )}
      >
        <DialogHeader className="shrink-0 space-y-1.5 border-b px-6 py-4 pr-24">
          <DialogTitle className="flex items-center gap-2">
            <AlarmClock className="h-5 w-5" /> Schedule Reminder
          </DialogTitle>
          <DialogDescription>
            Schedule an email reminder to {lead.email}
          </DialogDescription>
        </DialogHeader>

        {/* Expand toggle — next to the close X */}
        <button
          type="button"
          onClick={toggleExpanded}
          className="absolute right-12 top-4 rounded-sm p-0.5 text-muted-foreground opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-pressed={expanded}
          aria-label={expanded ? "Exit full screen" : "Expand to full screen"}
          title={expanded ? "Exit full screen" : "Expand to full screen"}
        >
          {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </button>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-4 space-y-4">
          {/* Template selector */}
          <div className="space-y-1.5">
            <Label className="text-xs">Template</Label>
            <Select value={templateId} onValueChange={applyTemplate}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {SCHEDULE_REMINDER_TEMPLATES.map((t) => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {/* Subject */}
          <div className="space-y-1.5">
            <Label className="text-xs">Subject</Label>
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Email subject" />
          </div>

          {/* Message body */}
          <div className={cn("space-y-1.5", expanded && "flex min-h-0 flex-1 flex-col")}>
            <Label className="text-xs">Message</Label>
            <RichTextEditor key={editorKey} html={message} onChange={setMessage} minHeight={expanded ? 400 : 200} />
          </div>

          {/* Send at */}
          <div className="space-y-1.5">
            <Label className="text-xs">Send at</Label>
            <DateTimePicker value={sendAt} onChange={setSendAt} />
          </div>

          {/* Repeat config */}
          <div className="space-y-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={repeat} onCheckedChange={(v) => setRepeat(!!v)} />
              <span className="text-sm">Repeat this reminder</span>
            </label>
            {repeat && (
              <div className="space-y-3 pl-6">
                <div className="space-y-1.5">
                  <Label className="text-xs">Frequency</Label>
                  <div className="flex flex-wrap gap-2">
                    {([
                      { label: "Every day", value: "1" },
                      { label: "Alternate day", value: "2" },
                      { label: "Weekly", value: "7" },
                    ] as const).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setIntervalDays(opt.value)}
                        className={cn(
                          "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                          intervalDays === opt.value
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-card hover:bg-accent hover:text-accent-foreground",
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1.5 max-w-[200px]">
                  <Label className="text-xs">Stop after (days)</Label>
                  <Input type="number" min="1" placeholder="e.g. 30" value={stopDays} onChange={(e) => setStopDays(e.target.value)} />
                </div>
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="shrink-0 border-t px-6 py-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>Cancel</Button>
          <Button onClick={handleSchedule} disabled={submitting}>
            {submitting ? <><Loader2 className="h-4 w-4 mr-1 animate-spin" /> Scheduling...</> : <><AlarmClock className="h-4 w-4 mr-1" /> Schedule Reminder</>}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
