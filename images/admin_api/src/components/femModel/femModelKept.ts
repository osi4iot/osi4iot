// The FEM models that the pipeline makes (docs/modelos_fem.md, 4.4). A FEM Runner node with "Keep as FEM model" sends its
// model with a name: it is kept as a FEM model of the digital twin, which the tab FEM Models shows and does not change. A
// version is made only when the model is not that of the last one (by its hash), and the last KEPT_VERSIONS stay, with those
// of the calculations whose results are kept.
import { createHash } from "crypto";
import type { PoolClient } from "pg";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import type { Id } from "../../types/id";
import process_env from "../../config/api_config";
import pool from "../../config/dbconfig";
import s3Client from "../../config/s3Config";
import { logger } from "../../config/winston";
import { getDigitalTwinByProp } from "../digitalTwin/digitalTwinDAL";
import { removePrefix } from "../digitalTwin/slideModels";
import type { IFemModelRef } from "../femJob/femJobDAL";
import { getFemModel, MAX_FEM_MODELS_OF_TWIN } from "./femModelDAL";
import { IRunParameters, readParameters } from "./femModelParameters";
import { IModelTwin, removeUnusedMeshes, startPreparation } from "./femModelPrepare";
import { RunRefused, shownRuns } from "./femModelRuns";
import { femModelFolder, sourceKey } from "./femModelStore";

export const KEPT_VERSIONS = 10;
const SOURCE = "model.json";

// the model with this name of the digital twin, which the transaction holds: made if there is none
const modelOfPipeline = async (client: PoolClient, twinId: Id, name: string, login: string): Promise<Id> => {
	// (one at a time in a digital twin, for its count and its names)
	await client.query("SELECT id FROM platform.digital_twin WHERE id = $1 FOR UPDATE", [twinId]);
	const found = await client.query<{ id: Id; madeBy: string }>(
		`SELECT id, made_by AS "madeBy" FROM platform.fem_model WHERE digital_twin_id = $1 AND name = $2 FOR UPDATE`,
		[twinId, name]
	);
	if (found.rows[0]) {
		if (found.rows[0].madeBy === "pipeline") return found.rows[0].id;
		throw new RunRefused(`The digital twin has a FEM model ${name} that the pipeline does not make: keep this one with another name`, 409);
	}
	const count = await client.query<{ n: string }>("SELECT count(*) AS n FROM platform.fem_model WHERE digital_twin_id = $1", [twinId]);
	if (Number(count.rows[0].n) >= MAX_FEM_MODELS_OF_TWIN) throw new RunRefused(`A digital twin can have at most ${MAX_FEM_MODELS_OF_TWIN} FEM models`, 409);
	const made = await client.query<{ id: Id }>(
		"INSERT INTO platform.fem_model (digital_twin_id, name, made_by, created_by) VALUES ($1, $2, 'pipeline', $3) RETURNING id",
		[twinId, name, login]
	);
	return made.rows[0].id;
};

