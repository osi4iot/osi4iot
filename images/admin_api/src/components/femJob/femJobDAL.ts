// The FEM jobs that fem_runner calculates (docs/fem_runner.md), their limits and their usage.
//
// - grafanadb.fem_job (platform database): one row per job, from its submission to its end. Its state follows the
//   events of the replicas (femJobEvents.ts): queued, running, and the four that end it (done, failed, cancelled,
//   timeout). The CPU of each attempt is kept apart (attempt_cpu), so that events that arrive twice or out of order
//   count once; cpu_seconds is their sum.
// - grafanadb.org: the limits of each organization, set when it is created: fem_monthly_cpu_seconds (0: no limit),
//   fem_max_running_org and fem_max_running_group (the jobs that its replicas calculate at once; 0: those of its pool,
//   femJobDispatcher.ts), and fem_pool, the exclusive pool of its jobs ("": the shared one).
// - The jobs wait in fem_job (dispatch 'waiting') until the dispatcher publishes them in FEM_JOBS (dispatch 'sent'):
//   the queue has no limit, the jobs running at once do (docs/fem_runner.md, 6.3).
// - iot_data.fem_runner_usage (metrics database, a hypertable like llm_usage): a row per job when it ends, by
//   organization, group, digital twin and asset, for the reports.
import pool, { readQuery } from "../../config/dbconfig";
import timescaledb_pool from "../../config/timescaledb_config";
import { FEM_CFD_POOL } from "./femJobTurns";

export const FEM_JOB_KINDS = ["viewer", "solve", "parametric", "reduced", "flood", "wind", "cfd_wind"] as const;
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

