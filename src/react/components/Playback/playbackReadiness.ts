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

/**
 * Once frames are hydrated (`totalFrames > 0`), transport controls (slider,
 * play/pause, frame step, trim) must remain interactive even while background
 * tasks or secondary cameras finish loading; only a missing timeline or an open
 * modal subtask dialog disables them.
 */
export function isPlaybackTransportDisabled(state: {
  totalFrames: number;
  subtaskDialogOpen?: boolean;
}): boolean {
  return state.totalFrames === 0 || Boolean(state.subtaskDialogOpen);
}

/**
 * Block keyboard shortcuts only while loading has not yet hydrated frames
 * (`totalFrames === 0`). Once frames arrive, shortcuts must match the
 * interactive transport bar and segment UI rather than silently dropping keys
 * while background column batches or subtasks finish loading.
 */
export function isKeyboardShortcutsBlockedByLoading(state: {
  totalFrames: number;
  isLoading: boolean;
}): boolean {
  return state.isLoading && state.totalFrames === 0;
}
