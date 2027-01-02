/* eslint-disable @typescript-eslint/require-await */
import type { Id } from "../types/id";
import passport from "passport";
import { NextFunction, Response } from "express";
import IRequestWithUser from "../interfaces/requestWithUser.interface";
import HttpException from "../exceptions/HttpException";
import { isThisUserAdminOfSomeOrg, isThisUserOrgAdmin } from "../components/user/userDAL";
import { haveThisUserGroupAdminPermissions, isThisUserGroupMember } from "../components/group/groupDAL";
import { wholePipelineProblem } from "../components/digitalTwin/pipelineForRole";
import type { IMemberRole } from "../components/groupRole/groupRole";
import { IMembership, membershipOf } from "../components/groupRole/groupRoleDAL";
import IRequestWithUserAndGroup from "../components/group/interfaces/requestWithUserAndGroup.interface";

// passport does not wait for its callback: an error in one that is async would leave the request without an answer
const answered =
	(next: NextFunction, check: (err: any, user: any, info: any) => Promise<void>) =>
	(err: any, user: any, info: any): void => {
		check(err, user, info).catch(next);
	};

export const registerAuth = (req: IRequestWithUser, res: Response, next: NextFunction): void => {
	passport.authenticate("register_jwt", { session: false }, (err: any, user: any, info: any) => {
		if (info) {
			return next(new HttpException(req, res, 401, info.message));
		}

		if (err) {
			return next(err);
		}

		if (!user) {
			return next(new HttpException(req, res, 401, "You are not allowed to access."));
		}
		req.user = user;
		return next();
	})(req, res, next);
};


export const userAuth = (req: IRequestWithUser, res: Response, next: NextFunction): void => {
	passport.authenticate("access_jwt", { session: false }, (err: any, user: any, info: any) => {
		if (info) {
			return next(new HttpException(req, res, 401, info.message));
		}

		if (err) {
			return next(err);
		}

		if (!user) {
			return next(new HttpException(req, res, 401, "You are not allowed to access."));
		}
		req.user = user;
		return next();
	})(req, res, next);
};

export const superAdminAuth = (req: IRequestWithUser, res: Response, next: NextFunction): void => {
	passport.authenticate("access_jwt", { session: false }, (err: any, user: any, info: any) => {
		if (info) {
			return next(new HttpException(req, res, 401, info.message));
		}
		if (err) {
			return next(err);
		}
		if (!user) {
			return next(new HttpException(req, res, 401, "You are not allowed to access."));
		}
		if (user && !user.isPlatformAdmin) {
			return next(new HttpException(req, res, 401, "You don't have administrator privileges."));
		}

		req.user = user;
		return next();
	})(req, res, next);
};

export const adminForSomeOrganizationAuth = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
	passport.authenticate("access_jwt", { session: false }, answered(next, async (err: any, user: any, info: any) => {
		if (info) {
			return next(new HttpException(req, res, 401, info.message));
		}
		if (err) {
			return next(err);
		}
		if (!user) {
			return next(new HttpException(req, res, 401, "You are not allowed to access."));
		}

		let isAdminOfSomeOrganization = await isThisUserAdminOfSomeOrg(user.id);
		if (user.isPlatformAdmin) isAdminOfSomeOrganization = true;

		if (user && !isAdminOfSomeOrganization) {
			return next(new HttpException(req, res, 401, "You don't have organization administrator privileges."));
		}
		req.user = user;
		return next();
	}))(req, res, next);
};

export const organizationAdminAuth = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
	passport.authenticate("access_jwt", { session: false }, answered(next, async (err: any, user: any, info: any) => {
		if (info) {
			return next(new HttpException(req, res, 401, info.message));
		}
		if (err) {
			return next(err);
		}
		if (!user) {
			return next(new HttpException(req, res, 401, "You are not allowed to access."));
		}
		const { orgId } = req.params;

		let isOrganizationAdmin = await isThisUserOrgAdmin(user.id, orgId);
		if (user.isPlatformAdmin) isOrganizationAdmin = true;

		if (user && !isOrganizationAdmin) {
			return next(new HttpException(req, res, 401, "You don't have organization administrator privileges."));
		}
		req.user = user;
		return next();
	}))(req, res, next);
};

export const groupAdminAuth = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
	passport.authenticate("access_jwt", { session: false }, answered(next, async (err: any, user: any, info: any) => {
		if (info) {
			return next(new HttpException(req, res, 401, info.message));
		}
		if (err) {
			return next(err);
		}
		if (!user) {
			return next(new HttpException(req, res, 401, "You are not allowed to access."));
		}
		const orgId = req.group.orgId;
		const groupId = req.group.id;

		let isGroupAdmin = await haveThisUserGroupAdminPermissions(user.id, groupId, orgId);
		if (user.isPlatformAdmin) isGroupAdmin = true;

		if (user && !isGroupAdmin) {
			return next(new HttpException(req, res, 401, "You don't have group administrator privileges."));
		}
		req.user = user;
		return next();
	}))(req, res, next);
};

