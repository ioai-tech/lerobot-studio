import React, { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  frameAtFraction,
  frameRangeStyle,
  frameStartFraction,
  type FrameData,
  type SubtaskSegment,
  type EpisodeTrimRange,
} from '@/core';
import type { PendingSubtaskRange } from '../../contexts/useSubtaskAnnotation';
import { SubtaskRangeTrack } from './SubtaskRangeTrack';
import { formatTime } from './formatTime';

const THUMB_SIZE_PX = 14;
const A11Y_SYNC_INTERVAL_MS = 250;

function getThumbLeft(fraction: number): string {
  const clamped = Math.max(0, Math.min(1, fraction));
  return `calc(${(clamped * 100).toFixed(4)}% - ${THUMB_SIZE_PX / 2}px)`;
}

export interface PlaybackProgressSliderProps {
  trimRange?: EpisodeTrimRange;
  currentFrames: FrameData[];
  fps: number;
  totalFrames: number;
  totalTime: number;
  initialFrameIndex: number;
  isDisabled: boolean;
  setFrameIndex: (index: number) => void;
  getFrameIndex: () => number;
  subscribeFrameIndex: (callback: (frameIndex: number) => void) => () => void;
  /** Rendered above the subtask lane on the same x-scale (e.g. the segment band). */
  aboveTrack?: React.ReactNode;
  /** Rendered right above the progress track on the same x-scale (e.g. host markers). */
  besideTrack?: React.ReactNode;
  segments?: SubtaskSegment[];
  /** Owning segment bounds for clamping subtask edge drags. */
  segmentBounds?: ReadonlyArray<{ startFrame: number; endFrame: number }>;
  pendingRange?: PendingSubtaskRange | null;
  subtaskStartFrame?: number | null;
  showEmptySubtaskTrack?: boolean;
  editRanges?: boolean;
  knownLabels?: string[];
  /** When true, hide the inline timecode header above the track (rendered in the transport bar instead). */
  hideHeader?: boolean;
  onReplaceSegments?: (segments: SubtaskSegment[]) => void;
  onFillGap?: (startFrame: number, endFrame: number, clickFrame?: number) => void;
  onDeleteSegment?: (index: number) => void;
  onRenameSegment?: (index: number) => void;
}

