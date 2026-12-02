import { describe, expect, it } from 'vitest';
import { IntlMessageFormat } from 'intl-messageformat';
import { resolveMessages } from 'dockview-core';
import {
  applyChange,
  firstVisualAspectRatio,
  markerLabelCounts,
  pushHistory,
  rebasePending,
  reconcileHistory,
  stackedCameraPanelHeight,
  takeRedo,
  takeUndo,
  EMPTY_ANNOTATION_HISTORY,
  DOCK_TITLE_PX,
  type AnnotationChange,
  type AnnotationChangeOp,
  type AnnotationContext,
  type AnnotationDocument,
  type AnnotationUnconfirm,
  type LeRobotFeature,
  type Segment,
} from '@/core';
import { matchSegmentShortcut, SEGMENT_SHORTCUTS } from '../src/react/hooks/segmentShortcuts';
import { LEROBOT_MESSAGE_KEYS } from '../src/react/i18n/messageKeys';
import { getLoadedMessages, loadMessages } from '../src/react/i18n/messages';

const ctx: AnnotationContext = { episodeLength: (index) => (index === 0 ? 100 : undefined) };

function seg(id: string, startFrame: number, endFrame: number, extra: Partial<Segment> = {}) {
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
  } satisfies Segment;
}

const doc = (...segments: Segment[]): AnnotationDocument => ({ episodes: { 0: { segments } } });
const reviews = (value: AnnotationDocument) =>
  Object.fromEntries(value.episodes[0].segments.map((item) => [item.id, item.review]));

describe('the public change type is unchanged', () => {
  it('AnnotationChange has exactly the eight ops of 1.7 (a host switch over them still compiles)', () => {
    // Compile-time: a missing or an extra op fails typecheck here.
    const ops: Record<AnnotationChangeOp, true> = {
      create: true,
      update: true,
      delete: true,
      restore: true,
      split: true,
      merge: true,
      unmerge: true,
      confirm: true,
    };
    expect(Object.keys(ops)).toHaveLength(8);
  });
});

