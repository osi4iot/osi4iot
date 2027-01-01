// The FEM models of a digital twin (docs/modelos_fem.md): platform.fem_model and platform.fem_model_version. A version does
// not change: its file is read once by pipelines (flows_manager/fem_model.go), which leaves in the bucket its mesh, its data
// and its drawing, and here its summary and what is wrong with it.
// Version 0 is the draft: what an Editor changes and has not saved, prepared as the others each time it changes.
import type { Id } from "../../types/id";
import pool from "../../config/dbconfig";

export const FEM_MODEL_NAME = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_FEM_MODELS_OF_TWIN = 50;
export const MAX_SOURCE_BYTES = 256 * 1024 * 1024;
// how many times pipelines may start with a file: one that ends its process is not tried for ever
export const MAX_ATTEMPTS = 3;
// after this without an answer, a preparation was lost (pipelines leaves it before: prepareFemModelTimeout)
const LOST = "interval '10 minutes'";

export const MAX_FEM_MODEL_VERSIONS = 500;
// the text of the data that can be edited here: those of a larger one are changed in its program
export const MAX_DRAFT_BYTES = 8 * 1024 * 1024;

// What a preparation does: reads the file of a new model (source: of a CAD file or a scene, its geometry, without a mesh); reads or meshes it again for a model that has data,
// and keeps them (mesh) or takes those of the file (file); reads the geometry of another file, or that of the same one with other options (geometry); or checks and draws the data that an Editor changed (data)
export type PrepareTask = "source" | "mesh" | "file" | "geometry" | "data";

// geometry: a CAD file or a scene without a mesh yet, on which its data are given
export type FemModelState = "draft" | "uploading" | "preparing" | "ready" | "invalid" | "geometry" | "failed";
// those with files: a mesh (that of a geometry, only to draw it), data and a drawing
const SEEN_STATES: FemModelState[] = ["ready", "invalid", "geometry"];
export const isPrepared = (v: { state: FemModelState }): boolean => SEEN_STATES.includes(v.state);

export interface IFemModelProblem {
	level: "error" | "warning";
	path?: string;
	message: string;
}

export interface IFemModelVersion {
	version: number;
	state: FemModelState;
	origin: string;
	sourceName: string;
	sourceBytes: number;
	// the version whose folder has the file (0: a draft with another file, its own)
	sourceVersion: number;
	// how a geometry is meshed (femmodel.Meshing of fem_go_lib); null: it is not one
	meshing: Record<string, unknown> | null;
	task: PrepareTask;
	// the job of fem_runner that prepares it, "" when pipelines does
	jobId: string;
	job: { state: string; startedAt: string | null } | null;
	meshHash: string;
	summary: Record<string, unknown>;
	problems: IFemModelProblem[];
	error: string;
	base: number;
	revision: string;
	note: string;
	createdBy: string;
	created: string;
}

// the last time that it was calculated
export interface IFemModelRunBrief {
	id: string;
	version: number;
	state: string;
	percent: number | null;
	createdAt: string;
	finishedAt: string | null;
}

export interface IFemModel {
	id: Id;
	digitalTwinId: Id;
	name: string;
	title: string;
	madeBy: string; // "pipeline": a FEM Runner node keeps it (femModelKept.ts), and it is only read here
	createdBy: string;
	created: string;
	updated: string;
	// the last one
	version: IFemModelVersion;
	// what is not saved yet (null: nothing)
	draft: IFemModelVersion | null;
	run: IFemModelRunBrief | null;
}

const VERSION_JSON = `json_build_object('version', v.version, 'state', v.state, 'origin', v.origin, 'sourceName', v.source_name,
	'sourceBytes', v.source_bytes, 'sourceVersion', v.source_version, 'base', v.base, 'revision', v.revision, 'note', v.note, 'meshHash', v.mesh_hash, 'summary', v.summary, 'problems', v.problems, 'error', v.error,
	'meshing', v.meshing, 'task', v.task, 'jobId', v.job_id, 'createdBy', v.created_by, 'created', v.created,
	'job', (SELECT json_build_object('state', j.state, 'startedAt', j.started_at) FROM platform.fem_job j WHERE j.id = v.job_id))`;