export const ensureFemJobTables = async (): Promise<void> => {
	await pool.query(
		`ALTER TABLE grafanadb.org ADD COLUMN IF NOT EXISTS fem_monthly_cpu_seconds BIGINT NOT NULL DEFAULT 0,
		ADD COLUMN IF NOT EXISTS fem_max_running_org INTEGER NOT NULL DEFAULT 0,
		ADD COLUMN IF NOT EXISTS fem_max_running_group INTEGER NOT NULL DEFAULT 0,
		ADD COLUMN IF NOT EXISTS fem_pool VARCHAR(40) NOT NULL DEFAULT ''`
	);
	// the limits of the first design (jobs queued or running), which the running ones replace
	await pool.query(
		`ALTER TABLE grafanadb.org DROP COLUMN IF EXISTS fem_max_jobs_org, DROP COLUMN IF EXISTS fem_max_jobs_group`
	);
	await pool.query(
		`CREATE TABLE IF NOT EXISTS grafanadb.fem_job (
			id VARCHAR(64) PRIMARY KEY,
			org_id BIGINT NOT NULL,
			group_id BIGINT NOT NULL,
			digital_twin_id BIGINT,
			asset_id BIGINT,
			kind VARCHAR(20) NOT NULL,
			state VARCHAR(20) NOT NULL DEFAULT 'queued',
			state_rank INTEGER NOT NULL DEFAULT 0,
			attempt INTEGER NOT NULL DEFAULT 0,
			source VARCHAR(20) NOT NULL,
			node_uid VARCHAR(40) NOT NULL DEFAULT '',
			user_name VARCHAR(190) NOT NULL DEFAULT '',
			pool VARCHAR(40) NOT NULL DEFAULT 'shared',
			slide VARCHAR(90) NOT NULL DEFAULT '',
			fem VARCHAR(40) NOT NULL DEFAULT '',
			by_editor BOOLEAN NOT NULL DEFAULT false,
			stream_seq BIGINT,
			max_seconds INTEGER NOT NULL DEFAULT 0,
			attempt_cpu JSONB NOT NULL DEFAULT '{}'::jsonb,
			cpu_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
			wall_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
			peak_memory_mb INTEGER NOT NULL DEFAULT 0,
			replica VARCHAR(190) NOT NULL DEFAULT '',
			log TEXT NOT NULL DEFAULT '',
			error TEXT NOT NULL DEFAULT '',
			warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
			files JSONB NOT NULL DEFAULT '[]'::jsonb,
			set_name VARCHAR(200) NOT NULL DEFAULT '',
			result_bytes BIGINT NOT NULL DEFAULT 0,
			saved_to_slide BOOLEAN NOT NULL DEFAULT false,
			save_error TEXT NOT NULL DEFAULT '',
			ended BOOLEAN NOT NULL DEFAULT false,
			cancel_requested BOOLEAN NOT NULL DEFAULT false,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			started_at TIMESTAMPTZ,
			finished_at TIMESTAMPTZ,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			CONSTRAINT fk_fem_job_org FOREIGN KEY(org_id) REFERENCES grafanadb.org(id) ON DELETE CASCADE,
			CONSTRAINT fk_fem_job_group FOREIGN KEY(group_id) REFERENCES grafanadb.group(id) ON DELETE CASCADE
		)`
	);
	// the models of a study (parametric, reduced) done so far, and the points of the last partial set saved in the slide
	await pool.query(
		`ALTER TABLE grafanadb.fem_job ADD COLUMN IF NOT EXISTS points_done INTEGER NOT NULL DEFAULT 0,
		ADD COLUMN IF NOT EXISTS points_total INTEGER NOT NULL DEFAULT 0,
		ADD COLUMN IF NOT EXISTS partial_done INTEGER NOT NULL DEFAULT 0`
	);
	// where a queued job is: its input being saved ('input'), waiting for the dispatcher ('waiting') or in FEM_JOBS
	// ('sent'; the jobs of the first design were all sent)
	await pool.query(
		`ALTER TABLE grafanadb.fem_job ADD COLUMN IF NOT EXISTS dispatch VARCHAR(10) NOT NULL DEFAULT 'sent',
		ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ`
	);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_fem_job_org_state ON grafanadb.fem_job (org_id, state)`);
	await pool.query(
		`CREATE INDEX IF NOT EXISTS idx_fem_job_active ON grafanadb.fem_job (dispatch, created_at)
		WHERE state IN ('queued', 'running')`
	);
	await pool.query(
		`CREATE INDEX IF NOT EXISTS idx_fem_job_group_created ON grafanadb.fem_job (group_id, created_at DESC)`
	);
	await pool.query(
		`CREATE INDEX IF NOT EXISTS idx_fem_job_twin_created ON grafanadb.fem_job (digital_twin_id, created_at DESC)`
	);
	// the log of the calculation, a row per event that brings lines of it; the key makes an event that arrives twice
	// change nothing
	await pool.query(
		`CREATE TABLE IF NOT EXISTS grafanadb.fem_job_log (
			id BIGSERIAL,
			job_id VARCHAR(64) NOT NULL,
			attempt INTEGER NOT NULL,
			line_from INTEGER NOT NULL,
			lines JSONB NOT NULL,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			PRIMARY KEY (job_id, attempt, line_from),
			CONSTRAINT fk_fem_job_log_job FOREIGN KEY(job_id) REFERENCES grafanadb.fem_job(id) ON DELETE CASCADE
		)`
	);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_fem_job_log_created ON grafanadb.fem_job_log (created_at)`);
};

