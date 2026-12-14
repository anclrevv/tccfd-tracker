// Runs only on already-projected public rows in the browser.
export const HISTORY_FILTER_JS = `
  function filterHistoryCases(cases, keywordValue, status, listing, statusLabels) {
    const normalize = (value) => String(value || "").normalize("NFKC").replaceAll("台","臺").toLocaleLowerCase("zh-TW");
    const keyword = normalize(keywordValue.trim());
    return cases.filter((item) => {
      if (status && item.normalized_status !== status) return false;
      const actualListing = item.record_kind === "LIVE_UNRESOLVED" ? "LIVE_UNRESOLVED" : item.listing_state;
      if (listing && actualListing !== listing) return false;
      const fields = [item.municipality,item.jurisdiction_code,item.district,item.case_class,item.case_type,item.location,item.raw_status,statusLabels[item.normalized_status],...(Array.isArray(item.dispatch_units) ? item.dispatch_units : [])];
      return !keyword || fields.some((field) => normalize(field).includes(keyword));
    });
  }
`;
