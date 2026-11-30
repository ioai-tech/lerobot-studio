import { createContext, useContext, useEffect } from 'react';
import { cameraDisplayName } from '@/core';
import type {
  LeRobotInfo,
  EpisodeMetadata,
  FrameData,
  PlaybackMode,
  LeRobotVersionCapability,
  EpisodeTrimRange,
} from '@/core';
import type { LeRobotDataLoader } from '@/platform';
import type { NumericalColumnMap } from '@/platform';
import type { DataSource } from '@/platform';
import type { ParquetImageServiceImpl } from '@/platform';
import type {
  PendingSelection,
  ValidationReport,
  SubtaskSegment,
  SubtaskCoverage,
  SubtaskTable,
} from '@/core';
import type { PendingSubtaskRange } from './useSubtaskAnnotation';
import type { PlaybackClock } from '../services/PlaybackClock';
import type { SegmentAnnotationState } from './useSegmentAnnotation';

// 帧索引订阅者回调类型
export type FrameIndexSubscriber = (frameIndex: number) => void;

/** RawPanel 等仅需数据与订阅的组件使用，避免播放状态变化触发重渲染 */
export interface LeRobotDataContextType {
  info: LeRobotInfo | null;
  versionCapability: LeRobotVersionCapability | null;
  isReadOnly: boolean;
  featureData: Record<string, unknown[]>;
  subscribeFeature: (featureName: string) => Promise<void>;
  unsubscribeFeature: (featureName: string) => void;
  subscribeFrameIndex: (callback: FrameIndexSubscriber) => () => void;
  getFrameIndex: () => number;
  dataLoader: LeRobotDataLoader | null;
  /** Isolated per LeRobotDataProvider; never use the deprecated module singleton in UI code. */
  imageService: ParquetImageServiceImpl;
  episodes: EpisodeMetadata[];
  tasks: Record<number, string>;
  subtasks: SubtaskTable;
  lastValidationReport: ValidationReport | null;
  initialize: (dataSource: DataSource | FileSystemDirectoryHandle) => Promise<void>;
  reset: () => Promise<void>;
  clearError: () => void;
  error: string | null;
  /** The original failure behind `error` (for example a named read failure), when there is one. */
  getErrorCause: () => unknown;
  /**
   * Load the selected episode again when its load failed (`error` names why);
   * returns false when no episode load failed, so there is nothing to retry.
   */
  retryEpisode: () => boolean;
  /** The selected episode, when its load failed (`error` names why); `null` otherwise. */
  failedEpisode: number | null;
  /** Bumped by `retryEpisode`: a panel whose file failed requests it again. */
  loadAttempt: number;
  isLoading: boolean;
  /** Open this selection once its episode loads (deep link, data-source swap); `null` drops it. */
  setPendingSelection: (selection: PendingSelection | null) => void;
  /** The selection still waiting to land, if any. */
  getPendingSelection: () => PendingSelection | null;
  /** True while a selection waits for its episode (playback holds; selection reports wait). */
  hasPendingSelection: () => boolean;
  /**
   * Whether the episode now loaded should play: true once after a selection
   * made while playing (selecting keeps the play state; nothing starts on its own).
   */
  takeResumeAfterSelect: () => boolean;
  /** Called whenever no selection is pending any more (it landed or was dropped); returns the unsubscribe. */
  subscribeSelectionSettled: (listener: () => void) => () => void;
}

/** Episode / export selection — changes shouldn't re-render video panels */
export interface LeRobotSelectionContextType {
  selectedEpisodeIndex: number | null;
  selectedEpisodeIndices: Set<number>;
  toggleEpisodeSelection: (index: number) => void;
  setSelectedEpisodeIndices: (indices: Set<number>) => void;
  selectAllInList: (indices: number[]) => void;
  clearEpisodeSelection: () => void;
  deletedEpisodes: Set<number>;
  modifiedEpisodes: Map<number, Partial<EpisodeMetadata>>;
  effectiveEpisodes: EpisodeMetadata[];
  episodesForExport: EpisodeMetadata[];
  editEpisodeTask: (episodeIndex: number, newTask: string) => void;
  deleteEpisode: (episodeIndex: number) => void;
  restoreEpisode: (episodeIndex: number) => void;
  getEffectiveEpisode: (episode: EpisodeMetadata) => EpisodeMetadata;
  selectEpisode: (index: number) => Promise<boolean>;
}

