import { describe, expect, it, vi } from 'vitest';
import { isVideoFrameReady, resetVideoElementForSwap } from '../src/react/services/videoLoadQueue';

describe('VideoPanel readiness and clean source swap', () => {
  it('treats readyState >= 2 (HAVE_CURRENT_DATA) with active non-failed source as ready', () => {
    const makeVideo = (readyState: number, src: string | null) => ({
      readyState,
      getAttribute: (name: string) => (name === 'src' ? src : null),
    });

    expect(isVideoFrameReady(makeVideo(2, 'https://obs.example/cam0.mp4'), true, false)).toBe(true);
    expect(isVideoFrameReady(makeVideo(3, 'https://obs.example/cam0.mp4'), true, false)).toBe(true);
    expect(isVideoFrameReady(makeVideo(4, 'https://obs.example/cam0.mp4'), true, false)).toBe(true);

    // Not ready if metadata-only (readyState < 2), missing src, missing sourceRef, or failed.
    expect(isVideoFrameReady(makeVideo(1, 'https://obs.example/cam0.mp4'), true, false)).toBe(
      false,
    );
    expect(isVideoFrameReady(makeVideo(0, 'https://obs.example/cam0.mp4'), true, false)).toBe(
      false,
    );
    expect(isVideoFrameReady(makeVideo(2, null), true, false)).toBe(false);
    expect(isVideoFrameReady(makeVideo(2, ''), true, false)).toBe(false);
    expect(isVideoFrameReady(makeVideo(2, 'https://obs.example/cam0.mp4'), false, false)).toBe(
      false,
    );
    expect(isVideoFrameReady(makeVideo(4, 'https://obs.example/cam0.mp4'), true, true)).toBe(false);
  });

  it('pauses, removes src attribute, and calls load() in order when swapping an existing video URL', () => {
    const calls: string[] = [];
    let currentSrc: string | null = 'https://obs.example/original.mp4';
    const video = {
      getAttribute: (name: string) => (name === 'src' ? currentSrc : null),
      pause: vi.fn(() => {
        calls.push('pause');
      }),
      removeAttribute: vi.fn((name: string) => {
        calls.push(`removeAttribute:${name}`);
        if (name === 'src') currentSrc = null;
      }),
      load: vi.fn(() => {
        calls.push('load');
      }),
    };

    expect(resetVideoElementForSwap(video)).toBe(true);
    expect(calls).toEqual(['pause', 'removeAttribute:src', 'load']);
    expect(currentSrc).toBeNull();

    // Calling again when no src is present is a clean no-op.
    calls.length = 0;
    expect(resetVideoElementForSwap(video)).toBe(false);
    expect(calls).toEqual([]);
  });
});
