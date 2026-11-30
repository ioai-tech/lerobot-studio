---
'@ioai/lerobot-studio': minor
---

Cameras open in order, so a multi-camera recording on a slow link shows its timeline, its chart and its first camera early. No camera reads before the episode's timeline is in; then the first camera of the layout (in the dataset's feature order) loads while the remaining chart columns and the `auxiliarySeries` load; every other camera starts once that camera shows its first frame (or fails) and the charts are in, or 4 s after the first camera started, whichever comes first. Play starts every camera at once; a source swap and a retry are not delayed. Before, all cameras started with the episode's data, each read about 2 MB ahead before showing a frame, and they split the link with the chart's data (and, over HTTP/1.1, held all six connections to the storage host).

Measured on a 6-camera 2048×1536 recording (≈94 MB per camera) with an IMU series of 1.5 MB, Chrome on the Fast 4G profile (9 Mbit/s, 165 ms), viewer code preloaded: the first camera 3.8–4.0 s → 2.4–2.9 s and the IMU chart data 10.9–11.5 s → 4.6–5.1 s; the other five cameras show their first frame later, 4.0–4.5 s → 7.4–11 s, because they now wait for the chart data and the first camera's read-ahead. A host that passes `cameraPosters` shows those cameras' stills meanwhile.

- **`cameraPosters`** (new prop, `Record<featureKey, url>`): a still per camera, shown at once with a small loading mark until the camera's own first frame is decoded.
- While a dataset opens, the episode sidebar's column and the playback bar's row are held at their size, so the cameras and the chart no longer jump sideways when the episode list arrives (a layout shift of 0.16 in the embedding console).
- The chart panel's toolbar says what its line styles mean (dashed: action, solid: state) when it draws both.
