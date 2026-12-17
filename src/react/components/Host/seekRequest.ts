import { frameAtSeconds } from '@/core';

/** Imperative in-place seek request processed whenever `id` changes to a new non-null value. */
export interface LeRobotSeekRequest {
  /** Unique token for this request; changing `id` triggers the seek. */
  id: number | string;
  /** Target 0-based frame index within the episode. Takes precedence over `timeSeconds`. */
  frame?: number;
  /** Target time in seconds (converted via episode FPS when `frame` is omitted). */
  timeSeconds?: number;
  /** Optional dataset `episode_index`; switches episode first if different. */
  episodeIndex?: number;
}

/** Resolve a `LeRobotSeekRequest` to a clamped 0-based frame index. */
export function resolveSeekRequestFrame(
  request: Pick<LeRobotSeekRequest, 'frame' | 'timeSeconds'>,
  fps: number,
  totalFrames: number,
): number {
  if (!(totalFrames > 0)) return 0;
  if (typeof request.frame === 'number' && Number.isFinite(request.frame)) {
    return Math.max(0, Math.min(totalFrames - 1, Math.round(request.frame)));
  }
  if (typeof request.timeSeconds === 'number' && Number.isFinite(request.timeSeconds)) {
    return frameAtSeconds(request.timeSeconds, fps, totalFrames);
  }
  return 0;
}
