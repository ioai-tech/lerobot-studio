import { fileNotFoundError } from '../../core/datasource/readError';
import {
  ZipReader,
  BlobReader,
  BlobWriter,
  HttpReader,
  TextWriter,
  Uint8ArrayWriter,
} from '@zip.js/zip.js';
import { Gunzip } from 'fflate';
import {
  assertMaterializable,
  DataSourceSafetyError,
  type DataSourceSafetyLimits,
  resolveSafetyLimits,
  validateEntrySizes,
  validateUntrustedPath,
} from './inputSafety';
import type { OpfsTempFile } from './opfsTemp';
import { MAX_FULL_ARCHIVE_DOWNLOAD_BYTES } from './remotePreflight';
import { isDirectoryFile, type DirectoryFile } from '../utils/droppedEntries';

const loadOpfsTemp = () => import('./opfsTemp');

/** Entries larger than this are streamed to OPFS instead of held in JS heap when OPFS is available. */
const OPFS_ENTRY_THRESHOLD_BYTES = 16 * 1024 * 1024;
/** Maximum OPFS-extracted entries cached per archive source before evicting the oldest. */
const MAX_OPFS_ENTRY_CACHE = 8;

/**
 * 简易 LRU cache for blob URLs.
 * 被淘汰项会自动 URL.revokeObjectURL，防止内存泄漏。
 * （旧实现使用 Map 无上限增长，大型数据集下 video blob URL 会累积 GB 级内存）。
 */
const OBJECT_URL_CACHE_SIZE = 64;

class BlobUrlLruCache {
  private map = new Map<string, string>();
  private max: number;
  constructor(max: number = OBJECT_URL_CACHE_SIZE) {
    this.max = max;
  }

  /** 按逻辑路径失效：cache key 形如 `${mime}:${normalizedPath}`，mime 可能含 `/`（如 video/mp4） */
  invalidatePath(normalizedPath: string): void {
    const needle = `:${normalizedPath}`;
    const keysToRemove: string[] = [];
    this.map.forEach((_url, key) => {
      if (key.endsWith(needle)) {
        keysToRemove.push(key);
      }
    });
    for (const key of keysToRemove) {
      const old = this.map.get(key);
      if (old !== undefined) {
        this.map.delete(key);
        if (old.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(old);
          } catch {
            /* ignore */
          }
        }
      }
    }
  }

  get(key: string): string | undefined {
    const v = this.map.get(key);
    if (!v) return undefined;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  set(key: string, url: string): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.max) {
      const oldestKey = this.map.keys().next().value as string | undefined;
      if (oldestKey !== undefined) {
        const old = this.map.get(oldestKey);
        this.map.delete(oldestKey);
        if (old && old.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(old);
          } catch {
            /* ignore */
          }
        }
      }
    }
    this.map.set(key, url);
  }

  forEach(fn: (url: string, key: string) => void): void {
    this.map.forEach((url, key) => fn(url, key));
  }

  clear(): void {
    this.map.forEach((url) => {
      if (url.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore */
        }
      }
    });
    this.map.clear();
  }
}

import type {
  ByteRangeResult,
  DataSource,
  ProgressHandler,
  ProgressInfo,
  LoadingPhase,
} from '@/core';
export type { DataSource, ProgressHandler, ProgressInfo, LoadingPhase };

function normalizePath(path: string): string {
  let normalized = path.replace(/\\/g, '/');
  normalized = normalized.replace(/^\.\/+/, '');
  normalized = normalized.replace(/\/{2,}/g, '/');
  normalized = normalized.replace(/^\/+/, '');
  return normalized;
}

function getDatasetRootPrefix(paths: string[]): string {
  for (const raw of paths) {
    const p = normalizePath(raw);
    if (p === 'meta/info.json') return '';
    if (p.endsWith('/meta/info.json')) {
      return p.slice(0, p.length - 'meta/info.json'.length);
    }
  }
  throw new Error('Not a valid LeRobot dataset: meta/info.json not found in archive');
}

abstract class BaseZipDataSource implements DataSource {
  protected zipReader: ZipReader<any>;
  protected entryMap: Map<string, any> = new Map();
  protected datasetRootPrefix = '';
  protected objectUrlCache: BlobUrlLruCache = new BlobUrlLruCache();
  protected objectUrlLoading: Map<string, Promise<string>> = new Map();
  protected opfsFiles: Map<string, OpfsTempFile> = new Map();
  protected opfsExtracting: Map<string, Promise<OpfsTempFile | null>> = new Map();
  protected initPromise: Promise<void> | null = null;
  protected readonly limits: Readonly<DataSourceSafetyLimits>;

  constructor(zipReader: ZipReader<any>, limitOverrides?: Partial<DataSourceSafetyLimits>) {
    this.zipReader = zipReader;
    this.limits = resolveSafetyLimits(limitOverrides);
  }

  protected resolvePath(path: string): string {
    const normalized = normalizePath(path);
    return `${this.datasetRootPrefix}${normalized}`;
  }

  protected async ensureInitialized() {
    if (this.entryMap.size > 0) return;
    if (this.initPromise) {
      await this.initPromise;
      return;
    }

    this.initPromise = (async () => {
      let totalBytes = 0;
      let count = 0;
      let datasetRootPrefix: string | null = null;
      for await (const entry of this.zipReader.getEntriesGenerator({ strictness: 'strict' })) {
        count += 1;
        if (count > this.limits.maxArchiveEntries) {
          throw new DataSourceSafetyError('ENTRY_COUNT_LIMIT', 'ZIP contains too many entries', {
            count,
            limit: this.limits.maxArchiveEntries,
          });
        }
        const rawPath = entry.filename;
        const key = validateUntrustedPath(rawPath, this.limits);
        if (this.entryMap.has(key)) {
          throw new DataSourceSafetyError('DUPLICATE_PATH', 'ZIP contains a duplicate path', {
            path: key,
          });
        }
        totalBytes = validateEntrySizes(
          key,
          Number(entry.uncompressedSize ?? 0),
          entry.compressedSize == null ? undefined : Number(entry.compressedSize),
          totalBytes,
          this.limits,
        );
        if (datasetRootPrefix === null) {
          if (key === 'meta/info.json') datasetRootPrefix = '';
          else if (key.endsWith('/meta/info.json')) {
            datasetRootPrefix = key.slice(0, key.length - 'meta/info.json'.length);
          }
        }
        this.entryMap.set(key, entry);
      }
      if (datasetRootPrefix === null) {
        throw new Error('Not a valid LeRobot dataset: meta/info.json not found in archive');
      }
      this.datasetRootPrefix = datasetRootPrefix;
    })();

    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  async exists(path: string): Promise<boolean> {
    await this.ensureInitialized();
    return this.entryMap.has(this.resolvePath(path));
  }

  async listPaths(): Promise<string[]> {
    await this.ensureInitialized();
    return [...this.entryMap.keys()]
      .filter((path) => path.startsWith(this.datasetRootPrefix))
      .map((path) => path.slice(this.datasetRootPrefix.length))
      .filter(Boolean);
  }

  async readText(path: string, _onProgress?: ProgressHandler): Promise<string> {
    await this.ensureInitialized();
    const entry = this.entryMap.get(this.resolvePath(path));
    if (!entry) throw fileNotFoundError(path, 'archive');
    assertMaterializable(path, Number(entry.uncompressedSize ?? 0), this.limits);
    const writer = new TextWriter();
    return entry.getData(writer);
  }

  async readBytes(path: string, _onProgress?: ProgressHandler): Promise<Uint8Array> {
    await this.ensureInitialized();
    const entry = this.entryMap.get(this.resolvePath(path));
    if (!entry) throw fileNotFoundError(path, 'archive');
    assertMaterializable(path, Number(entry.uncompressedSize ?? 0), this.limits);
    const writer = new Uint8ArrayWriter();
    return entry.getData(writer);
  }

  protected async getOrExtractOpfsFile(
    resolvedPath: string,
    entry: any,
    mimeType?: string,
  ): Promise<OpfsTempFile | null> {
    const existing = this.opfsFiles.get(resolvedPath);
    if (existing) {
      // Refresh LRU order
      this.opfsFiles.delete(resolvedPath);
      this.opfsFiles.set(resolvedPath, existing);
      return existing;
    }
    const pending = this.opfsExtracting.get(resolvedPath);
    if (pending) return pending;

    const task = (async () => {
      const { extractZipEntryToOpfs } = await loadOpfsTemp();
      const extracted = await extractZipEntryToOpfs(entry, 'zip-entry', mimeType);
      if (!extracted) return null;
      while (this.opfsFiles.size >= MAX_OPFS_ENTRY_CACHE) {
        const oldestKey = this.opfsFiles.keys().next().value as string | undefined;
        if (oldestKey === undefined) break;
        const oldest = this.opfsFiles.get(oldestKey);
        this.opfsFiles.delete(oldestKey);
        await oldest?.cleanup();
      }
      this.opfsFiles.set(resolvedPath, extracted);
      return extracted;
    })();
    this.opfsExtracting.set(resolvedPath, task);
    try {
      return await task;
    } finally {
      if (this.opfsExtracting.get(resolvedPath) === task) {
        this.opfsExtracting.delete(resolvedPath);
      }
    }
  }

  async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
    await this.ensureInitialized();
    const resolved = this.resolvePath(path);
    const entry = this.entryMap.get(resolved);
    if (!entry) throw fileNotFoundError(path, 'archive');
    const opfs = await this.getOrExtractOpfsFile(resolved, entry);
    if (opfs) {
      return readBlobRange(opfs.file, start, end);
    }
    assertMaterializable(path, Number(entry.uncompressedSize ?? 0), this.limits);
    const blob: Blob = await entry.getData(new BlobWriter());
    return readBlobRange(blob, start, end);
  }

