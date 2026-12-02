import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { TimelineMarker } from '@/core';
import type { ProgressHandler } from '@/platform';
import { FetchDataSource } from './fixtures';
import {
  FIXTURE,
  type HostLog,
  press,
  seg,
  selectWithKeys,
  status,
  viewerRoot,
  waitForSegments,
} from './segmentHarness';
import { Host } from './SegmentHost';
import '../../src/react/index.css';

globalThis.IS_REACT_ACT_ENVIRONMENT = false;

/**
 * Host options of 1.8 (EmbodiFlow walk 2026-12-01/02), each opt-in, and the
 * proof that a viewer given none of them behaves as before.
 */

const newLog = (): HostLog => ({ changes: [], value: () => ({ episodes: {} }) });
const twoToReview = () => ({ episodes: { 0: { segments: [seg('a', 0, 0), seg('b', 2, 2)] } } });

const buttonNamed = (host: HTMLElement, name: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) => button.getAttribute('aria-label') === name || button.textContent?.trim() === name,
  ) ?? null;
const reviewButtons = (host: HTMLElement) =>
  Array.from(
    host.querySelectorAll<HTMLButtonElement>('[data-testid="lerobot-segment-actions"] button'),
  ).filter(
    (button) => button.dataset.action === 'confirm' || button.dataset.action === 'confirmAll',
  );
const rowLabels = (host: HTMLElement) =>
  Array.from(host.querySelectorAll('[data-testid="lerobot-segment-list"] [data-segment-id]')).map(
    (row) => row.getAttribute('aria-label'),
  );
const filterNames = (host: HTMLElement) =>
  Array.from(
    host.querySelectorAll(
      '[data-testid="lerobot-segment-list"] [role="radiogroup"] [role="radio"]',
    ),
  ).map((radio) => radio.textContent?.replace(/\s*\d+$/, ''));
/** Whether the viewer took the last key: a page listener sees `defaultPrevented`. */
function watchKeys() {
  const seen: Array<{ key: string; taken: boolean }> = [];
  const listener = (event: KeyboardEvent) =>
    seen.push({ key: event.key, taken: event.defaultPrevented });
  window.addEventListener('keydown', listener);
  return { seen, stop: () => window.removeEventListener('keydown', listener) };
}

