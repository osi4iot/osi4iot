// The FEM jobs that fem_runner calculates (docs/fem_runner.md), their limits and their usage.
//
// - platform.fem_job (platform database): one row per job, from its submission to its end. Its state follows the
//   events of the replicas (femJobEvents.ts): queued, running, and the four that end it (done, failed, cancelled,
//   timeout). The CPU of each attempt is kept apart (attempt_cpu), so that events that arrive twice or out of order
//   count once; cpu_seconds is their sum.
// - platform.org: the limits of each organization, set when it is created: fem_monthly_cpu_seconds (0: no limit),
//   fem_max_running_org and fem_max_running_group (the jobs that its replicas calculate at once; 0: those of its pool,
//   femJobDispatcher.ts), and fem_pool, the exclusive pool of its jobs ("": the shared one).
// - The jobs wait in fem_job (dispatch 'waiting') until the dispatcher publishes them in FEM_JOBS (dispatch 'sent'):
//   the queue has no limit, the jobs running at once do (docs/fem_runner.md, 6.3).
// - iot_data.fem_runner_usage (metrics database, a hypertable like llm_usage): a row per job when it ends, by
//   organization, group, digital twin and asset, for the reports.
import { briefValues } from "../femModel/femModelParameters";
import type { Id } from "../../types/id";
import pool, { readQuery } from "../../config/dbconfig";
import timescaledb_pool from "../../config/timescaledb_config";

export const FEM_JOB_KINDS = ["viewer", "solve", "parametric", "reduced", "flood", "wind", "cfd_wind", "prepare"] as const;
export type FemJobKind = (typeof FEM_JOB_KINDS)[number];
export const FEM_JOB_SOURCES = ["pipeline", "agent", "frontend"] as const;
export type FemJobSource = (typeof FEM_JOB_SOURCES)[number];
export const FEM_JOB_END_STATES = ["done", "failed", "cancelled", "timeout"];

// The most jobs that an organization may have waiting (not limits of use: a script in a loop must not fill the table)
export const FEM_MAX_WAITING_ORG = 1000;
export const FEM_POOL_NAME = /^[a-z0-9_-]{1,40}$/;

// How long the usage rows are kept, as those of the LLMs
export const FEM_RUNNER_USAGE_RETENTION_DAYS = 730;

const MONTH_START_SQL = "(date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";

export interface IFemRunnerSettings {
	monthlyCpuSeconds: number; // 0: no limit
	maxRunningOrg: number; // 0: that of its pool
	maxRunningGroup: number;
	pool: string; // "": the shared pool
}

export const getFemRunnerSettings = async (orgId: Id): Promise<IFemRunnerSettings> => {
	const result = await readQuery(
		`SELECT fem_monthly_cpu_seconds, fem_max_running_org, fem_max_running_group, fem_pool FROM platform.org WHERE id = $1`,
		[orgId]
	);
	const row = result.rows[0] ?? {};
	return {
		monthlyCpuSeconds: Number(row.fem_monthly_cpu_seconds) || 0,
		maxRunningOrg: Number(row.fem_max_running_org) || 0,
		maxRunningGroup: Number(row.fem_max_running_group) || 0,
		pool: typeof row.fem_pool === "string" ? row.fem_pool : "",
	};
};

// what is wrong in settings sent by a client (null: nothing); the fields not sent keep their values
export const femRunnerSettingsProblem = (s: Partial<IFemRunnerSettings>): string | null => {
	const whole = (v: unknown, max: number) =>
		v === undefined || (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max);
	if (!whole(s.monthlyCpuSeconds, 1e12))
		return "femMonthlyCpuSeconds must be a whole number of seconds (0: no limit)";
	if (!whole(s.maxRunningOrg, 1000))
		return "femMaxRunningOrg must be a whole number from 0 (that of its pool) to 1000";
	if (!whole(s.maxRunningGroup, 1000))
		return "femMaxRunningGroup must be a whole number from 0 (that of its pool) to 1000";
	if (
		s.pool !== undefined &&
		s.pool !== "" &&
		!(typeof s.pool === "string" && FEM_POOL_NAME.test(s.pool) && s.pool !== "shared")
	) {
		return "femPool is the name of an exclusive pool (lowercase letters, digits, _ and -, at most 40; not shared), or empty for the shared one";
	}
	return null;
};

