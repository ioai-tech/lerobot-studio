/**
 * Pure X-axis zoom, pan, and time-label helpers for the chart panel.
 */

export type TimeRange = [number, number];

/** Minimum zoom window floor in seconds (covers 200 Hz telemetry down to ~2 samples). */
const MIN_ZOOM_SPAN_SECONDS = 0.01;
/** Relative minimum span fraction for very long episodes. */
const MIN_ZOOM_SPAN_RATIO = 1e-4;
/** Maximum fraction of full span that the minimum floor is allowed to occupy. */
const MAX_MIN_SPAN_FRACTION = 0.05;
/** Tolerance for treating a range as covering the full episode domain. */
const FULL_RANGE_EPSILON_RATIO = 1e-4;

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isValidRange(range: TimeRange): boolean {
  return Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[1] > range[0];
}

/** Smallest zoomable span (seconds) for the given episode domain. */
export function minZoomSpan(fullRange: TimeRange): number {
  if (!isValidRange(fullRange)) return 0;
  const fullSpan = fullRange[1] - fullRange[0];
  return Math.min(
    fullSpan * MAX_MIN_SPAN_FRACTION,
    Math.max(fullSpan * MIN_ZOOM_SPAN_RATIO, MIN_ZOOM_SPAN_SECONDS),
  );
}

/**
 * Normalize and clamp a candidate zoom window to `fullRange`.
 * Returns `null` when the window covers (or exceeds) the full episode domain
 * or when `fullRange` is degenerate.
 */
export function clampZoomRange(range: TimeRange, fullRange: TimeRange): TimeRange | null {
  if (!isValidRange(fullRange)) return null;
  const [rawA, rawB] = range;
  if (!Number.isFinite(rawA) || !Number.isFinite(rawB)) return null;

  const [fullMin, fullMax] = fullRange;
  const fullSpan = fullMax - fullMin;
  let start = clampNumber(Math.min(rawA, rawB), fullMin, fullMax);
  let end = clampNumber(Math.max(rawA, rawB), fullMin, fullMax);

  const minSpan = minZoomSpan(fullRange);
  if (end - start < minSpan) {
    const mid = (start + end) / 2;
    start = mid - minSpan / 2;
    end = mid + minSpan / 2;
    if (start < fullMin) {
      start = fullMin;
      end = Math.min(fullMax, fullMin + minSpan);
    } else if (end > fullMax) {
      end = fullMax;
      start = Math.max(fullMin, fullMax - minSpan);
    }
  }

  const eps = fullSpan * FULL_RANGE_EPSILON_RATIO;
  if (start <= fullMin + eps && end >= fullMax - eps) {
    return null;
  }

  return [start, end];
}

/** Whether `zoomRange` represents an active zoom narrower than `fullRange`. */
export function isZoomedRange(
  zoomRange: TimeRange | null | undefined,
  fullRange: TimeRange,
): boolean {
  if (!zoomRange) return false;
  return clampZoomRange(zoomRange, fullRange) !== null;
}

/** Whether the current visible window can zoom in further. */
export function canZoomInRange(currentRange: TimeRange, fullRange: TimeRange): boolean {
  if (!isValidRange(fullRange) || !isValidRange(currentRange)) return false;
  const minSpan = minZoomSpan(fullRange);
  return currentRange[1] - currentRange[0] > minSpan * 1.01;
}

/**
 * Scale `currentRange` by `scaleFactor` (`< 1` zooms in, `> 1` zooms out)
 * while keeping `anchorTime` at the same relative horizontal position.
 * Returns `null` when zoomed all the way back out to `fullRange`.
 */
