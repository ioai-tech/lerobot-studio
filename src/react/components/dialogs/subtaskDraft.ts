import { inTimeToFrame, outTimeToFrame, type SegmentSubtask } from '@/core';

export interface SubtaskDraftValidationInput {
  label: string;
  inText: string;
  outText: string;
  fps: number;
  minFrame: number;
  maxFrame: number;
  existingSubtasks: readonly SegmentSubtask[];
}

export type SubtaskDraftValidationResult =
  | { ok: true; label: string; startFrame: number; endFrame: number }
  | {
      ok: false;
      field: 'label' | 'in' | 'out' | 'range';
      code: 'LABEL_REQUIRED' | 'TIME_INVALID' | 'RANGE_INVALID' | 'OUT_OF_BOUNDS' | 'OVERLAP';
      overlapLabel?: string;
    };

/** Pure validator for `EditSubtaskDialog` so time-range, bounds, and overlap rules are unit-testable. */
export function validateSubtaskDraft(
  input: SubtaskDraftValidationInput,
): SubtaskDraftValidationResult {
  const label = input.label.trim();
  if (!label) {
    return { ok: false, field: 'label', code: 'LABEL_REQUIRED' };
  }
  const rate = input.fps > 0 ? input.fps : 30;
  const startFrame = inTimeToFrame(input.inText, rate);
  if (startFrame == null) {
    return { ok: false, field: 'in', code: 'TIME_INVALID' };
  }
  const endFrame = outTimeToFrame(input.outText, rate);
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
