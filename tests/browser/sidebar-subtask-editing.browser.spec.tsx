import React, { useCallback, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { LeRobotViewer, type LeRobotSeekRequest } from '@/components/LeRobotViewer';
import {
  applyViewerChange,
  type AnnotationChange,
  type AnnotationContext,
  type AnnotationDocument,
  type AnnotationField,
  type Segment,
} from '@/core';
import { FetchDataSource } from './fixtures';
import { expectNoBlockingA11yViolations } from './a11y';
import { press } from './segmentHarness';
import '../../src/react/index.css';

globalThis.IS_REACT_ACT_ENVIRONMENT = false;

// 360 frames at 30 fps (12.0 s), 1 episode (index 0)
const FRAME_CODED = '/tests/fixtures/static/frame-coded-v3';
const TOTAL_FRAMES = 360;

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

interface HarnessState {
  changes: AnnotationChange[];
  doc: () => AnnotationDocument;
  setSeek: (req: LeRobotSeekRequest | null) => void;
}

function InteractiveHost({
  initial,
  fields,
  structureReadOnly,
  collapsibleSidebar,
  segmentReview = true,
  stateRef,
}: {
  initial: AnnotationDocument;
  fields?: AnnotationField[];
  structureReadOnly?: boolean;
  collapsibleSidebar?: boolean;
  segmentReview?: boolean;
  stateRef: React.MutableRefObject<HarnessState>;
}) {
  const [value, setValue] = useState<AnnotationDocument>(initial);
  const [seekRequest, setSeekRequest] = useState<LeRobotSeekRequest | null>(null);
  const valueRef = useRef(value);
  const dataSource = useMemo(() => new FetchDataSource(FRAME_CODED), []);

  stateRef.current.doc = () => valueRef.current;
  stateRef.current.setSeek = setSeekRequest;

  const ctx = useMemo<AnnotationContext>(
    () => ({
      episodeLength: (index) => (index === 0 ? TOTAL_FRAMES : undefined),
      fields,
      structureReadOnly,
    }),
    [fields, structureReadOnly],
  );

  const onChange = useCallback(
    (change: AnnotationChange) => {
      stateRef.current.changes.push(change);
      // Simulate a multilingual host preserving other-locale labelHint when label is empty.
      let hydrated: AnnotationChange = change;
      if (change.op === 'update' && change.patch.subtasks) {
        const existingSeg = valueRef.current.episodes[change.episodeIndex]?.segments.find(
          (item) => item.id === change.id,
        );
        if (existingSeg) {
          hydrated = {
            ...change,
            patch: {
              ...change.patch,
              subtasks: change.patch.subtasks.map((sub, idx) => {
                const prevHint = existingSeg.subtasks[idx]?.labelHint;
                return sub.label === '' && prevHint ? { ...sub, labelHint: prevHint } : sub;
              }),
            },
          };
        }
      }
      const res = applyViewerChange(valueRef.current, hydrated, ctx);
      if (res.ok) {
        valueRef.current = res.doc;
        setValue(res.doc);
      }
    },
    [ctx, stateRef],
  );

  const annotation = useMemo(
    () => ({
      value,
      onChange,
      structureReadOnly,
      createSegmentId: () => 'created-id',
    }),
    [onChange, structureReadOnly, value],
  );

  return (
    <LeRobotViewer
      dataSource={dataSource}
      language="en"
      annotation={annotation}
      fields={fields}
      segmentReview={segmentReview}
      collapsibleSidebar={collapsibleSidebar}
      seekRequest={seekRequest}
    />
  );
}

describe('browser: sidebar subtasks, structure lock, fields, taskSuggestion, collapsibleSidebar, seekRequest', () => {
  let host: HTMLDivElement;
  let root: Root;
  let stateRef: React.MutableRefObject<HarnessState>;

  const slider = () => host.querySelector<HTMLElement>('[role="slider"]')!;
  const sliderFrame = () => Number(slider()?.getAttribute('aria-valuenow'));

  async function waitReady() {
    await expect
      .poll(() => host.querySelector('[data-testid="lerobot-segment-list"]'), { timeout: 30_000 })
      .not.toBeNull();
    await expect
      .poll(
        () => host.querySelector<HTMLElement>('[role="slider"]')?.getAttribute('aria-valuemax'),
        {
          timeout: 30_000,
        },
      )
      .toBe(String(TOTAL_FRAMES - 1));
  }

  beforeEach(async () => {
    await page.viewport(1280, 900);
    host = document.createElement('div');
    host.style.cssText = 'width:1280px;height:900px';
    document.body.append(host);
    root = createRoot(host);
    stateRef = {
      current: {
        changes: [],
        doc: () => ({ episodes: {} }),
        setSeek: () => undefined,
      },
    };
  });

  afterEach(() => {
    root.unmount();
    host.remove();
  });

  it('structureReadOnly auto-selects sole segment, locks structure UI/keys, and keeps subtasks + task + confirm + undo working', async () => {
    const initial: AnnotationDocument = {
      episodes: {
        0: {
          segments: [
            seg('only', 0, TOTAL_FRAMES - 1, {
              task: null,
              taskSuggestion: { text: 'Fold the towel', badge: '95%' },
              subtasks: [
                { startFrame: 0, endFrame: 59, label: 'approach' },
                { startFrame: 60, endFrame: 119, label: 'grasp' },
              ],
              values: {
                outcome: 'success',
                robot: 'aloha',
                auto_tags: ['clean', 'dual-arm'],
              },
            }),
          ],
        },
      },
    };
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
      { id: 'robot', label: 'Robot', kind: 'text', readOnly: true, section: 'details' },
      { id: 'auto_tags', label: 'Auto tags', kind: 'tags', readOnly: true, section: 'details' },
    ];

    root.render(
      <InteractiveHost
        initial={initial}
        fields={fields}
        structureReadOnly
        collapsibleSidebar
        stateRef={stateRef}
      />,
    );
    await waitReady();

    // Auto-selected sole segment immediately shows nested subtasks and inspector
    await expect
      .poll(() => host.querySelectorAll('[data-testid="lerobot-segment-subtasks"] li').length)
      .toBe(2);

    // Redundant single full-length SegmentTrack is hidden when structureReadOnly is true
    expect(host.querySelector('[data-testid="lerobot-segment-track"]')).toBeNull();

    // Structural & no-op navigation buttons are hidden when sole segment is structureReadOnly
    for (const action of [
      'new',
      'split',
      'merge',
      'delete',
      'setIn',
      'setOut',
      'previous',
      'next',
    ]) {
      expect(host.querySelector(`[data-action="${action}"]`)).toBeNull();
    }

    // Sole locked segment omits redundant segment wrapper row and duplicate Range row
    expect(host.querySelector('[data-segment-id]')).toBeNull();
    expect(host.querySelector('[data-testid="lerobot-segment-static-range"]')).toBeNull();
    expect(
      host.querySelectorAll('[data-testid="lerobot-segment-inspector"] input[aria-label="In"]'),
    ).toHaveLength(0);

    // ShortcutSheet omits structural shortcuts (New, Split, Merge, Delete)
    await press('?');
    await expect.element(page.getByRole('dialog')).toBeVisible();
    const sheetText = document.querySelector('[role="dialog"]')?.textContent ?? '';
    expect(sheetText).toContain('Subtask start');
    expect(sheetText).toContain('Undo');
    expect(sheetText).not.toContain('Split');
    expect(sheetText).not.toContain('Merge with next');
    await press('{Escape}');
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();

    // Structural keyboard shortcuts are rejected (zero changes emitted)
    await press('s');
    await press('r');
    await press('n');
    expect(stateRef.current.changes).toHaveLength(0);

    // Task suggestion 1-click apply commits { op: 'update', patch: { task } } and disappears
    expect(host.querySelector('[data-testid="lerobot-task-suggestion"]')?.textContent).toContain(
      'Fold the towel',
    );
    expect(host.querySelector('[data-testid="lerobot-task-suggestion"]')?.textContent).toContain(
      '95%',
    );
    await userEvent.click(host.querySelector('[data-testid="lerobot-task-suggestion-apply"]')!);
    await expect
      .poll(() => stateRef.current.doc().episodes[0].segments[0].task)
      .toBe('Fold the towel');
    expect(host.querySelector('[data-testid="lerobot-task-suggestion"]')).toBeNull();

    // Details section starts collapsed and reveals read-only metadata on toggle
    expect(host.querySelector('[data-testid="lerobot-segment-details"]')).toBeNull();
    await userEvent.click(host.querySelector('[data-testid="lerobot-segment-details-toggle"]')!);
    const details = host.querySelector('[data-testid="lerobot-segment-details"]')!;
    expect(details).not.toBeNull();
    expect(details.textContent).toContain('aloha');
    expect(details.textContent).toContain('dual-arm');
    // Read-only tags field has no add-tag input or remove buttons
    expect(details.querySelector('input')).toBeNull();

    // Clicking a nested subtask seeks in-place to its startFrame (60) and marks it active
    const secondSubtaskButton = host.querySelector<HTMLButtonElement>(
      '[data-testid="lerobot-segment-subtasks"] li[data-subtask-index="1"] button',
    )!;
    await userEvent.click(secondSubtaskButton);
    await expect.poll(sliderFrame).toBe(60);
    await expect
      .poll(() =>
        host
          .querySelector('[data-testid="lerobot-segment-subtasks"] li[data-subtask-index="1"]')
          ?.getAttribute('data-active'),
      )
      .toBe('true');

    // Hover tooltip on SubtaskRangeTrack includes readable seconds, and no delete button covers right edge
    const trackItem = Array.from(
      host.querySelectorAll<HTMLElement>('[aria-label="Subtasks"] [role="listitem"]'),
    ).find((el) => el.title.startsWith('grasp'))!;
    expect(trackItem.title).toContain('0:02.0–0:04.0');
    expect(trackItem.querySelector('[title="Delete"]')).toBeNull();

    // Dragging the right-edge resize handle on SubtaskRangeTrack resizes endFrame unobstructed
    const track = host.querySelector<HTMLElement>('[aria-label="Subtasks"]')!;
    const trackBox = track.getBoundingClientRect();
    const rightHandle = trackItem.querySelector<HTMLButtonElement>('[data-resize-edge="end"]')!;
    expect(rightHandle).not.toBeNull();
    const handleBox = rightHandle.getBoundingClientRect();
    const targetX = trackBox.left + trackBox.width * 0.5;
    rightHandle.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        clientX: handleBox.left + handleBox.width / 2,
        clientY: handleBox.top + handleBox.height / 2,
        pointerId: 1,
        buttons: 1,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        clientX: targetX,
        clientY: handleBox.top + handleBox.height / 2,
        pointerId: 1,
        buttons: 1,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        clientX: targetX,
        clientY: handleBox.top + handleBox.height / 2,
        pointerId: 1,
      }),
    );
    await expect
      .poll(() => stateRef.current.doc().episodes[0].segments[0].subtasks[1]?.endFrame)
      .toBeGreaterThan(150);
    // Undo the right-edge drag so subsequent range assertions stay deterministic
    await press('{Control>}z{/Control}');
    await expect
      .poll(() => stateRef.current.doc().episodes[0].segments[0].subtasks[1]?.endFrame)
      .toBe(119);

    // Add subtask from sidebar '+' button -> smart default range 120..359
    await userEvent.click(host.querySelector('[data-testid="lerobot-subtask-add"]')!);
    await expect.element(page.getByRole('dialog')).toBeVisible();
    const nameInput = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input[aria-label="Name"]',
    )!;
    await userEvent.type(nameInput, 'place');
    await userEvent.click(page.getByRole('button', { name: 'Save', exact: true }));
    await expect.poll(() => stateRef.current.doc().episodes[0].segments[0].subtasks.length).toBe(3);
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();

    // Edit subtask via pencil button:
    // 1. Escape in TimeField reverts both visible text and inTextRef cleanly
    const editButtons = host.querySelectorAll<HTMLButtonElement>(
      '[data-testid="lerobot-subtask-edit"]',
    );
    await userEvent.click(editButtons[1]!);
    await expect.element(page.getByRole('dialog')).toBeVisible();
    const timeInputs = () =>
      document.querySelectorAll<HTMLInputElement>(
        '[data-testid="lerobot-subtask-time-fields"] input',
      );
    await userEvent.clear(timeInputs()[0]!);
    await userEvent.type(timeInputs()[0]!, '0:01.00');
    await press('{Escape}');
    // After Escape, In is back to 0:02.00; Save succeeds without overlap error
    await userEvent.click(page.getByRole('button', { name: 'Save', exact: true }));
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
    expect(stateRef.current.doc().episodes[0].segments[0].subtasks[1]).toEqual({
      startFrame: 60,
      endFrame: 119,
      label: 'grasp',
    });

    // 2. Validate overlap error, then move In and rename -> saves in 1 update op
    await userEvent.click(
      host.querySelectorAll<HTMLButtonElement>('[data-testid="lerobot-subtask-edit"]')[1]!,
    );
    await expect.element(page.getByRole('dialog')).toBeVisible();
    // Set In to 0:01.00 which overlaps 'approach' (0..59 = 0:00.00-0:02.00)
    await userEvent.clear(timeInputs()[0]!);
    await userEvent.type(timeInputs()[0]!, '0:01.00');
    await userEvent.click(page.getByRole('button', { name: 'Save', exact: true }));
    await expect
      .poll(() => document.querySelector('[data-testid="lerobot-subtask-error"]')?.textContent)
      .toContain('approach');

    // Fix In to 0:02.50 (frame 75) and rename to 'lift' -> saves in 1 update op
    await userEvent.clear(timeInputs()[0]!);
    await userEvent.type(timeInputs()[0]!, '0:02.50');
    const editNameInput = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input[aria-label="Name"]',
    )!;
    await userEvent.clear(editNameInput);
    await userEvent.type(editNameInput, 'lift');
    const beforeCount = stateRef.current.changes.length;
    await userEvent.click(page.getByRole('button', { name: 'Save', exact: true }));
    await expect
      .poll(() => stateRef.current.doc().episodes[0].segments[0].subtasks[1])
      .toEqual({ startFrame: 75, endFrame: 119, label: 'lift' });
    expect(stateRef.current.changes.length).toBe(beforeCount + 1);
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();

    // Undo reverts the subtask edit in 1 step
    await press('{Control>}z{/Control}');
    await expect
      .poll(() => stateRef.current.doc().episodes[0].segments[0].subtasks[1])
      .toEqual({ startFrame: 60, endFrame: 119, label: 'grasp' });

    // Edit dialog Delete button deletes subtask 'place' (120..359)
    await userEvent.click(
      host.querySelectorAll<HTMLButtonElement>('[data-testid="lerobot-subtask-edit"]')[2]!,
    );
    await expect.element(page.getByRole('dialog')).toBeVisible();
    await userEvent.click(document.querySelector('[data-testid="lerobot-subtask-delete"]')!);
    await expect.poll(() => stateRef.current.doc().episodes[0].segments[0].subtasks.length).toBe(2);
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();

    // Simultaneous In+Out range move across neighbor ('approach' 0..59 moved to 150..209 past 'grasp' 60..119)
    await userEvent.click(
      host.querySelectorAll<HTMLButtonElement>('[data-testid="lerobot-subtask-edit"]')[0]!,
    );
    await expect.element(page.getByRole('dialog')).toBeVisible();
    await userEvent.clear(timeInputs()[0]!);
    await userEvent.type(timeInputs()[0]!, '0:05.00');
    await userEvent.clear(timeInputs()[1]!);
    await userEvent.type(timeInputs()[1]!, '0:07.00');
    await userEvent.click(page.getByRole('button', { name: 'Save', exact: true }));
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
    expect(stateRef.current.doc().episodes[0].segments[0].subtasks).toEqual([
      { startFrame: 60, endFrame: 119, label: 'grasp' },
      { startFrame: 150, endFrame: 209, label: 'approach' },
    ]);

    // Collapsible sidebar collapses to 0px while staying mounted (preserving Details open state) and reopens
    const toggle = () =>
      host.querySelector<HTMLButtonElement>('[data-testid="lerobot-sidebar-toggle"]')!;
    const sidebarEl = () =>
      host.querySelector<HTMLElement>('[data-testid="lerobot-resizable-sidebar"]')!;
    expect(sidebarEl().getAttribute('data-collapsed')).toBeNull();
    await userEvent.click(toggle());
    expect(sidebarEl().getAttribute('data-collapsed')).toBe('true');
    expect(sidebarEl().getAttribute('aria-hidden')).toBe('true');
    expect(sidebarEl().style.width).toBe('0px');
    await userEvent.click(toggle());
    expect(sidebarEl().getAttribute('data-collapsed')).toBeNull();
    // Details disclosure stayed expanded across collapse/reopen!
    expect(host.querySelector('[data-testid="lerobot-segment-details"]')).not.toBeNull();

    // Imperative seekRequest seeks in-place without remounting dock
    const dockBefore = host.querySelector('[data-testid="lerobot-panel-dock"]');
    stateRef.current.setSeek({ id: 1, frame: 180 });
    await expect.poll(sliderFrame).toBe(180);
    expect(host.querySelector('[data-testid="lerobot-panel-dock"]')).toBe(dockBefore);

    stateRef.current.setSeek({ id: 2, timeSeconds: 1.5 });
    await expect.poll(sliderFrame).toBe(45);
    expect(host.querySelector('[data-testid="lerobot-panel-dock"]')).toBe(dockBefore);

    await expect.poll(() => document.querySelector('[data-aria-hidden="true"]')).toBeNull();
    await expectNoBlockingA11yViolations(
      host.querySelector('[data-testid="lerobot-resizable-sidebar"]')!,
    );
    await expectNoBlockingA11yViolations(
      host.querySelector('[data-testid="lerobot-playback-bar"]')!,
    );
    await expectNoBlockingA11yViolations(
      host.querySelector('[data-testid="lerobot-sidebar-toggle"]')!,
    );
    // Confirm button still works under structureReadOnly
    await userEvent.click(host.querySelector('[data-action="confirm"]')!);
    await expect
      .poll(() => stateRef.current.doc().episodes[0].segments[0].review)
      .toBe('confirmed');
  }, 60_000);

  it('shows empty SubtaskRangeTrack in controlled mode and subtask count badge on unselected segments', async () => {
    const initial: AnnotationDocument = {
      episodes: {
        0: {
          segments: [
            seg('s1', 0, 179, { subtasks: [] }),
            seg('s2', 180, TOTAL_FRAMES - 1, {
              subtasks: [
                { startFrame: 180, endFrame: 239, label: 'pick' },
                { startFrame: 240, endFrame: 299, label: 'drop' },
              ],
            }),
          ],
        },
      },
    };

    root.render(<InteractiveHost initial={initial} stateRef={stateRef} />);
    await waitReady();

    // Unselected segment s2 shows compact subtask count badge "2"
    expect(
      host.querySelector('[data-testid="lerobot-segment-subtask-count"]')?.textContent?.trim(),
    ).toBe('2');

    // Empty SubtaskRangeTrack is shown in controlled mode when segments exist
    const emptyInitial: AnnotationDocument = {
      episodes: {
        0: {
          segments: [seg('s1', 0, TOTAL_FRAMES - 1, { subtasks: [] })],
        },
      },
    };
    root.render(<InteractiveHost initial={emptyInitial} stateRef={stateRef} />);
    await expect.poll(() => host.querySelector('[aria-label="Subtasks"]')).not.toBeNull();
  }, 60_000);

  it('allows time-only edits on labelHint-only subtasks in EditSubtaskDialog', async () => {
    const initial: AnnotationDocument = {
      episodes: {
        0: {
          segments: [
            seg('s1', 0, TOTAL_FRAMES - 1, {
              subtasks: [
                {
                  startFrame: 0,
                  endFrame: 59,
                  label: '',
                  labelHint: 'Approach the object.',
                },
              ],
            }),
          ],
        },
      },
    };

    root.render(<InteractiveHost initial={initial} structureReadOnly stateRef={stateRef} />);
    await waitReady();

    await expect
      .poll(() => host.querySelectorAll('[data-testid="lerobot-subtask-edit"]').length)
      .toBe(1);
    await userEvent.click(host.querySelector('[data-testid="lerobot-subtask-edit"]')!);
    await expect.element(page.getByRole('dialog')).toBeVisible();

    // Dialog subtitle shows clean time range without raw frame numbers
    const descText = document.querySelector('[role="dialog"] p')?.textContent ?? '';
    expect(descText).toBe('0:00.0–0:02.0');

    // Leave label empty (placeholder shows labelHint), change Out time, and Save
    const timeInputs = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="lerobot-subtask-time-fields"] input',
    );
    await userEvent.clear(timeInputs[1]!);
    await userEvent.type(timeInputs[1]!, '0:03.00');
    await userEvent.click(page.getByRole('button', { name: 'Save', exact: true }));
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
    // Emitted change strips labelHint while preserving empty label + updated endFrame
    expect(stateRef.current.changes[0]).toEqual({
      op: 'update',
      episodeIndex: 0,
      id: 's1',
      patch: { subtasks: [{ startFrame: 0, endFrame: 89, label: '' }] },
    });
    expect(stateRef.current.doc().episodes[0].segments[0].subtasks[0]).toEqual({
      startFrame: 0,
      endFrame: 89,
      label: '',
      labelHint: 'Approach the object.',
    });
  }, 60_000);
});
