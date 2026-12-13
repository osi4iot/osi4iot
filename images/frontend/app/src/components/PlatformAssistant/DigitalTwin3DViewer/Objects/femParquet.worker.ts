// Downloads and decompresses the Parquet files of the FEM results out of the page's thread (femSetReader.ts)
import { HttpError, parquetFile, rangeOfUrl } from "./femParquet";

export interface FemParquetRequest {
    id: number;
    // the file, whatever its URL is now
    key: string;
    url: string;
    bytes: number;
    columns: string[];
    rows?: [number, number];
}

const files = new Map<string, ReturnType<typeof parquetFile>>();

self.onmessage = async ({ data }: MessageEvent<FemParquetRequest>) => {
    const { id, key, url, bytes, columns, rows } = data;
    try {
        let file = files.get(key);
        if (!file) files.set(key, (file = parquetFile(bytes)));
        const values = await file(rangeOfUrl(url), columns, rows);
        const transfer = Object.values(values).flatMap((v) => (v instanceof Float32Array ? [v.buffer as ArrayBuffer] : []));
        (self as unknown as Worker).postMessage({ id, values }, transfer);
    } catch (error) {
        self.postMessage({ id, error: error instanceof Error ? error.message : String(error), status: error instanceof HttpError ? error.status : undefined });
    }
};
