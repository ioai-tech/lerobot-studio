import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { I18nProvider } from '@/i18n/core';
import { LeRobotViewer } from '@/components/LeRobotViewer';
import {
  FeatureChart,
  type ChartGroupData,
  type FeatureChartProps,
} from '@/components/panels/ChartPanel/FeatureChart';
import type { ChartGroup } from '@/components/panels/ChartPanel/chartGroupsModel';
import type { TimeRange } from '@/components/panels/ChartPanel/chartZoomModel';
import { FetchDataSource } from './fixtures';
import '../../src/react/index.css';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 2-minute episode at 30 Hz (3601 samples, 0..120s) with an early spike and subtle mid-episode ripple.
const DURATION_S = 120;
const FPS = 30;
const N = DURATION_S * FPS + 1;
const x120 = Float64Array.from({ length: N }, (_, i) => i / FPS);
const y120 = Float64Array.from({ length: N }, (_, i) => {
  const t = i / FPS;
  if (t >= 2 && t <= 3) return 500;
  return Math.sin(t * 2) * 0.5 + t * 0.01;
});

const group120: ChartGroup = {
  id: 'observation.state',
  title: 'observation.state',
  unit: 'rad',
  kind: 'feature',
  series: [{ id: 'observation.state::0', label: 'shoulder_pan', dimIndex: 0 }],
};

const data120: ChartGroupData = {
  group: group120,
  x: x120,
  values: () => y120,
};

const styleOf: FeatureChartProps['styleOf'] = () => ({ color: '#2563eb' });

function waitFor(predicate: () => boolean, timeoutMs = 15_000, label = 'waitFor'): Promise<void> {
  const startedAt = performance.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) resolve();
      else if (performance.now() - startedAt > timeoutMs) reject(new Error(`${label} timeout`));
      else requestAnimationFrame(tick);
    };
    tick();
  });
}

function readXRange(host: HTMLElement): [number, number] {
  const raw =
    host.querySelector<HTMLElement>('[data-testid="feature-chart"]')?.dataset.xRange ?? '';
  const [a, b] = raw.split(',').map(Number);
  return [a!, b!];
}

function dragAcross(
  over: HTMLElement,
  fromFraction: number,
  toFraction: number,
  options?: { shiftKey?: boolean; button?: number; releaseOutside?: boolean; emitClick?: boolean },
) {
  const rect = over.getBoundingClientRect();
  const y = rect.top + rect.height / 2;
  const startX = rect.left + rect.width * fromFraction;
  const endX = options?.releaseOutside ? rect.right + 40 : rect.left + rect.width * toFraction;
  const midX = (startX + endX) / 2;
  const button = options?.button ?? 0;
  const shiftKey = options?.shiftKey ?? false;

  over.dispatchEvent(
    new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      button,
      shiftKey,
      clientX: startX,
      clientY: y,
    }),
  );
  window.dispatchEvent(
    new MouseEvent('mousemove', {
      bubbles: true,
      cancelable: true,
      button,
      shiftKey,
      clientX: midX,
      clientY: y,
    }),
  );
  window.dispatchEvent(
    new MouseEvent('mousemove', {
      bubbles: true,
      cancelable: true,
      button,
      shiftKey,
      clientX: endX,
      clientY: y,
    }),
  );
  const releaseTarget = options?.releaseOutside ? document.body : over;
  releaseTarget.dispatchEvent(
    new MouseEvent('mouseup', {
      bubbles: true,
      cancelable: true,
      button,
      shiftKey,
      clientX: endX,
      clientY: y,
    }),
  );
  if (options?.emitClick !== false && !options?.releaseOutside) {
    over.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button,
        shiftKey,
        clientX: endX,
        clientY: y,
      }),
    );
  }
}

