// Submitting and cancelling FEM jobs (docs/fem_runner.md, sections 5 and 6.3). admin_api is the only door of the queue:
// it checks the permission and the quota of the month and leaves the input in the bucket; the job waits for its turn in
// platform.fem_job until the dispatcher (femJobDispatcher.ts) publishes it in the stream FEM_JOBS, which fem_runner
// creates (a platform without fem_runner refuses the jobs). The replicas tell what happens in FEM_JOB_EVENTS
// (femJobEvents.ts).
import { type Id, isId } from "../../types/id";
import { createHash, randomBytes } from "crypto";
import { zstdCompressSync } from "zlib";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import process_env from "../../config/api_config";
import natsClient from "../../config/natsConfig";
import s3Client from "../../config/s3Config";
import { DEFAULT_FEM_MODEL, FEM_MODEL_NAME, MODEL_SCOPE } from "../digitalTwin/slideModels";
import type { IRunParameters } from "../femModel/femModelParameters";
import {
	admitFemJob,
	cancelWaitingFemJob,
	endFemJob,
	endLostFemJob,
	FEM_JOB_END_STATES,
	FEM_JOB_KINDS,
	FEM_JOB_SOURCES,
	FemJobKind,
	FemJobSource,
	getFemJobById,
	IFemJobRow,
	IFemModelRef,
	INewFemJob,
	requestFemJobCancel,
	setFemJobWaiting,
} from "./femJobDAL";
import { femJobLost, kickFemDispatcher, NOT_DEPLOYED } from "./femJobDispatcher";

// the names of fem_runner (images/fem_runner/config.go)
export const FEM_JOBS_STREAM = "FEM_JOBS";
export const FEM_RUNNER_CANCEL_SUBJECT = "femrunner.cancel.";

// the most that the input of a job may have, as JSON
export const FEM_JOB_MAX_INPUT_BYTES = 256 * 1024 * 1024;
// the longest a job may ask for (the pool may allow less: 1 h in the shared one by default)
export const FEM_JOB_MAX_SECONDS = 30 * 24 * 3600;

// The folder of a job in the bucket: input.json.zst, and its results under out/
export const femJobFolder = (orgId: Id, groupId: Id, jobId: string): string =>
	`org_data/org_${orgId}/group_${groupId}/femJobs/${jobId}`;

export const newFemJobId = (): string => {
	const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
	return "fj_" + Array.from(randomBytes(24), (b) => alphabet[b % alphabet.length]).join("");
};

// The 16 hexadecimal digits of the version of a slide's FEM model saved from a job (part: a partial set of it)
export const femJobVersion = (jobId: string, part = ""): string =>
	createHash("sha256")
		.update(part ? `${jobId}:${part}` : jobId)
		.digest("hex")
		.slice(0, 16);

// the name of the geo sets of a flood (its _max adds 4) or of a wind: as a geo set's (geoSetValidation.ts GEO_SET_NAME)
export const FLOOD_SET_NAME = /^[A-Za-z0-9_-]{1,36}$/;

// the kinds of job whose results are geo sets of a slide, with the field of their model
export const GEO_JOB_KINDS: Partial<Record<FemJobKind, "flood" | "wind" | "cfd">> = {
	flood: "flood",
	wind: "wind",
	cfd_wind: "cfd",
};
// the methods of a cfd_wind besides the steady one (fem_go_lib, package cfd): les, transient, hours for each direction
export const CFD_METHODS = ["les"];
export const isGeoJob = (kind: FemJobKind): boolean => GEO_JOB_KINDS[kind] !== undefined;

