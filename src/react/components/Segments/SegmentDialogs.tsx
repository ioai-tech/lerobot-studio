import { useTranslation } from 'react-i18next';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui';
import { useLeRobotSegments } from '../../contexts/LeRobotContext';
import {
  MARKER_STEP_KEYS,
  SEGMENT_SHORTCUTS,
  type SegmentShortcutId,
} from '../../hooks/segmentShortcuts';
import { formatKeycap } from '../../hooks/formatShortcut';

/** Playback keys shown in the sheet next to the segment keys. */
const PLAYBACK_KEYS: Array<{ keys: string; labelKey: string }> = [
  { keys: 'Space', labelKey: 'segments.shortcuts.playPause' },
  { keys: '← →', labelKey: 'segments.shortcuts.frameStep' },
  { keys: 'Shift+← →', labelKey: 'segments.shortcuts.frameStep10' },
  { keys: 'Home / End', labelKey: 'segments.shortcuts.firstLast' },
];

type ShortcutGroupId = 'playback' | 'editing' | 'boundaries' | 'navigation';

const SHORTCUT_GROUP: Record<SegmentShortcutId, ShortcutGroupId> = {
  new: 'editing',
  split: 'editing',
  merge: 'editing',
  delete: 'editing',
  confirm: 'editing',
  confirmAll: 'editing',
  undo: 'editing',
  redo: 'editing',
  setIn: 'boundaries',
  setOut: 'boundaries',
  nudgeBack: 'boundaries',
  nudgeForward: 'boundaries',
  nudgeBackSecond: 'boundaries',
  nudgeForwardSecond: 'boundaries',
  subtaskStart: 'boundaries',
  subtaskEnd: 'boundaries',
  previous: 'navigation',
  next: 'navigation',
  nextUncovered: 'navigation',
  loop: 'navigation',
  help: 'navigation',
};

type ShortcutRow = { keys: string; label: string };

function KeycapList({ keys }: { keys: string }) {
  const parts = keys.split(' / ');
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {parts.map((part, idx) => (
        <span key={part} className="inline-flex items-center gap-1">
          {idx > 0 ? <span className="text-[10px] text-muted-foreground">/</span> : null}
          <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-muted px-1.5 font-mono text-[11px] leading-none text-foreground shadow-xs">
            {formatKeycap(part)}
          </kbd>
        </span>
      ))}
    </span>
  );
}

/** `?` sheet: every key, categorized and generated from the same table as the handler. */
function ShortcutSheet() {
  const { t } = useTranslation();
  const segments = useLeRobotSegments();

  const grouped: Record<ShortcutGroupId, ShortcutRow[]> = {
    playback: [
      ...PLAYBACK_KEYS.map((row) => ({ keys: row.keys, label: t(row.labelKey) })),
      ...(segments.keyMarkerRow?.lane
        ? [
            {
              keys: `${MARKER_STEP_KEYS.previous} / ${MARKER_STEP_KEYS.next}`,
              label: t('markers.lane.keys', { label: segments.keyMarkerRow.lane.label }),
            },
          ]
        : []),
    ],
    editing: [],
    boundaries: [],
    navigation: [],
  };

  for (const item of SEGMENT_SHORTCUTS) {
    if (item.edit && !segments.canEdit) continue;
    if (item.structure && !segments.canEditStructure) continue;
    if (!segments.segmentReview && (item.id === 'confirm' || item.id === 'confirmAll')) continue;
    if (!segments.canEditSubtasks && (item.id === 'subtaskStart' || item.id === 'subtaskEnd')) {
      continue;
    }
    grouped[SHORTCUT_GROUP[item.id]].push({
      keys: item.keys.join(' / '),
      label: t(`segments.actions.${item.id}`),
    });
  }

  if (segments.canEdit) {
    for (const field of segments.fields) {
      if (field.readOnly) continue;
      for (const option of field.options ?? []) {
        if (!option.key) continue;
        grouped.navigation.push({
          keys: option.key,
          label: `${field.label}: ${option.label}`,
        });
      }
    }
  }

  const sections: Array<{ id: ShortcutGroupId; title: string; rows: ShortcutRow[] }> = (
    [
      { id: 'playback', title: t('segments.shortcuts.groups.playback', 'Playback') },
      { id: 'editing', title: t('segments.shortcuts.groups.editing', 'Segment editing') },
      {
        id: 'boundaries',
        title: t('segments.shortcuts.groups.boundaries', 'Boundaries & subtasks'),
      },
      { id: 'navigation', title: t('segments.shortcuts.groups.navigation', 'Navigation & fields') },
    ] as const
  )
    .map((sec) => ({ ...sec, rows: grouped[sec.id] }))
    .filter((sec) => sec.rows.length > 0);

  return (
    <Dialog open={segments.shortcutSheetOpen} onOpenChange={segments.setShortcutSheetOpen}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('segments.shortcuts.title')}</DialogTitle>
          <DialogDescription>{t('segments.shortcuts.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-x-6 gap-y-5 pt-1 sm:grid-cols-2">
          {sections.map((section) => (
            <div key={section.id} className="space-y-2">
              <h4 className="border-b border-border/60 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {section.title}
              </h4>
              <dl className="space-y-1.5">
                {section.rows.map((row) => (
                  <div
                    key={`${row.keys}-${row.label}`}
                    className="flex items-center justify-between gap-3 text-xs"
                  >
                    <dt className="min-w-0 text-foreground/90">{row.label}</dt>
                    <dd className="shrink-0">
                      <KeycapList keys={row.keys} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Shift+A asks once before confirming every to-review segment in the current filter. */
function ConfirmAllDialog() {
  const { t } = useTranslation();
  const segments = useLeRobotSegments();
  if (!segments.segmentReview) return null;
  const count = segments.toReviewInView.length;
  return (
    <Dialog open={segments.confirmAllOpen} onOpenChange={segments.setConfirmAllOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('segments.confirmAll.title', { count })}</DialogTitle>
          <DialogDescription>
            {segments.undoConfirm
              ? t('segments.confirmAll.descriptionUndoable')
              : t('segments.confirmAll.description')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => segments.setConfirmAllOpen(false)}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            autoFocus
            onClick={() => {
              segments.confirmIds(segments.toReviewInView);
              segments.setConfirmAllOpen(false);
            }}
          >
            {t('segments.confirmAll.confirm', { count })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SegmentDialogs() {
  return (
    <>
      <ShortcutSheet />
      <ConfirmAllDialog />
    </>
  );
}