  async getObjectUrl(
    path: string,
    mimeType?: string,
    _onProgress?: ProgressHandler,
  ): Promise<string> {
    const cacheKey = `${mimeType || 'application/octet-stream'}:${path}`;
    const cached = this.objectUrlCache.get(cacheKey);
    if (cached) return cached;
    const loading = this.objectUrlLoading.get(cacheKey);
    if (loading) return loading;

    const promise = (async () => {
      await this.ensureInitialized();
      const resolved = this.resolvePath(path);
      const entry = this.entryMap.get(resolved);
      if (!entry) throw fileNotFoundError(path, 'archive');
      const size = Number(entry.uncompressedSize ?? 0);
      const type = mimeType || 'application/octet-stream';

      if (size > OPFS_ENTRY_THRESHOLD_BYTES) {
        const opfs = await this.getOrExtractOpfsFile(resolved, entry, type);
        if (opfs) {
          const blob =
            type && opfs.file.type !== type ? opfs.file.slice(0, opfs.file.size, type) : opfs.file;
          const url = URL.createObjectURL(blob);
          this.objectUrlCache.set(cacheKey, url);
          return url;
        }
      }

      assertMaterializable(path, size, this.limits);
      const blob: Blob = await entry.getData(new BlobWriter(type));
      const url = URL.createObjectURL(blob);
      this.objectUrlCache.set(cacheKey, url);
      return url;
    })();
    this.objectUrlLoading.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.objectUrlLoading.delete(cacheKey);
    }
  }

  async invalidateObjectUrl(path: string): Promise<void> {
    const normalized = normalizePath(path);
    const needle = `:${normalized}`;
    for (const key of [...this.objectUrlLoading.keys()]) {
      if (key.endsWith(needle)) {
        this.objectUrlLoading.delete(key);
      }
    }
    this.objectUrlCache.invalidatePath(normalized);
  }

  async clear() {
    this.objectUrlCache.clear();
    this.objectUrlLoading.clear();
    this.opfsExtracting.clear();
    const toCleanup = [...this.opfsFiles.values()];
    this.opfsFiles.clear();
    await Promise.all(toCleanup.map((item) => item.cleanup()));
    this.initPromise = null;
    await this.zipReader.close();
  }
}

export class ZipDataSourceLocal extends BaseZipDataSource {
  constructor(file: File, limitOverrides?: Partial<DataSourceSafetyLimits>) {
    const reader = new BlobReader(file);
    const zipReader = new ZipReader(reader, { useWebWorkers: false, strictness: 'strict' });
    super(zipReader, limitOverrides);
  }
}

export class ZipDataSourceHttp extends BaseZipDataSource {
  constructor(url: string, limitOverrides?: Partial<DataSourceSafetyLimits>) {
    const reader = new HttpReader(url, {
      preventHeadRequest: true,
      useRangeHeader: true,
      forceRangeRequests: true,
    });
    const zipReader = new ZipReader(reader, { useWebWorkers: false, strictness: 'strict' });
    super(zipReader, limitOverrides);
  }
}

export const MAX_IN_MEMORY_FULL_ARCHIVE_BYTES = 32 * 1024 * 1024;

type OpfsStorage = StorageManager & {
  getDirectory?: () => Promise<FileSystemDirectoryHandle>;
};

type DownloadedArchive = {
  file: File;
  cleanup: () => Promise<void>;
};