describe('browser: host review options', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await page.viewport(1280, 900);
    host = document.createElement('div');
    host.style.cssText = 'width:1280px;height:900px';
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    root.unmount();
    host.remove();
  });

  it('defaults are unchanged: review UI, A confirms, and a Confirm is not undone', async () => {
    const log = newLog();
    root.render(<Host log={log} initial={twoToReview()} />);
    await waitForSegments(host);
    await expect
      .poll(() => reviewButtons(host).map((button) => button.getAttribute('aria-label')))
      .toEqual(['Confirm all', 'Confirm']);
    expect(filterNames(host)).toEqual(['All', 'To review']);
    expect(host.querySelector('[data-testid="lerobot-segment-progress"]')).not.toBeNull();
    expect(rowLabels(host)[0]).toMatch(/^Segment 1, .*, To review$/);
    await selectWithKeys(host, 1);
    await press('a');
    await expect.poll(() => log.changes).toEqual([{ op: 'confirm', episodeIndex: 0, ids: ['a'] }]);
    await expect.poll(() => status(host)).toContain('Confirming cannot be undone.');
    await press('{Control>}z{/Control}');
    await expect.poll(() => status(host)).toContain('Nothing to undo.');
    expect(log.changes.map((change) => change.op)).toEqual(['confirm']);
    expect(log.value().episodes[0].segments.map((item) => item.review)).toEqual([
      'confirmed',
      'to_review',
    ]);
  });

  it('segmentReview={false}: no review state, filter, buttons, dialog or keys', async () => {
    const log = newLog();
    root.render(
      <Host
        log={log}
        segmentReview={false}
        initial={{
          episodes: {
            0: {
              segments: [
                seg('a', 0, 0),
                seg('b', 1, 1, { review: 'confirmed' }),
                seg('c', 2, 2, { excluded: true }),
              ],
            },
          },
        }}
      />,
    );
    await waitForSegments(host);
    // The inspector (lazy) is there, without the review buttons.
    await expect
      .poll(() => host.querySelector('[data-testid="lerobot-segment-actions"] button'))
      .not.toBeNull();
    expect(reviewButtons(host)).toEqual([]);
    expect(host.querySelector('[data-testid="lerobot-segment-progress"]')).toBeNull();
    // All alone is no choice: no filter group at all.
    expect(
      host.querySelector('[data-testid="lerobot-segment-list"] [role="radiogroup"]'),
    ).toBeNull();
    const rows = rowLabels(host);
    expect(rows[0]).toMatch(/^Segment 1, [^,]+$/);
    expect(rows[1]).toMatch(/^Segment 2, [^,]+$/);
    // An excluded segment is a host fact, still named.
    expect(rows[2]).toMatch(/^Segment 3, .*, Excluded$/);
    const track = Array.from(
      host.querySelectorAll('[data-testid="lerobot-segment-track"] button'),
    ).map((button) => button.getAttribute('aria-label'));
    expect(track).toEqual(['Segment 1', 'Segment 2', 'Segment 3, Excluded']);
    expect(host.textContent).not.toMatch(/To review|Confirmed|confirmed/);

    // A and Shift+A do nothing and are left to the page.
    await selectWithKeys(host, 1);
    const keys = watchKeys();
    try {
      await press('a');
      await press('{Shift>}A{/Shift}');
    } finally {
      keys.stop();
    }
    expect(keys.seen.filter((item) => item.key.toLowerCase() === 'a')).toEqual([
      { key: 'a', taken: false },
      { key: 'A', taken: false },
    ]);
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull();
    expect(log.changes).toEqual([]);

    // The key sheet does not list them.
    viewerRoot(host).focus();
    await press('?');
    await expect.poll(() => document.querySelector('[role="dialog"]')).not.toBeNull();
    const sheet = document.querySelector('[role="dialog"]')!.textContent ?? '';
    expect(sheet).toContain('Split');
    expect(sheet).not.toContain('Confirm');
    await press('{Escape}');
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
    // Editing still works.
    viewerRoot(host).focus();
    await press('r');
    await expect.poll(() => log.changes[0]).toEqual({ op: 'delete', episodeIndex: 0, id: 'a' });
  });

  it('segmentReview={false} keeps the Issues filter when it narrows the list', async () => {
    const log = newLog();
    const markers: TimelineMarker[] = [
      { id: 'm1', episodeIndex: 0, startFrame: 0, endFrame: 0, severity: 'warn', label: 'Blur' },
    ];
    root.render(<Host log={log} segmentReview={false} markers={markers} initial={twoToReview()} />);
    await waitForSegments(host);
    expect(filterNames(host)).toEqual(['All', 'Issues']);
  });

  it('annotation.onUnconfirm: Undo sends unconfirm there (never to onChange), Redo confirms again; Confirm all too', async () => {
    const log = newLog();
    root.render(<Host log={log} undoConfirm initial={twoToReview()} />);
    await waitForSegments(host);
    await selectWithKeys(host, 1);
    await press('a');
    await expect.poll(() => log.changes).toEqual([{ op: 'confirm', episodeIndex: 0, ids: ['a'] }]);
    await expect.poll(() => status(host)).toContain('Confirmed 1 segment.');
    expect(status(host)).not.toContain('cannot be undone');
    expect(buttonNamed(host, 'Undo')).not.toBeNull();
    await press('{Control>}z{/Control}');
    await expect
      .poll(() => log.changes.at(-1))
      .toEqual({ op: 'unconfirm', episodeIndex: 0, ids: ['a'] });
    expect(log.unconfirmCalls).toBe(1);
    await expect
      .poll(() => log.value().episodes[0].segments.map((item) => item.review))
      .toEqual(['to_review', 'to_review']);
    await press('{Control>}{Shift>}z{/Shift}{/Control}');
    await expect
      .poll(() => log.changes.at(-1))
      .toEqual({ op: 'confirm', episodeIndex: 0, ids: ['a'] });

    // Confirm all: one step for the segments it confirmed.
    viewerRoot(host).focus();
    await press('{Shift>}A{/Shift}');
    await expect
      .poll(() => document.querySelector('[role="alertdialog"], [role="dialog"]'))
      .not.toBeNull();
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!;
    expect(dialog.textContent).toContain('Undo (Ctrl/⌘+Z) puts them back to review.');
    Array.from(dialog.querySelectorAll('button'))
      .find((button) => button.textContent?.startsWith('Confirm 1'))!
      .click();
    await expect
      .poll(() => log.changes.at(-1))
      .toEqual({ op: 'confirm', episodeIndex: 0, ids: ['b'] });
    viewerRoot(host).focus();
    await press('{Control>}z{/Control}');
    await expect
      .poll(() => log.changes.at(-1))
      .toEqual({ op: 'unconfirm', episodeIndex: 0, ids: ['b'] });
    // Every unconfirm went to onUnconfirm; onChange saw only the eight host ops.
    expect(log.unconfirmCalls).toBe(log.changes.filter((c) => c.op === 'unconfirm').length);
  });

  it('names each issue of a segment once, with its count of spans (W1c-14)', async () => {
    const log = newLog();
    const marker = (id: string, frame: number, label: string): TimelineMarker => ({
      id,
      episodeIndex: 0,
      startFrame: frame,
      endFrame: frame,
      severity: 'warn',
      label,
    });
    root.render(
      <Host
        log={log}
        markers={[
          marker('h1', 0, 'Hands visible'),
          marker('i1', 0, 'Idle ratio'),
          marker('i2', 1, 'Idle ratio'),
          marker('h2', 1, 'Hands visible'),
        ]}
        initial={{ episodes: { 0: { segments: [seg('a', 0, 1)] } } }}
      />,
    );
    await waitForSegments(host);
    const issues = host.querySelector('[data-testid="lerobot-segment-row-badges"] [title]')!;
    expect(issues.textContent).toBe('4 issuesIssues: Hands visible ×2, Idle ratio ×2');
    expect(issues.getAttribute('title')).toBe('Hands visible ×2\nIdle ratio ×2');
  });
});

