import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, inject, it } from 'vitest';
import { page } from 'vitest/browser';
import { LeRobotViewer } from '@/components/LeRobotViewer';
import { FetchDataSource } from './fixtures';
import type { RangeServerStats } from './support/rangeServer';
import '../../src/react/index.css';

globalThis.IS_REACT_ACT_ENVIRONMENT = false;

// One episode of 360 frames at 30 fps; its cameras are replaced below.
const FRAME_CODED = '/tests/fixtures/static/frame-coded-v3';
const provided = inject('rangeServer');
const server = provided!;

/** The frame-coded recording with `cameras` cameras on the slow range server (one storage host). */
class ManyCameras extends FetchDataSource {
  private readonly open = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  /** `delayMs`: each metadata read waits this long (a slow link while the dataset opens). */
  constructor(
    private readonly cameras: number,
    private readonly delayMs = 0,
  ) {
    super(FRAME_CODED);
  }
  override async readText(path: string) {
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const text = await super.readText(path);
    if (path !== 'meta/info.json') return text;
    const info = JSON.parse(text) as { features: Record<string, Record<string, unknown>> };
    const template = info.features['observation.images.cam0']!;
    delete info.features['observation.images.cam0'];
    delete info.features['observation.images.cam1'];
    for (let index = 0; index < this.cameras; index++) {
      info.features[`observation.images.c${index}`] = { ...template, shape: [240, 320, 3] };
    }
    return JSON.stringify(info);
  }
  override async getObjectUrl(path: string, mime?: string) {
    const camera = /^videos\/([^/]+)\//.exec(path)?.[1];
    if (camera) return `${server.media}/v/${camera}.mp4?open=${this.open}`;
    return super.getObjectUrl(path, mime);
  }
}

/** A 2×2 PNG, the shape of a host-signed poster frame. */
const POSTER =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGNgYGD4z8DAwMDAAAAOAAEhMG9JAAAAAElFTkSuQmCC';

let host: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  host?.remove();
});

const videos = () => Array.from(host!.querySelectorAll('video'));

/** When each camera showed its first frame, ms after navigation start, by camera. */
const firstFrames = new Map<string, number>();

async function open(cameras: number, posters?: Record<string, string>, delayMs = 0) {
  await fetch(`${server.control}/reset`);
  performance.clearResourceTimings();
  firstFrames.clear();
  await page.viewport(1600, 900);
  host = document.createElement('div');
  host.style.cssText = 'width:1600px;height:900px';
  document.body.append(host);
  host.addEventListener(
    'loadeddata',
    (event) => {
      const video = event.target as HTMLVideoElement;
      const camera = /\/v\/([^/?]+)\.mp4/.exec(video.currentSrc)?.[1];
      if (camera && !firstFrames.has(camera)) firstFrames.set(camera, performance.now());
    },
    true,
  );
  root = createRoot(host);
  root.render(
    <LeRobotViewer
      dataSource={new ManyCameras(cameras, delayMs)}
      language="en"
      initialSelection={{ episodeIndex: 0, timeS: 0.1 }}
      {...(posters ? { cameraPosters: posters } : {})}
    />,
  );
}

const resources = () => performance.getEntriesByType('resource') as PerformanceResourceTiming[];
/** Browser time (ms after navigation start) of a range-server time. */
const browserTime = (stats: RangeServerStats, serverMs: number) =>
  stats.epochMs + serverMs - performance.timeOrigin;
const stats = async (): Promise<RangeServerStats> =>
  (await fetch(`${server.control}/stats`)).json() as Promise<RangeServerStats>;
/** When each camera's first media request started (browser time), by camera. */
async function mediaStarts(): Promise<Map<string, number>> {
  const now = await stats();
  const starts = new Map<string, number>();
  for (const row of now.requests) {
    const camera = /^\/v\/([^/?]+)\.mp4/.exec(row.path)?.[1];
    if (!camera) continue;
    starts.set(camera, Math.min(starts.get(camera) ?? Infinity, browserTime(now, row.start)));
  }
  return starts;
}

describe.skipIf(!provided)('camera priority on one slow storage host', () => {
  it('6 cameras: the timeline first, then the first camera alone, then the others after its frame', async () => {
    await open(6);
    await expect
      .poll(() => videos().length === 6 && videos().every((v) => v.readyState >= 2), {
        timeout: 60_000,
      })
      .toBe(true);
    const starts = await mediaStarts();
    expect(starts.size).toBe(6);
    // The episode's data (the timeline) was read before any camera started.
    const data = resources().filter((entry) => /\/data\/.*\.parquet/.test(entry.name));
    expect(data.length).toBeGreaterThan(0);
    const firstMedia = Math.min(...starts.values());
    expect(Math.min(...data.map((entry) => entry.responseEnd))).toBeLessThanOrEqual(firstMedia);
    // The first camera of the dataset starts first and alone.
    const lead = [...starts.entries()].sort((a, b) => a[1] - b[1])[0]![0];
    expect(lead).toBe('observation.images.c0');
    const leadFrame = firstFrames.get(lead)!;
    expect(leadFrame).toBeDefined();
    for (const [camera, start] of starts) {
      if (camera === lead) continue;
      // Every other camera starts after the lead showed its frame.
      expect(start).toBeGreaterThanOrEqual(leadFrame - 1);
    }
  });

  it('a host still shows on every camera at once and gives way to the camera’s own frame', async () => {
    const posters = Object.fromEntries(
      Array.from({ length: 4 }, (_, index) => [`observation.images.c${index}`, POSTER]),
    );
    await open(4, posters);
    // Every camera shows its still before any of them has a frame.
    await expect
      .poll(() => host!.querySelectorAll('[data-testid="video-poster"]').length, {
        timeout: 30_000,
        interval: 20,
      })
      .toBe(4);
    expect(firstFrames.size).toBeLessThan(4);
    await expect
      .poll(() => videos().length === 4 && videos().every((v) => v.readyState >= 2), {
        timeout: 60_000,
      })
      .toBe(true);
    await expect.poll(() => host!.querySelectorAll('[data-testid="video-poster"]').length).toBe(0);
  });

  it('opening holds the sidebar column and the playback row (no sideways jump)', async () => {
    await open(2, undefined, 400);
    await expect
      .poll(() => host!.querySelector('[data-testid="lerobot-sidebar-reserved"]'), {
        timeout: 10_000,
        interval: 10,
      })
      .not.toBeNull();
    const reserved = host!
      .querySelector('[data-testid="lerobot-sidebar-reserved"]')!
      .getBoundingClientRect().width;
    // The playback bar's row is there while the dataset opens.
    expect(host!.querySelector('[role="status"].h-16')).not.toBeNull();
    await expect
      .poll(() => host!.querySelector('[data-testid="lerobot-resizable-sidebar"]'), {
        timeout: 60_000,
      })
      .not.toBeNull();
    const sidebar = host!
      .querySelector('[data-testid="lerobot-resizable-sidebar"]')!
      .getBoundingClientRect().width;
    const splitter = host!.querySelector('[role="separator"]')!.getBoundingClientRect().width;
    expect(Math.abs(sidebar + splitter - reserved)).toBeLessThanOrEqual(1);
  });
});
