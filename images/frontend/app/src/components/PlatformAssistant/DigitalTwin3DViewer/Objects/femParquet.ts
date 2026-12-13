// Columns of a Parquet file read by ranges: only the footer and what is asked for are downloaded, in as few requests as
// possible (the columns of a result are one after another in the file: pipelines utils/femResults_files.go)
import { AsyncBuffer, FileMetaData, parquetMetadataAsync, parquetRead } from "hyparquet";
import { compressors } from "hyparquet-compressors";

export type ParquetColumn = Float32Array | (number | string | null)[];
// the bytes of the file from start to end (not included)
export type ReadRange = (start: number, end: number) => Promise<ArrayBuffer>;

export class HttpError extends Error {
    constructor(readonly status: number) {
        super(`the storage answered ${status}`);
    }
}

// the bytes of a presigned URL
export const rangeOfUrl = (url: string): ReadRange => async (start, end) => {
    const response = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (!response.ok) throw new HttpError(response.status);
    const bytes = await response.arrayBuffer();
    // (a server that does not read ranges gives the whole file)
    return response.status === 200 && bytes.byteLength > end - start ? bytes.slice(start, end) : bytes;
};

// smaller files are read whole (the footer takes as much at once), and nearer ranges together
const WHOLE_FILE_BYTES = 512 * 1024;
const GAP_BYTES = 64 * 1024;

type Block = { start: number; end: number; data: Promise<ArrayBuffer> };
// a file that gives what was downloaded before, and downloads the rest
const bufferOf = (read: ReadRange, byteLength: number, blocks: Block[]): AsyncBuffer => ({
    byteLength,
    slice: async (start, end = byteLength) => {
        const from = start < 0 ? byteLength + start : start;
        const block = blocks.find((b) => b.start <= from && end <= b.end);
        return block ? (await block.data).slice(from - block.start, end - block.start) : read(from, end);
    },
});

const nameOf = (column: FileMetaData["row_groups"][number]["columns"][number]): string => column.meta_data?.path_in_schema.join(".") ?? "";

// the bytes of some columns in the row groups that have some rows, joined when they are near
const rangesOf = (metadata: FileMetaData, names: Set<string>, first: number, last: number): [number, number][] => {
    const ranges: [number, number][] = [];
    let row = 0;
    for (const group of metadata.row_groups) {
        const start = row;
        row += Number(group.num_rows);
        if (row <= first || start >= last) continue;
        for (const column of group.columns) {
            const m = column.meta_data;
            if (!m || !names.has(nameOf(column))) continue;
            const from = Number(m.dictionary_page_offset || m.data_page_offset);
            ranges.push([from, from + Number(m.total_compressed_size)]);
        }
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const joined: [number, number][] = [];
    for (const [from, to] of ranges) {
        const before = joined[joined.length - 1];
        if (before && from - before[1] <= GAP_BYTES) before[1] = Math.max(before[1], to);
        else joined.push([from, to]);
    }
    return joined;
};

// The library of pipelines (Arrow for Go) writes the root of the schema as repeated, which means nothing, and hyparquet
// would take every column for lists
const plainRoot = (metadata: FileMetaData): FileMetaData => {
    metadata.schema[0].repetition_type = "REQUIRED";
    return metadata;
};

// A file: its footer is read once
export const parquetFile = (byteLength: number, wholeBytes = WHOLE_FILE_BYTES) => {
    let footer: Promise<FileMetaData> | undefined;
    let whole: Block | undefined;
    return async (read: ReadRange, columns: string[], rows?: [number, number]): Promise<Record<string, ParquetColumn>> => {
        if (byteLength <= wholeBytes && !whole) whole = { start: 0, end: byteLength, data: read(0, byteLength) };
        const blocks = whole ? [whole] : [];
        let metadata: FileMetaData;
        try {
            metadata = await (footer ??= parquetMetadataAsync(bufferOf(read, byteLength, blocks)).then(plainRoot));
        } catch (error) {
            // (a URL that expired: the next one may work)
            footer = whole = undefined;
            throw error;
        }
        const there = metadata.row_groups[0]?.columns.map(nameOf) ?? [];
        // those that the file does not have are left out
        const names = columns.length > 0 ? columns.filter((c) => there.includes(c)) : there;
        const [first, last] = rows ?? [0, Number(metadata.num_rows)];
        const floats = new Set(
            columns.length > 0 ? (metadata.row_groups[0]?.columns ?? []).filter((c) => c.meta_data?.type === "FLOAT").map(nameOf) : [],
        );
        const out: Record<string, ParquetColumn> = Object.fromEntries(
            names.map((name) => [name, floats.has(name) ? new Float32Array(last - first).fill(NaN) : new Array(last - first).fill(null)]),
        );
        if (names.length === 0 || last <= first) return out;
        if (!whole) for (const [start, end] of rangesOf(metadata, new Set(names), first, last)) blocks.push({ start, end, data: read(start, end) });
        // (one that fails is told by the reading below)
        blocks.forEach((b) => b.data.catch(() => undefined));
        await parquetRead({
            file: bufferOf(read, byteLength, blocks),
            metadata,
            columns: names,
            rowStart: first,
            rowEnd: last,
            compressors,
            // (a chunk may have more rows than those asked for)
            onChunk: ({ columnName, columnData, rowStart, rowEnd }) => {
                const to = out[columnName];
                for (let row = Math.max(rowStart, first); row < Math.min(rowEnd, last); row++) {
                    const value = columnData[row - rowStart];
                    if (value !== null && value !== undefined) to[row - first] = value;
                }
            },
        });
        return out;
    };
};
