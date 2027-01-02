import { type Id, isId, newRouter } from "../../types/id";
import { deleteTopicById } from "../topic/topicDAL";
import { createDefaultTwin, isUntouchedTwin, removeTwin, twinOfAssetId } from "../digitalTwin/defaultTwin";
// The asset graph of a group (docs/grafo_assets.md):
//
//   GET    /asset_graph/:groupId?rootAssetId=
//       The graph of the group, or the tree of one of its root assets: { nodes, edges } (a Viewer). With a role by
//       folders, what it sees: each node with its level, and only the name (path) of the folders above.
//   GET    /asset_graph/:groupId/search?q=
//       The nodes whose name contains the text, with their path (a Viewer).
//   GET    /asset_graph/:groupId/subassets/:assetId
//       The subassets of an asset with their path of folders, their fixed position, the position kept in their state
//       and the NATS subjects of their geolocation sensors (the Map panel, the pipeline of its digital twin; a Viewer).
//   GET    /asset_graph/:groupId/routes/:assetId?hours=
//       The routes of the last hours (1 to 168, 6 by default) of the subassets of an asset, as their root keeps them:
//       { <assetUid>: [[longitude, latitude, time ms], …] }, at most 1000 points each (a Viewer).
//   POST   /asset_graph/:groupId/folder
//       { parentNodeUid, name, props?, position? } creates a folder (an Admin). Answers { nodeUid }.
//   PATCH  /asset_graph/:groupId/node/:nodeUid
//       { name?, props? } renames a folder or changes the props of a node (an Admin).
//   PATCH  /asset_graph/:groupId/node/:nodeUid/props
//       { props } the colour, icon and order of a node (an Editor).
//   POST   /asset_graph/:groupId/move
//       { nodeUid, parentNodeUid (null: a root asset), position? } moves a node: makes an asset a subasset, puts it in a
//       folder, reorders (an Admin). 409 with roles when some roles by folders would have another level in some asset,
//       until it is sent with changeRoles; the same in the deletion of a folder (?changeRoles=true).
//   DELETE /asset_graph/:groupId/node/:nodeUid?liftChildren=true
//       Deletes a folder: empty, or lifting its contents to its parent (an Admin).
//   POST   /asset_graph/:groupId/device
//       { assetNodeUid, name, description? } a new device without password under an asset (an Admin). Answers
//       { nodeUid, graph }.
//   PATCH  /asset_graph/:groupId/device/:nodeUid
//       { name?, description?, isDisabled? } (an Admin). A disabled device cannot connect.
//   POST   /asset_graph/:groupId/device/:nodeUid/password
//       A new password for the device (an Admin): { username: "dev_<deviceUid>", password }, shown only once.
//   DELETE /asset_graph/:groupId/device/:nodeUid
//       Deletes a device without topics (an Admin).
// A device topic moves to another device of its asset with /move.
//   PUT    /asset_graph/:groupId/measures/:nodeUid
//       { assetNodeUid } the asset the sensor measures: one of the tree of its own asset (an Admin).
//
// The answers of the writes are the graph of the group, as GET gives it. 409: what the rules do not allow
// (graphRules.ts), with the reason.
import { NextFunction, Response } from "express";
import IController from "../../interfaces/controller.interface";
import HttpException from "../../exceptions/HttpException";
import groupExists from "../../middleware/groupExists.middleware";
import { groupAdminAuth, groupEditorAuth, groupViewerAuth, IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { getAssetByPropName } from "../asset/assetDAL";
import { seen } from "../groupRole/folderAccess";
import { placesOfGraph } from "../place/placeDAL";
import { logger } from "../../config/winston";
import { getGeolocationSensorsOfAssets } from "../sensor/sensorDAL";
import { getLastGeolocationMeasurementsFromSensorsArray } from "../mesurement/measurementDAL";
import {
	AssetGraphRefused,
	createDevice,
	createFolder,
	deleteDevice,
	deleteFolder,
	getAssetGraph,
	getRoutes,
	getSubassets,
	moveNode,
	createGraphTopic,
	updateGraphTopic,
	topicOfNode,
	GraphTopicInput,
	announceAssetGraph,
	MoveTwins,
	syncAssetGraph,
	newDevicePassword,
	setMeasures,
	ROUTE_MAX_HOURS,
	updateDevice,
	updateNode,
} from "./assetGraphDAL";

const NODE_UID = /^nd_[A-Za-z0-9]{8,40}$/;
const SEARCH_MAX = 100;

const positionOf = (v: unknown): number | null => {
	if (v === undefined || v === null) return null;
	return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : -1;
};

class AssetGraphController implements IController {
	public path = "/asset_graph";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(`${this.path}/:groupId`, groupExists, groupViewerAuth, this.getGraph)
			.get(`${this.path}/:groupId/search`, groupExists, groupViewerAuth, this.search)
			.get(`${this.path}/:groupId/subassets/:assetId`, groupExists, groupViewerAuth, this.subassets)
			.get(`${this.path}/:groupId/routes/:assetId`, groupExists, groupViewerAuth, this.routes)
			.post(`${this.path}/:groupId/folder`, groupExists, groupAdminAuth, this.createFolder)
			.patch(`${this.path}/:groupId/node/:nodeUid/props`, groupExists, groupEditorAuth, this.patchProps)
			.patch(`${this.path}/:groupId/node/:nodeUid`, groupExists, groupAdminAuth, this.patchNode)
			.post(`${this.path}/:groupId/move`, groupExists, groupAdminAuth, this.move)
			.delete(`${this.path}/:groupId/node/:nodeUid`, groupExists, groupAdminAuth, this.deleteNode)
			.post(`${this.path}/:groupId/device`, groupExists, groupAdminAuth, this.createDevice)
			.patch(`${this.path}/:groupId/device/:nodeUid`, groupExists, groupAdminAuth, this.patchDevice)
			.post(`${this.path}/:groupId/device/:nodeUid/password`, groupExists, groupAdminAuth, this.devicePassword)
			.delete(`${this.path}/:groupId/device/:nodeUid`, groupExists, groupAdminAuth, this.deleteDevice)
			.post(`${this.path}/:groupId/topic`, groupExists, groupAdminAuth, this.createTopic)
			.patch(`${this.path}/:groupId/topic/:nodeUid`, groupExists, groupEditorAuth, this.patchTopic)
			.delete(`${this.path}/:groupId/topic/:nodeUid`, groupExists, groupAdminAuth, this.deleteTopic)
			.put(`${this.path}/:groupId/measures/:nodeUid`, groupExists, groupAdminAuth, this.putMeasures);
	}

	// a refusal of the rules as its HTTP answer
	private refused = (req: IRequestWithGroupRole, res: Response, error: unknown): never => {
		if (error instanceof AssetGraphRefused) throw new HttpException(req, res, error.status, error.message);
		throw error;
	};

	private nodeUidOf = (req: IRequestWithGroupRole, res: Response): string => {
		const nodeUid = req.params.nodeUid;
		if (!NODE_UID.test(nodeUid ?? "")) throw new HttpException(req, res, 400, "Not the uid of a node");
		return nodeUid;
	};

	private putMeasures = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const nodeUid = this.nodeUidOf(req, res);
			const body = (req.body ?? {}) as { assetNodeUid?: unknown };
			const groupId = req.group.id;
			await setMeasures(groupId, nodeUid, body.assetNodeUid).catch((e) => this.refused(req, res, e));
			res.status(200).json(await getAssetGraph(groupId, null, req.folderAccess));
		} catch (error) {
			next(error);
		}
	};

	private createDevice = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const body = (req.body ?? {}) as { assetNodeUid?: unknown; name?: unknown; description?: unknown };
			const groupId = req.group.id;
			const nodeUid = await createDevice(groupId, body.assetNodeUid, body.name, body.description).catch((e) =>
				this.refused(req, res, e)
			);
			res.status(200).json({ nodeUid, graph: await getAssetGraph(groupId, null, req.folderAccess) });
		} catch (error) {
			next(error);
		}
	};

	private patchDevice = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const nodeUid = this.nodeUidOf(req, res);
			const body = (req.body ?? {}) as { name?: unknown; description?: unknown; isDisabled?: unknown };
			const groupId = req.group.id;
			await updateDevice(groupId, nodeUid, body).catch((e) => this.refused(req, res, e));
			res.status(200).json(await getAssetGraph(groupId, null, req.folderAccess));
		} catch (error) {
			next(error);
		}
	};

	private devicePassword = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const nodeUid = this.nodeUidOf(req, res);
			const credentials = await newDevicePassword(req.group.id, nodeUid).catch((e) => this.refused(req, res, e));
			res.status(200).json(credentials);
		} catch (error) {
			next(error);
		}
	};

	private deleteDevice = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const nodeUid = this.nodeUidOf(req, res);
			const groupId = req.group.id;
			await deleteDevice(groupId, nodeUid).catch((e) => this.refused(req, res, e));
			res.status(200).json(await getAssetGraph(groupId, null, req.folderAccess));
		} catch (error) {
			next(error);
		}
	};

	// a topic in a device or an asset (stage G4c): its reference is the next free one of its type in the asset
	private createTopic = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const body = (req.body ?? {}) as GraphTopicInput & { parentNodeUid?: unknown };
			const groupId = req.group.id;
			const made = await createGraphTopic(groupId, body.parentNodeUid, body).catch((e) => this.refused(req, res, e));
			res.status(200).json({ ...made, message: `The topic ${made?.topicRef ?? ""} has been created`.replace("  ", " "), graph: await getAssetGraph(groupId, null, req.folderAccess) });
		} catch (error) {
			next(error);
		}
	};

	private patchTopic = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const nodeUid = this.nodeUidOf(req, res);
			const groupId = req.group.id;
			await updateGraphTopic(groupId, nodeUid, (req.body ?? {}) as GraphTopicInput).catch((e) => this.refused(req, res, e));
			res.status(200).json(await getAssetGraph(groupId, null, req.folderAccess));
		} catch (error) {
			next(error);
		}
	};

	// a topic with its sensors and the measurements they stored: the panel says it before asking (stage G4c)
	private deleteTopic = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const nodeUid = this.nodeUidOf(req, res);
			const groupId = req.group.id;
			const topic = await topicOfNode(groupId, nodeUid).catch((e) => this.refused(req, res, e));
			await deleteTopicById(groupId, topic.topicId);
			await announceAssetGraph(groupId);
			res.status(200).json(await getAssetGraph(groupId, null, req.folderAccess));
		} catch (error) {
			next(error);
		}
	};

	private getGraph = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const groupId = req.group.id;
			let rootAssetId: Id | null = null;
			if (req.query.rootAssetId !== undefined) {
				rootAssetId = isId(req.query.rootAssetId) ? req.query.rootAssetId : null;
				const asset = rootAssetId ? await getAssetByPropName("id", rootAssetId) : null;
				if (!asset || asset.groupId !== groupId) {
					throw new HttpException(req, res, 404, "The asset is not in this group");
				}
			}
			const graph = await getAssetGraph(groupId, rootAssetId, req.folderAccess);
			// (the graph is given without them if they cannot be read)
			const places = await placesOfGraph(groupId).catch((e): null => {
				logger.log("error", `The places of the group ${groupId} could not be read: ${e instanceof Error ? e.message : String(e)}`);
				return null;
			});
			if (places) places.assets = seen(req.folderAccess, "asset", places.assets, (asset) => asset.assetId);
			res.status(200).json(places ? { ...graph, places } : graph);
		} catch (error) {
			next(error);
		}
	};

	private search = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
			if (q === "") throw new HttpException(req, res, 400, "q is the text to look for");
			const graph = await getAssetGraph(req.group.id, null, req.folderAccess);
			const byUid = new Map(graph.nodes.map((node) => [node.nodeUid, node]));
			const pathOf = (uid: string | null): string[] => {
				const path: string[] = [];
				for (let guard = 0; uid && guard < 64; guard++) {
					const node = byUid.get(uid);
					if (!node) break;
					path.unshift(node.name);
					uid = node.parentUid;
				}
				return path;
			};
			const found = graph.nodes
				.filter((node) => node.name.toLowerCase().includes(q) || (node.assetUid ?? "").toLowerCase() === q)
				.slice(0, SEARCH_MAX)
				.map((node) => ({ ...node, path: pathOf(node.parentUid) }));
			res.status(200).json(found);
		} catch (error) {
			next(error);
		}
	};

	// the asset of the path, when it is one of the route's group (404 if not)
	private assetOfGroup = async (req: IRequestWithGroupRole, res: Response): Promise<Id> => {
		const assetId = req.params.assetId;
		const asset = isId(assetId) ? await getAssetByPropName("id", assetId) : null;
		if (!asset || asset.groupId !== req.group.id) throw new HttpException(req, res, 404, "The asset is not in the group");
		return assetId;
	};

	private subassets = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const assetId = await this.assetOfGroup(req, res);
			const subassets = await getSubassets(assetId);
			const sensors = await getGeolocationSensorsOfAssets(subassets.map((s) => s.assetId));
			// the position kept in the state of every subasset, also of those without geolocation sensors (a pipeline
			// writes it: Asset state, Update geolocation of subassets)
			const withSensors = new Set(sensors.map((sensor) => sensor.assetUid));
			for (const s of subassets) {
				if (!withSensors.has(s.assetUid)) {
					sensors.push({ groupUid: req.group.groupUid, assetUid: s.assetUid } as (typeof sensors)[number]);
				}
			}
			const live = new Map(
				(await getLastGeolocationMeasurementsFromSensorsArray(sensors)).map((entry) => [entry.assetUid, entry])
			);
			res.status(200).json(
				subassets.map((s) => {
					const kept = live.get(s.assetUid);
					return {
						...s,
						position:
							kept && kept.latitude !== null && kept.longitude !== null
								? { latitude: kept.latitude, longitude: kept.longitude, at: kept.timestamp }
								: null,
						natsSubjects: kept?.natsSubjects ?? [],
					};
				})
			);
		} catch (error) {
			next(error);
		}
	};

	private routes = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const hours = req.query.hours === undefined ? 6 : Number(req.query.hours);
			if (!Number.isFinite(hours) || hours <= 0 || hours > ROUTE_MAX_HOURS) {
				throw new HttpException(req, res, 400, `hours is a number from 1 to ${ROUTE_MAX_HOURS}`);
			}
			const subassets = await getSubassets(await this.assetOfGroup(req, res));
			res.status(200).json(
				await getRoutes(
					req.group.groupUid,
					subassets.map((s) => s.assetUid),
					hours
				)
			);
		} catch (error) {
			next(error);
		}
	};

	private createFolder = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const body = (req.body ?? {}) as { parentNodeUid?: unknown; name?: unknown; props?: unknown; position?: unknown };
			const position = positionOf(body.position);
			if (position === -1) throw new HttpException(req, res, 400, "position is a whole number from 0");
			const groupId = req.group.id;
			const nodeUid = await createFolder(groupId, body.parentNodeUid, body.name, body.props, position).catch((e) =>
				this.refused(req, res, e)
			);
			res.status(201).json({ nodeUid, graph: await getAssetGraph(groupId, null, req.folderAccess) });
		} catch (error) {
			next(error);
		}
	};

	private patchNode = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const nodeUid = this.nodeUidOf(req, res);
			const body = (req.body ?? {}) as { name?: unknown; props?: unknown };
			const groupId = req.group.id;
			await updateNode(groupId, nodeUid, body.name, body.props).catch((e) => this.refused(req, res, e));
			res.status(200).json(await getAssetGraph(groupId, null, req.folderAccess));
		} catch (error) {
			next(error);
		}
	};

	private patchProps = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const nodeUid = this.nodeUidOf(req, res);
			const body = (req.body ?? {}) as { props?: unknown };
			if (body.props === undefined) throw new HttpException(req, res, 400, "props is an object");
			const groupId = req.group.id;
			await updateNode(groupId, nodeUid, undefined, body.props).catch((e) => this.refused(req, res, e));
			res.status(200).json(await getAssetGraph(groupId, null, req.folderAccess));
		} catch (error) {
			next(error);
		}
	};

	private move = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const body = (req.body ?? {}) as { nodeUid?: unknown; parentNodeUid?: unknown; position?: unknown; dropTwins?: unknown; changeRoles?: unknown };
			const position = positionOf(body.position);
			if (position === -1) throw new HttpException(req, res, 400, "position is a whole number from 0");
			if (body.parentNodeUid === undefined) {
				throw new HttpException(req, res, 400, "parentNodeUid is the new parent (null: a root asset)");
			}
			const groupId = req.group.id;
			// a root asset made a subasset loses its digital twin; one with work in it, only with dropTwins (stage G4b)
			const untouched = async (assetId: Id) => {
				const twin = await twinOfAssetId(assetId);
				return !twin || (await isUntouchedTwin(twin));
			};
			let twins: MoveTwins;
			try {
				twins = await moveNode(groupId, body.nodeUid, body.parentNodeUid, position, body.dropTwins === true, untouched, body.changeRoles === true);
			} catch (e) {
				if (e instanceof AssetGraphRefused && (e.twins?.length || e.roles?.length)) {
					res.status(409).json({ message: e.message, twins: e.twins, roles: e.roles });
					return;
				}
				this.refused(req, res, e);
				return;
			}
			const warnings: string[] = [];
			for (const a of twins.losing) {
				const twin = await twinOfAssetId(a.assetId);
				if (twin) await removeTwin(twin).catch((e) => warnings.push(`The digital twin of ${a.label} could not be deleted: ${String(e)}`));
			}
			for (const assetId of twins.gaining) {
				const asset = await getAssetByPropName("id", assetId);
				if (asset && !(await twinOfAssetId(assetId))) {
					await createDefaultTwin(req.group, asset).catch((e) => warnings.push(`${asset.description} got no digital twin: ${String(e)}`));
				}
			}
			if (twins.losing.length || twins.gaining.length) await syncAssetGraph(groupId);
			const graph = await getAssetGraph(groupId, null, req.folderAccess);
			res.status(200).json(warnings.length ? { ...graph, warnings } : graph);
		} catch (error) {
			next(error);
		}
	};

	private deleteNode = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const nodeUid = this.nodeUidOf(req, res);
			const groupId = req.group.id;
			try {
				await deleteFolder(groupId, nodeUid, req.query.liftChildren === "true", req.query.changeRoles === "true");
			} catch (e) {
				if (e instanceof AssetGraphRefused && e.roles?.length) {
					res.status(409).json({ message: e.message, roles: e.roles });
					return;
				}
				this.refused(req, res, e);
			}
			res.status(200).json(await getAssetGraph(groupId, null, req.folderAccess));
		} catch (error) {
			next(error);
		}
	};
}

export default AssetGraphController;