function makeArchiveFileName(): string {
  return `lerobot-studio-${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`}.archive`;
}

async function collectSmallResponse(
  response: Response,
  maxBytes: number,
  onProgress?: ProgressHandler,
  signal?: AbortSignal,
): Promise<File> {
  const total = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(total) && total > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new DataSourceSafetyError(
      'MATERIALIZED_SIZE_LIMIT',
      `Complete archive download exceeds the ${maxBytes} byte safety limit`,
      { declaredSize: total, limit: maxBytes },
    );
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The server did not provide a readable response body');
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('Download cancelled', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.byteLength;
      if (loaded > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new DataSourceSafetyError(
          'MATERIALIZED_SIZE_LIMIT',
          `Complete archive download exceeds the ${maxBytes} byte safety limit`,
          { loaded, limit: maxBytes },
        );
      }
      chunks.push(value);
      onProgress?.({ phase: 'download', loaded, total, message: 'Downloading archive...' });
    }
  } finally {
    reader.releaseLock();
  }
  const parts = chunks.map((chunk) => {
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    return copy.buffer;
  });
  return new File(parts, 'remote-archive');
}

async function downloadResponseToOpfs(
  response: Response,
  maxBytes: number,
  onProgress?: ProgressHandler,
  signal?: AbortSignal,
): Promise<DownloadedArchive> {
  const storage = navigator.storage as OpfsStorage;
  const directory = await storage.getDirectory?.();
  if (!directory) {
    const inMemoryLimit = Math.min(maxBytes, MAX_IN_MEMORY_FULL_ARCHIVE_BYTES);
    return {
      file: await collectSmallResponse(response, inMemoryLimit, onProgress, signal),
      cleanup: async () => undefined,
    };
  }

  const expected = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(expected) && expected > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new DataSourceSafetyError(
      'MATERIALIZED_SIZE_LIMIT',
      `Complete archive download exceeds the ${maxBytes} byte safety limit`,
      { declaredSize: expected, limit: maxBytes },
    );
  }
  const estimate = await navigator.storage.estimate?.();
  if (
    expected > 0 &&
    estimate?.quota !== undefined &&
    (estimate.usage ?? 0) + expected > estimate.quota * 0.9
  ) {
    throw new Error('Insufficient browser storage for this complete archive download');
  }

  const name = makeArchiveFileName();
  const fileHandle = await directory.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  const reader = response.body?.getReader();
  if (!reader) {
    await writable.abort();
    await directory.removeEntry(name).catch(() => undefined);
    throw new Error('The server did not provide a readable response body');
  }
  const total = expected;
  let loaded = 0;
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('Download cancelled', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.byteLength;
      if (loaded > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new DataSourceSafetyError(
          'MATERIALIZED_SIZE_LIMIT',
          `Complete archive download exceeds the ${maxBytes} byte safety limit`,
          { loaded, limit: maxBytes },
        );
      }
      await writable.write(value);
      onProgress?.({
        phase: 'download',
        loaded,
        total,
        message: 'Downloading complete archive...',
      });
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
  } finally {
    reader.releaseLock();
  }
}

/**
 * Uses OPFS as the backing store when a remote server ignores Range. The
 * archive bytes never need to be accumulated in the JavaScript heap.
 */
export class RemoteFullArchiveDataSource implements DataSource {
  private source: DataSource | null = null;
  private ready: Promise<DataSource> | null = null;
  private cleanup: (() => Promise<void>) | null = null;
  private controller = new AbortController();
  private readonly url: string;
  private readonly kind: 'zip' | 'tar' | 'targz';
  private readonly onProgress?: ProgressHandler;
  private readonly maxBytes: number;

  constructor(
    url: string,
    kind: 'zip' | 'tar' | 'targz',
    onProgress?: ProgressHandler,
    maxBytes = MAX_FULL_ARCHIVE_DOWNLOAD_BYTES,
  ) {
    this.url = url;
    this.kind = kind;
    this.onProgress = onProgress;
    this.maxBytes = maxBytes;
  }

  private async getSource(): Promise<DataSource> {
    if (this.source) return this.source;
    if (!this.ready) {
      this.ready = (async () => {
        try {
          const response = await fetch(this.url, { signal: this.controller.signal });
          if (!response.ok) throw new Error(`Failed to fetch ${this.url}: ${response.status}`);
          const downloaded = await downloadResponseToOpfs(
            response,
            this.maxBytes,
            this.onProgress,
            this.controller.signal,
          );
          this.cleanup = downloaded.cleanup;
          if (this.kind === 'zip') return new ZipDataSourceLocal(downloaded.file);
          if (this.kind === 'tar') return new TarDataSourceLocal(downloaded.file);
          const { getOpfsDirectory } = await loadOpfsTemp();
          const hasOpfs = (await getOpfsDirectory()) !== null;
          if (!hasOpfs && downloaded.file.size > MAX_IN_MEMORY_FULL_ARCHIVE_BYTES) {
            throw new Error(
              'A .tar.gz archive without Range support requires OPFS or must be 32MB or smaller.',
            );
          }
          return new TarGzDataSourceLocal(downloaded.file, this.onProgress);
        } catch (error) {
          await this.cleanup?.();
          this.cleanup = null;
          throw error;
        }
      })().then((source) => {
        this.source = source;
        return source;
      });
    }
    return this.ready;
  }

  async exists(path: string): Promise<boolean> {
    return (await this.getSource()).exists(path);
  }

  async listPaths(): Promise<string[]> {
    const source = await this.getSource();
    return source.listPaths ? source.listPaths() : [];
  }

  async readText(path: string, onProgress?: ProgressHandler): Promise<string> {
    return (await this.getSource()).readText(path, onProgress);
  }

  async readBytes(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
    return (await this.getSource()).readBytes(path, onProgress);
  }

  async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
    const source = await this.getSource();
    if (source.readRange) return source.readRange(path, start, end);
    const bytes = await source.readBytes(path);
    const from = start < 0 ? Math.max(0, bytes.length + start) : Math.min(start, bytes.length);
    const to =
      start < 0 || end === undefined ? bytes.length : Math.max(from, Math.min(end, bytes.length));
    return { bytes: bytes.subarray(from, to), start: from, size: bytes.length };
  }

  async getObjectUrl(
    path: string,
    mimeType?: string,
    onProgress?: ProgressHandler,
  ): Promise<string> {
    return (await this.getSource()).getObjectUrl(path, mimeType, onProgress);
  }

  async invalidateObjectUrl(path: string): Promise<void> {
    const source = await this.getSource();
    await source.invalidateObjectUrl?.(path);
  }

  async clear(): Promise<void> {
    this.controller.abort();
    const source = this.source;
    this.source = null;
    this.ready = null;
    await source?.clear();
    await this.cleanup?.();
    this.cleanup = null;
  }
}

/** `DataSource.readRange` over a local Blob / File. */
async function readBlobRange(blob: Blob, start: number, end?: number): Promise<ByteRangeResult> {
  const size = blob.size;
  const from = start < 0 ? Math.max(0, size + start) : Math.min(start, size);
  const to = start < 0 || end === undefined ? size : Math.max(from, Math.min(end, size));
  return { bytes: new Uint8Array(await blob.slice(from, to).arrayBuffer()), start: from, size };
}

export class DirectoryDataSource implements DataSource {
  private rootHandle: FileSystemDirectoryHandle;
  private objectUrlCache: BlobUrlLruCache = new BlobUrlLruCache();
  private objectUrlLoading: Map<string, Promise<string>> = new Map();

  constructor(rootHandle: FileSystemDirectoryHandle) {
    this.rootHandle = rootHandle;
  }

  private async getFileHandle(path: string): Promise<FileSystemFileHandle> {
    const parts = normalizePath(path).split('/');
    let current: FileSystemDirectoryHandle | FileSystemFileHandle = this.rootHandle;
    // The browser throws a DOMException named NotFoundError for a missing
    // entry: the same not-found every source throws (fileNotFoundError).
    for (let i = 0; i < parts.length - 1; i++) {
      current = await (current as FileSystemDirectoryHandle).getDirectoryHandle(parts[i]);
    }
    return (current as FileSystemDirectoryHandle).getFileHandle(parts[parts.length - 1]);
  }

  async exists(path: string): Promise<boolean> {
    try {
      await this.getFileHandle(path);
      return true;
    } catch {
      return false;
    }
  }

  async listPaths(): Promise<string[]> {
    const paths: string[] = [];
    const visit = async (directory: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
      for await (const [name, handle] of directory.entries()) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'file') {
          paths.push(path);
        } else {
          await visit(handle, path);
        }
      }
    };
    await visit(this.rootHandle, '');
    return paths;
  }

  async readText(path: string, _onProgress?: ProgressHandler): Promise<string> {
    const fileHandle = await this.getFileHandle(path);
    const file = await fileHandle.getFile();
    return file.text();
  }

  async readBytes(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
    const fileHandle = await this.getFileHandle(path);
    const file = await fileHandle.getFile();
    onProgress?.({ phase: 'read', loaded: 0, total: file.size });
    return new Uint8Array(await file.arrayBuffer());
  }

  async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
    return readBlobRange(await (await this.getFileHandle(path)).getFile(), start, end);
  }

  async getObjectUrl(
    path: string,
    mimeType?: string,
    onProgress?: ProgressHandler,
  ): Promise<string> {
    const normalized = normalizePath(path);
    const cacheKey = `${mimeType || 'application/octet-stream'}:${normalized}`;
    const cached = this.objectUrlCache.get(cacheKey);
    if (cached) return cached;
    const loading = this.objectUrlLoading.get(cacheKey);
    if (loading) return loading;

    const promise = (async () => {
      const fileHandle = await this.getFileHandle(path);
      const file = await fileHandle.getFile();
      onProgress?.({ phase: 'read', loaded: 0, total: file.size });
      const blob = mimeType ? file.slice(0, file.size, mimeType) : file;
      const url = URL.createObjectURL(blob);
      this.objectUrlCache.set(cacheKey, url);
      return url;
    })();
    this.objectUrlLoading.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.objectUrlLoading.delete(cacheKey);
    }
  }

  async invalidateObjectUrl(path: string): Promise<void> {
    const normalized = normalizePath(path);
    const needle = `:${normalized}`;
    for (const key of [...this.objectUrlLoading.keys()]) {
      if (key.endsWith(needle)) {
        this.objectUrlLoading.delete(key);
      }
    }
    this.objectUrlCache.invalidatePath(normalized);
  }

  clear() {
    this.objectUrlCache.clear();
    this.objectUrlLoading.clear();
  }
}

export class FileListDirectoryDataSource implements DataSource {
  private fileMap: Map<string, File> = new Map();
  private objectUrlCache: BlobUrlLruCache = new BlobUrlLruCache();
  private datasetRootPrefix = '';

  constructor(files: FileList | File[] | DirectoryFile[]) {
    const selected = Array.from(files as unknown as ArrayLike<File | DirectoryFile>);
    const paths: string[] = [];
    for (const selectedFile of selected) {
      const { file, path } = isDirectoryFile(selectedFile)
        ? selectedFile
        : { file: selectedFile, path: selectedFile.webkitRelativePath || selectedFile.name };
      const relativePath = normalizePath(path);
      if (!relativePath) continue;
      this.fileMap.set(relativePath, file);
      paths.push(relativePath);
    }
    if (paths.length === 0) {
      throw new Error('No files selected from directory');
    }
    this.datasetRootPrefix = getDatasetRootPrefix(paths);
  }

  private resolvePath(path: string): string {
    return `${this.datasetRootPrefix}${normalizePath(path)}`;
  }

  private getFile(path: string): File {
    const file = this.fileMap.get(this.resolvePath(path));
    if (!file) throw fileNotFoundError(path, 'selected directory');
    return file;
  }

  async exists(path: string): Promise<boolean> {
    return this.fileMap.has(this.resolvePath(path));
  }

  async listPaths(): Promise<string[]> {
    return [...this.fileMap.keys()]
      .filter((path) => path.startsWith(this.datasetRootPrefix))
      .map((path) => path.slice(this.datasetRootPrefix.length))
      .filter(Boolean);
  }

  async readText(path: string, _onProgress?: ProgressHandler): Promise<string> {
    return this.getFile(path).text();
  }

  async readBytes(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
    const file = this.getFile(path);
    onProgress?.({ phase: 'read', loaded: 0, total: file.size });
    return new Uint8Array(await file.arrayBuffer());
  }

  async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
    return readBlobRange(this.getFile(path), start, end);
  }

  async getObjectUrl(
    path: string,
    mimeType?: string,
    onProgress?: ProgressHandler,
  ): Promise<string> {
    const cacheKey = `${mimeType || 'application/octet-stream'}:${path}`;
    const cached = this.objectUrlCache.get(cacheKey);
    if (cached) return cached;
    const file = this.getFile(path);
    onProgress?.({ phase: 'read', loaded: 0, total: file.size });
    const blob = mimeType ? file.slice(0, file.size, mimeType) : file;
    const url = URL.createObjectURL(blob);
    this.objectUrlCache.set(cacheKey, url);
    return url;
  }

  async invalidateObjectUrl(path: string): Promise<void> {
    const normalized = normalizePath(path);
    this.objectUrlCache.invalidatePath(normalized);
    const resolved = this.resolvePath(path);
    if (resolved !== normalized) {
      this.objectUrlCache.invalidatePath(resolved);
    }
  }

  clear() {
    this.objectUrlCache.clear();
  }
}

// -------- TAR helpers --------
interface TarEntryMeta {
  path: string;
  offset: number; // data offset
  size: number;
  type: 'file' | 'dir';
}

interface ParsedRawTarHeader {
  name: string;
  size: number;
  typeflag: number;
  offset: number;
}

const TAR_RANGE_MIN_WINDOW_BYTES = 2 * 1024;
const TAR_RANGE_WINDOW_BYTES = 64 * 1024;
const MAX_TAR_META_PAYLOAD_BYTES = 1024 * 1024;
const CONTENT_RANGE_TOTAL_RE = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i;

function parseOctal(str: string): number {
  const trimmed = str.replace(/\0.*$/, '').trim();
  if (!trimmed) return 0;
  if (!/^[0-7]+$/.test(trimmed)) return Number.NaN;
  return Number.parseInt(trimmed, 8);
}

function parseTarSize(block: Uint8Array, decoder: TextDecoder): number {
  const field = block.subarray(124, 136);
  // GNU base-256 (binary) size encoding for files >= 8 GiB.
  if (field.length === 12 && (field[0] & 0x80) !== 0) {
    // Negative base-256 sizes (bit 6 set) are invalid for file sizes.
    if ((field[0] & 0x40) !== 0) return Number.NaN;
    let value = field[0] & 0x3f;
    for (let i = 1; i < 12; i++) {
      value = value * 256 + field[i];
      if (!Number.isSafeInteger(value)) return Number.NaN;
    }
    return value;
  }
  return parseOctal(decoder.decode(field));
}

function parseRawTarHeader(block: Uint8Array, globalOffset: number): ParsedRawTarHeader | null {
  if (block.every((b) => b === 0)) return null;

  const decoder = new TextDecoder();
  let name = decoder.decode(block.subarray(0, 100)).replace(/\0.*$/, '');
  const magic = decoder.decode(block.subarray(257, 263)).replace(/\0.*$/, '');
  if (magic === 'ustar' || magic === 'ustar ') {
    const prefix = decoder.decode(block.subarray(345, 500)).replace(/\0.*$/, '');
    if (prefix) {
      name = prefix + '/' + name;
    }
  }

  const size = parseTarSize(block, decoder);
  const typeflag = block[156];
  return { name, size, typeflag, offset: globalOffset + 512 };
}

function parsePaxRecords(bytes: Uint8Array): { path?: string; size?: number } {
  const text = new TextDecoder().decode(bytes);
  const out: { path?: string; size?: number } = {};
  let idx = 0;
  while (idx < text.length) {
    const space = text.indexOf(' ', idx);
    if (space < 0) break;
    const recLen = Number.parseInt(text.slice(idx, space), 10);
    if (!Number.isFinite(recLen) || recLen <= 0) break;
    const newline = text.indexOf('\n', space + 1);
    const end = newline >= 0 ? newline : text.length;
    const body = text.slice(space + 1, end);
    const eq = body.indexOf('=');
    if (eq > 0) {
      const key = body.slice(0, eq);
      const value = body.slice(eq + 1);
      if (key === 'path' && value) out.path = value;
      if (key === 'size') {
        const parsed = Number(value);
        if (Number.isSafeInteger(parsed) && parsed >= 0) out.size = parsed;
      }
    }
    idx = end + 1;
  }
  return out;
}

function pad512(n: number) {
  return Math.ceil(n / 512) * 512;
}

function toSafeBuffer(bytes: Uint8Array): ArrayBuffer {
  const safe = new Uint8Array(bytes.length);
  safe.set(bytes);
  return safe.buffer;
}

async function indexTarFromReader(
  total: number | null,
  readSlice: (start: number, length: number) => Promise<Uint8Array>,
  limits: Readonly<DataSourceSafetyLimits>,
  addEntry: (entry: TarEntryMeta) => void,
  onProgress?: ProgressHandler,
  bounds?: {
    getKnownTotal?: () => number | null;
    getMaxObservedEnd?: () => number;
  },
): Promise<void> {
  let pos = 0;
  let globalPax: { path?: string; size?: number } = {};
  let nextPax: { path?: string; size?: number } | null = null;
  let nextGnuLongName: string | null = null;
  let lastNonEmptyEntry: TarEntryMeta | null = null;

  const resolveTotal = (): number | null => bounds?.getKnownTotal?.() ?? total;
  const maxAllowedEnd = (): number => resolveTotal() ?? limits.maxArchiveTotalBytes;

  while (true) {
    const knownTotal = resolveTotal();
    if (knownTotal !== null && pos + 512 > knownTotal) break;

    const block = await readSlice(pos, 512);
    if (block.length < 512) {
      if (
        block.length === 0 &&
        lastNonEmptyEntry !== null &&
        lastNonEmptyEntry.offset + lastNonEmptyEntry.size > (bounds?.getMaxObservedEnd?.() ?? 0)
      ) {
        const lastByteOffset = lastNonEmptyEntry.offset + lastNonEmptyEntry.size - 1;
        const tail = await readSlice(lastByteOffset, 1);
        if (tail.length === 0) {
          throw new DataSourceSafetyError('ARCHIVE_TRUNCATED', 'TAR entry exceeds archive bounds', {
            path: lastNonEmptyEntry.path,
            offset: lastNonEmptyEntry.offset,
            size: lastNonEmptyEntry.size,
            archiveSize: resolveTotal(),
          });
        }
      }
      break;
    }
    if (block.every((b) => b === 0)) break;
    const raw = parseRawTarHeader(block, pos);
    if (!raw) break;

    const rawSize = raw.size;
    // Validate declared raw size before advancing/allocating.
    if (!Number.isSafeInteger(rawSize) || rawSize < 0) {
      throw new DataSourceSafetyError('ENTRY_SIZE_LIMIT', 'TAR entry has an invalid size', {
        path: raw.name,
        size: rawSize,
      });
    }

    const isPaxNext = raw.typeflag === 120; // 'x'
    const isPaxGlobal = raw.typeflag === 103; // 'g'
    const isGnuLongName = raw.typeflag === 76; // 'L'
    const isGnuLongLink = raw.typeflag === 75; // 'K'

    if (isPaxNext || isPaxGlobal || isGnuLongName || isGnuLongLink) {
      const next = pos + 512 + pad512(rawSize);
      if (!Number.isSafeInteger(next) || next > maxAllowedEnd()) {
        throw new DataSourceSafetyError('ARCHIVE_TRUNCATED', 'TAR entry exceeds archive bounds', {
          path: raw.name,
          offset: raw.offset,
          size: rawSize,
          archiveSize: resolveTotal(),
        });
      }
      if (rawSize > 0 && rawSize <= MAX_TAR_META_PAYLOAD_BYTES) {
        const metaBytes = await readSlice(raw.offset, rawSize);
        if (metaBytes.length < rawSize) {
          throw new DataSourceSafetyError('ARCHIVE_TRUNCATED', 'TAR entry exceeds archive bounds', {
            path: raw.name,
            offset: raw.offset,
            size: rawSize,
            archiveSize: resolveTotal(),
          });
        }
        if (isPaxNext) {
          nextPax = parsePaxRecords(metaBytes);
        } else if (isPaxGlobal) {
          globalPax = { ...globalPax, ...parsePaxRecords(metaBytes) };
        } else if (isGnuLongName) {
          nextGnuLongName = new TextDecoder().decode(metaBytes).replace(/\0.*$/, '');
        }
      }
      pos = next;
      continue;
    }

    const effectiveName = nextGnuLongName ?? nextPax?.path ?? globalPax.path ?? raw.name;
    const effectiveSize = nextPax?.size ?? globalPax.size ?? rawSize;
    nextPax = null;
    nextGnuLongName = null;

    if (!effectiveName) break;
    const entry: TarEntryMeta = {
      path: validateUntrustedPath(effectiveName, limits),
      offset: raw.offset,
      size: effectiveSize,
      type: raw.typeflag === 53 /* '5' */ ? 'dir' : 'file',
    };
    addEntry(entry);

    const next = pos + 512 + pad512(entry.size);
    if (!Number.isSafeInteger(next) || next > maxAllowedEnd()) {
      throw new DataSourceSafetyError('ARCHIVE_TRUNCATED', 'TAR entry exceeds archive bounds', {
        path: entry.path,
        offset: entry.offset,
        size: entry.size,
        archiveSize: resolveTotal(),
      });
    }
    if (entry.size > 0) {
      lastNonEmptyEntry = entry;
    }
    pos = next;
    onProgress?.({
      phase: 'index',
      loaded: pos,
      total: resolveTotal() ?? 0,
      message: 'Indexing tar',
    });
  }

  const finalTotal = resolveTotal();
  if (
    lastNonEmptyEntry !== null &&
    finalTotal !== null &&
    lastNonEmptyEntry.offset + lastNonEmptyEntry.size > finalTotal
  ) {
    throw new DataSourceSafetyError('ARCHIVE_TRUNCATED', 'TAR entry exceeds archive bounds', {
      path: lastNonEmptyEntry.path,
      offset: lastNonEmptyEntry.offset,
      size: lastNonEmptyEntry.size,
      archiveSize: finalTotal,
    });
  }
}

async function gunzipBounded(
  stream: ReadableStream<Uint8Array>,
  compressedSize: number | undefined,
  limits: Readonly<DataSourceSafetyLimits>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let outputBytes = 0;
  const maxOutputBytes = Math.min(limits.maxTarGzOutputBytes, limits.maxMaterializedBytes);
  const append = (chunk: Uint8Array) => {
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
        'TAR.GZ decompressed output exceeds the in-memory safety limit',
        { outputBytes, limit: maxOutputBytes },
      );
    }
    chunks.push(chunk);
  };

  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip');
    const reader = stream
      .pipeThrough(ds as unknown as TransformStream<Uint8Array, Uint8Array>)
      .getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      append(value);
    }
  } else {
    const inputReader = stream.getReader();
    let inflateError: Error | null = null;
    const gunzip = new Gunzip((chunk) => {
      try {
        append(chunk);
      } catch (error) {
        inflateError = error as Error;
      }
    });
    while (true) {
      const { done, value } = await inputReader.read();
      gunzip.push(value ?? new Uint8Array(0), done);
      if (inflateError) throw inflateError;
      if (done) break;
    }
  }

  const output = new Uint8Array(outputBytes);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

abstract class BaseTarDataSource implements DataSource {
  protected entries: Map<string, TarEntryMeta> = new Map();
  protected objectUrlCache: BlobUrlLruCache = new BlobUrlLruCache();
  protected objectUrlLoading: Map<string, Promise<string>> = new Map();
  protected indexed = false;
  protected datasetRootPrefix = '';
  protected totalEntryBytes = 0;
  protected readonly limits: Readonly<DataSourceSafetyLimits>;

  constructor(limitOverrides?: Partial<DataSourceSafetyLimits>) {
    this.limits = resolveSafetyLimits(limitOverrides);
  }

  protected addEntry(entry: TarEntryMeta): void {
    if (this.entries.size >= this.limits.maxArchiveEntries) {
      throw new DataSourceSafetyError('ENTRY_COUNT_LIMIT', 'TAR contains too many entries', {
        count: this.entries.size + 1,
        limit: this.limits.maxArchiveEntries,
      });
    }
    if (this.entries.has(entry.path)) {
      throw new DataSourceSafetyError('DUPLICATE_PATH', 'TAR contains a duplicate path', {
        path: entry.path,
      });
    }
    this.totalEntryBytes = validateEntrySizes(
      entry.path,
      entry.size,
      undefined,
      this.totalEntryBytes,
      this.limits,
    );
    this.entries.set(entry.path, entry);
  }

  protected resolvePath(path: string): string {
    return `${this.datasetRootPrefix}${normalizePath(path)}`;
  }

  protected finalizeDatasetRootPrefix() {
    // tar/tar.gz 可能把数据集放在一个上级目录里：自动识别根前缀
    const paths = Array.from(this.entries.keys());
    this.datasetRootPrefix = getDatasetRootPrefix(paths);
  }

  async exists(path: string): Promise<boolean> {
    await this.ensureIndex();
    return this.entries.has(this.resolvePath(path));
  }

  async listPaths(): Promise<string[]> {
    await this.ensureIndex();
    return [...this.entries.keys()]
      .filter((path) => path.startsWith(this.datasetRootPrefix))
      .map((path) => path.slice(this.datasetRootPrefix.length))
      .filter(Boolean);
  }

  // subclasses must implement ensureIndex/readEntry/raw access
  protected abstract ensureIndex(onProgress?: ProgressHandler): Promise<void>;
  protected abstract readEntry(path: string, onProgress?: ProgressHandler): Promise<Uint8Array>;

  async readText(path: string, onProgress?: ProgressHandler): Promise<string> {
    const bytes = await this.readEntry(path, onProgress);
    return new TextDecoder().decode(bytes);
  }

  async readBytes(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
    return this.readEntry(path, onProgress);
  }

  async getObjectUrl(
    path: string,
    mimeType?: string,
    onProgress?: ProgressHandler,
  ): Promise<string> {
    await this.ensureIndex(onProgress);
    const resolved = this.resolvePath(path);
    const cacheKey = `${mimeType || 'application/octet-stream'}:${resolved}`;
    const cached = this.objectUrlCache.get(cacheKey);
    if (cached) return cached;
    const loading = this.objectUrlLoading.get(cacheKey);
    if (loading) return loading;

    const promise = (async () => {
      const bytes = await this.readEntry(path, onProgress);
      const blob = new Blob([toSafeBuffer(bytes)], {
        type: mimeType || 'application/octet-stream',
      });
      const url = URL.createObjectURL(blob);
      this.objectUrlCache.set(cacheKey, url);
      return url;
    })();
    this.objectUrlLoading.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.objectUrlLoading.delete(cacheKey);
    }
  }

  async invalidateObjectUrl(path: string): Promise<void> {
    const resolved = this.resolvePath(path);
    const needle = `:${resolved}`;
    for (const key of [...this.objectUrlLoading.keys()]) {
      if (key.endsWith(needle)) {
        this.objectUrlLoading.delete(key);
      }
    }
    this.objectUrlCache.invalidatePath(resolved);
  }

  clear() {
    this.objectUrlCache.clear();
    this.objectUrlLoading.clear();
    this.entries.clear();
    this.totalEntryBytes = 0;
    this.datasetRootPrefix = '';
    this.indexed = false;
  }
}

export class TarDataSourceLocal implements DataSource {
  private base: BaseTarDataSource & {
    readRange: (path: string, start: number, end?: number) => Promise<ByteRangeResult>;
  };

  constructor(file: File, limitOverrides?: Partial<DataSourceSafetyLimits>) {
    // delegate to shared base impl (composition avoids touching public type surface)
    this.base = new (class extends BaseTarDataSource {
      private outer = file;
      private indexPromise: Promise<void> | null = null;

      private async readChunk(start: number, length: number): Promise<Uint8Array> {
        const slice = this.outer.slice(start, start + length);
        return new Uint8Array(await slice.arrayBuffer());
      }

      protected async ensureIndex(onProgress?: ProgressHandler) {
        if (this.indexed) return;
        if (this.indexPromise) {
          await this.indexPromise;
          return;
        }

        this.indexPromise = (async () => {
          await indexTarFromReader(
            this.outer.size,
            (start, length) => this.readChunk(start, length),
            this.limits,
            (entry) => this.addEntry(entry),
            onProgress,
          );
          this.finalizeDatasetRootPrefix();
          this.indexed = true;
        })();

        try {
          await this.indexPromise;
        } finally {
          this.indexPromise = null;
        }
      }

      protected async readEntry(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
        await this.ensureIndex(onProgress);
        const entry = this.entries.get(this.resolvePath(path));
        if (!entry) throw fileNotFoundError(path, 'tar');
        assertMaterializable(path, entry.size, this.limits);
        const slice = this.outer.slice(entry.offset, entry.offset + entry.size);
        onProgress?.({ phase: 'read', loaded: 0, total: entry.size });
        return new Uint8Array(await slice.arrayBuffer());
      }

      async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
        await this.ensureIndex();
        const entry = this.entries.get(this.resolvePath(path));
        if (!entry) throw fileNotFoundError(path, 'tar');
        const entryBlob = this.outer.slice(entry.offset, entry.offset + entry.size);
        return readBlobRange(entryBlob, start, end);
      }

      /** Zero-copy blob URL sliced directly from the local/OPFS File (no JS heap copy). */
      override async getObjectUrl(
        path: string,
        mimeType?: string,
        onProgress?: ProgressHandler,
      ): Promise<string> {
        await this.ensureIndex(onProgress);
        const resolved = this.resolvePath(path);
        const cacheKey = `${mimeType || 'application/octet-stream'}:${resolved}`;
        const cached = this.objectUrlCache.get(cacheKey);
        if (cached) return cached;
        const entry = this.entries.get(resolved);
        if (!entry) throw fileNotFoundError(path, 'tar');
        const slice = this.outer.slice(
          entry.offset,
          entry.offset + entry.size,
          mimeType || 'application/octet-stream',
        );
        const url = URL.createObjectURL(slice);
        this.objectUrlCache.set(cacheKey, url);
        return url;
      }
    })(limitOverrides);
  }

  async exists(path: string): Promise<boolean> {
    return this.base.exists(path);
  }

  async listPaths(): Promise<string[]> {
    return this.base.listPaths();
  }

  async readText(path: string, onProgress?: ProgressHandler): Promise<string> {
    return this.base.readText(path, onProgress);
  }

  async readBytes(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
    return this.base.readBytes(path, onProgress);
  }

  async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
    return this.base.readRange(path, start, end);
  }

  async getObjectUrl(
    path: string,
    mimeType?: string,
    onProgress?: ProgressHandler,
  ): Promise<string> {
    return this.base.getObjectUrl(path, mimeType, onProgress);
  }

  async invalidateObjectUrl(path: string): Promise<void> {
    return this.base.invalidateObjectUrl(path);
  }

  clear() {
    this.base.clear();
  }
}

class TarBufferDataSource implements DataSource {
  private buffer: Uint8Array = new Uint8Array(0);
  private bufferReady: Promise<void>;
  private base: BaseTarDataSource & {
    readRange: (path: string, start: number, end?: number) => Promise<ByteRangeResult>;
  };

  constructor(
    buffer: Uint8Array | Promise<Uint8Array>,
    limitOverrides?: Partial<DataSourceSafetyLimits>,
  ) {
    const limits = resolveSafetyLimits(limitOverrides);
    if (buffer instanceof Promise) {
      this.bufferReady = buffer.then((buf) => {
        assertMaterializable('archive', buf.byteLength, limits);
        this.buffer = buf;
      });
    } else {
      assertMaterializable('archive', buffer.byteLength, limits);
      this.buffer = buffer;
      this.bufferReady = Promise.resolve();
    }

    this.base = new (class extends BaseTarDataSource {
      private outer: TarBufferDataSource;
      private indexPromise: Promise<void> | null = null;

      constructor(
        limitOverrides: Partial<DataSourceSafetyLimits> | undefined,
        outer: TarBufferDataSource,
      ) {
        super(limitOverrides);
        this.outer = outer;
      }

      protected async ensureIndex(onProgress?: ProgressHandler) {
        if (this.indexed) return;
        if (this.indexPromise) {
          await this.indexPromise;
          return;
        }

        this.indexPromise = (async () => {
          await this.outer.bufferReady;
          await indexTarFromReader(
            this.outer.buffer.length,
            async (start, length) => this.outer.buffer.subarray(start, start + length),
            this.limits,
            (entry) => this.addEntry(entry),
            onProgress,
          );
          this.finalizeDatasetRootPrefix();
          this.indexed = true;
        })();

        try {
          await this.indexPromise;
        } finally {
          this.indexPromise = null;
        }
      }

      protected async readEntry(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
        await this.ensureIndex(onProgress);
        const entry = this.entries.get(this.resolvePath(path));
        if (!entry) throw fileNotFoundError(path, 'tar');
        assertMaterializable(path, entry.size, this.limits);
        const data = this.outer.buffer.subarray(entry.offset, entry.offset + entry.size);
        onProgress?.({ phase: 'read', loaded: entry.size, total: entry.size });
        const copy = new Uint8Array(data.length);
        copy.set(data);
        return copy;
      }

      async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
        await this.ensureIndex();
        const entry = this.entries.get(this.resolvePath(path));
        if (!entry) throw fileNotFoundError(path, 'tar');
        const size = entry.size;
        const from = start < 0 ? Math.max(0, size + start) : Math.min(start, size);
        const to = start < 0 || end === undefined ? size : Math.max(from, Math.min(end, size));
        const slice = this.outer.buffer.subarray(entry.offset + from, entry.offset + to);
        const copy = new Uint8Array(slice.length);
        copy.set(slice);
        return { bytes: copy, start: from, size };
      }
    })(limitOverrides, this);
  }

  async exists(path: string): Promise<boolean> {
    return this.base.exists(path);
  }

  async listPaths(): Promise<string[]> {
    return this.base.listPaths();
  }

  async readText(path: string, onProgress?: ProgressHandler): Promise<string> {
    return this.base.readText(path, onProgress);
  }

  async readBytes(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
    return this.base.readBytes(path, onProgress);
  }

  async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
    return this.base.readRange(path, start, end);
  }

  async getObjectUrl(
    path: string,
    mimeType?: string,
    onProgress?: ProgressHandler,
  ): Promise<string> {
    return this.base.getObjectUrl(path, mimeType, onProgress);
  }

  async invalidateObjectUrl(path: string): Promise<void> {
    return this.base.invalidateObjectUrl(path);
  }

  clear() {
    this.base.clear();
  }
}

/**
 * Stream-decompresses a `.tar.gz` stream into an OPFS-backed `TarDataSourceLocal`
 * when OPFS is available (zero full-archive JS heap allocation), falling back to
 * bounded in-memory `TarBufferDataSource` when OPFS is unavailable.
 */
abstract class BaseTarGzDataSource implements DataSource {
  private inner: DataSource | null = null;
  private ready: Promise<DataSource> | null = null;
  private cleanupOpfs: (() => Promise<void>) | null = null;
  protected readonly onProgress?: ProgressHandler;
  protected readonly limitOverrides?: Partial<DataSourceSafetyLimits>;
  protected readonly limits: Readonly<DataSourceSafetyLimits>;

  constructor(onProgress?: ProgressHandler, limitOverrides?: Partial<DataSourceSafetyLimits>) {
    this.onProgress = onProgress;
    this.limitOverrides = limitOverrides;
    this.limits = resolveSafetyLimits(limitOverrides);
  }

  protected abstract openGzipStream(): Promise<{
    stream: ReadableStream<Uint8Array>;
    compressedSize?: number;
  }>;

  private async getSource(): Promise<DataSource> {
    if (this.inner) return this.inner;
    if (!this.ready) {
      this.ready = (async () => {
        const { stream, compressedSize } = await this.openGzipStream();
        const { gunzipToOpfsFile } = await loadOpfsTemp();
        const opfs = await gunzipToOpfsFile(stream, compressedSize, this.limits, this.onProgress);
        if (opfs) {
          this.cleanupOpfs = opfs.cleanup;
          return new TarDataSourceLocal(opfs.file, this.limitOverrides);
        }
        const unzipped = await gunzipBounded(stream, compressedSize, this.limits);
        return new TarBufferDataSource(unzipped, this.limitOverrides);
      })()
        .then((source) => {
          this.inner = source;
          return source;
        })
        .catch((error) => {
          this.ready = null;
          throw error;
        });
    }
    return this.ready;
  }

  async exists(path: string): Promise<boolean> {
    return (await this.getSource()).exists(path);
  }

  async listPaths(): Promise<string[]> {
    const source = await this.getSource();
    return source.listPaths ? source.listPaths() : [];
  }

  async readText(path: string, onProgress?: ProgressHandler): Promise<string> {
    return (await this.getSource()).readText(path, onProgress);
  }

  async readBytes(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
    return (await this.getSource()).readBytes(path, onProgress);
  }

  async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
    const source = await this.getSource();
    if (source.readRange) return source.readRange(path, start, end);
    const bytes = await source.readBytes(path);
    const from = start < 0 ? Math.max(0, bytes.length + start) : Math.min(start, bytes.length);
    const to =
      start < 0 || end === undefined ? bytes.length : Math.max(from, Math.min(end, bytes.length));
    return { bytes: bytes.subarray(from, to), start: from, size: bytes.length };
  }

  async getObjectUrl(
    path: string,
    mimeType?: string,
    onProgress?: ProgressHandler,
  ): Promise<string> {
    return (await this.getSource()).getObjectUrl(path, mimeType, onProgress);
  }

  async invalidateObjectUrl(path: string): Promise<void> {
    const source = await this.getSource();
    await source.invalidateObjectUrl?.(path);
  }

  async clear(): Promise<void> {
    const source = this.inner;
    const cleanup = this.cleanupOpfs;
    this.inner = null;
    this.ready = null;
    this.cleanupOpfs = null;
    await source?.clear();
    await cleanup?.();
  }
}

export class TarGzDataSourceLocal extends BaseTarGzDataSource {
  private readonly file: File;

  constructor(
    file: File,
    onProgress?: ProgressHandler,
    limitOverrides?: Partial<DataSourceSafetyLimits>,
  ) {
    super(onProgress, limitOverrides);
    this.file = file;
  }

  protected async openGzipStream(): Promise<{
    stream: ReadableStream<Uint8Array>;
    compressedSize?: number;
  }> {
    this.onProgress?.({
      phase: 'download',
      loaded: 0,
      total: this.file.size,
      message: 'Reading tar.gz',
    });
    this.onProgress?.({
      phase: 'gunzip',
      loaded: 0,
      total: this.file.size,
      message: 'Decompressing',
    });
    return { stream: this.file.stream(), compressedSize: this.file.size };
  }
}

export class TarGzDataSourceHttp extends BaseTarGzDataSource {
  private readonly url: string;

  constructor(
    url: string,
    onProgress?: ProgressHandler,
    limitOverrides?: Partial<DataSourceSafetyLimits>,
  ) {
    super(onProgress, limitOverrides);
    this.url = url;
  }

  protected async openGzipStream(): Promise<{
    stream: ReadableStream<Uint8Array>;
    compressedSize?: number;
  }> {
    const res = await fetch(this.url);
    if (!res.ok) throw new Error(`Failed to fetch ${this.url}: ${res.status}`);
    const total = Number(res.headers.get('content-length') || 0);
    if (!res.body) throw new Error(`Failed to fetch ${this.url}: response body is not readable`);
    this.onProgress?.({
      phase: 'download',
      loaded: 0,
      total,
      message: 'Downloading tar.gz',
    });
    this.onProgress?.({
      phase: 'gunzip',
      loaded: 0,
      total,
      message: 'Decompressing',
    });
    return { stream: res.body, compressedSize: total || undefined };
  }
}

/**
 * Remote TAR DataSource backed by HTTP Range requests (with OPFS streaming for
 * large media entries and seamless fallback when the server ignores Range).
 *
 * When the server responds with HTTP 206 Partial Content, indexing walks only
 * the 512-byte TAR headers via a 64 KiB read-ahead window (skipping file
 * payloads completely), `readRange()` serves Parquet byte ranges directly via
 * single HTTP Range requests, and `getObjectUrl()` streams large entries into
 * OPFS rather than the JS heap.
 */
class TarRangeHttpDataSource extends BaseTarDataSource {
  private readonly url: string;
  private totalSize: number | null;
  private maxObservedEnd: number;
  private initialWindow: Uint8Array | null;
  private indexPromise: Promise<void> | null = null;
  private readonly opfsFiles = new Map<string, OpfsTempFile>();
  private readonly opfsLoading = new Map<string, Promise<OpfsTempFile | null>>();

  constructor(
    url: string,
    totalSize: number | null,
    initialWindow: Uint8Array,
    limitOverrides?: Partial<DataSourceSafetyLimits>,
  ) {
    super(limitOverrides);
    this.url = url;
    this.totalSize = totalSize;
    this.maxObservedEnd = initialWindow.length;
    this.initialWindow = initialWindow;
  }

  private async fetchRangeExact(start: number, endExclusive: number): Promise<Uint8Array> {
    if (endExclusive <= start) return new Uint8Array(0);
    const expectedLength = endExclusive - start;
    const res = await fetch(this.url, {
      headers: { Range: `bytes=${start}-${endExclusive - 1}` },
    });
    if (res.status === 416) {
      // Requested start is at or past EOF.
      return new Uint8Array(0);
    }
    if (!res.ok) throw new Error(`Failed to fetch ${this.url}: ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (res.status !== 206) {
      this.totalSize = bytes.length;
      this.maxObservedEnd = Math.max(this.maxObservedEnd, bytes.length);
      return bytes.subarray(start, Math.min(endExclusive, bytes.length));
    }
    const match = CONTENT_RANGE_TOTAL_RE.exec((res.headers.get('content-range') || '').trim());
    if (match) {
      const declaredTotal = Number(match[3]);
      if (Number.isSafeInteger(declaredTotal) && declaredTotal >= 0) {
        this.totalSize = declaredTotal;
      }
    }
    this.maxObservedEnd = Math.max(this.maxObservedEnd, start + bytes.length);
    if (bytes.length < expectedLength) {
      // Server clamped the 206 range at EOF.
      this.totalSize = start + bytes.length;
    }
    return bytes;
  }

  protected async ensureIndex(onProgress?: ProgressHandler): Promise<void> {
    if (this.indexed) return;
    if (this.indexPromise) {
      await this.indexPromise;
      return;
    }

    this.indexPromise = (async () => {
      let windowStart = 0;
      let windowBytes = this.initialWindow ?? new Uint8Array(0);
      let windowSize = TAR_RANGE_MIN_WINDOW_BYTES;
      let hitsInWindow = 0;
      this.initialWindow = null;

      const readSlice = async (start: number, length: number): Promise<Uint8Array> => {
        const boundedEnd =
          this.totalSize !== null ? Math.min(this.totalSize, start + length) : start + length;
        if (boundedEnd <= start) return new Uint8Array(0);
        if (start >= windowStart && boundedEnd <= windowStart + windowBytes.length) {
          hitsInWindow += 1;
          return windowBytes.subarray(start - windowStart, boundedEnd - windowStart);
        }
        windowSize =
          hitsInWindow >= 2
            ? Math.min(TAR_RANGE_WINDOW_BYTES, windowSize * 2)
            : TAR_RANGE_MIN_WINDOW_BYTES;
        hitsInWindow = 0;
        const desiredEnd = Math.max(boundedEnd, start + windowSize);
        const fetchEnd =
          this.totalSize !== null ? Math.min(this.totalSize, desiredEnd) : desiredEnd;
        windowBytes = await this.fetchRangeExact(start, fetchEnd);
        windowStart = start;
        return windowBytes.subarray(0, Math.min(length, windowBytes.length));
      };

      await indexTarFromReader(
        this.totalSize,
        readSlice,
        this.limits,
        (entry) => this.addEntry(entry),
        onProgress,
        {
          getKnownTotal: () => this.totalSize,
          getMaxObservedEnd: () => this.maxObservedEnd,
        },
      );
      this.finalizeDatasetRootPrefix();
      this.indexed = true;
    })();

    try {
      await this.indexPromise;
    } finally {
      this.indexPromise = null;
    }
  }

  protected async readEntry(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
    await this.ensureIndex(onProgress);
    const entry = this.entries.get(this.resolvePath(path));
    if (!entry) throw fileNotFoundError(path, 'tar');
    assertMaterializable(path, entry.size, this.limits);
    if (entry.size === 0) return new Uint8Array(0);
    onProgress?.({ phase: 'read', loaded: 0, total: entry.size, message: path });
    const bytes = await this.fetchRangeExact(entry.offset, entry.offset + entry.size);
    if (bytes.byteLength < entry.size) {
      throw new DataSourceSafetyError('ARCHIVE_TRUNCATED', 'TAR entry exceeds archive bounds', {
        path: entry.path,
        offset: entry.offset,
        size: entry.size,
        archiveSize: entry.offset + bytes.byteLength,
      });
    }
    onProgress?.({ phase: 'read', loaded: bytes.byteLength, total: entry.size, message: path });
    return bytes;
  }

  async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
    await this.ensureIndex();
    const entry = this.entries.get(this.resolvePath(path));
    if (!entry) throw fileNotFoundError(path, 'tar');
    const size = entry.size;
    const from = start < 0 ? Math.max(0, size + start) : Math.min(start, size);
    const to = start < 0 || end === undefined ? size : Math.max(from, Math.min(end, size));
    if (to <= from) return { bytes: new Uint8Array(0), start: from, size };
    assertMaterializable(path, to - from, this.limits);
    const bytes = await this.fetchRangeExact(entry.offset + from, entry.offset + to);
    return { bytes, start: from, size };
  }

  private async streamEntryToOpfs(
    resolved: string,
    entry: TarEntryMeta,
    mimeType: string,
    onProgress?: ProgressHandler,
  ): Promise<OpfsTempFile | null> {
    const existing = this.opfsFiles.get(resolved);
    if (existing) {
      this.opfsFiles.delete(resolved);
      this.opfsFiles.set(resolved, existing);
      return existing;
    }
    const pending = this.opfsLoading.get(resolved);
    if (pending) return pending;

    const task = (async () => {
      const { getOpfsDirectory, streamToOpfsFile } = await loadOpfsTemp();
      const dir = await getOpfsDirectory();
      if (!dir) return null;
      const res = await fetch(this.url, {
        headers: { Range: `bytes=${entry.offset}-${entry.offset + entry.size - 1}` },
      });
      if (!res.ok) throw new Error(`Failed to fetch ${this.url}: ${res.status}`);
      if (!res.body || res.status !== 206) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      const opfs = await streamToOpfsFile(res.body, {
        prefix: 'tar-entry',
        expectedBytes: entry.size,
        maxBytes: this.limits.maxArchiveEntryBytes,
        mimeType,
        phase: 'download',
        message: resolved,
        onProgress,
      });
      if (!opfs) return null;
      while (this.opfsFiles.size >= MAX_OPFS_ENTRY_CACHE) {
        const oldestKey = this.opfsFiles.keys().next().value as string | undefined;
        if (oldestKey === undefined) break;
        const oldest = this.opfsFiles.get(oldestKey);
        this.opfsFiles.delete(oldestKey);
        await oldest?.cleanup();
      }
      this.opfsFiles.set(resolved, opfs);
      return opfs;
    })();
    this.opfsLoading.set(resolved, task);
    try {
      return await task;
    } finally {
      if (this.opfsLoading.get(resolved) === task) {
        this.opfsLoading.delete(resolved);
      }
    }
  }

  override async getObjectUrl(
    path: string,
    mimeType?: string,
    onProgress?: ProgressHandler,
  ): Promise<string> {
    await this.ensureIndex(onProgress);
    const resolved = this.resolvePath(path);
    const type = mimeType || 'application/octet-stream';
    const cacheKey = `${type}:${resolved}`;
    const cached = this.objectUrlCache.get(cacheKey);
    if (cached) return cached;
    const loading = this.objectUrlLoading.get(cacheKey);
    if (loading) return loading;

    const promise = (async () => {
      const entry = this.entries.get(resolved);
      if (!entry) throw fileNotFoundError(path, 'tar');
      if (entry.size > OPFS_ENTRY_THRESHOLD_BYTES) {
        const opfs = await this.streamEntryToOpfs(resolved, entry, type, onProgress);
        if (opfs) {
          const blob =
            type && opfs.file.type !== type ? opfs.file.slice(0, opfs.file.size, type) : opfs.file;
          const url = URL.createObjectURL(blob);
          this.objectUrlCache.set(cacheKey, url);
          return url;
        }
      }
      const bytes = await this.readEntry(path, onProgress);
      const blob = new Blob([toSafeBuffer(bytes)], { type });
      const url = URL.createObjectURL(blob);
      this.objectUrlCache.set(cacheKey, url);
      return url;
    })();
    this.objectUrlLoading.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.objectUrlLoading.delete(cacheKey);
    }
  }

  override async clear(): Promise<void> {
    super.clear();
    this.opfsLoading.clear();
    const toCleanup = [...this.opfsFiles.values()];
    this.opfsFiles.clear();
    await Promise.all(toCleanup.map((item) => item.cleanup()));
  }
}

