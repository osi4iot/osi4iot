// The set of Parquet files of some FEM results, read from the bucket with the presigned URLs that admin_api gives
// (femResultsAccess.ts), which are asked for again when they expire. The format: docs/formato_resultados_fem.md
import type { FemResultData } from "./femDisplay";
import type { FemParquetRequest } from "./femParquet.worker";
import { FemManifest, FemSet, SetReader } from "./femSet";

export const FEM_SET_FORMAT = 3;

export interface SetAccess {
    manifest: FemManifest;
    urls: Record<string, string>;
    expiresAt: string;
}
export type ReadFile = (request: Omit<FemParquetRequest, "id">) => Promise<Awaited<ReturnType<SetReader>>>;

class ReadError extends Error {
    constructor(message: string, readonly status?: number) {
        super(message);
    }
}

// the worker is shared by every set of the page
let worker: Worker | null = null;
let last = 0;
const waiting = new Map<number, { resolve: (values: any) => void; reject: (error: Error) => void }>();
const inWorker: ReadFile = (request) =>
    new Promise((resolve, reject) => {
        if (!worker) {
            const started = new Worker(new URL("./femParquet.worker.ts", import.meta.url), { type: "module" });
            started.onmessage = ({ data }) => {
                const asked = waiting.get(data.id);
                waiting.delete(data.id);
                if (data.error !== undefined) asked?.reject(new ReadError(data.error, data.status));
                else asked?.resolve(data.values);
            };
            // it could not start: what was asked for fails, and the next one starts another
            started.onerror = (event) => {
                worker = null;
                started.terminate();
                waiting.forEach(({ reject: fail }) => fail(new ReadError(event.message || "the reader of the results did not start")));
                waiting.clear();
            };
            worker = started;
        }
        const id = ++last;
        waiting.set(id, { resolve, reject });
        worker.postMessage({ ...request, id });
    });

// a Parquet file read by ranges in the shared worker (also the geo sets of the Map panels: map/geoSets.ts)
export const readParquet: ReadFile = (request) => inWorker(request);

const bytesOf = (manifest: FemManifest): Map<string, number> => {
    const { mesh, points, states, stepIndex, steps, histories } = manifest.files;
    const files = [mesh, points, stepIndex, ...[...states, ...steps].flatMap((f) => [f.nodal, f.elem]), ...histories];
    return new Map(files.flatMap((f) => (f ? [[f.name, f.bytes] as [string, number]] : [])));
};

// The results of a set, with its meshes; their values come as they are shown (femSet.ts). `renew` asks for the URLs again
export const openFemSet = (
    access: SetAccess,
    renew: () => Promise<{ manifest: FemManifest | null; urls: Record<string, string>; expiresAt: string }>,
    onError: (error: unknown) => void,
    readFile: ReadFile = inWorker,
): Promise<FemResultData> => {
    const { manifest } = access;
    const bytes = bytesOf(manifest);
    let { urls, expiresAt } = access;
    let renewing: Promise<void> | null = null;
    const newUrls = () =>
        (renewing ??= renew()
            .then((next) => {
                // the files of this set are not signed any more: there are other results
                if (next.manifest?.path !== manifest.path) throw new Error("there are newer results: open the slide again");
                ({ urls, expiresAt } = next);
            })
            .finally(() => (renewing = null)));
    const read: SetReader = async (name, columns, rows) => {
        const once = () => readFile({ key: `${manifest.path}/${name}`, url: urls[name], bytes: bytes.get(name) ?? 0, columns, rows });
        // (a minute before: a large file takes a while)
        if (new Date(expiresAt).getTime() - Date.now() < 60_000) await newUrls();
        const used = urls;
        try {
            return await once();
        } catch (error) {
            if ((error as ReadError).status !== 403) throw error;
            // (the clock of this computer may be wrong)
            if (urls === used) await newUrls();
            return once();
        }
    };
    return FemSet.open(manifest, read, onError);
};