export const updateFemRunnerSettings = async (orgId: Id, s: Partial<IFemRunnerSettings>): Promise<void> => {
	await pool.query(
		`UPDATE platform.org SET fem_monthly_cpu_seconds = COALESCE($1, fem_monthly_cpu_seconds),
		fem_max_running_org = COALESCE($2, fem_max_running_org), fem_max_running_group = COALESCE($3, fem_max_running_group),
		fem_pool = COALESCE($4, fem_pool) WHERE id = $5`,
		[s.monthlyCpuSeconds ?? null, s.maxRunningOrg ?? null, s.maxRunningGroup ?? null, s.pool ?? null, orgId]
	);
};

export interface IFemModelFiles {
	mesh?: string;
	data?: string;
	// prepare: the file that it reads, and the draft that waits for it ("": a version)
	source?: string;
	revision?: string;
}

export interface IFemJobRow {
	id: string;
	orgId: Id;
	groupId: Id;
	digitalTwinId: Id | null;
	assetId: Id | null;
	kind: FemJobKind;
	state: string;
	attempt: number;
	source: FemJobSource;
	nodeUid: string;
	nodeName: string; // of the FEM Runner node that sent it ("": another source, or a job of before)
	userName: string;
	pool: string;
	slide: string;
	fem: string;
	byEditor: boolean;
	streamSeq: number | null;
	maxSeconds: number;
	method: string; // of a cfd_wind: "" steady, "les" transient (hours a direction)
	cpuSeconds: number;
	wallSeconds: number;
	memoryMb: number; // now, while it calculates
	peakMemoryMb: number;
	percent: number | null; // the share done, when it is known
	replica: string;
	log: string;
	error: string;
	warnings: string[];
	files: string[];
	setName: string;
	resultBytes: number;
	savedToSlide: boolean;
	saveError: string;
	cancelRequested: boolean;
	dispatch: string; // a queued job: 'input', 'waiting' (for its turn) or 'sent' (in FEM_JOBS)
	pointsDone: number;
	pointsTotal: number;
	partialDone: number;
	// a run of a FEM model of the digital twin (components/femModel): the version and the keys of its files
	femModelId: Id | null;
	femModelVersion: number | null;
	modelFiles: IFemModelFiles | null;
	parameters: Record<string, unknown>; // the values of its parameters (femModelParameters.ts)
	pinned: boolean; // its results are not removed when there are later ones
	results: "kept" | "removed" | "hidden";
	createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
	updatedAt: string;
}

const JOB_COLUMNS = `id, org_id AS "orgId", group_id AS "groupId", digital_twin_id AS "digitalTwinId", asset_id AS "assetId",
	kind, state, attempt, source, node_uid AS "nodeUid", node_name AS "nodeName", user_name AS "userName", pool, slide, fem, by_editor AS "byEditor",
	stream_seq AS "streamSeq", method, max_seconds AS "maxSeconds", cpu_seconds AS "cpuSeconds", wall_seconds AS "wallSeconds",
	memory_mb AS "memoryMb", peak_memory_mb AS "peakMemoryMb", percent, replica, log, error, warnings, files, set_name AS "setName",
	result_bytes AS "resultBytes", saved_to_slide AS "savedToSlide", save_error AS "saveError",
	cancel_requested AS "cancelRequested", dispatch, points_done AS "pointsDone", points_total AS "pointsTotal",
	partial_done AS "partialDone", fem_model_id AS "femModelId", fem_model_version AS "femModelVersion", model_files AS "modelFiles", parameters,
	pinned, results, created_at AS "createdAt", started_at AS "startedAt", finished_at AS "finishedAt", updated_at AS "updatedAt"`;

const toJob = (row: Record<string, unknown>): IFemJobRow =>
	({
		...row,
		orgId: row.orgId,
		groupId: row.groupId,
		digitalTwinId: row.digitalTwinId === null ? null : row.digitalTwinId,
		assetId: row.assetId === null ? null : row.assetId,
		streamSeq: row.streamSeq === null ? null : Number(row.streamSeq),
		resultBytes: Number(row.resultBytes),
	} as IFemJobRow);

// From the write pool: a job is read right after the events change it
export const getFemJob = async (groupId: Id, jobId: string): Promise<IFemJobRow | null> => {
	const result = await pool.query(`SELECT ${JOB_COLUMNS} FROM platform.fem_job WHERE id = $1 AND group_id = $2`, [
		jobId,
		groupId,
	]);
	return result.rows[0] ? toJob(result.rows[0]) : null;
};

