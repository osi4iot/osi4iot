import { Router, NextFunction, Request, Response } from "express";
import IController from "../../interfaces/controller.interface";
import validationMiddleware from "../../middleware/validation.middleware";
import { userAuth } from "../../middleware/auth.middleware";
import { floorAccountAdminAuth, siteAccountAdminAuth, someAccountAdminAuth } from "../../middleware/accountAuth.middleware";
import { accountOfBuilding, accountsAdministeredBy, accountWithId, administersAccount, isMainAccount } from "../account/accountDAL";
import AlreadyExistingItemException from "../../exceptions/AlreadyExistingItemException";
import ItemNotFoundException from "../../exceptions/ItemNotFoundException";
import HttpException from "../../exceptions/HttpException";
import generateLastSeenAtAgeString from "../../utils/helpers/generateLastSeenAtAgeString";
import CreateFloorDto from "./floor.dto";
import CreateBuildingDto from "./building.dto";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import { createBuilding, createFloor, deleteBuildingById, deleteFloorById, getAllFloors, getAllFloorsFromOrgIdArray, getAllBuildings, existsBuildingWithName, getBuildingByProp, getFloorByBuildingIdAndFloorNumber, getFloorById, getBuildingsFromOrgIdArray, updateBuildingById, updateFloorById } from "./buildingDAL";
import IBuiliding from "./building.interface";
import { getGroupsOfMemberByUserId } from "../group/groupDAL";
import { getOrganizationsManagedByUserId, getOrganizationsWithIdsArray } from "../organization/organizationDAL";
import IFloor from "./floor.interface";
import { findBuildingBounds, findFloorBounds, findGeographicCoordinates } from "../../utils/geolocation.ts/geolocation";
import { logger } from "../../config/winston";
import infoLogger from "../../utils/logger/infoLogger";
import { IFeature, ISiteFile, parseFloorFile, parseSiteFile } from "../place/placeGeometry";
import { checkSpacesOfFloor, orgsWithMainBuilding, PlaceRefused, saveSiteFloors, saveSpacesOfFloor, usesOfSite } from "../place/placeDAL";

class BuildingController implements IController {
	public path = "/building";

	public router = Router();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(
				`${this.path}s/user_groups_managed/`,
				userAuth,
				this.getBuildingsForOrgsWithGroupsManagedByUser
			)
			.get(
				`${this.path}_floors/user_groups_managed/`,
				userAuth,
				this.getFloorsForOrgsWithGroupsManagedByUser
			);

		this.router
			.post(
				`${this.path}_floor`,
				someAccountAdminAuth,
				validationMiddleware<CreateFloorDto>(CreateFloorDto),
				this.addFloorToBuilding
			)

			.get(
				`${this.path}_floors`,
				someAccountAdminAuth,
				this.getAllFloors
			)
			.get(
				`${this.path}_floor/:floorId`,
				floorAccountAdminAuth,
				this.getFloorById
			)
			.patch(
				`${this.path}_floor/:floorId`,
				floorAccountAdminAuth,
				validationMiddleware<CreateFloorDto>(CreateFloorDto, true),
				this.updateFloorById
			)
			.delete(
				`${this.path}_floor/:floorId`,
				floorAccountAdminAuth,
				this.removeFloorById
			);

		this.router.get(`${this.path}s`, someAccountAdminAuth, this.getAllBuildings);

