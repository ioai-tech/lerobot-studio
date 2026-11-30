import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CameraSchedule,
  LEAD_GRACE_MS,
  type CameraScheduleState,
} from '../src/react/services/cameraSchedule';

const opening: CameraScheduleState = {
  generation: '0:0',
  timelineReady: false,
  chartsSettled: false,
  playing: false,
};

/** A schedule with `cameras` in dataset order; `set` changes the viewer state and re-checks. */
function viewer(cameras: string[]) {
  const schedule = new CameraSchedule();
  let state = opening;
  schedule.apply(state);
  cameras.forEach((key, order) => schedule.register(key, order));
  const set = (patch: Partial<CameraScheduleState>) => {
    state = { ...state, ...patch };
    schedule.apply(state);
    schedule.notify();
  };
  return { schedule, set };
}

describe('CameraSchedule', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('no camera reads before the episode timeline is in', () => {
    const { schedule } = viewer(['front', 'left', 'right']);
    expect(['front', 'left', 'right'].map((key) => schedule.mayLoad(key))).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('the lead camera reads with the timeline; the others after its first frame and the charts', () => {
    const { schedule, set } = viewer(['front', 'left', 'right']);
    set({ timelineReady: true });
    expect(schedule.mayLoad('front')).toBe(true);
    expect(schedule.mayLoad('left')).toBe(false);
    schedule.markDone('front');
    // The charts are still loading: they keep the link.
    expect(schedule.mayLoad('left')).toBe(false);
    set({ chartsSettled: true });
    expect(schedule.mayLoad('left')).toBe(true);
    expect(schedule.mayLoad('right')).toBe(true);
  });

  it('the lead is the first camera of the dataset, whatever mounted first', () => {
    const schedule = new CameraSchedule();
    schedule.apply({ ...opening, timelineReady: true });
    schedule.register('rear', 3);
    schedule.register('front', 0);
    expect(schedule.mayLoad('rear')).toBe(false);
    expect(schedule.mayLoad('front')).toBe(true);
  });

  it('a waiting camera is released when its turn comes', async () => {
    const { schedule, set } = viewer(['front', 'left']);
    let released = false;
    void schedule.whenMayLoad('left', () => false).then((go) => (released = go));
    set({ timelineReady: true, chartsSettled: true });
    await Promise.resolve();
    expect(released).toBe(false);
    schedule.markDone('front');
    await Promise.resolve();
    expect(released).toBe(true);
  });

  it('a cancelled wait ends without loading', async () => {
    const { schedule, set } = viewer(['front', 'left']);
    let cancelled = false;
    const result = schedule.whenMayLoad('left', () => cancelled);
    cancelled = true;
    set({ timelineReady: true });
    await expect(result).resolves.toBe(false);
  });

  it('playing releases every camera at once', () => {
    const { schedule, set } = viewer(['front', 'left', 'right']);
    set({ playing: true });
    expect(schedule.mayLoad('right')).toBe(true);
  });

  it('a lead that neither shows a frame nor fails releases the others after the grace time', () => {
    const { schedule, set } = viewer(['front', 'left']);
    set({ timelineReady: true, chartsSettled: true });
    expect(schedule.mayLoad('front')).toBe(true);
    expect(schedule.mayLoad('left')).toBe(false);
    vi.advanceTimersByTime(LEAD_GRACE_MS);
    expect(schedule.mayLoad('left')).toBe(true);
  });

  it('a slow chart series holds the other cameras only until the grace time', () => {
    const { schedule, set } = viewer(['front', 'left']);
    set({ timelineReady: true });
    expect(schedule.mayLoad('front')).toBe(true);
    schedule.markDone('front');
    // The lead shows its frame; the auxiliary series are still reading.
    expect(schedule.mayLoad('left')).toBe(false);
    vi.advanceTimersByTime(LEAD_GRACE_MS);
    expect(schedule.mayLoad('left')).toBe(true);
  });

  it('a closed lead hands the lead to the next camera', () => {
    const schedule = new CameraSchedule();
    schedule.apply({ ...opening, timelineReady: true });
    const closeFront = schedule.register('front', 0);
    schedule.register('left', 1);
    expect(schedule.mayLoad('left')).toBe(false);
    closeFront();
    expect(schedule.mayLoad('left')).toBe(true);
  });

  it('a new episode makes every camera wait again; a release stays for its episode', () => {
    const { schedule, set } = viewer(['front', 'left']);
    set({ timelineReady: true, chartsSettled: true });
    schedule.markDone('front');
    expect(schedule.mayLoad('left')).toBe(true);
    // Charts reloading for the same episode do not take a release back.
    set({ chartsSettled: false });
    expect(schedule.mayLoad('left')).toBe(true);
    set({ generation: '1:0', timelineReady: false, chartsSettled: false });
    expect(schedule.mayLoad('front')).toBe(false);
    expect(schedule.mayLoad('left')).toBe(false);
  });

  it('a camera outside the schedule loads at once', () => {
    const schedule = new CameraSchedule();
    expect(schedule.mayLoad('unknown')).toBe(true);
  });
});
