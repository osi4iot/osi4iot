// The .zip of an asset (docs/grafo_assets.md §26; admin_api assetFile/assetFile.ts), to make it again in another group or
// platform:
//   asset.json      the asset, its topics, sensors, devices, folders and subassets with their icons, and what the database
//                   keeps of its digital twin (viewer, pipeline, simulator, chat)
//   twin/<path>     each file of its digital twin (slides/…, viewerImages/…)
// or, as the examples do, viewer_data.zip (the one of the Viewer) instead of the parts of the twin.
// The browser writes and reads the zip; admin_api gives and takes its parts (asset_file, asset_file_part, asset,
// asset_file_done).
import { listZipEntries, readZipEntry, writeZip, ZipInput } from "../DigitalTwin3DViewer/Workspace/zipStream";

export const ASSET_FILE_FORMAT = "osi4iot-asset";
export const ASSET_JSON = "asset.json";
export const TWIN_FOLDER = "twin/";
export const VIEWER_DATA_ZIP = "viewer_data.zip";
export const ASSET_FILE_MAX_FILES = 5000;
// files that go up or down at the same time
const AT_ONCE = 4;

export interface AssetFile {
    format: string;
    version: number;
    asset: {
        description?: string;
        type?: string;
        iconSvgString?: string;
        markerSvgString?: string;
        geolocationMode?: string;
        nature?: string;
        iconRadio?: number;
        iconSizeFactor?: number;
    };
    structure?: Record<string, unknown>;
    twin?: Record<string, unknown> | null;
    files: { path: string; size: number }[];
}

// a file of the digital twin, read when it is needed
export interface TwinFile {
    path: string;
    read: () => Promise<Blob>;
}

export interface ReadAssetFile {
    file: AssetFile;
    parts: TwinFile[];
    // what was left out of a viewer_data.zip
    warnings: string[];
}

type Progress = (text: string) => void;

export const assetZipName = (name: string): string => `asset_${(name || "asset").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60)}.zip`;

// a path of a twin file as admin_api takes it: under slides/ or viewerImages/, without empty, "." or ".." parts
export const isTwinFilePath = (path: string): boolean => {
    const parts = path.split("/");
    return (
        path.length <= 500 &&
        !path.includes("\\") &&
        parts.length >= 2 &&
        (parts[0] === "slides" || parts[0] === "viewerImages") &&
        parts.every((p) => p !== "" && p !== "." && p !== "..")
    );
};

// each item with its turn, a few at once; the first error stops the rest
const inTurns = async <T>(items: T[], work: (item: T, index: number) => Promise<void>): Promise<void> => {
    let next = 0;
    let failed = false;
    const worker = async () => {
        while (!failed && next < items.length) {
            const index = next++;
            try {
                await work(items[index], index);
            } catch (error) {
                failed = true;
                throw error;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker));
};

// already compressed (models, images, zips) or big: stored; text is deflated
const deflate = (path: string, data: Blob) => !/\.(glb|zip|png|jpe?g|webp|gif|parquet)$/i.test(path) && data.size <= 50 * 1024 * 1024;

export const buildAssetZip = async (
    api: { getAsset: () => Promise<AssetFile>; getPart: (path: string) => Promise<Blob> },
    onProgress?: Progress,
): Promise<{ name: string; zip: Blob }> => {
    const file = await api.getAsset();
    const files: ZipInput[] = new Array(file.files.length);
    let got = 0;
    await inTurns(file.files, async (f, index) => {
        const data = await api.getPart(f.path);
        files[index] = { path: `${TWIN_FOLDER}${f.path}`, data, deflate: deflate(f.path, data) };
        onProgress?.(`Downloading the files of its digital twin (${++got}/${file.files.length})…`);
    });
    files.unshift({ path: ASSET_JSON, data: new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }), deflate: true });
    const zip = await writeZip(files, (fraction) => onProgress?.(`Writing the zip… ${Math.round(fraction * 100)}%`));
    return { name: assetZipName(file.asset?.description ?? ""), zip };
};

// what a viewer_data.zip gives to the twin (viewerDataTwin.ts)
export type ViewerDataReader = (zip: Blob) => Promise<{ twin: Record<string, unknown>; files: { path: string; data: Blob }[]; warnings: string[] }>;

