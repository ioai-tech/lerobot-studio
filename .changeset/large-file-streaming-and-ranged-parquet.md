---
"@ioai/lerobot-studio": patch
---

- Stream large remote TAR archives over HTTP Range requests (with adaptive 2–64 KiB header read-ahead, PAX/GNU LongName/base-256 support, direct `readRange` for Parquet files, and OPFS-backed media URLs) instead of materializing the full archive in JS memory.
- Add OPFS streaming decompression for `.tar.gz` archives, zero-copy `File.slice()` `readRange` and `getObjectUrl` for local/OPFS `.tar` archives, and OPFS/BlobWriter `readRange` and `getObjectUrl` for `.zip` archives.
- Decode embedded Parquet image columns (`ParquetImageService`) and episode tables (`LeRobotDataLoader.getEpisodeTable`) via ranged row-group/window reads (`ParquetRangeReader` + `ParquetFile.fromFile(SparseFile)`) with lazy page fetching for large indexed chunks, and raise default safety limits (`maxMaterializedBytes` 512 MiB → 4 GiB, `maxTarGzOutputBytes` / `MAX_FULL_ARCHIVE_DOWNLOAD_BYTES` → 64 GiB) so multi-GB datasets visualize smoothly.
