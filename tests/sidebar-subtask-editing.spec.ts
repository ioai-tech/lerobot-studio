import { describe, expect, it } from 'vitest';
import {
  applyChange,
  defaultNewSubtaskRange,
  fieldOptionForKey,
  formatSubtaskFrameRange,
  formatSubtaskTime,
  resizeSubtaskClipEdge,
  segmentTaskSuggestion,
  withoutDisplayHints,
  type AnnotationChange,
  type AnnotationContext,
  type AnnotationDocument,
  type AnnotationField,
  type Segment,
} from '@/core';
import { SEGMENT_SHORTCUTS } from '../src/react/hooks/segmentShortcuts';
import { validateSubtaskDraft } from '../src/react/components/dialogs/subtaskDraft';
import { resolveSeekRequestFrame } from '../src/react/components/Host/seekRequest';
import en from '../src/react/locales/en.json';
import zh from '../src/react/locales/zh.json';
import ja from '../src/react/locales/ja.json';

function seg(
  id: string,
  startFrame: number,
  endFrame: number,
  extra: Partial<Segment> = {},
): Segment {
  return {
    id,
    startFrame,
    endFrame,
    task: null,
    subtasks: [],
    values: {},
    review: 'to_review',
    origin: { kind: 'manual' },
    ...extra,
  };
}

const doc = (...segments: Segment[]): AnnotationDocument => ({ episodes: { 0: { segments } } });

const fields: AnnotationField[] = [
  {
    id: 'outcome',
    label: 'Outcome',
    kind: 'select',
    options: [
      { value: 'success', label: 'Success', key: '1' },
      { value: 'failure', label: 'Failure', key: '2' },
    ],
  },
  {
    id: 'locked_select',
    label: 'Locked select',
    kind: 'select',
    readOnly: true,
    options: [{ value: 'auto', label: 'Auto', key: '3' }],
  },
  { id: 'tags', label: 'Tags', kind: 'tags' },
  { id: 'source', label: 'Source', kind: 'text', readOnly: true, section: 'details' },
  { id: 'auto_tags', label: 'Auto tags', kind: 'tags', readOnly: true, section: 'details' },
];

describe('structureReadOnly in reducer and shortcuts', () => {
  const lockedCtx: AnnotationContext = {
    episodeLength: (index) => (index === 0 ? 100 : undefined),
    fields,
    structureReadOnly: true,
  };
  const base = doc(
    seg('a', 0, 49, {
      subtasks: [{ startFrame: 0, endFrame: 19, label: 'reach' }],
      values: { outcome: 'success', source: 'vlm' },
    }),
    seg('b', 50, 99),
  );

  it('refuses create, restore, delete, split, merge, unmerge, and boundary updates with STRUCTURE_READ_ONLY', () => {
    const refusedOps: AnnotationChange[] = [
      { op: 'create', episodeIndex: 0, segment: seg('c', 20, 29) },
      { op: 'restore', episodeIndex: 0, segment: seg('c', 20, 29) },
      { op: 'delete', episodeIndex: 0, id: 'a' },
      { op: 'split', episodeIndex: 0, id: 'a', atFrame: 25, newId: 'a2' },
      { op: 'merge', episodeIndex: 0, id: 'a', withId: 'b' },
      {
        op: 'unmerge',
        episodeIndex: 0,
        id: 'a',
        before: seg('a', 0, 49),
        restored: seg('b', 50, 99),
      },
      { op: 'update', episodeIndex: 0, id: 'a', patch: { startFrame: 5 } },
      { op: 'update', episodeIndex: 0, id: 'a', patch: { endFrame: 40 } },
    ];
    for (const change of refusedOps) {
      const result = applyChange(base, change, lockedCtx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.refusal.code).toBe('STRUCTURE_READ_ONLY');
    }
  });

  it('still allows subtask updates, task edits, editable fields, confirm, and unconfirm', () => {
    const subtasksRes = applyChange(
      base,
      {
        op: 'update',
        episodeIndex: 0,
        id: 'a',
        patch: {
          subtasks: [
            { startFrame: 0, endFrame: 19, label: 'reach' },
            { startFrame: 20, endFrame: 39, label: 'grasp' },
          ],
        },
      },
      lockedCtx,
    );
    expect(subtasksRes.ok).toBe(true);

    const taskRes = applyChange(
      base,
      { op: 'update', episodeIndex: 0, id: 'a', patch: { task: 'Pick up the mug' } },
      lockedCtx,
    );
    expect(taskRes.ok).toBe(true);

    const fieldRes = applyChange(
      base,
      { op: 'update', episodeIndex: 0, id: 'a', patch: { values: { outcome: 'failure' } } },
      lockedCtx,
    );
    expect(fieldRes.ok).toBe(true);

    const confirmRes = applyChange(base, { op: 'confirm', episodeIndex: 0, ids: ['a'] }, lockedCtx);
    expect(confirmRes.ok).toBe(true);
    if (confirmRes.ok) {
      const unconfirmRes = applyChange(
        confirmRes.doc,
        { op: 'unconfirm', episodeIndex: 0, ids: ['a'] },
        lockedCtx,
      );
      expect(unconfirmRes.ok).toBe(true);
    }
  });

  it('marks structural shortcuts in SEGMENT_SHORTCUTS while leaving subtask/confirm/undo unlocked', () => {
    const structuralIds = new Set(
      SEGMENT_SHORTCUTS.filter((item) => item.structure).map((item) => item.id),
    );
    expect(structuralIds).toEqual(
      new Set([
        'new',
        'split',
        'merge',
        'delete',
        'setIn',
        'setOut',
        'nudgeBack',
        'nudgeForward',
        'nudgeBackSecond',
        'nudgeForwardSecond',
      ]),
    );
    for (const id of ['subtaskStart', 'subtaskEnd', 'confirm', 'confirmAll', 'undo', 'redo']) {
      expect(structuralIds.has(id as never)).toBe(false);
    }
  });
});

