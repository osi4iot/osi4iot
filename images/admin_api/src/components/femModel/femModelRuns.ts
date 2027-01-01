// The runs of the FEM models of a digital twin (docs/modelos_fem.md, section 6): the jobs of fem_runner that calculate a
// version of one of them. They are rows of platform.fem_job, with their results in the folder of the job. Those of the last
// KEPT_RUNS, of the pinned ones and of those that a slide shows are kept; the others keep only their row.
import type { Id } from "../../types/id";
import pool from "../../config/dbconfig";
import type IDigitalTwin from "../digitalTwin/digitalTwin.interface";
import { getDigitalTwinByProp } from "../digitalTwin/digitalTwinDAL";
import { readManifest } from "../digitalTwin/femResultsAccess";
import type { IFemModelRunOfSlide } from "../digitalTwin/slideFemModel";
import { femModelKeyBase, getSlideModels, removePrefix } from "../digitalTwin/slideModels";
import { getFemJobById, IFemJobRow, IFemModelRef } from "../femJob/femJobDAL";
import { femJobFolder, IAskedModel } from "../femJob/femJobService";
import { getFemModelVersion, IFemModelVersion } from "./femModelDAL";
import { briefValues, IRunParameters, ParameterValues, readParameters } from "./femModelParameters";
import type { IModelTwin } from "./femModelPrepare";
import { meshKey, versionFolder } from "./femModelStore";

export class RunRefused extends Error {
	constructor(message: string, public status: number) {
		super(message);
	}
}

// What a job has of the version of a model that it calculates, with the values of its parameters (RunRefused when it cannot be).
// A list of values of a parameter is a study: the kind is then parametric
export const jobOfVersion = (
	twin: IModelTwin,
	model: { id: Id; name: string },
	version: IFemModelVersion | null,
	kind: "viewer" | "solve",
	parameters: unknown
): { kind: "viewer" | "solve" | "parametric"; femModel: IFemModelRef; parameters: IRunParameters } => {
	if (!version) throw new RunRefused(`The version of the FEM model ${model.name} was not found`, 404);
	if (version.state === "geometry") throw new RunRefused(`The FEM model ${model.name} has no mesh yet: mesh it, in its tab Mesh, and save it`, 409);
	if (version.state !== "ready") throw new RunRefused("A version with errors cannot be calculated", 409);
	const values = readParameters(version.summary.parameters, parameters, kind === "viewer");
	if (typeof values === "string") throw new RunRefused(values, 400);
	return {
		kind: values.study ? "parametric" : kind,
		femModel: {
			id: model.id,
			version: version.version,
			files: { mesh: meshKey(twin, model.id, version.meshHash), data: `${versionFolder(twin, model.id, version)}/data.json.gz` },
		},
		parameters: values,
	};
};

// the same for the model that a FEM Runner node asks for by its name
export const jobOfAskedModel = async (twin: IModelTwin, kind: "viewer" | "solve", asked: IAskedModel) => {
	const found = await pool.query<{ id: Id; last: number | null }>(
		`SELECT m.id, (SELECT max(v.version) FROM platform.fem_model_version v WHERE v.fem_model_id = m.id AND v.version > 0 AND v.state = 'ready') AS last
		FROM platform.fem_model m WHERE m.digital_twin_id = $1 AND m.name = $2`,
		[twin.id, asked.name]
	);
	const model = found.rows[0];
	if (!model) throw new RunRefused(`The digital twin has no FEM model ${asked.name}`, 404);
	if (asked.version === 0 && model.last === null) throw new RunRefused(`The FEM model ${asked.name} has no version with a mesh and without errors`, 409);
	return jobOfVersion(twin, { id: model.id, name: asked.name }, await getFemModelVersion(model.id, asked.version || Number(model.last)), kind, asked.parameters);
};

export const KEPT_RUNS = 10;
const MAX_LISTED = 200;

export interface IFemModelRun {
	id: string;
	version: number;
	parameters: ParameterValues;
	kind: string; // viewer, solve, or parametric: a study with several values
	source: string; // frontend, pipeline…
	nodeName: string;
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
	results: IFemJobRow["results"];
	createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
}

export const listRuns = async (femModelId: Id): Promise<IFemModelRun[]> =>
	(
		await pool.query<IFemModelRun>(
			`SELECT id, fem_model_version AS version, parameters, kind, source, node_name AS "nodeName", state, user_name AS "userName", slide, fem, saved_to_slide AS "savedToSlide",
				save_error AS "saveError", percent, cpu_seconds AS "cpuSeconds", wall_seconds AS "wallSeconds",
				peak_memory_mb AS "peakMemoryMb", result_bytes::float8 AS "resultBytes", warnings, error, pinned, results,
				created_at AS "createdAt", started_at AS "startedAt", finished_at AS "finishedAt"
			FROM platform.fem_job WHERE fem_model_id = $1 AND kind <> 'prepare' AND results <> 'hidden' ORDER BY created_at DESC LIMIT $2`,
			[femModelId, MAX_LISTED]
		)
	).rows.map((run) => ({ ...run, parameters: briefValues(run.parameters) }));

