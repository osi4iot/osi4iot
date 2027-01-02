// The events of the FEM jobs (docs/fem_runner.md): the replicas of fem_runner publish them in the stream FEM_JOB_EVENTS,
// subject femjob.Group_<groupUid>.Twin_<digitalTwinId>.Job_<jobId>, and every replica of admin_api takes them from one durable consumer, so
// that each one is handled once. An event changes the job's row (femJobDAL.applyFemJobEvent); the one that ends a job
// also writes its usage, removes its input and, when it was asked to, saves its results in the slide and tells the
// viewers that show it. A parametric model shown in a slide sends the points done so far as partial sets, which go to
// the slide too, with their status in its manifest.json. The frontend and the FEM job nodes follow the same subjects live.
import type { Id } from "../../types/id";
import { AckPolicy, DeliverPolicy, JsMsg, nanos, RetentionPolicy, StorageType } from "nats";
import { getDigitalTwinByProp, deleteBucketFile } from "../digitalTwin/digitalTwinDAL";
import { getGroupByProp } from "../group/groupDAL";
import { getViewerLayout } from "../viewerLayout/viewerLayoutDAL";
import {
	IFemModelStatus,
	pipelineModelProblem,
	saveSlideFemModel,
	SlideFemModelError,
} from "../digitalTwin/slideFemModel";
import { listObjects, removePrefix } from "../digitalTwin/slideModels";
import { GeoSetError, geoSlideProblem, saveGeoSetFrom } from "../digitalTwin/geoSets";
import { topicNatsSubject } from "../mesurement/measurementDAL";
import natsClient from "../../config/natsConfig";
import pool from "../../config/dbconfig";
import { logger } from "../../config/winston";
import {
	activeFemJobsOfDigitalTwin,
	addFemJobLog,
	applyFemJobEvent,
	claimFemJobEnd,
	FEM_JOB_END_STATES,
	femJobEventProblem,
	getFemJobById,
	IFemJobEvent,
	IFemJobPartial,
	IFemJobRow,
	insertFemRunnerUsage,
	removeOldFemJobLogs,
	setFemJobPartialDone,
	setFemJobSaved,
	withFemJobLock,
} from "./femJobDAL";
import { cancelFemJob, FEM_RUNNER_CANCEL_SUBJECT, femJobFolder, femJobVersion, isGeoJob } from "./femJobService";
import { removeOldVersions } from "../femModel/femModelKept";
import { finishPreparation } from "../femModel/femModelPrepare";
import { removeOldResults, runOfJob } from "../femModel/femModelRuns";
import { kickFemDispatcher, setFemJobEndHandler, setFemJobOrphansHandler, startFemDispatcher } from "./femJobDispatcher";

export const FEM_JOB_EVENTS_STREAM = "FEM_JOB_EVENTS";
const EVENTS_CONSUMER = "admin_api_fem_jobs";
const EVENTS_MAX_AGE_NS = nanos(7 * 24 * 3600 * 1000);

const ensureEventsStream = async (): Promise<void> => {
	const jsm = natsClient.getJetStreamManager();
	const config = {
		name: FEM_JOB_EVENTS_STREAM,
		description: "What the replicas of fem_runner tell of the FEM jobs (docs/fem_runner.md)",
		subjects: ["femjob.>"],
		retention: RetentionPolicy.Limits,
		storage: StorageType.File,
		max_age: EVENTS_MAX_AGE_NS,
		max_msg_size: 256 * 1024,
	};
	try {
		await jsm.streams.add(config);
	} catch (error) {
		if (!String((error as Error).message).includes("already in use")) throw error;
		await jsm.streams.update(FEM_JOB_EVENTS_STREAM, config);
	}
	try {
		await jsm.consumers.info(FEM_JOB_EVENTS_STREAM, EVENTS_CONSUMER);
	} catch {
		await jsm.consumers.add(FEM_JOB_EVENTS_STREAM, {
			durable_name: EVENTS_CONSUMER,
			ack_policy: AckPolicy.Explicit,
			ack_wait: nanos(60_000),
			max_deliver: 20,
			deliver_policy: DeliverPolicy.All,
		});
	}
};

