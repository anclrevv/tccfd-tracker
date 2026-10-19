/**
 * District fallback centres published by the Taipei 119 public map (accCase).
 * These are representative district points, never incident coordinates. Do not
 * substitute the API's csX/csY or fuzzyX/fuzzyY here: the official page does
 * not display a point marker for those fields.
 * Reviewed against https://service119.tfd.gov.tw/service119/accCase on 2026-10-20.
 */
const TAIPEI_DISTRICT_CENTERS: Record<string, readonly [number, number]> = {
  中正區: [25.0324, 121.5199], 大同區: [25.0659, 121.5155],
  中山區: [25.0644, 121.5335], 松山區: [25.0598, 121.5578],
  大安區: [25.0267, 121.5434], 萬華區: [25.0286, 121.4970],
  信義區: [25.0333, 121.5719], 士林區: [25.0928, 121.5246],
  北投區: [25.1326, 121.4986], 內湖區: [25.0697, 121.5889],
  南港區: [25.0553, 121.6070], 文山區: [24.9898, 121.5703],
};

export function taipeiDistrictCenter(district: string | null): { latitude: number; longitude: number } | null {
  if (!district || !Object.prototype.hasOwnProperty.call(TAIPEI_DISTRICT_CENTERS, district)) return null;
  const [latitude, longitude] = TAIPEI_DISTRICT_CENTERS[district]!;
  return { latitude, longitude };
}
