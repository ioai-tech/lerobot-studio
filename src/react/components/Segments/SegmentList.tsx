import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Ban,
  CircleDot,
  CircleCheck,
  Layers,
  Lock,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  colorForSubtaskLabel,
  defaultNewSubtaskRange,
  formatSubtaskFrameRange,
  frameToInTime,
  frameToOutTime,
  getEpisodeSegments,
  markerLabelCounts,
  matchesSegmentFilter,
  segmentIssueMarkers,
  segmentTaskHint,
  sortSubtaskSegments,
  subtaskLabelHint,
  reviewProgress,
  type Segment,
  type SegmentFilter,
} from '@/core';
import { Button, cn, Tooltip, TooltipContent, TooltipTrigger } from '@/ui';
import {
  useLeRobotData,
  useLeRobotPlayback,
  useLeRobotSegments,
  useLeRobotSelection,
  useLeRobotSubtask,
  useLeRobotUi,
} from '../../contexts/LeRobotContext';
import { onRadioGroupKeyDown, radioTabIndex } from './radioGroup';
import { REVIEW_TEXT, shownReviewDisplay } from './reviewDisplay';
import { useOriginText } from './annotationText';
import { shortcutKeys } from '../../hooks/segmentShortcuts';
import { ariaKeyShortcuts } from '../../hooks/formatShortcut';

const FILTER_KEYS: Record<SegmentFilter, string> = {
  all: 'segments.filter.all',
  to_review: 'segments.filter.toReview',
  issues: 'segments.filter.issues',
};

