// The FEM jobs of fem_runner from the viewer (docs/fem_runner.md, 9.3): an Editor sends a FEM model written as JSON
// (the format of fem_solver) or a study to calculate on the server, and the Files tab lists the jobs of the digital
// twin that wait or calculate, and cancels them; the FEM runner logs panel (FemRunnerPanel.tsx) shows their log and the
// ended ones (admin_api femJob.controller.ts).
import { AxiosError } from "axios";
import { axiosAuth } from "../../../../tools/tools";
import { getAxiosInstance } from "../../../../tools/axiosIntance";
import { DOMAIN_NAME, PROTOCOL } from "../Utils/constants";
import { ApiAuth } from "./viewerLayoutApi";
import type { SlideRef, TwinRef } from "./viewerDataApi";

export type FemJobKind = "viewer" | "solve" | "parametric" | "reduced" | "flood" | "wind" | "cfd_wind";

// a job as admin_api gives it (IFemJobRow), in the fields shown
export interface FemJob {
    id: string;
    kind: FemJobKind;
    state: string;
    attempt: number;
    source: string;
    userName: string;
    slide: string;
    fem: string;
    cpuSeconds: number;
    wallSeconds: number;
    peakMemoryMb?: number;
    // the memory it has now, and the share done, when it is known
    memoryMb?: number;
    percent?: number | null;
    // the FEM model of the digital twin that it calculates (its tab FEM Models)
    femModelName?: string;
    femModelVersion?: number | null;
    // the name of the FEM Runner node that sent it
    nodeName?: string;
    warnings?: string[];
    // the last line of its log
    log?: string;
    error: string;
    pointsDone: number;
    pointsTotal: number;
    savedToSlide: boolean;
    saveError: string;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
}

export const FEM_JOB_ACTIVE = ["queued", "running"];

