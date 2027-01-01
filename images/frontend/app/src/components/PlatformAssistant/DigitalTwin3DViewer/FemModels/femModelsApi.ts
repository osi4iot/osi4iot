// The FEM models of a digital twin in admin_api (components/femModel, docs/modelos_fem.md).
import type { Parameters } from "./modelParameters";
import { gunzip, zip, strToU8 } from "fflate";
import { axiosAuth } from "../../../../tools/tools";
import { getAxiosInstance } from "../../../../tools/axiosIntance";
import { DOMAIN_NAME, PROTOCOL } from "../Utils/constants";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";
import { meshingKind, type Meshing } from "./modelMesh";
import type { ModelView } from "./modelView";

// (draft: one that was changed and not checked yet)
// geometry: a CAD file or a scene without a mesh yet, on which its data are given
export type FemModelState = "draft" | "uploading" | "preparing" | "ready" | "invalid" | "geometry" | "failed";

export interface FemModelProblem {
    level: "error" | "warning";
    path?: string;
    message: string;
}

export interface Measure {
    elements: number;
    length?: number;
    area?: number;
    volume?: number;
}

// fem.ModelSummary of fem_go_lib, with where the model comes from
export interface FemModelSummary {
    // it has no mesh yet, only its geometry
    unmeshed?: boolean;
    problem?: string;
    analysis?: string;
    dim?: number;
    // the directions in which some node moves or turns (ux … rz)
    dofs?: string[];
    nodes?: number;
    elements?: number;
    types?: Record<string, number>;
    box?: [number[], number[]];
    measure?: Measure;
    sets?: Record<string, number>;
    groups?: Record<string, Measure>;
    // the groups of the model, as those of GiD; sets and groups above are its sets of nodes and of elements
    modelGroups?: Record<string, Measure & { nodes: number; lines?: number; faces?: number; dofs?: string[] }>;
    quality?: { min: number; mean: number; poor: number; worst: number[] };
    cases?: string[];
    parameters?: Parameters;
    equations?: number;
    estimate?: { equations: number; solver: string; memoryMB: number; limitMB?: number };
    noEstimate?: string;
    // what came of the data of the model in a new mesh: the groups that it has not and those that are new
    kept?: { missing?: { name: string; paths: string[]; byNumber?: boolean }[]; added?: string[] };
}

export interface FemModelVersion {
    version: number;
    state: FemModelState;
    origin: string;
    sourceName: string;
    sourceBytes: number;
    summary: FemModelSummary;
    problems: FemModelProblem[];
    error: string;
    createdBy: string;
    created: string;
    // (two with the same one have the same mesh)
    meshHash?: string;
    // the version whose mesh it has, and what its author said of it
    base: number;
    note: string;
    // of a draft (version 0): it changes with each change
    revision: string;
    // of a geometry: how it is meshed
    meshing?: Meshing | null;
    // what is done to prepare it: mesh or file, its mesh is made again; geometry, that of another file is read, or that of this one with other options
    task?: "source" | "mesh" | "file" | "geometry" | "data";
    // the job of fem_runner that does it (null: the service pipelines)
    job?: { state: string; startedAt: string | null } | null;
}

// the last calculation of a model
export interface FemModelRunBrief {
    id: string;
    version: number;
    state: string;
    percent: number | null;
    createdAt: string;
    finishedAt: string | null;
}

export interface FemModel {
    id: string;
    name: string;
    title: string;
    madeBy?: string; // "pipeline": a FEM Runner node keeps it, and it is only read here
    createdBy: string;
    created: string;
    updated: string;
    version: FemModelVersion; // the last one
    draft: FemModelVersion | null; // what is not saved
    run: FemModelRunBrief | null;
}

// a calculation of a version of a model (admin_api femModelRuns.ts)
export interface FemModelRun {
    id: string;
    version: number;
    // the values of its parameters; kind parametric: a study with several
    parameters?: Record<string, unknown>;
    kind?: string;
    source?: string;
    nodeName?: string;
    state: string;
    userName: string;
    slide: string;
    fem: string;
    savedToSlide: boolean;
    saveError: string;
    percent: number | null;
    cpuSeconds: number;
    wallSeconds: number;
    peakMemoryMb: number;
    resultBytes: number;
    warnings: string[];
    error: string;
    pinned: boolean;
    results: "kept" | "removed";
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
}

