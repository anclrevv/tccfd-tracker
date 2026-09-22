export interface TaipeiDayRange {
  date: string;
  start: string;
  end: string;
}

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1_000;

export function taipeiDate(now = new Date()): string {
  const shifted = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function taipeiDayRange(value: string): TaipeiDayRange | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const shiftedStart = Date.UTC(year, month - 1, day);
  const verification = new Date(shiftedStart);
  if (
    verification.getUTCFullYear() !== year ||
    verification.getUTCMonth() !== month - 1 ||
    verification.getUTCDate() !== day
  ) return null;
  return {
    date: value,
    start: new Date(shiftedStart - TAIPEI_OFFSET_MS).toISOString(),
    end: new Date(shiftedStart + 24 * 60 * 60 * 1_000 - TAIPEI_OFFSET_MS).toISOString(),
  };
}
