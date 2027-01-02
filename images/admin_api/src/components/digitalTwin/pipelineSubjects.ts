// The subjects that somebody writes in the nodes Listen and Publish of a pipeline (Generic nats, Generic mqtt): only those of
// its group, as pipelines has access to all of NATS. pipelines checks the same when it starts the node (utils/groupSubject.go),
// and both are compared with docs/pipeline_subjects.json (`pnpm check:classes`).
import type PipelineNodeDto from "./pipelineNode.dto";
import { settingsOf } from "./pipelineTabs";

// those of auth_callout (topicTypeArray), without those that are only for their nodes: inject, approval and action
const PUBLISH_TYPES = ["dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "sim2dtm", "dtm2sim", "dtm2pdb", "dev2dtm", "dtm2dev", "dev2sim", "sim2llm", "llm2sim", "dtmlog", "sim2state", "state2sim"];
const LISTEN_TYPES = [...PUBLISH_TYPES, "inject", "approval", "action", "assetstate", "femjob"];

interface ISubjectGroup {
	groupUid: string;
	isAdminGroup?: boolean;
}

// Why a pipeline of the group may not listen or publish to a subject, or null
export const groupSubjectProblem = (subject: string, group: ISubjectGroup, publish: boolean): string | null => {
	const tokens = subject.split(".");
	if (tokens.some((token, i) => token === "" || /[ \t\r\n]/.test(token) || (token === ">" && i !== tokens.length - 1))) {
		return `"${subject}" is not a valid subject`;
	}
	if (publish && tokens.some((token) => token === "*" || token === ">")) return `"${subject}" has wildcards, and it is to publish`;
	if (group.isAdminGroup && tokens[0] === "system" && tokens.length > 1) return null;
	if (group.groupUid && tokens[1] === `Group_${group.groupUid}`) {
		if (tokens[0] === "test" || (!publish && tokens[0] === "assetgraph" && tokens.length === 2)) return null;
		if (!publish && tokens[0] === "femjob" && tokens.length === 4) return null; // femjob.Group_<uid>.Twin_<id>.Job_<id>
		if (tokens.length === 3 && (publish ? PUBLISH_TYPES : LISTEN_TYPES).includes(tokens[0])) return null;
	}
	return `"${subject}" is not a subject of this group: it must be <type>.Group_${group.groupUid}.Topic_<uid> or test.Group_${group.groupUid}`;
};

// The first node with a subject that is not of the group, or null
export const pipelineSubjectsProblem = (tabs: { name: string; nodes: PipelineNodeDto[] }[], group: ISubjectGroup): string | null => {
	for (const tab of tabs) {
		for (const node of tab.nodes) {
			if (node.type !== "Listen" && node.type !== "Publish") continue;
			const settings = settingsOf(node);
			const mode = node.type === "Listen" ? settings.listenTo : settings.publishTo;
			if (mode !== "Generic nats" && mode !== "Generic mqtt") continue;
			const topic = typeof settings.topic === "string" ? settings.topic : "";
			const problem = groupSubjectProblem(mode === "Generic mqtt" ? topic.replace(/\//g, ".") : topic, group, node.type === "Publish");
			if (problem) return `The node "${node.name}" of the tab "${tab.name}": ${problem}`;
		}
	}
	return null;
};
