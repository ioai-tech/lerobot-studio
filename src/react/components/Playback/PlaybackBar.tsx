import React, { memo, useMemo, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useLeRobotData,
  useLeRobotPlayback,
  useLeRobotSegments,
  useLeRobotSelection,
  useLeRobotSubtask,
  useLeRobotUi,
} from '../../contexts/LeRobotContext';
import { EpisodeTrimControls } from './EpisodeTrimControls';
import { SegmentTrack } from '../Segments/SegmentTrack';
import { MarkerLanes } from '../Timeline/MarkerLane';
import { OverlayBand } from '../Timeline/OverlayBand';
import { LazySegmentActionBar, LazySegmentInspector } from '../Segments/lazySegments';
import { LazyEditSubtaskDialog } from '../dialogs/lazyDialogs';
import { useLoading } from '../../contexts/LoadingContext';
import {
  episodeTimeDomain,
  frameToInTime,
  overlaySegmentsOfEpisode,
  shouldPlayShownEpisode,
  subtaskLabelHint,
  type FrameData,
} from '@/core';
import { formatTime } from './formatTime';
import { isPlaybackTransportDisabled, shouldShowPlaybackSkeleton } from './playbackReadiness';
import { PlaybackProgressSlider } from './PlaybackProgressSlider';
import { Button, Badge, Tooltip, TooltipTrigger, TooltipContent } from '@/ui';
import {
  Play,
  Pause,
  ChevronLeft,
  ChevronRight,
  ListVideo,
  Repeat1,
  Shuffle,
  BookmarkCheck,
  X,
} from 'lucide-react';
import { formatKeycap } from '../../hooks/formatShortcut';

/**
 * Live tabular timecode & frame counter in the transport bar.
 * Updates DOM textContent directly via `subscribeFrameIndex` (zero React re-renders at 60 fps).
 * Dynamic `minWidth` prevents any horizontal layout jitter at 4-digit frames or 10+ minute durations.
 */
const PlaybackTimecode = memo(function PlaybackTimecode({
  currentFrames,
  fps,
  totalFrames,
  totalTime,
  getFrameIndex,
  subscribeFrameIndex,
}: {
  currentFrames: FrameData[];
  fps: number;
  totalFrames: number;
  totalTime: number;
  getFrameIndex: () => number;
  subscribeFrameIndex: (callback: (frameIndex: number) => void) => () => void;
}) {
  const { t } = useTranslation();
  const timeRef = useRef<HTMLSpanElement>(null);
  const frameRef = useRef<HTMLSpanElement>(null);

  const timeFor = useCallback(
    (idx: number) => {
      const ts = currentFrames[idx]?.timestamp;
      return typeof ts === 'number' ? ts : idx / Math.max(fps, 1);
    },
    [currentFrames, fps],
  );

  // Sync after every commit so a parent re-render during playback never flashes stale frame 0.
  useLayoutEffect(() => {
    const live = totalFrames > 0 ? Math.min(getFrameIndex(), totalFrames - 1) : 0;
    if (timeRef.current) timeRef.current.textContent = formatTime(timeFor(live));
    if (frameRef.current) frameRef.current.textContent = String(live);
  });

  useEffect(() => {
    const sync = (idx: number) => {
      if (timeRef.current) timeRef.current.textContent = formatTime(timeFor(idx));
      if (frameRef.current) frameRef.current.textContent = String(idx);
    };
    const start = totalFrames > 0 ? Math.min(getFrameIndex(), totalFrames - 1) : 0;
    sync(start);
    return subscribeFrameIndex(sync);
  }, [getFrameIndex, subscribeFrameIndex, timeFor, totalFrames]);

  const liveFrame = totalFrames > 0 ? Math.min(getFrameIndex(), totalFrames - 1) : 0;
  const totalTimeText = formatTime(totalTime);
  const timeMinWidth = `${Math.max(7, totalTimeText.length)}ch`;
  const frameMinWidth = `${Math.max(4, String(totalFrames).length)}ch`;

  return (
    <div className="flex shrink-0 items-center gap-2 pl-1">
      <div className="flex items-baseline gap-0.5 whitespace-nowrap" title={t('playback.progress')}>
        <span
          ref={timeRef}
          className="inline-block font-mono text-xs font-semibold tabular-nums text-foreground"
          style={{ minWidth: timeMinWidth }}
        >
          {formatTime(timeFor(liveFrame))}
        </span>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          / {totalTimeText}
        </span>
      </div>
      <div
        className="hidden items-baseline gap-0.5 whitespace-nowrap @min-[640px]/viewer:flex"
        title={`${t('units.frame')} · ${fps} ${t('playback.meta.fps')}`}
      >
        <span
          ref={frameRef}
          data-testid="playback-frame"
          className="inline-block text-right font-mono text-[11px] font-medium tabular-nums text-foreground/85"
          style={{ minWidth: frameMinWidth }}
        >
          {liveFrame}
        </span>
        <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
          / {totalFrames}
        </span>
      </div>
    </div>
  );
});

