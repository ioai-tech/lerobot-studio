import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Binary,
  Field,
  Float64,
  Struct,
  Table,
  tableFromIPC,
  tableToIPC,
  Utf8,
  vectorFromArray,
  type Vector,
} from 'apache-arrow';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { createParquetImageWorker, createParquetWorker, terminateWorker } = vi.hoisted(() => {
  return {
    createParquetImageWorker: vi.fn(),
    createParquetWorker: vi.fn(),
    terminateWorker: vi.fn(),
  };
});

vi.mock('../src/platform/workers/workerManager.ts', () => ({
  createParquetImageWorker,
  createParquetWorker,
  terminateWorker,
}));

import type { ByteRangeResult, DataSource } from '@/core';
import { createParquetImageService, LeRobotDataLoader } from '@/platform';
import { DataSourceSafetyError } from '../src/platform/datasource/inputSafety';
import { LocalFsDataSource } from './helpers/localFsDataSource';
import * as parquetHelper from './helpers/parquet';
import { getParquetWasmNode } from './helpers/parquetWasmNode';

const here = path.dirname(fileURLToPath(import.meta.url));
const V3 = path.join(here, 'fixtures/datasets/lerobotv3');
const DATA = 'data/chunk-000/file-000.parquet';

afterEach(() => {
  vi.restoreAllMocks();
  createParquetImageWorker.mockReset();
  createParquetWorker.mockReset();
  terminateWorker.mockReset();
});

async function makeImageParquetBytes(rows: number): Promise<Uint8Array> {
  const parquet = await getParquetWasmNode();
  const imageStructType = new Struct([
    new Field('bytes', new Binary(), true),
    new Field('path', new Utf8(), true),
  ]);
  const frames = Array.from({ length: rows }, (_, i) => {
    const bytes = new Uint8Array(16);
    bytes.set([0xff, 0xd8, 0xff, 0xe0, i, 0xaa, 0xbb, 0xcc]);
    return { bytes, path: `frame_${i}.jpg` };
  });
  const table = new Table({
    'observation.images.cam_high': vectorFromArray(frames, imageStructType),
    timestamp: vectorFromArray(
      Array.from({ length: rows }, (_, i) => i / 30),
      new Float64(),
    ),
  });
  const ipc = tableToIPC(table, 'stream');
  const wasmTable = parquet.Table.fromIPCStream(ipc);
  return new Uint8Array(parquet.writeParquet(wasmTable));
}

