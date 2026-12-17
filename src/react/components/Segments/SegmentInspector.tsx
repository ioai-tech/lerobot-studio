import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, ChevronUp, Sparkles, X } from 'lucide-react';
import {
  frameToInTime,
  frameToOutTime,
  inTimeToFrame,
  outTimeToFrame,
  segmentNumber,
  segmentTaskHint,
  segmentTaskSuggestion,
  type AnnotationField,
  type Segment,
} from '@/core';
import { Button, cn } from '@/ui';
import { useLeRobotData, useLeRobotSegments } from '../../contexts/LeRobotContext';
import { TimeField } from './TimeField';
import { useNoticeText, useOriginText } from './annotationText';
import { onRadioGroupKeyDown, radioTabIndex } from './radioGroup';
import { BADGE_LOOK, REVIEW_TEXT, shownReviewDisplay } from './reviewDisplay';

/** Retained for compatibility with callers referencing the previous compact threshold constants. */
export const COMPACT_INSPECTOR_MAX_WIDTH_PX = 960;
export const COMPACT_INSPECTOR_MAX_VIEWER_HEIGHT_PX = 760;

function TextCommitInput({
  label,
  value,
  placeholder,
  disabled,
  onCommit,
  list,
  stacked,
  className,
}: {
  label: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  onCommit: (value: string) => void;
  list?: string;
  stacked?: boolean;
  className?: string;
}) {
  const id = React.useId();
  const [text, setText] = useState(value);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(value);
  }, [editing, value]);
  /** Set by Enter / Escape so the blur that follows does not commit again. */
  const settledRef = React.useRef(false);
  const commit = () => {
    setEditing(false);
    if (settledRef.current) {
      settledRef.current = false;
      return;
    }
    if (text !== value) onCommit(text);
  };
  return (
    <label
      htmlFor={id}
      className={cn(
        'flex min-w-0 text-xs text-muted-foreground',
        stacked ? 'flex-col gap-1' : 'items-center gap-1.5',
        className,
      )}
    >
      <span className={cn('shrink-0', stacked && 'text-[11px] font-medium')}>{label}</span>
      <input
        id={id}
        type="text"
        className={cn(
          'h-7 min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60',
          stacked ? 'w-full shrink-0' : 'flex-1',
        )}
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        list={list}
        onFocus={() => {
          settledRef.current = false;
          setEditing(true);
        }}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
            settledRef.current = true;
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            // Revert: the typed text is never committed.
            event.preventDefault();
            event.stopPropagation();
            setText(value);
            setEditing(false);
            settledRef.current = true;
            event.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}

