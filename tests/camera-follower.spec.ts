import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CameraFollower,
  HOLD_WATCHDOG_INTERVAL_MS,
  HOLD_WATCHDOG_MAX_MS,
} from '../src/react/services/CameraFollower';
import { PlaybackClock, timeOfFrame } from '../src/react/services/PlaybackClock';

const FPS = 10;

/**
 * Minimal HTMLVideoElement stand-in: setting `currentTime` starts a seek that
 * finishes (`seeked`) on the next microtask, clamped to `duration` as a real
 * element does; frame callbacks are fired by hand.
 */
class FakeVideo extends EventTarget {
  readyState = 4;
  paused = true;
  playbackRate = 1;
  seeks: number[] = [];
  private time = 0;
  private frameCallback: ((now: number, metadata: object) => void) | null = null;

  /** When set, a seek lands on the start of the frame (as some decoders report). */
  snapToFrameStart = false;

  constructor(public duration: number) {
    super();
  }

  get currentTime() {
    return this.time;
  }

  set currentTime(value: number) {
    this.seeks.push(value);
    const landed = this.snapToFrameStart ? Math.floor(value * FPS) / FPS : value;
    this.time = Math.min(landed, this.duration);
    queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
  }

  play() {
    this.paused = false;
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
  }

  requestVideoFrameCallback(callback: (now: number, metadata: object) => void) {
    this.frameCallback = callback;
    return 1;
  }

  cancelVideoFrameCallback() {
    this.frameCallback = null;
  }

  /** Present a frame at `mediaTime`, displayed at wall time `at` (ms). */
  present(mediaTime: number, at: number) {
    this.time = mediaTime;
    this.frameCallback?.(at, { mediaTime, expectedDisplayTime: at });
  }
}

async function settle(turns = 50) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function setup(options: { videoFrames: number; dataFrames: number }) {
  let wall = 0;
  const clock = new PlaybackClock(() => wall);
  const video = new FakeVideo(options.videoFrames / FPS);
  const follower = new CameraFollower(video as unknown as HTMLVideoElement, clock, {
    id: 'cam',
    fps: () => FPS,
    range: () => ({ start: 0, end: options.dataFrames / FPS }),
  });
  return {
    clock,
    video,
    follower,
    setWall: (ms: number) => (wall = ms),
  };
}