export const getFemJobById = async (jobId: string): Promise<IFemJobRow | null> => {
	const result = await pool.query(`SELECT ${JOB_COLUMNS} FROM platform.fem_job WHERE id = $1`, [jobId]);
	return result.rows[0] ? toJob(result.rows[0]) : null;
};

// a job of a list, with the names of its asset and its digital twin ("": deleted, or it had none)
export interface IFemJobListed extends IFemJobRow {
	assetName: string;
	digitalTwinName: string;
	femModelName: string;
}

export const listFemJobs = async (
	groupId: Id,
	digitalTwinId: Id | null,
	limit: number,
	digitalTwinIds: Id[] | null = null // (null: of any)
): Promise<IFemJobListed[]> => {
	// those that wait or calculate first: a long one is not lost behind many short ones sent after it
	const result = await pool.query(
		`SELECT j.*, COALESCE(a.description, '') AS "assetName", COALESCE(d.description, '') AS "digitalTwinName",
			COALESCE(f.name, '') AS "femModelName" FROM (
			SELECT ${JOB_COLUMNS} FROM platform.fem_job WHERE group_id = $1 AND ($2::uuid IS NULL OR digital_twin_id = $2)
				AND ($4::uuid[] IS NULL OR digital_twin_id = ANY($4))
			ORDER BY (state IN ('queued', 'running')) DESC, created_at DESC LIMIT $3
		) j LEFT JOIN platform.asset a ON a.id = j."assetId" LEFT JOIN platform.digital_twin d ON d.id = j."digitalTwinId"
		LEFT JOIN platform.fem_model f ON f.id = j."femModelId"
		ORDER BY j."createdAt" DESC`,
		[groupId, digitalTwinId, limit, digitalTwinIds]
	);
	return result.rows.map((row) => toJob({ ...row, parameters: briefValues(row.parameters) }) as IFemJobListed);
};

export interface INewFemJob {
	id: string;
	orgId: Id;
	groupId: Id;
	digitalTwinId: Id | null;
	assetId: Id | null;
	kind: FemJobKind;
	source: FemJobSource;
	nodeUid: string;
	nodeName: string;
	userName: string;
	slide: string;
	fem: string;
	byEditor: boolean;
	maxSeconds: number;
	method: string; // of a cfd_wind: "" steady, "les" transient (hours a direction)
	femModel?: IFemModelRef;
	parameters?: Record<string, unknown>;
}

// the version of a FEM model of the digital twin that a job calculates
export interface IFemModelRef {
	id: Id;
	version: number;
	files: IFemModelFiles;
}

// why a job is refused (the quota of the month, too many waiting), or the pool where it waits
export type FemJobAdmission = { refused: string } | { pool: string };

// Admits a job and keeps its row (queued, its input still to be saved), or says why not. The jobs of an organization
// are admitted one at a time (an advisory lock in the transaction), so that two that arrive together do not pass the
// limits. How many run at once is not looked at here: the job waits for its turn (femJobDispatcher.ts).
export const admitFemJob = async (job: INewFemJob): Promise<FemJobAdmission> => {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query(`SELECT pg_advisory_xact_lock(hashtext('fem_job'), hashtext($1::text))`, [job.orgId]);
		const settings = await client.query(
			`SELECT fem_monthly_cpu_seconds, fem_pool FROM platform.org WHERE id = $1`,
			[job.orgId]
		);
		const s = settings.rows[0] ?? {};
		const usage = await client.query(
			`SELECT COALESCE(SUM(cpu_seconds) FILTER (WHERE finished_at IS NULL OR finished_at >= ${MONTH_START_SQL}), 0) AS cpu,
			COUNT(*) FILTER (WHERE state = 'queued' AND dispatch <> 'sent') AS waiting
			FROM platform.fem_job WHERE org_id = $1`,
			[job.orgId]
		);
		const u = usage.rows[0];
		const quota = Number(s.fem_monthly_cpu_seconds) || 0;
		const cpu = Number(u.cpu);
		const fail = async (refused: string): Promise<FemJobAdmission> => {
			await client.query("ROLLBACK");
			return { refused };
		};
		if (quota > 0 && cpu >= quota) {
			return await fail(
				`The organization has used ${Math.round(
					cpu
				)} of its ${quota} CPU seconds of FEM calculation this month: no more jobs are admitted until the next one`
			);
		}
		if (Number(u.waiting) >= FEM_MAX_WAITING_ORG) {
			return await fail(
				`The organization already has ${Number(
					u.waiting
				)} FEM jobs waiting for their turn: at most ${FEM_MAX_WAITING_ORG}`
			);
		}
		const jobPool = typeof s.fem_pool === "string" && s.fem_pool !== "" ? s.fem_pool : "shared";
		await client.query(
			`INSERT INTO platform.fem_job (id, org_id, group_id, digital_twin_id, asset_id, kind, source, node_uid, user_name,
			pool, slide, fem, by_editor, max_seconds, method, node_name, fem_model_id, fem_model_version, model_files, parameters, dispatch) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 'input')`,
			[
				job.id,
				job.orgId,
				job.groupId,
				job.digitalTwinId,
				job.assetId,
				job.kind,
				job.source,
				job.nodeUid,
				job.userName,
				jobPool,
				job.slide,
				job.fem,
				job.byEditor,
				job.maxSeconds,
				job.method,
				job.nodeName,
				job.femModel?.id ?? null,
				job.femModel?.version ?? null,
				job.femModel ? JSON.stringify(job.femModel.files) : null,
				JSON.stringify(job.parameters ?? {}),
			]
		);
		await client.query("COMMIT");
		return { pool: jobPool };
	} catch (error) {
		await client.query("ROLLBACK").catch((): undefined => undefined);
		throw error;
	} finally {
		client.release();
	}
};

