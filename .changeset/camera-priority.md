---
'@ioai/lerobot-studio': minor
---

Cameras open in order, so a multi-camera recording on a slow link shows its timeline and first camera early (a 6-camera 2048×1536 recording on a 9 Mbit/s link: the first camera at 3–4 s instead of 7.7 s, the chart's auxiliary series no longer behind the video). No camera reads before the episode's timeline is in; then the first camera of the layout (in the dataset's feature order) loads while the remaining chart columns and the `auxiliarySeries` load; every other camera starts once that camera shows its first frame (or fails, or after 4 s) and the charts are in. Play starts every camera at once; a source swap and a retry are not delayed. Before, all cameras started with the episode's data, each read about 2 MB ahead before showing a frame, and six of them split the link six ways (and, over HTTP/1.1, held all six connections to the storage host).

- **`cameraPosters`** (new prop, `Record<featureKey, url>`): a still per camera, shown at once with a small loading mark until the camera's own first frame is decoded.
- While a dataset opens, the episode sidebar's column and the playback bar's row are held at their size, so the cameras and the chart no longer jump sideways when the episode list arrives (a layout shift of 0.16 in the embedding console).
- The chart panel's toolbar says what its line styles mean (dashed: action, solid: state) when it draws both.
