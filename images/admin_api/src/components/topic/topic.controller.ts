import { announceAssetGraph } from "../assetGraph/assetGraphDAL";
import { Router, NextFunction, Response } from "express";
import IController from "../../interfaces/controller.interface";
import validationMiddleware from "../../middleware/validation.middleware";
import { basicGroupAdminAuth, organizationAdminAuth, userAuth, groupViewerAuth, groupEditorAuth } from "../../middleware/auth.middleware";
import ItemNotFoundException from "../../exceptions/ItemNotFoundException";
import { IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { checkDeletion, noExpensiveResources, topicOfId } from "../../utils/permissions/deletePolicy";
import InvalidPropNameExeception from "../../exceptions/InvalidPropNameExeception";
import groupExists from "../../middleware/groupExists.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import CreateTopicDto from "./topic.dto";
import IRequestWithOrganization from "../organization/interfaces/requestWithOrganization.interface";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import { getDashboardsDataWithRawSqlOfGroup, updateDashboardsDataRawSqlOfTopic } from "../group/dashboardDAL";
import LoginDto from "../Authentication/login.dto";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import ITopic from "./topic.interface";
import { getAllGroupsInOrgArray, getGroupsManagedByUserId, getGroupsThatCanBeEditatedAndAdministratedByUserId } from "../group/groupDAL";
import {
	announceTopicUpdate,
	changeTopicUidByUid,
	createTopic,
	deleteTopicById,
	getAllMobileTopics,
	getAllTopics,
	getMobileTopicsByGroupsIdArray,
	getTopicByProp,
	getTopicsByGroupId,
	getTopicsByGroupsIdArray,
	getTopicsByOrgId,
	updateTopicById
} from "./topicDAL";
import { getOrganizationsManagedByUserId } from "../organization/organizationDAL";
import { updateMeasurementsTopicByTopic } from "../mesurement/measurementDAL";
import IMobileTopic from "./mobileTopic.interface";
import infoLogger from "../../utils/logger/infoLogger";
import InvalidPropValueException from "../../exceptions/InvalidPropValueException";
import { getMessageSchemaVersions, isMessageSchemaEditable, messageSchemaError } from "./messageSchema";

// field of older versions (payloadJsonSchema) as messageSchema
const takeMessageSchema = (topicData: { messageSchema?: string; payloadJsonSchema?: string }): void => {
	if (topicData.messageSchema === undefined && topicData.payloadJsonSchema !== undefined) {
		topicData.messageSchema = topicData.payloadJsonSchema;
	}
	delete topicData.payloadJsonSchema;
};

class TopicController implements IController {
	public path = "/topic";

	public router = Router();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(
				`${this.path}s/user_managed/`,
				userAuth,
				this.getTopicsManagedByUser
			)
			.get(
				`${this.path}s_in_mobile/user_managed`,
				userAuth,
				this.getMobileTopicsManagedByUser
			)
			.get(
				`${this.path}s_in_org/:orgId/`,
				organizationAdminAuth,
				organizationExists,
				this.getTopicsInOrg
			)
			.get(
				`${this.path}s_in_group/:groupId`,
				groupExists,
				groupViewerAuth,
				this.getTopicsInGroup
			)
			.patch(
				`${this.path}/:groupId/changeUid/:topicId`,
				groupExists,
				groupEditorAuth,
				this.changeTopicUid
			)
			.get(
				`${this.path}_message_schemas/:groupId/:topicId`,
				groupExists,
				groupViewerAuth,
				this.getMessageSchemaVersions
			)
			.get(
				`${this.path}/:groupId/:propName/:propValue`,
				groupExists,
				groupViewerAuth,
				this.getTopicByProp
			)
			.post(
				`${this.path}_information/:groupId/:topicId`,
				groupExists,
				validationMiddleware<LoginDto>(LoginDto),
				basicGroupAdminAuth,
				this.getTopicInformationById
			)
			.delete(
				`${this.path}/:groupId/:topicId`,
				groupExists,
				groupEditorAuth,
				this.deleteTopicById
			)
			.patch(
				`${this.path}/:groupId/:topicId`,
				groupExists,
				groupEditorAuth,
				validationMiddleware<CreateTopicDto>(CreateTopicDto, true),
				this.updateTopicById
			)
			.post(
				`${this.path}/:groupId`,
				groupExists,
				groupEditorAuth,
				validationMiddleware<CreateTopicDto>(CreateTopicDto, true),
				this.createTopic
			)
	}

	private getTopicsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let topics: ITopic[] = [];
			if (req.user.isGrafanaAdmin) {
				topics = await getAllTopics();
			} else {
				const groups = await getGroupsThatCanBeEditatedAndAdministratedByUserId(req.user.id);
				const organizations = await getOrganizationsManagedByUserId(req.user.id);
				if (organizations.length !== 0) {
					const orgIdsArray = organizations.map(org => org.id);
					const groupsInOrgs = await getAllGroupsInOrgArray(orgIdsArray)
					const groupsIdArray = groups.map(group => group.id);
					groupsInOrgs.forEach(groupInOrg => {
						if (groupsIdArray.indexOf(groupInOrg.id) === -1) groups.push(groupInOrg);
					})
				}
				if (groups.length !== 0) {
					const groupsIdArray = groups.map(group => group.id);
					topics = await getTopicsByGroupsIdArray(groupsIdArray);
				}
			}
			res.status(200).send(topics);
		} catch (error) {
			next(error);
		}
	};

	private getMobileTopicsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let topics: IMobileTopic[] = [];
			if (req.user.isGrafanaAdmin) {
				topics = await getAllMobileTopics();
			} else {
				// only the groups the user edits or administers: the phone publishes on the group's topics, and a
				// Viewer may not (README, "Permissions"; video and audio are a heavy load)
				const groups = await getGroupsManagedByUserId(req.user.id);
				const organizations = await getOrganizationsManagedByUserId(req.user.id);
				if (organizations.length !== 0) {
					const orgIdsArray = organizations.map(org => org.id);
					const groupsInOrgs = await getAllGroupsInOrgArray(orgIdsArray)
					const groupsIdArray = groups.map(group => group.id);
					groupsInOrgs.forEach(groupInOrg => {
						if (groupsIdArray.indexOf(groupInOrg.id) === -1) groups.push(groupInOrg);
					})
				}
				if (groups.length !== 0) {
					const groupsIdArray = groups.map(group => group.id);
					topics = await getMobileTopicsByGroupsIdArray(groupsIdArray);
				}
			}
			res.status(200).send(topics);
		} catch (error) {
			next(error);
		}
	};

	private getTopicsInOrg = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const topics = await getTopicsByOrgId(req.organization.id);
			res.status(200).send(topics);
		} catch (error) {
			next(error);
		}
	};

	private getTopicsInGroup = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const topics = await getTopicsByGroupId(req.group.id);
			res.status(200).send(topics);
		} catch (error) {
			next(error);
		}
	};

	private getTopicByProp = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidTopicPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const topic = await getTopicByProp(propName, propValue);
			if (!topic) throw new ItemNotFoundException(req, res, "The topic", propName, propValue);
			res.status(200).json(topic);
		} catch (error) {
			next(error);
		}
	};

	private getTopicInformationById = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { topicId } = req.params;
			const topic = await getTopicByProp("id", topicId);
			if (!topic) throw new ItemNotFoundException(req, res, "The topic", "id", topicId);
			res.status(200).json(topic);
		} catch (error) {
			next(error);
		}
	};

	private deleteTopicById = async (
		req: IRequestWithGroup & IRequestWithGroupRole,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { topicId } = req.params;
			const topic = await getTopicByProp("id", topicId);
			if (!topic || Number(topic.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The topic", "id", topicId);
			}
			// anyone: confirming the loss of its stored measurements (a topic holds no expensive resources)
			await checkDeletion(req, res, "this topic", noExpensiveResources, () => topicOfId(Number(topicId)));
			await deleteTopicById(req.group.id, parseInt(topicId, 10));
			await announceAssetGraph(Number(req.group.id));
			const message = { message: "Topic deleted successfully" }
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private updateTopicById = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const topicData = req.body;
			const { topicId } = req.params;
			const groupId = req.group.id;
			const topic = await getTopicByProp("id", topicId);
			if (!topic || Number(topic.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The topic", "id", topicId);
			}
			takeMessageSchema(topicData);
			const topicType = topicData.topicType ?? topic.topicType;
			if (isMessageSchemaEditable(topicType) && topicData.messageSchema !== undefined) {
				const error = messageSchemaError(topicData.messageSchema);
				if (error) throw new InvalidPropValueException(req, res, error);
			}
			const topicUpdate = { ...topic, ...topicData };
			await updateTopicById(groupId, parseInt(topicId, 10), topicUpdate);
			const message = { message: "Topic updated successfully" }
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private changeTopicUid = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { topicId } = req.params;
			const topic = await getTopicByProp("id", topicId);
			if (!topic) throw new ItemNotFoundException(req, res, "The topic", "id", topicId);
			const dashboards = await getDashboardsDataWithRawSqlOfGroup(req.group);
			const newTopicUid = await changeTopicUidByUid(topic);
			await updateDashboardsDataRawSqlOfTopic(topic, newTopicUid, dashboards);
			await updateMeasurementsTopicByTopic(topic, newTopicUid)
			// pipelines listens on the new subject, and the open graphs read it again
			await announceTopicUpdate(Number(req.group.id), topic.id);
			await announceAssetGraph(Number(req.group.id));
			const message = { newTopicUid };
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};


	private createTopic = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const topicData: CreateTopicDto = req.body;
			const groupId = req.group.id;
			takeMessageSchema(topicData);
			if (isMessageSchemaEditable(topicData.topicType) && topicData.messageSchema !== undefined) {
				const error = messageSchemaError(topicData.messageSchema);
				if (error) throw new InvalidPropValueException(req, res, error);
			}
			await createTopic(groupId, topicData);
			const message = { message: `A new topic has been created` };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	// versions of the message schema of a topic, the newest first
	private getMessageSchemaVersions = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { topicId } = req.params;
			const topic = await getTopicByProp("id", topicId);
			if (!topic || topic.groupId !== req.group.id) {
				throw new ItemNotFoundException(req, res, "The topic", "id", topicId);
			}
			const versions = await getMessageSchemaVersions(topic.id);
			res.status(200).send(versions);
		} catch (error) {
			next(error);
		}
	};

	private isValidTopicPropName = (propName: string) => {
		const validPropName = ["id",  "topicUid"];
		return validPropName.indexOf(propName) !== -1;
	};

}

export default TopicController;