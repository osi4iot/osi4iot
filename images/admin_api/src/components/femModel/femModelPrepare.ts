// Who prepares a version of a FEM model (docs/modelos_fem.md, 7.4): pipelines, which is always there (flows_manager/fem_model.go),
// or a job "prepare" of fem_runner for the CAD files, which Gmsh meshes, and for the models that need more memory than
// pipelines has. The job leaves in its folder the same files that pipelines would write, and its end puts them in place.
import path from "path";
import { isDeepStrictEqual } from "util";
import type { Id } from "../../types/id";
import natsClient from "../../config/natsConfig";
import { logger } from "../../config/winston";
import { getDigitalTwinByProp } from "../digitalTwin/digitalTwinDAL";
import { readJson } from "../digitalTwin/femResultsAccess";
import { copyObject, copyPrefix, listObjects, removePrefix } from "../digitalTwin/slideModels";
import { getGroupByProp } from "../group/groupDAL";
import { FEM_JOB_END_STATES, getFemJobById, IFemJobRow } from "../femJob/femJobDAL";
import { cancelFemJob, FemJobRefused, femJobFolder, submitFemJob } from "../femJob/femJobService";
import { finishFemJob } from "../femJob/femJobEvents";
import { deleteDraft, getFemModel, getFemModelVersion, IFemModelVersion, IPrepared, isPrepared, savePrepared, setPrepareJob, unheardPreparations, usedMeshes } from "./femModelDAL";
import { isCadFile, meshingKind, readPrepared } from "./femModelRequests";
import { draftFolder, femModelFolder, meshKey, readGzipJson, sourceOfVersion, versionFolder } from "./femModelStore";

export interface IModelTwin {
	orgId: Id;
	groupId: Id;
	id: Id;
}

const PREPARE_SECONDS = 900;

export const isMeshTask = (v: IFemModelVersion): boolean => v.task === "mesh" || v.task === "file" || v.task === "geometry";

// The data of a version, and its drawing if there is one: of a draft whose mesh is being made again, those of before
export const shownFiles = async (twin: IModelTwin, femModelId: Id, v: IFemModelVersion): Promise<{ data: string; view?: string }> => {
	const folder = versionFolder(twin, femModelId, v);
	if (isPrepared(v)) return { data: `${folder}/data.json.gz`, view: `${folder}/view.json.gz` };
	if (!isMeshTask(v)) return { data: `${folder}/data.json.gz` };
	const view = `${folder}/old_view.json.gz`;
	const drawn = (await listObjects(folder)).some((o) => o.key === view);
	return { data: `${folder}/old_data.json.gz`, ...(drawn ? { view } : {}) };
};

// Puts in the folder of a new draft the data and the drawing of the model of now, which its new mesh starts from
export const copyShown = async (twin: IModelTwin, femModelId: Id, from: IFemModelVersion, revision: string): Promise<void> => {
	const to = `${draftFolder(twin, femModelId)}/${revision}`;
	const { data, view } = await shownFiles(twin, femModelId, from);
	await copyObject(data, `${to}/old_data.json.gz`);
	if (view) await copyObject(view, `${to}/old_view.json.gz`);
};

// The file of a draft goes with it when it has one of its own
export const copyOwnSource = async (twin: IModelTwin, femModelId: Id, draft: IFemModelVersion, revision: string): Promise<void> => {
	const folder = draftFolder(twin, femModelId);
	if (draft.sourceVersion === 0) await copyPrefix(`${folder}/${draft.revision}/source`, `${folder}/${revision}/source`);
};

// The files that a preparation reads: the file of the model, and the model of before whose data it keeps, or is checked
export const preparationFiles = (twin: IModelTwin, femModelId: Id, v: IFemModelVersion): { source?: string; mesh?: string; data?: string } => ({
	...(v.task !== "data" ? { source: sourceOfVersion(twin, femModelId, v) } : {}),
	...(v.task !== "source"
		? { mesh: meshKey(twin, femModelId, v.meshHash), data: `${versionFolder(twin, femModelId, v)}/${v.task === "data" ? "" : "old_"}data.json.gz` }
		: {}),
});

