import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import './uplot-theme.css';
import { computeTooltipPlacement, type TooltipPlacementState } from '@/core';
import { getAxisColors, getCssVarHsl, getLerobotRoot } from '../../../lib/chartTheme';
import {
  decimateMinMax,
  nearestSampleIndex,
  visibleSampleRange,
  type ChartGroup,
  type ChartGroupSeries,
} from './chartGroupsModel';
import { ChartPlotPlaceholder } from './ChartGroupsPlaceholder';
import type { ChartSeriesStyle } from './chartPanelModel';
import {
  clampZoomRange,
  formatAxisTimeTick,
  formatSelectionSpan,
  formatTooltipTime,
  panZoomRange,
  zoomRangeAroundAnchor,
  type TimeRange,
} from './chartZoomModel';

/** One chart group with its samples (x in seconds from the episode start, ascending). */
export interface ChartGroupData {
  group: ChartGroup;
  x: Float64Array;
  /** Values of one series, aligned with `x`. */
  values: (seriesId: string) => Float64Array | undefined;
  /** Optional warning about the group (for example a missing column). */
  warning?: string | null;
  /** The group's columns are still being read: its series are drawn when they arrive. */
  pending?: boolean;
}

export interface FeatureChartProps {
  groups: ChartGroupData[];
  selectedIds: ReadonlySet<string>;
  /** Series to emphasise (hovered in the filter menu); the others fade. `null`: none. */
  highlightedIds: ReadonlySet<string> | null;
  styleOf: (group: ChartGroup, series: ChartGroupSeries) => ChartSeriesStyle;
  /** Shared full-episode x domain, seconds. */
  xRange: [number, number];
  /** Active zoomed x window, seconds. Omit for uncontrolled zoom; `null` shows full `xRange`. */
  zoomRange?: [number, number] | null;
  /** Called when the user zooms, pans, or resets zoom on the plot. */
  onZoomRangeChange?: (range: [number, number] | null) => void;
  /** Frame index shown at a time, for the tooltip header. */
  frameAt: (time: number) => number;
  /** Current playhead time (seconds) and its subscription. */
  getPlayheadTime: () => number;
  subscribePlayheadTime: (listener: (time: number) => void) => () => void;
  onSeekTime: (time: number) => void;
  resolvedTheme: 'light' | 'dark';
}

/** Smallest plot (axes included). */
const PLOT_MIN_HEIGHT_PX = 64;
/** Horizontal drag distance before left-drag becomes an X-axis zoom selection (keeps clicks crisp). */
const DRAG_SELECT_THRESHOLD_PX = 6;
/** Horizontal drag distance before Shift/middle-drag starts panning. */
const PAN_THRESHOLD_PX = 3;
/** Rows in the hover tooltip: the series nearest the pointer; the rest are counted. */
const TOOLTIP_MAX_ROWS = 12;
/** Opacity of the series that are not hovered in the filter menu. */
const FADED_ALPHA = 0.15;
/** Tooltip width: at most this, at least the smaller value, preferably at least 180 px. */
const TOOLTIP_MAX_WIDTH_PX = 320;
const TOOLTIP_MIN_WIDTH_PX = 140;
const TOOLTIP_PREFERRED_MIN_WIDTH_PX = 180;

/** Longest series name shown whole in the tooltip; longer ones keep their start and end. */
const TOOLTIP_LABEL_MAX_CHARS = 22;

/** `text` cut in the middle to at most `max` characters (start and end kept). */
function middleEllipsis(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = Math.ceil((max - 1) * 0.6);
  const head = max - 1 - tail;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

function formatValue(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1000) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(2);
  return value.toFixed(3);
}

interface DrawnSeries {
  group: ChartGroup;
  series: ChartGroupSeries;
  x: Float64Array;
  values: Float64Array;
  style: ChartSeriesStyle;
}

/** Plain array for uPlot: a gap (NaN, ±Infinity) becomes `null`, which uPlot draws as a gap. */
function withGaps(values: Float64Array): (number | null)[] {
  return Array.from(values, (v) => (Number.isFinite(v) ? v : null));
}

/**
 * Aligned uPlot data for series that may have different sample times (feature
 * columns on the frame times, auxiliary series on their own clocks). Each
 * sample-time table is cut to the visible window and min/max-decimated to the
 * plot width (the drawn envelope equals drawing every sample), then the tables
 * are joined on x. Join-introduced holes are `undefined`, which uPlot connects
 * across; real gaps stay `null`.
 */