// The input of a job is in the bucket: it waits for its turn
export const setFemJobWaiting = async (jobId: string): Promise<void> => {
	await pool.query(`UPDATE platform.fem_job SET dispatch = 'waiting' WHERE id = $1 AND dispatch = 'input'`, [jobId]);
};

// Takes a waiting job to send it (false: it was cancelled or taken meanwhile)
export const claimFemJobDispatch = async (jobId: string): Promise<boolean> => {
	const result = await pool.query(
		`UPDATE platform.fem_job SET dispatch = 'sent', dispatched_at = NOW(), updated_at = NOW()
		WHERE id = $1 AND state = 'queued' AND dispatch = 'waiting' AND NOT cancel_requested RETURNING id`,
		[jobId]
	);
	return (result.rowCount ?? 0) > 0;
};

// Cancels a job that is not in FEM_JOBS yet (false: it was sent meanwhile, or it ended)
export const cancelWaitingFemJob = async (jobId: string): Promise<boolean> => {
	const result = await pool.query(
		`UPDATE platform.fem_job SET state = 'cancelled', state_rank = 4, finished_at = NOW(), updated_at = NOW()
		WHERE id = $1 AND state = 'queued' AND dispatch <> 'sent' RETURNING id`,
		[jobId]
	);
	return (result.rowCount ?? 0) > 0;
};

export const setFemJobSeq = async (jobId: string, seq: number): Promise<void> => {
	await pool.query(`UPDATE platform.fem_job SET stream_seq = $2 WHERE id = $1`, [jobId, seq]);
};

// A job that ends here, not in a replica: it never reached the queue, or it was cancelled while queued
export const endFemJob = async (jobId: string, state: "failed" | "cancelled", error: string): Promise<boolean> => {
	const result = await pool.query(
		`UPDATE platform.fem_job SET state = $2, state_rank = 4, error = $3, finished_at = NOW(), updated_at = NOW()
		WHERE id = $1 AND state = 'queued' RETURNING id`,
		[jobId, state, error]
	);
	return (result.rowCount ?? 0) > 0;
};

// Ends a job sent that no replica has any more (femJobLost): also one that was running, as the event of its end was lost
export const endLostFemJob = async (jobId: string, state: "failed" | "cancelled", error: string): Promise<boolean> => {
	const result = await pool.query(
		`UPDATE platform.fem_job SET state = $2, state_rank = 4, error = $3, finished_at = NOW(), updated_at = NOW()
		WHERE id = $1 AND dispatch = 'sent' AND state IN ('queued', 'running') RETURNING id`,
		[jobId, state, error]
	);
	return (result.rowCount ?? 0) > 0;
};

// The order of the events of one attempt: a later one never takes the job back
export const EVENT_RANK: Record<string, number> = {
	running: 1,
	progress: 2,
	interrupted: 3,
	retrying: 3,
	done: 4,
	failed: 4,
	cancelled: 4,
	timeout: 4,
};