const MODELS = `SELECT m.id, m.digital_twin_id AS "digitalTwinId", m.name, m.title, m.made_by AS "madeBy", m.created_by AS "createdBy", m.created, m.updated,
	${VERSION_JSON} AS version,
	(SELECT ${VERSION_JSON} FROM platform.fem_model_version v WHERE v.fem_model_id = m.id AND v.version = 0) AS draft,
	(SELECT json_build_object('id', j.id, 'version', j.fem_model_version, 'state', j.state, 'percent', j.percent, 'createdAt', j.created_at,
		'finishedAt', j.finished_at) FROM platform.fem_job j WHERE j.fem_model_id = m.id AND j.kind <> 'prepare' AND j.results <> 'hidden' ORDER BY j.created_at DESC LIMIT 1) AS run
	FROM platform.fem_model m
	JOIN LATERAL (SELECT * FROM platform.fem_model_version WHERE fem_model_id = m.id AND version > 0 ORDER BY version DESC LIMIT 1) v ON true`;

// (from the write pool: the list is asked for right after each change)
export const listFemModels = async (digitalTwinId: Id): Promise<IFemModel[]> =>
	(await pool.query<IFemModel>(`${MODELS} WHERE m.digital_twin_id = $1 ORDER BY lower(m.name)`, [digitalTwinId])).rows;

export const getFemModel = async (id: Id): Promise<IFemModel | null> =>
	(await pool.query<IFemModel>(`${MODELS} WHERE m.id = $1`, [id])).rows[0] ?? null;

export const getFemModelVersion = async (id: Id, version: number): Promise<IFemModelVersion | null> =>
	(
		await pool.query<{ version: IFemModelVersion }>(
			`SELECT ${VERSION_JSON} AS version FROM platform.fem_model_version v WHERE v.fem_model_id = $1 AND v.version = $2`,
			[id, version]
		)
	).rows[0]?.version ?? null;

export const listFemModelVersions = async (id: Id): Promise<IFemModelVersion[]> =>
	(
		await pool.query<{ version: IFemModelVersion }>(
			`SELECT ${VERSION_JSON} AS version FROM platform.fem_model_version v WHERE v.fem_model_id = $1 AND v.version > 0 ORDER BY v.version DESC`,
			[id]
		)
	).rows.map((row) => row.version);

// The draft of a model, over the mesh of its version base (that of the draft there is, when it is of the same base: it may
// have been meshed again; with the same mesh, the file and the recipe are those of the version, also after a mesh that failed):
// false when somebody changed it meanwhile (it no longer has the revision expected, "" for none).
// check: it is prepared. meshing: the groups of a geometry that were named since (null: those of its mesh)
export const saveDraft = async (
	id: Id,
	draft: { base: number; expected: string; revision: string; check: boolean; login: string; meshing: Record<string, unknown> | null }
): Promise<boolean> =>
	(
		await pool.query(
			`INSERT INTO platform.fem_model_version AS d (fem_model_id, version, state, origin, source_name, source_bytes, source_version,
				mesh_hash, meshing, task, base, revision, created_by, summary)
			SELECT fem_model_id, 0, $5, origin, source_name, source_bytes, source_version, mesh_hash, COALESCE($7::jsonb, meshing), 'data', $2, $4, $6, summary
				FROM platform.fem_model_version v WHERE fem_model_id = $1 AND mesh_hash <> '' AND (version = $2 OR version = 0 AND base = $2
					AND mesh_hash <> (SELECT b.mesh_hash FROM platform.fem_model_version b WHERE b.fem_model_id = $1 AND b.version = $2))
					AND ($3 = '' OR EXISTS (SELECT 1 FROM platform.fem_model_version WHERE fem_model_id = $1 AND version = 0))
				ORDER BY version LIMIT 1
			ON CONFLICT (fem_model_id, version) DO UPDATE SET state = EXCLUDED.state, origin = EXCLUDED.origin, source_name = EXCLUDED.source_name,
				source_bytes = EXCLUDED.source_bytes, source_version = EXCLUDED.source_version, mesh_hash = EXCLUDED.mesh_hash, base = EXCLUDED.base,
				meshing = EXCLUDED.meshing, task = EXCLUDED.task, job_id = '',
				revision = EXCLUDED.revision, created_by = EXCLUDED.created_by, attempts = 0, attempted = NULL, error = '', updated = now()
				WHERE d.revision = $3`,
			[id, draft.base, draft.expected, draft.revision, draft.check ? "preparing" : "draft", draft.login, draft.meshing ? JSON.stringify(draft.meshing) : null]
		)
	).rowCount > 0;

