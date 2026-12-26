import { createDefaultTwin, removeTwin, rootAssetsWithoutTwin } from "../digitalTwin/defaultTwin";
import { getSystemMetrics, isSystemMetricsView, SYSTEM_METRICS_VIEWS, SYSTEM_MONITORING_ASSET, systemMetricsQueryOf } from "./systemMetrics";
import { AssetGraphRefused, moveNode, newAssetPlace, nodeUidOfAsset } from "../assetGraph/assetGraphDAL";
import { applyAssetTemplate } from "../template/templateColumns";
import {
	copyProgressOfAsset,
	getTemplateTwin,
	removeTemplateTwinFiles,
	setTemplateTwin,
	templateOrgOf,
	twinFromTemplate,
} from "../template/templateTwin";
import { checkedAssetPlace, copyAssetPlace, PlaceRefused, setAssetPlace } from "../place/placeDAL";
import { CUSTOM_TYPE, iconProblem, markerOfIcon, normalizedIcon } from "../../utils/svgIcon";
import { applyTemplateDevices, applyTemplateSubtree, parseStructure, structureProblems, templateFromAsset } from "../template/templateStructure";
import { Router, NextFunction, Request, Response } from "express";
import IController from "../../interfaces/controller.interface";
import validationMiddleware from "../../middleware/validation.middleware";
import {
	organizationAdminAuth,
	userAuth,
	groupViewerAuth,
	groupEditorAuth,
	groupAdminAuth,
	groupRoleRank,
} from "../../middleware/auth.middleware";
import ItemNotFoundException from "../../exceptions/ItemNotFoundException";
import InvalidPropNameExeception from "../../exceptions/InvalidPropNameExeception";
import groupExists from "../../middleware/groupExists.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import CreateAssetDto from "./asset.dto";
import IRequestWithOrganization from "../organization/interfaces/requestWithOrganization.interface";
import {
	checkInitialAssetGeolocation,
	checkSensorReferences,
	createNewAsset,
	ICustomLook,
	createNewAssetType,
	deleteAssetByPropName,
	deleteAssetTopics,
	deleteAssetTypeByPropName,
	getAllAssetTopics,
	createAssetTopic,
	getAllAssetTypes,
	getAllAssets,
	getAssetByPropName,
	getAssetTopicsByGroupsIdArray,
	getAssetTopicsUsingAssetId,
	getAssetTypeByPropName,
	getAssetTypeByTypeAndOrgId,
	getAssetTypesByOrgId,
	getAssetTypesByOrgsIdArray,
	getAssetsByGroupsIdArray,
	getAssetsByOrgId,
	isAssetDescriptionTaken,
	updateAssetByPropName,
	updateAssetTypeByPropName,
	GEOLOCATION_SENSOR_TYPES,
	geolocationSensorsOfAssets,
	setNatureOfSubassets,
} from "./assetDAL";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import IAsset from "./asset.interface";
import { getAllGroupsInOrgArray, getGroupsThatCanBeEditatedAndAdministratedByUserId } from "../group/groupDAL";
import { getOrganizationByProp, getOrganizationsManagedByUserId } from "../organization/organizationDAL";
import { controlRoomProblem, createControlRoom, isControlRoomAssetType, isVirtualContext } from "./controlRoom";
import { getControlRoomData } from "./controlRoomData";
import { getControlRoomLogs, MAX_PIPELINE_LOGS, pipelineLogLevelsOf } from "./controlRoomLogs";
import {
	getOrganizationOverview,
	MAX_UNAVAILABLE_STATUSES,
	overviewPeriodOf,
	unavailableStatusesOf,
} from "./organizationOverview";
import { isThisUserOrgAdmin } from "../user/userDAL";
import infoLogger from "../../utils/logger/infoLogger";
import CreateAssetTypeDto from "./assetType.dto";
import IAssetType from "./assetType.interface";
import HttpException from "../../exceptions/HttpException";
import { IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { checkDeletion, expensiveResourcesOfAsset, topicsOfAsset } from "../../utils/permissions/deletePolicy";
import { measurementsProblems } from "../../utils/measurements/measurements";
import { createTopic } from "../topic/topicDAL";
import { assetTopicDescription, assetTopicsRefProblems } from "./assetTopicRefs";
import IAssetTopic from "./assetTopic.interface";
import { getDigitalTwinByProp } from "../digitalTwin/digitalTwinDAL";
import {
	ASSET_STATE_SNAPSHOT_MAX_MINUTES,
	getAssetStateHistorySettings,
	getAssetStateView,
	setAssetStateHistorySettings,
} from "./assetStateDAL";
import { getSubassets, parentOfAsset } from "../assetGraph/assetGraphDAL";

class AssetController implements IController {
	public path = "/asset";

	public router = Router();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(`${this.path}_types/user_managed/`, userAuth, this.getAssetTypesManagedByUser)
			.get(
				`${this.path}_types_in_org/:orgId/`,
				organizationAdminAuth,
				organizationExists,
				this.getAssetTypesInOrg
			)
			.get(
				`${this.path}_type/:orgId/:propName/:propValue`,
				organizationAdminAuth,
				organizationExists,
				this.getAssetTypeByProp
			)
			.delete(
				`${this.path}_type/:orgId/:propName/:propValue`,
				organizationAdminAuth,
				organizationExists,
				this.deleteAssetTypeByProp
			)
			.patch(
				`${this.path}_type/:orgId/:propName/:propValue`,
				organizationAdminAuth,
				organizationExists,
				validationMiddleware<CreateAssetTypeDto>(CreateAssetTypeDto, true),
				this.updateAssetTypeByProp
			)
			.post(
				`${this.path}_type/:orgId`,
				organizationAdminAuth,
				organizationExists,
				validationMiddleware<CreateAssetTypeDto>(CreateAssetTypeDto),
				this.createAssetType
			);

		this.router
			.get(`${this.path}s/user_managed/`, userAuth, this.getAssetsManagedByUser)
			.get(`${this.path}s_in_org/:orgId/`, organizationAdminAuth, organizationExists, this.getAssetsInOrg)
			.get(`${this.path}s_in_group/:groupId`, groupExists, groupViewerAuth, this.getAssetsInGroup)
			.get(`${this.path}/:groupId/:propName/:propValue`, groupExists, groupViewerAuth, this.getAssetByProp)
			.delete(`${this.path}/:groupId/:propName/:propValue`, groupExists, groupEditorAuth, this.deleteAssetByProp)
			.patch(
				`${this.path}/:groupId/:propName/:propValue`,
				groupExists,
				groupEditorAuth,
				validationMiddleware<CreateAssetDto>(CreateAssetDto, true),
				this.updateAssetByProp
			)
			.post(
				`${this.path}/:groupId`,
				groupExists,
				groupEditorAuth,
				validationMiddleware<CreateAssetDto>(CreateAssetDto),
				this.createAsset
			);

		this.router
			.get(`${this.path}_topics/user_managed/`, userAuth, this.getAssetTopicsManagedByUser)
			.get(
				`${this.path}_topics/:groupId/:assetId`,
				groupExists,
				groupViewerAuth,
				this.getAssetTopicsByAssetId
			)
			.post(
				`${this.path}_computed_topic/:groupId/:assetId`,
				groupExists,
				groupEditorAuth,
				this.createComputedTopic
			)
			// the Viewer's "Asset state" panel: the current state of the digital twin's asset (only reading: the
			// pipelines write it)
			.get(`${this.path}_state/:groupId/:digitalTwinId`, groupExists, groupViewerAuth, this.getAssetStateOfDigitalTwin)
			// what is kept of the asset's states (README, "Permissions": editors and administrators set it)
			.get(`${this.path}_state_history/:groupId/:assetId`, groupExists, groupViewerAuth, this.getAssetStateHistory)
			.put(`${this.path}_state_history/:groupId/:assetId`, groupExists, groupEditorAuth, this.putAssetStateHistory)
			// the control room of a group or the overview of an organization (in its default group): its virtual
			// asset and digital twin (controlRoom.ts; README, "Permissions": only the group's administrators)
			.post(`/control_room/:groupId`, groupExists, groupAdminAuth, this.postControlRoom)
			// Save as template: a template of the organization from an asset of the group (stage G3b)
			.post(`${this.path}_type_from_asset/:groupId/:assetId`, groupExists, groupAdminAuth, this.postTemplateFromAsset)
			// the copy of its template's viewer data to the twin of a new asset (stage G3c2)
			.get(`${this.path}_twin_copy/:groupId/:assetId`, groupExists, groupViewerAuth, this.getTwinCopy)
			// what the panels of a group's control room show (any member of the group)
			.get(`/control_room/:groupId/:digitalTwinId`, groupExists, groupViewerAuth, this.getControlRoomData)
			// what the pipelines of the group logged in the last days (controlRoomLogs.ts; README, "Permissions": only the
			// group's editors and administrators)
			.get(`/control_room_logs/:groupId/:digitalTwinId`, groupExists, groupEditorAuth, this.getControlRoomLogs)
			// the indicators of the organization (organizationOverview.ts; README, "Permissions": only the organization's
			// administrators and the platform's administrators, though the overview lives in the default group)
			.get(`/organization_overview/:groupId/:digitalTwinId`, groupExists, groupViewerAuth, this.getOrganizationOverview)
			.get(`/system_metrics/:groupId/:digitalTwinId`, groupExists, groupViewerAuth, this.getSystemMetrics);
	}

	private postControlRoom = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const context = (req.body as { context?: unknown } | undefined)?.context ?? "group";
			if (!isVirtualContext(context)) {
				throw new HttpException(req, res, 400, `context must be "group" or "organization"`);
			}
			const problem = controlRoomProblem(req.group, context);
			if (problem) throw new HttpException(req, res, 400, problem);
			const organization = await getOrganizationByProp("id", req.group.orgId);
			const room = await createControlRoom(req.group, context, organization?.name ?? `organization ${req.group.orgId}`);
			const what = context === "group" ? "control room of the group" : "overview of the organization";
			if (!room) throw new HttpException(req, res, 409, `The ${what} already exists`);
			const message = room.created === "both" ? `The ${what} has been created` : `The digital twin of the ${what} has been created again`;
			infoLogger(req, res, 200, message);
			res.status(201).json({ message, assetId: room.asset.id, digitalTwinId: room.digitalTwin.id });
		} catch (error) {
			next(error);
		}
	};

	// the digital twin of the request must be the group's control room (its asset, the virtual asset of context "group")
	private checkControlRoomTwin = async (req: IRequestWithGroup, res: Response): Promise<void> => {
		const digitalTwinId = parseInt(req.params.digitalTwinId, 10);
		const digitalTwin = Number.isInteger(digitalTwinId) ? await getDigitalTwinByProp("id", digitalTwinId) : null;
		if (!digitalTwin || Number(digitalTwin.groupId) !== Number(req.group.id)) {
			throw new ItemNotFoundException(req, res, "The digital twin", "id", req.params.digitalTwinId);
		}
		const asset = await getAssetByPropName("id", digitalTwin.assetId);
		if (asset?.context !== "group") {
			const text =
				asset?.context === "organization"
					? "The panels of the organization overview come with its indicators"
					: "This digital twin is not a group's control room";
			throw new HttpException(req, res, 400, text);
		}
	};

	private getControlRoomData = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			await this.checkControlRoomTwin(req, res);
			// the pipeline logs only for the editors and administrators (README, "Permissions")
			const canSeeLogs = groupRoleRank(req.groupRole) >= groupRoleRank("Editor");
			res.status(200).json(await getControlRoomData(Number(req.group.id), req.group.groupUid, canSeeLogs));
		} catch (error) {
			next(error);
		}
	};

	private getControlRoomLogs = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			await this.checkControlRoomTwin(req, res);
			const levels = pipelineLogLevelsOf(req.query.levels);
			const limit = req.query.limit === undefined ? MAX_PIPELINE_LOGS : Number(req.query.limit);
			res.status(200).json(await getControlRoomLogs(Number(req.group.id), req.group.groupUid, levels, limit));
		} catch (error) {
			next(error);
		}
	};

	private getOrganizationOverview = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const user = req.user as { id: number; isGrafanaAdmin?: boolean };
			const orgId = Number(req.group.orgId);
			if (user.isGrafanaAdmin !== true && !(await isThisUserOrgAdmin(user.id, orgId))) {
				// 403 (not 401): a 401 makes the browser renew its session and retry
				throw new HttpException(req, res, 403, "The organization overview is only for the organization's administrators");
			}
			const digitalTwinId = parseInt(req.params.digitalTwinId, 10);
			const digitalTwin = Number.isInteger(digitalTwinId) ? await getDigitalTwinByProp("id", digitalTwinId) : null;
			if (!digitalTwin || Number(digitalTwin.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The digital twin", "id", req.params.digitalTwinId);
			}
			const asset = await getAssetByPropName("id", digitalTwin.assetId);
			if (asset?.context !== "organization") {
				throw new HttpException(req, res, 400, "This digital twin is not the organization overview");
			}
			const unavailable = unavailableStatusesOf(req.query.unavailable);
			if (!unavailable) {
				throw new HttpException(req, res, 400, `unavailable: at most ${MAX_UNAVAILABLE_STATUSES} statuses, separated by commas`);
			}
			res.status(200).json(await getOrganizationOverview(orgId, overviewPeriodOf(req.query.period), unavailable));
		} catch (error) {
			next(error);
		}
	};

	// The "System metrics" panel of the digital twin of "System monitoring" (G4e, systemMetrics.ts): for the members of
	// the platform's group (that of the administrators), as its Grafana dashboards were
	private getSystemMetrics = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			if (!req.group.isAdminGroup) {
				throw new HttpException(req, res, 403, "The system metrics are only for the platform's group");
			}
			const digitalTwinId = parseInt(req.params.digitalTwinId, 10);
			const digitalTwin = Number.isInteger(digitalTwinId) ? await getDigitalTwinByProp("id", digitalTwinId) : null;
			if (!digitalTwin || Number(digitalTwin.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The digital twin", "id", req.params.digitalTwinId);
			}
			const asset = await getAssetByPropName("id", digitalTwin.assetId);
			if (asset?.description !== SYSTEM_MONITORING_ASSET) {
				throw new HttpException(req, res, 400, "This digital twin is not that of System monitoring");
			}
			const view = req.query.view ?? "overview";
			if (!isSystemMetricsView(view)) throw new HttpException(req, res, 400, `view is one of ${SYSTEM_METRICS_VIEWS.join(", ")}`);
			const query = systemMetricsQueryOf(req.query as Record<string, unknown>);
			if (typeof query === "string") throw new HttpException(req, res, 400, query);
			res.status(200).json(await getSystemMetrics(view, query));
		} catch (error) {
			next(error);
		}
	};

	// the asset types of the virtual assets are only theirs (controlRoom.ts)
	private checkNotControlRoomType = async (req: IRequestWithGroup, res: Response, assetTypeId: unknown): Promise<void> => {
		if (assetTypeId === undefined || assetTypeId === null) return;
		const assetType = await getAssetTypeByPropName(req.group.orgId, "id", Number(assetTypeId));
		// a template of the group's organization (templates are per organization)
		if (!assetType) throw new HttpException(req, res, 400, "The asset template is not of the group's organization");
		if (isControlRoomAssetType(assetType.type)) {
			throw new HttpException(req, res, 400, `"${assetType.type}" is the type of a control room: choose another one`);
		}
	};

	// a template of the platform (of every organization, stage G3d) is changed only by a platform administrator
	private checkPlatformTemplate = (req: Request, res: Response, assetType: IAssetType): void => {
		const user = (req as IRequestWithUser).user as { isGrafanaAdmin?: boolean } | undefined;
		if (assetType.isPlatform && user?.isGrafanaAdmin !== true) {
			throw new HttpException(req, res, 403, "A template of the platform is changed only by a platform administrator");
		}
	};

	// the asset of the route (groupExists has checked that it is of the group)
	private assetOfRoute = async (req: IRequestWithGroup, res: Response) => {
		const assetId = parseInt(req.params.assetId, 10);
		const asset = Number.isInteger(assetId) ? await getAssetByPropName("id", assetId) : null;
		if (!asset || Number(asset.groupId) !== Number(req.group.id)) {
			throw new ItemNotFoundException(req, res, "The asset", "id", req.params.assetId);
		}
		return asset;
	};

	private getAssetStateHistory = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const asset = await this.assetOfRoute(req, res);
			res.status(200).json(await getAssetStateHistorySettings(req.group.groupUid, asset.assetUid));
		} catch (error) {
			next(error);
		}
	};

	private putAssetStateHistory = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const asset = await this.assetOfRoute(req, res);
			const body = (req.body ?? {}) as { statusChanges?: unknown; snapshotMinutes?: unknown; geolocation?: unknown };
			if (body.geolocation !== undefined && typeof body.geolocation !== "boolean") {
				throw new HttpException(req, res, 400, "geolocation must be true or false");
			}
			// the route is kept for a whole fleet: set on its root asset
			if (body.geolocation === true && asset.nature === "conceptual") {
				throw new HttpException(req, res, 409, "A conceptual asset has no position: it keeps no route");
			}
			if (body.geolocation === true && (await parentOfAsset(Number(asset.id)))) {
				throw new HttpException(req, res, 409, "This asset is a subasset: keep the route on its root asset, for its whole fleet");
			}
			const minutes = body.snapshotMinutes ?? 0;
			if (typeof body.statusChanges !== "boolean") {
				throw new HttpException(req, res, 400, "statusChanges must be true or false");
			}
			if (
				typeof minutes !== "number" ||
				!Number.isInteger(minutes) ||
				minutes < 0 ||
				minutes > ASSET_STATE_SNAPSHOT_MAX_MINUTES
			) {
				throw new HttpException(
					req,
					res,
					400,
					`snapshotMinutes must be a whole number of minutes from 0 to ${ASSET_STATE_SNAPSHOT_MAX_MINUTES}`
				);
			}
			await setAssetStateHistorySettings(
				req.group.groupUid,
				asset.assetUid,
				body.statusChanges,
				minutes,
				body.geolocation as boolean | undefined
			);
			res.status(200).json(await getAssetStateHistorySettings(req.group.groupUid, asset.assetUid));
		} catch (error) {
			next(error);
		}
	};

	private getAssetStateOfDigitalTwin = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const digitalTwinId = parseInt(req.params.digitalTwinId, 10);
			const digitalTwin = Number.isInteger(digitalTwinId) ? await getDigitalTwinByProp("id", digitalTwinId) : null;
			if (!digitalTwin || Number(digitalTwin.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The digital twin", "id", req.params.digitalTwinId);
			}
			const asset = await getAssetByPropName("id", digitalTwin.assetId);
			if (!asset || Number(asset.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The asset of the digital twin", "id", String(digitalTwin.assetId));
			}
			const view = await getAssetStateView(req.group.groupUid, asset.assetUid, asset.description);
			res.status(200).json(view);
		} catch (error) {
			next(error);
		}
	};

	// A new dtm2pdb_n topic of an asset, for its computed sensors: the values a pipeline computes and stores in the
	// IoT database (IoTDB node, Insert). Devices do not publish there (MQTT: none).
	private createComputedTopic = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const assetId = parseInt(req.params.assetId, 10);
			const asset = Number.isInteger(assetId) ? await getAssetByPropName("id", assetId) : null;
			if (!asset || Number(asset.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The asset", "id", req.params.assetId);
			}
			const refs = new Set((await getAssetTopicsUsingAssetId(assetId)).map((t) => t.topicRef));
			let n = 1;
			while (refs.has(`dtm2pdb_${n}`)) n++;
			const topicRef = `dtm2pdb_${n}`;
			const body = (req.body ?? {}) as { description?: unknown };
			const own = typeof body.description === "string" ? body.description.trim().slice(0, 120) : "";
			const description = assetTopicDescription("dtm2pdb", topicRef, own || "Computed measurements", asset.assetUid);
			const topic = await createTopic(req.group.id, { topicType: "dtm2pdb", description, natsAccessControl: "None" });
			await createAssetTopic(assetId, topic.id, topicRef);
			const message = `Topic ${topicRef} created for the computed sensors of the asset`;
			infoLogger(req, res, 200, message);
			res.status(200).json({ message, topicRef, topicId: topic.id });
		} catch (error) {
			next(error);
		}
	};

	private getAssetTypesManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let assetTypes: IAssetType[] = [];
			if (req.user.isGrafanaAdmin) {
				assetTypes = await getAllAssetTypes();
			} else {
				const orgIdsArray: number[] = [];
				const organizations = await getOrganizationsManagedByUserId(req.user.id);
				if (organizations.length !== 0) {
					orgIdsArray.push(...organizations.map((org) => org.id));
				}
				const groups = await getGroupsThatCanBeEditatedAndAdministratedByUserId(req.user.id);
				for (const group of groups) {
					if (orgIdsArray.indexOf(group.orgId) === -1) {
						orgIdsArray.push(group.orgId);
					}
				}
				assetTypes = await getAssetTypesByOrgsIdArray(orgIdsArray);
			}
			res.status(200).send(assetTypes);
		} catch (error) {
			next(error);
		}
	};

	private getAssetTypesInOrg = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const assetTypes = await getAssetTypesByOrgId(req.organization.id);
			res.status(200).send(assetTypes);
		} catch (error) {
			next(error);
		}
	};

	private getAssetTypeByProp = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidAssetTypePropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const orgId = req.organization.id;
			const assetType = await getAssetTypeByPropName(orgId, propName, propValue);
			if (!assetType) throw new ItemNotFoundException(req, res, "The asset type", propName, propValue);
			res.status(200).json(assetType);
		} catch (error) {
			next(error);
		}
	};

	private deleteAssetTypeByProp = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidAssetTypePropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const orgId = req.organization.id;
			const assetType = await getAssetTypeByPropName(orgId, propName, propValue);
			if (!assetType) throw new ItemNotFoundException(req, res, "The asset type", propName, propValue);
			if (assetType.isPredefined)
				throw new HttpException(req, res, 500, "Predefined asset type can not be deleted.");
			this.checkPlatformTemplate(req, res, assetType);
			// by its id: a name or uid of another organization's template is not this one
			await deleteAssetTypeByPropName("id", Number(assetType.id));
			// the files of its digital twin (stage G3c)
			await removeTemplateTwinFiles(templateOrgOf(assetType.orgId), assetType.assetTypeUid).catch((): void => undefined);
			const message = { message: "Asset template deleted: the assets made with it keep what they copied" };
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private updateAssetTypeByProp = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			const assetTypeData = req.body;
			if (!this.isValidAssetTypePropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const orgId = req.organization.id;
			let assetType = await getAssetTypeByPropName(orgId, propName, propValue);
			if (!assetType) throw new ItemNotFoundException(req, res, "The asset type", propName, propValue);
			if (isControlRoomAssetType(assetType.type)) {
				throw new HttpException(req, res, 400, `"${assetType.type}" is the type of the control rooms: it cannot be changed`);
			}
			this.checkPlatformTemplate(req, res, assetType);
			const applyToExisting = (assetTypeData as { applyToExisting?: unknown }).applyToExisting === true;
			const structure = await this.checkedStructure(req, res, assetTypeData.structure, orgId);
			assetType = { ...assetType, ...assetTypeData, structure: structure ?? null };
			await updateAssetTypeByPropName("id", Number(assetType.id), assetType);
			if ((assetTypeData as { removeTwin?: unknown }).removeTwin === true) {
				await setTemplateTwin(Number(assetType.id), null);
				await removeTemplateTwinFiles(templateOrgOf(assetType.orgId), assetType.assetTypeUid).catch((): void => undefined);
			}
			// what was made with the template keeps its copy, unless the editor asks to copy it again
			const applied = applyToExisting ? await applyAssetTemplate(Number(assetType.id)) : 0;
			const message = {
				message: applyToExisting
					? `Asset template updated, and copied again to its ${applied} asset${applied === 1 ? "" : "s"}`
					: "Asset template updated (the assets made with it keep what they copied)",
				applied,
			};
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	// The structure of a template (stage G3b) checked for its organization, as JSON; undefined when not given
	private checkedStructure = async (
		req: Request,
		res: Response,
		value: unknown,
		orgId: number
	): Promise<string | undefined> => {
		if (value === undefined || value === null || value === "") return undefined;
		const structure = parseStructure(value);
		if (!structure) {
			throw new HttpException(req, res, 400, "The structure must be a JSON object with topicsRef, sensorsRef and devices");
		}
		const problems = await structureProblems(structure, orgId);
		if (problems.length) throw new HttpException(req, res, 400, `The structure of the template: ${problems.join(". ")}`);
		return JSON.stringify(structure);
	};

	// Save as template (stage G3b): a new template of the group's organization from one of its assets
	private getTwinCopy = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const asset = await this.assetOfRoute(req, res);
			res.status(200).json(await copyProgressOfAsset(Number(asset.id)));
		} catch (error) {
			next(error);
		}
	};

	private postTemplateFromAsset = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const asset = await this.assetOfRoute(req, res);
			if (isVirtualContext(asset.context)) throw new HttpException(req, res, 400, "A control room is not made from a template");
			const type = String((req.body as { type?: unknown })?.type ?? "").trim();
			if (!type || type.length > 40) throw new HttpException(req, res, 400, "The name of the template is required (40 characters at most)");
			if (isControlRoomAssetType(type)) throw new HttpException(req, res, 400, `"${type}" is the name of the control rooms' template`);
			const orgId = Number(req.group.orgId);
			if (await getAssetTypeByTypeAndOrgId(orgId, type)) {
				throw new HttpException(req, res, 409, `The organization already has an asset template "${type}"`);
			}
			const template = await templateFromAsset(Number(req.group.id), orgId, Number(asset.id), type);
			const withTwin = template.twinSummary ? ", with its digital twin's viewer data" : "";
			const message = { message: `The asset template "${type}" has been made from "${asset.description}"${withTwin}`, id: template.id };
			infoLogger(req, res, 200, message.message);
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private createAssetType = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let assetTypeData: CreateAssetTypeDto = req.body;
			const orgId = req.organization.id;
			if (isControlRoomAssetType(assetTypeData.type?.trim())) {
				throw new HttpException(req, res, 400, `"${assetTypeData.type}" is the name of the control rooms' type: choose another one`);
			}
			const structure = await this.checkedStructure(req, res, assetTypeData.structure, orgId);
			assetTypeData = { ...assetTypeData, orgId, ...(structure !== undefined ? { structure } : {}) };
			await createNewAssetType(assetTypeData);
			const message = { message: `A new asset template has been created` };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private getAssetsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let assets: IAsset[] = [];
			if (req.user.isGrafanaAdmin) {
				assets = await getAllAssets();
			} else {
				const groups = await getGroupsThatCanBeEditatedAndAdministratedByUserId(req.user.id);
				const organizations = await getOrganizationsManagedByUserId(req.user.id);
				if (organizations.length !== 0) {
					const orgIdsArray = organizations.map((org) => org.id);
					const groupsInOrgs = await getAllGroupsInOrgArray(orgIdsArray);
					const groupsIdArray = groups.map((group) => group.id);
					groupsInOrgs.forEach((groupInOrg) => {
						if (groupsIdArray.indexOf(groupInOrg.id) === -1) groups.push(groupInOrg);
					});
				}
				if (groups.length !== 0) {
					const groupsIdArray = groups.map((group) => group.id);
					assets = await getAssetsByGroupsIdArray(groupsIdArray);
				}
			}
			res.status(200).send(assets);
		} catch (error) {
			next(error);
		}
	};

	private getAssetsInOrg = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const assets = await getAssetsByOrgId(req.organization.id);
			res.status(200).send(assets);
		} catch (error) {
			next(error);
		}
	};

	private getAssetsInGroup = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const assets = await getAssetsByOrgId(req.group.id);
			res.status(200).send(assets);
		} catch (error) {
			next(error);
		}
	};

	private getAssetByProp = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidAssetPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const asset = await getAssetByPropName(propName, propValue);
			// only an asset of the route's group (the group checked by groupViewerAuth)
			if (!asset || Number(asset.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The asset", propName, propValue);
			}
			res.status(200).json(asset);
		} catch (error) {
			next(error);
		}
	};

	private deleteAssetByProp = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidAssetPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const asset = await getAssetByPropName(propName, propValue);
			if (!asset || Number(asset.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The asset", propName, propValue);
			}
			// an Editor: only without expensive resources; anyone: confirming the loss of its stored measurements
			await checkDeletion(
				req,
				res,
				"this asset",
				() => expensiveResourcesOfAsset(asset.id),
				() => topicsOfAsset(asset.id)
			);
			// its digital twin goes with it, with its calculations, topics, dashboard and files (stage G4b)
			const digitalTwin = await getDigitalTwinByProp("asset_id", asset.id);
			if (digitalTwin) await removeTwin(digitalTwin);
			await deleteAssetTopics(asset.id);
			await deleteAssetByPropName(propName, propValue);
			// its subassets are root assets now: each one gets its digital twin (stage G4b)
			for (const root of await rootAssetsWithoutTwin(Number(req.group.id))) {
				const sub = await getAssetByPropName("id", root.assetId);
				if (sub) await createDefaultTwin(req.group, sub).catch((): null => null);
			}
			const message = { message: "Asset deleted successfully" };
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private updateAssetByProp = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			const assetData = req.body;
			if (!this.isValidAssetPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			let asset = await getAssetByPropName(propName, propValue);
			if (!asset || Number(asset.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The asset", propName, propValue);
			}
			if (typeof assetData.description === "string") {
				assetData.description = assetData.description.trim();
				await this.checkAssetDescription(req, res, asset.groupId, assetData.description, asset.id);
			}
			if (isVirtualContext(asset.context)) {
				// a control room keeps its type (its icon), and its context never changes
				delete assetData.assetTypeId;
			} else {
				await this.checkNotControlRoomType(req, res, assetData.assetTypeId);
			}
			delete assetData.context;
			const look = this.customLook(req, res, asset, assetData);
			const nature = await this.natureChange(req, res, asset, assetData);
			const place = await this.placeAsked(req, res, assetData);
			const before = { longitude: Number(asset.longitude), latitude: Number(asset.latitude) };
			asset = { ...asset, ...assetData };
			await updateAssetByPropName(propName, propValue, asset, look);
			const moved = Number(asset.longitude) !== before.longitude || Number(asset.latitude) !== before.latitude;
			if (asset.nature === "conceptual") await setAssetPlace(Number(asset.groupId), Number(asset.id), null);
			else if (place !== undefined || moved) await setAssetPlace(Number(asset.groupId), Number(asset.id), place);
			if (nature) {
				await setNatureOfSubassets(Number(asset.groupId), nature.subassetIds, nature.to, asset.longitude, asset.latitude);
			}
			const message = { message: "Asset updated successfully" };
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	// The floor and space a request asks for an asset, checked and taken out of it: null, nowhere; undefined, it does not
	// say (those its position is in). An asset without a position goes to the middle of them.
	private placeAsked = async (
		req: IRequestWithGroup,
		res: Response,
		assetData: Partial<CreateAssetDto>
	): Promise<{ floorId: number; spaceId: number | null } | null | undefined> => {
		const { floorId, spaceId } = assetData;
		delete assetData.floorId;
		delete assetData.spaceId;
		if (floorId === undefined && spaceId === undefined) return undefined;
		try {
			const place = await checkedAssetPlace(Number(req.group.id), { floorId, spaceId });
			if (place?.point && assetData.longitude === 0 && assetData.latitude === 0) {
				[assetData.longitude, assetData.latitude] = place.point;
				if (place.spaceId === null) place.spaceId = place.spaceOfPoint ?? null;
			}
			return place && { floorId: place.floorId, spaceId: place.spaceId };
		} catch (error) {
			throw error instanceof PlaceRefused ? new HttpException(req, res, error.status, error.message) : error;
		}
	};

	// The look of an asset without template: its icon checked, its marker made from it. On an edit (asset): what changes,
	// or null when it has a template (its look is the template's)
	private customLook = (
		req: Request,
		res: Response,
		asset: IAsset | null,
		assetData: Partial<CreateAssetDto>
	): ICustomLook | null => {
		const { iconSvgString, iconSvgFileName, geolocationMode } = assetData;
		delete assetData.iconSvgString;
		delete assetData.iconSvgFileName;
		delete assetData.geolocationMode;
		const templateId = assetData.assetTypeId === undefined ? asset?.assetTypeId : assetData.assetTypeId;
		if (templateId || isVirtualContext(asset?.context)) return null;
		if (geolocationMode !== undefined && geolocationMode !== "static" && geolocationMode !== "dynamic") {
			throw new HttpException(req, res, 400, "geolocationMode is static or dynamic");
		}
		const look: ICustomLook = { geolocationMode };
		if (iconSvgString) {
			const problem = iconProblem(iconSvgString);
			if (problem) throw new HttpException(req, res, 400, problem);
			look.iconSvgString = normalizedIcon(iconSvgString);
			look.iconSvgFileName = typeof iconSvgFileName === "string" ? iconSvgFileName.slice(0, 100) : "-";
			look.markerSvgString = markerOfIcon(look.iconSvgString);
		} else if (!asset) {
			throw new HttpException(req, res, 400, "An asset without template needs its icon");
		} else if (geolocationMode === "dynamic" && !asset.markerSvgString && !iconProblem(asset.iconSvgString)) {
			// it starts to move: its marker, from the icon it has
			look.markerSvgString = markerOfIcon(normalizedIcon(asset.iconSvgString));
		}
		// it leaves its template
		if (asset?.assetTypeId) look.typeName = CUSTOM_TYPE;
		return look;
	};

	// A change of nature (docs/grafo_assets.md §18.5): only on a root asset, its subassets with it. To conceptual: without
	// geolocation sensors nor the route, and its position goes; to physical: its position (the group's centre when none
	// is given). null: no change.
	private natureChange = async (
		req: IRequestWithGroup,
		res: Response,
		asset: IAsset,
		assetData: Partial<CreateAssetDto>
	): Promise<{ to: "physical" | "conceptual"; subassetIds: number[] } | null> => {
		const from = asset.nature ?? "physical";
		const to = assetData.nature;
		if (to === undefined || to === from) {
			if (from === "conceptual") {
				// a conceptual asset has no position, whatever the body says
				assetData.longitude = 0;
				assetData.latitude = 0;
			}
			return null;
		}
		if (isVirtualContext(asset.context)) throw new HttpException(req, res, 400, "A control room keeps its nature");
		if (asset.parentAssetId != null) {
			throw new HttpException(req, res, 409, "A subasset is of the nature of its root asset: change the nature of the root");
		}
		const subassetIds = (await getSubassets(Number(asset.id))).map((s) => s.assetId);
		if (to === "conceptual") {
			const sensors = await geolocationSensorsOfAssets([Number(asset.id), ...subassetIds]);
			if (sensors.length > 0) {
				throw new HttpException(req, res, 409, `A conceptual asset has no position: delete first its geolocation sensors (${sensors.join(", ")})`);
			}
			const history = await getAssetStateHistorySettings(req.group.groupUid, asset.assetUid);
			if (history.geolocation) {
				throw new HttpException(req, res, 409, "The asset keeps the route of its fleet: turn it off first (Edit asset → State history)");
			}
			assetData.longitude = 0;
			assetData.latitude = 0;
		} else {
			const position = {
				longitude: Number(assetData.longitude ?? 0),
				latitude: Number(assetData.latitude ?? 0),
			} as CreateAssetDto;
			await checkInitialAssetGeolocation(req.group, position);
			assetData.longitude = position.longitude;
			assetData.latitude = position.latitude;
		}
		return { to, subassetIds };
	};

	// Assets are chosen by their description: it must be given and not be
	// another asset's of the group.
	private checkAssetDescription = async (
		req: Request,
		res: Response,
		groupId: number,
		description: string,
		exceptAssetId: number | null = null
	): Promise<void> => {
		if (description === "") {
			throw new HttpException(req, res, 400, "The asset description is required");
		}
		if (await isAssetDescriptionTaken(groupId, description, exceptAssetId)) {
			throw new HttpException(
				req,
				res,
				400,
				`The group already has an asset with the description "${description}". Assets are chosen by their description: use a different one.`
			);
		}
	};

	private createAsset = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const assetData: CreateAssetDto = req.body;
			assetData.description = (assetData.description || "").trim();
			await this.checkAssetDescription(req, res, req.group.id, assetData.description);
			assetData.assetTypeId = assetData.assetTypeId ?? null;
			const look = this.customLook(req, res, null, assetData);
			const sitePlace = await this.placeAsked(req, res, assetData);
			// its place in the asset graph (stage G4b): under an asset it is a subasset, of its root's nature and
			// without a digital twin, its template's subtree or subassets of its own
			const parentNodeUid = assetData.parentNodeUid ?? null;
			delete assetData.parentNodeUid;
			const place = await newAssetPlace(Number(req.group.id), parentNodeUid, assetData.nature === "conceptual" ? "conceptual" : "physical").catch(
				(e) => {
					if (e instanceof AssetGraphRefused) throw new HttpException(req, res, e.status, e.message);
					throw e;
				}
			);
			const isSubasset = place.rootAssetId !== null;
			let atRoot = false;
			if (isSubasset) {
				assetData.nature = place.rootNature ?? "physical";
				assetData.withTwin = false;
				assetData.withSubtree = false;
			}
			// without topics and sensors of its own (the asset graph): those of its template, or none
			if (assetData.topicsRef === undefined && assetData.sensorsRef === undefined) {
				const template = assetData.assetTypeId
					? await getAssetTypeByPropName(Number(req.group.orgId), "id", Number(assetData.assetTypeId))
					: null;
				const structure = parseStructure(template?.structure);
				assetData.topicsRef = (structure?.topicsRef ?? []).map((t) => ({ ...t, messageSchema: t.messageSchema ?? "{}" }));
				assetData.sensorsRef = (structure?.sensorsRef ?? []).map((s) => ({ ...s, measurements: s.measurements ?? "{}" }));
				if (structure?.devices.length && assetData.devices === undefined) assetData.devices = structure.devices;
			}
			assetData.topicsRef = assetData.topicsRef ?? [];
			assetData.sensorsRef = assetData.sensorsRef ?? [];
			// without a nature of its own, the asset is of its template's (stage G3a)
			if (assetData.nature === undefined && assetData.assetTypeId) {
				const template = await getAssetTypeByPropName(Number(req.group.orgId), "id", Number(assetData.assetTypeId));
				if (template?.nature === "conceptual") assetData.nature = "conceptual";
			}
			if (assetData.nature === "conceptual") {
				// the frame of a content: no position, no geolocation sensors (docs/grafo_assets.md §18)
				assetData.longitude = 0;
				assetData.latitude = 0;
				const geolocation = (assetData.sensorsRef ?? []).filter((s) => GEOLOCATION_SENSOR_TYPES.includes(s.sensorType));
				if (geolocation.length > 0) {
					throw new HttpException(req, res, 400, `A conceptual asset has no position: it cannot have geolocation sensors (${geolocation.map((s) => s.sensorRef).join(", ")})`);
				}
			} else {
				assetData.nature = "physical";
				// a subasset without position: that of its root asset
				if (isSubasset && assetData.longitude === 0 && assetData.latitude === 0) {
					atRoot = true;
					const root = await getAssetByPropName("id", Number(place.rootAssetId));
					if (root) {
						assetData.longitude = Number(root.longitude);
						assetData.latitude = Number(root.latitude);
					}
				}
				await checkInitialAssetGeolocation(req.group, assetData);
			}
			await this.checkNotControlRoomType(req, res, assetData.assetTypeId);
			// the name of each topic reference says its type (dev2pdb_n, dev2dtm_n, dtm2dev_n): pipelines find them by it
			const topicProblems = assetTopicsRefProblems(assetData.topicsRef ?? [], assetData.sensorsRef ?? []);
			if (topicProblems.length !== 0) {
				throw new HttpException(req, res, 400, topicProblems.join(". "));
			}
			for (const sensor of assetData.sensorsRef ?? []) {
				if (sensor.iconSvgString) {
					const wrong = iconProblem(sensor.iconSvgString);
					if (wrong) throw new HttpException(req, res, 400, `Sensor ${sensor.sensorRef ?? ""}: ${wrong}`);
				}
				const problems = measurementsProblems(sensor.measurements ?? sensor.payloadJsonSchema);
				if (problems.length !== 0) {
					throw new HttpException(req, res, 400, `Measurements of the sensor ${sensor.sensorRef ?? ""}: ${problems.join("; ")}`);
				}
			}
			// 400, not 401: a 401 makes the browser renew its session (and retry) as if the token had expired
			const wrongSensorTypes = await checkSensorReferences(req.group, assetData);
			if (wrongSensorTypes.length !== 0) {
				const errorMessage = `The organization of the group has no sensor template for: ${wrongSensorTypes.join(", ")}`;
				throw new HttpException(req, res, 400, errorMessage);
			}
			// the devices of its template (stage G3b), checked against its topics before anything is made
			const devices = parseStructure({ topicsRef: assetData.topicsRef ?? [], devices: assetData.devices ?? [] });
			if (!devices) throw new HttpException(req, res, 400, "devices must be a list of { name, topicsRef }");
			if (devices.devices.length) {
				const problems = await structureProblems({ ...devices, sensorsRef: [] }, Number(req.group.orgId));
				if (problems.length) throw new HttpException(req, res, 400, `The devices: ${problems.join(". ")}`);
			}
			delete assetData.devices;
			// the digital twin of its template (stage G3c): made with it, unless the form says no
			const withTwin = assetData.withTwin !== false;
			delete assetData.withTwin;
			const withSubtree = assetData.withSubtree !== false;
			delete assetData.withSubtree;
			const templateTwin = withTwin && assetData.assetTypeId ? await getTemplateTwin(Number(assetData.assetTypeId)) : null;
			const newAsset = await createNewAsset(req.group, { ...assetData, ...(look ?? {}) } as CreateAssetDto);
			if (sitePlace !== undefined && assetData.nature !== "conceptual") {
				await setAssetPlace(Number(req.group.id), Number(newAsset.id), sitePlace);
			} else if (atRoot) await copyAssetPlace(Number(place.rootAssetId), Number(newAsset.id));
			const warnings = await applyTemplateDevices(Number(req.group.id), Number(newAsset.id), devices.devices);
			// in its place of the asset graph
			const nodeUid = await nodeUidOfAsset(Number(newAsset.id));
			if (place.parentUid && nodeUid) {
				await moveNode(Number(req.group.id), nodeUid, place.parentUid, null).catch((e) =>
					warnings.push(`It is at the top of the asset graph: ${e instanceof Error ? e.message : String(e)}`)
				);
			}
			// its folders and subassets (stage G3e), from the template
			if (withSubtree && assetData.assetTypeId) {
				const template = await getAssetTypeByPropName(Number(req.group.orgId), "id", Number(assetData.assetTypeId));
				const subtree = parseStructure(template?.structure);
				if (subtree && (subtree.folders?.length || subtree.subassets?.length)) {
					warnings.push(...(await applyTemplateSubtree(req.group, newAsset, subtree)));
				}
			}
			let twinNote = "";
			let digitalTwinId: number | null = null;
			if (templateTwin?.twin && templateTwin.twin.complete === false) {
				warnings.push("The digital twin of the template is still being loaded: the asset has none");
			} else if (templateTwin?.twin) {
				try {
					const made = await twinFromTemplate(req.group, newAsset, templateTwin, templateTwin.twin);
					digitalTwinId = made.twin.id;
					twinNote = templateTwin.twin.files
						? "Its digital twin is made; the server is copying its viewer data, and its pipeline starts when they are in place"
						: "Its digital twin is made";
					if (made.missing.length) {
						warnings.push(`The 3D models of the twin point at sensors the asset does not have: ${made.missing.join(", ")}`);
					}
				} catch (error) {
					warnings.push(`Its digital twin could not be made: ${error instanceof Error ? error.message : String(error)}`);
				}
			}
			// a root asset without its template's twin gets the default one (stage G4b): the default pipeline, which
			// stores its measurements, and an empty viewer
			if (!isSubasset && digitalTwinId === null) {
				try {
					const twin = await createDefaultTwin(req.group, newAsset);
					digitalTwinId = twin ? Number(twin.id) : null;
				} catch (error) {
					warnings.push(`Its digital twin could not be made: ${error instanceof Error ? error.message : String(error)}`);
				}
			}
			const notes = [twinNote, ...warnings].filter(Boolean);
			const message = {
				message: notes.length ? `A new asset has been created. ${notes.join(". ")}` : `A new asset has been created`,
				assetId: newAsset.id,
				nodeUid,
				// its twin (made from the template, whose copy asset_twin_copy follows, or the default one)
				digitalTwinId,
				twinFiles: digitalTwinId && templateTwin?.twin ? templateTwin.twin.files : 0,
			};
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private getAssetTopicsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let assetTopics: IAssetTopic[] = [];
			if (req.user.isGrafanaAdmin) {
				assetTopics = await getAllAssetTopics();
			} else {
				const groups = await getGroupsThatCanBeEditatedAndAdministratedByUserId(req.user.id);
				const organizations = await getOrganizationsManagedByUserId(req.user.id);
				if (organizations.length !== 0) {
					const orgIdsArray = organizations.map((org) => org.id);
					const groupsInOrgs = await getAllGroupsInOrgArray(orgIdsArray);
					const groupsIdArray = groups.map((group) => group.id);
					groupsInOrgs.forEach((groupInOrg) => {
						if (groupsIdArray.indexOf(groupInOrg.id) === -1) groups.push(groupInOrg);
					});
				}
				if (groups.length !== 0) {
					const groupsIdArray = groups.map((group) => group.id);
					assetTopics = await getAssetTopicsByGroupsIdArray(groupsIdArray);
				}
			}
			res.status(200).send(assetTopics);
		} catch (error) {
			next(error);
		}
	};

	private getAssetTopicsByAssetId = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { assetId } = req.params;
			const id = parseInt(assetId, 10);
			const asset = Number.isInteger(id) ? await getAssetByPropName("id", id) : null;
			if (!asset || Number(asset.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The asset", "id", assetId);
			}
			const assetTopics = await getAssetTopicsUsingAssetId(id);
			if (!assetTopics) throw new ItemNotFoundException(req, res, "The asset topics", "assetId", assetId);
			res.status(200).json(assetTopics);
		} catch (error) {
			next(error);
		}
	};

	private isValidAssetPropName = (propName: string) => {
		const validPropName = ["id", "assetUid"];
		return validPropName.indexOf(propName) !== -1;
	};

	private isValidAssetTypePropName = (propName: string) => {
		const validPropName = ["id", "assetTypeUid"];
		return validPropName.indexOf(propName) !== -1;
	};
}

export default AssetController;
