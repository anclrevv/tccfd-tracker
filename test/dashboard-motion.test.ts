import { afterEach, describe, expect, it, vi } from "vitest";
import { LIVE_DASHBOARD_JS } from "../src/dashboard/live-script";

type View = { center: number[]; zoom: number };

function createMotionHarness(reduced = false) {
  const start = LIVE_DASHBOARD_JS.indexOf("  class MapMotionController {");
  const end = LIVE_DASHBOARD_JS.indexOf("\n  function setMapMessage", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const state = { selectedId: null as string | null, markers: new Map<string, unknown>() };
  const calls: Array<{ method: string; view?: View }> = [];
  let view: View = { center: [23.75, 121], zoom: 7 };
  const map = {
    getCenter: () => ({ lat: view.center[0], lng: view.center[1] }),
    getZoom: () => view.zoom,
    getMaxZoom: () => 19,
    setView: (center: number[] | { lat: number; lng: number }, zoom: number) => {
      view = { center: Array.isArray(center) ? [...center] : [center.lat, center.lng], zoom };
      calls.push({ method: "setView", view });
    },
    flyTo: (center: number[] | { lat: number; lng: number }, zoom: number) => {
      view = { center: Array.isArray(center) ? [...center] : [center.lat, center.lng], zoom };
      calls.push({ method: "flyTo", view });
    },
    fitBounds: (points: Array<number[] | { lat: number; lng: number }>) => {
      const first = points[0]!;
      view = { center: Array.isArray(first) ? [...first] : [first.lat, first.lng], zoom: 11 };
      calls.push({ method: "fitBounds", view });
    },
    stop: () => calls.push({ method: "stop" }),
    closePopup: () => calls.push({ method: "closePopup" }),
  };
  vi.stubGlobal("document", { hidden: false, querySelectorAll: () => [] });
  vi.stubGlobal("window", { setTimeout });
  const MotionController = new Function(
    "state", "reducedMotion", "NEW_CASE_FOCUS_TTL_MS", "USER_CAMERA_GRACE_MS", "applyMarkerEmphasis",
    LIVE_DASHBOARD_JS.slice(start, end) + "\nreturn MapMotionController;",
  )(state, { matches: reduced }, 180000, 8000, () => {}) as new (map: unknown) => {
    scopeBaselineFromCases: boolean;
    focusId: string | null;
    queue: unknown[];
    resetForScope(config: { center: number[]; zoom: number }): void;
    establishScopeBaseline(points: number[][], config: { center: number[]; zoom: number }): void;
    focusCase(id: string, record: unknown, item: unknown, popup: boolean): void;
    clearFocus(restore: boolean): void;
    enqueueCreated(ids: string[]): void;
    userInteracted(): void;
  };
  const motion = new MotionController(map);
  const marker = (latitude: number, longitude: number) => ({
    marker: { getLatLng: () => ({ lat: latitude, lng: longitude }), openPopup: vi.fn() },
    item: { coordinate_precision: "ROAD" },
  });
  return { motion, map, marker, state, calls, getView: () => view };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("MapMotionController", () => {
  it("replaces the scope baseline and cancels a pending tour on scope change", () => {
    vi.useFakeTimers();
    const { motion, marker, state, calls, getView } = createMotionHarness();
    motion.resetForScope({ center: [22.9, 120.2], zoom: 10 });
    motion.establishScopeBaseline([[22.99, 120.22]], { center: [22.9, 120.2], zoom: 10 });
    expect(motion.scopeBaselineFromCases).toBe(true);
    state.markers.set("case", marker(23, 120.3));
    motion.enqueueCreated(["case"]);
    expect(calls.some((call) => call.method === "flyTo")).toBe(true);
    motion.resetForScope({ center: [25.03, 121.56], zoom: 11 });
    vi.advanceTimersByTime(5000);
    expect(motion.queue).toHaveLength(0);
    expect(getView()).toEqual({ center: [25.03, 121.56], zoom: 11 });
  });

  it("flies to a new case, holds, then restores the exact previous view", () => {
    vi.useFakeTimers();
    const { motion, marker, state, calls, getView } = createMotionHarness();
    motion.resetForScope({ center: [23.01, 120.22], zoom: 11 });
    state.markers.set("case", marker(23.08, 120.3));
    motion.enqueueCreated(["case"]);
    expect(getView()).toEqual({ center: [23.08, 120.3], zoom: 14 });
    vi.advanceTimersByTime(2050);
    expect(getView()).toEqual({ center: [23.01, 120.22], zoom: 11 });
    expect(calls.filter((call) => call.method === "flyTo")).toHaveLength(2);
  });

  it("restores a selected case and lets neither new cases nor prior tours steal focus", () => {
    vi.useFakeTimers();
    const { motion, marker, state, getView } = createMotionHarness();
    motion.resetForScope({ center: [22.99, 120.21], zoom: 11 });
    state.markers.set("a", marker(23.01, 120.28));
    state.markers.set("b", marker(25.02, 121.52));
    motion.focusCase("a", state.markers.get("a"), { coordinate_precision: "ROAD" }, true);
    expect(getView()).toEqual({ center: [23.01, 120.28], zoom: 16 });
    motion.enqueueCreated(["b"]);
    vi.advanceTimersByTime(5000);
    expect(motion.focusId).toBe("a");
    expect(getView()).toEqual({ center: [23.01, 120.28], zoom: 16 });
    motion.clearFocus(true);
    expect(getView()).toEqual({ center: [22.99, 120.21], zoom: 11 });
  });

  it("waits until a flight completes before opening a popup and clears feed selection on close", () => {
    expect(LIVE_DASHBOARD_JS).toContain('reducedMotion.matches ? 0 : 850');
    expect(LIVE_DASHBOARD_JS).toContain('document.querySelectorAll(".case-item.is-selected").forEach');
  });

  it("cancels the tour and queue on user interaction", () => {
    vi.useFakeTimers();
    const { motion, marker, state, calls } = createMotionHarness();
    state.markers.set("a", marker(23, 120));
    state.markers.set("b", marker(24, 121));
    motion.enqueueCreated(["a", "b"]);
    motion.userInteracted();
    const flights = calls.filter((call) => call.method === "flyTo").length;
    vi.advanceTimersByTime(12000);
    expect(calls.filter((call) => call.method === "flyTo")).toHaveLength(flights);
    expect(motion.queue).toHaveLength(0);
  });

  it("uses immediate setView, not flyTo, when motion reduction is requested", () => {
    vi.useFakeTimers();
    const { motion, marker, state, calls, getView } = createMotionHarness(true);
    motion.resetForScope({ center: [23, 121], zoom: 7 });
    state.markers.set("a", marker(24, 120));
    motion.enqueueCreated(["a"]);
    expect(getView()).toEqual({ center: [24, 120], zoom: 14 });
    vi.advanceTimersByTime(600);
    expect(getView()).toEqual({ center: [23, 121], zoom: 7 });
    expect(calls.some((call) => call.method === "flyTo")).toBe(false);
  });

  it("shows a single bounded burst instead of touring three rapid cases", () => {
    vi.useFakeTimers();
    const { motion, marker, state, calls } = createMotionHarness();
    ["a", "b", "c"].forEach((id, index) => state.markers.set(id, marker(23 + index, 120 + index)));
    motion.enqueueCreated(["a", "b", "c"]);
    expect(calls.filter((call) => call.method === "fitBounds")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "flyTo")).toHaveLength(0);
  });
});

describe("dashboard filter contract", () => {
  it("reveals the map for a mobile feed selection without scrolling marker clicks back to the feed", () => {
    expect(LIVE_DASHBOARD_JS).toContain('selectCase(item.id,{scroll:false,popup:true,revealMap:true})');
    expect(LIVE_DASHBOARD_JS).toContain('options.revealMap && stackedLayout');
    expect(LIVE_DASHBOARD_JS).toContain('if (options.scroll && !stackedLayout)');
  });

  it("feeds map markers from the same filtered case set as the live feed", () => {
    const start = LIVE_DASHBOARD_JS.indexOf("  function currentFilterValues() {");
    const end = LIVE_DASHBOARD_JS.indexOf("\n  async function loadAllActiveCases", start);
    expect(start).toBeGreaterThan(0);
    const controls = new Map([
      ["keywordFilter", ""], ["classFilter", ""], ["districtFilter", ""],
      ["typeFilter", ""], ["unitFilter", ""], ["statusFilter", ""],
    ]);
    const cases = [
      { id: "t", municipality: "臺南市", district: "永康區", case_class: "緊急救護", case_type: "車禍", normalized_status: "DISPATCHED", dispatch_units: ["永康分隊"], listing_state: "ACTIVE" },
      { id: "k", municipality: "高雄市", district: "三民區", case_class: "火災", case_type: "住宅", normalized_status: "ARRIVED_SCENE", dispatch_units: ["三民分隊"], listing_state: "ACTIVE" },
      { id: "r", municipality: "臺南市", district: "東區", case_class: "緊急救護", case_type: "急病", normalized_status: "RETURNED", dispatch_units: [], listing_state: "ACTIVE" },
    ];
    const state = { cases, quickStatus: "", geographyFilter: null as string | null, scopeSourceId: "" };
    const filter = new Function("state", "byId", LIVE_DASHBOARD_JS.slice(start, end) + "\nreturn {filteredCases,activeMapCases,matchesFilters};")(
      state, (id: string) => ({ value: controls.get(id) ?? "" }),
    ) as { filteredCases(): typeof cases; activeMapCases(): typeof cases; matchesFilters(item: typeof cases[number], ignoreGeography?: boolean): boolean };
    controls.set("keywordFilter", "救護");
    expect(filter.filteredCases().map((item) => item.id)).toEqual(["t", "r"]);
    expect(filter.activeMapCases().map((item) => item.id)).toEqual(["t"]);
    controls.set("keywordFilter", "");
    state.geographyFilter = "臺南市";
    expect(filter.filteredCases().map((item) => item.id)).toEqual(["t", "r"]);
    expect(filter.matchesFilters(cases[1]!, true)).toBe(true);
    controls.set("unitFilter", "永康分隊");
    expect(filter.filteredCases().map((item) => item.id)).toEqual(["t"]);
    expect(filter.activeMapCases().map((item) => item.id)).toEqual(["t"]);
  });
});