export interface IMeshDraft {
	expected: string;
	revision: string;
	login: string;
	task: PrepareTask;
	meshing: Record<string, unknown> | null;
	// another file, with its own folder; null: that of the version or the draft
	source: { name: string; bytes: number } | null;
}

// A draft whose mesh is made again, from the file of the draft there is or of the last version, or from another one: false
// when somebody changed it meanwhile. It has the mesh and the data of now until it is prepared
export const saveMeshDraft = async (id: Id, d: IMeshDraft): Promise<boolean> =>
	(
		await pool.query(
			`INSERT INTO platform.fem_model_version AS d (fem_model_id, version, state, origin, source_name, source_bytes, source_version,
				mesh_hash, meshing, task, base, revision, created_by, summary)
			SELECT fem_model_id, 0, 'preparing', origin, COALESCE($6::text, source_name), COALESCE($7::bigint, source_bytes), CASE WHEN $6::text IS NULL THEN source_version ELSE 0 END,
				mesh_hash, $5, $8, CASE WHEN version = 0 THEN base ELSE version END, $3, $4, summary
				FROM platform.fem_model_version WHERE fem_model_id = $1 AND mesh_hash <> ''
					AND ($2 = '' OR EXISTS (SELECT 1 FROM platform.fem_model_version WHERE fem_model_id = $1 AND version = 0))
				ORDER BY version = 0 DESC, version DESC LIMIT 1
			ON CONFLICT (fem_model_id, version) DO UPDATE SET state = EXCLUDED.state, source_name = EXCLUDED.source_name,
				source_bytes = EXCLUDED.source_bytes, source_version = EXCLUDED.source_version, meshing = EXCLUDED.meshing, task = EXCLUDED.task, job_id = '',
				revision = EXCLUDED.revision, created_by = EXCLUDED.created_by, attempts = 0, attempted = NULL, error = '', updated = now()
				WHERE d.revision = $2`,
			[id, d.expected, d.revision, d.login, d.meshing ? JSON.stringify(d.meshing) : null, d.source?.name ?? null, d.source?.bytes ?? null, d.task]
		)
	).rowCount > 0;

// The first version of a model, that could not be prepared, is tried again
export const retrySource = async (id: Id, meshing: Record<string, unknown>): Promise<boolean> =>
	(
		await pool.query(
			`UPDATE platform.fem_model_version SET state = 'preparing', task = 'source', meshing = $2, job_id = '', attempts = 0, attempted = NULL, error = '', updated = now()
			WHERE fem_model_id = $1 AND version = 1 AND state = 'failed' AND NOT EXISTS (SELECT 1 FROM platform.fem_model_version WHERE fem_model_id = $1 AND version > 1)`,
			[id, JSON.stringify(meshing)]
		)
	).rowCount > 0;

// The meshes that the versions of a model and its draft have
export const usedMeshes = async (id: Id): Promise<Set<string>> =>
	new Set(
		(await pool.query<{ hash: string }>("SELECT mesh_hash AS hash FROM platform.fem_model_version WHERE fem_model_id = $1", [id])).rows.map((r) => r.hash)
	);

// The job of fem_runner that prepares a version: false when it is not to be prepared any more
export const setPrepareJob = async (id: Id, version: number, revision: string, jobId: string): Promise<boolean> =>
	(
		await pool.query(
			`UPDATE platform.fem_model_version SET job_id = $4, updated = now()
			WHERE fem_model_id = $1 AND version = $2 AND revision = $3 AND state = 'preparing'`,
			[id, version, revision, jobId]
		)
	).rowCount > 0;

