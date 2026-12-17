import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import type { SubtaskSegment } from '@/core';
import type { PendingSubtaskRange } from '../../contexts/useSubtaskAnnotation';
import {
  buildSubtaskLane,
  colorForSubtaskLabel,
  formatSubtaskFrameRange,
  formatSubtaskTime,
  frameAtFraction,
  frameRangeFractions,
  frameRangeStyle,
  frameStartFraction,
  resizeSubtaskClipEdge,
} from '@/core';
import { cn } from '@/ui';

function sameSegments(left: readonly SubtaskSegment[], right: readonly SubtaskSegment[]): boolean {
  if (left.length !== right.length) return false;
  return left.every(
    (segment, index) =>
      segment.label === right[index]?.label &&
      segment.startFrame === right[index]?.startFrame &&
      segment.endFrame === right[index]?.endFrame,
  );
}

function frameFromClientX(clientX: number, track: HTMLElement, totalFrames: number): number {
  const rect = track.getBoundingClientRect();
  if (rect.width <= 0 || totalFrames <= 0) return 0;
  return frameAtFraction((clientX - rect.left) / rect.width, totalFrames);
}

interface DragState {
  index: number;
  edge: 'start' | 'end';
}

export interface SubtaskRangeTrackProps {
  segments: SubtaskSegment[];
  knownLabels: string[];
  totalFrames: number;
  /** Frames per second for readable hover timecodes. @defaultValue 30 */
  fps?: number;
  /** Owning segment bounds used to clamp edge drags inside each subtask's segment. */
  segmentBounds?: ReadonlyArray<{ startFrame: number; endFrame: number }>;
  editable: boolean;
  /** Frame where the user started marking a subtask (`Shift+[`), before ending it. */
  subtaskStartFrame?: number | null;
  /** Render the empty track even when there are no subtasks yet (standalone pause-to-label). */
  showEmptyTrack?: boolean;
  pendingRange?: PendingSubtaskRange | null;
  onJump: (frameIndex: number) => void;
  onCommit: (segments: SubtaskSegment[]) => void;
  onFillGap?: (startFrame: number, endFrame: number, clickFrame?: number) => void;
  onDelete?: (index: number) => void;
  onRename?: (index: number) => void;
}