// Tells the viewers that show the slide that its FEM model changed (as pipelines does after fem.SaveToSlide)
const notifyViewers = async (job: IFemJobRow, version: string): Promise<void> => {
	const result = await pool.query(
		`SELECT t.topic_uid AS "topicUid", g.group_uid AS "groupUid" FROM platform.digital_twin_topic dtt
		INNER JOIN platform.topic t ON t.id = dtt.topic_id INNER JOIN platform.group g ON g.id = t.group_id
		WHERE dtt.digital_twin_id = $1 AND dtt.topic_ref = 'dtm2sim'`,
		[job.digitalTwinId]
	);
	const topic = result.rows[0];
	if (!topic) return;
	const message = { newSlideModel: { slide: job.slide, fem: job.fem, version } };
	natsClient.publish(topicNatsSubject("dtm2sim", topic.groupUid, topic.topicUid), JSON.stringify(message));
};

// Tells the viewers that show the slide that a geo set changed (as pipelines does after geo.SaveToSlide)
const notifyGeoSet = async (job: IFemJobRow, name: string, version: string): Promise<void> => {
	const result = await pool.query(
		`SELECT t.topic_uid AS "topicUid", g.group_uid AS "groupUid" FROM platform.digital_twin_topic dtt
		INNER JOIN platform.topic t ON t.id = dtt.topic_id INNER JOIN platform.group g ON g.id = t.group_id
		WHERE dtt.digital_twin_id = $1 AND dtt.topic_ref = 'dtm2sim'`,
		[job.digitalTwinId]
	);
	const topic = result.rows[0];
	if (!topic) return;
	const message = { newGeoSet: { slide: job.slide, name, version } };
	natsClient.publish(topicNatsSubject("dtm2sim", topic.groupUid, topic.topicUid), JSON.stringify(message));
};

// Saves the geo sets of a flood or a wind (out/geo/<name>/) in its slide; the reason when it could not
const saveGeoSetsToSlide = async (
	job: IFemJobRow,
	digitalTwin: { orgId: Id; groupId: Id; id: Id }
): Promise<string> => {
	const layout = (await getViewerLayout(job.groupId, digitalTwin.id))?.layout ?? null;
	const refused = geoSlideProblem(layout, job.slide);
	if (refused) return refused;
	const base = `${femJobFolder(job.orgId, job.groupId, job.id)}/out/geo`;
	const names = new Set<string>();
	for (const o of await listObjects(base)) {
		const [name, file] = o.key.slice(base.length + 1).split("/");
		if (file === "manifest.json") names.add(name);
	}
	if (names.size === 0) return `The ${job.kind} left no geo sets`;
	for (const name of [...names].sort()) {
		let version: string | null;
		try {
			version = await saveGeoSetFrom(digitalTwin, job.slide, name, `${base}/${name}`);
		} catch (error) {
			if (error instanceof GeoSetError) return `The geo set ${name}: ${error.message}`;
			throw error;
		}
		if (version !== null) await notifyGeoSet(job, name, version);
	}
	return "";
};

// Saves results of a job in its slide (part: a partial set, partial/<n>, with its status: running unless status says
// how the job ended); the reason when it could not
export const saveToSlide = async (job: IFemJobRow, part?: IFemJobPartial, ended?: string): Promise<string> => {
	const digitalTwin = await getDigitalTwinByProp("id", job.digitalTwinId);
	if (!digitalTwin || digitalTwin.groupId !== job.groupId)
		return "The digital twin of the job no longer exists";
	if (isGeoJob(job.kind))
		return saveGeoSetsToSlide(job, {
			orgId: digitalTwin.orgId,
			groupId: digitalTwin.groupId,
			id: digitalTwin.id,
		});
	const group = await getGroupByProp("id", job.groupId);
	const layout = (await getViewerLayout(job.groupId, digitalTwin.id))?.layout ?? null;
	const refused = pipelineModelProblem(layout, job.slide, job.byEditor);
	if (refused) return refused;
	const version = femJobVersion(job.id, part ? `${part.folder}${ended ? `:${ended}` : ""}` : "");
	const folder = femJobFolder(job.orgId, job.groupId, job.id);
	try {
		await saveSlideFemModel(group, digitalTwin, job.slide, job.fem, {
			version,
			folder: `${folder}/${part ? part.folder : "out"}`,
			status: part
				? ({ state: ended ?? "running", done: part.done, total: part.total } as IFemModelStatus)
				: undefined,
			run: job.femModelId ? await runOfJob(job) : undefined,
		});
	} catch (error) {
		if (error instanceof SlideFemModelError) return error.message;
		throw error;
	}
	await notifyViewers(job, version);
	return "";
};

