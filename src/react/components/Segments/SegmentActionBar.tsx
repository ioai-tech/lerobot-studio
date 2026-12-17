import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  Keyboard,
  Loader2,
  Merge,
  MoreHorizontal,
  Plus,
  Redo2,
  Repeat,
  Scissors,
  SkipBack,
  SkipForward,
  Trash2,
  Undo2,
} from 'lucide-react';
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/ui';
import {
  useLeRobotData,
  useLeRobotPlayback,
  useLeRobotSegments,
  useLeRobotSubtask,
  useLeRobotUi,
} from '../../contexts/LeRobotContext';
import { shortcutKeys, type SegmentShortcutId } from '../../hooks/segmentShortcuts';
import { ariaKeyShortcuts, formatKeycap } from '../../hooks/formatShortcut';
import { useNoticeText } from './annotationText';
import { shownReviewDisplay } from './reviewDisplay';

/** Width tiers of the quick-action bar so it stays strictly one row at every viewport. */
type BarDensity = 'full' | 'medium' | 'compact';

type BarLayout = {
  density: BarDensity;
  showConfirmAllInline: boolean;
  showNoticePill: boolean;
};

function useBarLayout(
  ref: React.RefObject<HTMLElement | null>,
  hasReviewCta: boolean,
  hasStructureActions: boolean,
): BarLayout {
  const [layout, setLayout] = useState<BarLayout>({
    density: 'full',
    showConfirmAllInline: hasReviewCta,
    showNoticePill: true,
  });
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Exact button + divider + Saved badge widths so nothing ever overflows or crushes.
    // Discount the 6 hidden structural buttons (~180px) when `structureReadOnly` is active.
    const fullMin = hasStructureActions ? (hasReviewCta ? 690 : 520) : hasReviewCta ? 510 : 340;
    const mediumMin = hasStructureActions ? (hasReviewCta ? 520 : 420) : hasReviewCta ? 380 : 280;
    const confirmAllMin = hasStructureActions ? 605 : 450;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w <= 0) return;
      const density: BarDensity = w >= fullMin ? 'full' : w >= mediumMin ? 'medium' : 'compact';
      const showConfirmAllInline = hasReviewCta && (density === 'full' || w >= confirmAllMin);
      const activeMin =
        density === 'full'
          ? fullMin
          : density === 'medium'
            ? showConfirmAllInline
              ? confirmAllMin
              : mediumMin
            : Number.POSITIVE_INFINITY;
      const showNoticePill = density !== 'compact' && w >= activeMin + 120;
      const prev = layoutRef.current;
      if (
        prev.density !== density ||
        prev.showConfirmAllInline !== showConfirmAllInline ||
        prev.showNoticePill !== showNoticePill
      ) {
        const next = { density, showConfirmAllInline, showNoticePill };
        layoutRef.current = next;
        setLayout(next);
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, hasReviewCta, hasStructureActions]);
  return layout;
}

function TooltipKeycap({ keys }: { keys: string }) {
  const primary = formatKeycap(keys.split(' / ')[0]);
  return (
    <kbd className="ml-2 inline-flex h-4 min-w-4 items-center justify-center rounded border border-border/50 bg-background/15 px-1 font-mono text-[10px] leading-none">
      {primary}
    </kbd>
  );
}

function QuickActionButton({
  shortcut,
  label,
  icon,
  onClick,
  disabled,
  pressed,
  highlighted,
  destructive,
  showLabel,
  variant,
}: {
  shortcut: SegmentShortcutId;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** True/false for real toggle buttons (sets `aria-pressed`). Omit for command buttons. */
  pressed?: boolean;
  /** Visual active highlight without `aria-pressed` (e.g., active subtask marking state). */
  highlighted?: boolean;
  destructive?: boolean;
  showLabel?: boolean;
  variant?: 'ghost' | 'default' | 'outline';
}) {
  const keys = shortcutKeys(shortcut);
  const resolvedVariant = variant ?? 'ghost';
  const isTinted = Boolean(pressed || highlighted);
  const buttonProps = {
    type: 'button' as const,
    size: 'xs' as const,
    variant: resolvedVariant,
    className: cn(
      'h-7 shrink-0 transition-colors',
      showLabel ? 'gap-1.5 px-2.5 text-xs font-medium' : 'w-7 px-0 has-[>svg]:px-0',
      isTinted &&
        resolvedVariant === 'ghost' &&
        'bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary',
      destructive &&
        !disabled &&
        'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
      !isTinted &&
        !destructive &&
        resolvedVariant === 'ghost' &&
        'text-muted-foreground hover:text-foreground',
    ),
    onClick,
    disabled,
    'data-action': shortcut,
    'aria-keyshortcuts': ariaKeyShortcuts(keys),
    'aria-pressed': pressed,
    'aria-label': label,
  };

  const content = (
    <>
      {icon}
      {showLabel ? <span className="whitespace-nowrap">{label}</span> : null}
    </>
  );

  // Disabled native buttons suppress pointer events, so wrap them in a span so tooltips still work.
  return (
    <Tooltip>
      {disabled ? (
        <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
          <Button {...buttonProps}>{content}</Button>
        </TooltipTrigger>
      ) : (
        <TooltipTrigger render={<Button {...buttonProps} />}>{content}</TooltipTrigger>
      )}
      <TooltipContent side="top" className="flex items-center">
        <span>{label}</span>
        <TooltipKeycap keys={keys} />
      </TooltipContent>
    </Tooltip>
  );
}

