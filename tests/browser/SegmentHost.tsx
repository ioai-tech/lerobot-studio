import React, { useCallback, useMemo, useRef, useState } from 'react';
import { LeRobotViewer } from '@/components/LeRobotViewer';
import {
  applyViewerChange,
  type AnnotationChange,
  type AnnotationDocument,
  type AnnotationUnconfirm,
} from '@/core';
import type { LeRobotAnnotationSaveState } from '@/contexts/annotationTypes';
import type { LeRobotSelection } from '@/contexts/hostTypes';
import type { LeRobotKeyboardScope } from '@/hooks/pageKeys';
import type { DataSource } from '@/platform';
import type { LeRobotMessages } from '@/i18n/messageKeys';
import { FetchDataSource } from './fixtures';
import { FIXTURE, ctx, fields as defaultFields, type HostLog } from './segmentHarness';
import type { AnnotationField, TimelineMarker } from '@/core';
import type { LeRobotStackedLayout } from '@/components/LeRobotViewer';

/**
 * A host that persists changes after `delayMs` (late answers) or refuses
 * every change when `refuse` is set.
 */
export function Host({
  initial,
  log,
  delayMs = 0,
  refuse = false,
  readOnly = false,
  editable = true,
  dataset = FIXTURE,
  dataSource,
  fields = defaultFields,
  language = 'en',
  keyboardScope,
  onSelectionChange,
  segmentReview,
  undoConfirm,
  markers,
  stackedLayout,
}: {
  initial: AnnotationDocument;
  log: HostLog;
  delayMs?: number;
  refuse?: boolean;
  readOnly?: boolean;
  editable?: boolean;
  /** Dataset path served to the viewer (default: the 2 × 3-frame v3 fixture). */
  dataset?: string;
  /** A data source instead of `dataset` (e.g. one that declares more cameras). */
  dataSource?: DataSource;
  fields?: AnnotationField[];
  language?: string;
  keyboardScope?: LeRobotKeyboardScope;
  onSelectionChange?: (selection: LeRobotSelection) => void;
  /** `LeRobotViewer`'s `segmentReview` (omitted: the default). */
  segmentReview?: boolean;
  /** Pass `annotation.onUnconfirm` (Confirm becomes an undo step); omitted: the default. */
  undoConfirm?: boolean;
  markers?: TimelineMarker[];
  stackedLayout?: LeRobotStackedLayout;
}) {
  const [value, setValue] = useState(initial);
  const [saveState, setSaveState] = useState<LeRobotAnnotationSaveState>({ kind: 'idle' });
  const valueRef = useRef(value);
  const next = useRef(0);
  log.value = () => valueRef.current;
  log.setValue = (doc) => {
    valueRef.current = doc;
    setValue(doc);
  };
  const onChange = useCallback(
    (change: AnnotationChange | AnnotationUnconfirm, meta: { changeId: string }) => {
      log.changes.push(change);
      if (refuse) {
        setSaveState({ kind: 'refused', message: 'Server says no', changeIds: [meta.changeId] });
        return;
      }
      setSaveState({ kind: 'saving' });
      const answer = () => {
        const result = applyViewerChange(valueRef.current, change, ctx);
        if (!result.ok) {
          setSaveState({
            kind: 'refused',
            message: result.refusal.code,
            changeIds: [meta.changeId],
          });
          return;
        }
        valueRef.current = result.doc;
        setValue(result.doc);
        setSaveState({ kind: 'saved' });
      };
      if (delayMs > 0) setTimeout(answer, delayMs);
      else answer();
    },
    [delayMs, log, refuse],
  );
  const annotation = useMemo(
    () =>
      editable
        ? {
            value,
            onChange,
            saveState,
            createSegmentId: () => `new-${++next.current}`,
            ...(undoConfirm
              ? {
                  onUnconfirm: (change: AnnotationUnconfirm, meta: { changeId: string }) => {
                    log.unconfirmCalls = (log.unconfirmCalls ?? 0) + 1;
                    onChange(change, meta);
                  },
                }
              : {}),
          }
        : { value },
    [editable, log, onChange, saveState, undoConfirm, value],
  );
  return (
    <LeRobotViewer
      dataSource={useMemo(() => dataSource ?? new FetchDataSource(dataset), [dataSource, dataset])}
      language={language}
      keyboardScope={keyboardScope}
      onSelectionChange={onSelectionChange}
      annotation={annotation}
      readOnly={readOnly}
      fields={fields}
      {...(segmentReview === undefined ? {} : { segmentReview })}
      {...(markers === undefined ? {} : { markers })}
      {...(stackedLayout === undefined ? {} : { stackedLayout })}
      messages={
        {
          'segments.progress': '{{confirmed}} of {{total}} reviewed',
          // Copy outside segments is the host's to rename too.
          'sidebar.episodesCount': '{count, plural, one {# take} other {# takes}}',
          // Standalone-app copy is not a host key: ignored.
          'seo.title': 'INTERNAL COPY',
        } as LeRobotMessages
      }
    />
  );
}
