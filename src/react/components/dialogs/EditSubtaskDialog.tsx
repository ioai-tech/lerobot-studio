import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import {
  frameToInTime,
  frameToOutTime,
  inTimeToFrame,
  outTimeToFrame,
  type SegmentSubtask,
} from '@/core';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  usePortalContainer,
} from '@/ui';
import { TimeField } from '../Segments/TimeField';
import {
  resolveSubtaskDraftFrames,
  validateSubtaskDraft,
  type SubtaskDraftValidationResult,
} from './subtaskDraft';

export interface EditSubtaskSavePayload {
  label: string;
  startFrame: number;
  endFrame: number;
}

export interface EditSubtaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  startFrame: number;
  endFrame: number;
  /** Frames per second used to format and parse `In` / `Out` timecodes. @defaultValue 30 */
  fps?: number;
  /** Inclusive lower bound (owning segment start frame). @defaultValue 0 */
  minFrame?: number;
  /** Inclusive upper bound (owning segment end frame). */
  maxFrame?: number;
  /** Sibling subtasks to check for overlaps (must exclude the subtask currently being edited). */
  existingSubtasks?: readonly SegmentSubtask[];
  knownLabels: string[];
  initialLabel?: string;
  /** The host's display text for an empty label: the placeholder, never the value. */
  labelHint?: string;
  onSave: (payload: EditSubtaskSavePayload) => void;
  /** When provided (editing an existing subtask), renders a Delete button in the dialog footer. */
  onDelete?: () => void;
}

