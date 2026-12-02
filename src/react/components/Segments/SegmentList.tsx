import React, { useEffect, useId, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Ban, CircleDot, CircleCheck, Lock, Plus } from 'lucide-react';
import {
  frameToInTime,
  frameToOutTime,
  getEpisodeSegments,
  markerLabelCounts,
  matchesSegmentFilter,
  segmentIssueMarkers,
  segmentTaskHint,
  reviewProgress,
  type SegmentFilter,
} from '@/core';
import { Button, cn, Tooltip, TooltipContent, TooltipTrigger } from '@/ui';
import { useLeRobotData, useLeRobotSegments } from '../../contexts/LeRobotContext';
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

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      aria-label={t('segments.title')}
      data-testid="lerobot-segment-list"
    >
      <div className="shrink-0 space-y-1.5 px-3 py-2">
        {showTitle ? (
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
            {segments.canEdit ? (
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
      {all.length === 0 ? (
        <p className="px-3 pb-3 text-xs leading-relaxed text-muted-foreground">
          {segments.canEdit ? t('segments.empty') : t('segments.emptyReadOnly')}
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
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
