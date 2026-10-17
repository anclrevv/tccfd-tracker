import { describe, expect, it, vi } from "vitest";
import { LIVE_DASHBOARD_JS } from "../src/dashboard/live-script";

describe("NWT popup interactions", () => {
  it("stops task clicks from reaching the map before selecting a route", () => {
    const start = LIVE_DASHBOARD_JS.indexOf("  function nwtPopupDetail(");
    const end = LIVE_DASHBOARD_JS.indexOf("  function selectNwtResourceTask(", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const listeners: Array<(event: { stopPropagation: () => void }) => void> = [];
    const document = { createElement: () => ({ append: vi.fn(), setAttribute: vi.fn(),
      addEventListener: (_type: string, handler: (event: { stopPropagation: () => void }) => void) => listeners.push(handler) }) };
    const select = vi.fn();
    const popup = new Function("document", "selectNwtResourceTask", "nwtTaskLabel", "nwtObservedAt",
      LIVE_DASHBOARD_JS.slice(start, end) + "\nreturn nwtPopupContent;")(
      document, select, () => "test", () => "test",
    ) as (hospital: unknown, snapshot: unknown, selected: unknown) => unknown;
    const task = { task_id: "test" };
    const hospital = { tasks: [task], hospital_name: "Synthetic hospital" };
    popup(hospital, {}, null);
    const event = { stopPropagation: vi.fn() };
    listeners[0]!(event);
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledWith(hospital, task);
    expect(event.stopPropagation.mock.invocationCallOrder[0]).toBeLessThan(select.mock.invocationCallOrder[0]!);
  });
});
