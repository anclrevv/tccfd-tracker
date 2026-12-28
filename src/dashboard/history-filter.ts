import { filterHistoryCases } from "../api/history-filter.ts";

// Official snapshot versions remain client-side. Bind the function explicitly even when bundled.
export const HISTORY_FILTER_JS = `const filterHistoryCases = ${filterHistoryCases.toString()};`;
