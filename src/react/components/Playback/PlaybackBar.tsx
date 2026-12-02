import React, { useMemo, useRef, useEffect, useCallback, useState } from 'react';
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
import { LazySegmentInspector } from '../Segments/lazySegments';
import { LazyEditSubtaskDialog } from '../dialogs/lazyDialogs';
import { useLoading } from '../../contexts/LoadingContext';
import {
  episodeTimeDomain,
  overlaySegmentsOfEpisode,
  shouldPlayShownEpisode,
  subtaskLabelHint,
} from '@/core';
import { PlaybackProgressSlider } from './PlaybackProgressSlider';
import { Button } from '@/ui';
import { Badge } from '@/ui';
import { Separator } from '@/ui';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/ui';
import { Play, Pause, ChevronLeft, ChevronRight, Repeat, Repeat1, Shuffle } from 'lucide-react';

function frameTimeSeconds(timestamp: number | undefined, frameIndex: number, fps: number): number {
  if (typeof timestamp === 'number' && Number.isFinite(timestamp)) return timestamp;
  return frameIndex / Math.max(fps, 1);
}

export const PlaybackBar: React.FC = () => {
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
  const [renameIndex, setRenameIndex] = useState<number | null>(null);

  const { tasks } = useLoading();
  const activeTask = tasks.find(
    (t) => t.phase !== 'ready' && t.phase !== 'idle' && t.phase !== 'error',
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
    // A deep link (or a carried selection) lands on its frame and applies its own play state.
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
    setRenameIndex(null);
    setSubtaskDialogOpen(false);
  }, [selectedEpisodeIndex, setSubtaskDialogOpen]);

  useEffect(() => {
    if (isLoading) {
      settledIdRef.current = null;
    }
  }, [isLoading]);

  useEffect(() => {
    if (annotationEnabled) return;
    setRenameIndex(null);
    cancelPending();
    setSubtaskDialogOpen(false);
  }, [annotationEnabled, cancelPending, setSubtaskDialogOpen]);

  const nextMode = () => {
    if (playbackMode === 'sequential') setPlaybackMode('shuffle');
    else if (playbackMode === 'shuffle') setPlaybackMode('loop');
    else setPlaybackMode('sequential');
  };

  const getModeIcon = () => {
    switch (playbackMode) {
      case 'loop':
        return <Repeat1 className="h-4 w-4" />;
      case 'shuffle':
        return <Shuffle className="h-4 w-4" />;
      case 'sequential':
        return <Repeat className="h-4 w-4" />;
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
      setRenameIndex(null);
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
    setPlaying,
    setSubtaskDialogOpen,
    subtaskDialogOpen,
  ]);

  useEffect(() => {
    if (!subtaskDialogOpen) return;
    userPausedRef.current = true;
    setPlaying(false);
  }, [subtaskDialogOpen, setPlaying]);

  /** The subtask being renamed (not a new range). */
  const renamedSubtask =
    !pendingRange && renameIndex != null ? currentSegments[renameIndex] : undefined;
  const dialogStartFrame =
    pendingRange?.startFrame ??
    (renameIndex != null ? currentSegments[renameIndex]?.startFrame : 0) ??
    0;
  const dialogEndFrame =
    pendingRange?.endFrame ??
    (renameIndex != null ? currentSegments[renameIndex]?.endFrame : 0) ??
    0;

  // Render placeholder if no data and not loading
  if (totalFrames === 0 && !isLoading && !activeTask) {
    return (
      <div className="h-16 border-t bg-background/50 px-6 flex items-center justify-center text-muted-foreground italic text-sm">
        {t('playback.noData')}
      </div>
    );
  }

  // Render skeleton if loading
  if (isLoading || activeTask) {
    return (
      <div
        className="h-16 border-t bg-background text-foreground px-4 flex items-center gap-4 animate-pulse motion-reduce:animate-none pointer-events-none opacity-60"
        role="status"
        aria-live="polite"
        aria-label={activeTask?.message || t('common.loading')}
      >
        <div className="flex items-center gap-1">
          <div className="h-8 w-8 rounded bg-muted" />
          <div className="h-8 w-12 rounded bg-muted" />
          <div className="h-8 w-8 rounded bg-muted" />
          <div className="h-9 w-9 rounded-full bg-muted" />
          <div className="h-8 w-8 rounded bg-muted" />
        </div>
        <Separator orientation="vertical" className="h-8 mx-2 bg-border" />
        <div className="flex-1 flex flex-col justify-center gap-2">
          <div className="flex justify-between">
            <div className="h-3 w-24 bg-muted rounded" />
            <div className="h-3 w-16 bg-muted rounded" />
          </div>
          <div className="h-1.5 w-full bg-muted rounded-full" />
        </div>
        <Separator orientation="vertical" className="h-8 mx-2 bg-border" />
        <div className="flex items-center gap-4">
          <div className="h-8 w-12 bg-muted rounded" />
          <div className="h-8 w-16 bg-muted rounded" />
        </div>
      </div>
    );
  }

  return (
    <div className="shrink-0 border-t bg-background text-foreground">
      <div
        className="min-h-16 px-4 py-2 flex items-center gap-4 @max-[640px]/viewer:flex-wrap @max-[640px]/viewer:gap-x-2 @max-[640px]/viewer:gap-y-1 @max-[640px]/viewer:px-2"
        data-testid="lerobot-playback-bar"
      >
        {/* Left: Navigation Controls */}
        <div className="flex items-center gap-1 @max-[640px]/viewer:order-2 @max-[640px]/viewer:w-full @max-[640px]/viewer:justify-center">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className={`h-8 w-8 ${playbackMode !== 'sequential' ? 'text-primary' : 'text-muted-foreground'} hover:text-foreground`}
                  onClick={nextMode}
                  disabled={isLoading}
                  aria-label={t('playback.mode.toggle')}
                />
              }
            >
              {getModeIcon()}
            </TooltipTrigger>
            <TooltipContent>{getModeLabel()}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2 font-mono text-xs"
                  onClick={nextSpeed}
                  disabled={isLoading || totalFrames === 0}
                  aria-label={t('playback.speed')}
                />
              }
            >
              {playbackSpeed}x
            </TooltipTrigger>
            <TooltipContent>{t('playback.speed')}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => setFrameIndex(Math.max(0, getFrameIndex() - 1))}
                  disabled={isLoading || subtaskDialogOpen}
                  aria-label={t('panels.keyboardShortcuts.prevFrame.action')}
                />
              }
            >
              <ChevronLeft className="h-4 w-4" />
            </TooltipTrigger>
            <TooltipContent>{t('panels.keyboardShortcuts.prevFrame.action')}</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="default"
                  size="icon"
                  className="h-9 w-9 rounded-full transition-all"
                  onClick={handlePlayPauseClick}
                  disabled={isLoading || totalFrames === 0 || subtaskDialogOpen}
                  aria-label={t('panels.keyboardShortcuts.playPause.action')}
                />
              }
            >
              {isPlaying ? (
                <Pause className="h-4 w-4" />
              ) : (
                <Play className="h-4 w-4 fill-current" />
              )}
            </TooltipTrigger>
            <TooltipContent>
              {pauseToLabel && isPlaying
                ? t('subtask.pauseToLabel', 'Pause to label')
                : t('panels.keyboardShortcuts.playPause.action')}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => setFrameIndex(Math.min(totalFrames - 1, getFrameIndex() + 1))}
                  disabled={isLoading || subtaskDialogOpen}
                  aria-label={t('panels.keyboardShortcuts.nextFrame.action')}
                />
              }
            >
              <ChevronRight className="h-4 w-4" />
            </TooltipTrigger>
            <TooltipContent>{t('panels.keyboardShortcuts.nextFrame.action')}</TooltipContent>
          </Tooltip>
        </div>

        <Separator
          orientation="vertical"
          className="h-8 mx-2 bg-border @max-[640px]/viewer:hidden"
        />

        <div className="min-w-0 flex-1 @max-[640px]/viewer:order-1 @max-[640px]/viewer:basis-full">
          {trimSuggestion ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2 px-2">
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
              disabled={isLoading || !!activeTask || subtaskDialogOpen}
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
            trimRange={trimRange}
            currentFrames={currentFrames}
            fps={fps}
            totalFrames={totalFrames}
            totalTime={totalTime}
            initialFrameIndex={currentFrameIndex}
            isDisabled={isLoading || !!activeTask || subtaskDialogOpen}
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
                {showSegments ? (
                  <SegmentTrack
                    segments={segments.episodeSegments}
                    totalFrames={totalFrames}
                    selectedId={segments.selectedSegmentId}
                    editable={segments.canEdit}
                    onSelect={segments.selectSegment}
                    onCommitRange={segments.setRange}
                    segmentReview={segments.segmentReview}
                  />
                ) : null}
              </>
            }
            besideTrack={<MarkerLanes totalFrames={totalFrames} fps={fps} onSeek={setFrameIndex} />}
            segments={currentSegments}
            pendingRange={annotationEnabled ? pendingRange : null}
            editRanges={annotationEnabled && !subtaskDialogOpen}
            knownLabels={knownLabels}
            onReplaceSegments={(next) => {
              replaceEpisodeSegments(next);
            }}
            onDeleteSegment={removeSegment}
            onFillGap={
              annotationEnabled
                ? (startFrame, endFrame) => {
                    setRenameIndex(null);
                    userPausedRef.current = true;
                    setPlaying(false);
                    if (beginPendingRange(startFrame, endFrame)) {
                      setSubtaskDialogOpen(true);
                    }
                  }
                : undefined
            }
            onRenameSegment={
              annotationEnabled
                ? (index) => {
                    cancelPending();
                    setRenameIndex(index);
                    userPausedRef.current = true;
                    setPlaying(false);
                    setSubtaskDialogOpen(true);
                  }
                : undefined
            }
          />
        </div>

        <Separator
          orientation="vertical"
          className="h-8 mx-2 bg-border @max-[640px]/viewer:hidden"
        />

        {/* Right: Meta Info */}
        <div className="flex items-center gap-4 pr-2 @max-[640px]/viewer:hidden">
          <div className="flex flex-col items-end">
            <span className="text-[9px] font-bold text-muted-foreground/60 uppercase tracking-wider">
              {t('playback.meta.fps')}
            </span>
            <Badge variant="secondary" className="text-[10px] h-4.5 px-1 py-0 font-mono">
              {fps}
            </Badge>
          </div>
          <div className="flex flex-col items-end min-w-[60px]">
            <span className="text-[9px] font-bold text-muted-foreground/60 uppercase tracking-wider">
              {t('playback.meta.version')}
            </span>
            <span className="text-[10px] font-mono text-foreground/80">
              {info?.codebase_version || 'N/A'}
            </span>
          </div>
        </div>
        <LazyEditSubtaskDialog
          open={subtaskDialogOpen}
          onOpenChange={(open) => {
            setSubtaskDialogOpen(open);
            if (!open) {
              cancelPending();
              setRenameIndex(null);
            }
          }}
          startFrame={dialogStartFrame}
          endFrame={dialogEndFrame}
          startSeconds={frameTimeSeconds(
            currentFrames[dialogStartFrame]?.timestamp,
            dialogStartFrame,
            fps,
          )}
          endSeconds={frameTimeSeconds(
            currentFrames[dialogEndFrame]?.timestamp,
            dialogEndFrame,
            fps,
          )}
          initialLabel={
            pendingRange
              ? ''
              : ((renameIndex != null ? currentSegments[renameIndex]?.label : '') ?? '')
          }
          labelHint={renamedSubtask ? (subtaskLabelHint(renamedSubtask) ?? undefined) : undefined}
          knownLabels={knownLabels}
          onSave={(label) => {
            if (renameIndex != null && !pendingRange) {
              updateSegment(renameIndex, { ...currentSegments[renameIndex], label });
              setRenameIndex(null);
              return;
            }
            commitPending(label, { startFrame: dialogStartFrame, endFrame: dialogEndFrame });
          }}
        />
      </div>
      {showSegments ? (
        <div className="px-4 pb-2 @max-[640px]/viewer:px-2">
          <LazySegmentInspector />
        </div>
      ) : null}
    </div>
  );
};
