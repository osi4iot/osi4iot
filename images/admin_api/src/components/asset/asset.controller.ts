import { seen } from "../groupRole/folderAccess";
import { seenByUser } from "../groupRole/userFolders";
import { type Id, isId, newRouter } from "../../types/id";
import { createDefaultTwin, removeTwin, rootAssetsWithoutTwin } from "../digitalTwin/defaultTwin";
import { getSystemMetrics, isSystemMetricsView, SYSTEM_METRICS_VIEWS, SYSTEM_MONITORING_ASSET, systemMetricsQueryOf } from "./systemMetrics";
import { AssetGraphRefused, moveNode, newAssetPlace, nodeUidOfAsset } from "../assetGraph/assetGraphDAL";
import { checkedAssetPlace, copyAssetPlace, PlaceRefused, setAssetPlace } from "../place/placeDAL";
import { iconProblem, markerOfIcon, normalizedIcon } from "../../utils/svgIcon";
import { applyDevices, applySubtree, parseStructure, structureProblems } from "../assetFile/assetStructure";
import { readAssetFile } from "../assetFile/assetFile";
import { twinFromFile } from "../assetFile/assetTwin";
import { lookOfSensor, measuresPosition } from "../../utils/sensorLook";
import { reachesAll, wholePipelineProblem } from "../digitalTwin/pipelineForRole";
import { NextFunction, Request, Response } from "express";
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
	createNewAsset,
	ICustomLook,
	deleteAssetByPropName,
	deleteAssetTopics,
	getAllAssetTopics,
	createAssetTopic,
	getAllAssets,
	getAssetByPropName,
	getAssetTopicsByGroupsIdArray,
	getAssetTopicsUsingAssetId,
	getAssetsByGroupsIdArray,
	getAssetsByOrgId,
	isAssetDescriptionTaken,
	updateAssetByPropName,
	geolocationSensorsOfAssets,
	setNatureOfSubassets,
} from "./assetDAL";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import { groupIdsOfUser } from "../group/userScope";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import IAsset from "./asset.interface";
import { getOrganizationByProp } from "../organization/organizationDAL";
import { controlRoomProblem, createControlRoom, isVirtualContext } from "./controlRoom";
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
import HttpException from "../../exceptions/HttpException";
import { IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { checkDeletion, expensiveResourcesOfAsset, topicsOfAsset } from "../../utils/permissions/deletePolicy";
import { measurementsProblems } from "../../utils/measurements/measurements";
import { createTopic } from "../topic/topicDAL";
import { assetTopicDescription, assetTopicsRefProblems } from "./assetTopicRefs";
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

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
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
		const digitalTwinId = req.params.digitalTwinId;
		const digitalTwin = isId(digitalTwinId) ? await getDigitalTwinByProp("id", digitalTwinId) : null;
		if (!digitalTwin || digitalTwin.groupId !== req.group.id) {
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
			res.status(200).json(await getControlRoomData(req.group.id, req.group.groupUid, canSeeLogs));
		} catch (error) {
			next(error);
		}
	};

	private getControlRoomLogs = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			if (!reachesAll(req.memberRole, "see"))
				throw new HttpException(req, res, 403, `The role "${req.memberRole.name}" does not see all the tabs of the pipelines, and their logs tell of them.`);
			await this.checkControlRoomTwin(req, res);
			const levels = pipelineLogLevelsOf(req.query.levels);
			const limit = req.query.limit === undefined ? MAX_PIPELINE_LOGS : Number(req.query.limit);
			res.status(200).json(await getControlRoomLogs(req.group.id, req.group.groupUid, levels, limit));
		} catch (error) {
			next(error);
		}
	};

	private getOrganizationOverview = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const user = req.user as { id: Id; isPlatformAdmin?: boolean };
			const orgId = req.group.orgId;
			if (user.isPlatformAdmin !== true && !(await isThisUserOrgAdmin(user.id, orgId))) {
				// 403 (not 401): a 401 makes the browser renew its session and retry
				throw new HttpException(req, res, 403, "The organization overview is only for the organization's administrators");
			}
			const digitalTwinId = req.params.digitalTwinId;
			const digitalTwin = isId(digitalTwinId) ? await getDigitalTwinByProp("id", digitalTwinId) : null;
			if (!digitalTwin || digitalTwin.groupId !== req.group.id) {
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
			const digitalTwinId = req.params.digitalTwinId;
			const digitalTwin = isId(digitalTwinId) ? await getDigitalTwinByProp("id", digitalTwinId) : null;
			if (!digitalTwin || digitalTwin.groupId !== req.group.id) {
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

	// the asset of the route (groupExists has checked that it is of the group)
	private assetOfRoute = async (req: IRequestWithGroup, res: Response) => {
		const assetId = req.params.assetId;
		const asset = isId(assetId) ? await getAssetByPropName("id", assetId) : null;
		if (!asset || asset.groupId !== req.group.id) {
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
			if (body.geolocation === true && (await parentOfAsset(asset.id))) {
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
			const digitalTwinId = req.params.digitalTwinId;
			const digitalTwin = isId(digitalTwinId) ? await getDigitalTwinByProp("id", digitalTwinId) : null;
			if (!digitalTwin || digitalTwin.groupId !== req.group.id) {
				throw new ItemNotFoundException(req, res, "The digital twin", "id", req.params.digitalTwinId);
			}
			const asset = await getAssetByPropName("id", digitalTwin.assetId);
			if (!asset || asset.groupId !== req.group.id) {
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
			const assetId = req.params.assetId;
			const asset = isId(assetId) ? await getAssetByPropName("id", assetId) : null;
			if (!asset || asset.groupId !== req.group.id) {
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

	private getAssetsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groupIds = await groupIdsOfUser(req);
			const assets = groupIds === null ? await getAllAssets() : await getAssetsByGroupsIdArray(groupIds);
			res.status(200).send(await seenByUser(req, "asset", assets, (asset) => asset.id));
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

	private getAssetsInGroup = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const assets = await getAssetsByGroupsIdArray([req.group.id]);
			res.status(200).send(seen(req.folderAccess, "asset", assets, (asset) => asset.id));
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
			if (!asset || asset.groupId !== req.group.id) {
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
			if (!asset || asset.groupId !== req.group.id) {
				throw new ItemNotFoundException(req, res, "The asset", propName, propValue);
			}
			const digitalTwin = await getDigitalTwinByProp("asset_id", asset.id);
			const refused = digitalTwin ? wholePipelineProblem(req.memberRole) : null;
			if (refused) throw new HttpException(req, res, 403, refused);
			// an Editor: only without expensive resources; anyone: confirming the loss of its stored measurements
			await checkDeletion(
				req,
				res,
				"this asset",
				() => expensiveResourcesOfAsset(asset.id),
				() => topicsOfAsset(asset.id)
			);
			// its digital twin goes with it, with its calculations, topics, dashboard and files (stage G4b)
			if (digitalTwin) await removeTwin(digitalTwin);
			await deleteAssetTopics(asset.id);
			await deleteAssetByPropName(propName, propValue);
			// its subassets are root assets now: each one gets its digital twin (stage G4b)
			for (const root of await rootAssetsWithoutTwin(req.group.id)) {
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
			if (!asset || asset.groupId !== req.group.id) {
				throw new ItemNotFoundException(req, res, "The asset", propName, propValue);
			}
			if (typeof assetData.description === "string") {
				assetData.description = assetData.description.trim();
				await this.checkAssetDescription(req, res, asset.groupId, assetData.description, asset.id);
			}
			delete assetData.context;
			delete assetData.file;
			const look = this.lookOf(req, res, asset, assetData);
			const nature = await this.natureChange(req, res, asset, assetData);
			const place = await this.placeAsked(req, res, assetData);
			const before = { longitude: Number(asset.longitude), latitude: Number(asset.latitude) };
			asset = { ...asset, ...assetData };
			await updateAssetByPropName(propName, propValue, asset, look);
			const moved = Number(asset.longitude) !== before.longitude || Number(asset.latitude) !== before.latitude;
			if (asset.nature === "conceptual") await setAssetPlace(asset.groupId, asset.id, null);
			else if (place !== undefined || moved) await setAssetPlace(asset.groupId, asset.id, place);
			if (nature) {
				await setNatureOfSubassets(asset.groupId, nature.subassetIds, nature.to, asset.longitude, asset.latitude);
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
	): Promise<{ floorId: Id; spaceId: Id | null } | null | undefined> => {
		const { floorId, spaceId } = assetData;
		delete assetData.floorId;
		delete assetData.spaceId;
		if (floorId === undefined && spaceId === undefined) return undefined;
		try {
			const place = await checkedAssetPlace(req.group.id, { floorId, spaceId });
			if (place?.point && assetData.longitude === 0 && assetData.latitude === 0) {
				[assetData.longitude, assetData.latitude] = place.point;
				if (place.spaceId === null) place.spaceId = place.spaceOfPoint ?? null;
			}
			return place && { floorId: place.floorId, spaceId: place.spaceId };
		} catch (error) {
			throw error instanceof PlaceRefused ? new HttpException(req, res, error.status, error.message) : error;
		}
	};

	// The look of an asset: its icon checked, its marker made from it. On an edit (asset): what changes, or null when it is
	// a control room, which keeps its icon
	private lookOf = (req: Request, res: Response, asset: IAsset | null, assetData: Partial<CreateAssetDto>): ICustomLook | null => {
		const { iconSvgString, iconSvgFileName, geolocationMode } = assetData;
		delete assetData.iconSvgString;
		delete assetData.iconSvgFileName;
		delete assetData.geolocationMode;
		delete assetData.assetType;
		delete assetData.markerSvgString;
		if (isVirtualContext(asset?.context)) return null;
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
			throw new HttpException(req, res, 400, "An asset needs its icon");
		} else if (geolocationMode === "dynamic" && !asset.markerSvgString && !iconProblem(asset.iconSvgString)) {
			// it starts to move: its marker, from the icon it has
			look.markerSvgString = markerOfIcon(normalizedIcon(asset.iconSvgString));
		}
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
	): Promise<{ to: "physical" | "conceptual"; subassetIds: Id[] } | null> => {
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
		const subassetIds = (await getSubassets(asset.id)).map((s) => s.assetId);
		if (to === "conceptual") {
			const sensors = await geolocationSensorsOfAssets([asset.id, ...subassetIds]);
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
		groupId: Id,
		description: string,
		exceptAssetId: Id | null = null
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

	private createAsset = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const assetData: CreateAssetDto = req.body;
			assetData.description = (assetData.description || "").trim();
			await this.checkAssetDescription(req, res, req.group.id, assetData.description);
			// the file of an asset, checked whole before anything is made
			const refused = assetData.file ? wholePipelineProblem(req.memberRole) : null;
			if (refused) throw new HttpException(req, res, 403, refused);
			const read = assetData.file ? readAssetFile(assetData.file) : null;
			const fileAsset = assetData.file?.asset as { iconSvgString?: string } | undefined;
			delete assetData.file;
			if (read && "problems" in read) throw new HttpException(req, res, 400, `The file: ${read.problems.join(". ")}`);
			const file = read && !("problems" in read) ? read : null;
			const sameIcon = !!file && assetData.iconSvgString === fileAsset?.iconSvgString;
			const look = this.lookOf(req, res, null, assetData);
			// (the icon of the file as it came keeps its marker, which may not be the one made from the icon)
			if (sameIcon && file.markerSvgString) look.markerSvgString = file.markerSvgString;
			const sitePlace = await this.placeAsked(req, res, assetData);
			// its place in the asset graph (stage G4b): under an asset it is a subasset, of its root's nature and
			// without a digital twin nor subassets of its own
			const parentNodeUid = assetData.parentNodeUid ?? null;
			delete assetData.parentNodeUid;
			const place = await newAssetPlace(req.group.id, parentNodeUid, assetData.nature === "conceptual" ? "conceptual" : "physical").catch(
				(e) => {
					if (e instanceof AssetGraphRefused) throw new HttpException(req, res, e.status, e.message);
					throw e;
				}
			);
			const isSubasset = place.rootAssetId !== null;
			let atRoot = false;
			if (isSubasset) {
				if (file) throw new HttpException(req, res, 400, "The asset of a file is a root asset: make it at the top or in a folder");
				assetData.nature = place.rootNature ?? "physical";
			}
			if (file) {
				assetData.topicsRef = file.structure.topicsRef.map((t) => ({ ...t, messageSchema: t.messageSchema ?? "{}" }));
				assetData.sensorsRef = file.structure.sensorsRef.map((s) => ({ ...s, measurements: s.measurements ?? "{}" }));
				assetData.devices = file.structure.devices;
			}
			assetData.topicsRef = assetData.topicsRef ?? [];
			assetData.sensorsRef = assetData.sensorsRef ?? [];
			if (assetData.nature === "conceptual") {
				// the frame of a content: no position, no geolocation sensors (docs/grafo_assets.md §18)
				assetData.longitude = 0;
				assetData.latitude = 0;
				const geolocation = (assetData.sensorsRef ?? []).filter((s) => measuresPosition(lookOfSensor(s).measurements));
				if (geolocation.length > 0) {
					throw new HttpException(req, res, 400, `A conceptual asset has no position: it cannot have geolocation sensors (${geolocation.map((s) => s.sensorRef).join(", ")})`);
				}
			} else {
				assetData.nature = "physical";
				// a subasset without position: that of its root asset
				if (isSubasset && assetData.longitude === 0 && assetData.latitude === 0) {
					atRoot = true;
					const root = await getAssetByPropName("id", place.rootAssetId);
					if (root) {
						assetData.longitude = Number(root.longitude);
						assetData.latitude = Number(root.latitude);
					}
				}
				await checkInitialAssetGeolocation(req.group, assetData);
			}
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
			// its devices, checked against its topics before anything is made
			const devices = parseStructure({ topicsRef: assetData.topicsRef ?? [], devices: assetData.devices ?? [] });
			if (!devices) throw new HttpException(req, res, 400, "devices must be a list of { name, topicsRef }");
			if (devices.devices.length) {
				const problems = structureProblems({ ...devices, sensorsRef: [] });
				if (problems.length) throw new HttpException(req, res, 400, `The devices: ${problems.join(". ")}`);
			}
			delete assetData.devices;
			const newAsset = await createNewAsset(req.group, { ...assetData, ...look, assetType: file?.type } as CreateAssetDto);
			if (sitePlace !== undefined && assetData.nature !== "conceptual") {
				await setAssetPlace(req.group.id, newAsset.id, sitePlace);
			} else if (atRoot) await copyAssetPlace(place.rootAssetId, newAsset.id);
			const warnings = await applyDevices(req.group.id, newAsset.id, devices.devices);
			// in its place of the asset graph
			const nodeUid = await nodeUidOfAsset(newAsset.id);
			if (place.parentUid && nodeUid) {
				await moveNode(req.group.id, nodeUid, place.parentUid, null).catch((e) =>
					warnings.push(`It is at the top of the asset graph: ${e instanceof Error ? e.message : String(e)}`)
				);
			}
			let digitalTwinId: Id | null = null;
			if (file) {
				warnings.push(...(await applySubtree(req.group, newAsset, file.structure)));
				if (file.twin) {
					try {
						const made = await twinFromFile(req.group, newAsset, file.twin);
						digitalTwinId = made.twin.id;
						if (made.missing.length) {
							warnings.push(`The 3D models of the twin point at sensors the asset does not have: ${made.missing.join(", ")}`);
						}
					} catch (error) {
						warnings.push(`Its digital twin could not be made as in the file: ${error instanceof Error ? error.message : String(error)}`);
					}
				}
			}
			// the files of the twin of a file are sent only to that one, not to a default one
			const withFiles = digitalTwinId !== null;
			// any other root asset gets the default twin: the default pipeline, which stores its measurements, and an empty
			// viewer
			if (!isSubasset && digitalTwinId === null) {
				try {
					const twin = await createDefaultTwin(req.group, newAsset);
					digitalTwinId = twin ? twin.id : null;
				} catch (error) {
					warnings.push(`Its digital twin could not be made: ${error instanceof Error ? error.message : String(error)}`);
				}
			}
			const notes = warnings.filter(Boolean);
			const message = {
				message: notes.length ? `A new asset has been created. ${notes.join(". ")}` : `A new asset has been created`,
				assetId: newAsset.id,
				nodeUid,
				digitalTwinId,
				// its twin waits for its files (asset_file_part, asset_file_done)
				withFiles,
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
			const groupIds = await groupIdsOfUser(req);
			const assetTopics = groupIds === null ? await getAllAssetTopics() : await getAssetTopicsByGroupsIdArray(groupIds);
			res.status(200).send(await seenByUser(req, "asset", assetTopics, (topic) => topic.assetId));
		} catch (error) {
			next(error);
		}
	};

	private getAssetTopicsByAssetId = async (req: IRequestWithGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { assetId } = req.params;
			const id = assetId;
			const asset = isId(id) ? await getAssetByPropName("id", id) : null;
			if (!asset || asset.groupId !== req.group.id) {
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

}

export default AssetController;
