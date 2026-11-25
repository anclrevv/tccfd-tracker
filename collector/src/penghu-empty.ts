/** Recognise only a structurally exact, header-only Penghu table. This is not
 * proof that the official listing is empty; it merely avoids uploading an
 * unverified empty response as a snapshot or manufacturing case closures. */
export function isPenghuUnverifiedEmpty(html: string): boolean {
  const clean = html.replace(/<!--[\s\S]*?-->/gu, "");
  const tables = [...clean.matchAll(/<table\b[^>]*\bid\s*=\s*["']dataTable["'][^>]*>[\s\S]*?<\/table>/giu)];
  if (tables.length !== 1) return false;
  const rows = [...tables[0]![0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)];
  if (rows.length !== 1 || /<td\b/iu.test(rows[0]![1]!)) return false;
  const headers = [...rows[0]![1]!.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/giu)]
    .map((item) => item[1]!.replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim());
  const six = ["序號", "受理時間", "案類", "發生地點", "派遣分隊", "執行狀況"];
  const seven = ["序號", "受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"];
  return [six, seven].some((expected) => headers.length === expected.length &&
    headers.every((header, index) => header === expected[index]));
}