describe('browser: localized panel announcements', () => {
  it('announces panel changes in the viewer language; English stays as before', async () => {
    for (const [language, expected, unexpected] of [
      ['zh', /已打开/, / opened$/],
      ['en', / opened$/, /已打开/],
    ] as const) {
      const host = document.createElement('div');
      host.style.cssText = 'width:1280px;height:900px';
      document.body.append(host);
      const root = createRoot(host);
      try {
        root.render(<Host log={newLog()} language={language} initial={twoToReview()} />);
        await waitForSegments(host);
        await expect
          .poll(() => host.querySelector('.dv-live-region')?.textContent ?? '', { timeout: 10_000 })
          .toMatch(expected);
        expect(host.querySelector('.dv-live-region')!.textContent).not.toMatch(unexpected);
      } finally {
        root.unmount();
        host.remove();
      }
    }
  });
});

/** The v3 fixture with its camera declared 640 × 480 (4:3). */
class FourByThreeSource extends FetchDataSource {
  constructor() {
    super(FIXTURE);
  }

  override async readText(relativePath: string, onProgress?: ProgressHandler): Promise<string> {
    const text = await super.readText(relativePath, onProgress);
    if (!relativePath.endsWith('meta/info.json')) return text;
    const info = JSON.parse(text) as { features: Record<string, Record<string, unknown>> };
    info.features['observation.images.cam'] = {
      ...info.features['observation.images.cam'],
      shape: [3, 480, 640],
      names: ['channels', 'height', 'width'],
    };
    return JSON.stringify(info);
  }
}

