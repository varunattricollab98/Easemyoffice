// Install in the linked Google Sheet's Apps Script project. Read-only sheet access.
// Set FRESH_SALES_SYNC_TOKEN in Script Properties to the same random secret
// configured in the Supabase Edge Function. Never put secrets in source control.
function syncFreshSalesToCRM() {
  return runFreshSalesSync_(false);
}
function runFreshSalesSync_(force) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { console.log("Another sync is running; skipped."); return false; }
  try {
    const props = PropertiesService.getScriptProperties();
    const token = props.getProperty("FRESH_SALES_SYNC_TOKEN");
    if (!token) throw new Error("Missing FRESH_SALES_SYNC_TOKEN");
    const ss = SpreadsheetApp.openById("189ecfAjzFI4qHlYGRvdPfdmrpg8IOEmNO8rvM6_v6q4");
    const sheet = ss.getSheets().find(s => s.getSheetId() === 1883858588);
    if (!sheet) throw new Error("Fresh sales sheet not found");
    const data = sheet.getRange(1,2,sheet.getLastRow(),32).getValues();
    const h = data.shift();
    if(h[0] !== "Date" || !String(h[1]).startsWith("Sales Agent") || h[2] !== "Booking ID" || h[19] !== "Amount After TDS" || !String(h[25]).startsWith("Profit") || !String(h[30]).includes("Email") || !String(h[31]).includes("Cont.")) throw new Error("Sheet columns changed");
    const str = v => String(v == null ? "" : v).trim();
    const num = v => typeof v === "number" && Number.isFinite(v) ? v : null;
    const rows = data.filter(r => /^EMO[0-9]+[A-Z0-9]*$/i.test(str(r[2]))).map(r => ({
      booking_id: str(r[2]).toUpperCase(),
      booking_date: r[0] instanceof Date && !isNaN(r[0]) ? Utilities.formatDate(r[0],"Asia/Kolkata","yyyy-MM-dd") : null,
      sheet_agent: str(r[1]), sales_amount: num(r[19]), profit: num(r[25]), vo_status: str(r[27]), email: str(r[30]), phone: str(r[31])
    }));
    if (rows.length < 1 || new Set(rows.map(r => r.booking_id)).size !== rows.length) throw new Error("Invalid or duplicate booking IDs");
    const payload = JSON.stringify({rows});
    const digest = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, payload, Utilities.Charset.UTF_8));
    const lastSuccess = Number(props.getProperty("FRESH_SALES_LAST_SUCCESS_MS") || "0");
    // Recheck every minute; also refresh every 15 minutes even if the sheet is unchanged,
    // so new CRM lead matches are reflected and the dashboard sync timestamp stays fresh.
    if (!force && digest === props.getProperty("FRESH_SALES_LAST_DIGEST") && Date.now() - lastSuccess < 15 * 60 * 1000) {
      console.log("No changes; skipped upload.");
      return true;
    }
    const resp = UrlFetchApp.fetch("https://cfzwdlibvxksrxcrsvpp.supabase.co/functions/v1/sync-fresh-sales-sheet", {method:"post",contentType:"application/json",headers:{"x-sync-token":token},payload:payload,muteHttpExceptions:true});
    if(resp.getResponseCode() !== 200) throw new Error("Sync failed: HTTP "+resp.getResponseCode());
    const result = JSON.parse(resp.getContentText());
    if(!result.ok) throw new Error("Sync rejected");
    props.setProperties({FRESH_SALES_LAST_DIGEST:digest,FRESH_SALES_LAST_SUCCESS_MS:String(Date.now())});
    console.log("Synced "+result.summary.rows+" booking records");
    return true;
  } finally { lock.releaseLock(); }
}
function installFreshSalesSync() {
  if (!runFreshSalesSync_(true)) throw new Error("Sync already running; retry after it finishes.");
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==="syncFreshSalesToCRM").forEach(t=>ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("syncFreshSalesToCRM").timeBased().everyMinutes(1).create();
}
