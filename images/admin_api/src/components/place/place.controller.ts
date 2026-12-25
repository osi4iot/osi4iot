// Sites, floors and spaces, and who has them (docs/lugares_y_espacios.md; the buildings and floors themselves, in
// building.controller.ts). The administrator of the platform makes the sites and gives them to the organizations; the
// one of an organization gives them, or some of their floors and spaces, to its groups.
//
//   GET    /building_spaces/user_groups_managed/    the spaces of the organizations of the user (as its buildings)
//   PATCH  /building_space/:spaceId                 { name }
//   GET    /building_geojson/:buildingId            the site in one file, with its floors and spaces
//   POST   /building_geojson/:buildingId/check      { geoJsonData, floorNumber? }: what that file, of the site or of one
//                                                   of its floors, would change
//   GET    /organization_buildings                  those of every organization
//   GET    /organization_buildings/:orgId           { buildingIds, mainBuildingId }
//   PUT    /organization_buildings/:orgId           the same and confirm
//   GET    /group_places/:groupId                   { mode: all | restricted, places: [{ buildingId | floorId | spaceId }] }
//   PUT    /group_places/:orgId/:groupId            the same and confirm
//
// What would leave something in use without its place is refused (409, with what it is) unless confirm is true.
import { NextFunction, Request, Response, Router } from "express";
import IController from "../../interfaces/controller.interface";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import HttpException from "../../exceptions/HttpException";
import { groupViewerAuth, organizationAdminAuth, superAdminAuth, userAuth } from "../../middleware/auth.middleware";
import groupExists from "../../middleware/groupExists.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import infoLogger from "../../utils/logger/infoLogger";
import natsClient from "../../config/natsConfig";
import { getBuildingByProp } from "../building/buildingDAL";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import { getGroupsOfMemberByUserId } from "../group/groupDAL";
import { getOrganizationsManagedByUserId } from "../organization/organizationDAL";
import {
	getAllOrgBuildings,
	getGroupPlaces,
	getOrgBuildings,
	getSiteFile,
	getSpaces,
	IGroupPlace,
	IGroupPlaces,
	PlaceRefused,
	renameSpace,
	saveSiteFloors,
	setGroupPlaces,
	setOrgBuildings,
} from "./placeDAL";
import { ISiteFile, parseFloorFile, parseSiteFile } from "./placeGeometry";

const idOf = (value: unknown): number | null => {
	const n = typeof value === "string" ? Number(value) : value;
	return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};

// the places of a request, or what is wrong
const placesOfBody = (body: unknown): IGroupPlaces | string => {
	const { mode, places } = (body ?? {}) as { mode?: unknown; places?: unknown };
	if (mode !== "all" && mode !== "restricted") return "mode is all or restricted";
	if (mode === "all") return { mode, places: [] };
	if (!Array.isArray(places) || places.length > 5000) return "places is a list";
	const out: IGroupPlace[] = [];
	for (const p of places as Record<string, unknown>[]) {
		const keys = (["buildingId", "floorId", "spaceId"] as const).filter((k) => p?.[k] !== undefined && p[k] !== null);
		const id = keys.length === 1 ? idOf(p[keys[0]]) : null;
		if (id === null) return "Each place is one of { buildingId }, { floorId } or { spaceId }";
		out.push({ [keys[0]]: id });
	}
	return { mode, places: out };
};

class PlaceController implements IController {
	public path = "/building_spaces";

	public router = Router();

	constructor() {
		this.router
			.get("/building_spaces/user_groups_managed/", userAuth, this.route(this.getSpacesOfUser))
			.patch("/building_space/:spaceId", superAdminAuth, this.route(this.patchSpace))
			.get("/building_geojson/:buildingId", superAdminAuth, this.route(this.getFile))
			.post("/building_geojson/:buildingId/check", superAdminAuth, this.route(this.checkFile))
			.get("/organization_buildings", superAdminAuth, this.route(this.getAllBuildings))
			.get("/organization_buildings/:orgId", organizationAdminAuth, organizationExists, this.route(this.getBuildings))
			.put("/organization_buildings/:orgId", superAdminAuth, organizationExists, this.route(this.putBuildings))
			.get("/group_places/:groupId", groupExists, groupViewerAuth, this.route(this.getPlaces))
			.put("/group_places/:orgId/:groupId", organizationAdminAuth, groupExists, this.route(this.putPlaces));
	}

