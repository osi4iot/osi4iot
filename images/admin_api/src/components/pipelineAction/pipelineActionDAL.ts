// The actions of the pipelines (docs/pestanas_pipeline.md §6). Their history is iot_data.action_run, of the IoT database,
// one row per event, written by pipelines (iotdb/history.go) and kept ACTION_RETENTION_DAYS. They are launched by asking
// pipelines over NATS, on the user's own copy of the "action" topic, as the buttons of the slides do: there the role and
// the parameters are checked.
import { headers } from "nats";
import type { Id } from "../../types/id";
import natsClient from "../../config/natsConfig";
import { timescaledbReadQuery } from "../../config/timescaledb_config";
import { getDigitalTwinMqttTopicsInfoFromByDTIdsArray } from "../digitalTwin/digitalTwinDAL";

export const ACTION_RETENTION_DAYS = 90;
export const ACTION_LIST_MAX_ROWS = 500;

// The latest actions of a digital twin, newest first: an execution is one row, with its end if it has it. question: what was
// asked in the chat, when an agent launched it (pipelines keeps it beside the parameters: nodes/actionLogic.go)
export const getActionRuns = async (groupId: Id, digitalTwinId: Id, limit: number): Promise<any[]> => {
	const result = await timescaledbReadQuery(
		`SELECT * FROM (
			SELECT DISTINCT ON (CASE WHEN run_id = '' THEN event_id::text ELSE run_id END)
				time, run_id AS "runId", node_uid AS "nodeUid", action, event, launched_by AS "launchedBy", via,
				approved_by AS "approvedBy", parameters - '$question' AS parameters, parameters->>'$question' AS question, error, COALESCE(started_at, time) AS "startedAt", seconds
			FROM iot_data.action_run
			WHERE group_id = $1 AND digital_twin_id = $2 AND time >= NOW() - make_interval(days => $3)
			ORDER BY CASE WHEN run_id = '' THEN event_id::text ELSE run_id END, time DESC, (event = 'started')
		) AS latest
		ORDER BY "startedAt" DESC
		LIMIT $4`,
		[groupId, digitalTwinId, ACTION_RETENTION_DAYS, limit]
	);
	return result.rows;
};

// A login as a token of a NATS subject, as auth_callout (UserSubjectToken) and pipelines write it
export const userSubjectToken = (login: string): string =>
	Array.from(Buffer.from(login, "utf8"), (byte) => {
		const char = String.fromCharCode(byte);
		return /[A-Za-z0-9-]/.test(char) ? char : `_${byte.toString(16).padStart(2, "0")}`;
	}).join("");

export interface IActionAnswer {
	ok: boolean;
	error?: string;
	[field: string]: unknown;
}

// Launches an action as a user. null: no pipeline answers, because it is stopped or has not that action
export const launchAction = async (digitalTwinId: Id, login: string, request: object): Promise<IActionAnswer | null> => {
	const topics = await getDigitalTwinMqttTopicsInfoFromByDTIdsArray([digitalTwinId]);
	const topic = topics.find((t) => t.topicRef === "action");
	if (!topic) return null;
	const subject = `user.${userSubjectToken(login)}.action.Group_${topic.groupHash}.Topic_${topic.topicHash}`;
	const codec = natsClient.getStringCodec();
	const h = headers();
	h.set("Action-Via", "api");
	try {
		const reply = await natsClient.getConnection().request(subject, codec.encode(JSON.stringify(request)), { timeout: 15000, headers: h });
		return JSON.parse(codec.decode(reply.data)) as IActionAnswer;
	} catch (error) {
		const code = (error as { code?: string }).code;
		if (code === "503" || code === "TIMEOUT") return null;
		throw error;
	}
};
