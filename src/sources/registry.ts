export interface SourceDefinition {
  id: string;
  jurisdictionCode: string;
  municipality: string;
  displayName: string;
  attribution: string;
  sourceUrl: string;
  timeZone: "Asia/Taipei";
  map: {
    center: readonly [number, number];
    zoom: number;
  };
  geocoding: {
    countryCode: "tw";
    viewbox: string;
    latitudeRange: readonly [number, number];
    longitudeRange: readonly [number, number];
  };
}

const SOURCES: Record<string, SourceDefinition> = {
  "taichung-fire": {
    id: "taichung-fire",
    jurisdictionCode: "TXG",
    municipality: "臺中市",
    displayName: "臺中市消防局即時災情",
    attribution: "臺中市政府消防局「即時災情」",
    sourceUrl: "https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226",
    timeZone: "Asia/Taipei",
    map: { center: [24.1477, 120.6736], zoom: 11 },
    geocoding: {
      countryCode: "tw",
      viewbox: "120.45,24.45,121.50,23.95",
      latitudeRange: [23.8, 24.6],
      longitudeRange: [120.4, 121.6],
    },
  },
};

export const DEFAULT_SOURCE_ID = "taichung-fire";

export function sourceDefinition(sourceId: string): SourceDefinition {
  const source = SOURCES[sourceId];
  if (!source) {
    throw new Error(`SOURCE_ID is not registered: ${sourceId}`);
  }
  return source;
}

export function registeredSources(): readonly SourceDefinition[] {
  return Object.values(SOURCES);
}