// the state of the job after an event
const STATE_OF_EVENT: Record<string, string> = {
	running: "running",
	progress: "running",
	interrupted: "queued",
	retrying: "queued",
	done: "done",
	failed: "failed",
	cancelled: "cancelled",
	timeout: "timeout",
};

export interface IFemJobEvent {
	jobId: string;
	state: string;
	attempt: number;
	replica: string;
	pool: string;
	time: string;
	cpuSeconds: number;
	wallSeconds: number;
	peakMemoryMB?: number;
	memoryMB?: number; // now, of all its processes
	percent?: number; // the share done, when it is known
	log?: string;
	// the new lines of the log of the attempt, and the number of the first one
	linesFrom?: number;
	lines?: string[];
	error?: string;
	files?: string[];
	set?: string;
	warnings?: string[];
	resultBytes?: number;
	// a study: its models done and how many there are
	done?: number;
	total?: number;
	// a parametric model: the points done so far, as a set under the job's folder
	partial?: IFemJobPartial;
}

export interface IFemJobPartial {
	folder: string; // partial/000016
	set: string;
	done: number;
	total: number;
}

const count = (v: unknown): boolean => v === undefined || (Number.isSafeInteger(v) && (v as number) >= 0);

// what is wrong with an event (null: nothing)
export const femJobEventProblem = (e: Partial<IFemJobEvent>): string | null => {
	if (typeof e.jobId !== "string" || !/^fj_[A-Za-z0-9]{8,60}$/.test(e.jobId)) return "jobId";
	if (typeof e.state !== "string" || !(e.state in EVENT_RANK)) return "state";
	if (!Number.isSafeInteger(e.attempt) || e.attempt < 1) return "attempt";
	if (typeof e.cpuSeconds !== "number" || !(e.cpuSeconds >= 0)) return "cpuSeconds";
	if (typeof e.wallSeconds !== "number" || !(e.wallSeconds >= 0)) return "wallSeconds";
	if (typeof e.time !== "string" || Number.isNaN(Date.parse(e.time))) return "time";
	if (!count(e.done) || !count(e.total)) return "done";
	if (!count(e.memoryMB)) return "memoryMB";
	if (!count(e.percent) || e.percent > 100) return "percent";
	if (!count(e.linesFrom)) return "linesFrom";
	if (e.lines !== undefined && !(Array.isArray(e.lines) && e.lines.every((l) => typeof l === "string")))
		return "lines";
	if (e.partial !== undefined) {
		const p = e.partial;
		if (
			typeof p !== "object" ||
			p === null ||
			typeof p.folder !== "string" ||
			!/^partial\/[0-9]{6}$/.test(p.folder) ||
			typeof p.set !== "string" ||
			!/^set_[0-9a-f]{12}$/.test(p.set) ||
			!count(p.done) ||
			!count(p.total)
		)
			return "partial";
	}
	return null;
};

