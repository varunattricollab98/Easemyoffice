// Calendar periods are based on India Standard Time, independent of browser zone.
export const LEAD_PERIODS = [
  { id: "today", label: "Leads received today" },
  { id: "yesterday", label: "Leads received yesterday" },
  { id: "this_week", label: "Leads received this week" },
  { id: "this_month", label: "Leads received this month" },
] as const;
export type LeadPeriod = typeof LEAD_PERIODS[number]["id"];
export function leadPeriodBounds(period: string, now = new Date()): { from: string; until: string } | undefined {
  const offset = 330 * 60_000;
  const local = new Date(now.getTime() + offset);
  const y = local.getUTCFullYear(), m = local.getUTCMonth(), d = local.getUTCDate();
  const midnight = Date.UTC(y,m,d);
  const day = 86_400_000;
  let start = midnight, end = midnight + day;
  switch (period) {
    case "today": break;
    case "yesterday": start -= day; end -= day; break;
    case "this_week": start -= ((local.getUTCDay()+6)%7)*day; break;
    case "this_month": start = Date.UTC(y,m,1); break;
    default: return undefined;
  }
  return { from: new Date(start-offset).toISOString(), until: new Date(end-offset).toISOString() };
}