// The usage table, in the metrics database (eventHistory.ts runs it with the other histories, in one replica)
export const FEM_RUNNER_USAGE_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS iot_data.fem_runner_usage (
		time            TIMESTAMPTZ      NOT NULL,
		job_id          VARCHAR(64)      NOT NULL,
		kind            VARCHAR(20)      NOT NULL,
		status          VARCHAR(20)      NOT NULL,
		org_id          BIGINT           NOT NULL,
		group_id        BIGINT           NOT NULL,
		asset_id        BIGINT,
		digital_twin_id BIGINT,
		source          VARCHAR(20)      NOT NULL DEFAULT '',
		node_uid        VARCHAR(40)      NOT NULL DEFAULT '',
		user_name       VARCHAR(190)     NOT NULL DEFAULT '',
		pool            VARCHAR(40)      NOT NULL DEFAULT '',
		replica         VARCHAR(190)     NOT NULL DEFAULT '',
		attempts        INTEGER          NOT NULL DEFAULT 1,
		cpu_seconds     DOUBLE PRECISION NOT NULL DEFAULT 0,
		wall_seconds    DOUBLE PRECISION NOT NULL DEFAULT 0,
		peak_memory_mb  INTEGER          NOT NULL DEFAULT 0,
		result_bytes    BIGINT           NOT NULL DEFAULT 0
	)`,
	`SELECT create_hypertable('iot_data.fem_runner_usage', 'time', chunk_time_interval => INTERVAL '30 days', if_not_exists => TRUE)`,
	`CREATE INDEX IF NOT EXISTS idx_fem_runner_usage_org ON iot_data.fem_runner_usage (org_id, time DESC)`,
];

export interface IFemRunnerSettings {
	monthlyCpuSeconds: number; // 0: no limit
	maxRunningOrg: number; // 0: that of its pool
	maxRunningGroup: number;
	pool: string; // "": the shared pool
}

export const getFemRunnerSettings = async (orgId: number): Promise<IFemRunnerSettings> => {
	const result = await readQuery(
		`SELECT fem_monthly_cpu_seconds, fem_max_running_org, fem_max_running_group, fem_pool FROM grafanadb.org WHERE id = $1`,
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
		!(typeof s.pool === "string" && FEM_POOL_NAME.test(s.pool) && s.pool !== FEM_CFD_POOL && s.pool !== "shared")
	) {
		return "femPool is the name of an exclusive pool (lowercase letters, digits, _ and -, at most 40; not shared nor cfd), or empty for the shared one";
	}
	return null;
};

export const updateFemRunnerSettings = async (orgId: number, s: Partial<IFemRunnerSettings>): Promise<void> => {
	await pool.query(
		`UPDATE grafanadb.org SET fem_monthly_cpu_seconds = COALESCE($1, fem_monthly_cpu_seconds),
		fem_max_running_org = COALESCE($2, fem_max_running_org), fem_max_running_group = COALESCE($3, fem_max_running_group),
		fem_pool = COALESCE($4, fem_pool) WHERE id = $5`,
		[s.monthlyCpuSeconds ?? null, s.maxRunningOrg ?? null, s.maxRunningGroup ?? null, s.pool ?? null, orgId]
	);
};

export interface IFemJobRow {
	id: string;
	orgId: number;
	groupId: number;
	digitalTwinId: number | null;
	assetId: number | null;
	kind: FemJobKind;
	state: string;
	attempt: number;
	source: FemJobSource;
	nodeUid: string;
	userName: string;
	pool: string;
	slide: string;
	fem: string;
	byEditor: boolean;
	streamSeq: number | null;
	maxSeconds: number;
	cpuSeconds: number;
	wallSeconds: number;
	peakMemoryMb: number;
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
	createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
	updatedAt: string;
}

const JOB_COLUMNS = `id, org_id AS "orgId", group_id AS "groupId", digital_twin_id AS "digitalTwinId", asset_id AS "assetId",
	kind, state, attempt, source, node_uid AS "nodeUid", user_name AS "userName", pool, slide, fem, by_editor AS "byEditor",
	stream_seq AS "streamSeq", max_seconds AS "maxSeconds", cpu_seconds AS "cpuSeconds", wall_seconds AS "wallSeconds",
	peak_memory_mb AS "peakMemoryMb", replica, log, error, warnings, files, set_name AS "setName",
	result_bytes AS "resultBytes", saved_to_slide AS "savedToSlide", save_error AS "saveError",
	cancel_requested AS "cancelRequested", dispatch, points_done AS "pointsDone", points_total AS "pointsTotal",
	partial_done AS "partialDone", created_at AS "createdAt", started_at AS "startedAt", finished_at AS "finishedAt", updated_at AS "updatedAt"`;

const toJob = (row: Record<string, unknown>): IFemJobRow =>
	({
		...row,
		orgId: Number(row.orgId),
		groupId: Number(row.groupId),
		digitalTwinId: row.digitalTwinId === null ? null : Number(row.digitalTwinId),
		assetId: row.assetId === null ? null : Number(row.assetId),
		streamSeq: row.streamSeq === null ? null : Number(row.streamSeq),
		resultBytes: Number(row.resultBytes),
	} as IFemJobRow);

// From the write pool: a job is read right after the events change it
export const getFemJob = async (groupId: number, jobId: string): Promise<IFemJobRow | null> => {
	const result = await pool.query(`SELECT ${JOB_COLUMNS} FROM grafanadb.fem_job WHERE id = $1 AND group_id = $2`, [
		jobId,
		groupId,
	]);
	return result.rows[0] ? toJob(result.rows[0]) : null;
};

export const getFemJobById = async (jobId: string): Promise<IFemJobRow | null> => {
	const result = await pool.query(`SELECT ${JOB_COLUMNS} FROM grafanadb.fem_job WHERE id = $1`, [jobId]);
	return result.rows[0] ? toJob(result.rows[0]) : null;
};

export const listFemJobs = async (
	groupId: number,
	digitalTwinId: number | null,
	limit: number
): Promise<IFemJobRow[]> => {
	const result = await pool.query(
		`SELECT ${JOB_COLUMNS} FROM grafanadb.fem_job WHERE group_id = $1 AND ($2::bigint IS NULL OR digital_twin_id = $2)
		ORDER BY created_at DESC LIMIT $3`,
		[groupId, digitalTwinId, limit]
	);
	return result.rows.map(toJob);
};

export interface INewFemJob {
	id: string;
	orgId: number;
	groupId: number;
	digitalTwinId: number | null;
	assetId: number | null;
	kind: FemJobKind;
	source: FemJobSource;
	nodeUid: string;
	userName: string;
	slide: string;
	fem: string;
	byEditor: boolean;
	maxSeconds: number;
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
		await client.query(`SELECT pg_advisory_xact_lock(hashtext('fem_job'), $1::int)`, [job.orgId]);
		const settings = await client.query(
			`SELECT fem_monthly_cpu_seconds, fem_pool FROM grafanadb.org WHERE id = $1`,
			[job.orgId]
		);
		const s = settings.rows[0] ?? {};
		const usage = await client.query(
			`SELECT COALESCE(SUM(cpu_seconds) FILTER (WHERE finished_at IS NULL OR finished_at >= ${MONTH_START_SQL}), 0) AS cpu,
			COUNT(*) FILTER (WHERE state = 'queued' AND dispatch <> 'sent') AS waiting
			FROM grafanadb.fem_job WHERE org_id = $1`,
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
		// the jobs cfd_wind go to the replicas of CFD, whatever the pool of the organization
		const jobPool =
			job.kind === "cfd_wind"
				? FEM_CFD_POOL
				: typeof s.fem_pool === "string" && s.fem_pool !== ""
				? s.fem_pool
				: "shared";
		await client.query(
			`INSERT INTO grafanadb.fem_job (id, org_id, group_id, digital_twin_id, asset_id, kind, source, node_uid, user_name,
			pool, slide, fem, by_editor, max_seconds, dispatch) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'input')`,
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
	await pool.query(`UPDATE grafanadb.fem_job SET dispatch = 'waiting' WHERE id = $1 AND dispatch = 'input'`, [jobId]);
};

// Takes a waiting job to send it (false: it was cancelled or taken meanwhile)
export const claimFemJobDispatch = async (jobId: string): Promise<boolean> => {
	const result = await pool.query(
		`UPDATE grafanadb.fem_job SET dispatch = 'sent', dispatched_at = NOW(), updated_at = NOW()
		WHERE id = $1 AND state = 'queued' AND dispatch = 'waiting' AND NOT cancel_requested RETURNING id`,
		[jobId]
	);
	return (result.rowCount ?? 0) > 0;
};

// Cancels a job that is not in FEM_JOBS yet (false: it was sent meanwhile, or it ended)
export const cancelWaitingFemJob = async (jobId: string): Promise<boolean> => {
	const result = await pool.query(
		`UPDATE grafanadb.fem_job SET state = 'cancelled', state_rank = 4, finished_at = NOW(), updated_at = NOW()
		WHERE id = $1 AND state = 'queued' AND dispatch <> 'sent' RETURNING id`,
		[jobId]
	);
	return (result.rowCount ?? 0) > 0;
};

export const setFemJobSeq = async (jobId: string, seq: number): Promise<void> => {
	await pool.query(`UPDATE grafanadb.fem_job SET stream_seq = $2 WHERE id = $1`, [jobId, seq]);
};

// A job that ends here, not in a replica: it never reached the queue, or it was cancelled while queued
export const endFemJob = async (jobId: string, state: "failed" | "cancelled", error: string): Promise<boolean> => {
	const result = await pool.query(
		`UPDATE grafanadb.fem_job SET state = $2, state_rank = 4, error = $3, finished_at = NOW(), updated_at = NOW()
		WHERE id = $1 AND state = 'queued' RETURNING id`,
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
		`UPDATE grafanadb.fem_job SET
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
		]
	);
	if ((result.rowCount ?? 0) === 0) return null;
	await pool.query(
		`UPDATE grafanadb.fem_job SET cpu_seconds = (SELECT COALESCE(SUM(value::float8), 0) FROM jsonb_each_text(attempt_cpu))
		WHERE id = $1`,
		[e.jobId]
	);
	return getFemJobById(e.jobId);
};