// Applies an event to its job: false when the job does not exist. Events that arrive twice, or after a later one,
// change nothing they should not: the state goes only forward within an attempt, an older attempt only adds its CPU,
// and an ended job stays ended.
export const applyFemJobEvent = async (e: IFemJobEvent): Promise<IFemJobRow | null> => {
	const rank = EVENT_RANK[e.state];
	const state = STATE_OF_EVENT[e.state];
	const ends = rank === 4;
	// The attempt ($2) is cast to int where it is first used: cast to text there, PostgreSQL would take it as text and
	// "$2 > attempt" would fail (text > integer).
	const result = await pool.query(
		`UPDATE platform.fem_job SET
			attempt_cpu = attempt_cpu || jsonb_build_object(($2::int)::text, GREATEST(COALESCE((attempt_cpu->>(($2::int)::text))::float8, 0), $3::float8)),
			state = CASE WHEN state IN ('done', 'failed', 'cancelled', 'timeout') THEN state
				WHEN $2 > attempt OR ($2 = attempt AND $4 >= state_rank) THEN $5 ELSE state END,
			state_rank = CASE WHEN state IN ('done', 'failed', 'cancelled', 'timeout') THEN state_rank
				WHEN $2 > attempt OR ($2 = attempt AND $4 >= state_rank) THEN $4 ELSE state_rank END,
			attempt = GREATEST(attempt, $2),
			started_at = COALESCE(started_at, CASE WHEN $4 <= 2 THEN $6::timestamptz END),
			finished_at = CASE WHEN finished_at IS NULL AND $7 THEN $6::timestamptz ELSE finished_at END,
			wall_seconds = CASE WHEN $2 >= attempt THEN GREATEST(wall_seconds, $8) ELSE wall_seconds END,
			peak_memory_mb = GREATEST(peak_memory_mb, $9),
			replica = CASE WHEN $2 >= attempt THEN $10 ELSE replica END,
			log = CASE WHEN $11 <> '' AND $2 >= attempt THEN $11 ELSE log END,
			error = CASE WHEN $12 <> '' AND state NOT IN ('done', 'failed', 'cancelled', 'timeout') THEN $12 ELSE error END,
			files = CASE WHEN $5 = 'done' AND state <> 'done' THEN $13::jsonb ELSE files END,
			set_name = CASE WHEN $5 = 'done' AND state <> 'done' THEN $14 ELSE set_name END,
			warnings = CASE WHEN $5 = 'done' AND state <> 'done' THEN $15::jsonb ELSE warnings END,
			result_bytes = CASE WHEN $5 = 'done' AND state <> 'done' THEN $16 ELSE result_bytes END,
			points_done = GREATEST(points_done, $17),
			points_total = CASE WHEN $18 > 0 THEN $18 ELSE points_total END,
			memory_mb = CASE WHEN state IN ('done', 'failed', 'cancelled', 'timeout') OR $2 < attempt THEN memory_mb
				WHEN $4 = 2 THEN COALESCE($19, memory_mb) ELSE 0 END,
			percent = CASE WHEN state IN ('done', 'failed', 'cancelled', 'timeout') OR $2 < attempt THEN percent
				WHEN $5 = 'done' THEN 100
				WHEN $2 > attempt THEN $20 ELSE GREATEST(percent, $20) END,
			updated_at = NOW()
		WHERE id = $1 RETURNING id`,
		[
			e.jobId,
			e.attempt,
			e.cpuSeconds,
			rank,
			state,
			e.time,
			ends,
			e.wallSeconds,
			Math.round(e.peakMemoryMB ?? 0),
			String(e.replica ?? "").slice(0, 190),
			String(e.log ?? "").slice(0, 2000),
			String(e.error ?? "").slice(0, 8000),
			JSON.stringify((e.files ?? []).slice(0, 10000)),
			String(e.set ?? "").slice(0, 200),
			JSON.stringify((e.warnings ?? []).slice(0, 200)),
			Math.round(e.resultBytes ?? 0),
			e.done ?? 0,
			e.total ?? 0,
			e.memoryMB ?? null,
			e.percent ?? null,
		]
	);
	if ((result.rowCount ?? 0) === 0) return null;
	await pool.query(
		`UPDATE platform.fem_job SET cpu_seconds = (SELECT COALESCE(SUM(value::float8), 0) FROM jsonb_each_text(attempt_cpu))
		WHERE id = $1`,
		[e.jobId]
	);
	return getFemJobById(e.jobId);
};

// Marks the end of a job as handled (its usage written, its results saved): true only the first time
export const claimFemJobEnd = async (jobId: string): Promise<boolean> => {
	const result = await pool.query(
		`UPDATE platform.fem_job SET ended = true WHERE id = $1 AND NOT ended AND state IN ('done', 'failed', 'cancelled', 'timeout')
		RETURNING id`,
		[jobId]
	);
	return (result.rowCount ?? 0) > 0;
};

// Runs fn while holding the job's lock: the partial sets and the end of a job, which several replicas may handle at
// once, are saved in its slide one at a time.
export const withFemJobLock = async <T>(jobId: string, fn: () => Promise<T>): Promise<T> => {
	const client = await pool.connect();
	try {
		await client.query("SELECT pg_advisory_lock(hashtext($1))", [`fem_job:${jobId}`]);
		try {
			return await fn();
		} finally {
			await client.query("SELECT pg_advisory_unlock(hashtext($1))", [`fem_job:${jobId}`]);
		}
	} finally {
		client.release();
	}
};

export const setFemJobPartialDone = async (jobId: string, done: number): Promise<void> => {
	await pool.query(
		`UPDATE platform.fem_job SET partial_done = GREATEST(partial_done, $2), updated_at = NOW() WHERE id = $1`,
		[jobId, done]
	);
};