export function zoomRangeAroundAnchor(
  currentRange: TimeRange,
  fullRange: TimeRange,
  anchorTime: number,
  scaleFactor: number,
): TimeRange | null {
  if (!isValidRange(fullRange) || !isValidRange(currentRange)) return null;
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) {
    return clampZoomRange(currentRange, fullRange);
  }

  const [fullMin, fullMax] = fullRange;
  const fullSpan = fullMax - fullMin;
  const [curStart, curEnd] = currentRange;
  const curSpan = curEnd - curStart;
  const minSpan = minZoomSpan(fullRange);

  const nextSpan = clampNumber(curSpan * scaleFactor, minSpan, fullSpan);
  if (nextSpan >= fullSpan * (1 - FULL_RANGE_EPSILON_RATIO)) {
    return null;
  }

  const safeAnchor = Number.isFinite(anchorTime)
    ? clampNumber(anchorTime, curStart, curEnd)
    : (curStart + curEnd) / 2;
  const ratio = curSpan > 0 ? clampNumber((safeAnchor - curStart) / curSpan, 0, 1) : 0.5;

  let nextStart = safeAnchor - ratio * nextSpan;
  let nextEnd = nextStart + nextSpan;
  if (nextStart < fullMin) {
    nextStart = fullMin;
    nextEnd = Math.min(fullMax, fullMin + nextSpan);
  } else if (nextEnd > fullMax) {
    nextEnd = fullMax;
    nextStart = Math.max(fullMin, fullMax - nextSpan);
  }

  return clampZoomRange([nextStart, nextEnd], fullRange);
}

/**
 * Shift `currentRange` by `deltaTime` seconds while keeping its span fixed
 * and clamping cleanly to `fullRange`.
 */
export function panZoomRange(
  currentRange: TimeRange,
  fullRange: TimeRange,
  deltaTime: number,
): TimeRange | null {
  if (!isValidRange(fullRange) || !isValidRange(currentRange)) return null;
  if (!Number.isFinite(deltaTime)) return clampZoomRange(currentRange, fullRange);

  const [fullMin, fullMax] = fullRange;
  const fullSpan = fullMax - fullMin;
  const span = Math.min(fullSpan, currentRange[1] - currentRange[0]);
  if (span >= fullSpan * (1 - FULL_RANGE_EPSILON_RATIO)) return null;

  let nextStart = currentRange[0] + deltaTime;
  let nextEnd = nextStart + span;
  if (nextStart < fullMin) {
    nextStart = fullMin;
    nextEnd = fullMin + span;
  } else if (nextEnd > fullMax) {
    nextEnd = fullMax;
    nextStart = fullMax - span;
  }

  return clampZoomRange([nextStart, nextEnd], fullRange);
}

/** Format an X-axis tick without IEEE-754 trailing float noise (e.g. 12.370000000000001). */
export function formatAxisTimeTick(tick: number, unitShort: string): string {
  if (!Number.isFinite(tick)) return '';
  const clean = Number(tick.toFixed(6)) || 0;
  return `${clean}${unitShort}`;
}

/** Format a hover tooltip timestamp with precision adapted to the visible X-axis span. */
export function formatTooltipTime(time: number, visibleSpan: number, unitShort: string): string {
  if (!Number.isFinite(time)) return `— ${unitShort}`;
  const safe = Math.abs(time) < 1e-9 ? 0 : time;
  const decimals = Number.isFinite(visibleSpan) && visibleSpan < 10 ? 3 : 2;
  return `${safe.toFixed(decimals)} ${unitShort}`;
}

/** Adaptive decimal precision for displaying a zoomed time range badge or selection pill. */
export function formatZoomRange(range: TimeRange, unitShort: string): string {
  const [rawStart, rawEnd] = range;
  const start = Math.min(rawStart, rawEnd);
  const end = Math.max(rawStart, rawEnd);
  const span = Math.abs(end - start);
  const decimals = span < 0.1 ? 3 : span < 2 ? 2 : 1;
  const fmt = (v: number) =>
    Number.isFinite(v) ? (Math.abs(v) < 1e-9 ? 0 : v).toFixed(decimals) : '—';
  return `${fmt(start)}–${fmt(end)}${unitShort}`;
}

/** Format a live drag-selection label showing start, end, and span duration. */
export function formatSelectionSpan(range: TimeRange, unitShort: string): string {
  const [rawStart, rawEnd] = range;
  const start = Math.min(rawStart, rawEnd);
  const end = Math.max(rawStart, rawEnd);
  const span = Math.abs(end - start);
  const decimals = span < 0.1 ? 3 : span < 2 ? 2 : 1;
  const fmt = (v: number) =>
    Number.isFinite(v) ? (Math.abs(v) < 1e-9 ? 0 : v).toFixed(decimals) : '—';
  return `${fmt(start)}–${fmt(end)}${unitShort} (${fmt(span)}${unitShort})`;
}
