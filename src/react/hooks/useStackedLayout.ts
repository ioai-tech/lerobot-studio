import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Container width (px) below which the episode sidebar stacks under the player. */
export const STACKED_LAYOUT_MAX_WIDTH_PX = 640;

export function isStackedLayoutWidth(width: number): boolean {
  return Number.isFinite(width) && width > 0 && width < STACKED_LAYOUT_MAX_WIDTH_PX;
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * True while the observed container is narrower than 640px. Measured in a
 * layout effect so the first paint already uses the right layout, then kept in
 * sync with a ResizeObserver (disconnected on unmount).
 */
export function useStackedLayout(ref: RefObject<HTMLElement | null>): boolean {
  return useNarrowerThan(ref, STACKED_LAYOUT_MAX_WIDTH_PX);
}

/** Container width (px) below which segment editing is replaced by one line asking for room. */
export const EDITING_MIN_WIDTH_PX = 768;

/**
 * True while the observed container is narrower than `px` (and measured).
 * First measured in a layout effect, then kept in sync with a ResizeObserver.
 */
export function useNarrowerThan(ref: RefObject<HTMLElement | null>, px: number): boolean {
  const [narrow, setNarrow] = useState(false);
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;
  useIsomorphicLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = (width: number) => {
      const next = Number.isFinite(width) && width > 0 && width < px;
      if (narrowRef.current !== next) {
        narrowRef.current = next;
        setNarrow(next);
      }
    };
    update(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, px]);
  return narrow;
}

/**
 * The observed element's content box (0 × 0 until measured), kept in sync with
 * a ResizeObserver. `enabled: false` observes nothing (no re-render on resize).
 */
export function useElementSize(
  ref: RefObject<HTMLElement | null>,
  enabled = true,
): {
  width: number;
  height: number;
} {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  useIsomorphicLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const update = (width: number, height: number) => {
      const w = Math.round(width);
      const h = Math.round(height);
      if (sizeRef.current.width !== w || sizeRef.current.height !== h) {
        const next = { width: w, height: h };
        sizeRef.current = next;
        setSize(next);
      }
    };
    update(el.clientWidth, el.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => update(el.clientWidth, el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, enabled]);
  return size;
}