async function mountFeatureChart(options?: {
  controlled?: boolean;
  rejectControlledZoom?: boolean;
  groups?: ChartGroupData[];
  xRange?: [number, number];
  initialPlayhead?: number;
}) {
  const host = document.createElement('div');
  host.style.cssText = 'width:800px;height:320px';
  document.body.append(host);
  const root = createRoot(host);
  const onSeekTime = vi.fn();
  const onZoomChange = vi.fn();
  const groups = options?.groups ?? [data120];
  const selectedIds = new Set(groups.flatMap((g) => g.group.series.map((s) => s.id)));
  const xRange = options?.xRange ?? ([0, DURATION_S] as [number, number]);
  let playheadTime = options?.initialPlayhead ?? 40;
  const playheadListeners = new Set<(time: number) => void>();
  const setPlayheadTime = (next: number) => {
    playheadTime = next;
    for (const listener of playheadListeners) listener(next);
  };

  function Wrapper() {
    const [zoom, setZoom] = useState<TimeRange | null>(null);
    return (
      <I18nProvider forcedLanguage="en">
        <FeatureChart
          groups={groups}
          selectedIds={selectedIds}
          highlightedIds={null}
          styleOf={styleOf}
          xRange={xRange}
          {...(options?.controlled
            ? {
                zoomRange: options.rejectControlledZoom ? null : zoom,
                onZoomRangeChange: (next) => {
                  onZoomChange(next);
                  if (!options.rejectControlledZoom) setZoom(next);
                },
              }
            : { onZoomRangeChange: onZoomChange })}
          frameAt={(time) => Math.round(time * FPS)}
          getPlayheadTime={() => playheadTime}
          subscribePlayheadTime={(listener) => {
            playheadListeners.add(listener);
            return () => playheadListeners.delete(listener);
          }}
          onSeekTime={onSeekTime}
          resolvedTheme="light"
        />
      </I18nProvider>
    );
  }

  await act(async () => {
    root.render(<Wrapper />);
  });
  await waitFor(() => host.querySelector('.u-over') !== null);

  const unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return {
    host,
    over: () => host.querySelector<HTMLElement>('.u-over')!,
    chart: () => host.querySelector<HTMLElement>('[data-testid="feature-chart"]')!,
    onSeekTime,
    onZoomChange,
    setPlayheadTime,
    unmount,
  };
}

/** Count pixels in a canvas sub-region whose blue channel strongly dominates red (the #2563eb line). */
function countBlueCurvePixels(
  canvas: HTMLCanvasElement,
  overRect: DOMRect,
  canvasRect: DOMRect,
  yFractionStart: number,
  yFractionEnd: number,
): number {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width === 0 || canvas.height === 0) return 0;
  const scaleX = canvas.width / Math.max(1, canvasRect.width);
  const scaleY = canvas.height / Math.max(1, canvasRect.height);
  const x0 = Math.max(
    0,
    Math.floor((overRect.left - canvasRect.left + overRect.width * 0.2) * scaleX),
  );
  const x1 = Math.min(
    canvas.width,
    Math.ceil((overRect.left - canvasRect.left + overRect.width * 0.8) * scaleX),
  );
  const y0 = Math.max(
    0,
    Math.floor((overRect.top - canvasRect.top + overRect.height * yFractionStart) * scaleY),
  );
  const y1 = Math.min(
    canvas.height,
    Math.ceil((overRect.top - canvasRect.top + overRect.height * yFractionEnd) * scaleY),
  );
  if (x1 <= x0 || y1 <= y0) return 0;
  const { data } = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const a = data[i + 3]!;
    if (a > 80 && b > 160 && b - r > 70 && b - g > 40) count++;
  }
  return count;
}

