// The dispatcher of the FEM jobs (docs/fem_runner.md, 6.3). The queue has no limit: what is limited is how many
// replicas of fem_runner each organization and group use at once. JetStream does not know whose a message is, so the
// jobs wait in grafanadb.fem_job (dispatch 'waiting') and one replica of admin_api, the one that holds the dispatcher's
// advisory lock, publishes in FEM_JOBS those that fit in the limits of the jobs running (sent and not ended). Among
// those that fit, the organizations take turns (the one with fewest running first; within each, by arrival).
//
// The limits of an organization and of its groups:
// - shared pool: 2 and 1 (the account will have its own, 4, when there are accounts: docs/arquitectura_cuentas.md);
// - exclusive pool: half of the most replicas of the pool for each organization (all of them when the pool has only
//   one organization) and a quarter for each group, at least 1. The most replicas of a pool are those of its definition
//   in the KV FEM_POOLS (the platform's, future autoscaling) or else those that announce themselves in FEM_RUNNERS.
// fem_max_running_org and fem_max_running_group of the organization (not 0) replace them.
import { PoolClient } from "pg";
import pool from "../../config/dbconfig";
import natsClient from "../../config/natsConfig";
import { logger } from "../../config/winston";
import { endFemJob, claimFemJobDispatch, getFemJobById, setFemJobSeq } from "./femJobDAL";
import { FEM_JOBS_STREAM, femJobFolder, femJobMessage } from "./femJobService";
import { FEM_CFD_POOL, IPoolSize, IWaitingJob, pickFemJobs, runningKey } from "./femJobTurns";

// the KV stores of the pools: their definitions (the platform's, none yet) and the replicas that announce themselves
// (images/fem_runner/announce.go)
export const FEM_POOLS_KV = "FEM_POOLS";
export const FEM_RUNNERS_KV = "FEM_RUNNERS";

// how often the dispatcher looks, besides when a job arrives or ends in this replica
const PASS_MS = 3000;
// a job sent but not acknowledged by FEM_JOBS (a replica of admin_api that stopped in between) is sent again after this
const RESEND_MS = 60_000;
// the most waiting jobs looked at in a pass
const MAX_LOOKED = 5000;
// how often the jobs sent are looked for lost ones, and how long a job must have been silent (no event) to be lost: its
// replica takes the message out of FEM_JOBS and stops announcing it just before it tells the end
const LOST_EVERY_MS = 30_000;
const LOST_SILENT_MS = 120_000;
// the most jobs sent looked at in a look for lost ones
const LOST_LOOKED = 50;
export const LOST_ERROR =
	"Lost: no replica of fem_runner has it and its end was not heard (admin_api was down or could not apply its events)";

export const NOT_DEPLOYED = "The FEM runner is not deployed in this platform: long calculations cannot be queued";
export const NO_CFD =
	"The platform has no fem_runner_cfd service (OpenFOAM): the wind around buildings cannot be calculated. The platform administrator turns it on with osi4iot service fem_cfd on";

// Whether a replica of CFD announces itself (keys cfd.<replica> in FEM_RUNNERS), looked at most once a minute
let cfdSeenAt = 0;
export const femCfdDeployed = async (): Promise<boolean> => {
	if (Date.now() - cfdSeenAt < 60_000) return true;
	try {
		const kv = await natsClient.getJetStream().views.kv(FEM_RUNNERS_KV, { bindOnly: true });
		for await (const key of await kv.keys()) {
			if (key.startsWith(`${FEM_CFD_POOL}.`)) {
				cfdSeenAt = Date.now();
				return true;
			}
		}
	} catch {
		// none announced
	}
	return false;
};