export class TarDataSourceHttp implements DataSource {
  private readonly url: string;
  private readonly onProgress?: ProgressHandler;
  private readonly limitOverrides?: Partial<DataSourceSafetyLimits>;
  private readonly limits: Readonly<DataSourceSafetyLimits>;
  private inner: DataSource | null = null;
  private ready: Promise<DataSource> | null = null;
  private cleanupOpfs: (() => Promise<void>) | null = null;

  constructor(
    url: string,
    onProgress?: ProgressHandler,
    limitOverrides?: Partial<DataSourceSafetyLimits>,
  ) {
    this.url = url;
    this.onProgress = onProgress;
    this.limitOverrides = limitOverrides;
    this.limits = resolveSafetyLimits(limitOverrides);
  }

  private async getSource(): Promise<DataSource> {
    if (this.inner) return this.inner;
    if (!this.ready) {
      this.ready = this.openSource()
        .then((source) => {
          this.inner = source;
          return source;
        })
        .catch((error) => {
          this.ready = null;
          throw error;
        });
    }
    return this.ready;
  }

  private async openSource(): Promise<DataSource> {
    let res = await fetch(this.url, {
      headers: { Range: `bytes=0-${TAR_RANGE_WINDOW_BYTES - 1}` },
    });
    if (!res.ok) throw new Error(`Failed to fetch ${this.url}: ${res.status}`);

    if (res.status === 206) {
      const match = CONTENT_RANGE_TOTAL_RE.exec((res.headers.get('content-range') || '').trim());
      if (match) {
        const rangeStart = Number(match[1]);
        const totalSize = Number(match[3]);
        if (rangeStart === 0 && Number.isSafeInteger(totalSize) && totalSize >= 0) {
          const initialWindow = new Uint8Array(await res.arrayBuffer());
          return new TarRangeHttpDataSource(
            this.url,
            totalSize,
            initialWindow,
            this.limitOverrides,
          );
        }
        // Unexpected non-zero range start: never treat a 206 body as a complete 200 archive.
        await res.body?.cancel().catch(() => undefined);
        res = await fetch(this.url);
        if (!res.ok) throw new Error(`Failed to fetch ${this.url}: ${res.status}`);
      } else {
        // Server returned 206 Partial Content without a readable `Content-Range`
        // (common on S3/COS/OSS buckets where CORS omits `Content-Range` from
        // `Access-Control-Expose-Headers`). Keep using HTTP Range indexing with
        // unknown total size until EOF rather than mistaking the 64 KiB slice
        // for the whole archive.
        const initialWindow = new Uint8Array(await res.arrayBuffer());
        const inferredTotal =
          initialWindow.length < TAR_RANGE_WINDOW_BYTES ? initialWindow.length : null;
        return new TarRangeHttpDataSource(
          this.url,
          inferredTotal,
          initialWindow,
          this.limitOverrides,
        );
      }
    }

    // Fallback when the server ignored Range and returned 200 OK.
    const total = Number(res.headers.get('content-length') || 0);
    if (!res.body) throw new Error(`Failed to fetch ${this.url}: response body is not readable`);

    // Prefer OPFS disk-backed storage for full downloads when available and no
    // explicit in-memory override was requested.
    if (this.limitOverrides?.maxMaterializedBytes === undefined) {
      const { streamToOpfsFile } = await loadOpfsTemp();
      const opfs = await streamToOpfsFile(res.body, {
        prefix: 'remote-tar',
        expectedBytes: total || undefined,
        maxBytes: this.limits.maxArchiveTotalBytes,
        phase: 'download',
        message: 'Downloading tar...',
        onProgress: this.onProgress,
      });
      if (opfs) {
        this.cleanupOpfs = opfs.cleanup;
        return new TarDataSourceLocal(opfs.file, this.limitOverrides);
      }
    }

    assertMaterializable('remote tar', total || undefined, this.limits);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.byteLength;
      if (loaded > this.limits.maxMaterializedBytes) {
        await reader.cancel();
        throw new DataSourceSafetyError(
          'MATERIALIZED_SIZE_LIMIT',
          'Remote TAR exceeded the in-memory size limit while downloading',
          { loaded, limit: this.limits.maxMaterializedBytes },
        );
      }
      chunks.push(value);
      this.onProgress?.({ phase: 'download', loaded, total, message: 'Downloading tar...' });
    }
    const result = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return new TarBufferDataSource(result, this.limitOverrides);
  }

  async exists(path: string): Promise<boolean> {
    return (await this.getSource()).exists(path);
  }

  async listPaths(): Promise<string[]> {
    const source = await this.getSource();
    return source.listPaths ? source.listPaths() : [];
  }

  async readText(path: string, onProgress?: ProgressHandler): Promise<string> {
    return (await this.getSource()).readText(path, onProgress);
  }

  async readBytes(path: string, onProgress?: ProgressHandler): Promise<Uint8Array> {
    return (await this.getSource()).readBytes(path, onProgress);
  }

  async readRange(path: string, start: number, end?: number): Promise<ByteRangeResult> {
    const source = await this.getSource();
    if (source.readRange) return source.readRange(path, start, end);
    const bytes = await source.readBytes(path);
    const from = start < 0 ? Math.max(0, bytes.length + start) : Math.min(start, bytes.length);
    const to =
      start < 0 || end === undefined ? bytes.length : Math.max(from, Math.min(end, bytes.length));
    return { bytes: bytes.subarray(from, to), start: from, size: bytes.length };
  }

  async getObjectUrl(
    path: string,
    mimeType?: string,
    onProgress?: ProgressHandler,
  ): Promise<string> {
    return (await this.getSource()).getObjectUrl(path, mimeType, onProgress);
  }

  async invalidateObjectUrl(path: string): Promise<void> {
    const source = await this.getSource();
    await source.invalidateObjectUrl?.(path);
  }

  async clear(): Promise<void> {
    const source = this.inner;
    const cleanup = this.cleanupOpfs;
    this.inner = null;
    this.ready = null;
    this.cleanupOpfs = null;
    await source?.clear();
    await cleanup?.();
  }
}
