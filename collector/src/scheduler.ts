export const SOURCE_STAGGER_MS = 8_000;
export const MAX_CONCURRENT_SOURCES = 2;

// Timer starts one bounded current-snapshot cycle. Delays are absolute offsets
// from cycle start, while a two-slot semaphore prevents a slow source from
// serially delaying every other source or creating unbounded parallel fetches.
export async function runStaggered<T>(ids: readonly string[], run: (id: string) => Promise<T>,
  staggerMs = SOURCE_STAGGER_MS, maxConcurrent = MAX_CONCURRENT_SOURCES): Promise<PromiseSettledResult<T>[]> {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) throw new Error("Invalid collector concurrency");
  let active = 0;
  const queue: Array<() => void> = [];
  async function slot<R>(work: () => Promise<R>): Promise<R> {
    if (active >= maxConcurrent) await new Promise<void>((resolve) => queue.push(resolve));
    active += 1;
    try { return await work(); }
    finally { active -= 1; queue.shift()?.(); }
  }
  const started = Date.now();
  const work = ids.map(async (id, index) => {
    const delay = Math.max(0, started + index * staggerMs - Date.now());
    if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    return slot(() => run(id));
  });
  return Promise.allSettled(work);
}