describe('unconfirm (the undo of a Confirm, `annotation.onUnconfirm`)', () => {
  it('puts confirmed segments back to review; its inverse confirms exactly those again', () => {
    const before = doc(seg('a', 0, 9, { review: 'confirmed' }), seg('b', 10, 19));
    const result = applyChange(before, { op: 'unconfirm', episodeIndex: 0, ids: ['a', 'b'] }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(reviews(result.doc)).toEqual({ a: 'to_review', b: 'to_review' });
    // `b` was to review already: redo confirms only `a`.
    expect(result.inverse).toEqual({ op: 'confirm', episodeIndex: 0, ids: ['a'] });
    // Pure: the input is unchanged.
    expect(reviews(before)).toEqual({ a: 'confirmed', b: 'to_review' });
  });

  it('refuses no ids, an unknown id and a read-only segment, like confirm', () => {
    const value = doc(seg('a', 0, 9, { review: 'confirmed', readOnly: true }));
    const code = (change: AnnotationUnconfirm) => {
      const result = applyChange(value, change, ctx);
      return result.ok ? 'ok' : result.refusal.code;
    };
    expect(code({ op: 'unconfirm', episodeIndex: 0, ids: [] })).toBe('PATCH_INVALID');
    expect(code({ op: 'unconfirm', episodeIndex: 0, ids: ['zz'] })).toBe('SEGMENT_NOT_FOUND');
    expect(code({ op: 'unconfirm', episodeIndex: 0, ids: ['a'] })).toBe('SEGMENT_READ_ONLY');
    expect(code({ op: 'unconfirm', episodeIndex: 7, ids: ['a'] })).toBe('EPISODE_UNKNOWN');
  });

  it('leaves `confirm` as it was: no inverse from the reducer (a host that never opts in is unchanged)', () => {
    const result = applyChange(
      doc(seg('a', 0, 9)),
      { op: 'confirm', episodeIndex: 0, ids: ['a'] },
      ctx,
    );
    expect(result.ok && result.inverse).toBeNull();
  });

  it('a confirm step with an unconfirm inverse undoes, redoes and survives a host reload', () => {
    const value = doc(seg('a', 0, 9), seg('b', 10, 19));
    const forward: AnnotationChange = { op: 'confirm', episodeIndex: 0, ids: ['a', 'b'] };
    const inverse: AnnotationUnconfirm = { op: 'unconfirm', episodeIndex: 0, ids: ['a', 'b'] };
    const confirmed = applyChange(value, forward, ctx);
    if (!confirmed.ok) throw new Error('confirm refused');
    const history = pushHistory(EMPTY_ANNOTATION_HISTORY, {
      forward: [forward],
      inverse: [inverse],
    });
    // The step still applies to the host's confirmed document.
    expect(reconcileHistory(history, confirmed.doc, ctx)).toBe(history);
    const undo = takeUndo(history)!;
    expect(undo.changes).toEqual([inverse]);
    const undone = applyChange(confirmed.doc, inverse, ctx);
    expect(undone.ok && reviews(undone.doc)).toEqual({ a: 'to_review', b: 'to_review' });
    const redo = takeRedo(undo.history, () => 'unused')!;
    expect(redo.changes).toEqual([forward]);
  });

  it('a change in flight that the host already shows is dropped (rebase)', () => {
    const change: AnnotationUnconfirm = { op: 'unconfirm', episodeIndex: 0, ids: ['a'] };
    const shown = rebasePending(doc(seg('a', 0, 9)), [{ change, changeId: 'c1', tag: null }], ctx);
    expect(shown.pending).toEqual([]);
    const inFlight = rebasePending(
      doc(seg('a', 0, 9, { review: 'confirmed' })),
      [{ change, changeId: 'c1', tag: null }],
      ctx,
    );
    expect(inFlight.pending).toHaveLength(1);
    expect(reviews(inFlight.doc)).toEqual({ a: 'to_review' });
  });
});

describe('issue labels of a segment (W1c-14)', () => {
  it('lists each label once, in the order first seen, with its count of spans', () => {
    expect(
      markerLabelCounts([
        { label: 'Hands visible' },
        { label: 'Idle ratio' },
        { label: 'Idle ratio' },
        { label: 'Hands visible' },
        { label: 'Blur' },
      ]),
    ).toEqual([
      { label: 'Hands visible', count: 2 },
      { label: 'Idle ratio', count: 2 },
      { label: 'Blur', count: 1 },
    ]);
    expect(markerLabelCounts([])).toEqual([]);
  });
});

describe('segment review keys', () => {
  it('only A and Shift+A belong to the review UI; the key table is otherwise unchanged', () => {
    expect(SEGMENT_SHORTCUTS.filter((item) => item.review).map((item) => item.id)).toEqual([
      'confirm',
      'confirmAll',
    ]);
    const key = (key: string, shiftKey = false) =>
      matchSegmentShortcut({
        key,
        code: `Key${key.toUpperCase()}`,
        shiftKey,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
      });
    expect(key('a')).toBe('confirm');
    expect(key('A', true)).toBe('confirmAll');
  });
});

describe('stacked scroll layout sizes', () => {
  const camera = (width: number, height: number): LeRobotFeature =>
    ({
      dtype: 'video',
      shape: [height, width, 3],
      names: ['height', 'width', 'channels'],
    }) as LeRobotFeature;

  it("is the first camera's height at the full width plus its title", () => {
    const features = {
      action: { dtype: 'float32', shape: [6] } as LeRobotFeature,
      'observation.images.wide': camera(1280, 720),
      'observation.images.square': camera(480, 480),
    };
    expect(firstVisualAspectRatio(features)).toBeCloseTo(16 / 9);
    expect(stackedCameraPanelHeight(375, 16 / 9)).toBe(211 + DOCK_TITLE_PX);
    // No camera: the 4:3 default.
    expect(firstVisualAspectRatio({ action: features.action })).toBeCloseTo(4 / 3);
    expect(stackedCameraPanelHeight(0, 4 / 3)).toBe(0);
  });
});

describe('new messages', () => {
  const NEW_KEYS = [
    'segments.rowPlain',
    'segments.notice.confirmedUndoable',
    'segments.confirmAll.descriptionUndoable',
    'markers.issueLabelCount',
    'viewer.announce.panelOpened',
    'viewer.announce.panelClosed',
    'viewer.announce.groupMaximized',
    'viewer.announce.groupRestored',
    'viewer.announce.groupFloated',
    'viewer.announce.groupDocked',
    'viewer.announce.groupPoppedOut',
  ];

  it('are host-replaceable message keys with English, Chinese and Japanese copy', async () => {
    for (const key of NEW_KEYS) expect(LEROBOT_MESSAGE_KEYS).toContain(key);
    const en = getLoadedMessages('en')!;
    for (const locale of ['zh', 'ja'] as const) {
      const messages = await loadMessages(locale);
      for (const key of NEW_KEYS) {
        expect(messages[key], `${locale} ${key}`).toBeTruthy();
        if (key.startsWith('viewer.announce.')) expect(messages[key]).not.toBe(en[key]);
      }
    }
  });

  it('announce panel changes in English exactly as dockview did before (the default is unchanged)', () => {
    const en = getLoadedMessages('en')!;
    const names = [
      'panelOpened',
      'panelClosed',
      'groupMaximized',
      'groupRestored',
      'groupFloated',
      'groupDocked',
      'groupPoppedOut',
    ] as const;
    for (const name of names) {
      const text = new IntlMessageFormat(en[`viewer.announce.${name}`], 'en').format({
        title: 'Raw Message',
      });
      expect(text).toBe(resolveMessages(undefined)[name]('Raw Message'));
    }
  });
});
