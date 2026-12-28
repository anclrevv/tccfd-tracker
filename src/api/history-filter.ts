// Both consumers receive publicly projected fields only. Never search raw addresses or shared notes.
export const HISTORY_STATUS_LABELS: Record<string, string> = {
  DISPATCHED:"已出動", ARRIVED_SCENE:"已到達", TRANSPORTING:"送醫中", LEFT_HOSPITAL:"已離院",
  RETURNING:"返隊中", RETURNED:"已返隊", UNKNOWN:"未知",
};

export function filterHistoryCases(
  cases: Record<string, unknown>[], keywordValue: string, status: string, listing: string,
  statusLabels: Record<string, string>,
) {
  // Serialized into history.js. Keep this function self-contained, including after bundling.
  const keyword = keywordValue.trim().normalize("NFKC").replaceAll("台","臺").toLocaleLowerCase("zh-TW");
  return cases.filter((item) => {
    if (status && item.normalized_status !== status) return false;
    const actualListing = item.record_kind === "LIVE_UNRESOLVED" ? "LIVE_UNRESOLVED" : item.listing_state;
    if (listing && actualListing !== listing) return false;
    if (!keyword) return true;
    const fields = [item.municipality,item.jurisdiction_code,item.district,item.case_class,item.case_type,item.location,
      item.raw_status,statusLabels[String(item.normalized_status)],...(Array.isArray(item.dispatch_units) ? item.dispatch_units : [])];
    return fields.some((field) => String(field || "").normalize("NFKC").replaceAll("台","臺").toLocaleLowerCase("zh-TW").includes(keyword));
  });
}
