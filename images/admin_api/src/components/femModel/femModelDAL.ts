// The FEM models of a digital twin (docs/modelos_fem.md): platform.fem_model and platform.fem_model_version. A version does
// not change: its file is read once by pipelines (flows_manager/fem_model.go), which leaves in the bucket its mesh, its data
// and its drawing, and here its summary and what is wrong with it.
import type { Id } from "../../types/id";
import pool from "../../config/dbconfig";

export const FEM_MODEL_NAME = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_FEM_MODELS_OF_TWIN = 50;
export const MAX_SOURCE_BYTES = 256 * 1024 * 1024;
// how many times pipelines may start with a file: one that ends its process is not tried for ever
export const MAX_ATTEMPTS = 3;
// after this without an answer, a preparation was lost (pipelines leaves it before: prepareFemModelTimeout)
const LOST = "interval '10 minutes'";

export type FemModelState = "uploading" | "preparing" | "ready" | "invalid" | "failed";
export const PREPARED_STATES = ["ready", "invalid", "failed"];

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
	meshHash: string;
	summary: Record<string, unknown>;
	problems: IFemModelProblem[];
	error: string;
	createdBy: string;
	created: string;
}

export interface IFemModel {
	id: Id;
	digitalTwinId: Id;
	name: string;
	title: string;
	createdBy: string;
	created: string;
	updated: string;
	// the last one
	version: IFemModelVersion;
}

const VERSION_JSON = `json_build_object('version', v.version, 'state', v.state, 'origin', v.origin, 'sourceName', v.source_name,
	'sourceBytes', v.source_bytes, 'meshHash', v.mesh_hash, 'summary', v.summary, 'problems', v.problems, 'error', v.error,
	'createdBy', v.created_by, 'created', v.created)`;

const MODELS = `SELECT m.id, m.digital_twin_id AS "digitalTwinId", m.name, m.title, m.created_by AS "createdBy", m.created, m.updated,
	${VERSION_JSON} AS version
	FROM platform.fem_model m
	JOIN LATERAL (SELECT * FROM platform.fem_model_version WHERE fem_model_id = m.id ORDER BY version DESC LIMIT 1) v ON true`;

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

// One of the replicas of pipelines takes the preparation of a version: true for the first that asks
export const claimPreparation = async (id: Id, version: number): Promise<boolean> =>
	(
		await pool.query(
			`UPDATE platform.fem_model_version SET attempts = attempts + 1, attempted = now(), updated = now()
			WHERE fem_model_id = $1 AND version = $2 AND state = 'preparing' AND attempts < $3
				AND (attempted IS NULL OR attempted < now() - ${LOST})`,
			[id, version, MAX_ATTEMPTS]
		)
	).rowCount > 0;

export interface IPrepared {
	state: "ready" | "invalid" | "failed";
	origin: string;
	meshHash: string;
	summary: Record<string, unknown>;
	problems: IFemModelProblem[];
	error: string;
}

export const savePrepared = async (id: Id, version: number, p: IPrepared): Promise<boolean> =>
	(
		await pool.query(
			`UPDATE platform.fem_model_version SET state = $3, origin = $4, mesh_hash = $5, summary = $6, problems = $7, error = $8,
				updated = now()
			WHERE fem_model_id = $1 AND version = $2 AND state = 'preparing'`,
			[id, version, p.state, p.origin, p.meshHash, JSON.stringify(p.summary), JSON.stringify(p.problems), p.error]
		)
	).rowCount > 0;

// The preparations of a digital twin that were lost: those that may be tried again (to announce them once more), after
// marking as failed those that may not
export const lostPreparations = async (digitalTwinId: Id): Promise<{ id: Id; version: number }[]> => {
	const ofTwin = "fem_model_id IN (SELECT id FROM platform.fem_model WHERE digital_twin_id = $1)";
	await pool.query(
		`UPDATE platform.fem_model_version SET state = 'failed', updated = now(),
			error = 'The model could not be prepared: it may be too large for the memory of the pipelines service'
		WHERE ${ofTwin} AND state = 'preparing' AND attempts >= $2 AND attempted < now() - ${LOST}`,
		[digitalTwinId, MAX_ATTEMPTS]
	);
	const lost = await pool.query<{ id: Id; version: number }>(
		`UPDATE platform.fem_model_version SET updated = now()
		WHERE ${ofTwin} AND state = 'preparing' AND updated < now() - ${LOST} RETURNING fem_model_id AS id, version`,
		[digitalTwinId]
	);
	return lost.rows;
};

export const updateFemModel = async (id: Id, name: string, title: string): Promise<void> => {
	await pool.query("UPDATE platform.fem_model SET name = $2, title = $3, updated = now() WHERE id = $1", [id, name, title]);
};

// The copy of a version, as the first one of its model
export const copyVersion = async (from: Id, version: number, to: Id): Promise<void> => {
	await pool.query(
		`UPDATE platform.fem_model_version c SET state = v.state, origin = v.origin, source_name = v.source_name,
			source_bytes = v.source_bytes, mesh_hash = v.mesh_hash, summary = v.summary, problems = v.problems, error = v.error, updated = now()
		FROM platform.fem_model_version v
		WHERE v.fem_model_id = $1 AND v.version = $2 AND c.fem_model_id = $3 AND c.version = 1`,
		[from, version, to]
	);
};

export const deleteFemModel = async (id: Id): Promise<void> => {
	await pool.query("DELETE FROM platform.fem_model WHERE id = $1", [id]);
};
