---
'@ioai/lerobot-studio': minor
---

Redesign the playback dock, segment quick-action bar, sidebar property inspector, and keyboard shortcuts dialog for higher visual clarity and vertical canvas headroom.

- **Unified full-width timeline & playhead needle**: The timeline now spans the full viewer width with a continuous 60 fps vertical playhead needle slicing across the segment, subtask, and marker tracks, hover scrub timecode/frame preview, refined segment edge handles that clear `#n` labels, and smart subtask track visibility (hidden when no subtasks exist unless actively marking a subtask or in standalone pause-to-label mode).
- **Single-row transport & quick-action bar**: Replaced the multi-row inline keycap wall with a sleek single-row toolbar (`SegmentActionBar`) grouping create/mark/edit, navigation/loop, and history/overflow icon buttons. Every action displays its platform-aware keyboard shortcut (`⌘Z` on macOS, `Ctrl+Z` on Windows/Linux) in hover tooltips (including disabled buttons) and responsive overflow (`⋯`) prevents wrapping at every viewport width. Active subtask marking uses a contextual banner above the timeline with an instant End / Cancel bar and clears its notice cleanly on cancel or `Escape`.
- **Sidebar segment property inspector**: Moved segment details (`In`, `Out`, `Task`, and custom host fields) out of the bottom dock into a collapsible vertical property sheet with a sticky header at the bottom of the episode sidebar (with a bounded inline fallback when `showSidebar={false}`), reclaiming ~140–200 px of vertical height for cameras and charts.
- **Categorized keyboard shortcuts dialog & host chrome polish**: Organized the `?` shortcuts modal into a 2×2 categorized cheatsheet (`Playback`, `Segment editing`, `Boundaries & subtasks`, `Navigation & fields`; new message keys `segments.shortcuts.groups.playback`, `editing`, `boundaries`, and `navigation`) and capped multi-notice stacks in `HostChrome` so the segment list stays visible.