// Marks the end of a job as handled (its usage written, its results saved): true only the first time
export const claimFemJobEnd = async (jobId: string): Promise<boolean> => {
	const result = await pool.query(
		`UPDATE grafanadb.fem_job SET ended = true WHERE id = $1 AND NOT ended AND state IN ('done', 'failed', 'cancelled', 'timeout')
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
		`UPDATE grafanadb.fem_job SET partial_done = GREATEST(partial_done, $2), updated_at = NOW() WHERE id = $1`,
		[jobId, done]
	);
};

// The jobs not ended of a digital twin, or (null) of the digital twins that no longer exist (deleted with their asset,
// group or organization: the table keeps their id)
export const activeFemJobsOfDigitalTwin = async (digitalTwinId: number | null): Promise<IFemJobRow[]> => {
	const result = await pool.query(
		`SELECT ${JOB_COLUMNS} FROM grafanadb.fem_job j WHERE state IN ('queued', 'running') AND digital_twin_id IS NOT NULL
		AND ${digitalTwinId === null ? "NOT EXISTS (SELECT 1 FROM grafanadb.digital_twin d WHERE d.id = j.digital_twin_id)" : "digital_twin_id = $1"}
		ORDER BY created_at LIMIT 200`,
		digitalTwinId === null ? [] : [digitalTwinId]
	);
	return result.rows.map(toJob);
};

export const requestFemJobCancel = async (jobId: string): Promise<void> => {
	await pool.query(`UPDATE grafanadb.fem_job SET cancel_requested = true, updated_at = NOW() WHERE id = $1`, [jobId]);
};

export const setFemJobSaved = async (jobId: string, saved: boolean, saveError: string): Promise<void> => {
	await pool.query(
		`UPDATE grafanadb.fem_job SET saved_to_slide = $2, save_error = $3, updated_at = NOW() WHERE id = $1`,
		[jobId, saved, saveError.slice(0, 2000)]
	);
};

export const insertFemRunnerUsage = async (job: IFemJobRow): Promise<void> => {
	await timescaledb_pool.query(
		`INSERT INTO iot_data.fem_runner_usage (time, job_id, kind, status, org_id, group_id, asset_id, digital_twin_id, source,
		node_uid, user_name, pool, replica, attempts, cpu_seconds, wall_seconds, peak_memory_mb, result_bytes)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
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
		]
	);
};