function buildPlotData(
  drawn: DrawnSeries[],
  xRange: [number, number],
  width: number,
): uPlot.AlignedData {
  const tables = new Map<Float64Array, number[]>();
  drawn.forEach((item, index) => {
    const list = tables.get(item.x) ?? [];
    list.push(index);
    tables.set(item.x, list);
  });
  const columns = new Array<(number | null | undefined)[]>(drawn.length);
  const built: { x: Float64Array; ys: (number | null)[][]; order: number[] }[] = [];
  for (const [x, order] of tables) {
    const [from, to] = visibleSampleRange(x, xRange[0], xRange[1]);
    const decimated = decimateMinMax(
      x.subarray(from, to),
      order.map((index) => drawn[index]!.values.subarray(from, to)),
      Math.max(1, width),
    );
    built.push({ x: decimated.x, ys: decimated.ys.map(withGaps), order });
  }
  if (built.length === 0) return [[]];
  if (built.length === 1) {
    const [only] = built;
    only!.order.forEach((index, i) => (columns[index] = only!.ys[i]!));
    return [Array.from(only!.x), ...columns] as uPlot.AlignedData;
  }
  const joined = uPlot.join(
    built.map((table) => [Array.from(table.x), ...table.ys] as uPlot.AlignedData),
    built.map((table) => [0, ...table.ys.map(() => 1 as const)]),
  );
  let next = 1;
  for (const table of built) {
    for (const index of table.order) columns[index] = joined[next++] as (number | null)[];
  }
  return [joined[0], ...columns] as uPlot.AlignedData;
}

/**
 * The episode's numeric series in one chart, on the episode's time axis: every
 * feature dimension and auxiliary series selected in the panel's filter menu.
 * No legend; hovering shows the values under the pointer, a click seeks,
 * dragging horizontally zooms into an X-axis time window, double-clicking resets
 * to the full episode, Shift/middle-drag pans while zoomed, Ctrl/Cmd+wheel zooms
 * around the pointer, and the playhead is an overlay moved per frame without
 * repainting the chart.
 */
