// The .zip of an asset template, to take it to another platform (stage G3c2; admin_api template/templatePackage.ts):
//   template.json   the template, the sensor templates it names, its digital twin's database parts and its files
//   twin/<path>     each file of its digital twin (slides/…, viewerImages/…)
// The browser writes and reads the zip; admin_api gives and takes each part (asset_type_package, asset_type_file,
// asset_type_import, asset_type_upload_file, asset_type_import_done).
import { listZipEntries, readZipEntry, writeZip, ZipInput } from "../DigitalTwin3DViewer/Workspace/zipStream";

export const TEMPLATE_PACKAGE_FORMAT = "osi4iot-asset-template";
export const TEMPLATE_JSON = "template.json";
export const TWIN_FOLDER = "twin/";
// a template of the examples brings the Viewer's .zip instead of the twin's files (stage G3d; viewerDataTemplate.ts)
export const VIEWER_DATA_ZIP = "viewer_data.zip";
export const TEMPLATE_ZIP_MAX_FILES = 300;

export interface TemplatePackage {
    format: string;
    version: number;
    template: { type: string } & Record<string, unknown>;
    sensorTemplates?: unknown[];
    twin?: unknown;
    files: { path: string; size: number }[];
}

export interface TemplateFile {
    path: string;
    data: Blob;
}

type Progress = (text: string) => void;

export const templateZipName = (type: string): string =>
    `asset_template_${(type || "template").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60)}.zip`;

// a path of a twin file as admin_api takes it: under slides/ or viewerImages/, without empty, "." or ".." parts
export const isTemplateFilePath = (path: string): boolean => {
    const parts = path.split("/");
    return (
        path.length <= 500 &&
        !path.includes("\\") &&
        parts.length >= 2 &&
        (parts[0] === "slides" || parts[0] === "viewerImages") &&
        parts.every((p) => p !== "" && p !== "." && p !== "..")
    );
};

// already compressed (models, images, zips) or big: stored; text is deflated
const deflate = (path: string, data: Blob) => !/\.(glb|zip|png|jpe?g|webp|gif|parquet)$/i.test(path) && data.size <= 50 * 1024 * 1024;

export const buildTemplateZip = async (
    api: { getPackage: () => Promise<TemplatePackage>; getFile: (path: string) => Promise<Blob> },
    onProgress?: Progress,
): Promise<{ name: string; zip: Blob }> => {
    const pkg = await api.getPackage();
    const files: ZipInput[] = [];
    for (const [index, f] of pkg.files.entries()) {
        onProgress?.(`Downloading the files of its digital twin (${index + 1}/${pkg.files.length})…`);
        const data = await api.getFile(f.path);
        files.push({ path: `${TWIN_FOLDER}${f.path}`, data, deflate: deflate(f.path, data) });
    }
    files.push({ path: TEMPLATE_JSON, data: new Blob([JSON.stringify(pkg, null, 2)], { type: "application/json" }), deflate: true });
    const zip = await writeZip(files, (fraction) => onProgress?.(`Writing the zip… ${Math.round(fraction * 100)}%`));
    return { name: templateZipName(pkg.template?.type), zip };
};

// The package and the files of a template's .zip, or why it is not one
export const readTemplateZip = async (
    zip: Blob,
): Promise<{ pkg: TemplatePackage; files: TemplateFile[]; viewerData?: Blob } | { error: string }> => {
    const entries = await listZipEntries(zip);
    if ("error" in entries) return entries;
    const json = entries.find((e) => e.path === TEMPLATE_JSON);
    if (!json) return { error: `The zip has no ${TEMPLATE_JSON}: it is not an asset template` };
    let pkg: TemplatePackage;
    try {
        pkg = JSON.parse(await (await readZipEntry(zip, json)).text());
    } catch {
        return { error: `${TEMPLATE_JSON} is not valid JSON` };
    }
    if (pkg?.format !== TEMPLATE_PACKAGE_FORMAT || !pkg.template) return { error: "The zip is not an asset template" };
    const listed = Array.isArray(pkg.files) ? pkg.files : [];
    if (listed.length > TEMPLATE_ZIP_MAX_FILES) return { error: `A template has at most ${TEMPLATE_ZIP_MAX_FILES} files` };
    const byPath = new Map(entries.map((e) => [e.path, e]));
    const files: TemplateFile[] = [];
    for (const f of listed) {
        if (typeof f?.path !== "string" || !isTemplateFilePath(f.path)) return { error: `A file of the twin has a path that is not valid: ${String(f?.path)}` };
        const entry = byPath.get(`${TWIN_FOLDER}${f.path}`);
        if (!entry) return { error: `The zip lacks ${TWIN_FOLDER}${f.path}` };
        files.push({ path: f.path, data: await readZipEntry(zip, entry) });
    }
    const viewerData = entries.find((e) => e.path === VIEWER_DATA_ZIP);
    if (viewerData && listed.length === 0) return { pkg: { ...pkg, files: [] }, files, viewerData: await readZipEntry(zip, viewerData) };
    return { pkg: { ...pkg, files: listed }, files };
};

// A template that brings a viewer_data.zip: its twin from it (viewerDataToTwin), with the files where a twin keeps them
export const withViewerData = async (
    read: { pkg: TemplatePackage; files: TemplateFile[]; viewerData?: Blob },
    toTwin: (zip: Blob) => Promise<{ twin: Record<string, unknown>; files: TemplateFile[]; warnings: string[] }>,
): Promise<{ pkg: TemplatePackage; files: TemplateFile[]; warnings: string[] }> => {
    if (!read.viewerData) return { pkg: read.pkg, files: read.files, warnings: [] };
    const made = await toTwin(read.viewerData);
    if (made.files.length > TEMPLATE_ZIP_MAX_FILES) throw new Error(`A template has at most ${TEMPLATE_ZIP_MAX_FILES} files`);
    const twin = { ...((read.pkg.twin as Record<string, unknown>) ?? {}), ...made.twin };
    const pkg = { ...read.pkg, twin, files: made.files.map((f) => ({ path: f.path, size: f.data.size })) };
    return { pkg, files: made.files, warnings: made.warnings };
};

export const importTemplateZip = async (
    read: { pkg: TemplatePackage; files: TemplateFile[] },
    type: string,
    api: {
        postImport: (pkg: TemplatePackage, type: string) => Promise<{ id: number; message: string }>;
        upload: (assetTypeId: number, file: TemplateFile) => Promise<void>;
        done: (assetTypeId: number) => Promise<void>;
    },
    onProgress?: Progress,
): Promise<string> => {
    onProgress?.("Loading the template…");
    const made = await api.postImport(read.pkg, type);
    if (!read.pkg.twin) return made.message;
    for (const [index, file] of read.files.entries()) {
        onProgress?.(`Uploading the files of its digital twin (${index + 1}/${read.files.length})…`);
        await api.upload(made.id, file);
    }
    await api.done(made.id);
    return `${made.message} Its digital twin has ${read.files.length} file${read.files.length === 1 ? "" : "s"}.`;
};