// A geometry (a CAD file or a scene) is meshed when an Editor asks for it, once it has its data: until then it is only drawn
export const onlyGeometry = (v: IFemModelVersion): boolean => meshingKind(v.sourceName) !== null && v.task !== "mesh" && v.task !== "data";

const submitPreparation = async (twin: IModelTwin, femModelId: Id, v: IFemModelVersion): Promise<void> => {
	const digitalTwin = await getDigitalTwinByProp("id", twin.id);
	const group = await getGroupByProp("id", twin.groupId);
	const files = preparationFiles(twin, femModelId, v);
	const job = await submitFemJob(
		{
			kind: "prepare",
			femModel: { id: femModelId, version: v.version, files: { ...files, revision: v.revision } },
			prepare: {
				// (the name that fem_runner gives to the file: images/fem_runner/job.go)
				source: files.source ? `source${path.extname(files.source).toLowerCase()}` : undefined,
				meshing: v.meshing ?? undefined,
				keepFile: v.task === "file",
				geometry: onlyGeometry(v),
				origin: v.origin,
			},
			digitalTwinId: twin.id,
			slide: "",
			fem: "",
			maxSeconds: PREPARE_SECONDS,
			source: "frontend",
			nodeUid: "",
			nodeName: "",
			userName: v.createdBy,
			byEditor: true,
		},
		{ orgId: twin.orgId, groupId: twin.groupId, groupUid: group.groupUid, assetId: digitalTwin?.assetId ?? null, cfdEnabled: false }
	);
	// (changed meanwhile: nobody waits for it)
	if (!(await setPrepareJob(femModelId, v.version, v.revision, job.id))) await cancelFemJob(job, finishFemJob);
};

const saveFailed = async (femModelId: Id, version: number, revision: string, error: string): Promise<void> => {
	await savePrepared(femModelId, version, {
		revision,
		state: "failed",
		origin: "",
		meshHash: "",
		summary: {},
		problems: [],
		error: error.slice(0, 4000),
		meshing: null,
		tooLarge: false,
	});
};

// Starts the preparation of a version (0: the draft), which is "preparing". inRunner: pipelines could not
export const startPreparation = async (twin: IModelTwin, femModelId: Id, version: number, inRunner = false): Promise<void> => {
	const v = await getFemModelVersion(femModelId, version);
	if (v?.state !== "preparing") return;
	const cad = isCadFile(v.sourceName) && v.task !== "data";
	if (!cad && !inRunner) {
		await natsClient.jsPublish("femModel", "create", femModelId, { groupId: twin.groupId, version });
		return;
	}
	try {
		await submitPreparation(twin, femModelId, v);
	} catch (error) {
		if (!(error instanceof FemJobRefused)) throw error;
		const why = cad ? "A CAD file is read and meshed by fem_runner" : "The model is too large for the service pipelines: fem_runner has to prepare it";
		await saveFailed(femModelId, version, v.revision, `${why}. ${error.message}`);
	}
};

// Stops the job that prepares a version, when nobody waits for it any more
export const stopPreparation = async (v: IFemModelVersion | null): Promise<void> => {
	if (!v?.jobId || v.state !== "preparing") return;
	const job = await getFemJobById(v.jobId);
	if (job && !FEM_JOB_END_STATES.includes(job.state)) await cancelFemJob(job, finishFemJob);
};

// Removes the meshes that neither a version nor the draft of a model has
export const removeUnusedMeshes = async (twin: IModelTwin, femModelId: Id): Promise<void> => {
	const base = `${femModelFolder(twin, femModelId)}/mesh`;
	const there = new Set((await listObjects(base)).map((o) => o.key.slice(base.length + 1).split("/")[0]));
	const used = await usedMeshes(femModelId);
	for (const hash of there) if (!used.has(hash)) await removePrefix(`${base}/${hash}`);
};

