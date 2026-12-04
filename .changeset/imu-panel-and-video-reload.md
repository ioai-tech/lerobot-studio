---
"@ioai/lerobot-studio": patch
---

- Remove the auxiliary IMU readout card from the Raw Message panel so the JSON inspector never overlaps or clips at compact viewports, while keeping auxiliary series plotted in the Chart panel.
- Stagger concurrent multi-camera video loads (max 3 in flight with per-slot timeout), cleanly abort prior video sources on URL swap, keep `<video>` elements in layout during initial decode, reconcile `readyState >= 2` on listener attach, and hydrate the PlaybackBar timeline as soon as episode frames arrive.
