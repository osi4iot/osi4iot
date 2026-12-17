// The FEM jobs of fem_runner from the viewer (docs/fem_runner.md, 9.3): an Editor sends a FEM model written as JSON
// (the format of fem_solver) or a study to calculate on the server, and the Files tab lists the jobs of the digital
// twin, with their state, progress and CPU, and cancels them (admin_api femJob.controller.ts).
import { AxiosError } from "axios";
import { axiosAuth } from "../../../../tools/tools";
import { getAxiosInstance } from "../../../../tools/axiosIntance";
import { DOMAIN_NAME, PROTOCOL } from "../Utils/constants";
import { ApiAuth } from "./viewerLayoutApi";
import type { SlideRef, TwinRef } from "./viewerDataApi";

export type FemJobKind = "viewer" | "solve" | "parametric" | "reduced";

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

const STATE_TEXT: Record<string, string> = {
    queued: "waiting",
    running: "calculating",
    done: "done",
    failed: "failed",
    cancelled: "cancelled",
    timeout: "took too long",
};

const duration = (seconds: number): string => {
    if (!(seconds > 0)) return "0 s";
    if (seconds < 90) return `${Math.round(seconds)} s`;
    if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
    return `${(seconds / 3600).toFixed(1)} h`;
};

// one line of the list: what it is and how it goes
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

export const listFemJobs = async (ref: TwinRef, auth: ApiAuth, limit = 20): Promise<FemJob[]> => {
    const response = await axiosOf(auth).get(
        `${base}/fem_jobs/${ref.groupId}?digitalTwinId=${ref.digitalTwinId}&limit=${limit}`,
        axiosAuth(auth.accessToken) as any,
    );
    return response.data as FemJob[];
};

export const cancelFemJob = async (groupId: number, jobId: string, auth: ApiAuth): Promise<FemJob> => {
    const response = await axiosOf(auth).post(`${base}/fem_job_cancel/${groupId}/${jobId}`, {}, axiosAuth(auth.accessToken) as any);
    return response.data as FemJob;
};