		this.router
			.get(
				`${this.path}/:buildingId`,
				siteAccountAdminAuth,
				this.getBuildingById
			)
			.post(
				this.path,
				someAccountAdminAuth,
				validationMiddleware<CreateBuildingDto>(CreateBuildingDto),
				this.createBuilding
			)
			.patch(
				`${this.path}/:buildingId`,
				siteAccountAdminAuth,
				validationMiddleware<CreateBuildingDto>(CreateBuildingDto, true),
				this.updatedBuildingById
			)
			.delete(`${this.path}/:buildingId`, siteAccountAdminAuth, this.deleteBuildingById);

	}

	// the buildings and floors of the map: those of the organizations the user administers or of the groups it is a
	// member of (any role)
	private getBuildingsForOrgsWithGroupsManagedByUser = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			let buildings: IBuiliding[] = [];
			if (req.user.isPlatformAdmin) {
				buildings = await getAllBuildings();
			} else {
				const organizations = await getOrganizationsManagedByUserId(req.user.id);
				const orgsManagedIdArray = organizations.map(org => org.id);
				const groups = await getGroupsOfMemberByUserId(req.user.id);
				if (groups.length !== 0) {
					const orgIdsArray = groups.map(group => group.orgId);
					const orgsOfGroupsManaged = await getOrganizationsWithIdsArray(orgIdsArray)
					orgsOfGroupsManaged.forEach(org => {
						if (orgsManagedIdArray.indexOf(org.id) === -1) organizations.push(org);
					})
				}
				const orgsIdArray = organizations.map(org => org.id);
				if (orgsIdArray.length !== 0) {
					buildings = await getBuildingsFromOrgIdArray(orgsIdArray);
				}
			}
			buildings.forEach(building => {
				building.createdAtAge = generateLastSeenAtAgeString(building.createdAtAge);
				building.updatedAtAge = generateLastSeenAtAgeString(building.updatedAtAge);
			});
			res.status(200).send(buildings);
		} catch (error) {
			next(error);
		}
	};

	private getFloorsForOrgsWithGroupsManagedByUser = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			let floors: IFloor[] = [];
			if (req.user.isPlatformAdmin) {
				floors = await getAllFloors();
			} else {
				const organizations = await getOrganizationsManagedByUserId(req.user.id);
				const orgsManagedIdArray = organizations.map(org => org.id);
				const groups = await getGroupsOfMemberByUserId(req.user.id);
				if (groups.length !== 0) {
					const orgIdsArray = groups.map(group => group.orgId);
					if (orgIdsArray.length !== 0) {
						const orgsOfGroupsManaged = await getOrganizationsWithIdsArray(orgIdsArray)
						orgsOfGroupsManaged.forEach(org => {
							if (orgsManagedIdArray.indexOf(org.id) === -1) organizations.push(org);
						})
					}
				}
				const orgsIdArray = organizations.map(org => org.id);
				if (orgsIdArray.length !== 0) {
					floors = await getAllFloorsFromOrgIdArray(orgsIdArray);
				}
			}
			floors.forEach(floor => {
				floor.createdAtAge = generateLastSeenAtAgeString(floor.createdAtAge);
				floor.updatedAtAge = generateLastSeenAtAgeString(floor.updatedAtAge);
			});
			res.status(200).send(floors);
		} catch (error) {
			next(error);
		}
	};


	// A site is refused with the reason of its places (docs/lugares_y_espacios.md)
	private refused = (req: Request, res: Response, error: unknown): unknown =>
		error instanceof PlaceRefused ? new HttpException(req, res, error.status, error.message) : error;

	// the file of a site: its outline (what the building keeps) and its floors
	private siteOf = (req: Request, res: Response, data: Pick<CreateBuildingDto, "geoJsonData" | "kind">): ISiteFile => {
		const site = parseSiteFile(data.geoJsonData, data.kind ?? "building");
		if (typeof site === "string") throw new HttpException(req, res, 400, site);
		if (site.floors) data.geoJsonData = JSON.stringify({ type: "FeatureCollection", features: [site.outline] });
		return site;
	};

	private floorOf = (req: Request, res: Response, geoJsonData: unknown): IFeature[] => {
		const features = parseFloorFile(geoJsonData);
		if (typeof features === "string") throw new HttpException(req, res, 400, features);
		return features;
	};

	// the account of a new site: the one it says, or the only one the user administers
	private accountOfNew = async (req: IRequestWithUser, res: Response, asked?: number): Promise<number> => {
		if (asked !== undefined && asked !== null) {
			if ((await accountWithId(asked)) === null || !(await administersAccount(req.user, asked))) {
				throw new HttpException(req, res, 404, "The account does not exist, or you do not administer it");
			}
			if (await isMainAccount(asked)) {
				throw new HttpException(req, res, 400, "The main account of the platform has no sites: make them in the account of a customer");
			}
			return asked;
		}
		const own = await accountsAdministeredBy(req.user);
		if (own?.length === 1) return own[0];
		throw new HttpException(req, res, 400, "accountId is required: say the account of the site");
	};

	private createBuilding = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const buildingData: CreateBuildingDto = req.body;
			buildingData.accountId = await this.accountOfNew(req, res, buildingData.accountId);
			if (await existsBuildingWithName(buildingData.name, buildingData.accountId)) {
				logger.error(`409 || ${res.statusMessage} - ${req.originalUrl} - ${req.method} - ${req.ip}`);
				throw new AlreadyExistingItemException(req, res, "A", "building", ["name"], [buildingData.name]);
			}
			const site = buildingData.geoJsonData ? this.siteOf(req, res, buildingData) : null;
			if (buildingData.geoJsonData) {
				buildingData.outerBounds = findBuildingBounds(buildingData.geoJsonData);
				if (buildingData.longitude === 0 && buildingData.latitude === 0) {
					[buildingData.longitude, buildingData.latitude] = findGeographicCoordinates(buildingData.geoJsonData);
				}
			}
			const building = await createBuilding(buildingData);
			if (!building) throw new HttpException(req, res, 500, "Could not be created a new building");
			if (site) {
				const file = { name: buildingData.buildingFileName, date: buildingData.buildingFileLastModifDate };
				await saveSiteFloors(building.id, site, file).catch(async (error) => {
					await deleteBuildingById(building.id);
					throw error;
				});
			}
			const message = { message: "A new building has been created" };
			infoLogger(req, res, 200, message.message);
			res.status(201).send(message);
		} catch (error) {
			next(this.refused(req, res, error));
		}
	};

	private addFloorToBuilding = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const floorData: CreateFloorDto = req.body;
			const buildingId = floorData.buildingId;
			const floorNumber = floorData.floorNumber;
			const existBuilding = await getBuildingByProp("id", buildingId);
			if (!existBuilding || !(await administersAccount(req.user, await accountOfBuilding(buildingId)))) {
				throw new ItemNotFoundException(req, res, "The building", "id", buildingId.toString());
			}
			const existFloor = await getFloorByBuildingIdAndFloorNumber(buildingId, floorNumber);
			if (existFloor) {
				throw new AlreadyExistingItemException(
					req,
					res,
					"A",
					"building floor",
					["buildingId", "floorNumber"],
					[buildingId.toString(), floorNumber.toString()]
				);
			}
			if (existBuilding.kind === "land") {
				throw new HttpException(req, res, 400, "A land has only its ground: its spaces are in the GeoJSON of the land");
			}
			let features: IFeature[] | null = null;
			if (floorData.geoJsonData) {
				features = this.floorOf(req, res, floorData.geoJsonData);
				floorData.geoJsonData = JSON.stringify({ type: "FeatureCollection", features });
				floorData.outerBounds = findFloorBounds(floorData.geoJsonData);
			}
			const Floor = await createFloor(floorData);
			if (!Floor) throw new HttpException(req, res, 500, "Could not be created a new building floor");
			if (features) await saveSpacesOfFloor(Floor.id, features, false);
			const message = { message: "A new building floor has been created" };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(this.refused(req, res, error));
		}
	};


	// a site or floor with groups or assets in it is deleted only when it is confirmed (?confirm=true)
	private checkUnused = async (req: Request, res: Response, what: { buildingId?: number; floorId?: number }): Promise<void> => {
		if (req.query.confirm === "true") return;
		const uses = await usesOfSite(what);
		if (uses) throw new HttpException(req, res, 409, uses);
	};

	private removeFloorById = async (
		req: Request,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { floorId } = req.params;
			const existFloor = await getFloorById(parseInt(floorId, 10));
			if (!existFloor) {
				throw new ItemNotFoundException(req, res, "The building floor", "id", floorId);
			}
			if (existFloor.id === 1) {
				throw new HttpException(req, res, 500, "The platform default floor can not be deleted.");
			}
			await this.checkUnused(req, res, { floorId: existFloor.id });
			const response = await deleteFloorById(parseInt(floorId, 10));
			if (!response) throw new HttpException(req, res, 500, "The building floor could not be deleted");
			const message = { message: `Building floor deleted succesfully` }
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private updateFloorById = async (
		req: Request,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { floorId } = req.params;
			const FloorData: CreateFloorDto = req.body;
			const existFloor = await getFloorById(parseInt(floorId, 10));
			if (!existFloor) {
				throw new ItemNotFoundException(req, res, "The building floor", "id", floorId);
			}
			const updatedFloor = { ...existFloor, ...FloorData };
			if (Number(updatedFloor.buildingId) !== Number(existFloor.buildingId)) {
				throw new HttpException(req, res, 400, "A floor does not change its building");
			}
			const existUpdatedFloor = await getFloorByBuildingIdAndFloorNumber(updatedFloor.buildingId, updatedFloor.floorNumber);
			if (existUpdatedFloor && existFloor.id !== existUpdatedFloor.id) {
				throw new AlreadyExistingItemException(
					req,
					res,
					"A",
					"building floor",
					["buildingId", "floorNumber"],
					[updatedFloor.buildingId.toString(), updatedFloor.floorNumber.toString()]
				);
			}
			// (without a file, the one it had: already parsed)
			const features = FloorData.geoJsonData ? this.floorOf(req, res, FloorData.geoJsonData) : null;
			if (features) {
				updatedFloor.geoJsonData = JSON.stringify({ type: "FeatureCollection", features });
				updatedFloor.outerBounds = findFloorBounds(updatedFloor.geoJsonData);
				await checkSpacesOfFloor(existFloor.id, features, FloorData.confirm === true);
			}
			const response = await updateFloorById(parseInt(floorId, 10), updatedFloor);
			if (!response) throw new HttpException(req, res, 500, "The building floor could not be updated");
			if (features) await saveSpacesOfFloor(existFloor.id, features, FloorData.confirm === true);
			const message = { message: `Building floor updated succesfully.` }
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(this.refused(req, res, error));
		}
	};

	private getFloorById = async (
		req: Request,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { floorId } = req.params;
			const floor = await getFloorById(parseInt(floorId, 10));
			if (!floor) throw new ItemNotFoundException(req, res, "The building floor", "id", floorId);
			floor.createdAtAge = generateLastSeenAtAgeString(floor.createdAtAge);
			floor.updatedAtAge = generateLastSeenAtAgeString(floor.updatedAtAge);
			res.status(200).json(floor);
		} catch (error) {
			next(error);
		}
	};


	private getAllBuildings = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const buildings = await getAllBuildings(await accountsAdministeredBy(req.user));
			buildings.forEach(building => {
				building.createdAtAge = generateLastSeenAtAgeString(building.createdAtAge);
				building.updatedAtAge = generateLastSeenAtAgeString(building.updatedAtAge);
			});
			res.status(200).send(buildings);
		} catch (error) {
			next(error);
		}
	};

	private getAllFloors = async (req: IRequestWithUser, res: Response, next: NextFunction): Promise<void> => {
		try {
			const floors = await getAllFloors(await accountsAdministeredBy(req.user));
			floors.forEach(floor => {
				floor.createdAtAge = generateLastSeenAtAgeString(floor.createdAtAge);
				floor.updatedAtAge = generateLastSeenAtAgeString(floor.updatedAtAge);
			});
			res.status(200).send(floors);
		} catch (error) {
			next(error);
		}
	};

	private getBuildingById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { buildingId } = req.params;
			const building = await getBuildingByProp("id", buildingId);
			if (!building) throw new ItemNotFoundException(req, res, "The building", "id", buildingId);
			building.createdAtAge = generateLastSeenAtAgeString(building.createdAtAge);
			building.updatedAtAge = generateLastSeenAtAgeString(building.updatedAtAge);
			res.status(200).send(building);
		} catch (error) {
			next(error);
		}
	};

	private updatedBuildingById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { buildingId } = req.params;
			const buildingData: CreateBuildingDto = req.body;
			const existBuilding = await getBuildingByProp("id", parseInt(buildingId, 10));
			if (!existBuilding) {
				throw new ItemNotFoundException(req, res, "The building", "id", buildingId);
			}

			if (buildingData.accountId && Number(buildingData.accountId) !== Number(existBuilding.accountId)) {
				throw new HttpException(req, res, 400, "A site does not change its account");
			}
			if (buildingData.name && (await existsBuildingWithName(buildingData.name, existBuilding.accountId, existBuilding.id))) {
				throw new AlreadyExistingItemException(req, res, "A", "building", ["name"], [buildingData.name]);
			}
			if (buildingData.kind && buildingData.kind !== existBuilding.kind) {
				throw new HttpException(req, res, 400, "A building does not become a land, nor a land a building: make another site");
			}
			buildingData.kind = existBuilding.kind;
			const site = buildingData.geoJsonData ? this.siteOf(req, res, buildingData) : null;
			if (site) {
				[buildingData.longitude, buildingData.latitude] = findGeographicCoordinates(buildingData.geoJsonData);
			}
			const updatedBuilding = { ...existBuilding, ...buildingData };
			if (site) {
				updatedBuilding.outerBounds = findBuildingBounds(updatedBuilding.geoJsonData);
				const file = { name: updatedBuilding.buildingFileName, date: updatedBuilding.buildingFileLastModifDate };
				await saveSiteFloors(existBuilding.id, site, file, { confirm: buildingData.confirm === true });
			}
			const response = await updateBuildingById(parseInt(buildingId, 10), updatedBuilding);
			if (!response) throw new HttpException(req, res, 500, "The building could not be updated");
			const message = { message: `Building updated succesfully.` }
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(this.refused(req, res, error));
		}
	};

	private deleteBuildingById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { buildingId } = req.params;
			const existBuilding = await getBuildingByProp("id", buildingId);
			if (!existBuilding) {
				throw new ItemNotFoundException(req, res, "The building", "id", buildingId);
			}
			if (existBuilding.id === 1) {
				throw new HttpException(req, res, 500, "The plattorm default building can not be deleted");
			}
			const orgs = await orgsWithMainBuilding(existBuilding.id);
			if (orgs.length) throw new HttpException(req, res, 400, `It is the main site of: ${orgs.join(", ")}`);
			await this.checkUnused(req, res, { buildingId: existBuilding.id });
			const response = await deleteBuildingById(parseInt(buildingId, 10));
			if (!response) throw new HttpException(req, res, 500, "The building could not be deleted");
			const message = { message: `Building deleted succesfully` }
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};


}

export default BuildingController;
