/**
 * Segment annotation model: any episode can be split into an ordered list of
 * non-overlapping frame ranges, each with a task, subtasks, host-declared
 * field values and a review state. Frames are inclusive and relative to the
 * dataset episode (row 0 = the episode's first frame).
 */

/** `to_review`: proposed and not yet confirmed by a person. */
export type ReviewState = 'to_review' | 'confirmed';

/**
 * How a segment is shown and counted: `excluded` when the host marks it
 * excluded (it wins over the review state), else its review state.
 */
export type SegmentReviewDisplay = ReviewState | 'excluded';

/** A labelled range inside a segment (inclusive episode frames). */
export interface SegmentSubtask {
  /** Inclusive first frame within the episode. */
  startFrame: number;
  /** Inclusive last frame within the episode. */
  endFrame: number;
  /** Subtask name; non-empty unless `labelHint` is set. */
  label: string;
  /**
   * Host display text for an empty `label` (for example the label in another
   * language): shown muted on the subtask track and as the rename dialog's
   * placeholder. An empty label with a hint is valid. It is never the label,
   * never in a change the viewer emits and never exported.
   */
  labelHint?: string;
}

/** Who made the segment: a person, or a suggestion (motion, a model, another process). */
export type SegmentOrigin = { kind: 'manual' } | { kind: 'suggested'; confidence?: number };

/** A read-only badge the host attaches (e.g. failed checks). */
export interface SegmentStatus {
  /** `warn` and `fail` put the segment in the Issues filter. */
  severity: 'info' | 'warn' | 'fail';
  /** Short text shown on the badge. */
  label: string;
  /** Optional number shown after the label. */
  count?: number;
}

/** Value of a host-declared field: `select` and `text` hold a string, `tags` a string list. */
export type SegmentFieldValue = string | string[] | null;

/** A host-provided task suggestion shown under the task input for 1-click apply. */
export interface SegmentTaskSuggestion {
  /** Suggested task description text. */
  text: string;
  /** Optional short badge shown beside the suggestion (e.g. `"95%"`). */
  badge?: string;
  /** Optional custom button label; defaults to the localized Apply copy. */
  actionLabel?: string;
}

/** One reviewed range of an episode; exported as its own episode. */
export interface Segment {
  /** Stable id from the host's `createSegmentId` (default `crypto.randomUUID()`). */
  id: string;
  /** Inclusive first frame within the episode. */
  startFrame: number;
  /** Inclusive last frame within the episode. */
  endFrame: number;
  /** Task text; `null` keeps the dataset episode's own task. */
  task: string | null;
  /**
   * Host display text while `task` is `null` (for example the task in another
   * language): shown muted in the segment list and details instead of the
   * inherited-task copy, and as the task input's placeholder. It is never the
   * task or the input's value, never in a change the viewer emits and never
   * exported.
   */
  taskHint?: string;
  /**
   * Host task suggestion shown under the task input with a 1-click apply button
   * while the segment is editable and its current task differs. Never emitted
   * in a change and never exported.
   */
  taskSuggestion?: SegmentTaskSuggestion;
  /** Subtasks inside this segment (episode frames), sorted, non-overlapping; gaps allowed. */
  subtasks: SegmentSubtask[];
  /** Values keyed by host field id. */
  values: Record<string, SegmentFieldValue>;
  /** Editing never changes it; only `confirm` sets `confirmed`. */
  review: ReviewState;
  /** Who made the segment. */
  origin: SegmentOrigin;
  /** Host badge, read-only for the viewer. */
  status?: SegmentStatus;
  /**
   * Host fact: the range is excluded (rejected, left out of what the host
   * builds from it). The viewer draws it greyed and hatched with the Excluded
   * text, never as confirmed or to review, and leaves it out of review progress,
   * the To review filter and Confirm all. Editing and confirming never change
   * it; a split keeps it on both halves.
   */
  excluded?: boolean;
  /** When true the viewer refuses every edit of this segment. */
  readOnly?: boolean;
}

/** Segments keyed by dataset `episode_index`. A missing or empty entry = the whole episode, unannotated. */
export interface AnnotationDocument {
  episodes: Record<number, { segments: Segment[] }>;
}

/** Fields an `update` may change. `values` merges key by key (`null` clears a key). */
export type SegmentPatch = Partial<
  Pick<Segment, 'startFrame' | 'endFrame' | 'task' | 'subtasks' | 'values'>
>;

/** A typed edit. Hosts persist these; the viewer's undo emits the inverse change. */
export type AnnotationChange =
  | { op: 'create'; episodeIndex: number; segment: Segment }
  | { op: 'update'; episodeIndex: number; id: string; patch: SegmentPatch }
  | { op: 'delete'; episodeIndex: number; id: string }
  /** Inverse of `delete`: brings the segment back with its fields. */
  | { op: 'restore'; episodeIndex: number; segment: Segment }
  /** Left part keeps `id` (`startFrame..atFrame-1`); the right part gets `newId` (`atFrame..endFrame`). */
  | { op: 'split'; episodeIndex: number; id: string; atFrame: number; newId: string }
  /** `withId` must be the segment right after `id`; the result keeps `id`. */
  | { op: 'merge'; episodeIndex: number; id: string; withId: string }
  /** Inverse of `merge`: `id` returns to `before` and `restored` comes back. */
  | { op: 'unmerge'; episodeIndex: number; id: string; restored: Segment; before: Segment }
  | { op: 'confirm'; episodeIndex: number; ids: string[] };