/** Compact scrollable subtask list nested directly under the selected segment row (or standalone when sole locked segment). */
function SegmentSubtaskList({
  segment,
  episodeIndex,
  fps,
  canEdit,
  standalone = false,
}: {
  segment: Segment;
  episodeIndex: number;
  fps: number;
  canEdit: boolean;
  standalone?: boolean;
}) {
  const { t } = useTranslation();
  const { getFrameIndex, subscribeFrameIndex } = useLeRobotData();
  const { selectedEpisodeIndex } = useLeRobotSelection();
  const { setFrameIndex, setPlaying } = useLeRobotPlayback();
  const segments = useLeRobotSegments();
  const { currentSegments, knownLabels, beginPendingRange, cancelPending, removeSegment } =
    useLeRobotSubtask();
  const { setEditingSubtaskIndex, setSubtaskDialogOpen } = useLeRobotUi();

  const sorted = useMemo(() => sortSubtaskSegments(segment.subtasks), [segment.subtasks]);

  const findActiveIndex = useCallback(
    (frame: number) =>
      selectedEpisodeIndex === episodeIndex
        ? sorted.findIndex((item) => frame >= item.startFrame && frame <= item.endFrame)
        : -1,
    [episodeIndex, selectedEpisodeIndex, sorted],
  );

  const [activeIndex, setActiveIndex] = useState<number>(() => findActiveIndex(getFrameIndex()));

  useEffect(() => {
    setActiveIndex(findActiveIndex(getFrameIndex()));
    return subscribeFrameIndex((frame) => {
      const next = findActiveIndex(frame);
      setActiveIndex((prev) => (prev === next ? prev : next));
    });
  }, [findActiveIndex, getFrameIndex, subscribeFrameIndex]);

  if (sorted.length === 0 && !canEdit) return null;

  const findEpisodeSubtaskIndex = (subtask: Segment['subtasks'][number]): number =>
    currentSegments.findIndex(
      (item) =>
        item.startFrame === subtask.startFrame &&
        item.endFrame === subtask.endFrame &&
        item.label === subtask.label,
    );

  const handleAddSubtask = () => {
    const range = defaultNewSubtaskRange(segment, getFrameIndex());
    if (!range) {
      segments.showNotice('segments.notice.subtaskFull');
      return;
    }
    setEditingSubtaskIndex(null);
    setPlaying(false);
    if (beginPendingRange(range.startFrame, range.endFrame)) {
      setSubtaskDialogOpen(true);
    } else {
      segments.showNotice('segments.notice.subtaskInvalid', undefined, 'error');
    }
  };

  const handleEditSubtask = (subtask: Segment['subtasks'][number]) => {
    const index = findEpisodeSubtaskIndex(subtask);
    if (index < 0) return;
    cancelPending();
    setEditingSubtaskIndex(index);
    setPlaying(false);
    setSubtaskDialogOpen(true);
  };

  const handleDeleteSubtask = (subtask: Segment['subtasks'][number]) => {
    const index = findEpisodeSubtaskIndex(subtask);
    if (index < 0) return;
    removeSegment(index);
  };

  return (
    <div
      className={cn(
        standalone
          ? 'flex min-h-0 flex-1 flex-col px-2.5 py-2'
          : 'border-t border-border/30 pl-3 pr-2 py-1.5',
      )}
      data-testid="lerobot-segment-subtasks-section"
    >
      <div
        className={cn(
          'flex shrink-0 items-center justify-between gap-1.5',
          standalone ? 'pb-1.5' : 'pb-1',
        )}
      >
        <span
          className={cn(
            'flex min-w-0 items-center gap-1',
            standalone
              ? 'text-xs font-semibold tracking-tight text-foreground'
              : 'text-[10px] font-medium text-muted-foreground',
          )}
        >
          <span className="truncate">{t('segments.subtasks.title')}</span>
          <span className="font-mono text-[10px] font-medium tabular-nums text-muted-foreground">
            ({sorted.length})
          </span>
        </span>
        {canEdit ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-5 w-5 shrink-0 px-0 has-[>svg]:px-0 text-muted-foreground hover:text-foreground"
            onClick={handleAddSubtask}
            aria-label={t('segments.subtasks.add')}
            title={t('segments.subtasks.add')}
            data-testid="lerobot-subtask-add"
          >
            <Plus className="h-3 w-3" />
          </Button>
        ) : null}
      </div>
      {sorted.length === 0 ? (
        <p className="py-1 text-[11px] text-muted-foreground">{t('segments.subtasks.empty')}</p>
      ) : (
        <ul
          className={cn('space-y-0.5 overflow-y-auto', standalone ? 'min-h-0 flex-1' : 'max-h-44')}
          aria-label={t('segments.subtasks.listLabel')}
          data-testid="lerobot-segment-subtasks"
        >
          {sorted.map((subtask, index) => {
            const hint = subtaskLabelHint(subtask);
            const shown = subtask.label || hint || '';
            const color = colorForSubtaskLabel(shown, knownLabels);
            const timeRange = formatSubtaskFrameRange(subtask.startFrame, subtask.endFrame, fps);
            const isActive = index === activeIndex;
            return (
              <li
                key={`${subtask.startFrame}-${subtask.endFrame}-${subtask.label}`}
                data-subtask-index={index}
                data-active={isActive ? 'true' : undefined}
                className={cn(
                  'group flex items-center gap-1 rounded-md transition-colors',
                  isActive ? 'bg-primary/10 text-foreground' : 'hover:bg-accent/50',
                )}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                  onClick={() => {
                    if (selectedEpisodeIndex === episodeIndex) {
                      setFrameIndex(subtask.startFrame);
                    }
                  }}
                  title={`${shown} · ${timeRange}`}
                  aria-current={isActive ? 'true' : undefined}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                    aria-hidden
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span
                      className={cn(
                        'truncate text-[11px] leading-tight',
                        hint ? 'italic text-muted-foreground' : 'font-medium text-foreground/90',
                      )}
                      data-label-hint={hint ? '' : undefined}
                    >
                      {shown}
                    </span>
                    <span className="font-mono text-[10px] leading-tight tabular-nums text-foreground/80">
                      {timeRange}
                    </span>
                  </span>
                </button>
                {canEdit ? (
                  <span className="flex shrink-0 items-center gap-0.5 pr-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="h-5 w-5 px-0 has-[>svg]:px-0 text-muted-foreground hover:text-foreground"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleEditSubtask(subtask);
                      }}
                      aria-label={t('segments.subtasks.edit', { label: shown })}
                      title={t('segments.subtasks.edit', { label: shown })}
                      data-testid="lerobot-subtask-edit"
                    >
                      <Pencil className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="h-5 w-5 px-0 has-[>svg]:px-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleDeleteSubtask(subtask);
                      }}
                      aria-label={t('segments.subtasks.delete', { label: shown })}
                      title={t('segments.subtasks.delete', { label: shown })}
                      data-testid="lerobot-subtask-delete-row"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** "N / M confirmed" with a bar, over the document's segments that are not excluded. */
export function SegmentProgress() {
  const { t } = useTranslation();
  const { doc, segmentReview } = useLeRobotSegments();
  if (!segmentReview) return null;
  const { confirmed, total, excluded } = reviewProgress(doc);
  if (total === 0 && excluded === 0) return null;
  return (
    <div className="flex min-w-0 items-center gap-2" data-testid="lerobot-segment-progress">
      <span className="shrink-0 text-[11px] text-muted-foreground">
        {t('segments.progress', { confirmed, total })}
        {excluded > 0 ? ` · ${t('segments.progressExcluded', { count: excluded })}` : ''}
      </span>
      <div
        className="h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={t('segments.progressLabel')}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={confirmed}
      >
        <div
          className="h-full rounded-full bg-primary transition-[width]"
          style={{ width: `${total > 0 ? (confirmed / total) * 100 : 0}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Segments of one dataset episode: review progress, filters and one row per
 * segment. Selecting a row selects the segment and seeks to its start.
 */
export const SegmentList: React.FC<{ episodeIndex: number; showTitle?: boolean }> = ({
  episodeIndex,
  showTitle = true,
}) => {
  const { t } = useTranslation();
  const originText = useOriginText();
  const listId = useId();
  const { info } = useLeRobotData();
  const segments = useLeRobotSegments();
  const fps = info?.fps || 30;
  const all = useMemo(
    () => getEpisodeSegments(segments.doc, episodeIndex),
    [episodeIndex, segments.doc],
  );
  const { markersOf } = segments;
  const episodeMarkers = useMemo(() => markersOf(episodeIndex), [episodeIndex, markersOf]);
  const { filter, filterCounts: counts, offeredFilters: offered } = segments;
  const visible = all
    .map((segment, index) => ({ segment, number: index + 1 }))
    .filter(({ segment }) => matchesSegmentFilter(segment, filter, episodeMarkers));
  const listRef = useRef<HTMLUListElement>(null);
  const { selectedSegmentId } = segments;

  useEffect(() => {
    const list = listRef.current;
    if (!list || !selectedSegmentId) return;
    const row = Array.from(list.querySelectorAll<HTMLElement>('[data-segment-id]')).find(
      (item) => item.dataset.segmentId === selectedSegmentId,
    );
    if (!row) return;
    const active = list.ownerDocument.activeElement;
    if (active instanceof HTMLElement && active !== row && list.contains(active)) {
      row.focus({ preventScroll: true });
    }
    const rowBox = row.getBoundingClientRect();
    const listBox = list.getBoundingClientRect();
    if (rowBox.top < listBox.top) list.scrollTop -= listBox.top - rowBox.top;
    else if (rowBox.bottom > listBox.bottom) list.scrollTop += rowBox.bottom - listBox.bottom;
  }, [selectedSegmentId]);

  const newKeys = shortcutKeys('new');
  const soleLockedSegment =
    segments.structureReadOnly && all.length === 1 && visible.length === 1
      ? visible[0].segment
      : null;
  const showHeaderBox = soleLockedSegment ? segments.segmentReview || offered.length > 1 : true;

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      aria-label={t('segments.title')}
      data-testid="lerobot-segment-list"
    >
      {showHeaderBox ? (
        <div className="shrink-0 space-y-1.5 px-3 py-2">
          {showTitle && !soleLockedSegment ? (
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <h3 className="truncate text-xs font-semibold tracking-tight text-foreground">
                  {t('segments.title')}
                </h3>
                {all.length > 0 ? (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-1.5 font-mono text-[10px] font-medium tabular-nums text-muted-foreground">
                    {all.length}
                  </span>
                ) : null}
              </div>
              {segments.canEditStructure ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="h-6 w-6 shrink-0 px-0 has-[>svg]:px-0 text-muted-foreground hover:text-foreground"
                        onClick={segments.createAtPlayhead}
                        aria-label={t('segments.actions.new')}
                        aria-keyshortcuts={ariaKeyShortcuts(newKeys)}
                      />
                    }
                  >
                    <Plus className="size-3.5" />
                  </TooltipTrigger>
                  <TooltipContent side="right" className="flex items-center">
                    <span>{t('segments.actions.new')}</span>
                    <kbd className="ml-2 inline-flex h-4 min-w-4 items-center justify-center rounded border border-border/50 bg-background/15 px-1 font-mono text-[10px] leading-none">
                      {newKeys}
                    </kbd>
                  </TooltipContent>
                </Tooltip>
              ) : null}
            </div>
          ) : null}
          <SegmentProgress />
          {all.length > 0 && offered.length > 1 ? (
            <div
              role="radiogroup"
              aria-label={t('segments.filter.label')}
              className="flex flex-wrap gap-1"
              onKeyDown={onRadioGroupKeyDown}
            >
              {offered.map((option, index) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={filter === option}
                  tabIndex={radioTabIndex(filter === option, index, true)}
                  className={cn(
                    'h-6 rounded-md border px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                    filter === option
                      ? 'border-primary/60 bg-primary/10 text-foreground'
                      : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                  onClick={() => segments.setFilter(option)}
                >
                  {t(FILTER_KEYS[option])} {counts[option]}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {soleLockedSegment ? (
        <SegmentSubtaskList
          segment={soleLockedSegment}
          episodeIndex={episodeIndex}
          fps={fps}
          canEdit={segments.canEditSubtasks && !soleLockedSegment.readOnly}
          standalone
        />
      ) : all.length === 0 ? (
        <p className="px-3 pb-3 text-xs leading-relaxed text-muted-foreground">
          {segments.canEditStructure ? t('segments.empty') : t('segments.emptyReadOnly')}
        </p>
      ) : visible.length === 0 ? (
        <p className="px-3 pb-3 text-xs text-muted-foreground">{t('segments.emptyFilter')}</p>
      ) : (
        <ul
          ref={listRef}
          className="min-h-0 flex-1 overflow-y-auto pb-1.5"
          aria-label={t('segments.title')}
          data-focus-group=""
        >
          {visible.map(({ segment, number }) => {
            const selected = segment.id === segments.selectedSegmentId;
            const display = shownReviewDisplay(segment, segments.segmentReview);
            const hint = segmentTaskHint(segment);
            const time = `${frameToInTime(segment.startFrame, fps)}–${frameToOutTime(segment.endFrame, fps)}`;
            const reviewText = display ? t(REVIEW_TEXT[display]) : null;
            const markerIssues = segmentIssueMarkers(segment, episodeMarkers);
            const issueLabels = markerLabelCounts(markerIssues).map(({ label, count }) =>
              count > 1 ? t('markers.issueLabelCount', { label, count }) : label,
            );
            const origin =
              display === 'confirmed' || display === null ? null : originText(segment.origin);
            const statusId = segment.status ? `${listId}-status-${number}` : null;
            const issuesId = markerIssues.length > 0 ? `${listId}-issues-${number}` : null;
            const describedBy = [statusId, issuesId].filter(Boolean).join(' ') || undefined;
            return (
              <li key={segment.id}>
                <button
                  type="button"
                  className={cn(
                    'flex w-full min-w-0 flex-col gap-0.5 border-l-2 px-3 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60',
                    selected
                      ? 'border-primary bg-background text-foreground ring-1 ring-inset ring-border'
                      : 'border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                    display === 'excluded' &&
                      'bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(115,115,115,0.10)_6px_12px)]',
                  )}
                  data-review={display ?? undefined}
                  data-segment-id={segment.id}
                  aria-current={selected ? 'true' : undefined}
                  data-focus-item=""
                  aria-label={
                    reviewText
                      ? t('segments.row', { n: number, time, review: reviewText })
                      : t('segments.rowPlain', { n: number, time })
                  }
                  aria-describedby={describedBy}
                  onClick={() => segments.selectSegment(segment.id)}
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-xs">
                    {display === 'excluded' ? (
                      <Ban className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    ) : display === 'to_review' ? (
                      <CircleDot className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden />
                    ) : display === 'confirmed' ? (
                      <CircleCheck className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                    ) : null}
                    <span className="font-mono font-semibold text-foreground/90">#{number}</span>
                    <span className="font-mono text-[11px] tabular-nums">{time}</span>
                    {segment.readOnly ? (
                      <Lock className="h-3 w-3 shrink-0" aria-label={t('segments.readOnly')} />
                    ) : null}
                    {!selected && segment.subtasks.length > 0 ? (
                      <span
                        className="ml-auto inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground"
                        title={t('segments.subtasks.countBadge', {
                          count: segment.subtasks.length,
                        })}
                        data-testid="lerobot-segment-subtask-count"
                      >
                        <Layers className="h-2.5 w-2.5" aria-hidden />
                        {segment.subtasks.length}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      'truncate text-xs',
                      display && 'pl-5',
                      display === 'excluded'
                        ? 'text-muted-foreground line-through'
                        : 'text-foreground/90',
                    )}
                  >
                    {segment.task || (
                      <span
                        className="text-muted-foreground"
                        data-task-hint={hint ? '' : undefined}
                      >
                        {hint ?? t('segments.inheritTask')}
                      </span>
                    )}
                  </span>
                  {display === 'excluded' || origin || segment.status || markerIssues.length > 0 ? (
                    <span
                      className={cn(
                        'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground [&>*]:whitespace-nowrap',
                        display && 'pl-5',
                      )}
                      data-testid="lerobot-segment-row-badges"
                    >
                      {display === 'excluded' ? (
                        <span className="font-medium">{reviewText}</span>
                      ) : null}
                      {origin ? <span>{origin}</span> : null}
                      {segment.status ? (
                        <span
                          id={statusId ?? undefined}
                          className={cn(
                            'inline-flex items-center gap-0.5',
                            segment.status.severity !== 'info' && 'text-destructive',
                          )}
                        >
                          {segment.status.severity !== 'info' ? (
                            <AlertTriangle className="h-3 w-3" aria-hidden />
                          ) : null}
                          {segment.status.label}
                          {segment.status.count != null ? ` ${segment.status.count}` : ''}
                        </span>
                      ) : null}
                      {markerIssues.length > 0 ? (
                        <span
                          id={issuesId ?? undefined}
                          className="inline-flex items-center gap-0.5 text-destructive"
                          title={issueLabels.join('\n')}
                        >
                          <AlertTriangle className="h-3 w-3" aria-hidden />
                          {t('markers.issueCount', { count: markerIssues.length })}
                          <span className="sr-only">
                            {t('markers.issueList', { labels: issueLabels.join(', ') })}
                          </span>
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </button>
                {selected ? (
                  <SegmentSubtaskList
                    segment={segment}
                    episodeIndex={episodeIndex}
                    fps={fps}
                    canEdit={segments.canEditSubtasks && !segment.readOnly}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
