import React, { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  frameAtFraction,
  frameRangeStyle,
  frameToInTime,
  frameToOutTime,
  type Segment,
} from '@/core';
import { cn } from '@/ui';
import { REVIEW_TEXT, shownReviewDisplay, TRACK_LOOK } from './reviewDisplay';

type Range = { startFrame: number; endFrame: number };

function frameFromClientX(clientX: number, track: HTMLElement, totalFrames: number): number {
  const rect = track.getBoundingClientRect();
  if (rect.width <= 0 || totalFrames <= 0) return 0;
  return frameAtFraction((clientX - rect.left) / rect.width, totalFrames);
}

export interface SegmentTrackProps {
  segments: Segment[];
  totalFrames: number;
  fps?: number;
  selectedId: string | null;
  editable: boolean;
  /** False hides per-segment review state on the track (excluded still shows). @defaultValue true */
  segmentReview?: boolean;
  onSelect: (id: string) => void;
  /** Called once when an edge drag ends (one change per gesture). */
  onCommitRange: (id: string, range: Range) => void;
}

/**
 * The segment band above the subtask lane: one block per segment on the same
 * x-scale as the progress bar. Edge handles resize while dragging and commit
 * a single change on release.
 */
export const SegmentTrack: React.FC<SegmentTrackProps> = ({
  segments,
  totalFrames,
  fps = 30,
  selectedId,
  editable,
  segmentReview = true,
  onSelect,
  onCommitRange,
}) => {
  const { t } = useTranslation();
  const trackRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<{ id: string; range: Range } | null>(null);
  const draftRef = useRef<{ id: string; range: Range } | null>(null);

  const startDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>, index: number, edge: 'start' | 'end') => {
      if (!editable || !trackRef.current || totalFrames <= 1) return;
      event.preventDefault();
      event.stopPropagation();
      const segment = segments[index];
      const previous = segments[index - 1];
      const next = segments[index + 1];
      const minStart = previous ? previous.endFrame + 1 : 0;
      const maxEnd = next ? next.startFrame - 1 : totalFrames - 1;
      const initial = { id: segment.id, range: { ...segment } };
      draftRef.current = initial;
      setDraft(initial);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const move = (moveEvent: PointerEvent) => {
        const frame = frameFromClientX(moveEvent.clientX, trackRef.current!, totalFrames);
        // The gesture stays between the neighbours; the commit is still validated.
        const range =
          edge === 'start'
            ? {
                startFrame: Math.max(minStart, Math.min(frame, segment.endFrame)),
                endFrame: segment.endFrame,
              }
            : {
                startFrame: segment.startFrame,
                endFrame: Math.min(maxEnd, Math.max(frame, segment.startFrame)),
              };
        draftRef.current = { id: segment.id, range };
        setDraft(draftRef.current);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        const final = draftRef.current;
        draftRef.current = null;
        setDraft(null);
        if (
          final &&
          (final.range.startFrame !== segment.startFrame ||
            final.range.endFrame !== segment.endFrame)
        ) {
          onCommitRange(final.id, final.range);
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    },
    [editable, onCommitRange, segments, totalFrames],
  );

  if (totalFrames <= 1 || segments.length === 0) return null;

  return (
    <div
      ref={trackRef}
      className="relative h-6 w-full rounded-md bg-muted/50 ring-1 ring-inset ring-border/50"
      role="list"
      aria-label={t('segments.track')}
      data-focus-group=""
      data-testid="lerobot-segment-track"
    >
      {segments.map((segment, index) => {
        const range = draft?.id === segment.id ? draft.range : segment;
        const position = frameRangeStyle(range.startFrame, range.endFrame, totalFrames);
        const selected = segment.id === selectedId;
        const display = shownReviewDisplay(segment, segmentReview);
        const label = t('segments.trackSegment', { n: index + 1 });
        const reviewText = display ? t(REVIEW_TEXT[display]) : null;
        const timeRange = `${frameToInTime(range.startFrame, fps)}–${frameToOutTime(range.endFrame, fps)}`;
        const taskLabel = segment.task ?? segment.taskHint ?? null;
        const tooltipParts = [label, timeRange, taskLabel, reviewText].filter(Boolean);
        return (
          <div
            key={segment.id}
            role="listitem"
            className="group absolute inset-y-0.5"
            style={position}
          >
            <button
              type="button"
              className={cn(
                'flex h-full w-full min-w-1 items-center gap-1 overflow-hidden rounded-sm border text-left text-[10px] leading-4 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                editable && !segment.readOnly ? 'px-2.5' : 'px-1.5',
                display
                  ? TRACK_LOOK[display]
                  : selected
                    ? 'border-primary bg-primary/25 text-foreground'
                    : 'border-primary/40 bg-primary/15 text-foreground hover:bg-primary/20',
                selected && 'ring-2 ring-primary shadow-xs',
                segment.status?.severity === 'fail' && 'border-destructive',
              )}
              aria-label={reviewText ? `${label}, ${reviewText}` : label}
              aria-pressed={selected}
              data-focus-item=""
              data-review={display ?? undefined}
              title={tooltipParts.join(' · ')}
              onClick={(event) => {
                event.stopPropagation();
                onSelect(segment.id);
              }}
            >
              <span className="pointer-events-none shrink-0 font-mono font-semibold tabular-nums">
                #{index + 1}
              </span>
              {taskLabel ? (
                <span className="pointer-events-none truncate text-[10px] font-normal opacity-80">
                  {taskLabel}
                </span>
              ) : null}
            </button>
            {editable && !segment.readOnly ? (
              <>
                <span
                  role="presentation"
                  data-testid={`segment-handle-start-${index + 1}`}
                  className={cn(
                    'absolute inset-y-0 left-0 z-10 flex w-2 cursor-ew-resize items-center justify-center rounded-l-sm transition-opacity',
                    selected
                      ? 'bg-primary/80 opacity-100'
                      : 'bg-foreground/40 opacity-0 group-hover:opacity-100 hover:bg-primary/80',
                  )}
                  onPointerDown={(event) => startDrag(event, index, 'start')}
                >
                  <span className="h-2.5 w-0.5 rounded-full bg-background/90" />
                </span>
                <span
                  role="presentation"
                  data-testid={`segment-handle-end-${index + 1}`}
                  className={cn(
                    'absolute inset-y-0 right-0 z-10 flex w-2 cursor-ew-resize items-center justify-center rounded-r-sm transition-opacity',
                    selected
                      ? 'bg-primary/80 opacity-100'
                      : 'bg-foreground/40 opacity-0 group-hover:opacity-100 hover:bg-primary/80',
                  )}
                  onPointerDown={(event) => startDrag(event, index, 'end')}
                >
                  <span className="h-2.5 w-0.5 rounded-full bg-background/90" />
                </span>
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};