// The log of a job: what the replicas tell of its calculation, line by line (docs/fem_runner.md, 9.5)
export const FEM_JOB_LOG_DAYS = 30;
const LOG_MAX_CHUNKS = 5000;

export interface IFemJobLogChunk {
	id: number;
	attempt: number;
	from: number; // the number of its first line in the attempt
	lines: string[];
}

export const addFemJobLog = async (e: IFemJobEvent): Promise<void> => {
	if (!e.lines?.length) return;
	// PostgreSQL does not take the character 0
	const lines = e.lines.slice(0, 1000).map((l) => l.split("\u0000").join("").slice(0, 1000));
	await pool.query(
		`INSERT INTO grafanadb.fem_job_log (job_id, attempt, line_from, lines) VALUES ($1, $2, $3, $4::jsonb)
		ON CONFLICT DO NOTHING`,
		[e.jobId, e.attempt, e.linesFrom ?? 0, JSON.stringify(lines)]
	);
};

// the parts of the log that came after the part `after` (0: all, at most the last LOG_MAX_CHUNKS), as they came
export const getFemJobLog = async (jobId: string, after: number): Promise<IFemJobLogChunk[]> => {
	const result = await pool.query(
		`SELECT id, attempt, line_from AS "from", lines FROM (
			SELECT * FROM grafanadb.fem_job_log WHERE job_id = $1 AND id > $2 ORDER BY id DESC LIMIT $3
		) AS latest ORDER BY id`,
		[jobId, after, LOG_MAX_CHUNKS]
	);
	return result.rows.map((row) => ({ ...row, id: Number(row.id) } as IFemJobLogChunk));
};

export const removeOldFemJobLogs = async (): Promise<void> => {
	await pool.query(`DELETE FROM grafanadb.fem_job_log WHERE created_at < NOW() - make_interval(days => $1)`, [
		FEM_JOB_LOG_DAYS,
	]);
};