describe('AnnotationField.readOnly and fieldOptionForKey', () => {
  const ctx: AnnotationContext = { episodeLength: () => 100, fields };
  const base = doc(seg('a', 0, 99, { values: { source: 'vlm', auto_tags: ['clean'] } }));

  it('refuses updating readOnly fields with FIELD_READ_ONLY', () => {
    const res1 = applyChange(
      base,
      { op: 'update', episodeIndex: 0, id: 'a', patch: { values: { source: 'manual' } } },
      ctx,
    );
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.refusal.code).toBe('FIELD_READ_ONLY');
      expect(res1.refusal.fieldId).toBe('source');
    }

    const res2 = applyChange(
      base,
      { op: 'update', episodeIndex: 0, id: 'a', patch: { values: { auto_tags: ['x'] } } },
      ctx,
    );
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.refusal.code).toBe('FIELD_READ_ONLY');
  });

  it('allows create/restore with initial readOnly field values and skips readOnly option keys', () => {
    const created = applyChange(
      { episodes: {} },
      {
        op: 'create',
        episodeIndex: 0,
        segment: seg('a', 0, 99, { values: { source: 'pipeline', auto_tags: ['ok'] } }),
      },
      ctx,
    );
    expect(created.ok).toBe(true);
    expect(fieldOptionForKey(fields, '1')).toMatchObject({
      field: { id: 'outcome' },
      value: 'success',
    });
    expect(fieldOptionForKey(fields, '3')).toBeNull();
  });
});

describe('Segment.taskSuggestion and display hint stripping', () => {
  it('returns suggestion only when non-empty and different from current task', () => {
    expect(
      segmentTaskSuggestion({
        task: null,
        taskSuggestion: { text: 'Pick up the red cup', badge: '95%' },
      }),
    ).toEqual({ text: 'Pick up the red cup', badge: '95%' });

    expect(
      segmentTaskSuggestion({
        task: '  Pick up the red cup  ',
        taskSuggestion: { text: 'Pick up the red cup', badge: '95%' },
      }),
    ).toBeNull();

    expect(
      segmentTaskSuggestion({
        task: 'Old task',
        taskSuggestion: { text: '   ' },
      }),
    ).toBeNull();
  });

  it('strips taskSuggestion in withoutDisplayHints', () => {
    const withSuggestion = seg('a', 0, 99, {
      taskHint: 'translated',
      taskSuggestion: { text: 'Suggested task', badge: '92%', actionLabel: 'Use' },
    });
    const cleaned = withoutDisplayHints({
      op: 'restore',
      episodeIndex: 0,
      segment: withSuggestion,
    });
    expect(cleaned.op === 'restore' && cleaned.segment).not.toHaveProperty('taskSuggestion');
    expect(cleaned.op === 'restore' && cleaned.segment).not.toHaveProperty('taskHint');
  });
});

