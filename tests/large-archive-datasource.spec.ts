import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TarDataSourceHttp,
  TarDataSourceLocal,
  TarGzDataSourceHttp,
  TarGzDataSourceLocal,
  ZipDataSourceLocal,
} from '../src/platform/datasource/dataSources';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeTarHeader(name: string, size: number, typeflag = 0x30): Uint8Array {
  const header = new Uint8Array(512);
  const enc = new TextEncoder();
  header.set(enc.encode(name).subarray(0, 100), 0);
  header.set(enc.encode('0000644\0'), 100);
  if (size <= 0o77777777777) {
    header.set(enc.encode(`${size.toString(8).padStart(11, '0')}\0`), 124);
  } else {
    // GNU base-256 size encoding
    header[124] = 0x80;
    let remaining = size;
    for (let i = 135; i >= 125; i--) {
      header[i] = remaining % 256;
      remaining = Math.floor(remaining / 256);
    }
  }
  header[156] = typeflag;
  header.set(enc.encode('ustar\0'), 257);
  return header;
}

function makeTarEntries(
  entries: Array<{ path: string; data: Uint8Array; typeflag?: number }>,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    chunks.push(makeTarHeader(entry.path, entry.data.byteLength, entry.typeflag ?? 0x30));
    const paddedLen = Math.ceil(entry.data.byteLength / 512) * 512;
    const padded = new Uint8Array(paddedLen);
    padded.set(entry.data, 0);
    chunks.push(padded);
  }
  chunks.push(new Uint8Array(1024));
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** In-memory OPFS mock backed by Map<filename, Uint8Array>. */
function installMockOpfs() {
  const files = new Map<string, Uint8Array>();
  const removed: string[] = [];

  const directory = {
    async getFileHandle(name: string) {
      return {
        async createWritable() {
          const chunks: Uint8Array[] = [];
          return {
            async write(chunk: BufferSource) {
              const view =
                chunk instanceof Uint8Array
                  ? chunk
                  : ArrayBuffer.isView(chunk)
                    ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                    : new Uint8Array(chunk);
              chunks.push(view.slice());
            },
            async close() {
              const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
              const joined = new Uint8Array(total);
              let off = 0;
              for (const c of chunks) {
                joined.set(c, off);
                off += c.byteLength;
              }
              files.set(name, joined);
            },
            async abort() {
              files.delete(name);
            },
          };
        },
        async getFile() {
          const data = files.get(name) ?? new Uint8Array(0);
          return new File([data], name);
        },
      };
    },
    async removeEntry(name: string) {
      files.delete(name);
      removed.push(name);
    },
  };

  vi.stubGlobal('navigator', {
    storage: {
      getDirectory: async () => directory,
      estimate: async () => ({ quota: 100 * 1024 ** 3, usage: 0 }),
    },
  });

  return { files, removed };
}

