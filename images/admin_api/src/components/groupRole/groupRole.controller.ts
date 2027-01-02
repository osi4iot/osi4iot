// The roles that a group makes (docs/pestanas_pipeline.md §9):
//
//   GET    /group_roles/:groupId                 its roles, with the logins of who has each one (group administrators)
//   GET    /group_role_options/:groupId          { tags, actions }: what a role may name (group administrators)
//   POST   /group_role/:groupId                  body { name, description, base, permissions } (groupRole.ts)
//   PUT    /group_role/:groupId/:roleId          the same body
//   DELETE /group_role/:groupId/:roleId          only a role that nobody has
//   POST   /group_role_copy/:groupId/:roleId     body { toGroupId }: to another group that the user administers
//   GET    /group_access/:groupId                { role, groupRole }: what the user has in the group (its members)
//
// A role is given to a member with the routes of the members (group.controller.ts, roleId).
import { type Id, isId, newRouter } from "../../types/id";
import { NextFunction, Response } from "express";
import IController from "../../interfaces/controller.interface";
import HttpException from "../../exceptions/HttpException";
import groupExists from "../../middleware/groupExists.middleware";
import { groupAdminAuth, groupRoleOfUser, groupViewerAuth, IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { getGroupByProp } from "../group/groupDAL";
import { IGroupRole, readRole } from "./groupRole";
import {
	createGroupRole,
	deleteGroupRole,
	getGroupRole,
	listGroupRoles,
	roleOptions,
	updateGroupRole,
} from "./groupRoleDAL";

const MAX_ROLES = 50;

class GroupRoleController implements IController {
	public path = "/group_role";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(`${this.path}s/:groupId`, groupExists, groupAdminAuth, this.route(this.list))
			.get(`${this.path}_options/:groupId`, groupExists, groupAdminAuth, this.route(this.options))
			.get("/group_access/:groupId", groupExists, groupViewerAuth, this.route(this.access))
			.post(`${this.path}_copy/:groupId/:roleId`, groupExists, groupAdminAuth, this.route(this.copy))
			.post(`${this.path}/:groupId`, groupExists, groupAdminAuth, this.route(this.create))
			.put(`${this.path}/:groupId/:roleId`, groupExists, groupAdminAuth, this.route(this.update))
			.delete(`${this.path}/:groupId/:roleId`, groupExists, groupAdminAuth, this.route(this.remove));
	}

	private route =
		(handler: (req: IRequestWithGroupRole, res: Response) => Promise<void>) =>
		async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
			try {
				await handler(req, res);
			} catch (error) {
				next(error);
			}
		};

	private roleOf = async (req: IRequestWithGroupRole, res: Response): Promise<IGroupRole> => {
		const { roleId } = req.params;
		const role = isId(roleId) ? await getGroupRole(req.group.id, roleId) : null;
		if (!role) throw new HttpException(req, res, 404, "The role does not exist in this group");
		return role;
	};

	private bodyOf = (req: IRequestWithGroupRole, res: Response): Exclude<ReturnType<typeof readRole>, string> => {
		const role = readRole(req.body);
		if (typeof role === "string") throw new HttpException(req, res, 400, role);
		return role;
	};

	private checkRoom = async (req: IRequestWithGroupRole, res: Response, groupId: Id): Promise<void> => {
		if ((await listGroupRoles(groupId)).length >= MAX_ROLES)
			throw new HttpException(req, res, 409, `A group has at most ${MAX_ROLES} roles of its own`);
	};

	private list = async (req: IRequestWithGroupRole, res: Response): Promise<void> => {
		res.status(200).send(await listGroupRoles(req.group.id));
	};

	private options = async (req: IRequestWithGroupRole, res: Response): Promise<void> => {
		res.status(200).send(await roleOptions(req.group.id));
	};

	private access = (req: IRequestWithGroupRole, res: Response): Promise<void> => {
		res.status(200).send({ role: req.groupRole, groupRole: req.memberRole ?? null });
		return Promise.resolve();
	};

	private create = async (req: IRequestWithGroupRole, res: Response): Promise<void> => {
		const role = this.bodyOf(req, res);
		await this.checkRoom(req, res, req.group.id);
		const created = await createGroupRole(req.group.id, role);
		if (!created) throw new HttpException(req, res, 409, `The group already has a role "${role.name}"`);
		res.status(201).send({ ...created, message: `The role "${created.name}" has been created` });
	};

	private update = async (req: IRequestWithGroupRole, res: Response): Promise<void> => {
		const { id } = await this.roleOf(req, res);
		const role = this.bodyOf(req, res);
		const updated = await updateGroupRole(req.group.id, id, role);
		if (updated === "base")
			throw new HttpException(req, res, 409, `Some member has the role "${role.name}": it goes on starting from the same one`);
		if (!updated) throw new HttpException(req, res, 409, `The group already has another role "${role.name}"`);
		res.status(200).send({ ...updated, message: `The role "${updated.name}" has been changed` });
	};

	private remove = async (req: IRequestWithGroupRole, res: Response): Promise<void> => {
		const role = await this.roleOf(req, res);
		if (!(await deleteGroupRole(req.group.id, role.id)))
			throw new HttpException(req, res, 409, `Some member has the role "${role.name}": give them another one before`);
		res.status(200).send({ message: `The role "${role.name}" has been deleted` });
	};

	private copy = async (req: IRequestWithGroupRole, res: Response): Promise<void> => {
		const role = await this.roleOf(req, res);
		const toGroupId: unknown = req.body?.toGroupId;
		const target = isId(toGroupId) ? await getGroupByProp("id", toGroupId) : null;
		if (!target || (await groupRoleOfUser(req.user, target)) !== "Admin")
			throw new HttpException(req, res, 403, "You must be administrator of the group that receives the role");
		await this.checkRoom(req, res, target.id);
		if (!(await createGroupRole(target.id, role)))
			throw new HttpException(req, res, 409, `The group ${target.acronym} already has a role "${role.name}"`);
		res.status(201).send({ message: `The role "${role.name}" has been copied to ${target.acronym}` });
	};
}

export default GroupRoleController;