// A draft that is the last version as it was: the same file, mesh, recipe and data, in any order
const changesNothing = async (twin: IModelTwin, femModelId: Id, revision: string, result: IPrepared): Promise<boolean> => {
	const model = await getFemModel(femModelId);
	const { version: last, draft } = model ?? {};
	if (!draft || draft.revision !== revision || draft.base !== last.version || draft.sourceVersion === 0) return false;
	if (result.state !== last.state || result.meshHash !== last.meshHash || !isDeepStrictEqual(result.meshing ?? draft.meshing, last.meshing)) return false;
	const [now, before] = await Promise.all([draft, last].map((v) => readGzipJson(`${versionFolder(twin, femModelId, v)}/data.json.gz`)));
	return isDeepStrictEqual(now, before);
};

// Saves what was prepared, whose files are in their place. A draft that changes nothing goes away: there would be nothing
// to save as a version. false: it is not waited for any more
export const keepPrepared = async (twin: IModelTwin, femModelId: Id, version: number, result: IPrepared): Promise<boolean> => {
	if (version === 0 && result.state !== "failed") {
		const same = await changesNothing(twin, femModelId, result.revision, result).catch((error: Error) => {
			logger.log("warn", `The draft of the FEM model ${femModelId} could not be compared with its version: ${error.message}`);
			return false;
		});
		if (same && (await deleteDraft(femModelId, result.revision))) {
			await removePrefix(`${draftFolder(twin, femModelId)}/${result.revision}`);
			return true;
		}
	}
	return savePrepared(femModelId, version, result);
};

// What a job "prepare" left, put in the version that waits for it, if it still does
export const finishPreparation = async (job: IFemJobRow): Promise<void> => {
	if (!job.femModelId || job.digitalTwinId === null) return;
	const revision = job.modelFiles?.revision ?? "";
	const version = job.femModelVersion;
	const v = await getFemModelVersion(job.femModelId, version);
	const folder = femJobFolder(job.orgId, job.groupId, job.id);
	// (its version does not know yet that it is the one: it is looked at again, finishUnheard)
	if (v?.state === "preparing" && v.revision === revision && v.jobId === "") return;
	if (v?.state === "preparing" && v.revision === revision && v.jobId === job.id) {
		const end: Record<string, string> = {
			cancelled: "The preparation of the model was cancelled",
			timeout: `The preparation of the model took more than ${PREPARE_SECONDS / 60} minutes: give larger sizes`,
		};
		if (job.state !== "done") await saveFailed(job.femModelId, version, revision, end[job.state] ?? (job.error || "The model could not be prepared"));
		else {
			const result = readPrepared({ ...(await readJson<object>(`${folder}/out/result.json`)), revision });
			if (typeof result === "string") await saveFailed(job.femModelId, version, revision, `What fem_runner answered is not valid: ${result}`);
			else {
				const twin = { orgId: job.orgId, groupId: job.groupId, id: job.digitalTwinId };
				if (result.state !== "failed") {
					const to = versionFolder(twin, job.femModelId, { version, revision });
					await copyObject(`${folder}/out/mesh.json.gz`, meshKey(twin, job.femModelId, result.meshHash));
					for (const name of ["data", "view"]) await copyObject(`${folder}/out/${name}.json.gz`, `${to}/${name}.json.gz`);
				}
				await keepPrepared(twin, job.femModelId, version, result);
			}
		}
	}
	await removePrefix(`${folder}/out`);
};

// The jobs that ended without their version being told
export const finishUnheard = async (digitalTwinId: Id): Promise<void> => {
	for (const id of await unheardPreparations(digitalTwinId)) {
		try {
			await finishPreparation(await getFemJobById(id));
		} catch (error) {
			logger.log("warn", `What the FEM job ${id} prepared could not be saved: ${(error as Error).message}`);
			const job = await getFemJobById(id);
			await saveFailed(job.femModelId, job.femModelVersion, job.modelFiles?.revision ?? "", "What was prepared could not be saved");
		}
	}
};