// The most replicas of each exclusive pool and how many organizations use it
const poolSizes = async (): Promise<Map<string, IPoolSize>> => {
	const sizes = new Map<string, IPoolSize>();
	const orgs = await pool.query(
		`SELECT fem_pool AS pool, COUNT(*) AS orgs FROM grafanadb.org WHERE fem_pool <> '' GROUP BY fem_pool`
	);
	orgs.rows.forEach((r) => sizes.set(r.pool, { maxReplicas: 0, orgs: Number(r.orgs) }));
	const js = natsClient.getJetStream();
	// the definitions of the pools (written by the platform; none until there is autoscaling)
	try {
		const kv = await js.views.kv(FEM_POOLS_KV, { bindOnly: true });
		for (const name of sizes.keys()) {
			const entry = await kv.get(name);
			if (!entry || entry.operation !== "PUT") continue;
			const max = Number(entry.json<{ maxReplicas?: unknown }>().maxReplicas);
			const size = sizes.get(name);
			if (size && Number.isSafeInteger(max) && max > 0) size.maxReplicas = max;
		}
	} catch {
		// no definitions
	}
	// the replicas that announce themselves (keys <pool>.<replica>)
	try {
		const kv = await js.views.kv(FEM_RUNNERS_KV, { bindOnly: true });
		const live = new Map<string, number>();
		for await (const key of await kv.keys()) {
			const name = key.slice(0, key.indexOf("."));
			live.set(name, (live.get(name) ?? 0) + 1);
		}
		sizes.forEach((size, name) => {
			if (size.maxReplicas === 0) size.maxReplicas = live.get(name) ?? 0;
		});
	} catch {
		// none announced
	}
	sizes.forEach((size) => {
		if (size.maxReplicas === 0) size.maxReplicas = 1;
	});
	return sizes;
};

// Whether a replica of fem_runner says that it is calculating the job (its announcement in FEM_RUNNERS)
export const femJobAnnounced = async (jobId: string): Promise<boolean> => {
	const kv = await natsClient.getJetStream().views.kv(FEM_RUNNERS_KV, { bindOnly: true });
	for await (const key of await kv.keys()) {
		const entry = await kv.get(key);
		if (entry?.operation === "PUT" && entry.json<{ jobId?: unknown }>().jobId === jobId) return true;
	}
	return false;
};

// Whether a job sent to FEM_JOBS (streamSeq: its message) is neither there nor in a replica: a replica keeps the message
// until the job ends, and says what it calculates in FEM_RUNNERS. false when it cannot be told (without NATS).
export const femJobLost = async (jobId: string, streamSeq: number | null): Promise<boolean> => {
	// without its place in the stream, it may still be in it (sent, but not acknowledged)
	if (streamSeq === null) return false;
	try {
		try {
			await natsClient.getJetStreamManager().streams.getMessage(FEM_JOBS_STREAM, { seq: streamSeq });
			return false; // still queued, or being calculated
		} catch (error) {
			if (!/no message found|not found/i.test((error as Error).message ?? "")) return false;
		}
		return !(await femJobAnnounced(jobId));
	} catch {
		return false;
	}
};

// Ends the jobs sent that are lost (femJobLost) and silent for LOST_SILENT_MS: nothing else would end them, and they
// would hold their places in the limits for ever.
let lostLookedAt = 0;
const endLostJobs = async (): Promise<void> => {
	if (Date.now() - lostLookedAt < LOST_EVERY_MS) return;
	lostLookedAt = Date.now();
	const sent = await pool.query(
		`SELECT id, stream_seq AS "streamSeq" FROM grafanadb.fem_job WHERE dispatch = 'sent' AND state IN ('queued', 'running')
		AND stream_seq IS NOT NULL AND updated_at < NOW() - make_interval(secs => $1) ORDER BY updated_at LIMIT $2`,
		[LOST_SILENT_MS / 1000, LOST_LOOKED]
	);
	for (const r of sent.rows) {
		const id = String(r.id);
		if (!(await femJobLost(id, Number(r.streamSeq)))) continue;
		if (await endFemJob(id, "failed", LOST_ERROR)) {
			logger.log("warn", `The FEM job ${id} was lost: it is ended as failed`);
			await onJobEnded(id);
		}
	}
};