describe('large archive visualization without full in-memory materialization', () => {
  it('indexes and range-reads a >1 GiB remote TAR over HTTP Range without downloading payloads', async () => {
    // Sparse virtual 1.2 GiB TAR layout:
    //   0 .. 1024:        meta/info.json (header + 512B padded payload)
    //   1024 .. 1024+512: videos/cam/chunk-000/file-000.mp4 header (size = 1.1 GiB)
    //   bigEnd .. +1024:  meta/tasks.jsonl (header + 512B padded payload)
    //   +1024 zero trailer
    const infoBytes = new TextEncoder().encode('{"codebase_version":"v3.0"}');
    const tasksBytes = new TextEncoder().encode('{"task_index":0,"task":"pick"}');
    const bigSize = 1_100_000_000; // > 1 GiB (exceeds old 512 MiB limit)
    const bigPadded = Math.ceil(bigSize / 512) * 512;

    const infoOffset = 0;
    const bigHeaderOffset = 1024;
    const bigDataOffset = bigHeaderOffset + 512;
    const tasksOffset = bigDataOffset + bigPadded;
    const totalSize = tasksOffset + 1024 + 1024;

    const regions: Array<{ start: number; bytes: Uint8Array }> = [
      { start: infoOffset, bytes: makeTarHeader('dataset/meta/info.json', infoBytes.byteLength) },
      { start: infoOffset + 512, bytes: infoBytes },
      {
        start: bigHeaderOffset,
        bytes: makeTarHeader('dataset/videos/cam/chunk-000/file-000.mp4', bigSize),
      },
      // Put recognizable magic bytes at the start and end of the virtual 1.1 GiB payload
      { start: bigDataOffset, bytes: new TextEncoder().encode('START_OF_BIG_FILE') },
      {
        start: bigDataOffset + bigSize - 15,
        bytes: new TextEncoder().encode('END_OF_BIG_FILE'),
      },
      {
        start: tasksOffset,
        bytes: makeTarHeader('dataset/meta/tasks.jsonl', tasksBytes.byteLength),
      },
      { start: tasksOffset + 512, bytes: tasksBytes },
    ];

    const fetchedRanges: Array<{ start: number; end: number }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const rangeHeader = new Headers(init?.headers).get('range') || '';
        const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
        if (!match) {
          throw new Error(`Expected Range header, got: ${rangeHeader}`);
        }
        const start = Number(match[1]);
        const end = Math.min(totalSize - 1, Number(match[2]));
        fetchedRanges.push({ start, end });
        const len = end - start + 1;
        const out = new Uint8Array(len);
        for (const region of regions) {
          const regionEnd = region.start + region.bytes.byteLength;
          const from = Math.max(start, region.start);
          const to = Math.min(end + 1, regionEnd);
          if (from < to) {
            out.set(region.bytes.subarray(from - region.start, to - region.start), from - start);
          }
        }
        return new Response(out, {
          status: 206,
          headers: {
            'content-range': `bytes ${start}-${end}/${totalSize}`,
            'content-length': String(len),
          },
        });
      }),
    );

    const source = new TarDataSourceHttp('https://example.test/huge.tar');
    await expect(source.exists('meta/info.json')).resolves.toBe(true);
    await expect(source.listPaths()).resolves.toEqual([
      'meta/info.json',
      'videos/cam/chunk-000/file-000.mp4',
      'meta/tasks.jsonl',
    ]);
    await expect(source.readText('meta/info.json')).resolves.toBe('{"codebase_version":"v3.0"}');
    await expect(source.readText('meta/tasks.jsonl')).resolves.toBe(
      '{"task_index":0,"task":"pick"}',
    );

    // Indexing and reading metadata downloaded only tiny windows, never the 1.1 GiB payload.
    const totalDownloaded = fetchedRanges.reduce((sum, r) => sum + (r.end - r.start + 1), 0);
    expect(totalDownloaded).toBeLessThan(256 * 1024);

    // Range-reading both head and tail (suffix) of the 1.1 GiB entry works directly!
    const head = await source.readRange('videos/cam/chunk-000/file-000.mp4', 0, 17);
    expect(new TextDecoder().decode(head.bytes)).toBe('START_OF_BIG_FILE');
    expect(head.size).toBe(bigSize);

    const tail = await source.readRange('videos/cam/chunk-000/file-000.mp4', -15);
    expect(new TextDecoder().decode(tail.bytes)).toBe('END_OF_BIG_FILE');
    expect(tail.start).toBe(bigSize - 15);
    expect(tail.size).toBe(bigSize);

    await source.clear();
  });

  it('indexes and reads a remote TAR/.lerobot via 206 Range even when CORS hides Content-Range', async () => {
    const parquetBytes = new Uint8Array(120_000);
    parquetBytes.set(new TextEncoder().encode('PAR1_HEAD'), 0);
    parquetBytes.set(new TextEncoder().encode('PAR1_TAIL'), parquetBytes.length - 9);
    const infoBytes = new TextEncoder().encode('{"codebase_version":"v3.0"}');
    const tarBytes = makeTarEntries([
      { path: 'data/chunk-000/file-000.parquet', data: parquetBytes },
      { path: 'meta/info.json', data: infoBytes },
    ]);
    expect(tarBytes.byteLength).toBeGreaterThan(64 * 1024);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const rangeHeader = new Headers(init?.headers).get('range') || '';
        const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
        if (!match) {
          throw new Error(`Expected Range header, got: ${rangeHeader}`);
        }
        const start = Number(match[1]);
        if (start >= tarBytes.byteLength) {
          return new Response('', { status: 416 });
        }
        const end = Math.min(tarBytes.byteLength - 1, Number(match[2]));
        const slice = tarBytes.subarray(start, end + 1);
        // Simulate S3/COS/OSS CORS where Content-Range is omitted from Access-Control-Expose-Headers.
        return new Response(slice, {
          status: 206,
          headers: {
            'accept-ranges': 'bytes',
            'content-length': String(slice.byteLength),
          },
        });
      }),
    );

    const source = new TarDataSourceHttp('https://example.test/dataset.lerobot');
    await expect(source.exists('meta/info.json')).resolves.toBe(true);
    await expect(source.readText('meta/info.json')).resolves.toBe('{"codebase_version":"v3.0"}');
    await expect(source.listPaths()).resolves.toEqual([
      'data/chunk-000/file-000.parquet',
      'meta/info.json',
    ]);

    const tail = await source.readRange('data/chunk-000/file-000.parquet', -9);
    expect(new TextDecoder().decode(tail.bytes)).toBe('PAR1_TAIL');
    expect(tail.size).toBe(parquetBytes.length);

    await source.clear();
  });

  it('detects a genuinely truncated remote TAR when CORS hides Content-Range', async () => {
    const payload = new Uint8Array(120_000);
    const fullTar = makeTarEntries([{ path: 'meta/info.json', data: payload }]);
    // Truncate well before the declared 120 KB payload finishes (after 64 KiB initial window).
    const truncated = fullTar.subarray(0, 80_000);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const rangeHeader = new Headers(init?.headers).get('range') || '';
        const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
        if (!match) throw new Error(`Expected Range header, got: ${rangeHeader}`);
        const start = Number(match[1]);
        if (start >= truncated.byteLength) {
          return new Response('', { status: 416 });
        }
        const end = Math.min(truncated.byteLength - 1, Number(match[2]));
        const slice = truncated.subarray(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            'accept-ranges': 'bytes',
            'content-length': String(slice.byteLength),
          },
        });
      }),
    );

    const source = new TarDataSourceHttp('https://example.test/truncated.lerobot');
    await expect(source.exists('meta/info.json')).rejects.toThrow(
      /TAR entry exceeds archive bounds/,
    );
    await source.clear();
  });

  it('supports PAX extended headers and GNU LongName in TAR archives', async () => {
    const longPath =
      'dataset/' + 'nested_directory_segment/'.repeat(5) + 'observation.images.cam_high.parquet';
    expect(longPath.length).toBeGreaterThan(100);

    const payload = new TextEncoder().encode('parquet-payload');
    const paxLine = `path=${longPath}\n`;
    const paxTotalLen = paxLine.length + String(paxLine.length + 3).length + 1;
    const paxRecord = new TextEncoder().encode(`${paxTotalLen} ${paxLine}`);

    const gnuLongPath = 'dataset/' + 'gnu_long_segment/'.repeat(6) + 'meta_extra_info.json';
    const gnuPayload = new TextEncoder().encode('{"ok":true}');

    const tarBytes = makeTarEntries([
      {
        path: 'dataset/meta/info.json',
        data: new TextEncoder().encode('{"codebase_version":"v3.0"}'),
      },
      { path: 'PaxHeaders.0/file', data: paxRecord, typeflag: 120 /* 'x' */ },
      { path: 'truncated', data: payload },
      {
        path: '././@LongLink',
        data: new TextEncoder().encode(`${gnuLongPath}\0`),
        typeflag: 76 /* 'L' */,
      },
      { path: 'truncated2', data: gnuPayload },
    ]);

    const source = new TarDataSourceLocal(new File([tarBytes], 'pax.tar'));
    const expectedPaxRel = longPath.slice('dataset/'.length);
    const expectedGnuRel = gnuLongPath.slice('dataset/'.length);
    await expect(source.exists(expectedPaxRel)).resolves.toBe(true);
    await expect(source.readText(expectedPaxRel)).resolves.toBe('parquet-payload');
    await expect(source.readText(expectedGnuRel)).resolves.toBe('{"ok":true}');
  });

  it('supports zero-copy readRange and getObjectUrl on TarDataSourceLocal', async () => {
    const payload = new TextEncoder().encode('0123456789ABCDEF');
    const tarBytes = makeTarEntries([
      { path: 'meta/info.json', data: new TextEncoder().encode('{"codebase_version":"v3.0"}') },
      { path: 'data/chunk-000/file-000.parquet', data: payload },
    ]);
    const file = new File([tarBytes], 'local.tar');
    const createdBlobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj) => {
      createdBlobs.push(obj as Blob);
      return `blob:tar-${createdBlobs.length}`;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    const source = new TarDataSourceLocal(file);
    const slice = await source.readRange('data/chunk-000/file-000.parquet', 4, 10);
    expect(new TextDecoder().decode(slice.bytes)).toBe('456789');
    expect(slice.start).toBe(4);
    expect(slice.size).toBe(16);

    const tail = await source.readRange('data/chunk-000/file-000.parquet', -4);
    expect(new TextDecoder().decode(tail.bytes)).toBe('CDEF');
    expect(tail.start).toBe(12);

    const url = await source.getObjectUrl('data/chunk-000/file-000.parquet', 'video/mp4');
    expect(url).toBe('blob:tar-1');
    expect(createdBlobs[0]?.type).toBe('video/mp4');
    expect(await createdBlobs[0]?.text()).toBe('0123456789ABCDEF');
    source.clear();
  });

  it('stream-decompresses local and remote TAR.GZ directly to OPFS and cleans up on clear', async () => {
    const opfs = installMockOpfs();
    const tarBytes = makeTarEntries([
      { path: 'meta/info.json', data: new TextEncoder().encode('{"codebase_version":"v3.0"}') },
      { path: 'data/sample.bin', data: new TextEncoder().encode('ABCDEFGHIJ') },
    ]);
    const gzBytes = gzipSync(tarBytes);

    const local = new TarGzDataSourceLocal(new File([gzBytes], 'dataset.tar.gz'));
    await expect(local.readText('meta/info.json')).resolves.toBe('{"codebase_version":"v3.0"}');
    const ranged = await local.readRange('data/sample.bin', -4);
    expect(new TextDecoder().decode(ranged.bytes)).toBe('GHIJ');
    expect(opfs.files.size).toBe(1);
    await local.clear();
    expect(opfs.files.size).toBe(0);
    expect(opfs.removed.length).toBe(1);

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(gzBytes, {
            status: 200,
            headers: { 'content-length': String(gzBytes.byteLength) },
          }),
      ),
    );
    const remote = new TarGzDataSourceHttp('https://example.test/dataset.tar.gz');
    await expect(remote.listPaths()).resolves.toEqual(['meta/info.json', 'data/sample.bin']);
    expect(opfs.files.size).toBe(1);
    await remote.clear();
    expect(opfs.files.size).toBe(0);
  });

  it('supports OPFS-backed readRange on ZipDataSourceLocal and cleans up temp files on clear', async () => {
    const opfs = installMockOpfs();
    const writer = new ZipWriter(new BlobWriter());
    await writer.add('meta/info.json', new TextReader('{"codebase_version":"v3.0"}'));
    await writer.add('data/chunk-000/file-000.parquet', new TextReader('0123456789PAR1'));
    const zipBlob = await writer.close();

    const source = new ZipDataSourceLocal(new File([zipBlob], 'dataset.zip'));
    const tail = await source.readRange('data/chunk-000/file-000.parquet', -4);
    expect(new TextDecoder().decode(tail.bytes)).toBe('PAR1');
    expect(tail.size).toBe(14);
    expect(opfs.files.size).toBe(1);

    await source.clear();
    expect(opfs.files.size).toBe(0);
  });
});
