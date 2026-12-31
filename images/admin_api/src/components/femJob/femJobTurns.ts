import type { Id } from "../../types/id";
// Whose turn it is: the decision of the dispatcher of the FEM jobs (femJobDispatcher.ts, docs/fem_runner.md 6.3),
// without the database or NATS.

export const SHARED_MAX_RUNNING_ORG = 2;
export const SHARED_MAX_RUNNING_GROUP = 1;

// The jobs whose turns are counted apart: those cfd_wind (hours of OpenFOAM), those that mesh or read a FEM model (minutes,
// which somebody waits for) and the others
export type JobLine = "" | "cfd" | "prepare";
export const lineOf = (kind: unknown): JobLine => (kind === "cfd_wind" ? "cfd" : kind === "prepare" ? "prepare" : "");

export interface IWaitingJob {
	id: string;
	orgId: Id;
	groupId: Id;
	pool: string;
	line: JobLine;
	maxRunningOrg: number; // 0: that of the pool
	maxRunningGroup: number;
}

export interface IPoolSize {
	maxReplicas: number; // the most replicas of the pool
	orgs: number; // the organizations that use it
}

// The limits of an organization and of each of its groups in a pool
export const runningLimits = (job: IWaitingJob, size: IPoolSize | undefined): { org: number; group: number } => {
	if (job.pool === "shared") {
		return {
			org: job.maxRunningOrg || SHARED_MAX_RUNNING_ORG,
			group: job.maxRunningGroup || SHARED_MAX_RUNNING_GROUP,
		};
	}
	const replicas = Math.max(1, size?.maxReplicas ?? 1);
	const alone = (size?.orgs ?? 1) <= 1;
	return {
		org: job.maxRunningOrg || (alone ? replicas : Math.max(1, Math.floor(replicas / 2))),
		group: job.maxRunningGroup || Math.max(1, Math.floor(replicas / 4)),
	};
};

// The most jobs cfd_wind that a pool calculates at once: all its replicas but one, which is left for the short jobs, or
// the only one there is
export const maxRunningCfd = (size: IPoolSize | undefined): number => Math.max(1, (size?.maxReplicas ?? 1) - 1);

// The key of the jobs running of an organization or a group in a pool: each pool has its own replicas, so its limits
// count only its own jobs; and those of each line are counted apart (an hour of OpenFOAM does not hold back the flood of the
// same group, nor a long calculation the mesh of a model)
export const runningKey = (pool: string, line: JobLine, id: Id): string => `${pool}${line ? `:${line}` : ""}/${id}`;

// Which waiting jobs (in order of arrival) to send now, in the order to send them, given those running of each
// organization and group in each pool (runningKey), and those cfd_wind of each pool. Pure: the whole decision of the
// dispatcher.
export const pickFemJobs = (
	waiting: IWaitingJob[],
	runningOrg: Map<string, number>,
	runningGroup: Map<string, number>,
	runningCfd: Map<string, number>,
	sizes: Map<string, IPoolSize>
): IWaitingJob[] => {
	const org = new Map(runningOrg);
	const group = new Map(runningGroup);
	const cfd = new Map(runningCfd);
	const byOrg = new Map<Id, IWaitingJob[]>();
	waiting.forEach((job) => {
		const list = byOrg.get(job.orgId) ?? [];
		list.push(job);
		byOrg.set(job.orgId, list);
	});
	const arrival = new Map(waiting.map((job, i) => [job.id, i]));
	const picked: IWaitingJob[] = [];
	// the jobs of an organization running in all the pools: who goes first
	const total = (orgId: Id): number => {
		let n = 0;
		org.forEach((v, k) => {
			if (k.endsWith(`/${orgId}`)) n += v;
		});
		return n;
	};
	for (;;) {
		let best: { job: IWaitingJob; running: number; index: number } | null = null;
		for (const [orgId, list] of byOrg) {
			const running = total(orgId);
			// the first job of the organization whose pool and group fit (one full group or pool does not stop the others)
			const index = list.findIndex((candidate) => {
				const size = sizes.get(candidate.pool);
				const limits = runningLimits(candidate, size);
				return (
					(org.get(runningKey(candidate.pool, candidate.line, orgId)) ?? 0) < limits.org &&
					(group.get(runningKey(candidate.pool, candidate.line, candidate.groupId)) ?? 0) < limits.group &&
					(candidate.line !== "cfd" || (cfd.get(candidate.pool) ?? 0) < maxRunningCfd(size))
				);
			});
			if (index < 0) continue;
			const job = list[index];
			const order = arrival.get(job.id) ?? 0;
			if (
				!best ||
				running < best.running ||
				(running === best.running && order < (arrival.get(best.job.id) ?? 0))
			)
				best = { job, running, index };
		}
		if (!best) return picked;
		picked.push(best.job);
		byOrg.get(best.job.orgId)?.splice(best.index, 1);
		const orgKey = runningKey(best.job.pool, best.job.line, best.job.orgId);
		const groupKey = runningKey(best.job.pool, best.job.line, best.job.groupId);
		org.set(orgKey, (org.get(orgKey) ?? 0) + 1);
		group.set(groupKey, (group.get(groupKey) ?? 0) + 1);
		if (best.job.line === "cfd") cfd.set(best.job.pool, (cfd.get(best.job.pool) ?? 0) + 1);
	}
};