const toWaiting = (r: Record<string, unknown>): IWaitingJob => ({
	id: String(r.id),
	orgId: Number(r.orgId),
	groupId: Number(r.groupId),
	pool: String(r.pool),
	maxRunningOrg: Number(r.maxRunningOrg) || 0,
	maxRunningGroup: Number(r.maxRunningGroup) || 0,
});

// Publishes a job in FEM_JOBS (its id is the message id: one sent twice is kept once) and keeps its sequence
const sendFemJob = async (jobId: string): Promise<void> => {
	const job = await getFemJobById(jobId);
	if (!job) return;
	const group = await pool.query(`SELECT group_uid AS "groupUid" FROM grafanadb.group WHERE id = $1`, [job.groupId]);
	const groupUid = String(group.rows[0]?.groupUid ?? "");
	const subject =
		job.pool === "shared"
			? `femjobs.shared.org_${job.orgId}`
			: job.pool === FEM_CFD_POOL
			? `femjobs.cfd.org_${job.orgId}`
			: `femjobs.pool.${job.pool}.org_${job.orgId}`;
	const message = femJobMessage(job, groupUid, femJobFolder(job.orgId, job.groupId, job.id));
	try {
		const ack = await natsClient
			.getJetStream()
			.publish(subject, natsClient.getStringCodec().encode(JSON.stringify(message)), {
				msgID: job.id,
				expect: { streamName: FEM_JOBS_STREAM },
			});
		await setFemJobSeq(job.id, ack.seq);
		// cancelled while it was being sent: it leaves the queue at once (a replica that took it is told when it starts)
		const now = await getFemJobById(job.id);
		if (now?.cancelRequested && now.state === "queued") {
			const removed = await natsClient
				.getJetStreamManager()
				.streams.deleteMessage(FEM_JOBS_STREAM, ack.seq, false)
				.catch((): boolean => false);
			if (removed && (await endFemJob(job.id, "cancelled", ""))) await onJobEnded(job.id);
		}
	} catch (error) {
		const reason = (error as Error).message ?? String(error);
		if (/stream not found|expected stream|no responders/i.test(reason)) {
			logger.log("error", `The FEM job ${job.id} could not be queued: ${reason}`);
			if (await endFemJob(job.id, "failed", NOT_DEPLOYED)) await onJobEnded(job.id);
			return;
		}
		// sent again in a later pass (dispatched without a sequence)
		logger.log("warn", `The FEM job ${job.id} could not be sent yet: ${reason}`);
	}
};

// what follows the end of a job that ends here (femJobEvents.ts sets it, to avoid an import cycle)
let onJobEndedHandler: ((jobId: string) => Promise<void>) | null = null;
export const setFemJobEndHandler = (fn: (jobId: string) => Promise<void>): void => {
	onJobEndedHandler = fn;
};
const onJobEnded = async (jobId: string): Promise<void> => {
	if (onJobEndedHandler) await onJobEndedHandler(jobId);
};

// what cancels the jobs of the digital twins that no longer exist (femJobEvents.ts sets it, to avoid an import cycle):
// a twin deleted with its asset, group or organization leaves its jobs in the table, which must not go on nor wait
let orphansHandler: (() => Promise<number>) | null = null;
export const setFemJobOrphansHandler = (fn: () => Promise<number>): void => {
	orphansHandler = fn;
};
let orphansLookedAt = 0;
const cancelOrphanJobs = async (): Promise<void> => {
	if (!orphansHandler || Date.now() - orphansLookedAt < LOST_EVERY_MS) return;
	orphansLookedAt = Date.now();
	const n = await orphansHandler();
	if (n > 0) logger.log("info", `${n} FEM job(s) of digital twins that no longer exist cancelled`);
};

