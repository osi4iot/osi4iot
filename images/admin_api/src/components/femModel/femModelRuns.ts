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
import { getFemJobById, IFemJobRow } from "../femJob/femJobDAL";
import { femJobFolder } from "../femJob/femJobService";

export const KEPT_RUNS = 10;
const MAX_LISTED = 200;

export interface IFemModelRun {
	id: string;
	version: number;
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
			`SELECT id, fem_model_version AS version, state, user_name AS "userName", slide, fem, saved_to_slide AS "savedToSlide",
				save_error AS "saveError", percent, cpu_seconds AS "cpuSeconds", wall_seconds AS "wallSeconds",
				peak_memory_mb AS "peakMemoryMb", result_bytes::float8 AS "resultBytes", warnings, error, pinned, results,
				created_at AS "createdAt", started_at AS "startedAt", finished_at AS "finishedAt"
			FROM platform.fem_job WHERE fem_model_id = $1 AND kind <> 'prepare' AND results <> 'hidden' ORDER BY created_at DESC LIMIT $2`,
			[femModelId, MAX_LISTED]
		)
	).rows;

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
	return { modelId: job.femModelId, model: model.rows[0]?.name ?? "", version: job.femModelVersion, jobId: job.id };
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