	private route =
		(handler: (req: Request, res: Response) => Promise<void>) =>
		async (req: Request, res: Response, next: NextFunction): Promise<void> => {
			try {
				await handler(req, res);
			} catch (err) {
				next(err instanceof PlaceRefused ? new HttpException(req, res, err.status, err.message) : err);
			}
		};

	private getSpacesOfUser = async (req: Request, res: Response): Promise<void> => {
		const user = (req as IRequestWithUser).user;
		if (user.isGrafanaAdmin) {
			res.status(200).json(await getSpaces(null));
			return;
		}
		const orgs = (await getOrganizationsManagedByUserId(user.id)).map((o) => Number(o.id));
		const groups = (await getGroupsOfMemberByUserId(user.id)).map((g) => Number(g.orgId));
		res.status(200).json(await getSpaces([...new Set([...orgs, ...groups])]));
	};

	private patchSpace = async (req: Request, res: Response): Promise<void> => {
		const name = (req.body as { name?: unknown })?.name;
		const id = idOf(req.params.spaceId);
		if (id === null || typeof name !== "string") throw new PlaceRefused(400, "The name of the space is required");
		await renameSpace(id, name);
		this.done(req, res, `The space is "${name.trim()}" now`);
	};

	private getFile = async (req: Request, res: Response): Promise<void> => {
		const id = idOf(req.params.buildingId);
		if (id === null) throw new PlaceRefused(404, "The site does not exist");
		res.status(200).json(await getSiteFile(id));
	};

	private checkFile = async (req: Request, res: Response): Promise<void> => {
		const id = idOf(req.params.buildingId);
		const building = id === null ? null : await getBuildingByProp("id", id);
		if (!building) throw new PlaceRefused(404, "The site does not exist");
		const { geoJsonData, floorNumber } = (req.body ?? {}) as { geoJsonData?: unknown; floorNumber?: unknown };
		let site: ISiteFile | string;
		if (floorNumber === undefined) site = parseSiteFile(geoJsonData, building.kind ?? "building");
		else {
			if (!Number.isInteger(floorNumber)) throw new PlaceRefused(400, "floorNumber is an integer");
			const features = parseFloorFile(geoJsonData);
			site = typeof features === "string" ? features : { outline: null, floors: [{ floorNumber: Number(floorNumber), name: null, features }] };
		}
		if (typeof site === "string") throw new PlaceRefused(400, site);
		res.status(200).json({ floors: await saveSiteFloors(id, site, { name: "-", date: "-" }, { dryRun: true }) });
	};

	private getAllBuildings = async (_req: Request, res: Response): Promise<void> => {
		res.status(200).json(await getAllOrgBuildings());
	};

	private getBuildings = async (req: Request, res: Response): Promise<void> => {
		res.status(200).json(await getOrgBuildings(Number(req.params.orgId)));
	};

	private putBuildings = async (req: Request, res: Response): Promise<void> => {
		const body = (req.body ?? {}) as { buildingIds?: unknown; mainBuildingId?: unknown; confirm?: unknown };
		const ids = Array.isArray(body.buildingIds) ? body.buildingIds.map(idOf) : [null];
		const main = idOf(body.mainBuildingId);
		if (main === null || ids.includes(null)) throw new PlaceRefused(400, "buildingIds and mainBuildingId are required");
		const orgId = Number(req.params.orgId);
		await setOrgBuildings(orgId, ids, main, body.confirm === true);
		await natsClient.jsPublish("org", "update", orgId);
		this.done(req, res, "The sites of the organization have been updated");
	};

	private getPlaces = async (req: Request, res: Response): Promise<void> => {
		res.status(200).json(await getGroupPlaces(Number(req.params.groupId)));
	};

	private putPlaces = async (req: Request, res: Response): Promise<void> => {
		const group = (req as IRequestWithGroup).group;
		if (Number(group.orgId) !== Number(req.params.orgId)) throw new PlaceRefused(404, "The group is not of the organization");
		const wanted = placesOfBody(req.body);
		if (typeof wanted === "string") throw new PlaceRefused(400, wanted);
		await setGroupPlaces(Number(group.id), wanted, (req.body as { confirm?: unknown }).confirm === true);
		await natsClient.jsPublish("group", "update", group.id);
		this.done(req, res, "The places of the group have been updated");
	};

	private done = (req: Request, res: Response, message: string): void => {
		infoLogger(req, res, 200, message);
		res.status(200).json({ message });
	};
}

export default PlaceController;