const PlaybackProgressSliderComponent: React.FC<PlaybackProgressSliderProps> = ({
  trimRange,
  currentFrames,
  fps,
  totalFrames,
  totalTime,
  initialFrameIndex,
  isDisabled,
  setFrameIndex,
  getFrameIndex,
  subscribeFrameIndex,
  aboveTrack,
  besideTrack,
  segments = [],
  segmentBounds,
  pendingRange = null,
  subtaskStartFrame = null,
  showEmptySubtaskTrack = false,
  editRanges = false,
  knownLabels = [],
  hideHeader = false,
  onReplaceSegments,
  onFillGap,
  onDeleteSegment,
  onRenameSegment,
}) => {
  const { t } = useTranslation();
  const currentTimeRef = useRef<HTMLSpanElement>(null);
  const frameIndexRef = useRef<HTMLSpanElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const needleRef = useRef<HTMLDivElement>(null);
  const hoverLineRef = useRef<HTMLDivElement>(null);
  const hoverTipRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const lastA11ySyncTimeRef = useRef(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const getCurrentTime = useCallback(
    (frameIndex: number) => {
      if (currentFrames[frameIndex]?.timestamp !== undefined) {
        return currentFrames[frameIndex].timestamp;
      }
      return frameIndex / fps;
    },
    [currentFrames, fps],
  );

  const updateProgressVisual = useCallback((fraction: number) => {
    const clamped = Math.max(0, Math.min(1, fraction));
    if (progressRef.current) {
      progressRef.current.style.transform = `scaleX(${clamped})`;
    }
    if (thumbRef.current) {
      thumbRef.current.style.left = getThumbLeft(clamped);
    }
    if (needleRef.current) {
      needleRef.current.style.left = `${(clamped * 100).toFixed(4)}%`;
    }
  }, []);

  const updateDraggingVisual = useCallback((isDragging: boolean) => {
    if (trackRef.current) {
      trackRef.current.classList.toggle('cursor-grabbing', isDragging);
    }
    if (thumbRef.current) {
      thumbRef.current.classList.toggle('scale-110', isDragging);
      thumbRef.current.classList.toggle('shadow-md', isDragging);
    }
  }, []);

  const updateA11y = useCallback(
    (frameIndex: number) => {
      if (!trackRef.current) return;
      trackRef.current.setAttribute('aria-valuenow', String(frameIndex));
      trackRef.current.setAttribute(
        'aria-valuetext',
        t('playback.a11y.valuetext', {
          time: formatTime(getCurrentTime(frameIndex)),
          totalTime: formatTime(totalTime),
          frame: frameIndex,
          totalFrames,
        }),
      );
    },
    [getCurrentTime, t, totalFrames, totalTime],
  );

  const syncFrameDisplay = useCallback(
    (frameIndex: number, syncA11y: boolean) => {
      if (currentTimeRef.current) {
        currentTimeRef.current.textContent = formatTime(getCurrentTime(frameIndex));
      }
      if (frameIndexRef.current) {
        frameIndexRef.current.textContent = String(frameIndex);
      }

      if (totalFrames > 0) {
        updateProgressVisual(frameStartFraction(frameIndex, totalFrames));
      } else {
        updateProgressVisual(0);
      }

      if (syncA11y) {
        updateA11y(frameIndex);
        lastA11ySyncTimeRef.current = Date.now();
      }
    },
    [getCurrentTime, totalFrames, updateA11y, updateProgressVisual],
  );

  const commitFrameIndex = useCallback(
    (frameIndex: number, syncA11y = true) => {
      setFrameIndex(frameIndex);
      syncFrameDisplay(frameIndex, syncA11y);
    },
    [setFrameIndex, syncFrameDisplay],
  );

  const seekToPercent = useCallback(
    (percent: number) => {
      if (totalFrames === 0) return;
      commitFrameIndex(frameAtFraction(percent, totalFrames));
    },
    [commitFrameIndex, totalFrames],
  );

  const updatePositionFromClientX = useCallback(
    (clientX: number) => {
      if (!trackRef.current || totalFrames === 0) return;
      const rect = trackRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const percent = (clientX - rect.left) / rect.width;
      seekToPercent(percent);
    },
    [seekToPercent, totalFrames],
  );

  const handleStackPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!stackRef.current || totalFrames === 0 || isDisabled) return;
      const rect = stackRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawX = e.clientX - rect.left;
      const clamped = Math.max(0, Math.min(1, rawX / rect.width));
      const frame = frameAtFraction(clamped, totalFrames);
      const pct = `${(clamped * 100).toFixed(4)}%`;
      if (hoverLineRef.current) {
        hoverLineRef.current.style.left = pct;
        hoverLineRef.current.style.opacity = '1';
      }
      if (hoverTipRef.current) {
        hoverTipRef.current.textContent = `${formatTime(getCurrentTime(frame))} · #${frame}`;
        const half = (hoverTipRef.current.offsetWidth || 88) / 2;
        const clampedPx = Math.max(half, Math.min(rect.width - half, clamped * rect.width));
        hoverTipRef.current.style.left = `${clampedPx.toFixed(1)}px`;
        hoverTipRef.current.style.opacity = '1';
      }
    },
    [getCurrentTime, isDisabled, totalFrames],
  );

  const handleStackPointerLeave = useCallback(() => {
    if (hoverLineRef.current) hoverLineRef.current.style.opacity = '0';
    if (hoverTipRef.current) hoverTipRef.current.style.opacity = '0';
  }, []);

  const handleTrackKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isDisabled || totalFrames === 0) return;

      const current = getFrameIndex();
      let nextIndex: number | null = null;
      switch (e.key) {
        case 'ArrowLeft':
          nextIndex = Math.max(0, current - 1);
          break;
        case 'ArrowRight':
          nextIndex = Math.min(totalFrames - 1, current + 1);
          break;
        case 'Home':
          nextIndex = 0;
          break;
        case 'End':
          nextIndex = totalFrames - 1;
          break;
        case 'PageDown':
          nextIndex = Math.max(0, current - 10);
          break;
        case 'PageUp':
          nextIndex = Math.min(totalFrames - 1, current + 10);
          break;
        default:
          break;
      }

      if (nextIndex !== null) {
        e.preventDefault();
        commitFrameIndex(nextIndex);
      }
    },
    [commitFrameIndex, getFrameIndex, isDisabled, totalFrames],
  );

  const handleTrackPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!trackRef.current || isDisabled || totalFrames === 0) return;

      dragCleanupRef.current?.();
      isDraggingRef.current = true;
      updateDraggingVisual(true);
      trackRef.current.setPointerCapture(e.pointerId);

      updatePositionFromClientX(e.clientX);

      const handlePointerMove = (event: PointerEvent) => {
        if (!isDraggingRef.current) return;
        updatePositionFromClientX(event.clientX);
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerUp);
        dragCleanupRef.current = null;
      };

      const handlePointerUp = (event: PointerEvent) => {
        isDraggingRef.current = false;
        updateDraggingVisual(false);
        if (trackRef.current?.hasPointerCapture(event.pointerId)) {
          trackRef.current.releasePointerCapture(event.pointerId);
        }
        cleanup();
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerUp);
    },
    [isDisabled, totalFrames, updateDraggingVisual, updatePositionFromClientX],
  );

  useEffect(() => {
    const frameIndex = totalFrames > 0 ? Math.min(getFrameIndex(), totalFrames - 1) : 0;
    syncFrameDisplay(frameIndex, true);
  }, [getFrameIndex, syncFrameDisplay, totalFrames]);

  useEffect(() => {
    const unsubscribe = subscribeFrameIndex((frameIndex) => {
      if (isDraggingRef.current) return;
      const now = Date.now();
      const shouldSyncA11y = now - lastA11ySyncTimeRef.current >= A11Y_SYNC_INTERVAL_MS;
      syncFrameDisplay(frameIndex, shouldSyncA11y);
    });

    return unsubscribe;
  }, [subscribeFrameIndex, syncFrameDisplay]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const initialTime = useMemo(
    () => formatTime(getCurrentTime(initialFrameIndex)),
    [getCurrentTime, initialFrameIndex],
  );
  const initialA11yText = useMemo(() => {
    return t('playback.a11y.valuetext', {
      time: formatTime(getCurrentTime(initialFrameIndex)),
      totalTime: formatTime(totalTime),
      frame: initialFrameIndex,
      totalFrames,
    });
  }, [getCurrentTime, initialFrameIndex, t, totalFrames, totalTime]);

  const initialFraction = frameStartFraction(initialFrameIndex, totalFrames);
  const showSubtaskTrack =
    segments.length > 0 ||
    pendingRange != null ||
    subtaskStartFrame != null ||
    (editRanges && showEmptySubtaskTrack);

  return (
    <div className="flex flex-1 flex-col justify-center gap-1">
      {!hideHeader ? (
        <div className="flex items-end justify-between gap-4">
          <div className="flex min-w-0 items-baseline gap-1.5" title={t('playback.progress')}>
            <span
              ref={currentTimeRef}
              className="text-xs font-mono font-semibold tabular-nums whitespace-nowrap text-foreground"
              style={{ minWidth: '8ch', display: 'inline-block' }}
            >
              {initialTime}
            </span>
            <span className="text-[10px] font-mono tabular-nums text-muted-foreground">
              / {formatTime(totalTime)}
            </span>
          </div>
          <div
            className="flex min-w-[96px] items-baseline justify-end gap-1.5"
            title={t('units.frame')}
          >
            <span
              ref={frameIndexRef}
              data-testid="playback-frame"
              className="text-xs font-mono font-semibold tabular-nums whitespace-nowrap text-foreground"
              style={{ minWidth: '4ch', display: 'inline-block', textAlign: 'right' }}
            >
              {initialFrameIndex}
            </span>
            <span className="text-[10px] font-mono tabular-nums text-muted-foreground">
              / {totalFrames}
            </span>
          </div>
        </div>
      ) : null}

      {/* Unified timeline stack: every lane shares the exact same 0–100% x-axis as the scrub track. */}
      <div
        ref={stackRef}
        className="relative flex flex-col gap-1"
        onPointerMove={handleStackPointerMove}
        onPointerLeave={handleStackPointerLeave}
      >
        {aboveTrack}
        {showSubtaskTrack ? (
          <SubtaskRangeTrack
            segments={segments}
            knownLabels={knownLabels}
            totalFrames={totalFrames}
            fps={fps}
            segmentBounds={segmentBounds}
            editable={editRanges}
            subtaskStartFrame={subtaskStartFrame}
            showEmptyTrack={showEmptySubtaskTrack}
            onJump={setFrameIndex}
            pendingRange={pendingRange}
            onCommit={(next) => onReplaceSegments?.(next)}
            onFillGap={editRanges ? onFillGap : undefined}
            onDelete={editRanges ? onDeleteSegment : undefined}
            onRename={editRanges ? onRenameSegment : undefined}
          />
        ) : null}
        {besideTrack}

        {/* Continuous vertical playhead needle slicing across all timeline lanes above the scrub rail */}
        {totalFrames > 0 ? (
          <div
            ref={needleRef}
            aria-hidden
            data-testid="playback-playhead-needle"
            className="pointer-events-none absolute top-0 bottom-3 z-20 w-0.5 -translate-x-1/2 bg-primary will-change-[left]"
            style={{ left: `${(initialFraction * 100).toFixed(4)}%` }}
          >
            <span className="absolute -top-0.5 left-1/2 h-1.5 w-1.5 -translate-x-1/2 rotate-45 bg-primary" />
          </div>
        ) : null}

        {/* Hover hairline + floating scrub timecode preview */}
        <div
          ref={hoverLineRef}
          aria-hidden
          className="pointer-events-none absolute inset-y-0 z-10 w-px -translate-x-1/2 bg-foreground/30 opacity-0 transition-opacity duration-75"
        />
        <div
          ref={hoverTipRef}
          aria-hidden
          className="pointer-events-none absolute bottom-3.5 z-30 -translate-x-1/2 whitespace-nowrap rounded bg-foreground px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-background opacity-0 shadow-sm transition-opacity duration-75"
        />

        {/* Primary interactive scrub rail: lastElementChild stays playback-thumb */}
        <div
          ref={trackRef}
          className="group relative flex h-3 w-full cursor-pointer items-center touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background rounded-full"
          onPointerDown={handleTrackPointerDown}
          onKeyDown={handleTrackKeyDown}
          role="slider"
          tabIndex={isDisabled ? -1 : 0}
          aria-disabled={isDisabled}
          aria-label={t('playback.progress')}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, totalFrames - 1)}
          aria-valuenow={initialFrameIndex}
          aria-valuetext={initialA11yText}
        >
          <div className="pointer-events-none relative h-1.5 w-full overflow-hidden rounded-full bg-muted transition-all duration-100 group-hover:h-2">
            {trimRange && totalFrames > 0 ? (
              <>
                <div
                  className="absolute inset-y-0 left-0 z-10 bg-muted-foreground/55 pointer-events-none"
                  style={{ width: `${(trimRange.startFrame / totalFrames) * 100}%` }}
                />
                <div
                  className="absolute inset-y-0 right-0 z-10 bg-muted-foreground/55 pointer-events-none"
                  style={{
                    width: `${((totalFrames - trimRange.endFrame - 1) / totalFrames) * 100}%`,
                  }}
                />
              </>
            ) : null}
            {totalFrames > 1 && pendingRange ? (
              <div
                className="absolute top-0 h-full min-w-1 rounded-full pointer-events-none bg-primary/35"
                style={frameRangeStyle(pendingRange.startFrame, pendingRange.endFrame, totalFrames)}
              />
            ) : null}
            <div
              ref={progressRef}
              data-testid="playback-fill"
              className="absolute inset-y-0 left-0 rounded-full bg-primary/70 pointer-events-none"
              style={{
                width: '100%',
                transform: `scaleX(${initialFraction})`,
                transformOrigin: 'left center',
              }}
            />
          </div>
          <div
            ref={thumbRef}
            data-testid="playback-thumb"
            className="pointer-events-none absolute top-1/2 z-20 h-3.5 w-3.5 rounded-full border-2 border-primary bg-background shadow-xs transition-transform will-change-transform group-hover:scale-110"
            style={{
              left: getThumbLeft(initialFraction),
              transform: 'translateY(-50%)',
            }}
          />
        </div>
      </div>
    </div>
  );
};

export const PlaybackProgressSlider = memo(PlaybackProgressSliderComponent);
PlaybackProgressSlider.displayName = 'PlaybackProgressSlider';
