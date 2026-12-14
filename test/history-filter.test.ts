import { describe, expect, it } from "vitest";
import { HISTORY_FILTER_JS } from "../src/dashboard/history-filter";

const filter = new Function(`${HISTORY_FILTER_JS}; return filterHistoryCases;`)() as (rows: unknown[], keyword: string, status: string, listing: string, labels: Record<string,string>) => unknown[];
const first = { municipality:"臺中市", case_class:"緊急救護", location:"中山路", dispatch_units:["水湳分隊"], raw_status:"已派遣", normalized_status:"DISPATCHED", listing_state:"ACTIVE" };
const second = { municipality:"臺北市", case_type:"車禍", location:"信義區", dispatch_units:[], normalized_status:"UNKNOWN", record_kind:"LIVE_UNRESOLVED" };
const labels = { DISPATCHED:"已出動", UNKNOWN:"未知" };

describe("history local filtering", () => {
  it("matches displayed fields and normalizes case and width", () => {
    expect(filter([first,second]," 水湳分隊 ","","",labels)).toEqual([first]);
    expect(filter([first,second],"台中","","",labels)).toEqual([first]);
    expect(filter([first,second],"車禍","","",labels)).toEqual([second]);
    expect(filter([first,second],"已出動","","",labels)).toEqual([first]);
    expect(filter([{location:"ABC１２"}],"abc12","","",labels)).toHaveLength(1);
  });
  it("combines status and listing filters without deduplicating snapshot rows", () => {
    expect(filter([first,second,second],"","UNKNOWN","LIVE_UNRESOLVED",labels)).toEqual([second,second]);
    expect(filter([first,second],"","UNKNOWN","ACTIVE",labels)).toEqual([]);
    expect(filter([first,second],"","","",labels)).toHaveLength(2);
  });
});