describe('browser: stacked layout at phone width (W6-11)', () => {
  async function open(stackedLayout?: 'fit' | 'scroll') {
    await page.viewport(375, 812);
    const host = document.createElement('div');
    // A phone page: the viewer under a header + mobile browser bar.
    host.style.cssText = 'width:375px;height:600px';
    document.body.append(host);
    const root = createRoot(host);
    root.render(
      <Host
        log={newLog()}
        dataSource={new FourByThreeSource()}
        stackedLayout={stackedLayout}
        initial={{ episodes: { 0: { segments: [seg('a', 0, 0), seg('b', 2, 2)] } } }}
      />,
    );
    await waitForSegments(host);
    await expect
      .poll(() => host.querySelector('video')?.closest('[data-testid="lerobot-panel-dock"]'), {
        timeout: 30_000,
      })
      .not.toBeNull();
    const layout = host.querySelector<HTMLElement>('[data-testid="lerobot-viewer-layout"]')!;
    const dock = host.querySelector<HTMLElement>('[data-testid="lerobot-panel-dock"]')!;
    const bar = host.querySelector<HTMLElement>('[data-testid="lerobot-playback-bar"]')!;
    const list = host.querySelector<HTMLElement>('[data-testid="lerobot-resizable-sidebar"]')!;
    return { host, root, layout, dock, bar, list };
  }

  it('default (fit): one box, the panels get what the bar and the list leave', async () => {
    const { host, root, layout, dock } = await open();
    try {
      expect(layout.dataset.layout).toBe('stacked');
      expect(layout.dataset.stackedLayout).toBeUndefined();
      expect(layout.scrollHeight).toBeLessThanOrEqual(layout.clientHeight + 1);
      expect(dock.getBoundingClientRect().height).toBeLessThan(281 + 35);
    } finally {
      root.unmount();
      host.remove();
    }
  });

  it('scroll: the panels are as tall as the camera at full width; bar and list follow; the viewer scrolls', async () => {
    const { host, root, layout, dock, bar, list } = await open('scroll');
    try {
      expect(layout.dataset.stackedLayout).toBe('scroll');
      const width = layout.clientWidth;
      // 4:3 at the full width, plus the panel title.
      await expect
        .poll(() => Math.round(dock.getBoundingClientRect().height))
        .toBe(Math.round(width * 0.75) + 35);
      const camera = host
        .querySelector<HTMLElement>('video')!
        .closest<HTMLElement>('.dv-groupview')!;
      expect(
        Math.abs(camera.getBoundingClientRect().height - (Math.round(width * 0.75) + 35)),
      ).toBeLessThanOrEqual(2);
      expect(bar.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        dock.getBoundingClientRect().bottom - 1,
      );
      expect(list.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        bar.getBoundingClientRect().bottom - 1,
      );
      expect(list.getBoundingClientRect().height).toBeGreaterThanOrEqual(240);
      expect(layout.scrollHeight).toBeGreaterThan(layout.clientHeight);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
    } finally {
      root.unmount();
      host.remove();
    }
  });
});

describe('browser: camera waiting text (W2c V-01) and the address bar (W2c V-02)', () => {
  it('a camera that shows its video drops "Waiting for video file…", even when loadeddata is missed', async () => {
    await page.viewport(1280, 900);
    const host = document.createElement('div');
    host.style.cssText = 'width:1280px;height:900px';
    document.body.append(host);
    const root = createRoot(host);
    // The viewer never hears `loadeddata` (as when it fired for a load the panel did not watch).
    const swallow = (event: Event) => {
      if (event.target instanceof HTMLVideoElement) event.stopImmediatePropagation();
    };
    document.addEventListener('loadeddata', swallow, true);
    try {
      root.render(<Host log={newLog()} initial={twoToReview()} />);
      await waitForSegments(host);
      const video = () => host.querySelector('video');
      await expect.poll(() => (video()?.readyState ?? 0) >= 2, { timeout: 30_000 }).toBe(true);
      await expect.poll(() => video()?.style.display, { timeout: 10_000 }).toBe('block');
      expect(host.textContent).not.toContain('Waiting for video file');
    } finally {
      document.removeEventListener('loadeddata', swallow, true);
      root.unmount();
      host.remove();
    }
  });

  it('playing never writes the address bar or the history', async () => {
    await page.viewport(1280, 900);
    const host = document.createElement('div');
    host.style.cssText = 'width:1280px;height:900px';
    document.body.append(host);
    const root = createRoot(host);
    const calls: string[] = [];
    const push = history.pushState;
    const replace = history.replaceState;
    history.pushState = function (...args: Parameters<History['pushState']>) {
      calls.push('push');
      return push.apply(this, args);
    };
    history.replaceState = function (...args: Parameters<History['replaceState']>) {
      calls.push('replace');
      return replace.apply(this, args);
    };
    try {
      const href = location.href;
      const length = history.length;
      root.render(<Host log={newLog()} initial={twoToReview()} />);
      await waitForSegments(host);
      const play = host.querySelector<HTMLButtonElement>('button[aria-label="Play/pause"]')!;
      play.click();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(calls).toEqual([]);
      expect(location.href).toBe(href);
      expect(history.length).toBe(length);
    } finally {
      history.pushState = push;
      history.replaceState = replace;
      root.unmount();
      host.remove();
    }
  });
});