describe('defaultNewSubtaskRange and subtask formatting', () => {
  it('picks playhead to end of containing gap, else next gap, else first gap, else null', () => {
    const segment = {
      startFrame: 10,
      endFrame: 99,
      subtasks: [
        { startFrame: 20, endFrame: 39, label: 'a' },
        { startFrame: 60, endFrame: 79, label: 'b' },
      ],
    };
    // Playhead inside middle gap 40..59 -> starts at playhead 45 to 59
    expect(defaultNewSubtaskRange(segment, 45)).toEqual({ startFrame: 45, endFrame: 59 });
    // Playhead inside existing subtask 'a' (25) -> next gap 40..59
    expect(defaultNewSubtaskRange(segment, 25)).toEqual({ startFrame: 40, endFrame: 59 });
    // Playhead inside last subtask 'b' (70) -> trailing gap 80..99
    expect(defaultNewSubtaskRange(segment, 70)).toEqual({ startFrame: 80, endFrame: 99 });
    // Playhead after segment end (120) -> wraps to first gap 10..19
    expect(defaultNewSubtaskRange(segment, 120)).toEqual({ startFrame: 10, endFrame: 19 });
    // Fully covered segment -> null
    expect(
      defaultNewSubtaskRange(
        { startFrame: 0, endFrame: 9, subtasks: [{ startFrame: 0, endFrame: 9, label: 'full' }] },
        5,
      ),
    ).toBeNull();
  });

  it('formats compact subtask time and range cleanly', () => {
    expect(formatSubtaskTime(0)).toBe('0:00.0');
    expect(formatSubtaskTime(16.34)).toBe('0:16.3');
    expect(formatSubtaskTime(3665.2)).toBe('1:01:05.2');
    expect(formatSubtaskFrameRange(0, 29, 30)).toBe('0:00.0–0:01.0');
  });
});

describe('resizeSubtaskClipEdge segment bounds clamping', () => {
  it('clamps start and end drags to the owning segment bounds and never steals across segments', () => {
    const subtasks = [
      { startFrame: 10, endFrame: 29, label: 'first' },
      { startFrame: 60, endFrame: 79, label: 'second' },
    ];
    // Segment 1 is [10, 49]; dragging end of 'first' past 49 clamps to 49 and never touches 'second'
    const extended = resizeSubtaskClipEdge(subtasks, 0, 'end', 90, 100, {
      minFrame: 10,
      maxFrame: 49,
    });
    expect(extended[0]).toEqual({ startFrame: 10, endFrame: 49, label: 'first' });
    expect(extended[1]).toEqual({ startFrame: 60, endFrame: 79, label: 'second' });

    // Segment 2 is [50, 89]; dragging start of 'second' before 50 clamps to 50
    const movedStart = resizeSubtaskClipEdge(subtasks, 1, 'start', 0, 100, {
      minFrame: 50,
      maxFrame: 89,
    });
    expect(movedStart[0]).toEqual({ startFrame: 10, endFrame: 29, label: 'first' });
    expect(movedStart[1]).toEqual({ startFrame: 50, endFrame: 79, label: 'second' });
  });
});

