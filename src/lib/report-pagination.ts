// Fetch every page, even when the API applies a smaller server-side row limit.
// Stop only on an empty page; never publish partial totals after an error.
// Callers must supply a deterministic unique ordering.
export async function fetchAllReportRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  pageSize = 500,
): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ;) {
    const { data, error } = await fetchPage(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!data) throw new Error("Report page returned no data");
    if (data.length === 0) return rows;
    rows.push(...data);
    offset += data.length;
  }
}