// false when somebody changed it meanwhile
export const deleteDraft = async (id: Id, revision: string): Promise<boolean> =>
	(await pool.query("DELETE FROM platform.fem_model_version WHERE fem_model_id = $1 AND version = 0 AND revision = $2", [id, revision])).rowCount > 0;

// Makes the next version of the draft: its number, or null when the draft is not that revision, checked, any more. copy
// puts its files in their place before the version is seen
export const saveVersion = async (
	id: Id,
	revision: string,
	note: string,
	login: string,
	copy: (version: number) => Promise<void>
): Promise<number | null> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SELECT id FROM platform.fem_model WHERE id = $1 FOR UPDATE", [id]);
		const draft = await client.query(
			`SELECT 1 FROM platform.fem_model_version WHERE fem_model_id = $1 AND version = 0 AND revision = $2 AND state = ANY($3) FOR UPDATE`,
			[id, revision, SEEN_STATES]
		);
		if (draft.rowCount === 0) {
			await client.query("ROLLBACK");
			return null;
		}
		const last = await client.query<{ n: number }>("SELECT max(version) AS n FROM platform.fem_model_version WHERE fem_model_id = $1", [id]);
		const version = Number(last.rows[0].n) + 1;
		await copy(version);
		await client.query(
			`UPDATE platform.fem_model_version SET version = $2, note = $3, created_by = $4, created = now(), updated = now(),
				source_version = CASE WHEN source_version = 0 THEN $2 ELSE source_version END
			WHERE fem_model_id = $1 AND version = 0`,
			[id, version, note, login]
		);
		await client.query("UPDATE platform.fem_model SET updated = now() WHERE id = $1", [id]);
		await client.query("COMMIT");
		return version;
	} catch (error) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw error;
	} finally {
		client.release();
	}
};

export const isNameTaken = (error: unknown): boolean => (error as { code?: string })?.code === "23505";

// null: the digital twin has as many as it can
export const insertFemModel = async (digitalTwinId: Id, name: string, title: string, sourceName: string, login: string): Promise<Id | null> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		// one at a time in a digital twin, for its count
		await client.query("SELECT id FROM platform.digital_twin WHERE id = $1 FOR UPDATE", [digitalTwinId]);
		const count = await client.query<{ n: string }>("SELECT count(*) AS n FROM platform.fem_model WHERE digital_twin_id = $1", [digitalTwinId]);
		if (Number(count.rows[0].n) >= MAX_FEM_MODELS_OF_TWIN) {
			await client.query("ROLLBACK");
			return null;
		}
		const model = await client.query<{ id: Id }>(
			"INSERT INTO platform.fem_model (digital_twin_id, name, title, created_by) VALUES ($1, $2, $3, $4) RETURNING id",
			[digitalTwinId, name, title, login]
		);
		await client.query("INSERT INTO platform.fem_model_version (fem_model_id, version, source_name, created_by) VALUES ($1, 1, $2, $3)", [
			model.rows[0].id,
			sourceName,
			login,
		]);
		await client.query("COMMIT");
		return model.rows[0].id;
	} catch (error) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw error;
	} finally {
		client.release();
	}
};

// the file of a version has arrived: false when it was not waiting for it
export const sourceUploaded = async (id: Id, version: number, bytes: number): Promise<boolean> =>
	(
		await pool.query(
			`UPDATE platform.fem_model_version SET state = 'preparing', source_bytes = $3, updated = now()
			WHERE fem_model_id = $1 AND version = $2 AND state = 'uploading'`,
			[id, version, bytes]
		)
	).rowCount > 0;

// One of the replicas of pipelines takes the preparation of a version (of a draft, of each revision of it): null when
// another one has it
export const claimPreparation = async (id: Id, version: number): Promise<IFemModelVersion | null> =>
	(
		await pool.query<{ version: IFemModelVersion }>(
			`UPDATE platform.fem_model_version v SET attempts = attempts + 1, attempted = now(), updated = now()
			WHERE fem_model_id = $1 AND version = $2 AND state = 'preparing' AND job_id = '' AND attempts < $3
				AND (attempted IS NULL OR attempted < now() - ${LOST}) RETURNING ${VERSION_JSON} AS version`,
			[id, version, MAX_ATTEMPTS]
		)
	).rows[0]?.version ?? null;

