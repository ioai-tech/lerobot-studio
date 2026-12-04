/**
 * Show the playback skeleton only before the episode's frames arrive. Once
 * `totalFrames > 0`, the transport bar hydrates immediately instead of staying
 * blocked on background column batches, subtasks, or slow secondary cameras.
 */
export function shouldShowPlaybackSkeleton(state: {
  totalFrames: number;
  isLoading: boolean;
  hasActiveTask: boolean;
}): boolean {
  return state.totalFrames === 0 && (state.isLoading || state.hasActiveTask);
}
