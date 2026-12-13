// Safari and older browsers still get cooperative tasks without Scheduler API.
export async function yieldToBrowser() {
  const scheduler = (globalThis as typeof globalThis & { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) await scheduler.yield();
  else await new Promise<void>(resolve => setTimeout(resolve, 0));
}

// Let loading feedback actually paint before starting graphics work.
export function afterPaint() {
  return new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

// Multiple wakeups before a paint share one callback. The first frame after
// sleeping establishes the clock instead of advancing by the entire idle time.
export function createFrameLoop(step: (seconds: number, now: number) => boolean) {
  let pending: number | undefined;
  let previous: number | undefined;
  function wake() {
    if (document.hidden) {
      if (pending !== undefined) cancelAnimationFrame(pending);
      pending = previous = undefined;
    } else if (pending === undefined) {
      pending = requestAnimationFrame(frame);
    }
  }
  function frame(now: number) {
    pending = undefined;
    if (document.hidden) { previous = undefined; return; }
    const dt = Math.min((now - (previous ?? now)) / 1000, .5);
    previous = now;
    if (step(dt, now)) wake();
    if (pending === undefined) previous = undefined;
  }
  return { wake };
}
