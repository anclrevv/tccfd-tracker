import { describe, expect, it } from "vitest";
import { taipeiDistrictCenter } from "../src/api/taipei-district-centers";

describe("Taipei public district-centre map fallback", () => {
  it("matches the official public map's twelve district centres", () => {
    expect(taipeiDistrictCenter("中正區")).toEqual({ latitude: 25.0324, longitude: 121.5199 });
    expect(taipeiDistrictCenter("中山區")).toEqual({ latitude: 25.0644, longitude: 121.5335 });
    expect(taipeiDistrictCenter("文山區")).toEqual({ latitude: 24.9898, longitude: 121.5703 });
  });

  it("does not invent a point for unknown, ambiguous or missing districts", () => {
    expect(taipeiDistrictCenter(null)).toBeNull();
    expect(taipeiDistrictCenter("中山路")).toBeNull();
    expect(taipeiDistrictCenter("新北市中山區")).toBeNull();
    expect(taipeiDistrictCenter("__proto__")).toBeNull();
  });
});
