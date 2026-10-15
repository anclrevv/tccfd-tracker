import { describe, expect, it } from "vitest";
import {
  inspectChiayiCityLocationEvidence,
  inspectPingtungLocationEvidence,
  inspectTaoyuanLocationEvidence,
  inspectTaipeiLocationEvidence,
  validateTaipeiVerifiedCoordinate,
} from "../src/observations/location-evidence";
import evidence from "./fixtures/sources/observations/location-evidence.json";
import { parseTaipeiResponse } from "../tpe-diagnostic/core";

describe("source-scoped location evidence", () => {
  it("quarantines Taipei fuzzy map fields without CRS or public precision", () => {
    const parsed = parseTaipeiResponse(JSON.stringify({ total: 1, rows: [evidence.taipei.row] }));
    const result = inspectTaipeiLocationEvidence(parsed.rows[0]);

    expect(result).toMatchObject({
      source_id: "taipei-fire",
      location: null,
      source_crs: null,
      public_precision: null,
      provenance: "OFFICIAL_FIELD_UNVERIFIED",
      reason: "PROJECTED_COORDINATES_WITHOUT_VERIFIED_CRS",
    });
    expect(result.observed_fields).toEqual(["fuzzyX", "fuzzyY"]);
  });

  it("also refuses Taipei csX/csY when public precision is undeclared", () => {
    const result = inspectTaipeiLocationEvidence({ csX: 300001, csY: 2770001 });
    expect(result.location).toBeNull();
    expect(result.reason).toBe("SOURCE_COORDINATES_WITHOUT_VERIFIED_PUBLIC_PRECISION");
    expect(result.source_crs).toBeNull();
    expect(result.public_precision).toBeNull();
  });

  it("keeps the Pingtung address text out of coordinate evidence", () => {
    // The Pingtung diagnostic parser owns the five-column HTML shape; this
    // fixture is its sanitized parsed-row equivalent (see pingtung tests).
    const result = inspectPingtungLocationEvidence(evidence.pingtung.row);

    expect(result).toMatchObject({
      source_id: "pingtung-fire",
      location: null,
      source_crs: null,
      public_precision: null,
      provenance: "OFFICIAL_FIELD_UNVERIFIED",
      observed_fields: ["location"],
      reason: "TEXT_ADDRESS_WITHOUT_VERIFIED_PUBLIC_PRECISION",
    });
  });

  it("fails closed when Pingtung provides no address", () => {
    expect(inspectPingtungLocationEvidence({})).toMatchObject({
      location: null,
      observed_fields: [],
      reason: "NO_PUBLIC_ADDRESS",
    });
  });

  it("keeps Taoyuan parser addresses out of observation coordinates", () => {
    const result = inspectTaoyuanLocationEvidence(evidence.taoyuan.row);
    expect(result).toMatchObject({
      source_id: "taoyuan-fire",
      location: null,
      source_crs: null,
      public_precision: null,
      provenance: "OFFICIAL_FIELD_UNVERIFIED",
      observed_fields: ["locationRaw"],
      reason: "TEXT_ADDRESS_WITHOUT_VERIFIED_PUBLIC_PRECISION",
    });
    expect(result).not.toHaveProperty("address");
  });

  it("keeps Chiayi City parser addresses out of observation coordinates", () => {
    const result = inspectChiayiCityLocationEvidence(evidence.chiayi_city.row);
    expect(result).toMatchObject({
      source_id: "chiayi-city-fire",
      location: null,
      source_crs: null,
      public_precision: null,
      provenance: "OFFICIAL_FIELD_UNVERIFIED",
      observed_fields: ["locationRaw"],
      reason: "TEXT_ADDRESS_WITHOUT_VERIFIED_PUBLIC_PRECISION",
    });
    expect(inspectChiayiCityLocationEvidence({}).reason).toBe("NO_PUBLIC_ADDRESS");
  });

  it("requires all Taipei provenance controls before accepting a future declaration", () => {
    expect(() => validateTaipeiVerifiedCoordinate({
      source_id: "taipei-fire",
      source_crs: "TM2",
      public_precision: "ROAD",
      latitude: 25.05,
      longitude: 121.52,
      provenance_ref: "official-contract-v1",
    })).toThrow("provenance is not verified");

    expect(validateTaipeiVerifiedCoordinate({
      source_id: "taipei-fire",
      source_crs: "WGS84",
      public_precision: "ROAD",
      latitude: 25.05001,
      longitude: 121.52001,
      provenance_ref: "sanitized-test-declaration",
    })).toEqual({ latitude: 25.05001, longitude: 121.52001, precision: "ROAD" });
  });
});
