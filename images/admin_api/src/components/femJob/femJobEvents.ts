// The events of the FEM jobs (docs/fem_runner.md): the replicas of fem_runner publish them in the stream FEM_JOB_EVENTS,
// subject femjob.Group_<groupUid>.Job_<jobId>, and every replica of admin_api takes them from one durable consumer, so
// that each one is handled once. An event changes the job's row (femJobDAL.applyFemJobEvent); the one that ends a job
// also writes its usage, removes its input and, when it was asked to, saves its results in the slide and tells the
// viewers that show it. The frontend and the FEM job nodes follow the same subjects live.
import { AckPolicy, DeliverPolicy, JsMsg, nanos, RetentionPolicy, StorageType } from "nats";
import { getDigitalTwinByProp, deleteBucketFile } from "../digitalTwin/digitalTwinDAL";
import { getGroupByProp } from "../group/groupDAL";
import { getViewerLayout } from "../viewerLayout/viewerLayoutDAL";
import { pipelineModelProblem, saveSlideFemModel, SlideFemModelError } from "../digitalTwin/slideFemModel";
import { topicNatsSubject } from "../mesurement/measurementDAL";
import natsClient from "../../config/natsConfig";
import pool from "../../config/dbconfig";
import { logger } from "../../config/winston";
import {
	applyFemJobEvent,
	claimFemJobEnd,
	FEM_JOB_END_STATES,
	femJobEventProblem,
	IFemJobEvent,
	IFemJobRow,
	insertFemRunnerUsage,
	setFemJobSaved,
} from "./femJobDAL";
import { FEM_RUNNER_CANCEL_SUBJECT, femJobFolder, femJobVersion } from "./femJobService";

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
		`SELECT t.topic_uid AS "topicUid", g.group_uid AS "groupUid" FROM grafanadb.digital_twin_topic dtt
		INNER JOIN grafanadb.topic t ON t.id = dtt.topic_id INNER JOIN grafanadb.group g ON g.id = t.group_id
		WHERE dtt.digital_twin_id = $1 AND dtt.topic_ref = 'dtm2sim'`,
		[job.digitalTwinId]
	);
	const topic = result.rows[0];
	if (!topic) return;
	const message = { newSlideModel: { slide: job.slide, fem: job.fem, version } };
	natsClient.publish(topicNatsSubject("dtm2sim", topic.groupUid, topic.topicUid), JSON.stringify(message));
};

// Saves the results of a job that ended well in its slide; the reason when it could not
const saveToSlide = async (job: IFemJobRow): Promise<string> => {
	const digitalTwin = await getDigitalTwinByProp("id", job.digitalTwinId);
	if (!digitalTwin || Number(digitalTwin.groupId) !== job.groupId)
		return "The digital twin of the job no longer exists";
	const group = await getGroupByProp("id", job.groupId);
	const layout = (await getViewerLayout(job.groupId, digitalTwin.id))?.layout ?? null;
	const refused = pipelineModelProblem(layout, job.slide, job.byEditor);
	if (refused) return refused;
	const version = femJobVersion(job.id);
	try {
		await saveSlideFemModel(group, digitalTwin, job.slide, job.fem, {
			version,
			folder: `${femJobFolder(job.orgId, job.groupId, job.id)}/out`,
		});
	} catch (error) {
		if (error instanceof SlideFemModelError) return error.message;
		throw error;
	}
	await notifyViewers(job, version);
	return "";
};

// What follows the end of a job, once whatever replica sees it
export const finishFemJob = async (job: IFemJobRow): Promise<void> => {
	if (!FEM_JOB_END_STATES.includes(job.state) || !(await claimFemJobEnd(job.id))) return;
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
};

const handleEvent = async (m: JsMsg): Promise<void> => {
	let event: IFemJobEvent;
	try {
		event = JSON.parse(natsClient.getStringCodec().decode(m.data)) as IFemJobEvent;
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
	// a job cancelled while a replica was taking it
	if (job.cancelRequested && (event.state === "running" || event.state === "progress") && job.state === "running") {
		natsClient.publish(FEM_RUNNER_CANCEL_SUBJECT + job.id, "");
	}
	await finishFemJob(job);
};

// Takes the events, in every replica, until the process ends; it starts again after an error.
export const startFemJobEvents = async (): Promise<void> => {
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
