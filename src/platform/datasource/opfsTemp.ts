import { Gunzip } from 'fflate';
import type { ProgressHandler } from '@/core';
import { DataSourceSafetyError, type DataSourceSafetyLimits } from './inputSafety';

type OpfsStorage = StorageManager & {
  getDirectory?: () => Promise<FileSystemDirectoryHandle>;
};

export interface OpfsTempFile {
  file: File;
  cleanup: () => Promise<void>;
}

function makeTempName(prefix: string): string {
  const unique =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `lerobot-studio-${prefix}-${unique}.tmp`;
}

/**
 * Returns the Origin Private File System root directory when available in this
 * browser context, or `null` in Node / private contexts without OPFS writable
 * streams.
 */
export async function getOpfsDirectory(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || !navigator.storage) return null;
  const storage = navigator.storage as OpfsStorage;
  if (typeof storage.getDirectory !== 'function') return null;
  try {
    const dir = await storage.getDirectory();
    if (!dir || typeof dir.getFileHandle !== 'function') return null;
    return dir;
  } catch {
    return null;
  }
}

/**
 * Checks whether the browser reports enough remaining storage quota for
 * `expectedBytes` (with a 10% headroom margin). Best-effort: if `estimate()` is
 * absent or lacks `quota`, allows the write to proceed.
 */
export async function assertOpfsQuota(expectedBytes: number | undefined): Promise<void> {
  if (!expectedBytes || expectedBytes <= 0) return;
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return;
  try {
    const estimate = await navigator.storage.estimate();
    if (
      estimate?.quota !== undefined &&
      (estimate.usage ?? 0) + expectedBytes > estimate.quota * 0.9
    ) {
      throw new Error('Insufficient browser storage for this file');
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('Insufficient browser storage')) {
      throw error;
    }
    // Ignore estimate() failures in restricted contexts.
  }
}

/**
 * Streams a `ReadableStream<Uint8Array>` directly into an OPFS temporary file
 * without accumulating bytes in the JavaScript heap. Returns `null` when OPFS
 * is unavailable so the caller can fall back to an in-memory path.
 */