// Shows in the slide the points of a parametric model done so far, unless a later set or the end came first.
const savePartial = async (jobId: string, part: IFemJobPartial): Promise<void> => {
	await withFemJobLock(jobId, async () => {
		const job = await getFemJobById(jobId);
		if (!job || !job.slide || job.digitalTwinId === null || FEM_JOB_END_STATES.includes(job.state)) return;
		if (part.done <= job.partialDone) return;
		try {
			const problem = await saveToSlide(job, part);
			if (problem) {
				logger.log(
					"warn",
					`The points done so far of the FEM job ${job.id} are not shown in the slide ${job.slide}: ${problem}`
				);
				return;
			}
			await setFemJobPartialDone(job.id, part.done);
		} catch (error) {
			logger.log(
				"warn",
				`The points done so far of the FEM job ${job.id} could not be shown: ${(error as Error).message}`
			);
			return;
		}
		// the earlier sets are no longer needed (the slide has its own copy)
		const folder = femJobFolder(job.orgId, job.groupId, job.id);
		for (const o of await listObjects(`${folder}/partial`)) {
			if (!o.key.startsWith(`${folder}/${part.folder}/`)) await deleteBucketFile(o.key);
		}
	});
};

// What a job that ended without all its points leaves in the slide: its last partial set, saved again with how it ended
// (a new version, which the viewers load)
const endPartial = async (job: IFemJobRow): Promise<void> => {
	if (job.state === "done" || job.partialDone === 0 || !job.slide || job.digitalTwinId === null) return;
	const part = {
		folder: `partial/${String(job.partialDone).padStart(6, "0")}`,
		set: "",
		done: job.partialDone,
		total: job.pointsTotal,
	};
	const problem = await saveToSlide(job, part, job.state);
	if (problem) logger.log("warn", `The end of the FEM job ${job.id} is not told in its slide: ${problem}`);
};

// The notice of the end of a job in the chat of who launched it (docs/fem_runner.md, 9.4), from the viewer or through
// an AI agent: pipelines writes it in the user's conversation with the digital twin (flows_manager/fem_job_notice.go).
// The jobs of a FEM Runner node are told by the node.
export const FEM_JOB_NOTICE_SUBJECT = "femjob_notice";

const noticeFemJobEnd = async (jobId: string): Promise<void> => {
	const job = await getFemJobById(jobId);
	// (the tab FEM Models shows the preparation of a model)
	if (!job || !job.userName || job.digitalTwinId === null || job.source === "pipeline" || job.kind === "prepare") return;
	const notice = {
		jobId: job.id,
		kind: job.kind,
		state: job.state,
		source: job.source,
		userName: job.userName,
		groupId: job.groupId,
		digitalTwinId: job.digitalTwinId,
		slide: job.slide,
		fem: job.fem,
		cpuSeconds: job.cpuSeconds,
		wallSeconds: job.wallSeconds,
		error: job.error,
		pointsDone: job.pointsDone,
		pointsTotal: job.pointsTotal,
		savedToSlide: job.savedToSlide,
		saveError: job.saveError,
	};
	try {
		natsClient.publish(FEM_JOB_NOTICE_SUBJECT, JSON.stringify(notice));
	} catch (error) {
		logger.log("warn", `The end of the FEM job ${job.id} is not told in the chat: ${(error as Error).message}`);
	}
};

// Cancels the jobs not ended of a digital twin (deleted, or whose viewer data are loaded again), or (null) of the
// digital twins that no longer exist; how many were asked to stop. A job that fails to cancel is logged, not thrown.
export const cancelFemJobsOfDigitalTwin = async (digitalTwinId: Id | null): Promise<number> => {
	let n = 0;
	for (const job of await activeFemJobsOfDigitalTwin(digitalTwinId)) {
		if (job.cancelRequested && digitalTwinId === null) continue; // already asked: its replica ends it
		try {
			await cancelFemJob(job, finishFemJob);
			n++;
		} catch (error) {
			logger.log("warn", `The FEM job ${job.id} could not be cancelled: ${(error as Error).message}`);
		}
	}
	return n;
};