describe('CameraFollower', () => {
  it('paused: parks on the centre of the clock frame with one seek', async () => {
    const t = setup({ videoFrames: 100, dataFrames: 100 });
    t.clock.seek(timeOfFrame(42, FPS));
    await settle();
    expect(t.video.seeks).toEqual([4.25]);
    expect(t.video.paused).toBe(true);
    t.follower.sync();
    await settle();
    expect(t.video.seeks).toHaveLength(1);
    t.follower.dispose();
  });

  it('paused at the natural end of a video shorter than the data: seeks once, never loops', async () => {
    // 9-frame video, 10 data frames, paused on the last data frame.
    const t = setup({ videoFrames: 9, dataFrames: 10 });
    t.clock.seek(timeOfFrame(9, FPS));
    await settle(200);
    expect(t.video.seeks.length).toBeLessThanOrEqual(1);
    t.follower.sync();
    await settle(200);
    expect(t.video.seeks.length).toBeLessThanOrEqual(1);
    t.follower.dispose();
  });

  it('paused: a seek that lands off target (frame-start snapping) is not repeated', async () => {
    const t = setup({ videoFrames: 100, dataFrames: 100 });
    t.video.snapToFrameStart = true;
    t.clock.seek(timeOfFrame(42, FPS));
    await settle(200);
    t.follower.sync();
    await settle(200);
    expect(t.video.seeks).toEqual([4.25]);
    t.follower.dispose();
  });

  it('settled while paused: only once its seek back to the clock frame has landed', async () => {
    const t = setup({ videoFrames: 100, dataFrames: 100 });
    t.clock.seek(timeOfFrame(42, FPS));
    await settle();
    expect(t.follower.isSettledWhilePaused()).toBe(true);
    // Playing, it is not paused at all.
    t.clock.play();
    await settle();
    expect(t.follower.isSettledWhilePaused()).toBe(false);
    // Paused while the element had run 3 frames past the clock (the pause
    // reached it late): it seeks back, and is settled once that lands.
    t.video.present(4.55, 0);
    t.clock.pause();
    expect(t.video.seeks.at(-1)).toBeCloseTo(4.25);
    expect(t.follower.isSettledWhilePaused()).toBe(false);
    await settle();
    expect(t.video.currentTime).toBeCloseTo(4.25);
    expect(t.follower.isSettledWhilePaused()).toBe(true);
    // A seek that lands off target is settled too: it is not sought again.
    t.video.snapToFrameStart = true;
    t.clock.seek(timeOfFrame(10, FPS));
    await settle();
    expect(t.video.currentTime).toBeCloseTo(1.0);
    expect(t.follower.isSettledWhilePaused()).toBe(true);
    t.follower.dispose();
  });

  it('coalesces scrubbing: one seek in flight, the latest target wins', async () => {
    const t = setup({ videoFrames: 100, dataFrames: 100 });
    t.clock.seek(timeOfFrame(10, FPS));
    t.clock.seek(timeOfFrame(20, FPS));
    t.clock.seek(timeOfFrame(30, FPS));
    await settle();
    expect(t.video.seeks).toEqual([1.05, 3.05]);
    t.follower.dispose();
  });

  it('playing: plays natively, holds the clock while buffering and releases when ready', async () => {
    const t = setup({ videoFrames: 1000, dataFrames: 1000 });
    t.clock.play();
    await settle();
    expect(t.video.paused).toBe(false);
    expect(t.clock.isRunning).toBe(true);

    t.video.readyState = 2;
    t.video.dispatchEvent(new Event('waiting'));
    expect(t.clock.isRunning).toBe(false);
    t.video.readyState = 4;
    t.video.dispatchEvent(new Event('canplay'));
    expect(t.clock.isRunning).toBe(true);
    t.follower.dispose();
  });

  it('playing: trims the rate for small drift and seeks once past 0.5 s', async () => {
    const t = setup({ videoFrames: 1000, dataFrames: 1000 });
    t.clock.play();
    await settle();
    const seeksBefore = t.video.seeks.length;
    // Camera runs 3 frames ahead of the clock for a while: slow down, no seek.
    for (let k = 1; k <= 40; k++) {
      t.setWall(k * 100);
      t.video.present(k * 0.1 + 0.3, k * 100);
    }
    expect(t.video.playbackRate).toBeLessThan(1);
    expect(t.video.seeks.length).toBe(seeksBefore);
    // 0.8 s behind: one seek to the clock time.
    t.setWall(5_000);
    t.video.present(4.2, 5_000);
    expect(t.video.seeks.at(-1)).toBeCloseTo(5, 5);
    t.follower.dispose();
  });

  it('held by another camera: pauses, and seeks only when more than 2 frames off', async () => {
    const t = setup({ videoFrames: 1000, dataFrames: 1000 });
    t.clock.play();
    await settle();
    const seeksAtStart = t.video.seeks.length;
    t.setWall(1_000);
    t.video.present(1.01, 1_000); // within a frame of the clock (1.0 s)
    t.clock.hold('other-camera');
    await settle();
    expect(t.video.paused).toBe(true);
    expect(t.video.seeks.length).toBe(seeksAtStart);
    t.clock.release('other-camera');
    t.setWall(1_500);
    t.video.present(1.2, 1_500); // 3 frames behind the clock (1.5 s)
    t.clock.hold('other-camera');
    await settle();
    expect(t.video.seeks.at(-1)).toBeCloseTo(1.5, 5);
    t.follower.dispose();
  });
});

type Listener = () => void;

interface MockVideoOptions {
  currentTime?: number;
  duration?: number;
  readyState?: number;
  paused?: boolean;
  ended?: boolean;
  clampAt?: number;
}

