import type { SourceAdapter, SourceDefinition } from "../types";
import { taichungAdapter } from "./taichung";
import { dtsAdapter } from "../families/dts";
import { changhuaAdapter } from "./changhua";
import { pingtungAdapter } from "./pingtung";
import { nantouAdapter } from "./nantou";
import { taoyuanAdapter } from "./taoyuan";
import { chiayiCityAdapter, chiayiCountyAdapter } from "./chiayi";
import { taipeiAdapter } from "./taipei";

const ADAPTERS = new Map<string, SourceAdapter>([
  [taichungAdapter.id, taichungAdapter],
  [dtsAdapter.id, dtsAdapter],
  [changhuaAdapter.id, changhuaAdapter],
  [pingtungAdapter.id, pingtungAdapter],
  [nantouAdapter.id, nantouAdapter],
  [taoyuanAdapter.id, taoyuanAdapter],
  [chiayiCityAdapter.id, chiayiCityAdapter],
  [chiayiCountyAdapter.id, chiayiCountyAdapter],
  [taipeiAdapter.id, taipeiAdapter],
]);

export function sourceAdapter(source: SourceDefinition): SourceAdapter {
  const adapter = ADAPTERS.get(source.adapterId);
  if (!adapter) throw new Error(`Source adapter is not implemented: ${source.adapterId}`);
  return adapter;
}

export function hasSourceAdapter(source: SourceDefinition): boolean {
  return ADAPTERS.has(source.adapterId);
}