export async function streamToOpfsFile(
  stream: ReadableStream<Uint8Array>,
  options: {
    prefix: string;
    expectedBytes?: number;
    maxBytes: number;
    mimeType?: string;
    phase?: 'download' | 'read';
    message?: string;
    onProgress?: ProgressHandler;
    signal?: AbortSignal;
  },
): Promise<OpfsTempFile | null> {
  const directory = await getOpfsDirectory();
  if (!directory) return null;

  const expected = options.expectedBytes ?? 0;
  if (Number.isFinite(expected) && expected > options.maxBytes) {
    await stream.cancel().catch(() => undefined);
    throw new DataSourceSafetyError(
      'MATERIALIZED_SIZE_LIMIT',
      `Stream exceeds the ${options.maxBytes} byte safety limit`,
      { declaredSize: expected, limit: options.maxBytes },
    );
  }
  await assertOpfsQuota(expected);

  const name = makeTempName(options.prefix);
  const fileHandle = await directory.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  const reader = stream.getReader();
  let loaded = 0;

  try {
    while (true) {
      if (options.signal?.aborted) throw new DOMException('Download cancelled', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.byteLength;
      if (loaded > options.maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new DataSourceSafetyError(
          'MATERIALIZED_SIZE_LIMIT',
          `Stream exceeds the ${options.maxBytes} byte safety limit`,
          { loaded, limit: options.maxBytes },
        );
      }
      await writable.write(value as unknown as BufferSource);
      options.onProgress?.({
        phase: options.phase ?? 'download',
        loaded,
        total: expected || undefined,
        message: options.message,
      });
    }
    await writable.close();
    const rawFile = await fileHandle.getFile();
    const file =
      options.mimeType && rawFile.type !== options.mimeType
        ? new File([rawFile], rawFile.name, { type: options.mimeType })
        : rawFile;
    return {
      file,
      cleanup: () => directory.removeEntry(name).catch(() => undefined),
    };
  } catch (error) {
    await writable.abort().catch(() => undefined);
    await directory.removeEntry(name).catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Stream-decompresses a gzip stream directly into an OPFS temporary file with
 * constant memory usage, enforcing compression ratio and total output limits.
 * Returns `null` when OPFS is unavailable so callers can fall back to bounded
 * in-memory decompression.
 */
export async function gunzipToOpfsFile(
  stream: ReadableStream<Uint8Array>,
  compressedSize: number | undefined,
  limits: Readonly<DataSourceSafetyLimits>,
  onProgress?: ProgressHandler,
  signal?: AbortSignal,
): Promise<OpfsTempFile | null> {
  const directory = await getOpfsDirectory();
  if (!directory) return null;

  await assertOpfsQuota(compressedSize);

  const name = makeTempName('targz');
  const fileHandle = await directory.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  const maxOutputBytes = limits.maxTarGzOutputBytes;
  let outputBytes = 0;

  const checkChunk = (chunk: Uint8Array) => {
    outputBytes += chunk.byteLength;
    if (
      compressedSize !== undefined &&
      outputBytes >= limits.compressionRatioFloorBytes &&
      (compressedSize <= 0 || outputBytes / compressedSize > limits.maxCompressionRatio)
    ) {
      throw new DataSourceSafetyError(
        'COMPRESSION_RATIO_LIMIT',
        'TAR.GZ has a suspicious compression ratio',
        { compressedSize, outputBytes, limit: limits.maxCompressionRatio },
      );
    }
    if (outputBytes > maxOutputBytes) {
      throw new DataSourceSafetyError(
        'TOTAL_SIZE_LIMIT',
        'TAR.GZ decompressed output exceeds the safety limit',
        { outputBytes, limit: maxOutputBytes },
      );
    }
  };

  try {
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('gzip');
      const reader = stream
        .pipeThrough(ds as unknown as TransformStream<Uint8Array, Uint8Array>)
        .getReader();
      try {
        while (true) {
          if (signal?.aborted) throw new DOMException('Decompression cancelled', 'AbortError');
          const { done, value } = await reader.read();
          if (done) break;
          checkChunk(value);
          await writable.write(value as unknown as BufferSource);
          onProgress?.({
            phase: 'gunzip',
            loaded: outputBytes,
            total: undefined,
            message: 'Decompressing archive...',
          });
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } else {
      const inputReader = stream.getReader();
      const pendingChunks: Uint8Array[] = [];
      let inflateError: Error | null = null;
      const gunzip = new Gunzip((chunk) => {
        try {
          checkChunk(chunk);
          pendingChunks.push(chunk);
        } catch (error) {
          inflateError = error as Error;
        }
      });
      try {
        while (true) {
          if (signal?.aborted) throw new DOMException('Decompression cancelled', 'AbortError');
          const { done, value } = await inputReader.read();
          gunzip.push(value ?? new Uint8Array(0), done);
          if (inflateError) throw inflateError;
          while (pendingChunks.length > 0) {
            const next = pendingChunks.shift()!;
            await writable.write(next as unknown as BufferSource);
          }
          onProgress?.({
            phase: 'gunzip',
            loaded: outputBytes,
            total: undefined,
            message: 'Decompressing archive...',
          });
          if (done) break;
        }
      } finally {
        await inputReader.cancel().catch(() => undefined);
        inputReader.releaseLock();
      }
    }

    await writable.close();
    return {
      file: await fileHandle.getFile(),
      cleanup: () => directory.removeEntry(name).catch(() => undefined),
    };
  } catch (error) {
    await writable.abort().catch(() => undefined);
    await directory.removeEntry(name).catch(() => undefined);
    throw error;
  }
}

/**
 * Writes a ZIP entry directly into an OPFS temporary file via a WritableStream
 * adapter, avoiding JS-heap materialization. Returns `null` if OPFS is
 * unavailable.
 */
export async function extractZipEntryToOpfs(
  entry: {
    getData: (writer: WritableStream<Uint8Array>) => Promise<unknown>;
    uncompressedSize?: number;
  },
  prefix: string,
  mimeType?: string,
): Promise<OpfsTempFile | null> {
  const directory = await getOpfsDirectory();
  if (!directory) return null;

  await assertOpfsQuota(Number(entry.uncompressedSize ?? 0) || undefined);

  const name = makeTempName(prefix);
  const fileHandle = await directory.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  let closed = false;
  const sink =
    typeof WritableStream !== 'undefined' && writable instanceof WritableStream
      ? (writable as unknown as WritableStream<Uint8Array>)
      : new WritableStream<Uint8Array>({
          async write(chunk) {
            await writable.write(chunk as unknown as BufferSource);
          },
          async close() {
            closed = true;
            await writable.close();
          },
          async abort() {
            await writable.abort();
          },
        });
  try {
    await entry.getData(sink);
    if (!closed) {
      try {
        await writable.close();
      } catch {
        // already closed by zip.js
      }
    }
    const rawFile = await fileHandle.getFile();
    const file =
      mimeType && rawFile.type !== mimeType
        ? new File([rawFile], rawFile.name, { type: mimeType })
        : rawFile;
    return {
      file,
      cleanup: () => directory.removeEntry(name).catch(() => undefined),
    };
  } catch (error) {
    await writable.abort().catch(() => undefined);
    await directory.removeEntry(name).catch(() => undefined);
    throw error;
  }
}