export interface IPrepared {
	// of a draft, the one that was prepared: another one may have come meanwhile
	revision: string;
	state: "ready" | "invalid" | "geometry" | "failed";
	origin: string;
	meshHash: string;
	summary: Record<string, unknown>;
	problems: IFemModelProblem[];
	error: string;
	meshing: Record<string, unknown> | null;
	tooLarge: boolean;
}

export const savePrepared = async (id: Id, version: number, p: IPrepared): Promise<boolean> =>
	(
		await pool.query(
			// (one that failed keeps the mesh it had: that of its data)
			`UPDATE platform.fem_model_version SET state = $3::text, error = $8, problems = $7, updated = now(),
				origin = CASE WHEN $3::text = 'failed' THEN origin ELSE $4::text END, mesh_hash = CASE WHEN $3::text = 'failed' THEN mesh_hash ELSE $5::text END,
				summary = CASE WHEN $3::text = 'failed' THEN summary ELSE $6::jsonb END, meshing = COALESCE($10::jsonb, meshing)
			WHERE fem_model_id = $1 AND version = $2 AND revision = $9 AND state = 'preparing'`,
			[id, version, p.state, p.origin, p.meshHash, JSON.stringify(p.summary), JSON.stringify(p.problems), p.error, p.revision, p.meshing ? JSON.stringify(p.meshing) : null]
		)
	).rowCount > 0;

// The preparations of a digital twin that were lost: those that may be tried again (to announce them once more), after
// marking as failed those that may not
export const lostPreparations = async (digitalTwinId: Id): Promise<{ id: Id; version: number }[]> => {
	const ofTwin = "fem_model_id IN (SELECT id FROM platform.fem_model WHERE digital_twin_id = $1)";
	await pool.query(
		`UPDATE platform.fem_model_version SET state = 'failed', updated = now(),
			error = 'The model could not be prepared: it may be too large for the memory of the pipelines service'
		WHERE ${ofTwin} AND state = 'preparing' AND job_id = '' AND attempts >= $2 AND attempted < now() - ${LOST}`,
		[digitalTwinId, MAX_ATTEMPTS]
	);
	const lost = await pool.query<{ id: Id; version: number }>(
		`UPDATE platform.fem_model_version SET updated = now()
		WHERE ${ofTwin} AND state = 'preparing' AND job_id = '' AND updated < now() - ${LOST} RETURNING fem_model_id AS id, version`,
		[digitalTwinId]
	);
	return lost.rows;
};

// The preparations of a digital twin whose job ended without being heard
export const unheardPreparations = async (digitalTwinId: Id): Promise<string[]> =>
	(
		await pool.query<{ id: string }>(
			`SELECT j.id FROM platform.fem_model m JOIN platform.fem_model_version v ON v.fem_model_id = m.id JOIN platform.fem_job j ON j.id = v.job_id
			WHERE m.digital_twin_id = $1 AND v.state = 'preparing' AND j.state IN ('done', 'failed', 'cancelled', 'timeout')
				AND j.finished_at < now() - interval '1 minute'`,
			[digitalTwinId]
		)
	).rows.map((r) => r.id);

export const updateFemModel = async (id: Id, name: string, title: string): Promise<void> => {
	await pool.query("UPDATE platform.fem_model SET name = $2, title = $3, updated = now() WHERE id = $1", [id, name, title]);
};

// The copy of a version, as the first one of its model
export const copyVersion = async (from: Id, version: number, to: Id): Promise<void> => {
	await pool.query(
		`UPDATE platform.fem_model_version c SET state = v.state, origin = v.origin, source_name = v.source_name,
			source_bytes = v.source_bytes, mesh_hash = v.mesh_hash, meshing = v.meshing, summary = v.summary, problems = v.problems, error = v.error, updated = now()
		FROM platform.fem_model_version v
		WHERE v.fem_model_id = $1 AND v.version = $2 AND c.fem_model_id = $3 AND c.version = 1`,
		[from, version, to]
	);
};

export const deleteFemModel = async (id: Id): Promise<void> => {
	await pool.query("DELETE FROM platform.fem_model WHERE id = $1", [id]);
};