describe('validateSubtaskDraft (EditSubtaskDialog validation)', () => {
  const existing = [
    { startFrame: 0, endFrame: 29, label: 'approach' },
    { startFrame: 90, endFrame: 119, label: 'place' },
  ];

  it('accepts a valid non-overlapping range inside owning segment bounds', () => {
    expect(
      validateSubtaskDraft({
        label: '  grasp  ',
        inText: '0:01.00',
        outText: '0:03.00',
        fps: 30,
        minFrame: 0,
        maxFrame: 119,
        existingSubtasks: existing,
      }),
    ).toEqual({ ok: true, label: 'grasp', startFrame: 30, endFrame: 89 });
  });

  it('rejects empty label, bad time syntax, inverted range, out-of-bounds, and overlap', () => {
    expect(
      validateSubtaskDraft({
        label: '   ',
        inText: '0:01.00',
        outText: '0:02.00',
        fps: 30,
        minFrame: 0,
        maxFrame: 119,
        existingSubtasks: existing,
      }),
    ).toEqual({ ok: false, field: 'label', code: 'LABEL_REQUIRED' });

    expect(
      validateSubtaskDraft({
        label: 'grasp',
        inText: 'bad',
        outText: '0:02.00',
        fps: 30,
        minFrame: 0,
        maxFrame: 119,
        existingSubtasks: existing,
      }),
    ).toEqual({ ok: false, field: 'in', code: 'TIME_INVALID' });

    expect(
      validateSubtaskDraft({
        label: 'grasp',
        inText: '0:02.00',
        outText: '0:02.00',
        fps: 30,
        minFrame: 0,
        maxFrame: 119,
        existingSubtasks: existing,
      }),
    ).toEqual({ ok: false, field: 'range', code: 'RANGE_INVALID' });

    expect(
      validateSubtaskDraft({
        label: 'grasp',
        inText: '0:01.00',
        outText: '0:05.00',
        fps: 30,
        minFrame: 0,
        maxFrame: 119,
        existingSubtasks: existing,
      }),
    ).toEqual({ ok: false, field: 'range', code: 'OUT_OF_BOUNDS' });

    expect(
      validateSubtaskDraft({
        label: 'grasp',
        inText: '0:00.50',
        outText: '0:02.00',
        fps: 30,
        minFrame: 0,
        maxFrame: 119,
        existingSubtasks: existing,
      }),
    ).toEqual({ ok: false, field: 'range', code: 'OVERLAP', overlapLabel: 'approach' });
  });

  it('preserves exact integer frames on untouched fields at >100 fps (lossless label-only rename)', () => {
    // At 200 fps, 1-frame subtask [1, 1] formats as 0:00.01–0:00.01 (0.005s–0.010s -> 0:00.01–0:00.01)
    // which would round to startFrame > endFrame if reparsed via 0.01s; preserving untouched original frames keeps it valid!
    const flushNeighbors = [
      { startFrame: 0, endFrame: 0, label: 'before' },
      { startFrame: 2, endFrame: 10, label: 'after' },
    ];
    expect(
      validateSubtaskDraft({
        label: 'renamed',
        inText: '0:00.01',
        outText: '0:00.01',
        fps: 200,
        minFrame: 0,
        maxFrame: 199,
        existingSubtasks: flushNeighbors,
        originalStartFrame: 1,
        originalEndFrame: 1,
      }),
    ).toEqual({ ok: true, label: 'renamed', startFrame: 1, endFrame: 1 });
  });

  it('allows time-only edits with empty label when labelHint is present (cross-locale)', () => {
    expect(
      validateSubtaskDraft({
        label: '',
        labelHint: 'Approach the hot dog on the grill.',
        inText: '0:00.00',
        outText: '0:02.00',
        fps: 30,
        minFrame: 0,
        maxFrame: 119,
        existingSubtasks: [],
      }),
    ).toEqual({ ok: true, label: '', startFrame: 0, endFrame: 59 });

    expect(
      validateSubtaskDraft({
        label: '',
        labelHint: '   ',
        inText: '0:00.00',
        outText: '0:02.00',
        fps: 30,
        minFrame: 0,
        maxFrame: 119,
        existingSubtasks: [],
      }),
    ).toEqual({ ok: false, field: 'label', code: 'LABEL_REQUIRED' });
  });
});

describe('resolveSeekRequestFrame', () => {
  it('prefers frame over timeSeconds and clamps cleanly', () => {
    expect(resolveSeekRequestFrame({ frame: 42, timeSeconds: 10 }, 30, 100)).toBe(42);
    expect(resolveSeekRequestFrame({ frame: 999 }, 30, 100)).toBe(99);
    expect(resolveSeekRequestFrame({ frame: -5 }, 30, 100)).toBe(0);
    expect(resolveSeekRequestFrame({ timeSeconds: 2.5 }, 30, 100)).toBe(75);
    expect(resolveSeekRequestFrame({ timeSeconds: 100 }, 30, 100)).toBe(99);
  });
});

describe('i18n parity for new keys across en, zh, ja', () => {
  it('defines all new subtask, inspector, notice, and refusal keys in en, zh, and ja', () => {
    const catalogs = [en, zh, ja];
    for (const cat of catalogs) {
      expect(cat.subtask.errorOutOfBounds).toBeTruthy();
      expect(cat.subtask.errorOverlapNamed).toBeTruthy();
      expect(cat.segments.subtasks.title).toBeTruthy();
      expect(cat.segments.subtasks.add).toBeTruthy();
      expect(cat.segments.subtasks.edit).toBeTruthy();
      expect(cat.segments.subtasks.delete).toBeTruthy();
      expect(cat.segments.subtasks.empty).toBeTruthy();
      expect(cat.segments.subtasks.countBadge).toBeTruthy();
      expect(cat.segments.inspector.range).toBeTruthy();
      expect(cat.segments.inspector.applySuggestion).toBeTruthy();
      expect(cat.segments.inspector.details).toBeTruthy();
      expect(cat.segments.notice.subtaskFull).toBeTruthy();
      expect(cat.segments.refusal.STRUCTURE_READ_ONLY).toBeTruthy();
      expect(cat.segments.refusal.FIELD_READ_ONLY).toBeTruthy();
    }
  });
});