function createMockVideo(opts: MockVideoOptions = {}) {
  const listeners = new Map<string, Set<Listener>>();
  let _currentTime = opts.currentTime ?? 0;
  let _seeking = false;
  let _paused = opts.paused ?? true;
  let _readyState = opts.readyState ?? 4;
  let _ended = opts.ended ?? false;
  const duration = opts.duration ?? 60;
  const clampAt = opts.clampAt;

  const play = vi.fn(() => {
    _paused = false;
    return Promise.resolve();
  });
  const pause = vi.fn(() => {
    _paused = true;
  });

  return {
    duration,
    playbackRate: 1,
    get currentTime() {
      return _currentTime;
    },
    set currentTime(val: number) {
      const next = clampAt != null ? Math.min(val, clampAt) : val;
      if (Math.abs(next - _currentTime) < 1e-9) {
        // Clamped / no-op: browser does not enter seeking or fire seeked.
        return;
      }
      _currentTime = next;
      _seeking = true;
    },
    get seeking() {
      return _seeking;
    },
    set seeking(val: boolean) {
      _seeking = val;
    },
    get paused() {
      return _paused;
    },
    set paused(val: boolean) {
      _paused = val;
    },
    get readyState() {
      return _readyState;
    },
    set readyState(val: number) {
      _readyState = val;
    },
    get ended() {
      return _ended;
    },
    set ended(val: boolean) {
      _ended = val;
    },
    play,
    pause,
    addEventListener(type: string, fn: Listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn);
    },
    emit(type: string) {
      if (type === 'seeked') _seeking = false;
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
  };
}