// what a JSON file holds: a FEM model (viewer), a study {study, points} (parametric) or {cases} (reduced)
export type FemJobInput = { kind: FemJobKind; body: Record<string, unknown> } | { error: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const readFemJobInput = (text: string): FemJobInput => {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch (error) {
        return { error: `The file is not JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (!isObject(data)) return { error: "The file must hold a JSON object: a FEM model, or a study" };
    if ("points" in data || "study" in data) {
        if (!isObject(data.study) || !Array.isArray(data.points) || data.points.length === 0)
            return { error: "A parametric study needs study (its variables) and points (fem.Points gives them)" };
        return { kind: "parametric", body: { study: data.study, points: data.points } };
    }
    if ("cases" in data) {
        if (!Array.isArray(data.cases) || data.cases.length < 2) return { error: "A reduced model needs cases, two at least" };
        return { kind: "reduced", body: { cases: data.cases } };
    }
    // a model written for fem_solver may come as {model: {...}}
    const model = isObject(data.model) && !("problem" in data) ? data.model : data;
    if (!("problem" in model) && !("mesh" in model) && !("nodes" in model))
        return { error: "It does not look like a FEM model (no problem, mesh or nodes) nor a study" };
    return { kind: "viewer", body: { model } };
};

// the most that admin_api takes of the input of a job
export const MAX_FEM_JOB_INPUT = 256 * 1024 * 1024;

// A .json chosen as a FEM model: the input of a job when it holds a FEM model or a study to calculate (the data that
// the problemtype femgo of GiD writes, <project>.json, or a model of fem_solver); null when it is not one of them: the
// results of fem.ToViewer (they begin with their metadata), or a file too large to be the input of a job
export const femJobInputOfFile = async (file: Blob & { name: string }): Promise<FemJobInput | null> => {
    if (!/\.json$/i.test(file.name) || file.size > MAX_FEM_JOB_INPUT) return null;
    if (/^\s*\{\s*"(metadata|meshResults)"\s*:/.test(await file.slice(0, 4096).text())) return null;
    const text = await file.text();
    const input = readFemJobInput(text);
    // results whose keys come in another order
    return "error" in input && /"meshResults"\s*:/.test(text) ? null : input;
};

const STATE_TEXT: Record<string, string> = {
    queued: "waiting",
    running: "calculating",
    done: "done",
    failed: "failed",
    cancelled: "cancelled",
    timeout: "took too long",
};

export const duration = (seconds: number): string => {
    if (!(seconds > 0)) return "0 s";
    if (seconds < 90) return `${Math.round(seconds)} s`;
    if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
    return `${(seconds / 3600).toFixed(1)} h`;
};

// one line of the list: what it is and how it goes
export const femJobStateText = (state: string): string => STATE_TEXT[state] ?? state;

// what it calculates and where its results go
const KIND_TEXT: Record<string, string> = { viewer: "model", solve: "solve", parametric: "parametric study", reduced: "reduced model", flood: "flood", wind: "wind over the terrain", cfd_wind: "wind around buildings", prepare: "preparation of a FEM model" };
export const femJobKindText = (kind: string): string => KIND_TEXT[kind] ?? kind;
export const femJobTitle = (job: FemJob): string =>
    `${KIND_TEXT[job.kind] ?? job.kind}${job.femModelName ? ` ${job.femModelName} (version ${job.femModelVersion})` : ""}${job.slide ? ` → ${job.slide}${job.fem ? ` / ${job.fem}` : ""}` : ""}`;

export const femJobMemory = (mb: number | undefined): string => (!mb || mb <= 0 ? "—" : mb < 1024 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`);

export const femJobSummary = (job: FemJob): string => {
    const parts = [STATE_TEXT[job.state] ?? job.state];
    if (job.pointsTotal > 0) parts.push(`${job.pointsDone} of ${job.pointsTotal} points`);
    if (job.cpuSeconds > 0) parts.push(`CPU ${duration(job.cpuSeconds)}`);
    if (job.wallSeconds > 0) parts.push(`time ${duration(job.wallSeconds)}`);
    if (job.attempt > 1) parts.push(`attempt ${job.attempt}`);
    return parts.join(" · ");
};

const base = `${PROTOCOL}://${DOMAIN_NAME}/admin_api`;
const axiosOf = ({ refreshToken, authDispatch }: ApiAuth) => getAxiosInstance(refreshToken, authDispatch);

export const femJobError = (error: unknown): string => {
    const e = error as AxiosError<{ message?: string }>;
    return e?.response?.data?.message || (error instanceof Error ? error.message : "Unknown error");
};

// sends a job whose results go to the slide's FEM model (ref.fem; none: the default); throws with admin_api's reason
export const submitFemJob = async (
    ref: SlideRef,
    input: { kind: FemJobKind; body: Record<string, unknown> },
    maxSeconds: number,
    auth: ApiAuth,
): Promise<FemJob> => {
    const body: Record<string, unknown> = { ...input.body, kind: input.kind, digitalTwinId: ref.digitalTwinId, slide: ref.slideId };
    if (ref.fem) body.fem = ref.fem;
    if (maxSeconds > 0) body.maxSeconds = maxSeconds;
    const response = await axiosOf(auth).post(`${base}/fem_job/${ref.groupId}`, body, axiosAuth(auth.accessToken) as any);
    return response.data as FemJob;
};

export const getFemJob = async (groupId: Id, jobId: string, auth: ApiAuth): Promise<FemJob> => {
    const response = await axiosOf(auth).get(`${base}/fem_job/${groupId}/${jobId}`, axiosAuth(auth.accessToken) as any);
    return response.data as FemJob;
};

export const listFemJobs = async (ref: TwinRef, auth: ApiAuth, limit = 20): Promise<FemJob[]> => {
    const response = await axiosOf(auth).get(
        `${base}/fem_jobs/${ref.groupId}?digitalTwinId=${ref.digitalTwinId}&limit=${limit}`,
        axiosAuth(auth.accessToken) as any,
    );
    return response.data as FemJob[];
};

// a job of a group, with the names of its asset and its digital twin
export interface FemTask extends FemJob {
    groupId: Id;
    assetName: string;
    digitalTwinName: string;
}

// the last jobs of a group, of all its digital twins; those that wait or calculate are always among them
export const listFemTasks = async (groupId: Id, auth: ApiAuth, limit = 100): Promise<FemTask[]> => {
    const response = await axiosOf(auth).get(`${base}/fem_jobs/${groupId}?limit=${limit}`, axiosAuth(auth.accessToken) as any);
    return response.data as FemTask[];
};

export const cancelFemJob = async (groupId: Id, jobId: string, auth: ApiAuth): Promise<FemJob> => {
    const response = await axiosOf(auth).post(`${base}/fem_job_cancel/${groupId}/${jobId}`, {}, axiosAuth(auth.accessToken) as any);
    return response.data as FemJob;
};

// cancels all the jobs queued or running of a digital twin (before its viewer data are loaded again); how many
export const cancelFemJobsOfTwin = async (ref: TwinRef, auth: ApiAuth): Promise<number> => {
    const response = await axiosOf(auth).post(`${base}/fem_jobs_cancel/${ref.groupId}/${ref.digitalTwinId}`, {}, axiosAuth(auth.accessToken) as any);
    return Number((response.data as { cancelled?: unknown }).cancelled) || 0;
};

// a part of the log of a job: lines of one of its attempts, from the number `from`
export interface FemJobLogChunk {
    id: number;
    attempt: number;
    from: number;
    lines: string[];
}

// the parts of the log that came after the part `after` (0: all those kept)
export const readFemJobLog = async (groupId: Id, jobId: string, after: number, auth: ApiAuth): Promise<FemJobLogChunk[]> => {
    const response = await axiosOf(auth).get(`${base}/fem_job_log/${groupId}/${jobId}?after=${after}`, axiosAuth(auth.accessToken) as any);
    return response.data as FemJobLogChunk[];
};

// the log as text: the attempts in order, and a mark where one starts again or lines are missing
export const femJobLogText = (chunks: FemJobLogChunk[]): string => {
    const sorted = [...chunks].sort((a, b) => a.attempt - b.attempt || a.from - b.from);
    const lines: string[] = [];
    let attempt = 0;
    let next = 0;
    for (const c of sorted) {
        if (c.attempt !== attempt) {
            if (c.attempt > 1) lines.push(`--- attempt ${c.attempt} ---`);
            attempt = c.attempt;
            next = 0;
        }
        if (c.from > next) lines.push("…");
        lines.push(...c.lines);
        next = c.from + c.lines.length;
    }
    return lines.join("\n");
};