type OverflowItem = {
  shortcut: SegmentShortcutId;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  checked?: boolean;
  group: 'edit' | 'nudge' | 'nav' | 'util';
};

function OverflowMenu({ items }: { items: OverflowItem[] }) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  if (items.length === 0) return null;
  const groups: Array<OverflowItem['group']> = ['edit', 'nudge', 'nav', 'util'];
  const nonEmptyGroups = groups
    .map((group) => ({ group, items: items.filter((item) => item.group === group) }))
    .filter((entry) => entry.items.length > 0);

  return (
    <DropdownMenu
      open={menuOpen}
      onOpenChange={(next) => {
        setMenuOpen(next);
        if (next) setTipOpen(false);
      }}
    >
      <Tooltip open={!menuOpen && tipOpen} onOpenChange={setTipOpen}>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="h-7 w-7 shrink-0 px-0 has-[>svg]:px-0 text-muted-foreground hover:text-foreground"
                  aria-label={t('segments.actions.more')}
                />
              }
            />
          }
        >
          <MoreHorizontal className="size-4" />
        </TooltipTrigger>
        <TooltipContent side="top">{t('segments.actions.more')}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" side="top" className="min-w-56">
        {nonEmptyGroups.map((entry, groupIdx) => (
          <React.Fragment key={entry.group}>
            {groupIdx > 0 ? <DropdownMenuSeparator /> : null}
            {entry.items.map((action) => {
              const keys = shortcutKeys(action.shortcut);
              return (
                <DropdownMenuItem
                  key={action.shortcut}
                  disabled={action.disabled}
                  aria-keyshortcuts={ariaKeyShortcuts(keys)}
                  onClick={action.onSelect}
                  className="text-xs"
                >
                  {action.checked != null ? (
                    <Check className={cn('size-3.5', !action.checked && 'invisible')} aria-hidden />
                  ) : null}
                  <span>{action.label}</span>
                  <DropdownMenuShortcut>{formatKeycap(keys.split(' / ')[0])}</DropdownMenuShortcut>
                </DropdownMenuItem>
              );
            })}
          </React.Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Compact inline save & action feedback pill on the far right of the playback bar. */
export function SegmentStatusPill({
  className,
  showNoticePill = true,
}: {
  className?: string;
  showNoticePill?: boolean;
}) {
  const { t } = useTranslation();
  const segments = useLeRobotSegments();
  const noticeText = useNoticeText();
  const save = segments.saveState;
  const notice = segments.notice;
  const text = noticeText(notice);
  const saveText =
    save && save.kind !== 'idle'
      ? save.message
        ? `${t(`segments.save.${save.kind}`)} · ${save.message}`
        : t(`segments.save.${save.kind}`)
      : null;

  return (
    <div
      className={cn(
        'flex min-w-0 items-center justify-end gap-1.5 text-[11px] leading-none',
        className,
      )}
      role="status"
      aria-live="polite"
      data-testid="lerobot-segment-status"
    >
      {text ? (
        <span
          className={cn(
            showNoticePill || notice?.tone === 'error'
              ? 'min-w-0 max-w-48 truncate rounded-md px-1.5 py-1'
              : 'sr-only',
            notice?.tone === 'error'
              ? 'bg-destructive/10 text-destructive'
              : 'bg-muted/60 text-muted-foreground',
          )}
          title={text}
        >
          {text}
        </span>
      ) : null}
      {notice?.undo && segments.canUndo ? (
        <Button
          type="button"
          size="xs"
          variant="link"
          className="h-5 shrink-0 px-0.5 text-[11px]"
          onClick={() => segments.undo()}
        >
          {t('segments.actions.undo')}
        </Button>
      ) : null}
      {saveText ? (
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 font-medium',
            save?.kind === 'refused' || save?.kind === 'offline'
              ? 'bg-destructive/10 text-destructive'
              : save?.kind === 'saved'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-muted-foreground',
          )}
          title={saveText}
        >
          {save?.kind === 'saving' ? (
            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
          ) : save?.kind === 'saved' ? (
            <Check className="size-3" aria-hidden />
          ) : null}
          <span className="max-w-28 truncate">{saveText}</span>
        </span>
      ) : null}
      {save?.actions?.map((action) => (
        <Button
          key={action.id}
          type="button"
          size="xs"
          variant="outline"
          className="h-6 shrink-0 px-2 text-[11px]"
          onClick={action.onSelect}
        >
          {action.label}
        </Button>
      ))}
    </div>
  );
}

/**
 * Single-row quick-action bar for segment and subtask annotation.
 * Lives directly inside the bottom playback bar: crisp grouped icon buttons,
 * shortcut keycaps in hover tooltips (zero visual clutter), and responsive
 * overflow into `⋯` so it never wraps onto a second line.
 */
export const SegmentActionBar: React.FC = () => {
  const { t } = useTranslation();
  const { info, getFrameIndex } = useLeRobotData();
  const { setPlaying } = useLeRobotPlayback();
  const segments = useLeRobotSegments();
  const { beginPendingRange } = useLeRobotSubtask();
  const { setSubtaskDialogOpen } = useLeRobotUi();
  const barRef = useRef<HTMLDivElement>(null);

  const fps = info?.fps || 30;
  const framesPerSecond = Math.max(1, Math.round(fps));
  const selected = segments.selected;
  const segment = selected?.segment ?? null;
  const editable = segments.canEdit && Boolean(segment) && !segment?.readOnly;
  const structureEditable = segments.canEditStructure && Boolean(segment) && !segment?.readOnly;
  const display = segment ? shownReviewDisplay(segment, segments.segmentReview) : null;
  const hasReviewCta = segments.canEdit && segments.segmentReview;
  const { density, showConfirmAllInline, showNoticePill } = useBarLayout(
    barRef,
    hasReviewCta,
    segments.canEditStructure,
  );

  const startSubtask = () => {
    segments.setSubtaskStart(getFrameIndex());
    segments.showNotice('segments.notice.subtaskStartSet');
  };

  const endSubtask = () => {
    const start = segments.subtaskStart;
    if (start == null) {
      segments.showNotice('segments.notice.subtaskStartFirst', undefined, 'error');
      return;
    }
    setPlaying(false);
    if (beginPendingRange(start, getFrameIndex())) {
      segments.setSubtaskStart(null);
      segments.clearNotice();
      setSubtaskDialogOpen(true);
    } else {
      segments.showNotice('segments.notice.subtaskInvalid', undefined, 'error');
    }
  };

  const showSetInOutInline = density === 'full';
  const showSubtaskInline = density === 'full';
  const showHistoryInline = density !== 'compact';
  const showLoopInline = density !== 'compact';
  const showKeysInline = density !== 'compact';

  const overflowItems: OverflowItem[] = [
    ...(segments.canEditStructure && !showSetInOutInline
      ? [
          {
            shortcut: 'setIn' as const,
            label: t('segments.actions.setIn'),
            onSelect: () => segments.setEdgeAtPlayhead('start'),
            disabled: !structureEditable,
            group: 'edit' as const,
          },
          {
            shortcut: 'setOut' as const,
            label: t('segments.actions.setOut'),
            onSelect: () => segments.setEdgeAtPlayhead('end'),
            disabled: !structureEditable,
            group: 'edit' as const,
          },
        ]
      : []),
    ...(segments.canEdit && segments.canEditSubtasks && !showSubtaskInline
      ? [
          {
            shortcut: 'subtaskStart' as const,
            label: t('segments.actions.subtaskStart'),
            onSelect: startSubtask,
            checked: segments.subtaskStart != null,
            group: 'edit' as const,
          },
          {
            shortcut: 'subtaskEnd' as const,
            label: t('segments.actions.subtaskEnd'),
            onSelect: endSubtask,
            disabled: segments.subtaskStart == null,
            group: 'edit' as const,
          },
        ]
      : []),
    ...(structureEditable
      ? [
          {
            shortcut: 'nudgeBack' as const,
            label: t('segments.actions.nudgeBack'),
            onSelect: () => segments.nudgeEdgeNearPlayhead(-1),
            group: 'nudge' as const,
          },
          {
            shortcut: 'nudgeForward' as const,
            label: t('segments.actions.nudgeForward'),
            onSelect: () => segments.nudgeEdgeNearPlayhead(1),
            group: 'nudge' as const,
          },
          {
            shortcut: 'nudgeBackSecond' as const,
            label: t('segments.actions.nudgeBackSecond'),
            onSelect: () => segments.nudgeEdgeNearPlayhead(-framesPerSecond),
            group: 'nudge' as const,
          },
          {
            shortcut: 'nudgeForwardSecond' as const,
            label: t('segments.actions.nudgeForwardSecond'),
            onSelect: () => segments.nudgeEdgeNearPlayhead(framesPerSecond),
            group: 'nudge' as const,
          },
        ]
      : []),
    {
      shortcut: 'nextUncovered',
      label: t('segments.actions.nextUncovered'),
      onSelect: segments.jumpToNextUncovered,
      group: 'nav',
    },
    ...(!showLoopInline
      ? [
          {
            shortcut: 'loop' as const,
            label: t('segments.actions.loop'),
            onSelect: segments.toggleLoop,
            checked: segments.loop,
            group: 'nav' as const,
          },
        ]
      : []),
    ...(segments.canEdit && !showHistoryInline
      ? [
          {
            shortcut: 'undo' as const,
            label: t('segments.actions.undo'),
            onSelect: segments.undo,
            disabled: !segments.canUndo,
            group: 'util' as const,
          },
          {
            shortcut: 'redo' as const,
            label: t('segments.actions.redo'),
            onSelect: segments.redo,
            disabled: !segments.canRedo,
            group: 'util' as const,
          },
        ]
      : []),
    ...(hasReviewCta && !showConfirmAllInline
      ? [
          {
            shortcut: 'confirmAll' as const,
            label: t('segments.actions.confirmAll'),
            onSelect: () =>
              segments.toReviewInView.length === 0
                ? segments.showNotice('segments.notice.noneToReview')
                : segments.setConfirmAllOpen(true),
            disabled: segments.toReviewInView.length === 0,
            group: 'util' as const,
          },
        ]
      : []),
    ...(!showKeysInline
      ? [
          {
            shortcut: 'help' as const,
            label: t('segments.actions.help'),
            onSelect: () => segments.setShortcutSheetOpen(true),
            group: 'util' as const,
          },
        ]
      : []),
  ];

  const markingSubtask = segments.subtaskStart != null;
  const showEditGroup =
    segments.canEditStructure ||
    (segments.canEdit && segments.canEditSubtasks && showSubtaskInline);
  const totalSegments = useMemo(
    () =>
      Object.values(segments.doc.episodes).reduce(
        (sum, episode) => sum + (episode?.segments.length ?? 0),
        0,
      ),
    [segments.doc.episodes],
  );
  const showSegmentNav = !(segments.structureReadOnly && totalSegments <= 1);
  const showNavGroup = showSegmentNav || showLoopInline;

  return (
    <div
      ref={barRef}
      className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5"
      data-testid="lerobot-segment-actions"
      data-density={density}
    >
      {showEditGroup ? (
        <div
          role="group"
          aria-label={t('segments.title')}
          className="flex shrink-0 items-center gap-0.5"
        >
          {segments.canEditStructure ? (
            <>
              <QuickActionButton
                shortcut="new"
                label={t('segments.actions.new')}
                icon={<Plus className="size-3.5" />}
                onClick={segments.createAtPlayhead}
              />
              {showSetInOutInline ? (
                <>
                  <QuickActionButton
                    shortcut="setIn"
                    label={t('segments.actions.setIn')}
                    icon={<ArrowLeftToLine className="size-3.5" />}
                    onClick={() => segments.setEdgeAtPlayhead('start')}
                    disabled={!structureEditable}
                  />
                  <QuickActionButton
                    shortcut="setOut"
                    label={t('segments.actions.setOut')}
                    icon={<ArrowRightToLine className="size-3.5" />}
                    onClick={() => segments.setEdgeAtPlayhead('end')}
                    disabled={!structureEditable}
                  />
                </>
              ) : null}
              <QuickActionButton
                shortcut="split"
                label={t('segments.actions.split')}
                icon={<Scissors className="size-3.5" />}
                onClick={segments.splitAtPlayhead}
                disabled={segments.episodeSegments.length === 0}
              />
              <QuickActionButton
                shortcut="merge"
                label={t('segments.actions.merge')}
                icon={<Merge className="size-3.5" />}
                onClick={segments.mergeWithNext}
                disabled={!structureEditable}
              />
            </>
          ) : null}
          {segments.canEditSubtasks && showSubtaskInline ? (
            markingSubtask ? (
              <QuickActionButton
                shortcut="subtaskEnd"
                label={t('segments.actions.subtaskEnd')}
                icon={<BookmarkCheck className="size-3.5" />}
                onClick={endSubtask}
                highlighted
              />
            ) : (
              <QuickActionButton
                shortcut="subtaskStart"
                label={t('segments.actions.subtaskStart')}
                icon={<BookmarkPlus className="size-3.5" />}
                onClick={startSubtask}
              />
            )
          ) : null}
          {segments.canEditStructure ? (
            <QuickActionButton
              shortcut="delete"
              label={t('segments.actions.delete')}
              icon={<Trash2 className="size-3.5" />}
              onClick={segments.deleteSelected}
              disabled={!structureEditable}
              destructive
            />
          ) : null}
        </div>
      ) : null}

      {showEditGroup && showNavGroup ? (
        <span className="mx-1 h-4 w-px shrink-0 bg-border/80" aria-hidden />
      ) : null}

      {/* Navigation & Loop group */}
      {showNavGroup ? (
        <div className="flex shrink-0 items-center gap-0.5">
          {showSegmentNav ? (
            <>
              <QuickActionButton
                shortcut="previous"
                label={t('segments.actions.previous')}
                icon={<SkipBack className="size-3.5" />}
                onClick={() => segments.selectRelative(-1)}
              />
              <QuickActionButton
                shortcut="next"
                label={t('segments.actions.next')}
                icon={<SkipForward className="size-3.5" />}
                onClick={() => segments.selectRelative(1)}
              />
            </>
          ) : null}
          {showLoopInline ? (
            <QuickActionButton
              shortcut="loop"
              label={t('segments.actions.loop')}
              icon={<Repeat className="size-3.5" />}
              onClick={segments.toggleLoop}
              pressed={segments.loop}
            />
          ) : null}
        </div>
      ) : null}

      {/* History, Overflow & Shortcuts */}
      <span className="mx-1 h-4 w-px shrink-0 bg-border/80" aria-hidden />
      <div className="flex shrink-0 items-center gap-0.5">
        {segments.canEdit && showHistoryInline ? (
          <>
            <QuickActionButton
              shortcut="undo"
              label={t('segments.actions.undo')}
              icon={<Undo2 className="size-3.5" />}
              onClick={segments.undo}
              disabled={!segments.canUndo}
            />
            <QuickActionButton
              shortcut="redo"
              label={t('segments.actions.redo')}
              icon={<Redo2 className="size-3.5" />}
              onClick={segments.redo}
              disabled={!segments.canRedo}
            />
          </>
        ) : null}
        <OverflowMenu items={overflowItems} />
        {showKeysInline ? (
          <QuickActionButton
            shortcut="help"
            label={t('segments.actions.help')}
            icon={<Keyboard className="size-3.5" />}
            onClick={() => segments.setShortcutSheetOpen(true)}
          />
        ) : null}
      </div>

      {/* Optional Review Confirm CTA (when segmentReview={true}) */}
      {hasReviewCta ? (
        <>
          <span className="mx-1 h-4 w-px shrink-0 bg-border/80" aria-hidden />
          <div className="flex shrink-0 items-center gap-1">
            {showConfirmAllInline ? (
              <QuickActionButton
                shortcut="confirmAll"
                label={t('segments.actions.confirmAll')}
                icon={null}
                onClick={() =>
                  segments.toReviewInView.length === 0
                    ? segments.showNotice('segments.notice.noneToReview')
                    : segments.setConfirmAllOpen(true)
                }
                disabled={segments.toReviewInView.length === 0}
                variant="outline"
                showLabel
              />
            ) : null}
            <QuickActionButton
              shortcut="confirm"
              label={t('segments.actions.confirm')}
              icon={<Check className="size-3.5" />}
              onClick={segments.confirmSelected}
              disabled={!editable || display !== 'to_review'}
              variant="default"
              showLabel={density !== 'compact'}
            />
          </div>
        </>
      ) : null}

      {/* Inline status / save badge: never crushes notice text to 1 char in tight widths */}
      <SegmentStatusPill
        className="ml-auto pl-2"
        showNoticePill={
          showNoticePill &&
          !(markingSubtask && segments.notice?.key === 'segments.notice.subtaskStartSet')
        }
      />
    </div>
  );
};