// results of a calculation that a slide shows
export interface ShownRun {
    slide: string; // <slide id> or <slide id>:<frame id>
    fem: string;
    modelId: string;
    model: string;
    version: number;
    lastVersion: number;
    jobId: string;
}

export interface FemModelContent {
    data: Record<string, unknown>;
    // null: a draft that is not drawn yet
    view: ModelView | null;
}

export const isPending = (model: FemModel): boolean => model.version.state === "uploading" || model.version.state === "preparing";
export const isRunning = (state: string | undefined): boolean => state === "queued" || state === "running";
// whether the list has to be asked for again soon
export const isMoving = (model: FemModel): boolean => isPending(model) || model.draft?.state === "preparing" || isRunning(model.run?.state);
// with a drawing and data
export const isPrepared = (state: FemModelState | undefined): boolean => state === "ready" || state === "invalid" || state === "geometry";
export const canBeSeen = (model: FemModel): boolean => isPrepared(model.version.state);

const base = `${PROTOCOL}://${DOMAIN_NAME}/admin_api`;
const request = async <T>(auth: ApiAuth, method: "get" | "post" | "put" | "patch" | "delete", path: string, body?: unknown, config: object = {}): Promise<T> => {
    const options = { ...(axiosAuth(auth.accessToken) as any), ...config };
    const axios = getAxiosInstance(auth.refreshToken, auth.authDispatch);
    const response =
        method === "get" || method === "delete" ? await axios[method](`${base}/${path}`, options) : await axios[method](`${base}/${path}`, body, options);
    return response.data as T;
};

export const listFemModels = async (groupId: Id, digitalTwinId: Id, auth: ApiAuth): Promise<FemModel[]> => {
    const list = await request<unknown>(auth, "get", `fem_models/${groupId}/${digitalTwinId}`);
    // (an admin_api without FEM models answers with the page of the platform)
    if (!Array.isArray(list)) throw new Error("The platform did not answer with its FEM models");
    return list as FemModel[];
};
export const renameFemModel = (groupId: Id, id: string, names: { name: string; title: string }, auth: ApiAuth) =>
    request<FemModel>(auth, "patch", `fem_model/${groupId}/${id}`, names);
export const copyFemModel = (groupId: Id, id: string, names: { name: string; title: string }, auth: ApiAuth) =>
    request<FemModel>(auth, "post", `fem_model_copy/${groupId}/${id}`, names);
export const deleteFemModel = (groupId: Id, id: string, auth: ApiAuth) => request<unknown>(auth, "delete", `fem_model/${groupId}/${id}`);

export const readFemModelInfo = (groupId: Id, id: string, auth: ApiAuth) => request<FemModel>(auth, "get", `fem_model/${groupId}/${id}`);
export const listFemModelVersions = (groupId: Id, id: string, auth: ApiAuth) => request<FemModelVersion[]>(auth, "get", `fem_model_versions/${groupId}/${id}`);

// What an Editor changed. revision is that of the draft it was changed on ("": none): it is refused when it is not the
// one there is any more
export interface DraftChange {
    data: Record<string, unknown>;
    // of a CAD file, with the groups made since: its mesh takes them without being made again
    meshing?: Meshing;
    revision: string;
    base: number;
    check: boolean;
}
export const saveFemModelDraft = (groupId: Id, id: string, change: DraftChange, auth: ApiAuth) =>
    request<FemModel>(auth, "put", `fem_model_draft/${groupId}/${id}`, change);
export const discardFemModelDraft = (groupId: Id, id: string, revision: string, auth: ApiAuth) =>
    request<FemModel>(auth, "delete", `fem_model_draft/${groupId}/${id}?revision=${revision}`);
export const saveFemModelVersion = (groupId: Id, id: string, revision: string, note: string, auth: ApiAuth) =>
    request<FemModel>(auth, "post", `fem_model_version/${groupId}/${id}`, { revision, note });

