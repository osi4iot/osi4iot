// Whose turn it is: the decision of the dispatcher of the FEM jobs (femJobDispatcher.ts, docs/fem_runner.md 6.3),
// without the database or NATS.

export const SHARED_MAX_RUNNING_ORG = 2;
// the pool of the replicas of CFD (fem_runner_cfd), which calculate the jobs cfd_wind of every organization with the
// limits of the shared pool: not the name of an exclusive pool
export const FEM_CFD_POOL = "cfd";
export const SHARED_MAX_RUNNING_GROUP = 1;

export interface IWaitingJob {
	id: string;
	orgId: number;
	groupId: number;
	pool: string;
	maxRunningOrg: number; // 0: that of the pool
	maxRunningGroup: number;
}

export interface IPoolSize {
	maxReplicas: number; // the most replicas of the pool
	orgs: number; // the organizations that use it
}

// The limits of an organization and of each of its groups in a pool
export const runningLimits = (job: IWaitingJob, size: IPoolSize | undefined): { org: number; group: number } => {
	// the replicas of CFD (cfd_wind), with the limits of the shared pool
	if (job.pool === "shared" || job.pool === FEM_CFD_POOL) {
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

// Which waiting jobs (in order of arrival) to send now, in the order to send them, given those running of each
// organization and group. Pure: the whole decision of the dispatcher.
export const pickFemJobs = (
	waiting: IWaitingJob[],
	runningOrg: Map<number, number>,
	runningGroup: Map<number, number>,
	sizes: Map<string, IPoolSize>
): IWaitingJob[] => {
	const org = new Map(runningOrg);
	const group = new Map(runningGroup);
	const byOrg = new Map<number, IWaitingJob[]>();
	waiting.forEach((job) => {
		const list = byOrg.get(job.orgId) ?? [];
		list.push(job);
		byOrg.set(job.orgId, list);
	});
	const arrival = new Map(waiting.map((job, i) => [job.id, i]));
	const picked: IWaitingJob[] = [];
	for (;;) {
		let best: { job: IWaitingJob; running: number; index: number } | null = null;
		for (const [orgId, list] of byOrg) {
			const running = org.get(orgId) ?? 0;
			// the first job of the organization whose group fits (one full group does not stop the others)
			const index = list.findIndex((candidate) => {
				const limits = runningLimits(candidate, sizes.get(candidate.pool));
				return running < limits.org && (group.get(candidate.groupId) ?? 0) < limits.group;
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
		org.set(best.job.orgId, (org.get(best.job.orgId) ?? 0) + 1);
		group.set(best.job.groupId, (group.get(best.job.groupId) ?? 0) + 1);
	}
};