function FieldControl({
  field,
  segment,
  editable,
  stacked,
  onChange,
}: {
  field: AnnotationField;
  segment: Segment;
  editable: boolean;
  stacked: boolean;
  onChange: (value: string | string[] | null) => void;
}) {
  const { t } = useTranslation();
  const value = segment.values[field.id] ?? null;
  const baseId = React.useId();
  const listId = `${baseId}-suggestions`;

  if (field.kind === 'select' && !editable) {
    const chosen = (field.options ?? []).find((option) => option.value === value);
    return (
      <div
        className={cn(
          'flex min-w-0 text-xs',
          stacked ? 'items-baseline justify-between gap-2' : 'items-center gap-1',
        )}
        data-field-value={field.id}
      >
        <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
          {field.label}
        </span>
        <span className="truncate text-foreground">{chosen?.label ?? '—'}</span>
      </div>
    );
  }

  if (field.kind === 'select') {
    const options = field.options ?? [];
    const anyChecked = options.some((option) => option.value === value);
    return (
      <div
        role="radiogroup"
        aria-label={field.label}
        className={cn(
          'flex min-w-0 text-xs',
          stacked ? 'flex-col gap-1' : 'flex-wrap items-center gap-1',
        )}
        onKeyDown={onRadioGroupKeyDown}
      >
        <span className="text-[11px] font-medium text-muted-foreground">{field.label}</span>
        <div className="flex flex-wrap items-center gap-1">
          {options.map((option, index) => {
            const active = value === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={radioTabIndex(active, index, anyChecked)}
                aria-keyshortcuts={option.key}
                title={option.key && editable ? `${option.label} (${option.key})` : option.label}
                disabled={!editable}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default',
                  stacked ? 'h-6 px-2 text-[11px]' : 'h-7 px-2 text-xs',
                  active
                    ? 'border-primary bg-primary/15 font-semibold text-foreground'
                    : 'border-input bg-background font-medium text-foreground hover:bg-accent disabled:hover:bg-background',
                )}
                onClick={() => onChange(active ? null : option.value)}
              >
                <span>{option.label}</span>
                {!stacked && option.key && editable ? (
                  <kbd
                    className={cn(
                      'inline-flex h-4 min-w-4 items-center justify-center rounded px-1 font-mono text-[10px] leading-none',
                      active
                        ? 'border border-primary/40 bg-background text-foreground'
                        : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {option.key}
                  </kbd>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (field.kind === 'tags') {
    const tags = Array.isArray(value) ? value : [];
    return (
      <div
        className={cn(
          'flex min-w-0 text-xs',
          stacked ? 'flex-col gap-1' : 'flex-wrap items-center gap-1',
        )}
        role="group"
        aria-label={field.label}
      >
        <span className="text-[11px] font-medium text-muted-foreground">{field.label}</span>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex h-6 items-center gap-1 rounded-full bg-secondary px-2 text-[11px] font-medium text-secondary-foreground"
            >
              {tag}
              {editable ? (
                <button
                  type="button"
                  className="rounded-full hover:text-destructive"
                  aria-label={t('segments.inspector.removeTag', { tag })}
                  onClick={() => onChange(tags.filter((item) => item !== tag))}
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </span>
          ))}
          {editable ? (
            <>
              <input
                id={`${baseId}-add-tag`}
                type="text"
                aria-label={t('segments.inspector.addTag', { field: field.label })}
                placeholder={t('segments.inspector.addTagPlaceholder')}
                list={field.suggestions?.length ? listId : undefined}
                className={cn(
                  'h-6 rounded-md border border-input bg-background px-1.5 text-xs focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
                  stacked ? 'min-w-20 flex-1' : 'w-28',
                )}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  const next = event.currentTarget.value.trim();
                  if (next && !tags.includes(next)) onChange([...tags, next]);
                  event.currentTarget.value = '';
                }}
              />
              {field.suggestions?.length ? (
                <datalist id={listId}>
                  {field.suggestions.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              ) : null}
            </>
          ) : tags.length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : null}
        </div>
      </div>
    );
  }

  const text = typeof value === 'string' ? value : '';
  if (!editable) {
    return (
      <div
        className={cn(
          'flex min-w-0 text-xs',
          stacked ? 'items-baseline justify-between gap-2' : 'items-center gap-1',
        )}
        data-field-value={field.id}
      >
        <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
          {field.label}
        </span>
        <span className="truncate text-foreground" title={text || undefined}>
          {text || '—'}
        </span>
      </div>
    );
  }

  return (
    <>
      <TextCommitInput
        label={field.label}
        value={text}
        list={field.suggestions?.length ? listId : undefined}
        onCommit={(next) => onChange(next.trim() === '' ? null : next)}
        stacked={stacked}
        className={stacked ? 'w-full' : 'min-w-44 flex-1'}
      />
      {field.suggestions?.length ? (
        <datalist id={listId}>
          {field.suggestions.map((item) => (
            <option key={item} value={item} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

export interface SegmentInspectorProps {
  /**
   * `sidebar`: clean vertical property sheet docked at the bottom of the left sidebar.
   * `inline`: compact horizontal fallback when the host hides the sidebar (`showSidebar={false}`).
   * @defaultValue 'sidebar'
   */
  layout?: 'sidebar' | 'inline';
}

/**
 * Property inspector for the selected segment: In / Out boundaries, task,
 * and host custom fields. Action buttons live in `SegmentActionBar` on the
 * bottom playback bar so metadata editing never bloats the timeline.
 */
export const SegmentInspector: React.FC<SegmentInspectorProps> = ({ layout = 'sidebar' }) => {
  const { t } = useTranslation();
  const { info } = useLeRobotData();
  const segments = useLeRobotSegments();
  const noticeText = useNoticeText();
  const originText = useOriginText();
  const [collapsed, setCollapsed] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const fps = info?.fps || 30;
  const selected = segments.selected;
  const segment = selected?.segment ?? null;
  const taskHint = segment ? segmentTaskHint(segment) : null;
  const taskSuggestion = segment ? segmentTaskSuggestion(segment) : null;
  const editable = segments.canEdit && !segment?.readOnly;
  const structureEditable = editable && segments.canEditStructure;
  const hideDuplicateRange = segments.structureReadOnly && segments.episodeSegments.length === 1;
  const primaryFields = useMemo(
    () => segments.fields.filter((field) => field.section !== 'details'),
    [segments.fields],
  );
  const detailFields = useMemo(
    () => segments.fields.filter((field) => field.section === 'details'),
    [segments.fields],
  );
  const number = useMemo(
    () => (selected ? segmentNumber(segments.doc, selected.episodeIndex, selected.segment.id) : 0),
    [segments.doc, selected],
  );

  // Only auto-expand on null -> segment so manual collapse is respected while scanning with J/K.
  const prevSegmentIdRef = React.useRef<string | null>(null);
  useEffect(() => {
    const id = segment?.id ?? null;
    if (id && prevSegmentIdRef.current === null) {
      setCollapsed(false);
    }
    prevSegmentIdRef.current = id;
  }, [segment?.id]);

  const commitTime = (edge: 'start' | 'end', text: string): string | null => {
    if (!segment) return null;
    const frame = edge === 'start' ? inTimeToFrame(text, fps) : outTimeToFrame(text, fps);
    if (frame == null) return t('segments.inspector.timeInvalid');
    const ok = segments.setRange(segment.id, {
      startFrame: edge === 'start' ? frame : segment.startFrame,
      endFrame: edge === 'end' ? frame : segment.endFrame,
    });
    return ok
      ? null
      : (noticeText(segments.getLastNotice()) ?? t('segments.inspector.timeInvalid'));
  };

  const display = segment ? shownReviewDisplay(segment, segments.segmentReview) : null;
  const origin = segment ? originText(segment.origin) : null;
  const reviewLabel = display ? t(REVIEW_TEXT[display]) : '';
  const durationSeconds = segment
    ? Math.max(0, (segment.endFrame - segment.startFrame + 1) / Math.max(fps, 1))
    : 0;
  const isSidebar = layout === 'sidebar';

  return (
    <section
      className={cn('flex min-h-0 min-w-0 flex-col', isSidebar ? 'h-full bg-muted/20' : 'gap-2')}
      aria-label={t('segments.inspector.label')}
      data-testid="lerobot-segment-inspector"
      data-layout={layout}
    >
      {segments.editNeedsWiderWindow ? (
        <p
          className={cn(
            'shrink-0 text-xs text-muted-foreground',
            isSidebar && 'border-b border-border/50 px-3 py-2',
          )}
          data-testid="lerobot-narrow-editing"
        >
          {t('segments.narrowEditing')}
        </p>
      ) : null}

      {segment ? (
        <>
          {/* Sticky compact inspector header (entire bar toggles collapse in sidebar mode) */}
          {isSidebar ? (
            <button
              type="button"
              className="flex w-full shrink-0 min-w-0 items-center justify-between gap-2 border-b border-border/50 bg-muted/30 px-3 py-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
              aria-label={t('segments.inspector.label')}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((v) => !v)}
            >
              <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                <span className="font-mono font-semibold text-foreground">#{number}</span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {durationSeconds.toFixed(2)}s
                </span>
                {display ? (
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10px] font-medium',
                      BADGE_LOOK[display],
                    )}
                  >
                    {reviewLabel}
                  </span>
                ) : null}
                {origin ? (
                  <span className="truncate text-[10px] text-muted-foreground">{origin}</span>
                ) : null}
                {segment.status ? (
                  <span
                    className={cn(
                      'text-[10px] font-medium',
                      segment.status.severity === 'info'
                        ? 'text-muted-foreground'
                        : 'text-destructive',
                    )}
                  >
                    {segment.status.label}
                    {segment.status.count != null ? ` · ${segment.status.count}` : ''}
                  </span>
                ) : null}
                {segment.readOnly ? (
                  <span className="text-[10px] text-muted-foreground">
                    {t('segments.readOnly')}
                  </span>
                ) : null}
              </span>
              {collapsed ? (
                <ChevronUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              )}
            </button>
          ) : (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
              <span className="font-mono font-semibold text-foreground">#{number}</span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {durationSeconds.toFixed(2)}s
              </span>
              {display ? (
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10px] font-medium',
                    BADGE_LOOK[display],
                  )}
                >
                  {reviewLabel}
                </span>
              ) : null}
              {origin ? (
                <span className="truncate text-[10px] text-muted-foreground">{origin}</span>
              ) : null}
              {segment.status ? (
                <span
                  className={cn(
                    'text-[10px] font-medium',
                    segment.status.severity === 'info'
                      ? 'text-muted-foreground'
                      : 'text-destructive',
                  )}
                >
                  {segment.status.label}
                  {segment.status.count != null ? ` · ${segment.status.count}` : ''}
                </span>
              ) : null}
              {segment.readOnly ? (
                <span className="text-[10px] text-muted-foreground">{t('segments.readOnly')}</span>
              ) : null}
            </div>
          )}

          {/* Independently scrollable inspector body */}
          {!collapsed || !isSidebar ? (
            <div
              className={cn(
                isSidebar
                  ? 'flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-2.5'
                  : 'flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2',
              )}
            >
              {editable ? (
                <>
                  {structureEditable ? (
                    <div
                      className={cn(
                        isSidebar ? 'grid grid-cols-2 gap-2' : 'flex flex-wrap items-start gap-2',
                      )}
                    >
                      <TimeField
                        label={t('segments.inspector.in')}
                        value={frameToInTime(segment.startFrame, fps)}
                        stacked={isSidebar}
                        onCommit={(text) => commitTime('start', text)}
                      />
                      <TimeField
                        label={t('segments.inspector.out')}
                        value={frameToOutTime(segment.endFrame, fps)}
                        stacked={isSidebar}
                        onCommit={(text) => commitTime('end', text)}
                      />
                    </div>
                  ) : hideDuplicateRange ? null : (
                    <div
                      className="flex min-w-0 items-baseline justify-between gap-2 text-xs"
                      data-testid="lerobot-segment-static-range"
                    >
                      <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
                        {t('segments.inspector.range')}
                      </span>
                      <span className="font-mono tabular-nums text-foreground">
                        {frameToInTime(segment.startFrame, fps)}–
                        {frameToOutTime(segment.endFrame, fps)}
                      </span>
                    </div>
                  )}
                  <div
                    className={cn(
                      'flex min-w-0 flex-col gap-1.5',
                      isSidebar ? 'w-full' : 'min-w-48 flex-1',
                    )}
                  >
                    <TextCommitInput
                      label={t('segments.inspector.task')}
                      value={segment.task ?? ''}
                      placeholder={taskHint ?? t('segments.inspector.taskPlaceholder')}
                      stacked={isSidebar}
                      onCommit={(text) =>
                        segments.updateSegment(segment.id, {
                          task: text.trim() === '' ? null : text,
                        })
                      }
                      className="w-full"
                    />
                    {taskSuggestion ? (
                      <div
                        className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 text-xs"
                        data-testid="lerobot-task-suggestion"
                      >
                        <p
                          className="text-[11px] leading-snug text-foreground"
                          title={taskSuggestion.text}
                          style={{
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {taskSuggestion.text}
                        </p>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex min-w-0 items-center gap-1 text-[10px] font-medium text-muted-foreground">
                            <Sparkles className="h-3 w-3 shrink-0" aria-hidden />
                            {taskSuggestion.badge ? (
                              <span className="font-mono tabular-nums">{taskSuggestion.badge}</span>
                            ) : null}
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            className="h-5 shrink-0 px-2 text-[11px]"
                            onClick={() =>
                              segments.updateSegment(segment.id, { task: taskSuggestion.text })
                            }
                            data-testid="lerobot-task-suggestion-apply"
                          >
                            {taskSuggestion.actionLabel ?? t('segments.inspector.applySuggestion')}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </>
              ) : (
                <div
                  className={cn(
                    'flex min-w-0 text-xs',
                    isSidebar ? 'flex-col gap-1' : 'items-center gap-3',
                  )}
                >
                  <span className="font-mono tabular-nums text-foreground">
                    {frameToInTime(segment.startFrame, fps)}–{frameToOutTime(segment.endFrame, fps)}
                  </span>
                  <span className="truncate text-foreground">
                    {segment.task || (
                      <span
                        className="text-muted-foreground"
                        data-task-hint={taskHint ? '' : undefined}
                      >
                        {taskHint ?? t('segments.inheritTask')}
                      </span>
                    )}
                  </span>
                </div>
              )}

              {primaryFields.length > 0 ? (
                <div
                  className={cn(
                    isSidebar
                      ? 'flex min-w-0 flex-col gap-2 border-t border-border/40 pt-2'
                      : 'flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5',
                  )}
                >
                  {primaryFields.map((field) => (
                    <FieldControl
                      key={field.id}
                      field={field}
                      segment={segment}
                      editable={editable && !field.readOnly}
                      stacked={isSidebar}
                      onChange={(value) => segments.setFieldValue(field.id, value)}
                    />
                  ))}
                </div>
              ) : null}

              {detailFields.length > 0 ? (
                <div
                  className={cn(
                    isSidebar
                      ? 'flex min-w-0 flex-col gap-1.5 border-t border-border/40 pt-2'
                      : 'flex min-w-0 flex-col gap-1.5',
                  )}
                >
                  <button
                    type="button"
                    className="flex w-full items-center gap-1 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded-sm"
                    aria-expanded={detailsOpen}
                    onClick={() => setDetailsOpen((prev) => !prev)}
                    data-testid="lerobot-segment-details-toggle"
                  >
                    {detailsOpen ? (
                      <ChevronDown className="size-3 shrink-0" aria-hidden />
                    ) : (
                      <ChevronRight className="size-3 shrink-0" aria-hidden />
                    )}
                    <span>{t('segments.inspector.details')}</span>
                    <span className="font-mono text-[10px] tabular-nums">
                      ({detailFields.length})
                    </span>
                  </button>
                  {detailsOpen ? (
                    <div
                      className={cn(
                        isSidebar
                          ? 'flex min-w-0 flex-col gap-1.5 pl-4'
                          : 'flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 pl-4',
                      )}
                      data-testid="lerobot-segment-details"
                    >
                      {detailFields.map((field) => (
                        <FieldControl
                          key={field.id}
                          field={field}
                          segment={segment}
                          editable={editable && !field.readOnly}
                          stacked={isSidebar}
                          onChange={(value) => segments.setFieldValue(field.id, value)}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <p
          className={cn(
            'text-[11px] leading-snug text-muted-foreground',
            isSidebar && 'px-3 py-1.5',
          )}
        >
          {segments.canEditStructure
            ? t('segments.inspector.noneEditable')
            : t('segments.inspector.none')}
        </p>
      )}
    </section>
  );
};