describe('CameraFollower buffering and seek deadlock prevention', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('never pauses the buffering camera itself on waiting (readyState 2) while pausing siblings', () => {
    const clock = new PlaybackClock(() => 0);
    const camA = createMockVideo({ currentTime: 10, readyState: 4, paused: true });
    const camB = createMockVideo({ currentTime: 10, readyState: 4, paused: true });

    const range = () => ({ start: 0, end: 60 });
    const followerA = new CameraFollower(camA as unknown as HTMLVideoElement, clock, {
      id: 'camA',
      fps: () => 30,
      range,
    });
    const followerB = new CameraFollower(camB as unknown as HTMLVideoElement, clock, {
      id: 'camB',
      fps: () => 30,
      range,
    });

    clock.seek(10);
    camA.emit('seeked');
    camB.emit('seeked');
    clock.play();
    expect(clock.isRunning).toBe(true);
    expect(camA.paused).toBe(false);
    expect(camB.paused).toBe(false);

    camA.pause.mockClear();
    camB.pause.mockClear();

    // Cam A hits a buffer underrun while playing.
    camA.readyState = 2;
    camA.emit('waiting');

    expect(clock.isPlaying).toBe(true);
    expect(clock.isRunning).toBe(false);
    expect(clock.holders).toEqual(['camA']);
    // Sibling pauses, but buffering self-holder MUST NOT pause (Chromium freezes readyState at 2).
    expect(camA.pause).not.toHaveBeenCalled();
    expect(camA.paused).toBe(false);
    expect(camB.pause).toHaveBeenCalledTimes(1);
    expect(camB.paused).toBe(true);

    // Cam A decodes future frames and fires canplay.
    camA.readyState = 4;
    camA.emit('canplay');

    expect(clock.isRunning).toBe(true);
    expect(clock.holders).toEqual([]);
    expect(camA.paused).toBe(false);
    expect(camB.paused).toBe(false);

    followerA.dispose();
    followerB.dispose();
  });

  it('releases hold before sync on seeked when readyState >= 3 and keeps decoding when readyState === 2', () => {
    const clock = new PlaybackClock(() => 0);
    const camReady = createMockVideo({ currentTime: 0, readyState: 4, paused: true });
    const camBuffering = createMockVideo({ currentTime: 0, readyState: 4, paused: true });

    const range = () => ({ start: 0, end: 60 });
    const f1 = new CameraFollower(camReady as unknown as HTMLVideoElement, clock, {
      id: 'ready',
      fps: () => 30,
      range,
    });
    const f2 = new CameraFollower(camBuffering as unknown as HTMLVideoElement, clock, {
      id: 'buffering',
      fps: () => 30,
      range,
    });

    clock.play();
    clock.seek(18.9);

    expect(clock.isRunning).toBe(false);
    expect(clock.holders).toEqual(['ready', 'buffering']);

    // First camera finishes seeking at readyState 2 (HAVE_CURRENT_DATA): must keep/start playing to decode.
    camBuffering.readyState = 2;
    camBuffering.paused = true;
    camBuffering.pause.mockClear();
    camBuffering.play.mockClear();
    camBuffering.emit('seeked');

    expect(clock.holders).toEqual(['ready', 'buffering']);
    expect(camBuffering.pause).not.toHaveBeenCalled();
    expect(camBuffering.play).toHaveBeenCalled();

    // Second camera finishes seeking at readyState 4: releases its own hold before sync.
    camReady.readyState = 4;
    camReady.emit('seeked');
    expect(clock.holders).toEqual(['buffering']);

    // Buffering camera finally reaches readyState 3 and fires canplay.
    camBuffering.readyState = 3;
    camBuffering.emit('canplay');
    expect(clock.isRunning).toBe(true);
    expect(camReady.paused).toBe(false);
    expect(camBuffering.paused).toBe(false);

    f1.dispose();
    f2.dispose();
  });

  it('calls play() when starting playback from paused state at readyState === 2', () => {
    const clock = new PlaybackClock(() => 0);
    const cam = createMockVideo({ currentTime: 5, readyState: 2, paused: true });
    const follower = new CameraFollower(cam as unknown as HTMLVideoElement, clock, {
      id: 'cam',
      fps: () => 30,
      range: () => ({ start: 0, end: 60 }),
    });

    clock.seek(5);
    cam.emit('seeked');
    cam.play.mockClear();
    cam.pause.mockClear();

    clock.play();

    // Clock is held until readyState >= 3, AND video.play() was called to kick decoding.
    expect(clock.isPlaying).toBe(true);
    expect(clock.isRunning).toBe(false);
    expect(clock.holders).toEqual(['cam']);
    expect(cam.play).toHaveBeenCalledTimes(1);
    expect(cam.pause).not.toHaveBeenCalled();

    cam.readyState = 3;
    cam.emit('playing');
    expect(clock.isRunning).toBe(true);

    follower.dispose();
  });

  it('guards no-op and media-end clamped seekTo so seeking never wedges', () => {
    const clock = new PlaybackClock(() => 0);
    const cam = createMockVideo({
      currentTime: 19.95,
      duration: 20,
      readyState: 4,
      paused: true,
      clampAt: 19.95,
    });
    const follower = new CameraFollower(cam as unknown as HTMLVideoElement, clock, {
      id: 'cam',
      fps: () => 30,
      range: () => ({ start: 0, end: 20 }),
    });

    clock.seek(19.99);
    clock.play();

    expect(clock.isRunning).toBe(true);
    expect(clock.holders).toEqual([]);
    expect(cam.paused).toBe(false);

    follower.dispose();
  });

  it('recovers via bounded hold watchdog when seeked/canplay is missed or video stays wedged', () => {
    const clock = new PlaybackClock(() => 0);
    const camWedged = createMockVideo({ currentTime: 10, readyState: 2, paused: true });
    const camHealthy = createMockVideo({ currentTime: 10, readyState: 4, paused: true });
    const range = () => ({ start: 0, end: 60 });

    const fWedged = new CameraFollower(camWedged as unknown as HTMLVideoElement, clock, {
      id: 'wedged',
      fps: () => 30,
      range,
    });
    const fHealthy = new CameraFollower(camHealthy as unknown as HTMLVideoElement, clock, {
      id: 'healthy',
      fps: () => 30,
      range,
    });

    clock.seek(10);
    camWedged.emit('seeked');
    camHealthy.emit('seeked');
    clock.play();
    expect(clock.isRunning).toBe(false);
    expect(clock.holders).toEqual(['wedged']);

    vi.advanceTimersByTime(HOLD_WATCHDOG_INTERVAL_MS);
    expect(clock.isRunning).toBe(false);

    vi.advanceTimersByTime(HOLD_WATCHDOG_MAX_MS);
    expect(clock.isRunning).toBe(true);
    expect(clock.holders).toEqual([]);
    expect(camHealthy.paused).toBe(false);

    camWedged.readyState = 4;
    camWedged.emit('canplay');
    camWedged.readyState = 2;
    camWedged.emit('waiting');
    expect(clock.holders).toEqual(['wedged']);

    camWedged.readyState = 4;
    vi.advanceTimersByTime(HOLD_WATCHDOG_INTERVAL_MS);
    expect(clock.isRunning).toBe(true);
    expect(clock.holders).toEqual([]);

    fWedged.dispose();
    fHealthy.dispose();
  });

  it('releases hold when a shorter camera reaches ended', () => {
    const clock = new PlaybackClock(() => 0);
    const cam = createMockVideo({ currentTime: 19.9, duration: 20, readyState: 2, paused: false });
    const follower = new CameraFollower(cam as unknown as HTMLVideoElement, clock, {
      id: 'short',
      fps: () => 30,
      range: () => ({ start: 0, end: 25 }),
    });

    clock.seek(19.9);
    clock.play();
    expect(clock.holders).toEqual(['short']);

    cam.ended = true;
    cam.emit('ended');
    expect(clock.isRunning).toBe(true);
    expect(clock.holders).toEqual([]);

    follower.dispose();
  });

  it('does not trigger a spurious second seek when a playing hard seek lands slightly off target', () => {
    const clock = new PlaybackClock(() => 0);
    const seeks: number[] = [];
    const cam = createMockVideo({ currentTime: 0, duration: 60, readyState: 4, paused: false });
    const desc = Object.getOwnPropertyDescriptor(cam, 'currentTime')!;
    Object.defineProperty(cam, 'currentTime', {
      get: desc.get,
      set(val: number) {
        seeks.push(val);
        // Simulate a 30fps decoder landing 2 ms off the requested float timestamp.
        desc.set!.call(this, val + 0.002);
      },
    });
    const follower = new CameraFollower(cam as unknown as HTMLVideoElement, clock, {
      id: 'cam',
      fps: () => 30,
      range: () => ({ start: 0, end: 60 }),
    });

    clock.play();
    expect(clock.isRunning).toBe(true);
    seeks.length = 0;

    clock.seek(10);
    expect(seeks).toEqual([10]);
    expect(clock.holders).toEqual(['cam']);

    cam.emit('seeked');
    expect(seeks).toEqual([10]);
    expect(clock.isRunning).toBe(true);
    expect(clock.holders).toEqual([]);

    follower.dispose();
  });

  it('does not hold/pause sibling cameras on a clamped media-end no-op seek while playing', () => {
    const clock = new PlaybackClock(() => 0);
    const camShort = createMockVideo({
      currentTime: 19.95,
      duration: 20,
      readyState: 4,
      paused: false,
      clampAt: 19.95,
    });
    const camLong = createMockVideo({
      currentTime: 19.99,
      duration: 30,
      readyState: 4,
      paused: false,
    });
    const fShort = new CameraFollower(camShort as unknown as HTMLVideoElement, clock, {
      id: 'short',
      fps: () => 30,
      range: () => ({ start: 0, end: 30 }),
    });
    const fLong = new CameraFollower(camLong as unknown as HTMLVideoElement, clock, {
      id: 'long',
      fps: () => 30,
      range: () => ({ start: 0, end: 30 }),
    });

    clock.seek(19.99);
    camLong.emit('seeked');
    clock.play();
    camLong.pause.mockClear();

    // Re-syncing short camera whose clamped target (19.9916 -> 19.95) is a no-op must not pause camLong.
    fShort.sync();
    expect(camLong.pause).not.toHaveBeenCalled();
    expect(clock.isRunning).toBe(true);
    expect(clock.holders).toEqual([]);
    expect(camLong.paused).toBe(false);

    fShort.dispose();
    fLong.dispose();
  });
});