describe('browser: chart X-axis zoom and pan', () => {
  it('drag-selects an X-axis region to zoom without seeking, shows live selection band, and resets on double-click', async () => {
    const { host, over, chart, onSeekTime, unmount } = await mountFeatureChart({
      controlled: true,
    });
    try {
      expect(chart().dataset.zoomed).toBe('false');
      expect(readXRange(host)).toEqual([0, 120]);

      // Start dragging from 25% (30s) to 37.5% (45s): check live selection overlay mid-drag.
      const rect = over().getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const startX = rect.left + rect.width * 0.25;
      const endX = rect.left + rect.width * 0.375;

      await act(async () => {
        over().dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: startX, clientY: y }),
        );
        window.dispatchEvent(
          new MouseEvent('mousemove', { bubbles: true, button: 0, clientX: endX, clientY: y }),
        );
      });

      const selection = host.querySelector<HTMLElement>('[data-chart-zoom-selection]')!;
      const label = host.querySelector<HTMLElement>('[data-chart-zoom-selection-label]')!;
      const tooltip = host.querySelector<HTMLElement>('[role="tooltip"]')!;
      expect(selection.hidden).toBe(false);
      expect(label.hidden).toBe(false);
      expect(label.textContent).toContain('30.0–45.0s');
      expect(tooltip.hidden).toBe(true);

      // Complete drag (plus browser-emitted click): must zoom and must NOT seek.
      await act(async () => {
        window.dispatchEvent(
          new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: endX, clientY: y }),
        );
        over().dispatchEvent(
          new MouseEvent('click', { bubbles: true, button: 0, clientX: endX, clientY: y }),
        );
      });

      expect(selection.hidden).toBe(true);
      expect(chart().dataset.zoomed).toBe('true');
      const [zMin, zMax] = readXRange(host);
      expect(zMin).toBeCloseTo(30, 0);
      expect(zMax).toBeCloseTo(45, 0);
      expect(onSeekTime).not.toHaveBeenCalled();

      // Hovering the center of the zoomed plot reads ~37.5s from full-resolution samples.
      const centerX = rect.left + rect.width * 0.5;
      over().dispatchEvent(
        new MouseEvent('mouseenter', { bubbles: true, clientX: centerX, clientY: y }),
      );
      over().dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true, clientX: centerX, clientY: y }),
      );
      expect(tooltip.hidden).toBe(false);
      expect(tooltip.textContent).toContain('37.5');

      // Double-click restores full 0..120s view.
      await act(async () => {
        over().dispatchEvent(
          new MouseEvent('dblclick', { bubbles: true, clientX: centerX, clientY: y }),
        );
      });
      expect(chart().dataset.zoomed).toBe('false');
      expect(readXRange(host)).toEqual([0, 120]);
    } finally {
      await unmount();
    }
  });

  it('supports right-to-left drag, Escape cancellation, out-of-bounds release, and preserves click-to-seek', async () => {
    const { host, over, chart, onSeekTime, unmount } = await mountFeatureChart();
    try {
      const rect = over().getBoundingClientRect();
      const y = rect.top + rect.height / 2;

      // Tiny 3px jitter click seeks without zooming.
      await act(async () => {
        const cx = rect.left + rect.width * 0.5;
        over().dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: cx, clientY: y }),
        );
        window.dispatchEvent(
          new MouseEvent('mousemove', { bubbles: true, button: 0, clientX: cx + 3, clientY: y }),
        );
        window.dispatchEvent(
          new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: cx + 3, clientY: y }),
        );
        over().dispatchEvent(
          new MouseEvent('click', { bubbles: true, button: 0, clientX: cx + 3, clientY: y }),
        );
      });
      expect(chart().dataset.zoomed).toBe('false');
      expect(onSeekTime).toHaveBeenCalledTimes(1);
      expect(onSeekTime.mock.calls[0]![0]).toBeCloseTo(60, 0);

      // Escape cancels an active drag selection without zooming.
      await act(async () => {
        over().dispatchEvent(
          new MouseEvent('mousedown', {
            bubbles: true,
            button: 0,
            clientX: rect.left + rect.width * 0.2,
            clientY: y,
          }),
        );
        window.dispatchEvent(
          new MouseEvent('mousemove', {
            bubbles: true,
            button: 0,
            clientX: rect.left + rect.width * 0.4,
            clientY: y,
          }),
        );
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      });
      expect(chart().dataset.zoomed).toBe('false');
      expect(host.querySelector<HTMLElement>('[data-chart-zoom-selection]')!.hidden).toBe(true);

      // Right-to-left drag from 60% to 40% zooms into ~[48, 72].
      await act(async () => {
        dragAcross(over(), 0.6, 0.4);
      });
      expect(chart().dataset.zoomed).toBe('true');
      const [min1, max1] = readXRange(host);
      expect(min1).toBeCloseTo(48, 0);
      expect(max1).toBeCloseTo(72, 0);

      // Reset, then drag from 80% past the right edge (released outside plot).
      await act(async () => {
        over().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      });
      await act(async () => {
        dragAcross(over(), 0.8, 1.2, { releaseOutside: true });
      });
      const [min2, max2] = readXRange(host);
      expect(min2).toBeCloseTo(96, 0);
      expect(max2).toBeCloseTo(120, 1);

      // Subsequent real click after an out-of-bounds release MUST NOT be swallowed.
      await new Promise((resolve) => setTimeout(resolve, 20));
      onSeekTime.mockClear();
      await act(async () => {
        const cx = rect.left + rect.width * 0.5;
        over().dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: cx, clientY: y }),
        );
        window.dispatchEvent(
          new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: cx, clientY: y }),
        );
        over().dispatchEvent(
          new MouseEvent('click', { bubbles: true, button: 0, clientX: cx, clientY: y }),
        );
      });
      expect(onSeekTime).toHaveBeenCalledTimes(1);
      expect(onSeekTime.mock.calls[0]![0]).toBeCloseTo(108, 0);
    } finally {
      await unmount();
    }
  });

  it('supports Shift+drag panning, Ctrl+wheel zoom, horizontal wheel pan, and never hijacks plain vertical wheel', async () => {
    const { host, over, chart, unmount } = await mountFeatureChart({ controlled: true });
    try {
      const rect = over().getBoundingClientRect();
      const y = rect.top + rect.height / 2;

      // Plain vertical wheel must NOT call preventDefault (preserves outer page scroll).
      const plainWheel = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 120,
        clientX: rect.left + rect.width * 0.5,
        clientY: y,
      });
      over().dispatchEvent(plainWheel);
      expect(plainWheel.defaultPrevented).toBe(false);
      expect(chart().dataset.zoomed).toBe('false');

      // Ctrl + wheel zooms in anchored around the pointer (at 25% = 30s).
      const ctrlWheelIn = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: -350,
        clientX: rect.left + rect.width * 0.25,
        clientY: y,
      });
      await act(async () => {
        over().dispatchEvent(ctrlWheelIn);
      });
      expect(ctrlWheelIn.defaultPrevented).toBe(true);
      expect(chart().dataset.zoomed).toBe('true');
      const [zMin, zMax] = readXRange(host);
      expect(zMax - zMin).toBeLessThan(80);
      // Anchor at 30s remains at ~25% of the zoomed window.
      expect((30 - zMin) / (zMax - zMin)).toBeCloseTo(0.25, 1);

      // Shift + drag right pulls earlier data into view (pans left in time).
      const beforeSpan = zMax - zMin;
      await act(async () => {
        dragAcross(over(), 0.3, 0.5, { shiftKey: true });
      });
      const [pMin, pMax] = readXRange(host);
      expect(pMin).toBeLessThan(zMin);
      expect(pMax - pMin).toBeCloseTo(beforeSpan, 2);

      // Horizontal wheel pans right in time while zoomed.
      const hWheel = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaX: 120,
        deltaY: 0,
        clientX: rect.left + rect.width * 0.5,
        clientY: y,
      });
      await act(async () => {
        over().dispatchEvent(hWheel);
      });
      expect(hWheel.defaultPrevented).toBe(true);
      const [hMin, hMax] = readXRange(host);
      expect(hMin).toBeGreaterThan(pMin);
      expect(hMax - hMin).toBeCloseTo(beforeSpan, 2);
    } finally {
      await unmount();
    }
  });

  it('handles zooming between adjacent samples and over NaN gaps without crashing', async () => {
    const sparse: ChartGroupData = {
      group: group120,
      x: Float64Array.from([0, 1, 2, 3]),
      values: () => Float64Array.from([1, NaN, NaN, 2]),
    };
    const { host, over, chart, unmount } = await mountFeatureChart({
      groups: [sparse],
      xRange: [0, 3],
    });
    try {
      await act(async () => {
        dragAcross(over(), 0.4, 0.6);
      });
      expect(chart().dataset.zoomed).toBe('true');
      expect(host.querySelector('canvas')).not.toBeNull();
      await act(async () => {
        over().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      });
      expect(chart().dataset.zoomed).toBe('false');
    } finally {
      await unmount();
    }
  });

  it('integrates ChartPanel toolbar Zoom In / Zoom Out / Reset buttons with drag-zoom inside LeRobotViewer', async () => {
    const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    const host = document.createElement('div');
    host.style.cssText = 'width:1100px;height:760px';
    document.body.append(host);
    const root = createRoot(host);
    try {
      root.render(
        <LeRobotViewer
          dataSource={new FetchDataSource('/tests/fixtures/static/frame-coded-v3')}
          language="en"
          showPlaybackBar={false}
        />,
      );

      const chart = () => host.querySelector<HTMLElement>('[data-testid="feature-chart"]');
      await waitFor(
        () =>
          chart()?.getAttribute('aria-busy') === 'false' &&
          (chart()?.querySelector<HTMLElement>('.u-over')?.getBoundingClientRect().width ?? 0) >
            100,
        30_000,
      );

      const zoomInBtn = () =>
        host.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
      const zoomOutBtn = () =>
        host.querySelector<HTMLButtonElement>('button[aria-label="Zoom out"]')!;
      const resetBtn = () => host.querySelector<HTMLButtonElement>('button[aria-label="Reset"]');
      const rangeBadge = () => host.querySelector<HTMLElement>('[data-testid="chart-zoom-range"]');

      expect(zoomInBtn().disabled).toBe(false);
      expect(zoomOutBtn().disabled).toBe(true);
      expect(resetBtn()).toBeNull();
      expect(rangeBadge()).toBeNull();

      // Click Zoom In: range narrows, badge and Reset appear, Zoom Out enables.
      const [fullMin, fullMax] = readXRange(host);
      zoomInBtn().click();
      await waitFor(() => chart()?.dataset.zoomed === 'true');
      const [inMin, inMax] = readXRange(host);
      expect(inMax - inMin).toBeCloseTo((fullMax - fullMin) / 2, 2);
      expect(zoomOutBtn().disabled).toBe(false);
      expect(resetBtn()).not.toBeNull();
      expect(rangeBadge()?.textContent).toContain('s');

      // Click Reset: returns to full timeline.
      resetBtn()!.click();
      await waitFor(() => chart()?.dataset.zoomed === 'false');
      expect(readXRange(host)).toEqual([fullMin, fullMax]);
      expect(resetBtn()).toBeNull();
      expect(zoomOutBtn().disabled).toBe(true);

      // Drag on the chart inside LeRobotViewer: toolbar updates to reflect zoomed state.
      const over = chart()!.querySelector<HTMLElement>('.u-over')!;
      dragAcross(over, 0.2, 0.6);
      await waitFor(() => chart()?.dataset.zoomed === 'true');
      expect(resetBtn()).not.toBeNull();
      expect(rangeBadge()).not.toBeNull();

      // Double-click chart: resets both chart and toolbar state.
      over.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await waitFor(() => chart()?.dataset.zoomed === 'false');
      expect(resetBtn()).toBeNull();
    } finally {
      root.unmount();
      host.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  }, 60_000);

  it('rescales the Y-axis on canvas when zooming past a spike and updates playhead visibility cleanly', async () => {
    const { host, over, setPlayheadTime, unmount } = await mountFeatureChart({
      controlled: true,
      initialPlayhead: 40,
    });
    try {
      const canvas = host.querySelector<HTMLCanvasElement>('canvas')!;
      const overRect = over().getBoundingClientRect();
      const canvasRect = canvas.getBoundingClientRect();

      // Full 0..120s view has a y=500 spike at 2..3s, so the ±0.5 sine in the middle stays near the bottom.
      const topBefore = countBlueCurvePixels(canvas, overRect, canvasRect, 0.05, 0.45);
      expect(topBefore).toBe(0);

      // Zoom into [30, 45] where y ∈ [-0.5, 0.95]: Y rescales so the sine wave fills the top half too
      // without destroying/recreating the canvas element.
      await act(async () => {
        dragAcross(over(), 0.25, 0.375);
      });
      const canvasAfter = host.querySelector<HTMLCanvasElement>('canvas')!;
      expect(canvasAfter).toBe(canvas);
      const topAfter = countBlueCurvePixels(
        canvasAfter,
        over().getBoundingClientRect(),
        canvasAfter.getBoundingClientRect(),
        0.05,
        0.45,
      );
      const bottomAfter = countBlueCurvePixels(
        canvasAfter,
        over().getBoundingClientRect(),
        canvasAfter.getBoundingClientRect(),
        0.55,
        0.95,
      );
      expect(topAfter).toBeGreaterThan(20);
      expect(bottomAfter).toBeGreaterThan(20);

      // Playhead at 40s is visible inside [30, 45]; advancing outside hides it; reset shows it again.
      const playhead = () => host.querySelector<HTMLElement>('[data-chart-playhead]')!;
      expect(playhead().style.visibility).toBe('visible');
      setPlayheadTime(80);
      expect(playhead().style.visibility).toBe('hidden');

      await act(async () => {
        over().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      });
      expect(playhead().style.visibility).toBe('visible');
    } finally {
      await unmount();
    }
  });

  it('keeps controlled canvas synced when parent rejects zoom, ignores detail>1 double-click seeks, handles blur/right-button/drag-back/wheel overflow', async () => {
    // 1) Controlled rejection must never mutate the uPlot canvas out of sync with props.
    const rejected = await mountFeatureChart({ controlled: true, rejectControlledZoom: true });
    try {
      const rect = rejected.over().getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      await act(async () => {
        dragAcross(rejected.over(), 0.25, 0.375);
      });
      expect(rejected.onZoomChange).toHaveBeenCalledTimes(1);
      expect(rejected.chart().dataset.zoomed).toBe('false');
      expect(readXRange(rejected.host)).toEqual([0, 120]);
      // Hovering center of canvas must still read ~60s (NOT 37.5s).
      const centerX = rect.left + rect.width * 0.5;
      rejected
        .over()
        .dispatchEvent(
          new MouseEvent('mouseenter', { bubbles: true, clientX: centerX, clientY: y }),
        );
      rejected
        .over()
        .dispatchEvent(
          new MouseEvent('mousemove', { bubbles: true, clientX: centerX, clientY: y }),
        );
      expect(rejected.host.querySelector<HTMLElement>('[role="tooltip"]')!.textContent).toContain(
        '60.00',
      );
    } finally {
      await rejected.unmount();
    }

    // 2) Double-click sequence (detail 1, detail 2, dblclick), blur, wrong button, drag-back, and wheel overflow.
    const { host, over, chart, onSeekTime, unmount } = await mountFeatureChart({
      controlled: true,
    });
    try {
      const rect = over().getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const startX = rect.left + rect.width * 0.25;
      const farX = rect.left + rect.width * 0.45;
      const backX = startX + 2;

      // Drag out >6px then drag back <6px: live selection hides, release neither zooms nor seeks.
      await act(async () => {
        over().dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: startX, clientY: y }),
        );
        window.dispatchEvent(
          new MouseEvent('mousemove', { bubbles: true, button: 0, clientX: farX, clientY: y }),
        );
      });
      expect(host.querySelector<HTMLElement>('[data-chart-zoom-selection]')!.hidden).toBe(false);
      await act(async () => {
        window.dispatchEvent(
          new MouseEvent('mousemove', { bubbles: true, button: 0, clientX: backX, clientY: y }),
        );
      });
      expect(host.querySelector<HTMLElement>('[data-chart-zoom-selection]')!.hidden).toBe(true);
      await act(async () => {
        window.dispatchEvent(
          new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: backX, clientY: y }),
        );
        over().dispatchEvent(
          new MouseEvent('click', { bubbles: true, button: 0, clientX: backX, clientY: y }),
        );
      });
      expect(chart().dataset.zoomed).toBe('false');
      expect(onSeekTime).not.toHaveBeenCalled();

      // Right-button mouseup during left-drag must not prematurely finish left-drag; blur cancels cleanly.
      await act(async () => {
        over().dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: startX, clientY: y }),
        );
        window.dispatchEvent(
          new MouseEvent('mousemove', { bubbles: true, button: 0, clientX: farX, clientY: y }),
        );
        window.dispatchEvent(
          new MouseEvent('mouseup', { bubbles: true, button: 2, clientX: farX, clientY: y }),
        );
      });
      expect(host.querySelector<HTMLElement>('[data-chart-zoom-selection]')!.hidden).toBe(false);
      expect(chart().dataset.zoomed).toBe('false');
      await act(async () => {
        window.dispatchEvent(new Event('blur'));
      });
      expect(host.querySelector<HTMLElement>('[data-chart-zoom-selection]')!.hidden).toBe(true);
      expect(document.body.style.userSelect).toBe('');
      await act(async () => {
        window.dispatchEvent(
          new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: farX, clientY: y }),
        );
      });
      expect(chart().dataset.zoomed).toBe('false');
      // After window blur cancelled a drag, hover tooltip must still work immediately (uPlot not stuck dragging).
      const hoverAfterBlurX = rect.left + rect.width * 0.5;
      over().dispatchEvent(
        new MouseEvent('mouseenter', { bubbles: true, clientX: hoverAfterBlurX, clientY: y }),
      );
      over().dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true, clientX: hoverAfterBlurX, clientY: y }),
      );
      expect(host.querySelector<HTMLElement>('[role="tooltip"]')!.hidden).toBe(false);

      // Zoom in, then fire a real double-click sequence: detail=2 click must NOT double-seek.
      await act(async () => {
        dragAcross(over(), 0.25, 0.5);
      });
      expect(chart().dataset.zoomed).toBe('true');
      await new Promise((resolve) => setTimeout(resolve, 20));
      onSeekTime.mockClear();

      const midX = rect.left + rect.width * 0.5;
      await act(async () => {
        over().dispatchEvent(
          new MouseEvent('mousedown', {
            bubbles: true,
            button: 0,
            detail: 1,
            clientX: midX,
            clientY: y,
          }),
        );
        window.dispatchEvent(
          new MouseEvent('mouseup', {
            bubbles: true,
            button: 0,
            detail: 1,
            clientX: midX,
            clientY: y,
          }),
        );
        over().dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            button: 0,
            detail: 1,
            clientX: midX,
            clientY: y,
          }),
        );
        over().dispatchEvent(
          new MouseEvent('mousedown', {
            bubbles: true,
            button: 0,
            detail: 2,
            clientX: midX,
            clientY: y,
          }),
        );
        window.dispatchEvent(
          new MouseEvent('mouseup', {
            bubbles: true,
            button: 0,
            detail: 2,
            clientX: midX,
            clientY: y,
          }),
        );
        over().dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            button: 0,
            detail: 2,
            clientX: midX,
            clientY: y,
          }),
        );
        over().dispatchEvent(
          new MouseEvent('dblclick', {
            bubbles: true,
            button: 0,
            detail: 2,
            clientX: midX,
            clientY: y,
          }),
        );
      });
      expect(onSeekTime).toHaveBeenCalledTimes(1);
      expect(chart().dataset.zoomed).toBe('false');

      // Huge Ctrl+wheel deltaY must cleanly zoom back out to full range (no Infinity overflow).
      await act(async () => {
        dragAcross(over(), 0.25, 0.5);
      });
      expect(chart().dataset.zoomed).toBe('true');
      await act(async () => {
        over().dispatchEvent(
          new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
            deltaY: 500_000,
            clientX: midX,
            clientY: y,
          }),
        );
      });
      expect(chart().dataset.zoomed).toBe('false');
    } finally {
      await unmount();
    }
  });

  it('disables Zoom In when no series are selected, fits narrow toolbar without overflow, and guards SplitJointMiniPlot click-vs-drag', async () => {
    const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    const host = document.createElement('div');
    host.style.cssText = 'width:1100px;height:760px';
    document.body.append(host);
    const root = createRoot(host);
    const timeChanges: number[] = [];
    try {
      root.render(
        <LeRobotViewer
          dataSource={new FetchDataSource('/tests/fixtures/static/frame-coded-v3')}
          language="en"
          showPlaybackBar={false}
          onSelectionChange={(selection) => {
            timeChanges.push(selection.timeS);
          }}
        />,
      );

      const chart = () => host.querySelector<HTMLElement>('[data-testid="feature-chart"]');
      await waitFor(
        () =>
          chart()?.getAttribute('aria-busy') === 'false' &&
          (chart()?.querySelector<HTMLElement>('.u-over')?.getBoundingClientRect().width ?? 0) >
            100,
        30_000,
        'chart-ready',
      );

      const zoomInBtn = () =>
        host.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
      const resetBtn = () => host.querySelector<HTMLButtonElement>('button[aria-label="Reset"]');
      const rangeBadge = () => host.querySelector<HTMLElement>('[data-testid="chart-zoom-range"]');

      // Resizing desktop Dockview while zoomed preserves zoom and keeps toolbar within panel bounds.
      zoomInBtn().click();
      await waitFor(() => resetBtn() !== null, 5_000, 'zoom-in-reset-btn');
      host.style.width = '920px';
      await new Promise((resolve) => setTimeout(resolve, 100));
      const panelRect = chart()!.parentElement!.parentElement!.getBoundingClientRect();
      expect(resetBtn()).not.toBeNull();
      expect(resetBtn()!.getBoundingClientRect().right).toBeLessThanOrEqual(panelRect.right + 1);
      expect(rangeBadge()!.getBoundingClientRect().right).toBeLessThanOrEqual(panelRect.right + 1);
      host.style.width = '1100px';
      resetBtn()!.click();
      await waitFor(() => resetBtn() === null, 5_000, 'reset-zoom');

      // Open SplitChartsSheet and exercise SplitJointMiniPlot click-vs-drag guard + dblclick reset.
      const splitBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('Split'),
      );
      expect(splitBtn).toBeDefined();
      splitBtn!.click();
      await waitFor(
        () => {
          const rect = document
            .querySelector('[role="dialog"] .chart-uplot .u-over')
            ?.getBoundingClientRect();
          return Boolean(rect && rect.width > 80 && rect.right <= window.innerWidth);
        },
        5_000,
        'split-dialog-open',
      );
      await new Promise((resolve) => setTimeout(resolve, 350));
      const miniOver = document.querySelector<HTMLElement>('[role="dialog"] .chart-uplot .u-over')!;
      const miniRect = miniOver.getBoundingClientRect();
      const my = miniRect.top + miniRect.height / 2;

      // Single click at 80% seeks to a later time.
      timeChanges.length = 0;
      const click80X = miniRect.left + miniRect.width * 0.8;
      miniOver.dispatchEvent(
        new MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: click80X,
          clientY: my,
        }),
      );
      miniOver.dispatchEvent(
        new MouseEvent('mouseup', {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: click80X,
          clientY: my,
        }),
      );
      miniOver.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: click80X,
          clientY: my,
        }),
      );
      await waitFor(
        () => timeChanges.length > 0 && timeChanges[timeChanges.length - 1]! > 0,
        5_000,
        'mini-click-seek',
      );
      const timeAfterClick = timeChanges[timeChanges.length - 1]!;

      // Wait past SelectionBridge's 250ms throttle, then drag across SplitJointMiniPlot (20% -> 50%): must NOT seek.
      await new Promise((resolve) => setTimeout(resolve, 300));
      timeChanges.length = 0;
      dragAcross(miniOver, 0.2, 0.5);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(timeChanges).toEqual([]);

      // Drag out >6px and back <6px: must NOT seek.
      const sx = miniRect.left + miniRect.width * 0.1;
      miniOver.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: sx, clientY: my }),
      );
      window.dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true, button: 0, clientX: sx + 40, clientY: my }),
      );
      window.dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true, button: 0, clientX: sx + 2, clientY: my }),
      );
      miniOver.dispatchEvent(
        new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: sx + 2, clientY: my }),
      );
      miniOver.dispatchEvent(
        new MouseEvent('click', { bubbles: true, button: 0, clientX: sx + 2, clientY: my }),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(timeChanges).toEqual([]);

      // Release outside plot then reset via dblclick and perform a real click at 10%: click must NOT be swallowed.
      dragAcross(miniOver, 0.5, 1.2, { releaseOutside: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      miniOver.dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: sx,
          clientY: my,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      miniOver.dispatchEvent(
        new MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: sx,
          clientY: my,
        }),
      );
      miniOver.dispatchEvent(
        new MouseEvent('mouseup', {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: sx,
          clientY: my,
        }),
      );
      miniOver.dispatchEvent(
        new MouseEvent('click', { bubbles: true, button: 0, detail: 1, clientX: sx, clientY: my }),
      );
      await waitFor(
        () => timeChanges.length > 0 && timeChanges[timeChanges.length - 1]! < timeAfterClick,
        5_000,
        'mini-click-after-outside-release',
      );

      // Close split sheet, then clear all series via filter menu: Zoom In must disable.
      await userEvent.keyboard('{Escape}');
      await waitFor(() => document.querySelector('[role="dialog"]') === null, 5_000, 'close-split');
      const filterTrigger = chart()!.parentElement!.parentElement!.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="menu"]',
      );
      expect(filterTrigger).not.toBeNull();
      await userEvent.click(filterTrigger!);
      await waitFor(
        () => document.querySelector<HTMLButtonElement>('button[aria-label="Select All"]') !== null,
        5_000,
        'filter-menu-open',
      );
      await userEvent.click(
        document.querySelector<HTMLButtonElement>('button[aria-label="Select All"]')!,
      );
      await waitFor(() => zoomInBtn().disabled === true, 5_000, 'zoom-in-disabled');
    } finally {
      root.unmount();
      host.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  }, 60_000);
});