export interface PlaybackBarProps {
  /**
   * True when the sidebar hosts the segment details inspector.
   * When false and segments are active, PlaybackBar renders a compact inline inspector fallback.
   * @defaultValue true
   */
  hasSidebar?: boolean;
}

export const PlaybackBar: React.FC<PlaybackBarProps> = ({ hasSidebar = true }) => {
  const { t } = useTranslation();
  const {
    currentFrames,
    currentFrameIndex,
    setFrameIndex,
    isPlaying,
    setPlaying,
    playbackMode,
    setPlaybackMode,
    playbackSpeed,
    setPlaybackSpeed,
  } = useLeRobotPlayback();
  const {
    info,
    subscribeFrameIndex,
    getFrameIndex,
    isLoading,
    hasPendingSelection,
    takeResumeAfterSelect,
  } = useLeRobotData();
  const { selectedEpisodeIndex } = useLeRobotSelection();
  const segments = useLeRobotSegments();
  const {
    canAnnotate,
    currentSegments,
    knownLabels,
    pendingRange,
    cancelPending,
    commitPending,
    replaceEpisodeSegments,
    updateSegment,
    endAtPlayhead,
    beginPendingRange,
    removeSegment,
  } = useLeRobotSubtask();
  const {
    subtaskDialogOpen,
    setSubtaskDialogOpen,
    editingSubtaskIndex,
    setEditingSubtaskIndex,
    trimSuggestion,
    setTrimSuggestion,
    returnFromTrimPreview,
    cancelTrimPreview,
  } = useLeRobotUi();
  const suggestion = trimSuggestion?.episodeIndex === selectedEpisodeIndex ? trimSuggestion : null;
  const trimming = !!suggestion;
  const annotationEnabled = canAnnotate && !trimming;
  // Pause-to-label is the standalone flow; a host-controlled viewer labels with Shift+[ / Shift+].
  const pauseToLabel = annotationEnabled && !segments.controlled;
  const trimRange = suggestion?.range;
  const showSegments = !trimming && segments.active;
  const overlaySegments = useMemo(
    () => overlaySegmentsOfEpisode(segments.config.overlaySegments, selectedEpisodeIndex),
    [segments.config.overlaySegments, selectedEpisodeIndex],
  );

  const { tasks } = useLoading();
  const activeTask = tasks.find(
    (task) => task.phase !== 'ready' && task.phase !== 'idle' && task.phase !== 'error',
  );

  const totalFrames = currentFrames.length;
  const fps = info?.fps || 30;

  // The play state of a newly shown episode: opens paused; a selection made while
  // playing keeps playing (shouldPlayShownEpisode).
  const settledIdRef = useRef<string | null>(null);
  const userPausedRef = useRef(false);
  useEffect(() => {
    if (totalFrames <= 0 || isLoading) return;
    const currentId = `${selectedEpisodeIndex}-${totalFrames}`;
    if (settledIdRef.current === currentId) return;
    settledIdRef.current = currentId;
    const resumeRequested = takeResumeAfterSelect();
    if (hasPendingSelection()) return;
    if (
      shouldPlayShownEpisode({
        totalFrames,
        isLoading,
        isPlaying,
        userPaused: userPausedRef.current,
        resumeRequested,
      })
    ) {
      setPlaying(true);
    }
  }, [
    totalFrames,
    isLoading,
    isPlaying,
    setPlaying,
    selectedEpisodeIndex,
    hasPendingSelection,
    takeResumeAfterSelect,
  ]);

  useEffect(() => {
    userPausedRef.current = false;
    setEditingSubtaskIndex(null);
    setSubtaskDialogOpen(false);
  }, [selectedEpisodeIndex, setEditingSubtaskIndex, setSubtaskDialogOpen]);

  useEffect(() => {
    if (isLoading) {
      settledIdRef.current = null;
    }
  }, [isLoading]);

  useEffect(() => {
    if (annotationEnabled) return;
    setEditingSubtaskIndex(null);
    cancelPending();
    setSubtaskDialogOpen(false);
  }, [annotationEnabled, cancelPending, setEditingSubtaskIndex, setSubtaskDialogOpen]);

  const nextMode = () => {
    if (playbackMode === 'sequential') setPlaybackMode('shuffle');
    else if (playbackMode === 'shuffle') setPlaybackMode('loop');
    else setPlaybackMode('sequential');
  };

  // Distinct icon for sequential order (`ListVideo`) so it never duplicates the segment-loop `Repeat` icon.
  const getModeIcon = () => {
    switch (playbackMode) {
      case 'loop':
        return <Repeat1 className="size-3.5" />;
      case 'shuffle':
        return <Shuffle className="size-3.5" />;
      case 'sequential':
        return <ListVideo className="size-3.5" />;
    }
  };

  const speeds = [0.25, 0.5, 1, 2, 4];
  const nextSpeed = () => {
    const idx = speeds.indexOf(playbackSpeed);
    const next = speeds[(idx + 1) % speeds.length];
    setPlaybackSpeed(next);
  };

  const getModeLabel = () => {
    switch (playbackMode) {
      case 'loop':
        return t('playback.mode.loop');
      case 'shuffle':
        return t('playback.mode.shuffle');
      case 'sequential':
        return t('playback.mode.sequential');
    }
  };

  // The end of the time axis: the end of the last frame (segment Out times use the same rule).
  const totalTime = useMemo(() => {
    if (totalFrames === 0) return 0;
    const first = currentFrames[0]?.timestamp;
    return episodeTimeDomain(typeof first === 'number' ? first : 0, totalFrames, fps)[1];
  }, [totalFrames, currentFrames, fps]);

  const handlePlayPauseClick = useCallback(() => {
    if (subtaskDialogOpen) return;
    if (isPlaying) {
      userPausedRef.current = true;
      setEditingSubtaskIndex(null);
      setPlaying(false);
      if (pauseToLabel && endAtPlayhead(getFrameIndex())) {
        setSubtaskDialogOpen(true);
      }
      return;
    }
    userPausedRef.current = false;
    setPlaying(true);
  }, [
    pauseToLabel,
    endAtPlayhead,
    getFrameIndex,
    isPlaying,
    setEditingSubtaskIndex,
    setPlaying,
    setSubtaskDialogOpen,
    subtaskDialogOpen,
  ]);

  useEffect(() => {
    if (!subtaskDialogOpen) return;
    userPausedRef.current = true;
    setPlaying(false);
  }, [subtaskDialogOpen, setPlaying]);

  const endSubtaskFromBanner = () => {
    const start = segments.subtaskStart;
    if (start == null) return;
    setPlaying(false);
    if (beginPendingRange(start, getFrameIndex())) {
      segments.setSubtaskStart(null);
      segments.clearNotice();
      setSubtaskDialogOpen(true);
    } else {
      segments.showNotice('segments.notice.subtaskInvalid', undefined, 'error');
    }
  };

  const cancelSubtaskFromBanner = () => {
    segments.setSubtaskStart(null);
    segments.clearNotice();
  };

  const editingExisting = !pendingRange && editingSubtaskIndex != null;
  const renamedSubtask = editingExisting ? currentSegments[editingSubtaskIndex] : undefined;
  const dialogStartFrame =
    pendingRange?.startFrame ??
    (editingSubtaskIndex != null ? currentSegments[editingSubtaskIndex]?.startFrame : 0) ??
    0;
  const dialogEndFrame =
    pendingRange?.endFrame ??
    (editingSubtaskIndex != null ? currentSegments[editingSubtaskIndex]?.endFrame : 0) ??
    0;
  const dialogOwnerSegment = useMemo(() => {
    if (segments.episodeSegments.length === 0) return null;
    return (
      segments.episodeSegments.find(
        (seg) => dialogStartFrame >= seg.startFrame && dialogEndFrame <= seg.endFrame,
      ) ??
      (segments.selected?.episodeIndex === selectedEpisodeIndex
        ? segments.selected.segment
        : null) ??
      segments.episodeSegments[0]
    );
  }, [
    dialogEndFrame,
    dialogStartFrame,
    segments.episodeSegments,
    segments.selected,
    selectedEpisodeIndex,
  ]);
  const dialogMinFrame = dialogOwnerSegment?.startFrame ?? 0;
  const dialogMaxFrame = dialogOwnerSegment?.endFrame ?? Math.max(0, totalFrames - 1);
  const dialogExistingSubtasks = useMemo(
    () =>
      editingExisting
        ? currentSegments.filter((_, index) => index !== editingSubtaskIndex)
        : currentSegments,
    [currentSegments, editingExisting, editingSubtaskIndex],
  );
  const hideRedundantSegmentTrack =
    segments.structureReadOnly &&
    segments.episodeSegments.length === 1 &&
    segments.episodeSegments[0].startFrame === 0 &&
    segments.episodeSegments[0].endFrame === totalFrames - 1;

  if (totalFrames === 0 && !isLoading && !activeTask) {
    return (
      <div className="flex h-12 items-center justify-center border-t bg-background/60 px-6 text-xs italic text-muted-foreground">
        {t('playback.noData')}
      </div>
    );
  }

  if (shouldShowPlaybackSkeleton({ totalFrames, isLoading, hasActiveTask: Boolean(activeTask) })) {
    return (
      <div
        className="flex flex-col gap-2 border-t bg-background px-3 py-2 text-foreground opacity-60 pointer-events-none animate-pulse motion-reduce:animate-none"
        role="status"
        aria-live="polite"
        aria-label={activeTask?.message || t('common.loading')}
      >
        <div className="h-2 w-full rounded-full bg-muted" />
        <div className="flex h-10 items-center gap-1.5">
          <div className="h-7 w-7 rounded bg-muted" />
          <div className="h-7 w-9 rounded bg-muted" />
          <div className="h-7 w-7 rounded-full bg-muted" />
          <div className="h-10 w-10 rounded-full bg-muted" />
          <div className="h-7 w-7 rounded-full bg-muted" />
          <div className="ml-2 h-4 w-28 rounded bg-muted" />
        </div>
      </div>
    );
  }

  const markingSubtask = showSegments && segments.canEditSubtasks && segments.subtaskStart != null;

  return (
    <div className="shrink-0 border-t border-border bg-background/95 text-foreground select-none">
      {/* Contextual active subtask marking strip: never shifts or overflows the bottom action row */}
      {markingSubtask && segments.subtaskStart != null ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/25 bg-primary/10 px-3 py-1 text-xs"
          data-testid="lerobot-subtask-banner"
        >
          <div className="flex min-w-0 items-center gap-1.5 text-foreground">
            <BookmarkCheck className="size-3.5 shrink-0 text-primary" aria-hidden />
            <span className="truncate font-medium">
              {t('segments.actions.subtaskStart')}{' '}
              <span className="font-mono tabular-nums">
                {frameToInTime(segments.subtaskStart, fps)}
              </span>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="default"
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={endSubtaskFromBanner}
            >
              <span>{t('segments.actions.subtaskEnd')}</span>
              <kbd className="rounded bg-background/85 px-1 font-mono text-[10px] text-foreground">
                {formatKeycap('Shift+]')}
              </kbd>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 w-6 px-0 has-[>svg]:px-0 text-muted-foreground hover:text-foreground"
              aria-label={t('common.cancel', 'Cancel')}
              onClick={cancelSubtaskFromBanner}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </div>
      ) : null}

      {/* Tier 1: Full-width multi-track timeline strip */}
      <div className="px-3 pt-2 pb-1 @max-[640px]/viewer:px-2">
        {trimSuggestion ? (
          <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-2">
            <p className="text-xs text-primary">{t('batchTrim.previewNotice')}</p>
            <Button size="sm" type="button" onClick={() => returnFromTrimPreview()}>
              {t('batchTrim.return')}
            </Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => cancelTrimPreview()}>
              {t('common.cancel')}
            </Button>
          </div>
        ) : null}
        {trimming && selectedEpisodeIndex != null && suggestion ? (
          <EpisodeTrimControls
            range={suggestion.range}
            totalFrames={totalFrames}
            fps={fps}
            disabled={isPlaybackTransportDisabled({ totalFrames, subtaskDialogOpen })}
            getFrameIndex={getFrameIndex}
            onPause={() => {
              userPausedRef.current = true;
              setPlaying(false);
            }}
            onChange={(range) =>
              setTrimSuggestion({
                ...suggestion,
                range: range ?? { startFrame: 0, endFrame: totalFrames - 1 },
              })
            }
            preview
          />
        ) : null}
        <PlaybackProgressSlider
          hideHeader
          trimRange={trimRange}
          currentFrames={currentFrames}
          fps={fps}
          totalFrames={totalFrames}
          totalTime={totalTime}
          initialFrameIndex={currentFrameIndex}
          isDisabled={isPlaybackTransportDisabled({ totalFrames, subtaskDialogOpen })}
          setFrameIndex={setFrameIndex}
          getFrameIndex={getFrameIndex}
          subscribeFrameIndex={subscribeFrameIndex}
          aboveTrack={
            <>
              {!trimming ? (
                <OverlayBand
                  segments={overlaySegments}
                  totalFrames={totalFrames}
                  fps={fps}
                  onSeek={setFrameIndex}
                />
              ) : null}
              {showSegments && !hideRedundantSegmentTrack ? (
                <SegmentTrack
                  segments={segments.episodeSegments}
                  totalFrames={totalFrames}
                  fps={fps}
                  selectedId={segments.selectedSegmentId}
                  editable={segments.canEditStructure}
                  segmentReview={segments.segmentReview}
                  onSelect={segments.selectSegment}
                  onCommitRange={segments.setRange}
                />
              ) : null}
            </>
          }
          besideTrack={<MarkerLanes totalFrames={totalFrames} fps={fps} onSeek={setFrameIndex} />}
          segments={currentSegments}
          segmentBounds={segments.episodeSegments}
          pendingRange={annotationEnabled ? pendingRange : null}
          subtaskStartFrame={showSegments ? segments.subtaskStart : null}
          showEmptySubtaskTrack={
            pauseToLabel || (annotationEnabled && segments.episodeSegments.length > 0)
          }
          editRanges={annotationEnabled && !subtaskDialogOpen}
          knownLabels={knownLabels}
          onReplaceSegments={(next) => {
            replaceEpisodeSegments(next);
          }}
          onDeleteSegment={removeSegment}
          onFillGap={
            annotationEnabled
              ? (startFrame, endFrame, clickFrame) => {
                  let boundedStart = startFrame;
                  let boundedEnd = endFrame;
                  if (segments.episodeSegments.length > 0) {
                    const anchor = clickFrame ?? startFrame;
                    const owner =
                      segments.episodeSegments.find(
                        (seg) => anchor >= seg.startFrame && anchor <= seg.endFrame,
                      ) ??
                      segments.episodeSegments.find(
                        (seg) => seg.startFrame <= endFrame && startFrame <= seg.endFrame,
                      );
                    if (!owner) {
                      segments.showNotice('segments.notice.subtaskOutside', undefined, 'error');
                      return;
                    }
                    boundedStart = Math.max(startFrame, owner.startFrame);
                    boundedEnd = Math.min(endFrame, owner.endFrame);
                    if (boundedStart > boundedEnd) return;
                  }
                  setEditingSubtaskIndex(null);
                  userPausedRef.current = true;
                  setPlaying(false);
                  if (beginPendingRange(boundedStart, boundedEnd)) {
                    setSubtaskDialogOpen(true);
                  }
                }
              : undefined
          }
          onRenameSegment={
            annotationEnabled
              ? (index) => {
                  cancelPending();
                  setEditingSubtaskIndex(index);
                  userPausedRef.current = true;
                  setPlaying(false);
                  setSubtaskDialogOpen(true);
                }
              : undefined
          }
        />
      </div>

      {/* Tier 2: Unified single-row transport + quick-action toolbar */}
      <div
        className="flex min-h-10 flex-nowrap items-center gap-1.5 px-3 pb-1.5 @max-[640px]/viewer:flex-wrap @max-[640px]/viewer:gap-y-1 @max-[640px]/viewer:px-2"
        data-testid="lerobot-playback-bar"
      >
        {/* Left: Playback transport + tabular timecode */}
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className={`h-7 w-7 ${playbackMode !== 'sequential' ? 'bg-primary/10 text-primary' : 'text-muted-foreground'} hover:text-foreground`}
                  onClick={nextMode}
                  disabled={totalFrames === 0}
                  aria-label={t('playback.mode.toggle')}
                />
              }
            >
              {getModeIcon()}
            </TooltipTrigger>
            <TooltipContent side="top">{getModeLabel()}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-7 min-w-9 px-1.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground hover:text-foreground"
                  onClick={nextSpeed}
                  disabled={totalFrames === 0}
                  aria-label={`${t('playback.speed')}: ${playbackSpeed}x`}
                />
              }
            >
              {playbackSpeed}x
            </TooltipTrigger>
            <TooltipContent side="top">{t('playback.speed')}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 rounded-full text-muted-foreground hover:text-foreground"
                  onClick={() => setFrameIndex(Math.max(0, getFrameIndex() - 1))}
                  disabled={isPlaybackTransportDisabled({ totalFrames, subtaskDialogOpen })}
                  aria-label={t('panels.keyboardShortcuts.prevFrame.action')}
                />
              }
            >
              <ChevronLeft className="size-4" />
            </TooltipTrigger>
            <TooltipContent side="top" className="flex items-center">
              <span>{t('panels.keyboardShortcuts.prevFrame.action')}</span>
              <kbd className="ml-2 inline-flex h-4 min-w-4 items-center justify-center rounded border border-border/50 bg-background/15 px-1 font-mono text-[10px] leading-none">
                ←
              </kbd>
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="default"
                  size="icon-lg"
                  className="mx-0.5 h-10 w-10 rounded-full shadow-sm transition-transform hover:scale-[1.03] active:scale-95"
                  onClick={handlePlayPauseClick}
                  disabled={isPlaybackTransportDisabled({ totalFrames, subtaskDialogOpen })}
                  aria-label={t('panels.keyboardShortcuts.playPause.action')}
                  aria-pressed={isPlaying}
                />
              }
            >
              {isPlaying ? (
                <Pause className="size-5 fill-current" />
              ) : (
                <Play className="size-5 translate-x-[1px] fill-current" />
              )}
            </TooltipTrigger>
            <TooltipContent side="top" className="flex items-center">
              <span>
                {pauseToLabel && isPlaying
                  ? t('subtask.pauseToLabel', 'Pause to label')
                  : t('panels.keyboardShortcuts.playPause.action')}
              </span>
              <kbd className="ml-2 inline-flex h-4 items-center justify-center rounded border border-border/50 bg-background/15 px-1 font-mono text-[10px] leading-none">
                Space
              </kbd>
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 rounded-full text-muted-foreground hover:text-foreground"
                  onClick={() => setFrameIndex(Math.min(totalFrames - 1, getFrameIndex() + 1))}
                  disabled={isPlaybackTransportDisabled({ totalFrames, subtaskDialogOpen })}
                  aria-label={t('panels.keyboardShortcuts.nextFrame.action')}
                />
              }
            >
              <ChevronRight className="size-4" />
            </TooltipTrigger>
            <TooltipContent side="top" className="flex items-center">
              <span>{t('panels.keyboardShortcuts.nextFrame.action')}</span>
              <kbd className="ml-2 inline-flex h-4 min-w-4 items-center justify-center rounded border border-border/50 bg-background/15 px-1 font-mono text-[10px] leading-none">
                →
              </kbd>
            </TooltipContent>
          </Tooltip>
        </div>

        <PlaybackTimecode
          currentFrames={currentFrames}
          fps={fps}
          totalFrames={totalFrames}
          totalTime={totalTime}
          getFrameIndex={getFrameIndex}
          subscribeFrameIndex={subscribeFrameIndex}
        />

        {/* Center/Right: Single-row Quick Annotation Action Bar (when segments active) */}
        {showSegments ? (
          <>
            <span
              className="mx-1 h-4 w-px shrink-0 bg-border/80 @max-[640px]/viewer:hidden"
              aria-hidden
            />
            <LazySegmentActionBar />
          </>
        ) : (
          <div className="ml-auto hidden shrink-0 items-center gap-2 @min-[640px]/viewer:flex">
            <Badge
              variant="secondary"
              className="h-5 px-1.5 py-0 font-mono text-[10px] font-medium tabular-nums text-muted-foreground"
              title={t('playback.meta.fps')}
            >
              {fps} fps
            </Badge>
            {info?.codebase_version ? (
              <span
                className="font-mono text-[10px] text-muted-foreground/80"
                title={t('playback.meta.version')}
              >
                {info.codebase_version}
              </span>
            ) : null}
          </div>
        )}
      </div>

      {/* Bounded fallback inspector when a host hides the sidebar (`showSidebar={false}`) */}
      {showSegments && !hasSidebar ? (
        <div className="max-h-44 overflow-y-auto border-t border-border/60 bg-muted/20 px-3 py-2">
          <LazySegmentInspector layout="inline" />
        </div>
      ) : null}

      <LazyEditSubtaskDialog
        open={subtaskDialogOpen}
        onOpenChange={(open) => {
          setSubtaskDialogOpen(open);
          if (!open) {
            cancelPending();
            setEditingSubtaskIndex(null);
          }
        }}
        startFrame={dialogStartFrame}
        endFrame={dialogEndFrame}
        fps={fps}
        minFrame={dialogMinFrame}
        maxFrame={dialogMaxFrame}
        existingSubtasks={dialogExistingSubtasks}
        initialLabel={
          pendingRange
            ? ''
            : ((editingSubtaskIndex != null ? currentSegments[editingSubtaskIndex]?.label : '') ??
              '')
        }
        labelHint={renamedSubtask ? (subtaskLabelHint(renamedSubtask) ?? undefined) : undefined}
        knownLabels={knownLabels}
        onDelete={
          editingExisting && editingSubtaskIndex != null
            ? () => {
                removeSegment(editingSubtaskIndex);
                setEditingSubtaskIndex(null);
              }
            : undefined
        }
        onSave={({ label, startFrame, endFrame }) => {
          if (editingExisting && editingSubtaskIndex != null) {
            updateSegment(editingSubtaskIndex, {
              ...currentSegments[editingSubtaskIndex],
              label,
              startFrame,
              endFrame,
            });
            setEditingSubtaskIndex(null);
            return;
          }
          commitPending(label, { startFrame, endFrame });
        }}
      />
    </div>
  );
};