/** 播放控制、帧与 chart 数据 */
export interface LeRobotPlaybackContextType {
  /** The one playback time owner; cameras follow it. */
  clock: PlaybackClock;
  currentFrames: FrameData[];
  chartData: NumericalColumnMap;
  /**
   * Chart columns of the selected episode still being read (they arrive in
   * batches, the top chart group first); empty when every column is in.
   */
  pendingChartColumns: readonly string[];
  currentFrameIndex: number;
  isPlaying: boolean;
  playbackMode: PlaybackMode;
  playbackSpeed: number;
  setFrameIndex: (index: number) => void;
  togglePlay: () => void;
  setPlaying: (target: boolean) => void;
  seek: (offset: number) => void;
  setPlaybackMode: (mode: PlaybackMode) => void;
  setPlaybackSpeed: (speed: number) => void;
}

export interface LeRobotSubtaskContextType {
  canAnnotate: boolean;
  currentSegments: SubtaskSegment[];
  knownLabels: string[];
  coverage: SubtaskCoverage;
  pendingRange: PendingSubtaskRange | null;
  endAtPlayhead: (frameIndex: number) => boolean;
  beginPendingRange: (startFrame: number, endFrame: number) => boolean;
  cancelPending: () => void;
  clearPendingAnnotation: () => void;
  commitPending: (label: string, range?: PendingSubtaskRange | null) => void;
  updateSegment: (index: number, segment: SubtaskSegment) => void;
  replaceEpisodeSegments: (segments: SubtaskSegment[]) => boolean;
  removeSegment: (index: number) => void;
}

export type TrimPreviewHandlers = {
  returnFromPreview: () => void;
  cancelPreview: () => void;
};

/** Presentation-only UI state (dialogs), kept out of domain contexts */
export interface LeRobotUiContextType {
  trimSuggestion: { episodeIndex: number; range: EpisodeTrimRange } | null;
  setTrimSuggestion: (suggestion: { episodeIndex: number; range: EpisodeTrimRange } | null) => void;
  returnFromTrimPreview: () => void;
  cancelTrimPreview: () => void;
  setTrimPreviewHandlers: (handlers: TrimPreviewHandlers | null) => void;
  healthDialogOpen: boolean;
  setHealthDialogOpen: (open: boolean) => void;
  subtaskDialogOpen: boolean;
  setSubtaskDialogOpen: (open: boolean) => void;
  /** Episode/subtask mutation chrome. Off by default; pause-to-label is gated on this. */
  episodeEditMode: boolean;
  setEpisodeEditMode: (open: boolean) => void;
}

/**
 * @deprecated Prefer useLeRobotData / useLeRobotPlayback / useLeRobotSelection / useLeRobotUi.
 * Aggregated context re-renders on any domain change.
 */
export interface LeRobotContextType
  extends
    LeRobotDataContextType,
    LeRobotSelectionContextType,
    LeRobotPlaybackContextType,
    LeRobotSubtaskContextType,
    LeRobotUiContextType {}

export const LeRobotContext = createContext<LeRobotContextType | null>(null);
export const LeRobotDataContext = createContext<LeRobotDataContextType | null>(null);
export const LeRobotPlaybackContext = createContext<LeRobotPlaybackContextType | null>(null);
export const LeRobotSelectionContext = createContext<LeRobotSelectionContextType | null>(null);
export const LeRobotUiContext = createContext<LeRobotUiContextType | null>(null);
export const LeRobotSubtaskContext = createContext<LeRobotSubtaskContextType | null>(null);
/** Segments, review state, selection and change operations. */
export type LeRobotSegmentContextType = SegmentAnnotationState;
export const LeRobotSegmentContext = createContext<LeRobotSegmentContextType | null>(null);