// One look: ends the lost jobs and those of digital twins deleted, sends again those sent without an answer, then those
// whose turn it is
const pass = async (): Promise<void> => {
	await endLostJobs();
	await cancelOrphanJobs();
	const lost = await pool.query(
		`SELECT id FROM grafanadb.fem_job WHERE state = 'queued' AND dispatch = 'sent' AND stream_seq IS NULL AND attempt = 0
		AND dispatched_at < NOW() - make_interval(secs => $1)`,
		[RESEND_MS / 1000]
	);
	for (const r of lost.rows) await sendFemJob(String(r.id));

	const waiting = await pool.query(
		`SELECT j.id, j.org_id AS "orgId", j.group_id AS "groupId", j.pool, o.fem_max_running_org AS "maxRunningOrg",
		o.fem_max_running_group AS "maxRunningGroup" FROM grafanadb.fem_job j JOIN grafanadb.org o ON o.id = j.org_id
		WHERE j.state = 'queued' AND j.dispatch = 'waiting' AND NOT j.cancel_requested ORDER BY j.created_at, j.id LIMIT $1`,
		[MAX_LOOKED]
	);
	if (waiting.rows.length === 0) return;
	const running = await pool.query(
		`SELECT org_id AS "orgId", group_id AS "groupId", pool, COUNT(*) AS n FROM grafanadb.fem_job
		WHERE dispatch = 'sent' AND state IN ('queued', 'running') GROUP BY org_id, group_id, pool`
	);
	// by pool: each one has its own replicas (runningKey)
	const runningOrg = new Map<string, number>();
	const runningGroup = new Map<string, number>();
	running.rows.forEach((r) => {
		const n = Number(r.n);
		const orgKey = runningKey(String(r.pool), Number(r.orgId));
		const groupKey = runningKey(String(r.pool), Number(r.groupId));
		runningOrg.set(orgKey, (runningOrg.get(orgKey) ?? 0) + n);
		runningGroup.set(groupKey, (runningGroup.get(groupKey) ?? 0) + n);
	});
	const jobs = waiting.rows.map(toWaiting);
	const sizes = jobs.some((job) => job.pool !== "shared" && job.pool !== FEM_CFD_POOL)
		? await poolSizes()
		: new Map<string, IPoolSize>();
	for (const job of pickFemJobs(jobs, runningOrg, runningGroup, sizes)) {
		if (await claimFemJobDispatch(job.id)) await sendFemJob(job.id);
	}
};

// The dispatcher's lock, held by a connection of its own while this replica dispatches
let leader: PoolClient | null = null;

const dropLeadership = (): void => {
	if (!leader) return;
	const client = leader;
	leader = null;
	client.release(true);
};

const isLeader = async (): Promise<boolean> => {
	if (leader) {
		try {
			await leader.query("SELECT 1");
			return true;
		} catch {
			dropLeadership();
		}
	}
	const client = await pool.connect();
	try {
		const result = await client.query(`SELECT pg_try_advisory_lock(hashtext('fem_job_dispatcher')) AS ok`);
		if (result.rows[0]?.ok === true) {
			client.on("error", () => dropLeadership());
			leader = client;
			logger.log("info", "This replica dispatches the FEM jobs");
			return true;
		}
	} catch {
		// tried again in the next pass
	}
	client.release();
	return false;
};

let passing = false;
let again = false;

// Looks now, in the replica that dispatches (a job that arrived or ended here); the others wait for its next pass
export const kickFemDispatcher = (): void => {
	if (passing) {
		again = true;
		return;
	}
	passing = true;
	void (async () => {
		try {
			do {
				again = false;
				if (!natsClient.isClientConnected() || !(await isLeader())) break;
				await pass();
			} while (again);
		} catch (error) {
			logger.log("error", `The FEM dispatcher failed: ${(error as Error).message}`);
		} finally {
			passing = false;
		}
	})();
};

export const startFemDispatcher = (): void => {
	setInterval(kickFemDispatcher, PASS_MS).unref();
	kickFemDispatcher();
};