// What follows the end of a job, once whatever replica sees it
export const finishFemJob = async (job: IFemJobRow): Promise<void> => {
	if (!FEM_JOB_END_STATES.includes(job.state) || !(await claimFemJobEnd(job.id))) return;
	// its replica is free: the turn of another job
	kickFemDispatcher();
	try {
		await insertFemRunnerUsage(job);
	} catch (error) {
		logger.log("error", `The usage of the FEM job ${job.id} could not be written: ${(error as Error).message}`);
	}
	try {
		await deleteBucketFile(`${femJobFolder(job.orgId, job.groupId, job.id)}/input.json.zst`);
	} catch (error) {
		logger.log("warn", `The input of the FEM job ${job.id} could not be removed: ${(error as Error).message}`);
	}
	await withFemJobLock(job.id, async () => {
		if (job.state === "done" && job.slide && job.digitalTwinId !== null) {
			try {
				const problem = await saveToSlide(job);
				await setFemJobSaved(job.id, problem === "", problem);
			} catch (error) {
				const message = (error as Error).message ?? String(error);
				logger.log(
					"error",
					`The results of the FEM job ${job.id} could not be saved in the slide ${job.slide}: ${message}`
				);
				await setFemJobSaved(job.id, false, `The results could not be saved in the slide: ${message}`);
			}
		}
		try {
			await endPartial((await getFemJobById(job.id)) ?? job);
		} catch (error) {
			logger.log(
				"warn",
				`The end of the FEM job ${job.id} is not told in its slide: ${(error as Error).message}`
			);
		}
	});
	if (job.kind === "prepare") {
		try {
			await finishPreparation(job);
		} catch (error) {
			logger.log("error", `What the FEM job ${job.id} prepared could not be saved: ${(error as Error).message}`);
		}
	}
	await noticeFemJobEnd(job.id);
	if (job.femModelId && job.kind !== "prepare") {
		try {
			await removeOldResults(job.femModelId);
			await removeOldVersions(job.femModelId);
		} catch (error) {
			logger.log("warn", `The old results of the FEM model ${job.femModelId} could not be removed: ${(error as Error).message}`);
		}
	}
	try {
		await removeOldFemJobLogs();
	} catch (error) {
		logger.log("warn", `The old logs of the FEM jobs could not be removed: ${(error as Error).message}`);
	}
	// what only the calculation needed: the checkpoints of a study and its partial sets
	const folder = femJobFolder(job.orgId, job.groupId, job.id);
	try {
		await removePrefix(`${folder}/points/`);
		await removePrefix(`${folder}/partial/`);
		await deleteBucketFile(`${folder}/attempts.json`);
	} catch (error) {
		logger.log(
			"warn",
			`The checkpoints of the FEM job ${job.id} could not be removed: ${(error as Error).message}`
		);
	}
};

const handleEvent = async (m: JsMsg): Promise<void> => {
	let event: IFemJobEvent;
	try {
		// PostgreSQL does not take the character 0, which the output of a program that crashes may have: the event of the end
		// of its job would be refused, and the job would hold its place in the limits
		event = JSON.parse(natsClient.getStringCodec().decode(m.data), (_key, value: unknown) =>
			typeof value === "string" ? value.split("\u0000").join("") : value
		) as IFemJobEvent;
	} catch {
		logger.log("warn", `A FEM job event that is not JSON, in ${m.subject}`);
		return;
	}
	const problem = femJobEventProblem(event);
	if (problem) {
		logger.log("warn", `A FEM job event with a wrong ${problem}, in ${m.subject}`);
		return;
	}
	const job = await applyFemJobEvent(event);
	if (!job) {
		logger.log("warn", `An event of the FEM job ${event.jobId}, which does not exist`);
		return;
	}
	await addFemJobLog(event);
	// a job cancelled while a replica was taking it
	if (job.cancelRequested && (event.state === "running" || event.state === "progress") && job.state === "running") {
		natsClient.publish(FEM_RUNNER_CANCEL_SUBJECT + job.id, "");
	}
	if (event.partial) await savePartial(job.id, event.partial);
	await finishFemJob(job);
};

// Takes the events, in every replica, until the process ends; it starts again after an error. The dispatcher starts
// too: it runs in the replica that takes its lock.
export const startFemJobEvents = async (): Promise<void> => {
	setFemJobEndHandler(async (jobId) => {
		const job = await getFemJobById(jobId);
		if (job) await finishFemJob(job);
	});
	setFemJobOrphansHandler(() => cancelFemJobsOfDigitalTwin(null));
	startFemDispatcher();
	await ensureEventsStream();
	void (async () => {
		for (;;) {
			try {
				const consumer = await natsClient.getJetStream().consumers.get(FEM_JOB_EVENTS_STREAM, EVENTS_CONSUMER);
				const messages = await consumer.consume({ max_messages: 20 });
				for await (const m of messages) {
					try {
						await handleEvent(m);
						m.ack();
					} catch (error) {
						logger.log("error", `A FEM job event could not be handled: ${(error as Error).message}`);
						m.nak(5000);
					}
				}
			} catch (error) {
				logger.log("error", `The FEM job events stopped: ${(error as Error).message}`);
			}
			await new Promise((resolve) => setTimeout(resolve, 5000));
			try {
				await ensureEventsStream();
			} catch {
				// tried again in the next turn
			}
		}
	})();
};