export const basicGroupAdminAuth = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
	passport.authenticate("local-login", { session: false }, answered(next, async (err: any, user: any, info: any) => {
		if (info) {
			return next(new HttpException(req, res, 401, info.message));
		}

		if (err) {
			return next(err);
		}

		if (!user) {
			return next(new HttpException(req, res, 401, "You are not allowed to access."));
		}

		const orgId = req.group.orgId;
		const groupId = req.group.id;

		let isGroupAdmin = await haveThisUserGroupAdminPermissions(user.id, groupId, orgId);
		if (user.isPlatformAdmin) isGroupAdmin = true;

		if (user && !isGroupAdmin) {
			return next(new HttpException(req, res, 401, "You don't have group administrator privileges."));
		}

		req.user = user;
		return next();
	}))(req, res, next);
}

// A member of the group (any role), an administrator of the group or of its organization, or a platform
// administrator: what the users of a digital twin's chat need (e.g. to attach files to it).
export const groupMemberAuth = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
	passport.authenticate("access_jwt", { session: false }, async (err: any, user: any, info: any) => {
		if (info) {
			return next(new HttpException(req, res, 401, info.message));
		}
		if (err) {
			return next(err);
		}
		if (!user) {
			return next(new HttpException(req, res, 401, "You are not allowed to access."));
		}
		try {
			const { orgId, id: groupId } = req.group;
			const allowed =
				user.isPlatformAdmin === true ||
				(await isThisUserGroupMember(user.id, groupId)) ||
				(await haveThisUserGroupAdminPermissions(user.id, groupId, orgId));
			if (!allowed) {
				return next(new HttpException(req, res, 403, "You are not a member of this group."));
			}
		} catch (error) {
			return next(error);
		}
		req.user = user;
		return next();
	})(req, res, next);
};

// ── Roles in a group ─────────────────────────────────────────────────────────────────────────────────────────────
// Viewer < Editor < Admin (README, "Permissions"). The administrators of the group's organization and the platform
// administrators are Admin of every group. groupAdminAuth is the same as groupRoleAuth("Admin").
export type GroupRole = "Viewer" | "Editor" | "Admin";

const GROUP_ROLE_RANK: Record<GroupRole, number> = { Viewer: 1, Editor: 2, Admin: 3 };

export const groupRoleRank = (role: GroupRole | null | undefined): number => (role ? GROUP_ROLE_RANK[role] : 0);

// The role of the user of a request in its group (set by groupRoleAuth)
export interface IRequestWithGroupRole extends IRequestWithUserAndGroup {
	groupRole?: GroupRole;
	memberRole?: IMemberRole | null; // the one that the group made (groupRole.ts), if the user has one
}

const membershipOfUser = async (
	user: { id: Id; isPlatformAdmin?: boolean },
	group: { orgId: Id; id?: Id }
): Promise<IMembership | null> => {
	if (user.isPlatformAdmin === true || (await isThisUserOrgAdmin(user.id, group.orgId))) return { role: "Admin", groupRole: null };
	return membershipOf(user.id, group.id);
};

export const groupRoleOfUser = async (
	user: { id: Id; isPlatformAdmin?: boolean },
	group: { orgId: Id; id?: Id }
): Promise<GroupRole | null> => (await membershipOfUser(user, group))?.role ?? null;

export const groupRoleAuth =
	(minRole: GroupRole) =>
	async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		passport.authenticate("access_jwt", { session: false }, async (err: any, user: any, info: any) => {
			if (info) {
				return next(new HttpException(req, res, 401, info.message));
			}
			if (err) {
				return next(err);
			}
			if (!user) {
				return next(new HttpException(req, res, 401, "You are not allowed to access."));
			}
			try {
				const membership = await membershipOfUser(user, req.group);
				const role = membership?.role ?? null;
				if (groupRoleRank(role) < GROUP_ROLE_RANK[minRole]) {
					const needed = minRole === "Viewer" ? "a member of this group" : `${minRole.toLowerCase()} of this group`;
					// 403 (not 401): a 401 makes the browser renew its session and retry
					return next(new HttpException(req, res, 403, `You must be ${needed}.`));
				}
				req.groupRole = role;
				req.memberRole = membership?.groupRole ?? null;
			} catch (error) {
				return next(error);
			}
			req.user = user;
			return next();
		})(req, res, next);
	};

// Any member of the group (reading: the viewer, its panels, the histories)
export const groupViewerAuth = groupRoleAuth("Viewer");
// Editor or Admin: changing what is built (pipelines, sensors, topics, assets, digital twins, layouts)
export const groupEditorAuth = groupRoleAuth("Editor");

// After groupViewerAuth: a role of the group may not have the FEM models
export const femModelsAllowed = (req: IRequestWithGroupRole, res: Response, next: NextFunction): void => {
	if (req.memberRole && !req.memberRole.permissions.femModels)
		return next(new HttpException(req, res, 403, `The role "${req.memberRole.name}" does not see the FEM models.`));
	return next();
};

// After groupEditorAuth: nor change or calculate them
export const femModelsEditable = (req: IRequestWithGroupRole, res: Response, next: NextFunction): void => {
	if (req.memberRole && !req.memberRole.permissions.femModelsEdit)
		return next(new HttpException(req, res, 403, `The role "${req.memberRole.name}" does not edit nor calculate the FEM models.`));
	return next();
};

// After groupEditorAuth: what takes the whole pipeline of a digital twin (the file of an asset, deleting it)
export const wholePipeline = (req: IRequestWithGroupRole, res: Response, next: NextFunction): void => {
	const problem = wholePipelineProblem(req.memberRole);
	return next(problem ? new HttpException(req, res, 403, problem) : undefined);
};
