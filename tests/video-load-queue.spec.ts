import { describe, expect, it, vi } from 'vitest';
import { VideoLoadQueue } from '../src/react/services/videoLoadQueue';

describe('VideoLoadQueue', () => {
  it('limits 6 concurrent cameras to maxConcurrent (3) and grants remaining in FIFO order', async () => {
    const queue = new VideoLoadQueue(3, 0);
    const granted: number[] = [];
    const releases: Array<() => void> = [];

    const promises = Array.from({ length: 6 }, (_, index) =>
      queue.acquire().then((release) => {
        expect(release).not.toBeNull();
        granted.push(index);
        releases[index] = release!;
      }),
    );

    // First 3 acquire immediately; remaining 3 wait.
    await Promise.resolve();
    expect(granted).toEqual([0, 1, 2]);
    expect(queue.activeCount).toBe(3);
    expect(queue.pendingCount).toBe(3);

    // Release camera 0 -> camera 3 enters immediately.
    releases[0]!();
    await Promise.resolve();
    expect(granted).toEqual([0, 1, 2, 3]);
    expect(queue.activeCount).toBe(3);
    expect(queue.pendingCount).toBe(2);

    // Double-releasing camera 0 is idempotent and does not leak slots.
    releases[0]!();
    await Promise.resolve();
    expect(granted).toEqual([0, 1, 2, 3]);
    expect(queue.activeCount).toBe(3);
    expect(queue.pendingCount).toBe(2);

    // Release remaining active cameras.
    releases[1]!();
    releases[2]!();
    await Promise.all(promises);
    expect(granted).toEqual([0, 1, 2, 3, 4, 5]);
    expect(queue.activeCount).toBe(3);
    expect(queue.pendingCount).toBe(0);

    releases[3]!();
    releases[4]!();
    releases[5]!();
    expect(queue.activeCount).toBe(0);
  });

  it('auto-releases stalled slots after slotTimeoutMs so stalled cameras never block the rest', async () => {
    vi.useFakeTimers();
    try {
      const queue = new VideoLoadQueue(3, 1000);
      const granted: number[] = [];

      const promises = Array.from({ length: 6 }, (_, index) =>
        queue.acquire().then((release) => {
          if (release) granted.push(index);
        }),
      );

      await Promise.resolve();
      expect(granted).toEqual([0, 1, 2]);
      expect(queue.pendingCount).toBe(3);

      // Cameras 0, 1, 2 stall and never call release().
      await vi.advanceTimersByTimeAsync(1000);
      await Promise.all(promises);
      expect(granted).toEqual([0, 1, 2, 3, 4, 5]);
      expect(queue.pendingCount).toBe(0);

      // After another timeout window, cameras 3, 4, 5 also auto-release.
      await vi.advanceTimersByTimeAsync(1000);
      expect(queue.activeCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels queued waiters when AbortSignal fires without consuming a slot', async () => {
    const queue = new VideoLoadQueue(1, 0);
    const first = await queue.acquire();
    expect(first).not.toBeNull();

    const controller = new AbortController();
    const secondPromise = queue.acquire(controller.signal);
    const thirdPromise = queue.acquire();
    expect(queue.pendingCount).toBe(2);

    controller.abort();
    expect(await secondPromise).toBeNull();
    expect(queue.pendingCount).toBe(1);

    // Already-aborted signal returns null immediately.
    expect(await queue.acquire(controller.signal)).toBeNull();

    first!();
    const third = await thirdPromise;
    expect(third).not.toBeNull();
    third!();
    expect(queue.activeCount).toBe(0);
  });
});
