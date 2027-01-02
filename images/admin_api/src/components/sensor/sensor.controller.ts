import { seen } from "../groupRole/folderAccess";
import { seenByUser } from "../groupRole/userFolders";
import { newUid } from "../../utils/uid";
import { newRouter } from "../../types/id";
import { NextFunction, Request, Response } from "express";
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
import { groupIdsOfUser } from "../group/userScope";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import ISensor from "./sensor.interface";
import {
	createNewSensor,
	deleteSensorByPropName,
	getAllSensors, getSensorByPropName,
	getSensorsByAssetId,
	getSensorsByGroupId,
	getSensorsByGroupsIdArray,
	getSensorsByOrgId,
	getStateOfAllSensors,
	getStateOfSensorsByGroupsIdArray,
	updateSensorByPropName
} from "./sensorDAL";
import { isSensorSource } from "../../utils/sensorLook";
import { iconProblem, normalizedIcon } from "../../utils/svgIcon";
import infoLogger from "../../utils/logger/infoLogger";
import HttpException from "../../exceptions/HttpException";
import { IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { checkDeletion, noExpensiveResources, topicOfId } from "../../utils/permissions/deletePolicy";
import { measurementsProblems } from "../../utils/measurements/measurements";
import UpdateSensorDto from "./sensorUpdate.dto";

class SensorController implements IController {
	public path = "/sensor";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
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


	private getSensorsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groupIds = await groupIdsOfUser(req);
			const sensors = groupIds === null ? await getAllSensors() : await getSensorsByGroupsIdArray(groupIds);
			res.status(200).send(await seenByUser(req, "asset", sensors, (sensor) => sensor.assetId));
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
			const groupIds = await groupIdsOfUser(req);
			const sensorsState = groupIds === null ? await getStateOfAllSensors() : await getStateOfSensorsByGroupsIdArray(groupIds);
			res.status(200).send(await seenByUser(req, "asset", sensorsState, (sensor) => sensor.assetId));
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
		req: IRequestWithGroupRole,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const sensors = await getSensorsByGroupId(req.group.id);
			res.status(200).send(seen(req.folderAccess, "asset", sensors, (sensor) => sensor.assetId));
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
			const assetId = req.params.assetId;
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
			if (!sensor || sensor.groupId !== req.group.id) {
				throw new ItemNotFoundException(req, res, "The sensor", propName, propValue);
			}
			// anyone: confirming that its stored measurements are left without a sensor to name them
			await checkDeletion(req, res, "this sensor", noExpensiveResources, () => topicOfId(sensor.topicId));
			await deleteSensorByPropName(propName, propValue);
			await announceAssetGraph(req.group.id);
			const message = { message: "Sensor deleted successfully" }
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	// The icon of a sensor, checked; on an edit (sensor), only if it changes
	private iconOf = (
		req: Request,
		res: Response,
		sensor: ISensor | null,
		sensorData: Partial<CreateSensorDto>
	): { iconSvgString?: string; iconSvgFileName?: string } => {
		const { iconSvgString, iconSvgFileName } = sensorData;
		delete sensorData.iconSvgString;
		delete sensorData.iconSvgFileName;
		// (its type is its source, given when it is made)
		if (sensor || !isSensorSource(sensorData.sensorType)) delete sensorData.sensorType;
		if (!iconSvgString) {
			if (!sensor) throw new HttpException(req, res, 400, "A sensor needs its icon");
			return {};
		}
		const problem = iconProblem(iconSvgString);
		if (problem) throw new HttpException(req, res, 400, problem);
		return {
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
			const look = this.iconOf(req, res, sensor, sensorData);
			sensor = { ...sensor, ...sensorData };
			const virtualProblem = await virtualAssetSensorProblem(sensor.assetId, sensor.topicId);
			if (virtualProblem) throw new HttpException(req, res, 400, virtualProblem);
			const conceptualProblem = await conceptualAssetSensorProblem(
				sensor.assetId,
				sensorData.measurements ?? sensorData.payloadJsonSchema ?? sensor.measurements
			);
			if (conceptualProblem) throw new HttpException(req, res, 400, conceptualProblem);
			await updateSensorByPropName(propName, propValue, sensor, look);
			await announceAssetGraph(req.group.id);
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
			const assetId = req.params.assetId;
			const sensorData: CreateSensorDto = req.body;
			this.checkMeasurements(req, res, (req.body.measurements ?? req.body.payloadJsonSchema) as unknown);
			const virtualProblem = await virtualAssetSensorProblem(assetId, sensorData.topicId);
			if (virtualProblem) throw new HttpException(req, res, 400, virtualProblem);
			const conceptualProblem = await conceptualAssetSensorProblem(assetId, sensorData.measurements ?? sensorData.payloadJsonSchema);
			if (conceptualProblem) throw new HttpException(req, res, 400, conceptualProblem);
			const sensorUid = newUid();
			// without a Grafana dashboard of its own (docs/grafo_assets.md, G2c): its data are seen in the digital twin
			const look = this.iconOf(req, res, null, sensorData);
			await createNewSensor(assetId, { ...sensorData, ...look }, sensorUid);
			// its node in the asset graph, under its topic, measuring its asset
			await syncAssetGraph(req.group.id);
			const message = { message: `A new sensor has been created` };
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	// measurements that cannot be saved (a path with dots in a wrong place, an unknown type…): 400 with the reasons
	private checkMeasurements = (req: IRequestWithGroup, res: Response, value: unknown) => {
		const problems = measurementsProblems(value);
		if (problems.length > 0) throw new HttpException(req, res, 400, `Measurements: ${problems.join("; ")}`);
	};

	private isValidSensorPropName = (propName: string) => {
		const validPropName = ["id", "sensorUid"];
		return validPropName.indexOf(propName) !== -1;
	};

}

export default SensorController;