/** @deprecated Prefer domain hooks (useLeRobotData / useLeRobotPlayback / useLeRobotSelection). */
export const useLeRobot = () => {
  const context = useContext(LeRobotContext);
  if (!context) throw new Error('useLeRobot must be used within LeRobotDataProvider');
  return context;
};

export const useLeRobotData = () => {
  const context = useContext(LeRobotDataContext);
  if (!context) throw new Error('useLeRobotData must be used within LeRobotDataProvider');
  return context;
};

export const useLeRobotPlayback = () => {
  const context = useContext(LeRobotPlaybackContext);
  if (!context) throw new Error('useLeRobotPlayback must be used within LeRobotDataProvider');
  return context;
};

export const useLeRobotSelection = () => {
  const context = useContext(LeRobotSelectionContext);
  if (!context) throw new Error('useLeRobotSelection must be used within LeRobotDataProvider');
  return context;
};

export const useLeRobotUi = () => {
  const context = useContext(LeRobotUiContext);
  if (!context) throw new Error('useLeRobotUi must be used within LeRobotDataProvider');
  return context;
};

export const useLeRobotSubtask = () => {
  const context = useContext(LeRobotSubtaskContext);
  if (!context) throw new Error('useLeRobotSubtask must be used within LeRobotDataProvider');
  return context;
};

export const useLeRobotSegments = () => {
  const context = useContext(LeRobotSegmentContext);
  if (!context) throw new Error('useLeRobotSegments must be used within LeRobotDataProvider');
  return context;
};

/** Host display names of camera features, keyed by feature key (`cameraLabels`). */
export const LeRobotCameraLabelsContext = createContext<
  Readonly<Record<string, string>> | undefined
>(undefined);

/** Host stills of camera features, keyed by feature key (`cameraPosters`). */
export const LeRobotCameraPostersContext = createContext<
  Readonly<Record<string, string>> | undefined
>(undefined);

/** The host's still of one camera, if any. */
export const useCameraPoster = (featureKey: string): string | undefined =>
  useContext(LeRobotCameraPostersContext)?.[featureKey];

/** How a camera is named for people. */
export interface CameraName {
  /** The host's label, else the last part of the key. */
  name: string;
  /** The feature key while a host label stands in for it (tooltips, technical details). */
  key?: string;
}

function cameraNameOf(
  featureKey: string,
  labels: Readonly<Record<string, string>> | undefined,
): CameraName {
  const name = cameraDisplayName(featureKey, labels);
  return name === cameraDisplayName(featureKey) ? { name } : { name, key: featureKey };
}

/** Names cameras (several keys per render). */
export const useCameraNamer = (): ((featureKey: string) => CameraName) => {
  const labels = useContext(LeRobotCameraLabelsContext);
  return (featureKey) => cameraNameOf(featureKey, labels);
};

/** The name of one camera. */
export const useCameraName = (featureKey: string): CameraName =>
  cameraNameOf(featureKey, useContext(LeRobotCameraLabelsContext));

/** A layout panel as naming needs it (structural: the entry imports no dockview). */
interface NamedPanel {
  readonly title?: string;
  readonly params?: { readonly featureKey?: unknown };
  readonly api: { setTitle(title: string): void };
}

/**
 * The name of the feature a layout panel shows (null for a panel without one).
 * The panel's own title follows it: the layout names the panel's region with
 * that title, so the region is announced as the tab reads (host `cameraLabels`).
 */
export const usePanelCameraName = (panel: NamedPanel | undefined): CameraName | null => {
  const labels = useContext(LeRobotCameraLabelsContext);
  const featureKey = panel?.params?.featureKey;
  const camera = typeof featureKey === 'string' ? cameraNameOf(featureKey, labels) : null;
  const name = camera?.name;
  useEffect(() => {
    if (name && panel && panel.title !== name) panel.api.setTitle(name);
  }, [name, panel]);
  return camera;
};
