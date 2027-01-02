// The size of the NATS permissions of a role by folders (docs/roles_por_carpetas.md §4): auth_callout gives its topics one by one,
// and leaves the group out when they do not fit in its answer. It is said when the role is saved.
import pool from "../../config/dbconfig";
import type { IGroupRole } from "./groupRole";
import { FOLDER_TOPICS } from "./folderTopics";

// maxFolderPermissionBytes of auth_callout, for all the groups of a person
const MAX_BYTES = 440 * 1024;
const WARN_BYTES = 0.8 * MAX_BYTES;
const LOGIN_BYTES = 30; // (of its own copies: the login of who will have it is not known)

const bytesOfRole = async (role: IGroupRole): Promise<number> => {
	const topics = await pool.query<{ type: string; length: number; level: "see" | "edit" }>(
		`SELECT t.topic_type AS type, r.level, length(t.topic_type || '.Group_' || g.group_uid || '.Topic_' || t.topic_uid) + 3 AS length
		FROM platform.role_topics($1) r JOIN platform.topic t ON t.id = r.topic_id JOIN platform."group" g ON g.id = t.group_id`,
		[role.id]
	);
	const assets = await pool.query<{ bytes: string }>(
		`SELECT COALESCE(sum(length('assetstate.Group_' || g.group_uid || '.Asset_' || a.asset_uid) + 3
			+ CASE WHEN dt.id IS NULL THEN 0 ELSE length('femjob.Group_' || g.group_uid || '.Twin_' || dt.id) + 5 END), 0) AS bytes
		FROM platform.role_assets($1) r JOIN platform.asset a ON a.id = r.asset_id JOIN platform."group" g ON g.id = a.group_id
		LEFT JOIN platform.digital_twin dt ON dt.asset_id = a.id WHERE r.level <> 'hidden'`,
		[role.id]
	);
	let bytes = Number(assets.rows[0]?.bytes ?? 0);
	for (const { type, length, level } of topics.rows) {
		const { sub, pub, own } = FOLDER_TOPICS[level];
		bytes += (sub.includes(type) ? length : 0) + (pub.includes(type) ? length : 0) + (own.includes(type) ? length + LOGIN_BYTES : 0);
	}
	return bytes;
};

// What to tell who saves the role, or null
export const natsSizeWarning = async (role: IGroupRole): Promise<string | null> => {
	if (!role.permissions.byFolders) return null;
	const bytes = await bytesOfRole(role);
	if (bytes < WARN_BYTES) return null;
	const part = Math.round((100 * bytes) / MAX_BYTES);
	return bytes > MAX_BYTES
		? `The folders of this role have too many topics for the live data (${part} % of what fits): who has it gets none of this group. Give it the whole group, or fewer folders.`
		: `The folders of this role take ${part} % of the topics that a person can have in the live data, counting all its groups.`;
};