export interface IFemJobRequest {
	kind: FemJobKind;
	model?: Record<string, unknown>; // viewer, solve
	study?: Record<string, unknown>; // parametric, with its points
	points?: unknown[];
	cases?: unknown[]; // reduced
	viewer?: Record<string, unknown>;
	flood?: Record<string, unknown>; // flood: the model of hydro (fem_go_lib)
	wind?: Record<string, unknown>; // wind: the model of the package wind (fem_go_lib)
	cfd?: Record<string, unknown>; // cfd_wind: the model of the package cfd (fem_go_lib): its cases and times
	geo?: Record<string, unknown>; // flood, wind, cfd_wind: the name, grid and start of its geo sets
	digitalTwinId: Id | null;
	slide: string; // "": the results stay in the folder of the job
	fem: string;
	maxSeconds: number; // 0: that of the pool
	source: FemJobSource;
	nodeUid: string;
	nodeName: string;
	userName: string;
	byEditor: boolean;
	// a version of a FEM model of the digital twin, instead of model, with the values of its parameters (femModelRuns.ts)
	femModel?: IFemModelRef;
	parameters?: IRunParameters;
	// the one that a FEM Runner node asks for, by its name (version 0: the last one without errors)
	askedModel?: IAskedModel;
	// model is kept in the tab FEM Models of the digital twin with this name (femModelKept.ts), and the values of its parameters
	keepModel?: string;
	givenParameters?: unknown;
	// prepare: what is done with its files (femgo job, prepare)
	prepare?: Record<string, unknown>;
}