export function FeatureChart({
  groups,
  selectedIds,
  highlightedIds,
  styleOf,
  xRange,
  zoomRange,
  onZoomRangeChange,
  frameAt,
  getPlayheadTime,
  subscribePlayheadTime,
  onSeekTime,
  resolvedTheme,
}: FeatureChartProps) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement>(null);
  const plotHostRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const seekRef = useRef(onSeekTime);
  seekRef.current = onSeekTime;
  const getPlayheadRef = useRef(getPlayheadTime);
  getPlayheadRef.current = getPlayheadTime;
  const frameAtRef = useRef(frameAt);
  frameAtRef.current = frameAt;
  const highlightRef = useRef(highlightedIds);
  highlightRef.current = highlightedIds;
  /** Re-applies `highlightRef` to the current plot; set while a plot exists. */
  const redrawHighlightRef = useRef<(() => void) | null>(null);
  /** Re-decimates and rescales the current plot to `visibleRangeRef` without destroying it. */
  const syncPlotRangeRef = useRef<(() => void) | null>(null);
  /** Repositions the playhead line on the current plot; set while a plot exists. */
  const placePlayheadRef = useRef<(() => void) | null>(null);

  const [xMin, xMax] = xRange;
  const fullRange = useMemo<TimeRange>(() => [xMin, xMax], [xMin, xMax]);
  const isControlled = zoomRange !== undefined;
  const isControlledRef = useRef(isControlled);
  isControlledRef.current = isControlled;
  const [internalZoomState, setInternalZoomState] = useState<{
    xMin: number;
    xMax: number;
    range: TimeRange | null;
  }>({ xMin, xMax, range: null });
  const onZoomRangeChangeRef = useRef(onZoomRangeChange);
  onZoomRangeChangeRef.current = onZoomRangeChange;

  const internalZoomRange =
    internalZoomState.xMin === xMin && internalZoomState.xMax === xMax
      ? internalZoomState.range
      : null;
  const rawZoomRange = isControlled ? zoomRange : internalZoomRange;
  const clampedZoomRange = useMemo<TimeRange | null>(
    () => (rawZoomRange ? clampZoomRange(rawZoomRange, fullRange) : null),
    [rawZoomRange, fullRange],
  );
  const visibleXRange = clampedZoomRange ?? fullRange;
  const [visibleMin, visibleMax] = visibleXRange;

  const fullRangeRef = useRef<TimeRange>(fullRange);
  fullRangeRef.current = fullRange;
  const clampedZoomRef = useRef<TimeRange | null>(clampedZoomRange);
  clampedZoomRef.current = clampedZoomRange;
  const visibleRangeRef = useRef<TimeRange>(visibleXRange);
  visibleRangeRef.current = visibleXRange;

  const pending = groups.some((data) => data.pending);
  const anyDrawable = groups.some((data) => !data.pending);

  const drawn = useMemo<DrawnSeries[]>(() => {
    const out: DrawnSeries[] = [];
    for (const data of groups) {
      if (data.pending) continue;
      for (const series of data.group.series) {
        if (!selectedIds.has(series.id)) continue;
        const values = data.values(series.id) ?? new Float64Array(data.x.length).fill(NaN);
        out.push({
          group: data.group,
          series,
          x: data.x,
          values,
          style: styleOf(data.group, series),
        });
      }
    }
    return out;
  }, [groups, selectedIds, styleOf]);

  const warnings = useMemo(
    () =>
      groups
        .filter((data) => data.warning)
        .map((data) => `${data.group.title}: ${data.warning}`)
        .join(' · '),
    [groups],
  );

  useEffect(() => {
    const host = plotHostRef.current;
    if (!host || drawn.length === 0) return;
    const root = getLerobotRoot();
    const { axisStroke, gridStroke, tickStroke } = getAxisColors(root);
    const playheadColor = getCssVarHsl(root, '--destructive', '#ef4444');
    const secondShort = t('units.second.short');

    const placePlayhead = (u: uPlot) => {
      let line = u.over.querySelector<HTMLDivElement>('[data-chart-playhead]');
      if (!line) {
        line = document.createElement('div');
        line.dataset.chartPlayhead = '';
        line.setAttribute('aria-hidden', 'true');
        line.style.cssText =
          'position:absolute;top:0;bottom:0;left:0;width:0;pointer-events:none;will-change:transform;';
        line.style.borderLeft = `2px dashed ${playheadColor}`;
        u.over.appendChild(line);
      }
      const x = u.valToPos(getPlayheadRef.current(), 'x');
      if (!Number.isFinite(x) || x < 0 || x > u.over.clientWidth) {
        line.style.visibility = 'hidden';
      } else {
        line.style.visibility = 'visible';
        line.style.transform = `translateX(${x - 1}px)`;
      }
    };

    // Emphasis: series hovered in the filter menu (the others fade) and the
    // line nearest the pointer (drawn thicker). Hovering only entries that are
    // not drawn fades nothing.
    let focusedIndex = -1;
    const applyHighlight = (u: uPlot) => {
      const hovered = highlightRef.current;
      const highlighted =
        hovered && drawn.some((item) => hovered.has(item.series.id)) ? hovered : null;
      drawn.forEach((item, i) => {
        const series = u.series[i + 1];
        if (!series) return;
        const on = !highlighted || highlighted.has(item.series.id);
        series.alpha = on ? 1 : FADED_ALPHA;
        series.width = (highlighted && on) || i === focusedIndex ? 2 : 1.25;
      });
    };
    const setFocused = (u: uPlot, index: number) => {
      if (index === focusedIndex) return;
      focusedIndex = index;
      applyHighlight(u);
      u.redraw(false);
    };

    // Hover tooltip: the time, the frame, and the values of the series nearest
    // the pointer, read from the full-resolution samples (not the decimated ones).
    // It stays inside the chart: as wide as the wider side of the pointer
    // allows, and with as many rows as the chart's height allows.
    let placement: TooltipPlacementState | null = null;
    let lastCursor: { x: number; y: number } | null = null;
    let dragActive = false;
    const hideTooltip = () => {
      const tip = tooltipRef.current;
      if (tip) tip.hidden = true;
      lastCursor = null;
    };
    const showTooltip = (u: uPlot) => {
      if (dragActive) {
        return hideTooltip();
      }
      const tip = tooltipRef.current;
      const container = hostRef.current;
      const left = u.cursor.left ?? -1;
      const top = u.cursor.top ?? -1;
      if (!tip || !container || left < 0 || top < 0) {
        setFocused(u, -1);
        return hideTooltip();
      }
      const overRect = u.over.getBoundingClientRect();
      const hostRect = container.getBoundingClientRect();
      const cursorX = overRect.left - hostRect.left + left;
      const cursorY = overRect.top - hostRect.top + top;

      const time = u.posToVal(left, 'x');
      const rows = drawn.map((item, index) => {
        const sample = nearestSampleIndex(item.x, time);
        const value = sample >= 0 ? item.values[sample]! : NaN;
        const y = Number.isFinite(value) ? u.valToPos(value, 'y') : Infinity;
        return { item, index, value, distance: Math.abs(y - top) };
      });
      const byDistance = rows
        .slice()
        .sort((a, b) => a.distance - b.distance)
        .slice(0, TOOLTIP_MAX_ROWS);
      const focused = byDistance[0]?.distance !== Infinity ? byDistance[0] : undefined;
      setFocused(u, focused?.index ?? -1);

      const gap = 12;
      const maxWidth = Math.min(
        TOOLTIP_MAX_WIDTH_PX,
        Math.max(TOOLTIP_MIN_WIDTH_PX, Math.max(cursorX, hostRect.width - cursorX) - gap - 4),
      );
      tip.style.maxWidth = `${maxWidth}px`;
      tip.style.minWidth = `${Math.min(TOOLTIP_PREFERRED_MIN_WIDTH_PX, maxWidth)}px`;

      const render = (count: number) => {
        const shown = byDistance.slice(0, count);
        // Top to bottom as drawn: highest value first, gaps last.
        const sortValue = (v: number) => (Number.isFinite(v) ? v : -Infinity);
        shown.sort((a, b) => {
          const av = sortValue(a.value);
          const bv = sortValue(b.value);
          return av === bv ? 0 : av < bv ? 1 : -1;
        });
        tip.replaceChildren();
        const header = document.createElement('div');
        header.className = 'flex items-center justify-between gap-3 px-2 pt-1 pb-0.5 font-mono';
        const timeEl = document.createElement('span');
        const visibleSpan = visibleRangeRef.current[1] - visibleRangeRef.current[0];
        timeEl.textContent = formatTooltipTime(time, visibleSpan, secondShort);
        const frameEl = document.createElement('span');
        frameEl.className = 'text-muted-foreground';
        frameEl.textContent = `${t('units.frame')} ${frameAtRef.current(time)}`;
        header.append(timeEl, frameEl);
        const list = document.createElement('div');
        list.className = 'flex flex-col px-1 pb-1';
        for (const row of shown) {
          const line = document.createElement('div');
          line.className =
            'flex items-center justify-between gap-3 rounded-sm px-1 leading-[18px]' +
            (row === focused ? ' bg-muted font-semibold' : '');
          line.dataset.series = row.item.series.id;
          const name = document.createElement('span');
          name.className = 'flex min-w-0 items-center gap-1.5';
          const swatch = document.createElement('span');
          swatch.setAttribute('aria-hidden', 'true');
          swatch.style.cssText = `display:inline-block;width:12px;height:0;flex:none;border-top:2px ${row.item.style.dash ? 'dashed' : 'solid'} ${row.item.style.color};`;
          // The name keeps its room (short names never truncate; long ones
          // keep their start and end, where names like *_rad / *_dist differ);
          // the feature title takes what is left.
          const label = document.createElement('span');
          label.className = 'shrink-0';
          label.textContent = middleEllipsis(row.item.series.label, TOOLTIP_LABEL_MAX_CHARS);
          const feature = document.createElement('span');
          feature.className = 'min-w-0 flex-1 truncate font-normal text-muted-foreground';
          feature.textContent = row.item.group.title;
          name.append(swatch, label, feature);
          const value = document.createElement('span');
          value.className = 'shrink-0 font-mono tabular-nums';
          value.textContent = formatValue(row.value);
          line.append(name, value);
          list.append(line);
        }
        tip.append(header, list);
        if (rows.length > shown.length) {
          const more = document.createElement('div');
          more.className = 'px-2 pb-1 text-[10px] leading-3 text-muted-foreground';
          more.dataset.tooltipMore = '';
          more.textContent = t('chart.tooltip.moreSeries', { count: rows.length - shown.length });
          tip.append(more);
        }
        return list;
      };
      tip.hidden = false;
      const list = render(byDistance.length);
      // Fewer rows when the chart is short: measured, then rendered once more.
      const available = hostRect.height - 8;
      if (tip.offsetHeight > available && byDistance.length > 1) {
        const rowHeight = Math.max(1, list.firstElementChild?.getBoundingClientRect().height ?? 18);
        const others = tip.offsetHeight - byDistance.length * rowHeight;
        // Rendering fewer rows adds the "+ N more" line: leave room for it.
        const moreLine = rows.length > byDistance.length ? 0 : 14;
        const fit = Math.floor((available - others - moreLine) / rowHeight);
        render(Math.max(1, Math.min(byDistance.length - 1, fit)));
        // A very short chart: drop the count, then the header, keeping one row.
        for (const optional of [tip.querySelector('[data-tooltip-more]'), tip.firstElementChild]) {
          if (tip.offsetHeight <= available || !optional || tip.childElementCount <= 1) break;
          optional.remove();
        }
      }

      placement = computeTooltipPlacement({
        cursorX,
        cursorY,
        tooltipW: tip.offsetWidth,
        tooltipH: tip.offsetHeight,
        containerW: hostRect.width,
        containerH: hostRect.height,
        edgePadding: 4,
        cursorGapX: gap,
        cursorGapY: gap,
        cursorDx: lastCursor ? cursorX - lastCursor.x : 0,
        cursorDy: lastCursor ? cursorY - lastCursor.y : 0,
        previousPlacement: placement?.placement ?? null,
        switchTolerancePx: 10,
        keepPreviousOnStable: true,
      });
      lastCursor = { x: cursorX, y: cursorY };
      tip.style.transform = `translate(${placement.left}px, ${placement.top}px)`;
    };

    const width = Math.max(50, host.clientWidth);
    const height = Math.max(PLOT_MIN_HEIGHT_PX, host.clientHeight);
    let lastAppliedRange: TimeRange = [visibleRangeRef.current[0], visibleRangeRef.current[1]];
    const plot = new uPlot(
      {
        width,
        height,
        legend: { show: false },
        // Drag-zoom, pan, and double-click reset are handled explicitly below so we
        // can re-decimate at full resolution, show a live range pill, and keep
        // clicks crisp. Disable uPlot's own mousedown/mouseup/dblclick bindings so
        // uPlot never enters a stuck internal drag state on window blur or fires
        // redundant autoScaleX() redraws, and disable capture-phase click suppression
        // so small <6px jitter clicks still reach our click-to-seek handler.
        cursor: {
          y: false,
          points: { show: false },
          drag: { x: false, y: false, click: () => {} },
          bind: {
            mousedown: () => null,
            mouseup: () => null,
            dblclick: () => null,
          },
        },
        padding: [8, 12, 2, 4],
        scales: {
          x: {
            time: false,
            range: () => [visibleRangeRef.current[0], visibleRangeRef.current[1]],
          },
        },
        axes: [
          {
            stroke: axisStroke,
            grid: { stroke: gridStroke, width: 1 },
            ticks: { stroke: tickStroke, width: 1 },
            size: 22,
            values: (_u, ticks) => ticks.map((tick) => formatAxisTimeTick(tick, secondShort)),
            font: '10px ui-sans-serif, system-ui, sans-serif',
          },
          {
            stroke: axisStroke,
            grid: { stroke: gridStroke, width: 1 },
            ticks: { stroke: tickStroke, width: 1 },
            size: 48,
            font: '10px ui-sans-serif, system-ui, sans-serif',
          },
        ],
        series: [
          {},
          ...drawn.map((item) => ({
            label: `${item.group.title} ${item.series.label}`,
            stroke: item.style.color,
            dash: item.style.dash,
            width: 1.25,
            points: { show: false },
            spanGaps: false,
          })),
        ],
        hooks: {
          draw: [(u) => placePlayhead(u)],
          setCursor: [(u) => showTooltip(u)],
        },
      },
      buildPlotData(drawn, lastAppliedRange, width),
      host,
    );
    applyHighlight(plot);
    plot.redraw(false);
    redrawHighlightRef.current = () => {
      applyHighlight(plot);
      plot.redraw(false);
    };

    const syncPlotToVisibleRange = () => {
      const nextRange = visibleRangeRef.current;
      if (lastAppliedRange[0] === nextRange[0] && lastAppliedRange[1] === nextRange[1]) return;
      lastAppliedRange = [nextRange[0], nextRange[1]];
      const nextWidth = Math.max(50, host.clientWidth);
      plot.batch(() => {
        plot.setData(buildPlotData(drawn, nextRange, nextWidth), true);
        plot.setScale('x', { min: nextRange[0], max: nextRange[1] });
      });
      applyHighlight(plot);
      placePlayhead(plot);
    };
    syncPlotRangeRef.current = syncPlotToVisibleRange;
    placePlayheadRef.current = () => placePlayhead(plot);

    const commitZoom = (next: TimeRange | null, options?: { force?: boolean }) => {
      const normalized = next ? clampZoomRange(next, fullRangeRef.current) : null;
      const prev = clampedZoomRef.current;
      const same =
        prev === normalized ||
        (prev !== null &&
          normalized !== null &&
          Math.abs(prev[0] - normalized[0]) < 1e-12 &&
          Math.abs(prev[1] - normalized[1]) < 1e-12);
      if (same && !options?.force) return;
      if (!isControlledRef.current) {
        const [domainMin, domainMax] = fullRangeRef.current;
        setInternalZoomState({ xMin: domainMin, xMax: domainMax, range: normalized });
      }
      onZoomRangeChangeRef.current?.(normalized);
    };

    // Selection overlay elements live inside `plot.over` and are destroyed with the plot.
    const selectionEl = document.createElement('div');
    selectionEl.className = 'chart-zoom-selection pointer-events-none absolute inset-y-0 left-0';
    selectionEl.dataset.chartZoomSelection = '';
    selectionEl.setAttribute('aria-hidden', 'true');
    selectionEl.hidden = true;
    const selectionLabelEl = document.createElement('div');
    selectionLabelEl.className =
      'pointer-events-none absolute top-1 left-0 whitespace-nowrap rounded border border-border bg-background/95 px-1.5 py-0.5 font-mono text-[10px] leading-tight text-foreground shadow-sm tabular-nums';
    selectionLabelEl.dataset.chartZoomSelectionLabel = '';
    selectionLabelEl.setAttribute('aria-hidden', 'true');
    selectionLabelEl.hidden = true;
    plot.over.append(selectionEl, selectionLabelEl);

    const hideSelectionOverlay = () => {
      selectionEl.hidden = true;
      selectionLabelEl.hidden = true;
    };

    let suppressClick = false;
    let suppressClickTimer: number | null = null;
    const armSuppressClick = () => {
      suppressClick = true;
      if (suppressClickTimer !== null) window.clearTimeout(suppressClickTimer);
      suppressClickTimer = window.setTimeout(() => {
        suppressClick = false;
        suppressClickTimer = null;
      }, 0);
    };

    type DragState =
      | {
          mode: 'select';
          button: 0;
          startLeft: number;
          currentLeft: number;
          active: boolean;
        }
      | {
          mode: 'pan';
          button: 0 | 1;
          startClientX: number;
          initialRange: TimeRange;
          initialZoomRange: TimeRange | null;
          active: boolean;
        };

    let dragState: DragState | null = null;
    let savedBodyUserSelect: string | null = null;
    const clampOverX = (clientX: number, rect: DOMRect) =>
      Math.max(0, Math.min(rect.width, clientX - rect.left));

    const lockBodyUserSelect = () => {
      if (savedBodyUserSelect !== null) return;
      savedBodyUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';
      window.getSelection()?.removeAllRanges();
    };

    const restoreBodyUserSelect = () => {
      if (savedBodyUserSelect === null) return;
      document.body.style.userSelect = savedBodyUserSelect;
      savedBodyUserSelect = null;
    };

    const finishDragCleanup = () => {
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
      window.removeEventListener('keydown', onWindowKeyDown);
      window.removeEventListener('blur', onWindowBlur);
      delete plot.over.dataset.panning;
      restoreBodyUserSelect();
      hideSelectionOverlay();
      dragActive = false;
      dragState = null;
    };

    const onWindowMouseMove = (event: MouseEvent) => {
      if (!dragState) return;
      const rect = plot.over.getBoundingClientRect();
      if (rect.width <= 0) return;

      if (dragState.mode === 'select') {
        const currentLeft = clampOverX(event.clientX, rect);
        dragState.currentLeft = currentLeft;
        const delta = Math.abs(currentLeft - dragState.startLeft);
        if (!dragState.active && delta >= DRAG_SELECT_THRESHOLD_PX) {
          dragState.active = true;
          dragActive = true;
          lockBodyUserSelect();
          hideTooltip();
        }
        if (!dragState.active) return;
        event.preventDefault();

        const selLeft = Math.min(dragState.startLeft, currentLeft);
        const selWidth = Math.abs(currentLeft - dragState.startLeft);
        if (selWidth < DRAG_SELECT_THRESHOLD_PX) {
          hideSelectionOverlay();
          return;
        }
        selectionEl.style.transform = `translateX(${selLeft}px)`;
        selectionEl.style.width = `${selWidth}px`;
        selectionEl.hidden = false;

        const t0 = plot.posToVal(selLeft, 'x');
        const t1 = plot.posToVal(selLeft + selWidth, 'x');
        if (rect.height >= 36 && Number.isFinite(t0) && Number.isFinite(t1)) {
          selectionLabelEl.textContent = formatSelectionSpan([t0, t1], secondShort);
          selectionLabelEl.hidden = false;
          const labelW = selectionLabelEl.offsetWidth || 80;
          const center = selLeft + selWidth / 2 - labelW / 2;
          const clampedLabelLeft = Math.max(
            4,
            Math.min(Math.max(4, rect.width - labelW - 4), center),
          );
          selectionLabelEl.style.transform = `translateX(${clampedLabelLeft}px)`;
        } else {
          selectionLabelEl.hidden = true;
        }
        return;
      }

      // Pan mode
      const dxPx = event.clientX - dragState.startClientX;
      if (!dragState.active && Math.abs(dxPx) >= PAN_THRESHOLD_PX) {
        dragState.active = true;
        dragActive = true;
        lockBodyUserSelect();
        hideTooltip();
        plot.over.dataset.panning = 'true';
      }
      if (!dragState.active) return;
      event.preventDefault();
      const span = dragState.initialRange[1] - dragState.initialRange[0];
      const deltaTime = -(dxPx / Math.max(1, rect.width)) * span;
      commitZoom(panZoomRange(dragState.initialRange, fullRangeRef.current, deltaTime));
    };

    const onWindowMouseUp = (event: MouseEvent) => {
      const current = dragState;
      if (!current || event.button !== current.button) return;
      const rect = plot.over.getBoundingClientRect();
      const finalLeft =
        current.mode === 'select' && rect.width > 0
          ? clampOverX(event.clientX, rect)
          : current.mode === 'select'
            ? current.currentLeft
            : 0;
      const wasActive = current.active;
      finishDragCleanup();

      if (current.mode === 'select' && wasActive) {
        armSuppressClick();
        const selLeft = Math.min(current.startLeft, finalLeft);
        const selWidth = Math.abs(finalLeft - current.startLeft);
        if (selWidth >= DRAG_SELECT_THRESHOLD_PX) {
          const t0 = plot.posToVal(selLeft, 'x');
          const t1 = plot.posToVal(selLeft + selWidth, 'x');
          if (Number.isFinite(t0) && Number.isFinite(t1)) {
            commitZoom(clampZoomRange([t0, t1], fullRangeRef.current));
          }
        }
      } else if (current.mode === 'pan' && wasActive) {
        armSuppressClick();
      }
    };

    const cancelActiveDrag = (restorePan: boolean) => {
      const current = dragState;
      if (!current) return;
      finishDragCleanup();
      if (current.active) armSuppressClick();
      if (restorePan && current.mode === 'pan' && current.active) {
        commitZoom(current.initialZoomRange, { force: true });
      }
    };

    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !dragState) return;
      event.preventDefault();
      cancelActiveDrag(true);
    };

    const onWindowBlur = () => {
      cancelActiveDrag(false);
    };

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 && event.button !== 1) return;
      if (dragState) finishDragCleanup();
      const rect = plot.over.getBoundingClientRect();
      if (rect.width <= 0) return;

      const isPanGesture =
        (event.button === 1 || (event.button === 0 && event.shiftKey)) &&
        clampedZoomRef.current !== null;
      if (isPanGesture) {
        if (event.button === 1) event.preventDefault();
        dragState = {
          mode: 'pan',
          button: event.button as 0 | 1,
          startClientX: event.clientX,
          initialRange: [visibleRangeRef.current[0], visibleRangeRef.current[1]],
          initialZoomRange: clampedZoomRef.current
            ? [clampedZoomRef.current[0], clampedZoomRef.current[1]]
            : null,
          active: false,
        };
      } else if (event.button === 0 && !event.shiftKey) {
        const startLeft = clampOverX(event.clientX, rect);
        dragState = {
          mode: 'select',
          button: 0,
          startLeft,
          currentLeft: startLeft,
          active: false,
        };
      } else {
        return;
      }

      window.addEventListener('mousemove', onWindowMouseMove);
      window.addEventListener('mouseup', onWindowMouseUp);
      window.addEventListener('keydown', onWindowKeyDown);
      window.addEventListener('blur', onWindowBlur);
    };

    // Position from the event itself (works for touch and without a prior hover).
    const onClick = (event: MouseEvent) => {
      if (suppressClick) {
        suppressClick = false;
        if (suppressClickTimer !== null) {
          window.clearTimeout(suppressClickTimer);
          suppressClickTimer = null;
        }
        return;
      }
      // Second click of a double-click resets zoom via `dblclick`; avoid redundant seek.
      if (event.detail > 1) return;
      const left = event.clientX - plot.over.getBoundingClientRect().left;
      if (!Number.isFinite(left) || left < 0 || left > plot.over.clientWidth) return;
      seekRef.current(plot.posToVal(left, 'x'));
    };

    const onDblClick = () => {
      if (clampedZoomRef.current !== null) {
        hideTooltip();
        commitZoom(null);
      }
    };

    const onWheel = (event: WheelEvent) => {
      const modeScale =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? 400
            : 1;
      const dx = event.deltaX * modeScale;
      const dy = event.deltaY * modeScale;

      // Ctrl/Cmd + wheel (and trackpad pinch-to-zoom) zooms X around the pointer.
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        hideTooltip();
        const rect = plot.over.getBoundingClientRect();
        if (rect.width <= 0) return;
        const cursorLeft = clampOverX(event.clientX, rect);
        const anchorTime = plot.posToVal(cursorLeft, 'x');
        const clampedExponent = Math.max(-4, Math.min(4, dy * 0.002));
        const scaleFactor = Math.exp(clampedExponent);
        commitZoom(
          zoomRangeAroundAnchor(
            visibleRangeRef.current,
            fullRangeRef.current,
            anchorTime,
            scaleFactor,
          ),
        );
        return;
      }

      // While zoomed, Shift+wheel or horizontal trackpad swipe pans the time window.
      if (clampedZoomRef.current !== null && (event.shiftKey || Math.abs(dx) > Math.abs(dy))) {
        event.preventDefault();
        hideTooltip();
        const rawDelta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
        const span = visibleRangeRef.current[1] - visibleRangeRef.current[0];
        const deltaTime = (rawDelta / Math.max(1, plot.over.clientWidth)) * span;
        commitZoom(panZoomRange(visibleRangeRef.current, fullRangeRef.current, deltaTime));
      }
    };

    plot.over.addEventListener('mousedown', onMouseDown);
    plot.over.addEventListener('click', onClick);
    plot.over.addEventListener('dblclick', onDblClick);
    plot.over.addEventListener('wheel', onWheel, { passive: false });
    plot.over.addEventListener('mouseleave', hideTooltip);

    const observer = new ResizeObserver(() => {
      const nextWidth = Math.max(50, host.clientWidth);
      const nextHeight = Math.max(PLOT_MIN_HEIGHT_PX, host.clientHeight);
      if (nextWidth !== plot.width || nextHeight !== plot.height) {
        plot.setSize({ width: nextWidth, height: nextHeight });
        plot.setData(buildPlotData(drawn, visibleRangeRef.current, nextWidth), true);
      }
    });
    observer.observe(host);

    return () => {
      finishDragCleanup();
      if (suppressClickTimer !== null) {
        window.clearTimeout(suppressClickTimer);
        suppressClickTimer = null;
      }
      observer.disconnect();
      plot.over.removeEventListener('mousedown', onMouseDown);
      plot.over.removeEventListener('click', onClick);
      plot.over.removeEventListener('dblclick', onDblClick);
      plot.over.removeEventListener('wheel', onWheel);
      plot.over.removeEventListener('mouseleave', hideTooltip);
      hideTooltip();
      redrawHighlightRef.current = null;
      syncPlotRangeRef.current = null;
      placePlayheadRef.current = null;
      plot.destroy();
    };
  }, [drawn, xMin, xMax, resolvedTheme, t]);

  useEffect(() => {
    placePlayheadRef.current?.();
    return subscribePlayheadTime(() => placePlayheadRef.current?.());
  }, [subscribePlayheadTime]);

  // Apply zoom/pan changes in-place without rebuilding the uPlot instance.
  useEffect(() => {
    syncPlotRangeRef.current?.();
  }, [visibleMin, visibleMax]);

  // Hovering the filter menu fades the other series without rebuilding the plot.
  useEffect(() => {
    redrawHighlightRef.current?.();
  }, [highlightedIds]);

  return (
    <div
      ref={hostRef}
      className="chart-uplot relative h-full w-full overflow-hidden"
      data-testid="feature-chart"
      // The drawn series, for tests and automation (the plot itself is a canvas).
      data-series={drawn.map((item) => item.series.id).join(' ')}
      data-zoomed={clampedZoomRange ? 'true' : 'false'}
      data-x-range={`${visibleMin},${visibleMax}`}
      aria-busy={pending}
    >
      {!anyDrawable ? (
        <div className="absolute inset-0 flex flex-col">
          <ChartPlotPlaceholder />
        </div>
      ) : drawn.length === 0 ? (
        <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-xs text-muted-foreground">
          {t('chart.split.emptySelection')}
        </div>
      ) : (
        <div ref={plotHostRef} className="absolute inset-0" />
      )}
      {warnings ? (
        <div
          role="status"
          className="pointer-events-none absolute top-1 right-3 z-10 max-w-[60%] truncate text-[11px] text-amber-600 dark:text-amber-400"
          title={warnings}
        >
          {warnings}
        </div>
      ) : null}
      <div
        ref={tooltipRef}
        role="tooltip"
        hidden
        className="pointer-events-none absolute top-0 left-0 z-20 overflow-hidden rounded-md border bg-background/95 text-[11px] text-foreground shadow-lg backdrop-blur"
      />
    </div>
  );
}