// The last calculation of a model, by its name, that has its results: what a FEM Results node reads (version 0: of whatever
// version)
export const lastRunOfModel = async (digitalTwinId: Id, name: string, version: number): Promise<IFemJobRow | null> => {
	const found = await pool.query<{ id: string }>(
		`SELECT j.id FROM platform.fem_job j JOIN platform.fem_model m ON m.id = j.fem_model_id
		WHERE m.digital_twin_id = $1 AND m.name = $2 AND ($3 = 0 OR j.fem_model_version = $3)
			AND j.kind <> 'prepare' AND j.state = 'done' AND j.results = 'kept'
		ORDER BY j.created_at DESC LIMIT 1`,
		[digitalTwinId, name, version]
	);
	return found.rows[0] ? getFemJobById(found.rows[0].id) : null;
};

export const activeRunsOfModel = async (femModelId: Id): Promise<number> =>
	Number(
		(await pool.query<{ n: string }>("SELECT count(*) AS n FROM platform.fem_job WHERE fem_model_id = $1 AND kind <> 'prepare' AND state IN ('queued', 'running')", [femModelId]))
			.rows[0].n
	);

export const pinRun = async (jobId: string, pinned: boolean): Promise<void> => {
	await pool.query("UPDATE platform.fem_job SET pinned = $2 WHERE id = $1", [jobId, pinned]);
};

// Deletes the results of a run. Its row stays: its CPU counts for the month
export const removeResults = async (job: Pick<IFemJobRow, "id" | "orgId" | "groupId">, as: "removed" | "hidden"): Promise<void> => {
	await pool.query("UPDATE platform.fem_job SET results = $2, pinned = false WHERE id = $1", [job.id, as]);
	await removePrefix(femJobFolder(job.orgId, job.groupId, job.id));
};

// those with results: done and not removed, the last first
const runsWithResults = async (femModelId: Id): Promise<IFemJobRow[]> => {
	const ids = await pool.query<{ id: string }>(
		"SELECT id FROM platform.fem_job WHERE fem_model_id = $1 AND kind <> 'prepare' AND state = 'done' AND results = 'kept' ORDER BY created_at DESC",
		[femModelId]
	);
	return (await Promise.all(ids.rows.map(({ id }) => getFemJobById(id)))).filter((job) => job !== null);
};

// (what is in the slides is a copy of their own: it stays)
export const removeRunsOfModel = async (femModelId: Id): Promise<void> => {
	for (const job of await runsWithResults(femModelId)) await removeResults(job, "removed");
};

export const removeOldResults = async (femModelId: Id): Promise<void> => {
	const old = (await runsWithResults(femModelId)).slice(KEPT_RUNS).filter((job) => !job.pinned);
	if (old.length === 0) return;
	const twin = await getDigitalTwinByProp("id", old[0].digitalTwinId);
	const shown = new Set(twin ? (await shownRuns(twin)).map((s) => s.jobId) : []);
	for (const job of old) if (!shown.has(job.id)) await removeResults(job, "removed");
};

export const runOfJob = async (job: IFemJobRow): Promise<IFemModelRunOfSlide> => {
	const model = await pool.query<{ name: string }>("SELECT name FROM platform.fem_model WHERE id = $1", [job.femModelId]);
	return { modelId: job.femModelId, model: model.rows[0]?.name ?? "", version: job.femModelVersion, jobId: job.id, ...(Object.keys(job.parameters).length > 0 ? { parameters: briefValues(job.parameters) } : {}) };
};

export interface IShownRun extends IFemModelRunOfSlide {
	slide: string; // <slide id> or <slide id>:<frame id>
	fem: string;
	lastVersion: number; // of the model: the results are of an earlier one when it is greater
}

// The runs whose results the slides of a digital twin show, by the manifest of each FEM model of a slide: it goes with its
// files when the slide is moved or duplicated
export const shownRuns = async (digitalTwin: IDigitalTwin): Promise<IShownRun[]> => {
	const inSlides = Object.entries(await getSlideModels(digitalTwin)).flatMap(([slide, info]) => info.femModels.map((m) => ({ slide, fem: m.name })));
	const found = await Promise.all(
		inSlides.map(async ({ slide, fem }) => {
			const manifest = await readManifest(`${femModelKeyBase(digitalTwin, slide, fem)}/femResParquet/manifest.json`);
			return { slide, fem, run: manifest?.run as IFemModelRunOfSlide | undefined };
		})
	);
	const shown = found.filter(({ run }) => typeof run?.modelId === "string" && typeof run.jobId === "string");
	if (shown.length === 0) return [];
	const models = await pool.query<{ id: Id; name: string; last: number }>(
		`SELECT m.id, m.name, max(v.version) AS last FROM platform.fem_model m JOIN platform.fem_model_version v ON v.fem_model_id = m.id
		WHERE m.digital_twin_id = $1 GROUP BY m.id, m.name`,
		[digitalTwin.id]
	);
	// (one of a model that was deleted, or that came from another digital twin, is not of any model here)
	return shown.flatMap(({ slide, fem, run }) => {
		const model = models.rows.find((m) => m.id === run.modelId);
		return model ? [{ slide, fem, modelId: run.modelId, model: model.name, version: run.version, jobId: run.jobId, lastVersion: Number(model.last) }] : [];
	});
};
