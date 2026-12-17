import {
  frameToInTime,
  frameToOutTime,
  inTimeToFrame,
  outTimeToFrame,
  type SegmentSubtask,
} from '@/core';

export interface SubtaskDraftValidationInput {
  label: string;
  /** Host display hint for an empty label (e.g. other-locale text); permits time-only edits without re-typing. */
  labelHint?: string;
  inText: string;
  outText: string;
  fps: number;
  minFrame: number;
  maxFrame: number;
  existingSubtasks: readonly SegmentSubtask[];
  /**
   * Original integer start frame before editing; preserved losslessly when
   * `inText` still matches `frameToInTime(originalStartFrame, fps)` (important at >100 fps).
   */
  originalStartFrame?: number;
  /**
   * Original integer end frame before editing; preserved losslessly when
   * `outText` still matches `frameToOutTime(originalEndFrame, fps)` (important at >100 fps).
   */
  originalEndFrame?: number;
}

export type SubtaskDraftValidationResult =
  | { ok: true; label: string; startFrame: number; endFrame: number }
  | {
      ok: false;
      field: 'label' | 'in' | 'out' | 'range';
      code: 'LABEL_REQUIRED' | 'TIME_INVALID' | 'RANGE_INVALID' | 'OUT_OF_BOUNDS' | 'OVERLAP';
      overlapLabel?: string;
    };

/** Resolve `In` / `Out` text to frames while preserving untouched original frames at >100 fps. */
export function resolveSubtaskDraftFrames(input: {
  inText: string;
  outText: string;
  fps: number;
  originalStartFrame?: number;
  originalEndFrame?: number;
}): { startFrame: number | null; endFrame: number | null } {
  const rate = input.fps > 0 ? input.fps : 30;
  const startFrame =
    input.originalStartFrame != null &&
    input.inText.trim() === frameToInTime(input.originalStartFrame, rate)
      ? input.originalStartFrame
      : inTimeToFrame(input.inText, rate);
  const endFrame =
    input.originalEndFrame != null &&
    input.outText.trim() === frameToOutTime(input.originalEndFrame, rate)
      ? input.originalEndFrame
      : outTimeToFrame(input.outText, rate);
  return { startFrame, endFrame };
}

/** Pure validator for `EditSubtaskDialog` so time-range, bounds, and overlap rules are unit-testable. */
export function validateSubtaskDraft(
  input: SubtaskDraftValidationInput,
): SubtaskDraftValidationResult {
  const label = input.label.trim();
  const hasHint = Boolean(input.labelHint?.trim());
  if (!label && !hasHint) {
    return { ok: false, field: 'label', code: 'LABEL_REQUIRED' };
  }
  const { startFrame, endFrame } = resolveSubtaskDraftFrames(input);
  if (startFrame == null) {
    return { ok: false, field: 'in', code: 'TIME_INVALID' };
  }
  if (endFrame == null) {
    return { ok: false, field: 'out', code: 'TIME_INVALID' };
  }
  if (startFrame > endFrame) {
    return { ok: false, field: 'range', code: 'RANGE_INVALID' };
  }
  if (startFrame < input.minFrame || endFrame > input.maxFrame) {
    return { ok: false, field: 'range', code: 'OUT_OF_BOUNDS' };
  }
  const overlap = input.existingSubtasks.find(
    (other) => startFrame <= other.endFrame && other.startFrame <= endFrame,
  );
  if (overlap) {
    return {
      ok: false,
      field: 'range',
      code: 'OVERLAP',
      overlapLabel: overlap.label || overlap.labelHint || undefined,
    };
  }
  return { ok: true, label, startFrame, endFrame };
}
