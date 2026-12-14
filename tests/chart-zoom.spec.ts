import { describe, expect, it } from 'vitest';
import {
  canZoomInRange,
  clampZoomRange,
  formatAxisTimeTick,
  formatSelectionSpan,
  formatTooltipTime,
  formatZoomRange,
  isZoomedRange,
  minZoomSpan,
  panZoomRange,
  zoomRangeAroundAnchor,
} from '../src/react/components/panels/ChartPanel/chartZoomModel';

describe('chartZoomModel', () => {
  describe('minZoomSpan', () => {
    it('scales reasonably across long episodes, short episodes, and degenerate domains', () => {
      expect(minZoomSpan([0, 120])).toBeCloseTo(0.012, 6);
      expect(minZoomSpan([0, 10])).toBeCloseTo(0.01, 6);
      expect(minZoomSpan([0, 0.4])).toBeCloseTo(0.01, 6);
      // Very tiny domain: never exceeds 5% of full span.
      expect(minZoomSpan([0, 0.005])).toBeCloseTo(0.00025, 8);
      expect(minZoomSpan([5, 5])).toBe(0);
      expect(minZoomSpan([10, 5])).toBe(0);
      expect(minZoomSpan([NaN, 10])).toBe(0);
    });
  });

  describe('clampZoomRange', () => {
    it('normalizes reversed bounds and clamps to full episode domain', () => {
      expect(clampZoomRange([45, 30], [0, 120])).toEqual([30, 45]);
      expect(clampZoomRange([-10, 25], [0, 120])).toEqual([0, 25]);
      expect(clampZoomRange([95, 160], [0, 120])).toEqual([95, 120]);
    });

    it('returns null when covering the full domain or when inputs are invalid', () => {
      expect(clampZoomRange([0, 120], [0, 120])).toBeNull();
      expect(clampZoomRange([-5, 130], [0, 120])).toBeNull();
      expect(clampZoomRange([0.001, 119.999], [0, 120])).toBeNull();
      expect(clampZoomRange([NaN, 20], [0, 120])).toBeNull();
      expect(clampZoomRange([10, 20], [5, 5])).toBeNull();
    });

    it('expands sub-minimum slivers without crossing domain edges', () => {
      const mid = clampZoomRange([50, 50.001], [0, 120])!;
      expect(mid[1] - mid[0]).toBeCloseTo(minZoomSpan([0, 120]), 6);
      expect((mid[0] + mid[1]) / 2).toBeCloseTo(50.0005, 6);

      const leftEdge = clampZoomRange([0, 0.0001], [0, 120])!;
      expect(leftEdge[0]).toBe(0);
      expect(leftEdge[1]).toBeCloseTo(minZoomSpan([0, 120]), 6);

      const rightEdge = clampZoomRange([119.9999, 120], [0, 120])!;
      expect(rightEdge[1]).toBe(120);
      expect(rightEdge[0]).toBeCloseTo(120 - minZoomSpan([0, 120]), 6);
    });
  });

  describe('zoomRangeAroundAnchor & canZoomInRange', () => {
    it('keeps the anchor time at the same relative horizontal position', () => {
      const zoomed = zoomRangeAroundAnchor([0, 120], [0, 120], 30, 0.5)!;
      expect(zoomed[0]).toBeCloseTo(15, 6);
      expect(zoomed[1]).toBeCloseTo(75, 6);
      expect((30 - zoomed[0]) / (zoomed[1] - zoomed[0])).toBeCloseTo(0.25, 6);

      // Zooming back out 2x restores full view (null).
      expect(zoomRangeAroundAnchor(zoomed, [0, 120], 30, 2)).toBeNull();
    });

    it('preserves span when zooming out against left or right domain edges', () => {
      const fromLeft = zoomRangeAroundAnchor([0, 20], [0, 120], 2, 2)!;
      expect(fromLeft[0]).toBe(0);
      expect(fromLeft[1]).toBeCloseTo(40, 6);

      const fromRight = zoomRangeAroundAnchor([100, 120], [0, 120], 118, 2)!;
      expect(fromRight[0]).toBeCloseTo(80, 6);
      expect(fromRight[1]).toBe(120);
    });

    it('respects minimum span floor and reports canZoomInRange accurately', () => {
      const full: [number, number] = [0, 120];
      expect(canZoomInRange(full, full)).toBe(true);
      const floor = zoomRangeAroundAnchor([50, 50.02], full, 50.01, 0.01)!;
      expect(floor[1] - floor[0]).toBeCloseTo(minZoomSpan(full), 6);
      expect(canZoomInRange(floor, full)).toBe(false);
      expect(isZoomedRange(floor, full)).toBe(true);
      expect(isZoomedRange(null, full)).toBe(false);
    });
  });

  describe('panZoomRange', () => {
    it('shifts the zoomed window and clamps at edges without shrinking span', () => {
      expect(panZoomRange([20, 35], [0, 120], 10)).toEqual([30, 45]);
      expect(panZoomRange([20, 35], [0, 120], -10)).toEqual([10, 25]);
      expect(panZoomRange([20, 35], [0, 120], -50)).toEqual([0, 15]);
      expect(panZoomRange([20, 35], [0, 120], 200)).toEqual([105, 120]);
      expect(panZoomRange([0, 120], [0, 120], 10)).toBeNull();
    });
  });

  describe('time formatting helpers', () => {
    it('strips IEEE-754 float noise from axis ticks while preserving real decimals', () => {
      expect(formatAxisTimeTick(12.370000000000001, 's')).toBe('12.37s');
      expect(formatAxisTimeTick(0.30000000000000004, 's')).toBe('0.3s');
      expect(formatAxisTimeTick(0.25, 's')).toBe('0.25s');
      expect(formatAxisTimeTick(-0, 's')).toBe('0s');
      expect(formatAxisTimeTick(120, '秒')).toBe('120秒');
      expect(formatAxisTimeTick(NaN, 's')).toBe('');
    });

    it('adapts decimal precision for zoomed range and live selection labels', () => {
      expect(formatZoomRange([12.4, 24.8], 's')).toBe('12.4–24.8s');
      expect(formatZoomRange([12.4, 13.2], 's')).toBe('12.40–13.20s');
      expect(formatZoomRange([12.45, 12.5], 's')).toBe('12.450–12.500s');
      expect(formatZoomRange([24.8, 12.4], '秒')).toBe('12.4–24.8秒');
      expect(formatSelectionSpan([30, 42.5], 's')).toBe('30.0–42.5s (12.5s)');
    });

    it('formats tooltip timestamps with millisecond precision when zoomed and keeps decimals on long recordings', () => {
      expect(formatTooltipTime(45.125, 0.5, 's')).toBe('45.125 s');
      expect(formatTooltipTime(45.125, 5, 's')).toBe('45.125 s');
      expect(formatTooltipTime(45.125, 120, 's')).toBe('45.13 s');
      expect(formatTooltipTime(1005.42, 1200, 's')).toBe('1005.42 s');
      expect(formatTooltipTime(1005.426, 2, '秒')).toBe('1005.426 秒');
      expect(formatTooltipTime(-0, 10, 's')).toBe('0.00 s');
      expect(formatTooltipTime(NaN, 10, 's')).toBe('— s');
    });
  });
});
