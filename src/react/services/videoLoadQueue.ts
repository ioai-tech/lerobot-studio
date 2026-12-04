/**
 * Bounds how many `<video>` elements run initial network/decoder loads at once.
 *
 * Browsers allow at most six HTTP/1.1 connections per origin. Opening six 2K
 * cameras simultaneously saturates all six connections, starving the episode's
 * Parquet fetch (Chart & Timeline stay in skeletons) and stalling slower
 * cameras. Limiting concurrent initial loads to 3 keeps connections free for
 * Parquet/metadata while letting the remaining cameras follow as soon as the
 * first frames land — with a per-slot timeout safety net so a permanently
 * stalled camera never blocks the rest.
 */
export const DEFAULT_MAX_CONCURRENT_VIDEO_LOADS = 3;
export const DEFAULT_VIDEO_LOAD_SLOT_TIMEOUT_MS = 4000;

interface Waiter {
  grant: (release: () => void) => void;
  cancel: () => void;
}

export class VideoLoadQueue {
  private active = 0;
  private readonly waiters: Waiter[] = [];
  private readonly maxConcurrent: number;
  private readonly slotTimeoutMs: number;

  constructor(
    maxConcurrent = DEFAULT_MAX_CONCURRENT_VIDEO_LOADS,
    slotTimeoutMs = DEFAULT_VIDEO_LOAD_SLOT_TIMEOUT_MS,
  ) {
    this.maxConcurrent = maxConcurrent;
    this.slotTimeoutMs = slotTimeoutMs;
  }

  get activeCount(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.waiters.length;
  }

  /**
   * Acquire a load slot. Resolves with an idempotent `release` callback, or
   * `null` if `signal` was aborted before a slot was granted.
   */
  acquire(signal?: AbortSignal): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null);
    if (this.active < this.maxConcurrent) {
      return Promise.resolve(this.enter());
    }
    return new Promise<(() => void) | null>((resolve) => {
      const waiter: Waiter = {
        grant: (release) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(release);
        },
        cancel: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve(null);
        },
      };
      const onAbort = () => {
        const index = this.waiters.indexOf(waiter);
        if (index !== -1) this.waiters.splice(index, 1);
        waiter.cancel();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }

  private enter(): () => void {
    this.active += 1;
    let released = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const release = () => {
      if (released) return;
      released = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      this.active = Math.max(0, this.active - 1);
      const next = this.waiters.shift();
      if (next) next.grant(this.enter());
    };
    if (this.slotTimeoutMs > 0) {
      timer = setTimeout(release, this.slotTimeoutMs);
    }
    return release;
  }
}

export const videoLoadQueue = new VideoLoadQueue();

/**
 * Cleanly abort any active media load on `video` before assigning a new `src`
 * so the browser immediately releases its HTTP/1.1 connection and decoder.
 */
export function resetVideoElementForSwap(
  video: Pick<HTMLVideoElement, 'getAttribute' | 'pause' | 'removeAttribute' | 'load'>,
): boolean {
  if (!video.getAttribute('src')) return false;
  video.pause();
  video.removeAttribute('src');
  video.load();
  return true;
}

/**
 * Whether `video` already has a decodable frame (`HAVE_CURRENT_DATA`) for an
 * active, non-failed source.
 */
export function isVideoFrameReady(
  video: Pick<HTMLVideoElement, 'readyState' | 'getAttribute'>,
  hasSource: boolean,
  failed: boolean,
): boolean {
  return !failed && video.readyState >= 2 && Boolean(video.getAttribute('src')) && hasSource;
}