export type AnnotationChangeOp = AnnotationChange['op'];

/**
 * The undo of a Confirm: the segments go back to `to_review`. The viewer sends
 * it only to a host that passes `annotation.onUnconfirm`, never to `onChange`,
 * so `AnnotationChange` stays the eight ops a host already handles.
 * `applyChange` applies it; its inverse is `confirm`.
 */
export interface AnnotationUnconfirm {
  op: 'unconfirm';
  episodeIndex: number;
  /** Segments to put back to review (those the undone Confirm confirmed). */
  ids: string[];
}

/** @internal Every change the viewer's editing engine applies: the host ops and `unconfirm`. */
export type ViewerChange = AnnotationChange | AnnotationUnconfirm;

/** @internal A refusal of any `ViewerChange`. */
export type ViewerRefusal = Omit<AnnotationRefusal, 'op'> & { op: ViewerChange['op'] };

/** A host-declared field rendered in the inspector, in order. */
export interface AnnotationField {
  /** Key in `segment.values`; also the export column `segment_<id>`. */
  id: string;
  /** Label shown in the inspector. */
  label: string;
  /** `select`: one option; `tags`: a string list; `text`: free text. */
  kind: 'select' | 'tags' | 'text';
  /** `select` options; `key` is a single-key shortcut that sets the option. */
  options?: Array<{
    value: string;
    label: string;
    key?: '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
  }>;
  /** `tags` / `text` suggestions. */
  suggestions?: string[];
  /**
   * A new segment (`N`) starts with this field's value from the segment it
   * continues (the one before it, else the one after it), as it starts with
   * that segment's task. A split keeps every value on both halves either way.
   */
  inherit?: boolean;
  /**
   * When true, rendered as static read-only metadata even while the segment is
   * editable, and updates to this field are refused.
   */
  readOnly?: boolean;
  /**
   * Placement in the segment inspector. `'primary'` (default) renders directly;
   * `'details'` groups into a collapsible disclosure at the bottom.
   * @defaultValue 'primary'
   */
  section?: 'primary' | 'details';
}

export type AnnotationRefusalCode =
  | 'EPISODE_UNKNOWN'
  | 'SEGMENT_NOT_FOUND'
  | 'SEGMENT_ID_TAKEN'
  | 'SEGMENT_ID_INVALID'
  | 'SEGMENT_READ_ONLY'
  | 'STRUCTURE_READ_ONLY'
  | 'RANGE_INVALID'
  | 'RANGE_OUTSIDE_EPISODE'
  | 'SEGMENT_OVERLAP'
  | 'SUBTASK_INVALID'
  | 'SUBTASK_OUTSIDE_SEGMENT'
  | 'SUBTASK_OVERLAP'
  | 'FIELD_UNKNOWN'
  | 'FIELD_INVALID'
  | 'FIELD_READ_ONLY'
  | 'PATCH_INVALID'
  | 'SPLIT_OUTSIDE_SEGMENT'
  | 'MERGE_NOT_ADJACENT'
  | 'UNMERGE_MISMATCH';

/** Why a change was refused. The reducer never clamps or drops input silently. */
export interface AnnotationRefusal {
  code: AnnotationRefusalCode;
  op: AnnotationChangeOp;
  episodeIndex: number;
  /** The segment the change targets, when there is one. */
  segmentId?: string;
  /** The other segment involved (overlap, merge). */
  otherId?: string;
  /** The field involved. */
  fieldId?: string;
  /** English diagnostic for logs; UIs translate `code`. */
  message: string;
}

/** What the reducer needs to know about the dataset. */
export interface AnnotationContext {
  /** Number of frames of a dataset episode, or `undefined` when it does not exist. */
  episodeLength: (episodeIndex: number) => number | undefined;
  /** Declared fields. When given, `values` are checked against them. */
  fields?: readonly AnnotationField[];
  /**
   * When true, structural segment mutations (create, delete, restore, split,
   * merge, unmerge, and `startFrame` / `endFrame` patches) are refused while
   * task, custom fields, subtasks, confirm, and unconfirm remain allowed.
   */
  structureReadOnly?: boolean;
}

export type ApplyChangeResult =
  | {
      ok: true;
      doc: AnnotationDocument;
      /** The change that undoes this one, or `null` (confirm has no inverse). */
      inverse: AnnotationChange | null;
    }
  | { ok: false; refusal: AnnotationRefusal };

/** What `applyChange` returns for an `AnnotationUnconfirm`. */
export type ApplyUnconfirmResult =
  | {
      ok: true;
      doc: AnnotationDocument;
      /** `confirm` of the segments it put back to review, or `null` when there were none. */
      inverse: AnnotationChange | null;
    }
  | { ok: false; refusal: Omit<AnnotationRefusal, 'op'> & { op: 'unconfirm' } };

/** @internal What the editing engine's reducer returns for any `ViewerChange`. */
export type ViewerApplyResult =
  | { ok: true; doc: AnnotationDocument; inverse: AnnotationChange | null }
  | { ok: false; refusal: ViewerRefusal };
