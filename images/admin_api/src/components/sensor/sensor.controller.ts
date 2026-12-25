import { applySensorTemplate } from "../template/templateColumns";
import { Router, NextFunction, Request, Response } from "express";
import { virtualAssetSensorProblem } from "../asset/controlRoom";
import { conceptualAssetSensorProblem } from "../asset/assetDAL";
import { announceAssetGraph, syncAssetGraph } from "../assetGraph/assetGraphDAL";
import IController from "../../interfaces/controller.interface";
import validationMiddleware from "../../middleware/validation.middleware";
import { organizationAdminAuth, userAuth, groupViewerAuth, groupEditorAuth } from "../../middleware/auth.middleware";
import ItemNotFoundException from "../../exceptions/ItemNotFoundException";
import InvalidPropNameExeception from "../../exceptions/InvalidPropNameExeception";
import groupExists from "../../middleware/groupExists.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import CreateSensorDto from "./sensor.dto";
import IRequestWithOrganization from "../organization/interfaces/requestWithOrganization.interface";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import { getAllGroupsInOrgArray, getGroupsThatCanBeEditatedAndAdministratedByUserId } from "../group/groupDAL";
import { getOrganizationsManagedByUserId } from "../organization/organizationDAL";
import ISensor from "./sensor.interface";
import {
	createNewSensor,
	createNewSensorType,
	deleteSensorByPropName,
	deleteSensorTypeByPropName,
	getAllSensorTypes,
	getAllSensors, getSensorByPropName,
	getSensorTypeByPropName,
	getSensorTypesByOrgId,
	getSensorTypesByOrgsIdArray,
	getSensorsByAssetId,
	getSensorsByGroupId,
	getSensorsByGroupsIdArray,
	getSensorsByOrgId,
	getStateOfAllSensors,
	getStateOfSensorsByGroupsIdArray,
	updateSensorByPropName,
	updateSensorTypeByPropName
} from "./sensorDAL";
import { nanoid } from "nanoid";
import { CUSTOM_TYPE, iconProblem, normalizedIcon } from "../../utils/svgIcon";
import ISensorState from "./sensorState.interface";
import infoLogger from "../../utils/logger/infoLogger";
import CreateSensorTypeDto from "./sensorType.dto";
import ISensorType from "./sensorType.interface";
import HttpException from "../../exceptions/HttpException";
import { IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { checkDeletion, noExpensiveResources, topicOfId } from "../../utils/permissions/deletePolicy";
import { measurementsProblems } from "../../utils/measurements/measurements";
import UpdateSensorDto from "./sensorUpdate.dto";

class SensorController implements IController {
	public path = "/sensor";

	public router = Router();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(
				`${this.path}_types/user_managed/`,
				userAuth,
				this.getSensorTypesManagedByUser
			)
			.get(
				`${this.path}_types_in_org/:orgId/`,
				organizationAdminAuth,
				organizationExists,
				this.getSensorTypesInOrg
			)
			.get(
				`${this.path}}_type/:orgId/:propName/:propValue`,
				organizationAdminAuth,
				organizationExists,
				this.getSensorTypeByProp
			)
			.delete(
				`${this.path}_type/:orgId/:propName/:propValue`,
				organizationAdminAuth,
				organizationExists,
				this.deleteSensorTypeByProp
			)
			.patch(
				`${this.path}_type/:orgId/:propName/:propValue`,
				organizationAdminAuth,
				organizationExists,
				validationMiddleware<CreateSensorTypeDto>(CreateSensorTypeDto, true),
				this.updateSensorTypeByProp
			)
			.post(
				`${this.path}_type/:orgId`,
				organizationAdminAuth,
				organizationExists,
				validationMiddleware<CreateSensorTypeDto>(CreateSensorTypeDto),
				this.createSensorType
			)

		this.router
			.get(
				`${this.path}s/user_managed/`,
				userAuth,
				this.getSensorsManagedByUser
			)
			.get(
				`${this.path}s_state/user_managed/`,
				userAuth,
				this.getStateOfSensorsManagedByUser
			)
			.get(
				`${this.path}s_in_org/:orgId/`,
				organizationAdminAuth,
				organizationExists,
				this.getSensorsInOrg
			)
			.get(
				`${this.path}s_in_group/:groupId`,
				groupExists,
				groupViewerAuth,
				this.getSensorsInGroup
			)
			.get(
				`${this.path}s_in_group/:groupId/:assetId`,
				groupExists,
				groupViewerAuth,
				this.getSensorsInAsset
			)
			.get(
				`${this.path}/:groupId/:propName/:propValue`,
				groupExists,
				groupViewerAuth,
				this.getSensorByProp
			)
			.delete(
				`${this.path}/:groupId/:propName/:propValue`,
				groupExists,
				groupEditorAuth,
				this.deleteSensorByProp
			)
			.patch(
				`${this.path}/:groupId/:propName/:propValue`,
				groupExists,
				groupEditorAuth,
				validationMiddleware<UpdateSensorDto>(UpdateSensorDto, true),
				this.updateSensorByProp
			)
			.post(
				`${this.path}/:groupId/:assetId`,
				groupExists,
				groupEditorAuth,
				validationMiddleware<CreateSensorDto>(CreateSensorDto),
				this.createSensor
			)
	}


	private getSensorTypesManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let sensorTypes: ISensorType[] = [];
			if (req.user.isGrafanaAdmin) {
				sensorTypes = await getAllSensorTypes();
			} else {
				const orgIdsArray: number[] = [];
				const organizations = await getOrganizationsManagedByUserId(req.user.id);
				if (organizations.length !== 0) {
					orgIdsArray.push(...organizations.map(org => org.id));
				}
				const groups = await getGroupsThatCanBeEditatedAndAdministratedByUserId(req.user.id);
				for (const group of groups) {
					if (orgIdsArray.indexOf(group.orgId) === -1) {
						orgIdsArray.push(group.orgId);
					}
				}
				sensorTypes = await getSensorTypesByOrgsIdArray(orgIdsArray);
			}
			res.status(200).send(sensorTypes);
		} catch (error) {
			next(error);
		}
	};

	private getSensorTypesInOrg = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const sensorTypes = await getSensorTypesByOrgId(req.organization.id);
			res.status(200).send(sensorTypes);
		} catch (error) {
			next(error);
		}
	};

	private getSensorTypeByProp = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidSensorTypePropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const orgId = req.organization.id;
			const sensorType = await getSensorTypeByPropName(orgId, propName, propValue);
			if (!sensorType) throw new ItemNotFoundException(req, res, "The sensor type", propName, propValue);
			res.status(200).json(sensorType);
		} catch (error) {
			next(error);
		}
	};

	private deleteSensorTypeByProp = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidSensorTypePropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const orgId = req.organization.id;
			const sensorType = await getSensorTypeByPropName(orgId, propName, propValue);
			if (!sensorType) throw new ItemNotFoundException(req, res, "The sensor type", propName, propValue);
			if (sensorType.isPredefined) throw new HttpException(req, res, 500, "Predefined sensor type can not be deleted.");
			await deleteSensorTypeByPropName(propName, propValue);
			const message = { message: "Sensor template deleted: the sensors made with it keep what they copied" };
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private updateSensorTypeByProp = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			const sensorTypeData = req.body;
			if (!this.isValidSensorTypePropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			this.checkMeasurements(req, res, sensorTypeData.defaultMeasurements ?? sensorTypeData.defaultPayloadJsonSchema);
			const orgId = req.organization.id;
			let sensorType = await getSensorTypeByPropName(orgId, propName, propValue);
			if (!sensorType) throw new ItemNotFoundException(req, res, "The sensor type", propName, propValue);
			sensorType = { ...sensorType, ...sensorTypeData };
			if (!/<svg[\s>]/i.test(sensorType.iconSvgString || "")) {
				throw new HttpException(req, res, 400, "The icon svg file of the sensor type is required");
			}
			await updateSensorTypeByPropName(propName, propValue, sensorType);
			// the sensors made with the template keep their copy, unless the editor asks to copy it again
			const applyToExisting = (sensorTypeData as { applyToExisting?: unknown }).applyToExisting === true;
			const applied = applyToExisting ? await applySensorTemplate(Number(sensorType.id)) : 0;
			const message = {
				message: applyToExisting
					? `Sensor template updated, and copied again to its ${applied} sensor${applied === 1 ? "" : "s"}`
					: "Sensor template updated (the sensors made with it keep what they copied)",
				applied,
			};
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private createSensorType = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let sensorTypeData: CreateSensorTypeDto = req.body;
			this.checkMeasurements(req, res, (req.body.defaultMeasurements ?? req.body.defaultPayloadJsonSchema) as unknown);
			const orgId = req.organization.id;
			sensorTypeData = { ...sensorTypeData, orgId };
			await createNewSensorType(sensorTypeData);
			const message = { message: `A new sensor type has been created` };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private getSensorsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let sensors: ISensor[] = [];
			if (req.user.isGrafanaAdmin) {
				sensors = await getAllSensors();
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
					sensors = await getSensorsByGroupsIdArray(groupsIdArray);
				}
			}
			res.status(200).send(sensors);
		} catch (error) {
			next(error);
		}
	};

	private getStateOfSensorsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			let sensorsState: ISensorState[] = [];
			if (req.user.isGrafanaAdmin) {
				sensorsState = await getStateOfAllSensors();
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
					sensorsState = await getStateOfSensorsByGroupsIdArray(groupsIdArray);
				}
			}
			res.status(200).send(sensorsState);
		} catch (error) {
			next(error);
		}
	};

	private getSensorsInOrg = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const sensors = await getSensorsByOrgId(req.organization.id);
			res.status(200).send(sensors);
		} catch (error) {
			next(error);
		}
	};

	private getSensorsInGroup = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const sensors = await getSensorsByGroupId(req.group.id);
			res.status(200).send(sensors);
		} catch (error) {
			next(error);
		}
	};

	private getSensorsInAsset = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const assetId = parseInt(req.params.assetId, 10);
			const sensors = await getSensorsByAssetId(assetId);
			res.status(200).send(sensors);
		} catch (error) {
			next(error);
		}
	};


	private getSensorByProp = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidSensorPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const sensor = await getSensorByPropName(propName, propValue);
			if (!sensor) throw new ItemNotFoundException(req, res, "The sensor", propName, propValue);
			res.status(200).json(sensor);
		} catch (error) {
			next(error);
		}
	};

	private deleteSensorByProp = async (
		req: IRequestWithGroupRole,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidSensorPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const sensor = await getSensorByPropName(propName, propValue);
			if (!sensor || Number(sensor.groupId) !== Number(req.group.id)) {
				throw new ItemNotFoundException(req, res, "The sensor", propName, propValue);
			}
			// anyone: confirming that its stored measurements are left without a sensor to name them
			await checkDeletion(req, res, "this sensor", noExpensiveResources, () => topicOfId(Number(sensor.topicId)));
			await deleteSensorByPropName(propName, propValue);
			await announceAssetGraph(Number(req.group.id));
			const message = { message: "Sensor deleted successfully" }
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	// The look of a sensor without template: its icon checked. On an edit (sensor): what changes, or null when it has a
	// template (docs/grafo_assets.md §23)
	private customLook = (
		req: Request,
		res: Response,
		sensor: ISensor | null,
		sensorData: Partial<CreateSensorDto>
	): { typeName?: string; iconSvgString?: string; iconSvgFileName?: string } | null => {
		const { iconSvgString, iconSvgFileName } = sensorData;
		delete sensorData.iconSvgString;
		delete sensorData.iconSvgFileName;
		const templateId = sensorData.sensorTypeId === undefined ? sensor?.sensorTypeId : sensorData.sensorTypeId;
		if (templateId) return null;
		// it leaves its template
		const typeName = sensor?.sensorTypeId ? CUSTOM_TYPE : undefined;
		if (!iconSvgString) {
			if (!sensor) throw new HttpException(req, res, 400, "A sensor without template needs its icon");
			return { typeName };
		}
		const problem = iconProblem(iconSvgString);
		if (problem) throw new HttpException(req, res, 400, problem);
		return {
			typeName,
			iconSvgString: normalizedIcon(iconSvgString),
			iconSvgFileName: typeof iconSvgFileName === "string" ? iconSvgFileName.slice(0, 100) : "-",
		};
	};

	private updateSensorByProp = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			const sensorData = req.body;
			if (!this.isValidSensorPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			this.checkMeasurements(req, res, sensorData.measurements ?? sensorData.payloadJsonSchema);
			let sensor = await getSensorByPropName(propName, propValue);
			if (!sensor) throw new ItemNotFoundException(req, res, "The sensor", propName, propValue);
			const look = this.customLook(req, res, sensor, sensorData);
			sensor = { ...sensor, ...sensorData };
			const virtualProblem = await virtualAssetSensorProblem(Number(sensor.assetId), sensor.topicId);
			if (virtualProblem) throw new HttpException(req, res, 400, virtualProblem);
			const conceptualProblem = await conceptualAssetSensorProblem(Number(sensor.assetId), sensor.sensorTypeId);
			if (conceptualProblem) throw new HttpException(req, res, 400, conceptualProblem);
			await updateSensorByPropName(propName, propValue, sensor, look);
			await announceAssetGraph(Number(req.group.id));
			const message = { message: "Sensor updated successfully" }
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private createSensor = async (
		req: IRequestWithGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const assetId = parseInt(req.params.assetId, 10);
			const sensorData: CreateSensorDto = req.body;
			this.checkMeasurements(req, res, (req.body.measurements ?? req.body.payloadJsonSchema) as unknown);
			const virtualProblem = await virtualAssetSensorProblem(assetId, sensorData.topicId);
			if (virtualProblem) throw new HttpException(req, res, 400, virtualProblem);
			const conceptualProblem = await conceptualAssetSensorProblem(assetId, sensorData.sensorTypeId);
			if (conceptualProblem) throw new HttpException(req, res, 400, conceptualProblem);
			const sensorUid = nanoid(20).replace(/-/g, "x").replace(/_/g, "X");
			// without a Grafana dashboard of its own (docs/grafo_assets.md, G2c): its data are seen in the digital twin
			sensorData.sensorTypeId = sensorData.sensorTypeId ?? null;
			const look = this.customLook(req, res, null, sensorData);
			await createNewSensor(assetId, { ...sensorData, ...(look ?? {}) }, sensorUid);
			// its node in the asset graph, under its topic, measuring its asset
			await syncAssetGraph(Number(req.group.id));
			const message = { message: `A new sensor has been created` };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	// measurements that cannot be saved (a path with dots in a wrong place, an unknown type…): 400 with the reasons
	private checkMeasurements = (req: IRequestWithGroup | IRequestWithOrganization, res: Response, value: unknown) => {
		const problems = measurementsProblems(value);
		if (problems.length > 0) throw new HttpException(req, res, 400, `Measurements: ${problems.join("; ")}`);
	};

	private isValidSensorPropName = (propName: string) => {
		const validPropName = ["id", "sensorUid"];
		return validPropName.indexOf(propName) !== -1;
	};

	private isValidSensorTypePropName = (propName: string) => {
		const validPropName = ["id", "sensorTypeUid"];
		return validPropName.indexOf(propName) !== -1;
	};

}

export default SensorController;