// The asset of a .zip, or why it is not one
export const readAssetZip = async (zip: Blob, viewerDataToTwin: ViewerDataReader): Promise<ReadAssetFile | { error: string }> => {
    const entries = await listZipEntries(zip);
    if ("error" in entries) return entries;
    const json = entries.find((e) => e.path === ASSET_JSON);
    if (!json) {
        const old = entries.some((e) => e.path === "template.json");
        return { error: old ? "It is an asset template of an earlier version of the platform, which is no longer used" : `The zip has no ${ASSET_JSON}: it is not the file of an asset` };
    }
    let file: AssetFile;
    try {
        file = JSON.parse(await (await readZipEntry(zip, json)).text());
    } catch {
        return { error: `${ASSET_JSON} is not valid JSON` };
    }
    if (file?.format !== ASSET_FILE_FORMAT || !file.asset || typeof file.asset !== "object") return { error: "The zip is not the file of an asset" };
    const listed = Array.isArray(file.files) ? file.files : [];
    const viewerData = entries.find((e) => e.path === VIEWER_DATA_ZIP);
    if (viewerData && listed.length === 0) {
        const made = await viewerDataToTwin(await readZipEntry(zip, viewerData));
        if (made.files.length > ASSET_FILE_MAX_FILES) return { error: `The digital twin of a file has at most ${ASSET_FILE_MAX_FILES} files` };
        return {
            file: { ...file, twin: { ...(file.twin ?? {}), ...made.twin }, files: made.files.map((f) => ({ path: f.path, size: f.data.size })) },
            parts: made.files.map((f) => ({ path: f.path, read: () => Promise.resolve(f.data) })),
            warnings: made.warnings,
        };
    }
    if (listed.length > ASSET_FILE_MAX_FILES) return { error: `The digital twin of a file has at most ${ASSET_FILE_MAX_FILES} files` };
    const byPath = new Map(entries.map((e) => [e.path, e]));
    const parts: TwinFile[] = [];
    for (const f of listed) {
        if (typeof f?.path !== "string" || !isTwinFilePath(f.path)) return { error: `A file of the twin has a path that is not valid: ${String(f?.path)}` };
        const entry = byPath.get(`${TWIN_FOLDER}${f.path}`);
        if (!entry) return { error: `The zip lacks ${TWIN_FOLDER}${f.path}` };
        parts.push({ path: f.path, read: () => readZipEntry(zip, entry) });
    }
    return { file: { ...file, files: listed }, parts, warnings: [] };
};

// What a file gives, for the form: "3 topics · 4 sensors · 1 device · digital twin with 14 files"
export const assetFileSummary = (file: AssetFile): string => {
    const count = (key: string): number => {
        const list = file.structure?.[key];
        return Array.isArray(list) ? list.length : 0;
    };
    const n = (k: number, what: string) => `${k} ${what}${k === 1 ? "" : "s"}`;
    const parts = [
        ["topicsRef", "topic"],
        ["sensorsRef", "sensor"],
        ["devices", "device"],
        ["folders", "folder"],
        ["subassets", "subasset"],
    ].filter(([key]) => count(key) > 0).map(([key, what]) => n(count(key), what));
    if (file.twin) parts.push(file.files.length ? `digital twin with ${n(file.files.length, "file")}` : "digital twin");
    return parts.length ? parts.join(" · ") : "only the asset";
};

// The files of the digital twin of an asset just made, then its pipeline. Returns why its pipeline cannot be there, or ""
export const sendTwinFiles = async (
    read: ReadAssetFile,
    api: { putPart: (path: string, data: Blob) => Promise<void>; done: (twin: Record<string, unknown>) => Promise<string> },
    onProgress?: Progress,
): Promise<string> => {
    let sent = 0;
    await inTurns(read.parts, async (part) => {
        await api.putPart(part.path, await part.read());
        onProgress?.(`Uploading the files of its digital twin (${++sent}/${read.parts.length})…`);
    });
    onProgress?.("Starting its digital twin…");
    return api.done(read.file.twin ?? {});
};