export const EditSubtaskDialog: React.FC<EditSubtaskDialogProps> = ({
  open,
  onOpenChange,
  startFrame,
  endFrame,
  fps = 30,
  minFrame = 0,
  maxFrame,
  existingSubtasks = [],
  knownLabels,
  initialLabel = '',
  labelHint,
  onSave,
  onDelete,
}) => {
  const { t } = useTranslation();
  const portalContainer = usePortalContainer();
  const rate = fps > 0 ? fps : 30;
  const resolvedMaxFrame = maxFrame ?? Math.max(startFrame, endFrame);

  const [label, setLabel] = useState('');
  const [draftStart, setDraftStart] = useState(startFrame);
  const [draftEnd, setDraftEnd] = useState(endFrame);
  const [error, setError] = useState<string | null>(null);

  const inTextRef = useRef(frameToInTime(startFrame, rate));
  const outTextRef = useRef(frameToOutTime(endFrame, rate));

  useEffect(() => {
    if (open) {
      setLabel(initialLabel);
      setDraftStart(startFrame);
      setDraftEnd(endFrame);
      inTextRef.current = frameToInTime(startFrame, rate);
      outTextRef.current = frameToOutTime(endFrame, rate);
      setError(null);
    }
  }, [open, startFrame, endFrame, initialLabel, rate]);

  const suggestions = useMemo(() => {
    const query = label.trim().toLowerCase();
    if (!query) return knownLabels.slice(0, 8);
    return knownLabels.filter((item) => item.toLowerCase().includes(query)).slice(0, 8);
  }, [knownLabels, label]);

  const describeValidationError = (
    result: Extract<SubtaskDraftValidationResult, { ok: false }>,
  ): string => {
    switch (result.code) {
      case 'LABEL_REQUIRED':
        return t('subtask.labelRequired', 'Enter a name');
      case 'TIME_INVALID':
        return t('segments.inspector.timeInvalid');
      case 'RANGE_INVALID':
        return t('segments.refusal.RANGE_INVALID');
      case 'OUT_OF_BOUNDS':
        return t('subtask.errorOutOfBounds', {
          min: frameToInTime(minFrame, rate),
          max: frameToOutTime(resolvedMaxFrame, rate),
        });
      case 'OVERLAP':
        return result.overlapLabel
          ? t('subtask.errorOverlapNamed', { label: result.overlapLabel })
          : t('segments.refusal.SUBTASK_OVERLAP');
    }
  };

  const commitTime = (edge: 'start' | 'end', text: string): string | null => {
    if (edge === 'start') inTextRef.current = text;
    else outTextRef.current = text;
    const rateCheck = edge === 'start' ? inTimeToFrame(text, rate) : outTimeToFrame(text, rate);
    if (rateCheck == null) return t('segments.inspector.timeInvalid');

    // Validate the combined (In, Out) pair so moving both edges across a neighbor
    // never leaves a stale error stuck on one TimeField once the other edge moves.
    const { startFrame: nextStart, endFrame: nextEnd } = resolveSubtaskDraftFrames({
      inText: inTextRef.current,
      outText: outTextRef.current,
      fps: rate,
      originalStartFrame: startFrame,
      originalEndFrame: endFrame,
    });
    if (nextStart != null) setDraftStart(nextStart);
    if (nextEnd != null) setDraftEnd(nextEnd);

    if (nextStart == null || nextEnd == null) {
      setError(t('segments.inspector.timeInvalid'));
      return null;
    }
    if (nextStart > nextEnd) {
      setError(t('segments.refusal.RANGE_INVALID'));
      return null;
    }
    if (nextStart < minFrame || nextEnd > resolvedMaxFrame) {
      setError(
        t('subtask.errorOutOfBounds', {
          min: frameToInTime(minFrame, rate),
          max: frameToOutTime(resolvedMaxFrame, rate),
        }),
      );
      return null;
    }
    const overlap = existingSubtasks.find(
      (other) => nextStart <= other.endFrame && other.startFrame <= nextEnd,
    );
    if (overlap) {
      const name = overlap.label || overlap.labelHint;
      setError(
        name
          ? t('subtask.errorOverlapNamed', { label: name })
          : t('segments.refusal.SUBTASK_OVERLAP'),
      );
      return null;
    }
    setError(null);
    return null;
  };

  const handleSave = () => {
    const result = validateSubtaskDraft({
      label,
      inText: inTextRef.current,
      outText: outTextRef.current,
      fps: rate,
      minFrame,
      maxFrame: resolvedMaxFrame,
      existingSubtasks,
      originalStartFrame: startFrame,
      originalEndFrame: endFrame,
    });
    if (!result.ok) {
      setError(describeValidationError(result));
      return;
    }
    try {
      onSave({
        label: result.label,
        startFrame: result.startFrame,
        endFrame: result.endFrame,
      });
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const handleDelete = () => {
    if (!onDelete) return;
    onDelete();
    onOpenChange(false);
  };

  const stopPlaybackKeys = (event: React.KeyboardEvent) => {
    if (event.key === ' ' || event.key.length === 1) {
      event.stopPropagation();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        onKeyDown={stopPlaybackKeys}
        onKeyUp={stopPlaybackKeys}
        onEscapeKeyDown={(event) => {
          const active = document.activeElement;
          if (active?.closest('[data-testid="lerobot-subtask-time-fields"]')) {
            event.preventDefault();
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          portalContainer?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('subtask.dialogTitle', 'Subtask')}</DialogTitle>
          <DialogDescription>
            {t('subtask.dialogRange', '{{start}}–{{end}} · {{startTime}}–{{endTime}} s', {
              start: draftStart,
              end: draftEnd,
              startTime: (draftStart / rate).toFixed(1),
              endTime: ((draftEnd + 1) / rate).toFixed(1),
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-muted-foreground" htmlFor="subtask-name">
              {t('subtask.label', 'Name')}
            </label>
            <Input
              id="subtask-name"
              value={label}
              onChange={(event) => {
                setLabel(event.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(event) => {
                stopPlaybackKeys(event);
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleSave();
                }
              }}
              placeholder={labelHint || t('subtask.labelPlaceholder', 'Grasp the apple')}
              aria-label={t('subtask.label', 'Name')}
              autoFocus
              autoComplete="off"
            />
          </div>
          {suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {suggestions.map((item) => (
                <Button
                  key={item}
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => {
                    setLabel(item);
                    if (error) setError(null);
                  }}
                >
                  {item}
                </Button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2" data-testid="lerobot-subtask-time-fields">
            <TimeField
              label={t('segments.inspector.in')}
              value={frameToInTime(draftStart, rate)}
              stacked
              onTextChange={(text) => {
                inTextRef.current = text;
                if (error) setError(null);
              }}
              onCommit={(text) => commitTime('start', text)}
            />
            <TimeField
              label={t('segments.inspector.out')}
              value={frameToOutTime(draftEnd, rate)}
              stacked
              onTextChange={(text) => {
                outTextRef.current = text;
                if (error) setError(null);
              }}
              onCommit={(text) => commitTime('end', text)}
            />
          </div>
          {error ? (
            <p
              role="alert"
              className="text-xs text-destructive"
              data-testid="lerobot-subtask-error"
            >
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter className="flex items-center sm:justify-between">
          {onDelete ? (
            <Button
              type="button"
              variant="ghost"
              className="mr-auto gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={handleDelete}
              data-testid="lerobot-subtask-delete"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              <span>{t('common.delete', 'Delete')}</span>
            </Button>
          ) : (
            <span aria-hidden />
          )}
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="button" onClick={handleSave}>
              {t('subtask.save', 'Save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