export interface IAskedModel {
	name: string;
	version: number;
	parameters: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// The request of a job, or what is wrong in it. trusted: the pipelines' service account or a platform administrator; the
// pipelines say where the job comes from (source: a Function node, an AI agent) and who asked; without source it is the
// frontend and the user of the request.
export const readFemJobRequest = (body: unknown, trusted: boolean, userName: string): IFemJobRequest | string => {
	if (!isObject(body))
		return "The body must be an object: {kind, model, viewer, digitalTwinId, slide, fem, maxSeconds}";
	const known = [
		"kind",
		"model",
		"study",
		"points",
		"cases",
		"viewer",
		"flood",
		"wind",
		"cfd",
		"geo",
		"femModel",
		"parameters",
		"keepModel",
		"digitalTwinId",
		"slide",
		"fem",
		"maxSeconds",
		"source",
		"nodeUid",
		"nodeName",
		"userName",
		"byEditor",
	];
	const unknown = Object.keys(body).filter((k) => !known.includes(k));
	if (unknown.length > 0) return `Unknown fields: ${unknown.join(", ")}`;
	const kind = body.kind as FemJobKind;
	// (a FEM model of a digital twin is prepared only through its routes: femModelPrepare.ts)
	const kinds: readonly string[] = FEM_JOB_KINDS.filter((k) => k !== "prepare");
	if (!kinds.includes(kind)) return `kind must be one of ${kinds.join(", ")}`;
	const study = kind === "parametric" || kind === "reduced";
	let askedModel: IAskedModel | undefined;
	if (body.femModel !== undefined) {
		const asked = body.femModel;
		if (kind !== "viewer" && kind !== "solve") return "femModel is for the kinds viewer and solve (a list of values of a parameter makes a study)";
		if (!isObject(asked) || typeof asked.name !== "string" || !FEM_MODEL_NAME.test(asked.name)) return "femModel must be { name, version }: a FEM model of the digital twin";
		const { version = 0 } = asked;
		if (!Number.isSafeInteger(version) || (version as number) < 0) return "femModel.version must be a version of the model, or 0: the last one without errors";
		if (body.model !== undefined) return "A job has either model or femModel";
		if (body.digitalTwinId === undefined || body.digitalTwinId === null) return "femModel needs the digitalTwinId of its digital twin";
		askedModel = { name: asked.name, version: version as number, parameters: body.parameters };
	} else if (body.parameters !== undefined && !(isObject(body.model) && (kind === "viewer" || kind === "solve"))) {
		return "parameters are those of a femModel, or of the model of a job viewer or solve";
	}
	if (body.keepModel !== undefined) {
		if (typeof body.keepModel !== "string" || !FEM_MODEL_NAME.test(body.keepModel)) return "keepModel is the name of a FEM model: letters, digits, _ and -, at most 40";
		if (!isObject(body.model) || (kind !== "viewer" && kind !== "solve")) return "keepModel keeps the model of a job viewer or solve";
		if (body.digitalTwinId === undefined || body.digitalTwinId === null) return "keepModel needs the digitalTwinId of its digital twin";
	}
	if (kind === "flood") {
		if (!isObject(body.flood) || !isObject(body.geo))
			return "A flood needs flood (its model: the grid, elevation, roughness, inflows, rain, edges and times) and geo (the name, grid and start of its geo sets)";
		if (["model", "study", "points", "cases", "viewer", "fem"].some((k) => body[k] !== undefined))
			return "A flood has only flood and geo: its results are geo sets, not a FEM model";
		if (typeof body.geo.name !== "string" || !FLOOD_SET_NAME.test(body.geo.name))
			return "geo.name is the name of the geo sets of the flood: letters, digits, _ and -, at most 36";
		if (body.wind !== undefined || body.cfd !== undefined) return "wind and cfd are for the kinds wind and cfd_wind";
	} else if (kind === "cfd_wind") {
		if (!isObject(body.cfd) || !isObject(body.cfd.cases) || !isObject(body.geo))
			return "A wind around buildings needs cfd (its cases: the buildings, the grid, the directions and heights; and the winds of its times) and geo (the name, grid and start of its geo set)";
		if (["model", "study", "points", "cases", "viewer", "fem", "flood", "wind"].some((k) => body[k] !== undefined))
			return "A wind around buildings has only cfd and geo: its results are a geo set, not a FEM model";
		if (body.cfd.cases.method !== undefined && !CFD_METHODS.includes(body.cfd.cases.method as string))
			return `cfd.cases.method is the method of the wind around buildings: none (steady) or ${CFD_METHODS.join(", ")} (transient)`;
		if (typeof body.geo.name !== "string" || !FLOOD_SET_NAME.test(body.geo.name))
			return "geo.name is the name of the geo set of the wind: letters, digits, _ and -, at most 36";
	} else if (kind === "wind") {
		if (!isObject(body.wind) || !isObject(body.geo))
			return "A wind needs wind (its model: the grid, elevation, roughness, layers, heights and the winds of its times) and geo (the name, grid and start of its geo set)";
		if (["model", "study", "points", "cases", "viewer", "fem", "flood", "cfd"].some((k) => body[k] !== undefined))
			return "A wind has only wind and geo: its results are a geo set, not a FEM model";
		if (typeof body.geo.name !== "string" || !FLOOD_SET_NAME.test(body.geo.name))
			return "geo.name is the name of the geo set of the wind: letters, digits, _ and -, at most 36";
	} else if (body.flood !== undefined || body.wind !== undefined || body.cfd !== undefined || body.geo !== undefined) {
		return "flood, wind, cfd and geo are for the kinds flood, wind and cfd_wind";
	} else if (study) {
		if (body.model !== undefined) return `A job ${kind} has no model: each of its points has its own`;
		if (kind === "parametric" && (!isObject(body.study) || !Array.isArray(body.points) || body.points.length === 0))
			return "A parametric model needs study (its variables and families) and points ([{parameters, model, label}], fem.Points gives them)";
		if (kind === "reduced" && (!Array.isArray(body.cases) || body.cases.length < 2))
			return "A reduced model needs cases ([{parameters, model, label}], two at least)";
		if (kind === "parametric" && body.cases !== undefined) return "cases are for a reduced model";
		if (kind === "reduced" && (body.study !== undefined || body.points !== undefined))
			return "study and points are for a parametric model";
	} else {
		if (!isObject(body.model) && !askedModel) return "model must be a FEM model (an object, as fem.Solve takes it)";
		if (["study", "points", "cases"].some((k) => body[k] !== undefined))
			return "study, points and cases are for the kinds parametric and reduced";
	}
	if (body.viewer !== undefined && (!isObject(body.viewer) || kind === "solve")) {
		return "viewer is the options of the export to the viewer (an object), not for the kind solve";
	}
	let digitalTwinId: Id | null = null;
	if (body.digitalTwinId !== undefined && body.digitalTwinId !== null) {
		if (!isId(body.digitalTwinId)) return "digitalTwinId must be the id of a digital twin";
		digitalTwinId = body.digitalTwinId;
	}
	let slide = "";
	if (body.slide !== undefined) {
		if (typeof body.slide !== "string" || !MODEL_SCOPE.test(body.slide))
			return "slide must be the id of a slide, or <slide id>:<frame id>";
		if (digitalTwinId === null) return "slide needs the digitalTwinId of its digital twin";
		if (kind === "solve") return "The results of the kind solve do not go to a slide: they are numbers";
		if (isGeoJob(kind) && body.slide.includes(":"))
			return `The geo sets of a ${kind} go to a slide, not to a frame`;
		slide = body.slide;
	}
	let fem = "";
	if (body.fem !== undefined) {
		if (typeof body.fem !== "string" || !FEM_MODEL_NAME.test(body.fem))
			return "fem is the name of the FEM model of the slide: letters, digits, _ and -, at most 40";
		if (!slide) return "fem is the FEM model of the slide: it needs slide";
		fem = body.fem;
	}
	// the results of a flood or a wind are geo sets of the slide, not a FEM model
	if (slide && !fem && !isGeoJob(kind)) fem = DEFAULT_FEM_MODEL;
	let maxSeconds = 0;
	if (body.maxSeconds !== undefined) {
		if (
			!Number.isSafeInteger(body.maxSeconds) ||
			(body.maxSeconds as number) <= 0 ||
			(body.maxSeconds as number) > FEM_JOB_MAX_SECONDS
		) {
			return `maxSeconds must be a whole number of seconds, from 1 to ${FEM_JOB_MAX_SECONDS}`;
		}
		maxSeconds = body.maxSeconds as number;
	}
	let source: FemJobSource = "frontend";
	let nodeUid = "";
	let nodeName = "";
	let byEditor = true;
	// the pipelines always say the source: a platform administrator in the frontend, who is also trusted, does not, and
	// sends as an Editor
	if (trusted && body.source !== undefined) {
		source = body.source === undefined ? "pipeline" : (body.source as FemJobSource);
		if (!FEM_JOB_SOURCES.includes(source)) return `source must be one of ${FEM_JOB_SOURCES.join(", ")}`;
		if (body.nodeUid !== undefined && (typeof body.nodeUid !== "string" || body.nodeUid.length > 40))
			return "nodeUid";
		nodeUid = (body.nodeUid as string) ?? "";
		// only shown (the page Tasks): a long name is cut, not refused
		nodeName = typeof body.nodeName === "string" ? body.nodeName.slice(0, 190) : "";
		if (body.userName !== undefined && (typeof body.userName !== "string" || body.userName.length > 190))
			return "userName";
		userName = (body.userName as string) ?? "";
		// an AI agent saves for an Editor who asked in the chat (pipelines checks it); a Function node only where the
		// panel takes the models of the pipeline
		byEditor = body.byEditor === true || source === "agent";
	} else if (["source", "nodeUid", "nodeName", "userName", "byEditor"].some((k) => body[k] !== undefined)) {
		return "source, nodeUid, nodeName, userName and byEditor are given by the pipelines";
	}
	return {
		kind,
		model: body.model as Record<string, unknown> | undefined,
		study: body.study as Record<string, unknown> | undefined,
		points: body.points as unknown[] | undefined,
		cases: body.cases as unknown[] | undefined,
		viewer: body.viewer as Record<string, unknown> | undefined,
		flood: body.flood as Record<string, unknown> | undefined,
		wind: body.wind as Record<string, unknown> | undefined,
		cfd: body.cfd as Record<string, unknown> | undefined,
		geo: body.geo as Record<string, unknown> | undefined,
		digitalTwinId,
		slide,
		fem,
		maxSeconds,
		source,
		nodeUid,
		nodeName,
		userName,
		byEditor,
		askedModel,
		keepModel: body.keepModel as string | undefined,
		givenParameters: askedModel ? undefined : body.parameters,
	};
};

export class FemJobRefused extends Error {
	constructor(message: string, public status: number) {
		super(message);
	}
}

// The folder of the cases of CFD of a digital twin (or of a group, for a job without one), which the replicas
// keep by the key of their buildings and grid: removed with the digital twin
export const cfdCacheFolder = (orgId: Id, groupId: Id, digitalTwinId: Id | null): string =>
	digitalTwinId === null
		? `org_data/org_${orgId}/group_${groupId}/cfd_cache/`
		: `org_data/org_${orgId}/group_${groupId}/digitalTwin_${digitalTwinId}/cfd_cache/`;

// The message of a job in FEM_JOBS (images/fem_runner/job.go, JobMessage)
export const femJobMessage = (job: IFemJobRow, groupUid: string, folder: string): Record<string, unknown> => ({
	jobId: job.id,
	kind: job.kind,
	groupUid,
	...(job.digitalTwinId ? { digitalTwinId: job.digitalTwinId } : {}),
	input: `${folder}/input.json.zst`,
	output: `${folder}/out/`,
	limits: { maxSeconds: job.maxSeconds },
	model: job.modelFiles?.mesh ? { mesh: job.modelFiles.mesh, data: job.modelFiles.data } : undefined,
	source: job.modelFiles?.source,
	method: job.method || undefined, // les: the replicas give it longer
	submittedAt: new Date(job.createdAt).toISOString(),
	cache: job.kind === "cfd_wind" ? cfdCacheFolder(job.orgId, job.groupId, job.digitalTwinId) : undefined,
});

// Whether fem_runner is deployed (its stream FEM_JOBS), looked at most once every 30 s
let deployedAt = 0;
const femRunnerDeployed = async (): Promise<boolean> => {
	if (Date.now() - deployedAt < 30_000) return true;
	try {
		await natsClient.getJetStreamManager().streams.info(FEM_JOBS_STREAM);
		deployedAt = Date.now();
		return true;
	} catch (error) {
		const reason = (error as Error).message ?? String(error);
		if (/stream not found/i.test(reason)) return false;
		throw error;
	}
};

export const NO_CFD =
	"The calculation of the wind around buildings (OpenFOAM) is not enabled in this group: an administrator of its organization enables it in the settings of the group (Wind around buildings)";

export interface IFemJobTarget {
	orgId: Id;
	groupId: Id;
	groupUid: string;
	assetId: Id | null;
	cfdEnabled: boolean; // its group may send jobs cfd_wind
}

// Submits a job: its id, or FemJobRefused.
export const submitFemJob = async (request: IFemJobRequest, target: IFemJobTarget): Promise<IFemJobRow> => {
	// a parametric model shown in a slide shows the points done so far while it calculates (femgo job: partials)
	const input = Buffer.from(
		JSON.stringify({
			kind: request.kind,
			model: request.model,
			// the names that fem_runner gives to its files (images/fem_runner/job.go)
			modelFiles: request.femModel?.files.mesh ? { mesh: "mesh.json.gz", data: "data.json.gz" } : undefined,
			parameters: request.parameters && Object.keys(request.parameters.fixed).length > 0 ? request.parameters.fixed : undefined,
			study: request.parameters?.study ?? request.study,
			points: request.points,
			cases: request.cases,
			viewer: request.viewer,
			flood: request.flood,
			wind: request.wind,
			cfd: request.cfd,
			geo: request.geo,
			prepare: request.prepare,
			partials: request.kind === "parametric" && request.slide !== "" ? true : undefined,
		})
	);
	if (input.length > FEM_JOB_MAX_INPUT_BYTES) {
		throw new FemJobRefused(
			`The input of the job has ${(input.length / 1048576).toFixed(0)} MB: at most ${
				FEM_JOB_MAX_INPUT_BYTES / 1048576
			} MB`,
			413
		);
	}
	const job: INewFemJob = {
		id: newFemJobId(),
		orgId: target.orgId,
		groupId: target.groupId,
		digitalTwinId: request.digitalTwinId,
		assetId: target.assetId,
		kind: request.kind,
		source: request.source,
		nodeUid: request.nodeUid,
		nodeName: request.nodeName,
		userName: request.userName,
		slide: request.slide,
		fem: request.fem,
		byEditor: request.byEditor,
		maxSeconds: request.maxSeconds,
		method: ((request.cfd?.cases as Record<string, unknown> | undefined)?.method as string) ?? "",
		femModel: request.femModel,
		parameters: request.parameters?.values,
	};
	if (request.kind === "cfd_wind" && !target.cfdEnabled) throw new FemJobRefused(NO_CFD, 403);
	if (!(await femRunnerDeployed())) throw new FemJobRefused(NOT_DEPLOYED, 503);
	const admission = await admitFemJob(job);
	if ("refused" in admission) throw new FemJobRefused(admission.refused, 429);
	const folder = femJobFolder(job.orgId, job.groupId, job.id);
	try {
		await s3Client.send(
			new PutObjectCommand({
				Bucket: process_env.S3_BUCKET_NAME,
				Key: `${folder}/input.json.zst`,
				Body: zstdCompressSync(input),
				ContentType: "application/zstd",
			})
		);
	} catch (error) {
		await endFemJob(job.id, "failed", "The input of the job could not be saved in the bucket");
		throw error;
	}
	await setFemJobWaiting(job.id);
	kickFemDispatcher();
	return await getFemJobById(job.id);
};

// Cancels a job: one waiting for its turn or queued leaves at once; one running is stopped by its replica, which tells it.
export const cancelFemJob = async (job: IFemJobRow, onEnd: (job: IFemJobRow) => Promise<void>): Promise<IFemJobRow> => {
	await requestFemJobCancel(job.id);
	if (job.state === "queued" && job.dispatch !== "sent" && (await cancelWaitingFemJob(job.id))) {
		const ended = await getFemJobById(job.id);
		if (ended) await onEnd(ended);
		return ended;
	}
	natsClient.publish(FEM_RUNNER_CANCEL_SUBJECT + job.id, "");
	job = (await getFemJobById(job.id)) ?? job;
	if (job.state === "queued" && job.streamSeq !== null) {
		let removed = false;
		try {
			removed = await natsClient
				.getJetStreamManager()
				.streams.deleteMessage(FEM_JOBS_STREAM, job.streamSeq, false);
		} catch {
			// a replica took it meanwhile: it stops it
		}
		if (removed && (await endFemJob(job.id, "cancelled", ""))) {
			const ended = await getFemJobById(job.id);
			if (ended) await onEnd(ended);
		}
	}
	// A job that no replica has and that is not in the queue any more is lost (its end was not heard: admin_api was
	// down, or could not apply its events): nothing would ever end it, and it would hold its place in the limits.
	job = (await getFemJobById(job.id)) ?? job;
	if (
		!FEM_JOB_END_STATES.includes(job.state) &&
		job.dispatch === "sent" &&
		(await femJobLost(job.id, job.streamSeq))
	) {
		if (await endLostFemJob(job.id, "cancelled", "Cancelled: no replica of fem_runner was calculating it")) {
			const ended = await getFemJobById(job.id);
			if (ended) await onEnd(ended);
		}
	}
	return await getFemJobById(job.id);
};