// Meshes again the geometry of a model, for its draft, whose revision is given ("": there is none), or reads it again without
// a mesh (alone)
export const meshFemModel = (groupId: Id, id: string, meshing: Meshing, revision: string, auth: ApiAuth, alone = false) =>
    request<FemModel>(auth, "post", `fem_model_mesh/${groupId}/${id}`, { meshing, revision, ...(alone ? { geometry: true } : {}) });

const upload = (path: string, file: File, sourceName: string, auth: ApiAuth, onProgress?: (share: number) => void): Promise<FemModel> => {
    const form = new FormData();
    form.append("file", file, sourceName);
    return request<FemModel>(auth, "post", path, form, {
        headers: { Authorization: `Bearer ${auth.accessToken}`, "Content-Type": "multipart/form-data" },
        timeout: 0,
        onUploadProgress: (e: { loaded: number; total?: number }) => onProgress?.(e.total ? e.loaded / e.total : 0),
    });
};

// Another file of a model, for its draft: keep, whose data it has, those of the model now (platform) or those of the file
export const replaceFemModelFile = (
    groupId: Id,
    id: string,
    file: File,
    keep: "platform" | "file",
    revision: string,
    auth: ApiAuth,
    onProgress?: (share: number) => void,
): Promise<FemModel> => {
    const name = fileNameOf(file.name);
    return upload(`fem_model_file/${groupId}/${id}?revision=${revision}&keep=${keep}&name=${encodeURIComponent(name)}`, file, name, auth, onProgress);
};

export const listFemModelRuns = (groupId: Id, id: string, auth: ApiAuth) => request<FemModelRun[]>(auth, "get", `fem_model_runs/${groupId}/${id}`);
export const runFemModel = (groupId: Id, id: string, run: { version?: number; parameters?: Record<string, unknown>; repeat?: string; slide: string; fem?: string; maxSeconds?: number }, auth: ApiAuth) =>
    request<unknown>(auth, "post", `fem_model_run/${groupId}/${id}`, run);
export const showFemModelRun = (groupId: Id, runId: string, where: { slide: string; fem: string }, auth: ApiAuth) =>
    request<unknown>(auth, "post", `fem_model_run_show/${groupId}/${runId}`, where, { timeout: 0 });
export const pinFemModelRun = (groupId: Id, runId: string, pinned: boolean, auth: ApiAuth) =>
    request<unknown>(auth, "patch", `fem_model_run/${groupId}/${runId}`, { pinned });
export const deleteFemModelRun = (groupId: Id, runId: string, auth: ApiAuth) => request<unknown>(auth, "delete", `fem_model_run/${groupId}/${runId}`);
export const listShownRuns = async (groupId: Id, digitalTwinId: Id, auth: ApiAuth): Promise<ShownRun[]> => {
    const list = await request<unknown>(auth, "get", `fem_model_shown/${groupId}/${digitalTwinId}`);
    return Array.isArray(list) ? (list as ShownRun[]) : [];
};

// Makes a model with its file. Without the file there is no model: it is deleted if the upload fails
export const createFemModel = async (
    groupId: Id,
    digitalTwinId: Id,
    names: { name: string; title: string },
    file: File,
    auth: ApiAuth,
    onProgress?: (share: number) => void,
): Promise<FemModel> => {
    const sourceName = fileNameOf(file.name);
    const model = await request<FemModel>(auth, "post", `fem_model/${groupId}/${digitalTwinId}`, { ...names, sourceName });
    try {
        return await upload(`fem_model_source/${groupId}/${model.id}`, file, sourceName, auth, onProgress);
    } catch (error) {
        await deleteFemModel(groupId, model.id, auth).catch(() => undefined);
        throw error;
    }
};

// ------------------------------------------------------------------ files

const plain = (text: string) =>
    text
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^A-Za-z0-9_.-]+/g, "_");

// the name of the file as the bucket keeps it
export const fileNameOf = (name: string): string => {
    const dot = name.lastIndexOf(".");
    const stem = plain(name.slice(0, dot)).replace(/^[.-]+/, "") || "model";
    return `${stem.slice(0, 140)}${name.slice(dot).toLowerCase()}`;
};

