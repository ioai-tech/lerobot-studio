/**
 * When each camera of a viewer may start reading its file.
 *
 * Cameras, the episode's data and the auxiliary series all come from one
 * link (often one storage host), and a `<video>` reads seconds ahead (about
 * 2 MB) before it shows its first frame even on `preload="metadata"`. Six
 * cameras started at once split the link six ways: every camera waits for
 * about 12 MB instead of one for 2 MB, and the timeline and charts wait
 * behind them (VS-06: first frame 7.7 s, chart 15 s on a 9 Mbit/s link).
 *
 * So the viewer loads in this order:
 *
 * 1. the episode's timeline (its first data batch) — nothing reads video yet;
 * 2. the lead camera (the first camera of the layout, in feature order), while
 *    the remaining chart columns and the auxiliary series load;
 * 3. every other camera, once the lead shows its first frame (or cannot) and
 *    the charts — the dataset's columns and the auxiliary series — are in.
 *
 * Playing releases every camera at once. `LEAD_GRACE_MS` after the lead
 * starts, the others start whatever is still loading, so one stalled file or
 * a very large series never keeps the rest dark. A camera that already shows
 * its file for the new episode (one shared file) is done at once.
 */

/** How long after the lead starts the other cameras start anyway. */
export const LEAD_GRACE_MS = 4000;

export interface CameraScheduleState {
  /** Changes when a new episode load starts (episode, retry): every camera waits again. */
  generation: string;
  /** The episode's timeline is loaded (or its load ended). */
  timelineReady: boolean;
  /** Every chart column and auxiliary series of the episode is loaded (or its load ended). */
  chartsSettled: boolean;
  playing: boolean;
}

interface Camera {
  order: number;
  done: boolean;
  released: boolean;
}

export class CameraSchedule {
  private readonly cameras = new Map<string, Camera>();
  private readonly listeners = new Set<() => void>();
  private state: CameraScheduleState = {
    generation: '',
    timelineReady: false,
    chartsSettled: false,
    playing: false,
  };
  private lead: string | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private graceOver = false;

  /**
   * Take the viewer's state. Applied during render (no listener runs here):
   * a camera that starts loading in the same commit sees it; `notify` after
   * the commit re-checks the waiting cameras.
   */
  apply(next: CameraScheduleState): void {
    if (next.generation !== this.state.generation) {
      this.lead = null;
      this.graceOver = false;
      this.clearGrace();
      for (const camera of this.cameras.values()) {
        camera.done = false;
        camera.released = false;
      }
    }
    this.state = { ...next };
  }

  notify(): void {
    this.emit();
  }

  /** A camera panel mounted; `order` is its place among the dataset's cameras. */
  register(key: string, order: number): () => void {
    this.cameras.set(key, { order, done: false, released: false });
    this.emit();
    return () => {
      this.cameras.delete(key);
      if (this.lead === key) {
        this.lead = null;
        this.clearGrace();
      }
      this.emit();
    };
  }

  /** The camera shows a frame of this episode, or cannot (error, codec, no file). */
  markDone(key: string): void {
    const camera = this.cameras.get(key);
    if (!camera || camera.done) return;
    camera.done = true;
    this.emit();
  }

  /** Whether the camera may set its source now. Once true it stays true for the episode. */
  mayLoad(key: string): boolean {
    const camera = this.cameras.get(key);
    if (!camera) return true;
    if (camera.released) return true;
    const go = this.decide(key, camera);
    if (go) camera.released = true;
    return go;
  }

  /** Resolves when the camera may load; `cancelled` ends the wait silently (a newer request). */
  whenMayLoad(key: string, cancelled: () => boolean): Promise<boolean> {
    if (this.mayLoad(key)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const check = () => {
        if (cancelled()) {
          this.listeners.delete(check);
          resolve(false);
        } else if (this.mayLoad(key)) {
          this.listeners.delete(check);
          resolve(true);
        }
      };
      this.listeners.add(check);
    });
  }

  /** Re-check waiting cameras (a cancelled wait ends on the next change). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private decide(key: string, camera: Camera): boolean {
    if (this.state.playing) return true;
    if (!this.state.timelineReady) return false;
    const lead = this.pickLead();
    if (key === lead) {
      this.startGrace();
      return true;
    }
    if (this.graceOver || camera.done) return true;
    if (!this.state.chartsSettled) return false;
    const leadCamera = lead ? this.cameras.get(lead) : undefined;
    return !leadCamera || leadCamera.done;
  }

  private pickLead(): string | null {
    if (this.lead && this.cameras.has(this.lead)) return this.lead;
    let best: string | null = null;
    let bestOrder = Infinity;
    for (const [key, camera] of this.cameras) {
      if (camera.order < bestOrder) {
        best = key;
        bestOrder = camera.order;
      }
    }
    this.lead = best;
    return best;
  }

  private startGrace(): void {
    if (this.graceTimer !== null || this.graceOver) return;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.graceOver = true;
      this.emit();
    }, LEAD_GRACE_MS);
  }

  private clearGrace(): void {
    if (this.graceTimer !== null) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
