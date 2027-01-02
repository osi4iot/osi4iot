// The lists of a user, of all its groups (…/user_managed): what its roles by folders hide is left out (folderAccess.ts)
import type { Id } from "../../types/id";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import { getOrganizationsManagedByUserId } from "../organization/organizationDAL";
import { folderLevelsOfUser, UserLevels } from "./folderAccess";

// The level of what is of the groups where it has a role by folders (null: it has none)
export const levelsOfRequest = async (req: IRequestWithUser): Promise<UserLevels | null> => {
	if (req.user.isPlatformAdmin) return null;
	const orgs = await getOrganizationsManagedByUserId(req.user.id);
	return folderLevelsOfUser(
		req.user.id,
		orgs.map((org) => org.id)
	);
};

// (least "edit": only those that it edits)
export const seenByUser = async <T>(
	req: IRequestWithUser,
	kind: keyof UserLevels,
	rows: T[],
	idOf: (row: T) => Id | null | undefined,
	least: "see" | "edit" = "see"
): Promise<T[]> => {
	if (rows.length === 0) return rows;
	const levels = await levelsOfRequest(req);
	if (!levels) return rows;
	return rows.filter((row) => {
		const level = levels[kind].get(idOf(row) ?? "");
		return level === undefined || level === "edit" || (level === "see" && least === "see");
	});
};