// The jobs not ended of a digital twin, or (null) of the digital twins that no longer exist (deleted with their asset,
// group or organization: the table keeps their id)
export const activeFemJobsOfDigitalTwin = async (digitalTwinId: Id | null): Promise<IFemJobRow[]> => {
	const result = await pool.query(
		`SELECT ${JOB_COLUMNS} FROM platform.fem_job j WHERE state IN ('queued', 'running') AND digital_twin_id IS NOT NULL
		AND ${digitalTwinId === null ? "NOT EXISTS (SELECT 1 FROM platform.digital_twin d WHERE d.id = j.digital_twin_id)" : "digital_twin_id = $1"}
		ORDER BY created_at LIMIT 200`,
		digitalTwinId === null ? [] : [digitalTwinId]
	);
	return result.rows.map(toJob);
};

export const requestFemJobCancel = async (jobId: string): Promise<void> => {
	await pool.query(`UPDATE platform.fem_job SET cancel_requested = true, updated_at = NOW() WHERE id = $1`, [jobId]);
};

export const setFemJobSaved = async (jobId: string, saved: boolean, saveError: string): Promise<void> => {
	await pool.query(
		`UPDATE platform.fem_job SET saved_to_slide = $2, save_error = $3, updated_at = NOW() WHERE id = $1`,
		[jobId, saved, saveError.slice(0, 2000)]
	);
};

export const insertFemRunnerUsage = async (job: IFemJobRow): Promise<void> => {
	const account = await pool.query<{ accountId: Id }>(
		`SELECT account_id AS "accountId" FROM platform.org WHERE id = $1`,
		[job.orgId]
	);
	if (account.rows.length === 0) return; // (its organization was deleted meanwhile)
	await timescaledb_pool.query(
		`INSERT INTO iot_data.fem_runner_usage (time, job_id, kind, status, org_id, group_id, asset_id, digital_twin_id, source,
		node_uid, user_name, pool, replica, attempts, cpu_seconds, wall_seconds, peak_memory_mb, result_bytes, account_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
		[
			job.finishedAt ?? new Date().toISOString(),
			job.id,
			job.kind,
			job.state,
			job.orgId,
			job.groupId,
			job.assetId,
			job.digitalTwinId,
			job.source,
			job.nodeUid,
			job.userName,
			job.pool,
			job.replica,
			Math.max(job.attempt, 1),
			job.cpuSeconds,
			job.wallSeconds,
			job.peakMemoryMb,
			job.resultBytes,
			account.rows[0].accountId,
		]
	);
};

// The log of a job: what the replicas tell of its calculation, line by line (docs/fem_runner.md, 9.5)
export const FEM_JOB_LOG_DAYS = 30;
const LOG_MAX_CHUNKS = 5000;

export interface IFemJobLogChunk {
	id: Id;
	attempt: number;
	from: number; // the number of its first line in the attempt
	lines: string[];
}

export const addFemJobLog = async (e: IFemJobEvent): Promise<void> => {
	if (!e.lines?.length) return;
	// PostgreSQL does not take the character 0
	const lines = e.lines.slice(0, 1000).map((l) => l.split("\u0000").join("").slice(0, 1000));
	await pool.query(
		`INSERT INTO platform.fem_job_log (job_id, attempt, line_from, lines) VALUES ($1, $2, $3, $4::jsonb)
		ON CONFLICT DO NOTHING`,
		[e.jobId, e.attempt, e.linesFrom ?? 0, JSON.stringify(lines)]
	);
};

// the parts of the log that came after the part `after` (0: all, at most the last LOG_MAX_CHUNKS), as they came
export const getFemJobLog = async (jobId: string, after: number): Promise<IFemJobLogChunk[]> => {
	const result = await pool.query(
		`SELECT id, attempt, line_from AS "from", lines FROM (
			SELECT * FROM platform.fem_job_log WHERE job_id = $1 AND id > $2 ORDER BY id DESC LIMIT $3
		) AS latest ORDER BY id`,
		[jobId, after, LOG_MAX_CHUNKS]
	);
	return result.rows.map((row) => ({ ...row, id: row.id } as IFemJobLogChunk));
};

export const removeOldFemJobLogs = async (): Promise<void> => {
	await pool.query(`DELETE FROM platform.fem_job_log WHERE created_at < NOW() - make_interval(days => $1)`, [
		FEM_JOB_LOG_DAYS,
	]);
};