export const SubtaskRangeTrack: React.FC<SubtaskRangeTrackProps> = ({
  segments,
  knownLabels,
  totalFrames,
  fps = 30,
  segmentBounds,
  editable,
  subtaskStartFrame = null,
  showEmptyTrack = false,
  pendingRange = null,
  onJump,
  onCommit,
  onFillGap,
  onDelete,
  onRename,
}) => {
  const { t } = useTranslation();
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const draftRef = useRef<SubtaskSegment[] | null>(null);
  const [draft, setDraft] = useState<SubtaskSegment[] | null>(null);
  const visible = draft ?? segments;
  const lane = useMemo(() => buildSubtaskLane(visible, totalFrames), [totalFrames, visible]);

  const applyDrag = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      const drag = dragRef.current;
      if (!track || !drag) return;
      const frame = frameFromClientX(clientX, track, totalFrames);
      const current = segments[drag.index];
      const owner =
        current && segmentBounds?.length
          ? segmentBounds.find(
              (seg) => current.startFrame >= seg.startFrame && current.endFrame <= seg.endFrame,
            )
          : undefined;
      try {
        const next = resizeSubtaskClipEdge(
          segments,
          drag.index,
          drag.edge,
          frame,
          totalFrames,
          owner ? { minFrame: owner.startFrame, maxFrame: owner.endFrame } : undefined,
        );
        draftRef.current = next;
        setDraft(next);
      } catch {
        // Keep the last valid partition.
      }
    },
    [segmentBounds, segments, totalFrames],
  );

  const stopDrag = useCallback(() => {
    dragRef.current = null;
    const next = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (next && !sameSegments(segments, next)) onCommit(next);
  }, [onCommit, segments]);

  const startDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>, index: number, edge: 'start' | 'end') => {
      if (!editable || !trackRef.current || totalFrames <= 1) return;
      event.preventDefault();
      event.stopPropagation();
      dragRef.current = { index, edge };
      draftRef.current = segments;
      setDraft(segments);
      event.currentTarget.setPointerCapture(event.pointerId);
      const handleMove = (moveEvent: PointerEvent) => applyDrag(moveEvent.clientX);
      const handleUp = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUp);
        window.removeEventListener('pointercancel', handleUp);
        stopDrag();
      };
      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUp);
      window.addEventListener('pointercancel', handleUp);
    },
    [applyDrag, editable, segments, stopDrag, totalFrames],
  );

  const handleTrackClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!trackRef.current) return;
      onJump(frameFromClientX(event.clientX, trackRef.current, totalFrames));
    },
    [onJump, totalFrames],
  );

  const hasContent = visible.length > 0 || pendingRange != null || subtaskStartFrame != null;
  if (totalFrames <= 1) return null;
  if (!hasContent && !(editable && showEmptyTrack)) return null;

  return (
    <div
      ref={trackRef}
      className={cn(
        'relative flex h-4 w-full overflow-visible rounded bg-muted/50',
        editable && 'ring-1 ring-inset ring-border/60',
      )}
      role="list"
      aria-label={t('subtask.rangeTrack', 'Subtasks')}
      onClick={handleTrackClick}
    >
      {lane.map((item) => {
        const width = frameRangeFractions(item.startFrame, item.endFrame, totalFrames).width * 100;
        const isSegment = item.kind === 'segment';
        // A host hint stands in for an empty label, muted; it is never the label.
        const hint = isSegment && !item.label ? (item.labelHint ?? null) : null;
        const shown = isSegment ? item.label || hint || '' : '';
        const color = isSegment ? colorForSubtaskLabel(shown, knownLabels) : undefined;
        return (
          <div
            key={`${item.kind}-${item.startFrame}-${item.endFrame}`}
            role="listitem"
            className={cn(
              'relative h-full min-w-0 first:rounded-l last:rounded-r',
              isSegment ? 'group text-white' : 'bg-transparent transition-colors hover:bg-muted/80',
              editable && !isSegment && onFillGap && 'cursor-pointer',
            )}
            style={{
              width: `${width}%`,
              backgroundColor: isSegment ? color : undefined,
            }}
            title={
              isSegment
                ? `${shown} · ${formatSubtaskFrameRange(item.startFrame, item.endFrame, fps)}`
                : t('subtask.unlabeledGap', 'Unlabeled {{start}}–{{end}}', {
                    start: formatSubtaskTime(item.startFrame / Math.max(fps, 1)),
                    end: formatSubtaskTime((item.endFrame + 1) / Math.max(fps, 1)),
                  })
            }
            onClick={(event) => {
              if (!editable || isSegment || !onFillGap) return;
              event.preventDefault();
              event.stopPropagation();
              const clickFrame = trackRef.current
                ? frameFromClientX(event.clientX, trackRef.current, totalFrames)
                : item.startFrame;
              onFillGap(item.startFrame, item.endFrame, clickFrame);
            }}
            onDoubleClick={(event) => {
              if (!editable || !isSegment || !onRename) return;
              event.preventDefault();
              event.stopPropagation();
              onRename(item.index);
            }}
          >
            {isSegment ? (
              <span
                className={cn(
                  'pointer-events-none block truncate px-1.5 text-[10px] leading-4 font-medium',
                  hint && 'italic opacity-75',
                )}
                data-label-hint={hint ? '' : undefined}
              >
                {shown}
              </span>
            ) : null}
            {editable && isSegment && onDelete ? (
              <button
                type="button"
                title={t('common.delete', 'Delete')}
                className="absolute top-0.5 right-0.5 z-20 flex h-3 w-3 items-center justify-center rounded-sm bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100"
                onClick={(event) => {
                  event.stopPropagation();
                  onDelete(item.index);
                }}
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            ) : null}
            {editable && isSegment ? (
              <>
                <button
                  type="button"
                  aria-label={t('subtask.resizeBoundary', 'Move boundary')}
                  className="absolute top-0 left-0 z-10 h-full w-1.5 cursor-ew-resize rounded-sm bg-background/90 shadow-sm ring-1 ring-border"
                  onPointerDown={(event) => startDrag(event, item.index, 'start')}
                  onClick={(event) => event.stopPropagation()}
                />
                <button
                  type="button"
                  aria-label={t('subtask.resizeBoundary', 'Move boundary')}
                  className="absolute top-0 right-0 z-10 h-full w-1.5 cursor-ew-resize rounded-sm bg-background/90 shadow-sm ring-1 ring-border"
                  onPointerDown={(event) => startDrag(event, item.index, 'end')}
                  onClick={(event) => event.stopPropagation()}
                />
              </>
            ) : null}
          </div>
        );
      })}
      {subtaskStartFrame != null && totalFrames > 0 ? (
        <div
          aria-hidden
          data-testid="subtask-start-pin"
          className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-primary"
          style={{
            left: `${(frameStartFraction(subtaskStartFrame, totalFrames) * 100).toFixed(4)}%`,
          }}
        >
          <span className="absolute -top-0.5 -left-1 h-1.5 w-2.5 rounded-sm bg-primary" />
        </div>
      ) : null}
      {pendingRange && totalFrames > 0 ? (
        <div
          className="pointer-events-none absolute inset-y-0 z-[1] rounded-sm bg-primary/35 ring-1 ring-primary/70"
          style={frameRangeStyle(pendingRange.startFrame, pendingRange.endFrame, totalFrames)}
        />
      ) : null}
    </div>
  );
};