// the name of a model made from a file, not one of those taken
export const modelNameOf = (fileName: string, taken: string[]): string => {
    const stem = plain(fileName.replace(/\.[^.]*$/, "")).replace(/\./g, "_").replace(/^[_-]+/, "").slice(0, 36) || "model";
    let name = stem;
    for (let i = 2; taken.includes(name); i++) name = `${stem}_${i}`;
    return name;
};

// the files that a model may come from, for the browser to offer
export const SOURCE_FILES = ".json,.zip,.dat,.xml,.step,.stp,.brep,.xao,.glb";
export const MODEL_NAME = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_SOURCE_BYTES = 256 * 1024 * 1024;

const TREE = "-tree.xml";

// The file to upload of those chosen: a .json, a .zip, a scene (.glb), a CAD file, or the two that the problemtype of GiD writes (<project>.dat and
// <project>-tree.xml), which go in a .zip. The text is what is wrong.
export const sourceOf = async (files: File[]): Promise<File | string> => {
    const tooLarge = "The file is too large: at most 256 MB";
    if (files.length === 1 && (/\.(json|zip)$/i.test(files[0].name) || meshingKind(files[0].name))) return files[0].size > MAX_SOURCE_BYTES ? tooLarge : files[0];
    const tree = files.find((f) => f.name.endsWith(TREE));
    const project = tree?.name.slice(0, -TREE.length);
    const mesh = files.find((f) => f.name === `${project}.dat`);
    if (!tree || !mesh) {
        return files.some((f) => f.name.endsWith(".dat") || f.name.endsWith(TREE))
            ? "Choose the two files of the GiD project together: <project>.dat and <project>-tree.xml"
            : "Choose a .json with a FEM model, the files <project>.dat and <project>-tree.xml of a GiD project, a CAD file (.step, .brep, .xao) or a scene (.glb)";
    }
    const [a, b] = await Promise.all([mesh, tree].map(async (f) => new Uint8Array(await f.arrayBuffer())));
    const packed = await new Promise<Uint8Array>((resolve, reject) =>
        zip({ [mesh.name]: a, [tree.name]: b }, { level: 6 }, (error, data) => (error ? reject(error) : resolve(data))),
    );
    return packed.length > MAX_SOURCE_BYTES ? tooLarge : new File([packed as BlobPart], `${project}.zip`);
};

const readGzip = async (url: string): Promise<Uint8Array> => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`The files of the model could not be read (${response.status})`);
    const packed = new Uint8Array(await response.arrayBuffer());
    // (a proxy may have unpacked it)
    if (packed[0] !== 0x1f || packed[1] !== 0x8b) return packed;
    return new Promise((resolve, reject) => gunzip(packed, (error, data) => (error ? reject(error) : resolve(data))));
};

export const readFemModel = async (groupId: Id, id: string, version: number, auth: ApiAuth): Promise<FemModelContent> => {
    const { urls } = await request<{ urls: { data: string; view?: string } }>(auth, "get", `fem_model_data/${groupId}/${id}/${version}`);
    const [data, view] = await Promise.all([urls.data, urls.view].map(async (url) => (url ? JSON.parse(new TextDecoder().decode(await readGzip(url))) : null)));
    return { data, view };
};

// The text of a model from that of its mesh and that of its data: two JSON objects with different keys, which are not
// parsed (a mesh may have a hundred MB)
export const joinModel = (mesh: Uint8Array, data: Uint8Array): Uint8Array[] => {
    const bare = (part: Uint8Array): Uint8Array => {
        const [first, last] = [part.indexOf(0x7b), part.lastIndexOf(0x7d)];
        return part.subarray(first + 1, last);
    };
    const parts = [bare(mesh), bare(data)].filter((part) => part.some((byte) => byte > 0x20));
    return [strToU8("{"), ...parts.flatMap((part, i) => (i > 0 ? [strToU8(","), part] : [part])), strToU8("}\n")];
};

export const downloadFemModel = async (groupId: Id, id: string, version: number, auth: ApiAuth): Promise<Blob> => {
    const { urls } = await request<{ urls: { mesh: string; data: string } }>(auth, "get", `fem_model_download/${groupId}/${id}/${version}`);
    const [mesh, data] = await Promise.all([readGzip(urls.mesh), readGzip(urls.data)]);
    return new Blob(joinModel(mesh, data) as BlobPart[], { type: "application/json" });
};