// The version of the FEM model with this name that has this model, which is made when the last one is another
export const keepModel = async (twin: IModelTwin, name: string, model: Record<string, unknown>, login: string): Promise<{ id: Id; version: number }> => {
	const text = JSON.stringify(model);
	const hash = createHash("sha256").update(text).digest("hex");
	const client = await pool.connect();
	let kept: { id: Id; version: number };
	try {
		await client.query("BEGIN");
		const id = await modelOfPipeline(client, twin.id, name, login);
		const last = await client.query<{ version: number; hash: string }>(
			"SELECT version, source_hash AS hash FROM platform.fem_model_version WHERE fem_model_id = $1 ORDER BY version DESC LIMIT 1",
			[id]
		);
		if (last.rows[0]?.hash === hash) {
			await client.query("COMMIT");
			return { id, version: last.rows[0].version };
		}
		const version = (last.rows[0]?.version ?? 0) + 1;
		await s3Client.send(
			new PutObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: sourceKey(twin, id, version, SOURCE), Body: text, ContentType: "application/json" })
		);
		await client.query(
			`INSERT INTO platform.fem_model_version (fem_model_id, version, state, source_name, source_bytes, source_version, source_hash, created_by)
			VALUES ($1, $2, 'preparing', $3, $4, $2, $5, $6)`,
			[id, version, SOURCE, Buffer.byteLength(text), hash, login]
		);
		await client.query("UPDATE platform.fem_model SET updated = now() WHERE id = $1", [id]);
		await client.query("COMMIT");
		kept = { id, version };
	} catch (error) {
		await client.query("ROLLBACK").catch((): void => undefined);
		throw error;
	} finally {
		client.release();
	}
	// (it is only to show it: the calculation has the model of the message. One that is lost is announced again by the list)
	await startPreparation(twin, kept.id, kept.version).catch((error: Error) =>
		logger.log("warn", `The FEM model ${name}, version ${kept.version}, could not be announced: ${error.message}`)
	);
	return kept;
};

// What a job has of the model that it was sent: the values of its parameters, and the FEM model where it is kept (name)
export const jobOfSentModel = async (
	twin: IModelTwin,
	model: Record<string, unknown>,
	given: unknown,
	name: string | undefined,
	login: string
): Promise<{ parameters: IRunParameters; femModel?: IFemModelRef }> => {
	// (a list of values makes a study, which fem_runner only makes from the files of a version)
	const parameters = readParameters(model.parameters, given, false);
	if (typeof parameters === "string") throw new RunRefused(parameters, 400);
	return { parameters, ...(name ? { femModel: { ...(await keepModel(twin, name, model, login)), files: {} } } : {}) };
};

// At the end of a calculation: deletes the versions of a model made by the pipeline but the last ones and those of the calculations with their results
export const removeOldVersions = async (femModelId: Id): Promise<void> => {
	try {
		const old = await pool.query<{ version: number }>(
			`SELECT v.version FROM platform.fem_model_version v WHERE v.fem_model_id = $1 AND v.state <> 'preparing'
				AND v.version <= (SELECT max(version) FROM platform.fem_model_version WHERE fem_model_id = $1) - $2
				AND NOT EXISTS (SELECT 1 FROM platform.fem_job j WHERE j.fem_model_id = $1 AND j.fem_model_version = v.version AND j.kind <> 'prepare'
					AND (j.state IN ('queued', 'running') OR j.state = 'done' AND j.results = 'kept'))`,
			[femModelId, KEPT_VERSIONS]
		);
		if (old.rows.length === 0) return;
		const model = await getFemModel(femModelId);
		const digitalTwin = model ? await getDigitalTwinByProp("id", model.digitalTwinId) : null;
		if (!digitalTwin || model.madeBy !== "pipeline") return;
		const shown = new Set((await shownRuns(digitalTwin)).filter((s) => s.modelId === femModelId).map((s) => s.version));
		const twin = { orgId: digitalTwin.orgId, groupId: digitalTwin.groupId, id: digitalTwin.id };
		for (const { version } of old.rows.filter((v) => !shown.has(v.version))) {
			await pool.query("DELETE FROM platform.fem_model_version WHERE fem_model_id = $1 AND version = $2", [femModelId, version]);
			await removePrefix(`${femModelFolder(twin, femModelId)}/versions/${version}`);
		}
		// (the mesh of a version being prepared is not known yet: the end of another calculation looks again)
		const preparing = await pool.query("SELECT 1 FROM platform.fem_model_version WHERE fem_model_id = $1 AND state = 'preparing'", [femModelId]);
		if (preparing.rowCount === 0) await removeUnusedMeshes(twin, femModelId);
	} catch (error) {
		logger.log("warn", `The old versions of the FEM model ${femModelId} could not be removed: ${(error as Error).message}`);
	}
};