describe('large Parquet ranged image and episode table decoding', () => {
  it('loads embedded Parquet Struct<{bytes, path}> images via readRange without ever calling readBytes', async () => {
    const parquetBytes = await makeImageParquetBytes(90);

    // Wire a mock image worker that decodes ranged reads using real parquet-wasm.
    let loadedWindows = new Map<string, { firstRow: number; vector: Vector }>();
    const loadFileSpy = vi.fn();
    const loadRowsRangedSpy = vi.fn(
      async (
        filePath: string,
        column: string,
        firstRow: number,
        source: Parameters<typeof parquetHelper.readParquetRanged>[0],
        fetchRange: Parameters<typeof parquetHelper.readParquetRanged>[1],
        read: Parameters<typeof parquetHelper.readParquetRanged>[2],
      ) => {
        const ipc = await parquetHelper.readParquetRanged(source, fetchRange, read);
        const table = tableFromIPC(ipc);
        const vector = table.getChild(column)!;
        loadedWindows.set(`${filePath}:${column}:${firstRow}`, { firstRow, vector });
        return { column, firstRow, numRows: table.numRows };
      },
    );
    const mockImageWorker = {
      init: vi.fn(async () => undefined),
      loadFile: loadFileSpy,
      loadRowsRanged: loadRowsRangedSpy,
      getImageCached: vi.fn(async (column: string, rowIndex: number) => {
        for (const [key, win] of loadedWindows) {
          if (
            key.includes(`:${column}:`) &&
            rowIndex >= win.firstRow &&
            rowIndex < win.firstRow + win.vector.length
          ) {
            const cell = win.vector.get(rowIndex - win.firstRow) as { bytes: Uint8Array };
            const copy = new Uint8Array(cell.bytes.length);
            copy.set(cell.bytes);
            return copy.buffer;
          }
        }
        throw new Error(`Row ${rowIndex} not in ranged cache`);
      }),
      clearCache: vi.fn(async () => {
        loadedWindows = new Map();
      }),
    };
    createParquetImageWorker.mockReturnValue({
      remote: mockImageWorker,
      raw: { addEventListener: vi.fn(), removeEventListener: vi.fn(), postMessage: vi.fn() },
      failed: new Promise<never>(() => undefined),
    });

    const rangeCalls: Array<{ start: number; end: number }> = [];
    const dataSource: DataSource = {
      exists: async () => true,
      readText: async () => '',
      readBytes: async () => {
        throw new DataSourceSafetyError(
          'MATERIALIZED_SIZE_LIMIT',
          'File is too large to materialize safely in memory',
        );
      },
      readRange: async (_p, start, end): Promise<ByteRangeResult> => {
        const from =
          start < 0
            ? Math.max(0, parquetBytes.length + start)
            : Math.min(start, parquetBytes.length);
        const to =
          start < 0 || end === undefined ? parquetBytes.length : Math.min(end, parquetBytes.length);
        rangeCalls.push({ start: from, end: to });
        return { bytes: parquetBytes.slice(from, to), start: from, size: parquetBytes.length };
      },
      getObjectUrl: async () => 'blob:unused',
      clear: () => undefined,
    };

    const service = createParquetImageService();
    service.setDataSource(dataSource);

    // Frame 5 (window 0..64) and frame 70 (window 64..90) both decode via readRange.
    const frame5 = await service.getImageFrameBytes(DATA, 'observation.images.cam_high', 5, 0);
    expect(frame5[0]).toBe(0xff);
    expect(frame5[4]).toBe(5);

    const frame70 = await service.getImageFrameBytes(DATA, 'observation.images.cam_high', 70, 0);
    expect(frame70[0]).toBe(0xff);
    expect(frame70[4]).toBe(70);

    expect(loadFileSpy).not.toHaveBeenCalled();
    expect(loadRowsRangedSpy).toHaveBeenCalledTimes(2);
    expect(rangeCalls.length).toBeGreaterThan(0);

    await service.dispose();
  });

  it('reads episode table for export via readRange without calling readBytes on the data parquet', async () => {
    createParquetWorker.mockReturnValue({
      readParquet: async (buffer: ArrayBuffer, columns?: string[]) =>
        parquetHelper.readParquetToIPC(new Uint8Array(buffer), columns),
      readNumericColumns: async (buffer: ArrayBuffer, columns: string[], s: number, e: number) =>
        parquetHelper.readNumericColumns(new Uint8Array(buffer), columns, s, e),
      readFeatureData: async (buffer: ArrayBuffer, columns: string[], s: number, e: number) =>
        parquetHelper.readFeatureData(new Uint8Array(buffer), columns, s, e),
      readNumericColumnsRanged: parquetHelper.readNumericColumnsRanged,
      readFeatureDataRanged: parquetHelper.readFeatureDataRanged,
      readParquetRanged: parquetHelper.readParquetRanged,
      clearCache: async () => undefined,
    });

    class StrictRangeSource extends LocalFsDataSource {
      readonly byteReads: string[] = [];
      override async readBytes(relativePath: string) {
        this.byteReads.push(relativePath);
        if (relativePath === DATA) {
          throw new DataSourceSafetyError(
            'MATERIALIZED_SIZE_LIMIT',
            'File is too large to materialize safely in memory',
          );
        }
        return super.readBytes(relativePath);
      }
      async readRange(relativePath: string, start: number, end?: number): Promise<ByteRangeResult> {
        const bytes = await super.readBytes(relativePath);
        const from = start < 0 ? Math.max(0, bytes.length + start) : Math.min(start, bytes.length);
        const to = start < 0 || end === undefined ? bytes.length : Math.min(end, bytes.length);
        return { bytes: bytes.slice(from, to), start: from, size: bytes.length };
      }
    }

    const source = new StrictRangeSource(V3);
    const loader = new LeRobotDataLoader(source);
    await loader.initialize();

    const { table } = await loader.getEpisodeTableForExport(1);
    expect(table.numRows).toBeGreaterThan(0);
    expect(source.byteReads).not.toContain(DATA);

    await loader.dispose();
  });
});
