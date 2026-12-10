import { leadPeriodBounds } from "@/lib/lead-periods";

export type LeadNavigationSearch = {
  stage?: string; interest?: string; service?: string; owner?: string; q?: string;
  page?: number; size?: number; dateRange?: string; sort?: string;
  customDate?: string; customFrom?: string; customTo?: string;
};
const text = (v: unknown) => typeof v === "string" ? v : undefined;
const date = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined;
export function parseLeadNavigationSearch(s: Record<string, unknown>): LeadNavigationSearch {
  const page = Number(s.page), size = Number(s.size);
  return {
    stage: text(s.stage), interest: text(s.interest), service: text(s.service), owner: text(s.owner), q: text(s.q),
    page: Number.isSafeInteger(page) && page > 1 ? page : undefined,
    size: [25, 50, 100, 200].includes(size) ? size : undefined,
    dateRange: text(s.dateRange), sort: s.sort === "oldest" ? "oldest" : undefined,
    customDate: date(s.customDate), customFrom: date(s.customFrom), customTo: date(s.customTo),
  };
}

// The list and detail navigation use the same filters.
export function applyLeadFilters(query: any, filters: LeadNavigationSearch) {
    const { stage = "all", interest = "all", service = "all", owner, q = "", dateRange = "all", customDate = "", customFrom = "", customTo = "" } = filters;
    if (stage !== "all") query = query.eq("stage", stage as never);
    if (interest !== "all") query = query.eq("interest", interest as never);
    if (service !== "all") query = query.eq("service_required", service as never);
    if (owner) query = query.eq("assigned_to", owner);
    if (q.trim()) {
      // Quote PostgREST values so email addresses and punctuation cannot break the OR filter.
      const pattern = (value: string) => '"' + '%' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '%' + '"';
      const raw = q.trim();
      const term = pattern(raw);
      const fields = ["client_name", "mobile", "alt_mobile", "company_name", "lead_code", "email"];
      const filters = fields.map((field) => `${field}.ilike.${term}`);
      // Also match phone numbers entered with a country code or separators.
      if (/^[+\d\s().-]+$/.test(raw)) {
        const digits = raw.replace(/\D/g, "");
        if (digits.length >= 4) {
          const local = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
          const phonePattern = pattern(local.split("").join("%"));
          filters.push(`mobile.ilike.${phonePattern}`, `alt_mobile.ilike.${phonePattern}`);
        }
      }
      query = query.or(filters.join(","));
    }
    // Date range filter
    if (dateRange !== "all") {
      const now = new Date();
      let from: Date | null = null;
      let to: Date | null = null;
      const calendar = leadPeriodBounds(dateRange, now);
      if (calendar) {
        return query.gte("created_at", calendar.from).lt("created_at", calendar.until);
      } else if (dateRange === "last_month") {
        from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        to = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
      } else if (dateRange === "last_7d") {
        from = new Date(Date.now() - 7 * 86400000);
      } else if (dateRange === "last_30d") {
        from = new Date(Date.now() - 30 * 86400000);
      } else if (dateRange === "custom" && customDate) {
        from = new Date(`${customDate}T00:00:00`);
        to = new Date(`${customDate}T23:59:59.999`);
      } else if (dateRange === "custom_range") {
        // Inclusive range from customFrom (start of day) to customTo (end of day).
        // Swap if the user picked the dates reversed so from <= to always holds.
        let lo = customFrom;
        let hi = customTo;
        if (lo && hi && lo > hi) [lo, hi] = [hi, lo];
        if (lo) from = new Date(`${lo}T00:00:00.000`);
        if (hi) to = new Date(`${hi}T23:59:59.999`);
      }
      if (from) query = query.gte("created_at", from.toISOString());
      if (to) query = query.lte("created_at", to.toISOString());
    }
    return query;
  }

// Stable ordering across pagination, including leads with identical timestamps.
// PostgREST values here come only from the fetched lead row, not arbitrary user input.
export function leadCursorFilter(createdAt: string, id: string, greater: boolean): string {
  const op = greater ? "gt" : "lt";
  return `created_at.${op}.${createdAt},and(created_at.eq.${createdAt},id.${op}.${id})`;
}
