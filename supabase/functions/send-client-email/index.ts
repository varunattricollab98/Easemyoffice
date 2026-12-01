// Sends a one-off client-facing email from the CRM via Resend.
// Called from the browser via supabase.functions.invoke("send-client-email", { body }).
// Supabase verifies the caller's JWT automatically, so only logged-in users can send.
//
// Required Edge Function secrets (set in Supabase -> Edge Functions -> Secrets):
//   RESEND_API_KEY   -> your Resend API key
//   CRM_FROM_EMAIL   -> e.g. "EaseMyOffice <crm@easemyoffice.in>" (must be a
//                        verified domain in Resend to email real clients)
//   (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically and
//    are used to record each send in the public.email_log table)
//
// Every client-facing send includes the sales archive mailbox in BCC.
// Caller-supplied department copies are preserved. Internal reports and HR
// notifications use separate functions and are not copied here.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
const FROM_EMAIL =
  Deno.env.get("CRM_FROM_EMAIL") ??
  Deno.env.get("REPORTS_FROM_EMAIL") ??
  "EaseMyOffice CRM <onboarding@resend.dev>";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

// Invisible marker embedded in every CRM-sent email (hidden-preheader style,
// which Gmail indexes for its preview snippet). Gmail can filter archive
// copies using Has the words: EMO-CRM-SENT.
const CRM_MARKER = `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">EMO-CRM-SENT</div>`;

function escHtml(s: unknown) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function isEmail(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const at = v.indexOf("@");
  const dot = v.lastIndexOf(".");
  return at > 0 && dot > at + 1 && dot < v.length - 1 && v.indexOf(" ") === -1;
}

// Accept a single address, a comma-separated string, or an array — return valid emails.
function toEmailList(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : String(v ?? "").split(",");
  return raw.map((s) => String(s).trim()).filter(isEmail);
}

// Allow callers to override the sender (e.g. renewals@easemyoffice.in for the
// renewal team), but only for our own verified domain so it can't be abused.
// Accepts either a bare address or a "Display Name <addr@easemyoffice.in>" form.
function safeFrom(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const m = v.match(/<([^>]+)>/);
  const addr = (m ? m[1] : v).trim().toLowerCase();
  return isEmail(addr) && addr.endsWith("@easemyoffice.in") ? v.trim() : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    if (req.method !== "POST") throw new Error("Use POST");
    const { to, subject, html, text, replyTo, cc, bcc, attachments, from, lead_id, booking_id, created_by } = await req.json().catch(() => ({}));

    const toList = toEmailList(to);
    if (!toList.length) throw new Error("A valid recipient email ('to') is required.");
    if (!subject || typeof subject !== "string") throw new Error("A subject is required.");
    if ((!html || typeof html !== "string") && (!text || typeof text !== "string"))
      throw new Error("An email body is required.");
    if (!RESEND_API_KEY)
      throw new Error("Email is not configured yet. Add RESEND_API_KEY in Supabase Edge Function secrets.");

    const fromEmail = safeFrom(from) ?? FROM_EMAIL;
    const payload: Record<string, unknown> = { from: fromEmail, to: toList, subject };
    if (html) payload.html = html + CRM_MARKER;
    if (text) payload.text = text;
    // Ensure the hidden marker rides along even for text-only sends, so an
    // optional caller-supplied BCC copy is still reliably labelled "CRM-Sent".
    if (!html && text) {
      payload.html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;white-space:pre-wrap;color:#0f172a">${escHtml(text)}</div>` + CRM_MARKER;
    }
    if (isEmail(replyTo)) payload.reply_to = replyTo;
    // CC accepts a single address, a comma-separated string, or an array.
    const ccList = toEmailList(cc);
    if (ccList.length) payload.cc = Array.from(new Set(ccList));
    // Always archive client-facing sales messages, including when BCC is blank.
    // Avoid duplicate envelope recipients across To/CC/BCC, case-insensitively.
    const seen = new Set([...toList, ...ccList].map(email => email.toLowerCase()));
    const bccList = ["contact@easemyoffice.in", ...toEmailList(bcc)].filter(email => {
      const key = email.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (bccList.length) payload.bcc = bccList;
    if (Array.isArray(attachments) && attachments.length) {
      payload.attachments = attachments
        .filter((a: any) => a && a.filename && a.path)
        .map((a: any) => ({ filename: a.filename, path: a.path }));
    }

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const bodyText = await res.text();
    let id: string | null = null;
    let providerMessage = "";
    try {
      const parsed = JSON.parse(bodyText);
      id = res.ok && typeof parsed?.id === "string" ? parsed.id : null;
      if (typeof parsed?.message === "string") providerMessage = parsed.message.slice(0, 500);
    } catch { /* non-JSON provider response */ }
    const rejection = res.ok ? null : `Email provider rejected the send (HTTP ${res.status})${providerMessage ? ": " + providerMessage : ""}`;

    // Record both provider acceptance and explicit rejection. A rejected send
    // is not a bounce; later delivery events require separate provider tracking.
    // Logging failure must never cause the caller to retry an accepted email.
    try {
      if (SUPABASE_URL && SERVICE_ROLE) {
        const supabase = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
        const { error: logError } = await supabase.from("email_log").insert({
          to_email: toList.join(","),
          subject,
          resend_message_id: id,
          lead_id: lead_id ?? null,
          booking_id: booking_id ?? null,
          source: "send-client-email",
          created_by: created_by ?? null,
          status: rejection ? "failed" : "sent",
          error: rejection,
        });
        if (logError) console.warn("email_log insert failed", logError.code);
      }
    } catch (_logErr) { console.warn("email_log insert failed"); }

    if (rejection) throw new Error(rejection);

    return new Response(JSON.stringify({ ok: true, id }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    // Return 200 with an ok:false flag so the browser client can read the
    // actual error message (Supabase's invoke() hides the body on non-2xx).
    return new Response(JSON.stringify({ ok: false, error: (e as Error).message }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
