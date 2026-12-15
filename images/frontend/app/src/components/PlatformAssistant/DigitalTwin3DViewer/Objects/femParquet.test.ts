// The fixture (written by DuckDB, zstd, in 3 groups of rows: 2048, 2048 and 1904): mesh = i, Disp_X__1 = (i % 50) / 2 or
// null when i % 100 is 7, Disp_X__2 = 1.25 i, Sx__1 = sin(i), label = "step <i // 1000>" or null when i is odd
import { describe, expect, it, vi } from "vitest";
import { parquetFile, ReadRange } from "./femParquet";

// (the types of Node are not those of the app)
const node = globalThis as unknown as { process: { getBuiltinModule: (id: string) => { readFileSync: (path: string) => Uint8Array<ArrayBuffer> } } };
const { readFileSync } = node.process.getBuiltinModule("node:fs");

const bytes = readFileSync("src/components/PlatformAssistant/DigitalTwin3DViewer/Objects/femParquet.fixture.parquet");
const bucket = () => vi.fn<ReadRange>(async (start, end) => new Uint8Array(bytes.subarray(start, end)).buffer);

describe("the Parquet files of the results", () => {
    it("gives the rows asked for, over the groups, with NaN where there is no value", async () => {
        const read = bucket();
        const file = parquetFile(bytes.length, 0);
        const { Disp_X__1: a, Disp_X__2: b, ...rest } = await file(read, ["Disp_X__1", "Disp_X__2", "Disp_X__9"], [2000, 4200]);
        expect(rest).toEqual({});
        expect([a.length, b.length]).toEqual([2200, 2200]);
        expect([...Array(2200).keys()].every((i) => b[i] === (2000 + i) * 1.25)).toBe(true);
        expect([a[0], a[1], a[7], a[49]]).toEqual([0, 0.5, NaN, 24.5]);
        // only a part of the file: the columns go together, and the footer is not read again
        const asked = () => read.mock.calls.reduce((sum, [start, end]) => sum + end - start, 0);
        expect(read.mock.calls.length).toBeLessThanOrEqual(5);
        const calls = read.mock.calls.length;
        await file(read, ["Sx__1"], [0, 10]);
        expect(read.mock.calls.length).toBe(calls + 1);
        expect(asked()).toBeGreaterThan(0);
    });

    it("gives every column of a small file, read whole", async () => {
        const read = bucket();
        const file = parquetFile(bytes.length);
        const all = await file(read, []);
        expect(Object.keys(all)).toEqual(["mesh", "Disp_X__1", "Disp_X__2", "Sx__1", "label"]);
        expect([all.mesh[5999], all.label[4000], all.label[1], all.Disp_X__1[7]]).toEqual([5999, "step 4", null, null]);
        expect((await file(read, ["Sx__1"])).Sx__1[1]).toBeCloseTo(Math.sin(1), 6);
        expect(read).toHaveBeenCalledTimes(1);
    });

    // (nodal_results of the steps of fem_go_lib results/gid_test.go)
    it("reads what pipelines writes, whose schema has a repeated root", async () => {
        const file = readFileSync("src/components/PlatformAssistant/DigitalTwin3DViewer/Objects/femParquet.pipelines.fixture.parquet");
        const values = await parquetFile(file.length)(async (start, end) => new Uint8Array(file.subarray(start, end)).buffer, ["step", "Disp_Z"], [4, 8]);
        expect(Array.from(values.step)).toEqual([1, 1, 1, 1]);
        expect(Array.from(values.Disp_Z)).toEqual([NaN, NaN, 0.5, NaN]);
    });

    it("can be read after a failure", async () => {
        const file = parquetFile(bytes.length);
        await expect(file(() => Promise.reject(new Error("403")), [])).rejects.toThrow("403");
        expect((await file(bucket(), ["mesh"], [3, 4])).mesh[0]).toBe(3);
    });
});
