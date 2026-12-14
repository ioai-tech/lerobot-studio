import { describe, expect, it } from 'vitest';
import {
  isKeyboardShortcutsBlockedByLoading,
  isPlaybackTransportDisabled,
  shouldShowPlaybackSkeleton,
} from '../src/react/components/Playback/playbackReadiness';

describe('PlaybackBar timeline hydration', () => {
  it('shows the skeleton only while no episode frames are loaded yet', () => {
    expect(
      shouldShowPlaybackSkeleton({ totalFrames: 0, isLoading: true, hasActiveTask: false }),
    ).toBe(true);
    expect(
      shouldShowPlaybackSkeleton({ totalFrames: 0, isLoading: false, hasActiveTask: true }),
    ).toBe(true);
    expect(
      shouldShowPlaybackSkeleton({ totalFrames: 0, isLoading: true, hasActiveTask: true }),
    ).toBe(true);
  });

  it('hydrates immediately once frames exist, even if background loads or cameras are still busy', () => {
    expect(
      shouldShowPlaybackSkeleton({ totalFrames: 1835, isLoading: true, hasActiveTask: true }),
    ).toBe(false);
    expect(
      shouldShowPlaybackSkeleton({ totalFrames: 1, isLoading: true, hasActiveTask: false }),
    ).toBe(false);
    expect(
      shouldShowPlaybackSkeleton({ totalFrames: 100, isLoading: false, hasActiveTask: true }),
    ).toBe(false);
  });

  it('does not show the skeleton when idle with zero frames (shows no-data state instead)', () => {
    expect(
      shouldShowPlaybackSkeleton({ totalFrames: 0, isLoading: false, hasActiveTask: false }),
    ).toBe(false);
  });

  it('keeps transport controls interactive once frames exist, and disables only when empty or modal dialog is open', () => {
    expect(isPlaybackTransportDisabled({ totalFrames: 1835 })).toBe(false);
    expect(isPlaybackTransportDisabled({ totalFrames: 1, subtaskDialogOpen: false })).toBe(false);
    expect(isPlaybackTransportDisabled({ totalFrames: 0 })).toBe(true);
    expect(isPlaybackTransportDisabled({ totalFrames: 1835, subtaskDialogOpen: true })).toBe(true);
  });

  it('blocks keyboard shortcuts only while loading has not yet hydrated frames', () => {
    expect(isKeyboardShortcutsBlockedByLoading({ totalFrames: 0, isLoading: true })).toBe(true);
    expect(isKeyboardShortcutsBlockedByLoading({ totalFrames: 1, isLoading: true })).toBe(false);
    expect(isKeyboardShortcutsBlockedByLoading({ totalFrames: 1835, isLoading: true })).toBe(false);
    expect(isKeyboardShortcutsBlockedByLoading({ totalFrames: 0, isLoading: false })).toBe(false);
    expect(isKeyboardShortcutsBlockedByLoading({ totalFrames: 1835, isLoading: false })).toBe(
      false,
    );
  });
});
