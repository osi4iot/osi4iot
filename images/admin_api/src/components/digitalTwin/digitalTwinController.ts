import { levelOf, seen } from "../groupRole/folderAccess";
import { levelsOfRequest, seenByUser } from "../groupRole/userFolders";
import { type Id, newRouter } from "../../types/id";
import { readSlideScene, readSlideSceneFile, removeSlideScene, saveSlideScene, sceneFileName, sceneScopeProblem } from "./slideScene";
import { NextFunction, Request, Response } from "express";
import multer from "multer";
import multerS3 from "multer-s3";
import { ReadStream } from "fs";
import IController from "../../interfaces/controller.interface";
import validationMiddleware from "../../middleware/validation.middleware";
import { organizationAdminAuth, userAuth, groupViewerAuth, groupEditorAuth, superAdminAuth, wholePipeline } from "../../middleware/auth.middleware";
import ItemNotFoundException from "../../exceptions/ItemNotFoundException";
import InvalidPropNameExeception from "../../exceptions/InvalidPropNameExeception";
import groupExists from "../../middleware/groupExists.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import IRequestWithOrganization from "../organization/interfaces/requestWithOrganization.interface";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import { groupIdsOfUser } from "../group/userScope";
import IRequestWithUser from "../../interfaces/requestWithUser.interface";
import CreateDigitalTwinDto from "./digitalTwin.dto";
import {
	createDigitalTwin,
	deleteDigitalTwinById,
	getAllDigitalTwins,
	getDigitalTwinByProp,
	getDigitalTwinsByGroupId,
	getDigitalTwinsByGroupsIdArray,
	getDigitalTwinsByOrgId,
	getStateOfAllDigitalTwins,
	getStateOfDigitalTwinsByGroupsIdArray,
	updateDigitalTwinById,
	getDigitalTwinMqttTopicsInfoFromByDTIdsArray,
	generateDigitalTwinMqttTopics,
	verifyAndCorrectDigitalTwinReferences,
	getBucketFolderInfoFileList,
	deleteBucketFile,
	removeFilesFromBucketFolder,
	checkMaxNumberOfFemResFiles,
	checkNumberOfGltfFiles,
	checkExistentSensorsRef,
	getDigitalTwinGlbFile,
	getDigitalTwinData,
	getDigitalTwinGltfFile,
	getAllDTTopics,
	getDTTopicsByGroupsIdArray,
	getDTTopicsByDigitalTwinId,
	updateDigitalTwinViewerSettings,
} from "./digitalTwinDAL";
import IDigitalTwin from "./digitalTwin.interface";
import { pipelineForViewer } from "./pipelineTabs";
import { IMemberRole, seesSlide } from "../groupRole/groupRole";
import { groupRolesOfUser } from "../groupRole/groupRoleDAL";
import { getOrganizationsManagedByUserId } from "../organization/organizationDAL";
import { pipelineForRole, tabsForRole, tabsToRun } from "./pipelineForRole";
import HttpException from "../../exceptions/HttpException";
import { GroupRole, groupRoleRank, IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { checkDeletion, expensiveResourcesOfDigitalTwin, topicsOfDigitalTwin } from "../../utils/permissions/deletePolicy";
import s3Client from "../../config/s3Config";
import process_env from "../../config/api_config";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import UpdateDigitalTwinDto from "./digitalTwinUpdate.dto";
import { assetAndGroupExist } from "../../middleware/assetAndGroupExist.middleware";
import digitalTwinAndGroupExist from "../../middleware/digitalTwinAndGroupExist.middleware";
import IRequestWithAssetAndGroup from "../group/interfaces/requestWithAssetAndGroup.interface";
import IRequestWithDigitalTwinAndGroup from "../group/interfaces/requestWithDigitalTwinAndGroup.interface";
import infoLogger from "../../utils/logger/infoLogger";
import { getAssetByPropName, getAssetTopicsInfoFromByDTIdsArray } from "../asset/assetDAL";
import type { Readable } from "stream";
import {
	applyPipelineAction,
	checkPipeline,
	getPipelineTabs,
	deleteDigitalTwinPipeline,
	savePipeline,
} from "./pipeline";
import CreatePipelineActionDto from "./pipeline_action.dto";
import UpdateViewerSettingsDto from "./viewerSettings.dto";
import PipelineDto from "./pipeline.dto";
import natsClient from "../../config/natsConfig";
import {
	MAX_FEM_RESULT_FILES,
	MODEL_FILE_NAME,
	missingSensorsRef,
	registerModel,
	removeFemModel,
	moveSceneFemResults,
	removeModel,
	setMaxFemResultFiles,
	setSimulatorFormat,
	simulatorFormatProblem,
} from "./digitalTwinParts";
import {
	copySlideFiles,
	DEFAULT_FEM_MODEL,
	FEM_MODEL_FILE_NAME,
	femOfQuery,
	femResultSources,
	getSlideModels,
	MAX_FEM_MODELS,
	scopeOfQuery,
	slideFolderKey,
	slideOfQuery,
	slideOfScope,
	slidesInOrder,
	twinKeyBase,
} from "./slideModels";
import { getFemResultsAccess } from "./femResultsAccess";
import { GeoSetError, geoSlideProblem, getGeoSetsAccess, readGeoSetSave, removeGeoSet, saveGeoSet } from "./geoSets";
import { GEO_SET_NAME } from "./geoSetValidation";
import { CANVAS_MAX_BYTES, canvasSceneProblem, getSlideCanvas, putSlideCanvas } from "./slideCanvas";
import { getViewerLayout } from "../viewerLayout/viewerLayoutDAL";
import { pipelineModelProblem, readSlideFemModel, saveSlideFemModel, SlideFemModelError } from "./slideFemModel";
import { cancelFemJobsOfDigitalTwin } from "../femJob/femJobEvents";
import { parentOfAsset } from "../assetGraph/assetGraphDAL";

// a list of at most 500 strings, or null
const stringListOf = (value: unknown): string[] | null =>
	Array.isArray(value) && value.length <= 500 && value.every((v) => typeof v === "string" && v.length <= 190) ? (value as string[]) : null;

const uploadDigitalTwinFile = multer({
	storage: multerS3({
		s3: s3Client,
		bucket: process_env.S3_BUCKET_NAME,
		metadata: (req, file, cb) => {
			cb(null, { fieldName: file.fieldname });
		},
		key: (req: IRequestWithDigitalTwinAndGroup, file, cb) => {
			const group = req.group;
			const { groupId, digitalTwinId, folder, fileName } = req.params;
			const twin = { orgId: group.orgId, groupId, id: digitalTwinId };
			// a model and its FEM results go to their slide, and to its FEM model (validDigitalTwinUploadFolder checked them)
			cb(null, `${folderKey(twin, folder, scopeOfQuery(req.query.slide) ?? "", femOfQuery(req.query.fem) ?? "")}/${fileName}`);
		},
	}),
});

// The folders a digital twin's files can be uploaded to. The documents
// the AI agents read are no longer per digital twin (docInfoFiles): they
// are the group's knowledge base (group_knowledge_upload_file).
// viewerImages: the pictures of the Picture panels of the Viewer page (JPEG, PNG, WebP, GIF and SVG).
// femGltfFile: the file of a FEM model over a slide's scene (?fem=<name>, slideModels.ts)
const DIGITAL_TWIN_UPLOAD_FOLDERS = ["gltfFile", "femGltfFile", "femResJson", "viewerImages"];

export const VIEWER_IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}\.(png|jpe?g|webp|gif|svg)$/i;
export const VIEWER_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const VIEWER_IMAGES_MAX_FILES = 100;
export const viewerImageContentType = (fileName: string): string => {
	const ext = fileName.split(".").pop()?.toLowerCase();
	if (ext === "svg") return "image/svg+xml";
	if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
	return `image/${ext}`;
};

type IRequestOfPipeline = IRequestWithDigitalTwinAndGroup & Pick<IRequestWithGroupRole, "memberRole">;

// A Viewer does not receive the pipeline of a digital twin, but what its pages need of it
const twinForViewer = (twin: IDigitalTwin): IDigitalTwin => ({ ...twin, pipelineFileData: pipelineForViewer(twin.pipelineFileData) });
const twinForRole = (twin: IDigitalTwin, role: GroupRole | null | undefined, memberRole: IMemberRole | null | undefined): IDigitalTwin =>
	groupRoleRank(role) < groupRoleRank("Editor")
		? twinForViewer(twin)
		: { ...twin, pipelineFileData: pipelineForRole(twin.pipelineFileData, memberRole) };

// the folders of a slide's 3D model (slideModels.ts); the others are the twin's. femGltfFile and femResJson take the FEM
// model (?fem=<name>; femResJson without it: the results of the FEM objects of the scene)
const SLIDE_FOLDERS = ["gltfFile", "femGltfFile", "femResJson"];
const FEM_FOLDERS = ["femGltfFile", "femResJson"];
const folderKey = (twin: { orgId: Id; groupId: Id; id?: Id }, folder: string, slideId: string, fem: string): string =>
	SLIDE_FOLDERS.includes(folder) ? slideFolderKey(twin, slideId, folder, FEM_FOLDERS.includes(folder) ? fem : "") : `${twinKeyBase(twin)}/${folder}`;
// the FEM model of a request's femGltfFile or femResJson ("" the scene's results)
const femOfRequest = (folder: string, fem: string): string => (folder === "femGltfFile" ? fem || DEFAULT_FEM_MODEL : folder === "femResJson" ? fem : "");

const validDigitalTwinUploadFolder = (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): void => {
	const { folder } = req.params;
	const slideId = scopeOfQuery(req.query.slide);
	if (SLIDE_FOLDERS.includes(folder) && !slideId) {
		return next(new HttpException(req, res, 400, "A 3D model and its FEM results go to a slide: ?slide=<slide id>"));
	}
	if (femOfQuery(req.query.fem) === null) {
		return next(new HttpException(req, res, 400, "Invalid FEM model name: letters, digits, _ and -, at most 40"));
	}
	if (!DIGITAL_TWIN_UPLOAD_FOLDERS.includes(folder)) {
		const hint = folder === "docInfoFiles" ? " Documents for the AI agents go to the group's knowledge base." : "";
		return next(new HttpException(req, res, 400, `Invalid digital twin folder: ${folder}.${hint}`));
	}
	if (folder === "gltfFile" && !MODEL_FILE_NAME.test(req.params.fileName)) {
		return next(new HttpException(req, res, 400, "A 3D model must be a .glb or .gltf file (at most 200 characters)."));
	}
	if (folder === "femGltfFile" && !FEM_MODEL_FILE_NAME.test(req.params.fileName)) {
		return next(new HttpException(req, res, 400, "A FEM model must be a .glb file (at most 200 characters)."));
	}
	// (a .zip: the two text files of GiD, which pipelines converts)
	if (folder === "femResJson" && !/^[^/\\]{1,200}\.(?:json|zip)$/i.test(req.params.fileName)) {
		return next(new HttpException(req, res, 400, "FEM results must be a .json or .zip file (at most 200 characters)."));
	}
	if (folder === "viewerImages" && !VIEWER_IMAGE_NAME.test(req.params.fileName)) {
		return next(
			new HttpException(req, res, 400, "The name of a viewer image must end in .png, .jpg, .jpeg, .webp, .gif or .svg (letters, digits, _ . -; at most 80 characters).")
		);
	}
	next();
};

class DigitalTwinController implements IController {
	public path = "/digital_twin";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(`${this.path}s/user_managed/`, userAuth, this.getDigitalTwinsManagedByUser)
			.get(`${this.path}s_state/user_managed/`, userAuth, this.getStateOfDigitalTwinsManagedByUser)
			.get(`${this.path}s_in_org/:orgId/`, organizationAdminAuth, organizationExists, this.getDigitalTwinsInOrg)
			.get(`${this.path}s_in_group/:groupId`, groupExists, groupViewerAuth, this.getDigitalTwinsInGroup)
			.get(
				`${this.path}_mqtt_topics_in_group/:groupId`,
				groupExists,
				groupViewerAuth,
				this.getDigitalTwinMqttTopicsInGroup
			)
			.get(`${this.path}/:groupId/:propName/:propValue`, groupExists, groupViewerAuth, this.getDigitalTwinByProp)
			.get(`${this.path}_data/:groupId/:digitalTwinId`, groupExists, groupViewerAuth, this.getDigitalTwinData)
			.get(
				`${this.path}_glbfile/:groupId/:digitalTwinId`,
				groupExists,
				groupViewerAuth,
				this.getDigitalTwinGlbFile
			)
			.get(
				`${this.path}_gltffile/:groupId/:digitalTwinId`,
				groupExists,
				groupViewerAuth,
				this.getDigitalTwinGltfFile
			)
			.delete(`${this.path}/:groupId/:digitalTwinId`, groupExists, groupEditorAuth, wholePipeline, this.deleteDigitalTwinById)
			.patch(
				`${this.path}/:groupId/:digitalTwinId`,
				groupExists,
				groupEditorAuth,
				validationMiddleware<UpdateDigitalTwinDto>(UpdateDigitalTwinDto),
				this.updateDigitalTwinById
			)
			.post(
				`${this.path}/:groupId/:assetId`,
				assetAndGroupExist,
				groupEditorAuth,
				validationMiddleware<CreateDigitalTwinDto>(CreateDigitalTwinDto, true),
				this.createDigitalTwin
			)
			.post(
				`${this.path}_upload_file/:groupId/:digitalTwinId/:folder/:fileName`,
				digitalTwinAndGroupExist,
				groupEditorAuth,
				validDigitalTwinUploadFolder,
				uploadDigitalTwinFile.single("file"),
				this.uploadDigitalTwinFile
			)
			.get(
				`${this.path}_download_file/:groupId/:digitalTwinId/:folder/:fileName`,
				digitalTwinAndGroupExist,
				groupViewerAuth,
				this.downloadDigitalTwinFile
			)
			.get(
				`${this.path}_file_list/:groupId/:digitalTwinId/:folder`,
				digitalTwinAndGroupExist,
				groupViewerAuth,
				this.getDigitalTwinFileInfoList
			)
			// the FEM results of a model of a slide, to read them straight from the bucket (femResultsAccess.ts):
			// ?slide=<slide id>&fem=<FEM model>
			.get(
				`${this.path}_fem_results_access/:groupId/:digitalTwinId`,
				digitalTwinAndGroupExist,
				groupViewerAuth,
				this.getFemResultsAccess
			)
			.delete(
				`${this.path}_delete_file/:groupId/:digitalTwinId/:folder/:fileName`,
				digitalTwinAndGroupExist,
				groupEditorAuth,
				this.deleteDigitalTwinFile
			)
			.get(`${this.path}_pipeline/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.getPipeline)
			.post(
				`${this.path}_pipeline/:groupId/:digitalTwinId`,
				digitalTwinAndGroupExist,
				groupEditorAuth,
				validationMiddleware<PipelineDto>(PipelineDto, true),
				this.savePipeline
			)
			.patch(
				`${this.path}_pipeline/:groupId/:digitalTwinId`,
				digitalTwinAndGroupExist,
				groupEditorAuth,
				validationMiddleware<PipelineDto>(PipelineDto, true),
				this.savePipeline
			)
			.post(
				`${this.path}_pipeline_check/:groupId/:digitalTwinId`,
				digitalTwinAndGroupExist,
				groupEditorAuth,
				validationMiddleware<PipelineDto>(PipelineDto, true),
				this.checkPipeline
			)
			.delete(
				`${this.path}_pipeline/:groupId/:digitalTwinId`,
				digitalTwinAndGroupExist,
				groupEditorAuth,
				wholePipeline,
				validationMiddleware<PipelineDto>(PipelineDto, true),
				this.deletePipeline
			)
			.put(
				`${this.path}_viewer_settings/:groupId/:digitalTwinId`,
				digitalTwinAndGroupExist,
				groupEditorAuth,
				validationMiddleware<UpdateViewerSettingsDto>(UpdateViewerSettingsDto),
				this.updateViewerSettings
			)
			.post(
				`${this.path}_pipeline_action/:groupId/:digitalTwinId`,
				digitalTwinAndGroupExist,
				groupEditorAuth,
				validationMiddleware<CreatePipelineActionDto>(CreatePipelineActionDto, true),
				this.setPipelineAction
			)
			// the parts of the twin the Viewer loads (digitalTwinParts.ts; README, "Viewer data")
			.post(`${this.path}_model_check/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.checkModel)
			.put(`${this.path}_model/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.registerModel)
			.delete(`${this.path}_model/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.removeModel)
			.delete(`${this.path}_fem_model/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.removeFemModel)
			// the FEM results of the scene's FEM objects become those of a FEM model ("Separate the FEM from the scene")
			.post(`${this.path}_scene_fem_results_to_model/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.moveSceneFemResults)
			.put(`${this.path}_simulator_format/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.setSimulatorFormat)
			.put(`${this.path}_fem_settings/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.setFemSettings)
			// the 3D models of the slides (slideModels.ts): those there are, in the order of the layout; a copy for a
			// duplicated slide
			.get(`${this.path}_slide_models/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupViewerAuth, this.getSlideModels)
			// the 3D model and FEM results that the pipeline saves in a slide (slideFemModel.ts): its service account
			.put(`${this.path}_slide_fem_model/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, superAdminAuth, this.putSlideFemModel)
			// the geo sets of a slide (geoSets.ts): saved and removed by pipelines, read by the viewers
			.put(`${this.path}_slide_geo/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, superAdminAuth, this.putSlideGeoSet)
			.delete(`${this.path}_slide_geo/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, superAdminAuth, this.deleteSlideGeoSet)
			.get(`${this.path}_slide_geo_access/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupViewerAuth, this.getSlideGeoAccess)
			.delete(`${this.path}_slide_fem_model/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, superAdminAuth, this.deleteSlideFemModel)
			// the scene that an AI agent built in Blender, saved in a slide (slideScene.ts): the pipelines' service account
			.put(`${this.path}_slide_scene/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, superAdminAuth, this.putSlideScene)
			.get(`${this.path}_slide_scene/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, superAdminAuth, this.getSlideScene)
			.delete(`${this.path}_slide_scene/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, superAdminAuth, this.deleteSlideScene)
			.post(`${this.path}_slide_copy/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.copySlide)
			// the Canvas of a slide (slideCanvas.ts): its scene, ?slide=<slide id>
			.get(`${this.path}_slide_canvas/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupViewerAuth, this.getSlideCanvas)
			.put(`${this.path}_slide_canvas/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.putSlideCanvas)
			.get(`${this.path}_topics/user_managed`, userAuth, this.getDigitalTwinTopicsUserManaged)
			.get(
				`${this.path}_topics/:groupId/:digitalTwinId`,
				groupExists,
				groupViewerAuth,
				this.getDigitalTwinTopicsByDTid
			);
	}

	// the sensor references of a model, before uploading it: those its asset does not have
	private checkModel = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const refs = stringListOf(req.body?.sensorsRef);
			if (!refs) throw new HttpException(req, res, 400, "sensorsRef must be a list of strings");
			res.status(200).json({ missingSensorsRef: await missingSensorsRef(req.digitalTwin.assetId, refs) });
		} catch (error) {
			next(error);
		}
	};

	// the model just uploaded (digital_twin_upload_file, folder gltfFile)
	private registerModel = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const body = (req.body ?? {}) as { fileName?: unknown; sensorsRef?: unknown };
			const fileName: string = typeof body.fileName === "string" ? body.fileName : "";
			const refs = stringListOf(body.sensorsRef);
			if (!MODEL_FILE_NAME.test(fileName)) throw new HttpException(req, res, 400, "fileName must be a .glb or .gltf file");
			if (!refs) throw new HttpException(req, res, 400, "sensorsRef must be a list of strings");
			const slideId = scopeOfQuery(req.query.slide);
			if (!slideId) throw new HttpException(req, res, 400, "The slide of the model is missing: ?slide=<slide id>");
			const missing = await missingSensorsRef(req.digitalTwin.assetId, refs);
			if (missing.length) {
				throw new HttpException(req, res, 400, `The asset has no sensor with the reference: ${missing.join(", ")}`);
			}
			let result: { type: string; fileName: string };
			try {
				result = await registerModel(req.group, req.digitalTwin, slideId, fileName, refs);
			} catch (error) {
				throw new HttpException(req, res, 400, error instanceof Error ? error.message : String(error));
			}
			res.status(200).json({ message: `The 3D model ${fileName} has been loaded`, ...result });
		} catch (error) {
			next(error);
		}
	};

	private removeModel = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const slideId = scopeOfQuery(req.query.slide);
			if (!slideId) throw new HttpException(req, res, 400, "The slide of the model is missing: ?slide=<slide id>");
			await removeModel(req.digitalTwin, slideId);
			res.status(200).json({ message: "The 3D model has been removed" });
		} catch (error) {
			next(error);
		}
	};

	// the FEM model over the scene of a slide, with its FEM results (digitalTwinParts.ts)
	private removeFemModel = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const slideId = scopeOfQuery(req.query.slide);
			if (!slideId) throw new HttpException(req, res, 400, "The slide of the FEM model is missing: ?slide=<slide id>");
			const fem = femOfQuery(req.query.fem);
			if (fem === null) throw new HttpException(req, res, 400, "Invalid FEM model name");
			await removeFemModel(req.digitalTwin, slideId, fem || DEFAULT_FEM_MODEL);
			res.status(200).json({ message: "The FEM model has been removed" });
		} catch (error) {
			next(error);
		}
	};

	private moveSceneFemResults = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const slideId = scopeOfQuery(req.query.slide);
			if (!slideId) throw new HttpException(req, res, 400, "The slide is missing: ?slide=<slide id>");
			const fem = femOfQuery(req.query.fem);
			if (fem === null) throw new HttpException(req, res, 400, "Invalid FEM model name");
			const moved = await moveSceneFemResults(req.digitalTwin, slideId, fem || DEFAULT_FEM_MODEL);
			res.status(200).json({ message: `${moved} FEM result files moved to the FEM model`, moved });
		} catch (error) {
			next(error);
		}
	};

	private setSimulatorFormat = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const format = req.body?.format;
			const problem = simulatorFormatProblem(format);
			if (problem) throw new HttpException(req, res, 400, problem);
			const fileName = typeof req.body?.fileName === "string" ? req.body.fileName : "-";
			const lastModifDate = typeof req.body?.lastModifDate === "string" ? req.body.lastModifDate : "-";
			await setSimulatorFormat(req.digitalTwin, format as Record<string, unknown>, fileName, lastModifDate);
			res.status(200).json({ message: "The simulator format has been saved" });
		} catch (error) {
			next(error);
		}
	};

	// The files of a slide are for who sees it (a role of the group may see only some)
	private checkSeesSlide = async (
		req: IRequestWithDigitalTwinAndGroup & Pick<IRequestWithGroupRole, "memberRole">,
		res: Response,
		slide: string
	): Promise<void> => {
		if (!req.memberRole) return;
		const layout = (await getViewerLayout(req.group.id, req.digitalTwin.id))?.layout ?? null;
		if (!seesSlide(layout, req.memberRole, slide))
			throw new HttpException(req, res, 403, `The role "${req.memberRole.name}" does not see this slide`);
	};

	private getSlideModels = async (req: IRequestWithDigitalTwinAndGroup & Pick<IRequestWithGroupRole, "memberRole">, res: Response, next: NextFunction): Promise<void> => {
		try {
			const models = await getSlideModels(req.digitalTwin);
			const layout = (await getViewerLayout(req.group.id, req.digitalTwin.id))?.layout ?? null;
			res.status(200).json(
				slidesInOrder(layout, Object.keys(models).filter((scope) => seesSlide(layout, req.memberRole, scope))).map((slideId) => ({ slideId, ...models[slideId] }))
			);
		} catch (error) {
			next(error);
		}
	};

	private putSlideFemModel = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const scope = scopeOfQuery(req.query.slide);
			if (!scope) throw new HttpException(req, res, 400, "The slide of the model is missing: ?slide=<slide id>");
			const fem = femOfQuery(req.query.fem);
			if (fem === null) throw new HttpException(req, res, 400, "Invalid FEM model name: letters, digits, _ and -, at most 40");
			const layout = (await getViewerLayout(req.group.id, req.digitalTwin.id))?.layout ?? null;
			// (only the pipelines' service account reaches here: it says when an Editor asked in the chat)
			const refused = pipelineModelProblem(layout, scope, req.query.byEditor === "1");
			if (refused) throw new HttpException(req, res, 403, refused);
			const model = readSlideFemModel(req.body);
			if (typeof model === "string") throw new HttpException(req, res, 400, `The model is not valid: ${model}`);
			let saved: boolean;
			try {
				saved = await saveSlideFemModel(req.group, req.digitalTwin, scope, fem || DEFAULT_FEM_MODEL, model);
			} catch (error) {
				if (error instanceof SlideFemModelError) throw new HttpException(req, res, 400, `The model is not saved: ${error.message}`);
				throw error;
			}
			res.status(200).json({ saved });
		} catch (error) {
			next(error);
		}
	};

	// the slide and the name of a geo set of a request (?slide=<slide>&geo=<name>), or why they are not valid
	private geoTarget = (req: IRequestWithDigitalTwinAndGroup, res: Response): { slide: string; name: string } => {
		const slide = slideOfQuery(req.query.slide);
		if (!slide) throw new HttpException(req, res, 400, "The slide of the geo set is missing: ?slide=<slide id>");
		const name = typeof req.query.geo === "string" ? req.query.geo : "";
		if (!GEO_SET_NAME.test(name)) throw new HttpException(req, res, 400, "Invalid geo set name: letters, digits, _ and -, at most 40");
		return { slide, name };
	};

	private putSlideGeoSet = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { slide, name } = this.geoTarget(req, res);
			const layout = (await getViewerLayout(req.group.id, req.digitalTwin.id))?.layout ?? null;
			const refused = geoSlideProblem(layout, slide);
			if (refused) throw new HttpException(req, res, 403, refused);
			const save = readGeoSetSave(req.body);
			if (typeof save === "string") throw new HttpException(req, res, 400, `The geo set is not valid: ${save}`);
			let saved: boolean;
			try {
				saved = await saveGeoSet(req.digitalTwin, slide, name, save);
			} catch (error) {
				if (error instanceof GeoSetError) throw new HttpException(req, res, 400, `The geo set is not saved: ${error.message}`);
				throw error;
			}
			res.status(200).json({ saved });
		} catch (error) {
			next(error);
		}
	};

	private deleteSlideGeoSet = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { slide, name } = this.geoTarget(req, res);
			res.status(200).json({ removed: await removeGeoSet(req.digitalTwin, slide, name) });
		} catch (error) {
			next(error);
		}
	};

	private getSlideGeoAccess = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const slide = slideOfQuery(req.query.slide);
			if (!slide) throw new HttpException(req, res, 400, "The slide is missing or invalid: ?slide=<slide id>");
			await this.checkSeesSlide(req, res, slide);
			const access = await getGeoSetsAccess(req.digitalTwin, slide);
			// the URLs are passwords while they last
			res.setHeader("Cache-Control", "no-store");
			res.status(200).json(access);
		} catch (error) {
			next(error);
		}
	};

	private putSlideScene = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const scope = scopeOfQuery(req.query.slide);
			if (!scope) throw new HttpException(req, res, 400, "The slide of the scene is missing: ?slide=<slide id>");
			const layout = (await getViewerLayout(req.group.id, req.digitalTwin.id))?.layout ?? null;
			const refused = sceneScopeProblem(layout, scope);
			if (refused) throw new HttpException(req, res, 400, refused);
			const scene = readSlideScene(req.body);
			if (typeof scene === "string") throw new HttpException(req, res, 400, `The scene is not valid: ${scene}`);
			let saved: boolean;
			try {
				saved = await saveSlideScene(req.group, req.digitalTwin, scope, scene);
			} catch (error) {
				throw new HttpException(req, res, 400, error instanceof Error ? error.message : String(error));
			}
			res.status(200).json({ saved, fileName: sceneFileName(scene.version) });
		} catch (error) {
			next(error);
		}
	};

	// the scene of a slide, for the AI agent to open it in Blender (no fileName: the slide has none)
	private getSlideScene = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const scope = scopeOfQuery(req.query.slide);
			if (!scope) throw new HttpException(req, res, 400, "The slide of the scene is missing: ?slide=<slide id>");
			let file: Awaited<ReturnType<typeof readSlideSceneFile>>;
			try {
				file = await readSlideSceneFile(req.digitalTwin, scope);
			} catch (error) {
				throw new HttpException(req, res, 400, error instanceof Error ? error.message : String(error));
			}
			res.status(200).json(file ? { fileName: file.fileName, data: file.data.toString("base64") } : {});
		} catch (error) {
			next(error);
		}
	};

	// the scene of a slide removed, when the scene of the conversation linked to it was left empty
	private deleteSlideScene = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const scope = scopeOfQuery(req.query.slide);
			if (!scope) throw new HttpException(req, res, 400, "The slide of the scene is missing: ?slide=<slide id>");
			const layout = (await getViewerLayout(req.group.id, req.digitalTwin.id))?.layout ?? null;
			const refused = sceneScopeProblem(layout, scope);
			if (refused) throw new HttpException(req, res, 400, refused);
			res.status(200).json({ removed: await removeSlideScene(req.digitalTwin, scope) });
		} catch (error) {
			next(error);
		}
	};

	// a FEM model that the pipeline removes from a slide (fem.RemoveFromSlide), with the same permission as to save it
	private deleteSlideFemModel = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const scope = scopeOfQuery(req.query.slide);
			if (!scope) throw new HttpException(req, res, 400, "The slide of the model is missing: ?slide=<slide id>");
			const fem = femOfQuery(req.query.fem);
			if (fem === null) throw new HttpException(req, res, 400, "Invalid FEM model name: letters, digits, _ and -, at most 40");
			const layout = (await getViewerLayout(req.group.id, req.digitalTwin.id))?.layout ?? null;
			// (only the pipelines' service account reaches here: it says when an Editor asked in the chat)
			const refused = pipelineModelProblem(layout, scope, req.query.byEditor === "1");
			if (refused) throw new HttpException(req, res, 403, refused);
			const removed = await removeFemModel(req.digitalTwin, scope, fem || DEFAULT_FEM_MODEL);
			res.status(200).json({ removed });
		} catch (error) {
			next(error);
		}
	};

	// the files of a slide's model, for the slide that duplicates it (body { from, to }); while the copy is not saved
	// in the group's layout, the next save removes them (removedModelSlides)
	private copySlide = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const from = slideOfQuery(req.body?.from);
			const to = slideOfQuery(req.body?.to);
			if (!from || !to || from === to) throw new HttpException(req, res, 400, "from and to must be two slide ids");
			const models = await getSlideModels(req.digitalTwin);
			if (Object.keys(models).some((scope) => slideOfScope(scope) === to)) {
				throw new HttpException(req, res, 400, `The slide ${to} already has files`);
			}
			// its model and those of the frames of its canvas
			const { copied } = await copySlideFiles(req.digitalTwin, from, to);
			// the FEM results of the copies, those of the scene and of each FEM model, are converted again
			for (const [scope, info] of Object.entries(models)) {
				if (slideOfScope(scope) !== from) continue;
				for (const femModel of femResultSources(info)) {
					await natsClient.jsPublish("femResults", "create", req.digitalTwin.id, {
						groupId: req.digitalTwin.groupId,
						digitalTwinId: req.digitalTwin.id,
						slideId: `${to}${scope.slice(from.length)}`,
						femModel,
					});
				}
			}
			res.status(200).json({ message: `${copied} files copied`, copied });
		} catch (error) {
			next(error);
		}
	};

	private getSlideCanvas = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const slideId = slideOfQuery(req.query.slide);
			if (!slideId) throw new HttpException(req, res, 400, "The slide of the canvas is missing: ?slide=<slide id>");
			await this.checkSeesSlide(req, res, slideId);
			const scene = await getSlideCanvas(req.digitalTwin, slideId);
			if (scene === null) throw new HttpException(req, res, 404, "The slide has no canvas");
			res.status(200).type("application/json").send(scene);
		} catch (error) {
			next(error);
		}
	};

	// body { scene }: the scene of Excalidraw (its elements, files and appState)
	private putSlideCanvas = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const slideId = slideOfQuery(req.query.slide);
			if (!slideId) throw new HttpException(req, res, 400, "The slide of the canvas is missing: ?slide=<slide id>");
			const scene = req.body?.scene;
			const problem = canvasSceneProblem(scene);
			if (problem) throw new HttpException(req, res, 400, problem);
			const json = JSON.stringify(scene);
			if (Buffer.byteLength(json) > CANVAS_MAX_BYTES) {
				throw new HttpException(req, res, 413, `The canvas has more than ${CANVAS_MAX_BYTES / 1024 / 1024} MB (its pictures)`);
			}
			await putSlideCanvas(req.digitalTwin, slideId, json);
			res.status(200).json({ message: "The canvas has been saved" });
		} catch (error) {
			next(error);
		}
	};

	private setFemSettings = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const max = Number(req.body?.maxNumResFemFiles);
			if (!Number.isInteger(max) || max < 1 || max > MAX_FEM_RESULT_FILES) {
				throw new HttpException(req, res, 400, `maxNumResFemFiles must be a whole number from 1 to ${MAX_FEM_RESULT_FILES}`);
			}
			await setMaxFemResultFiles(req.digitalTwin, max);
			res.status(200).json({ message: `The digital twin keeps its ${max} newest FEM result files` });
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groupIds = await groupIdsOfUser(req);
			const all = groupIds === null ? await getAllDigitalTwins() : await getDigitalTwinsByGroupsIdArray(groupIds);
			// (in an asset that a role by folders only sees, whoever asks is a Viewer)
			const levels = await levelsOfRequest(req);
			const digitalTwins = all.filter((twin) => levels?.twin.get(twin.id) !== "hidden");
			// (null: all of them, a platform administrator)
			const edited = await groupIdsOfUser(req, true);
			// (an administrator of an organization may be a member of its groups too, with a role that does not limit it)
			const [roles, orgs] = edited === null ? [null, []] : await Promise.all([groupRolesOfUser(req.user.id), getOrganizationsManagedByUserId(req.user.id)]);
			const administered = new Set(orgs.map((org) => org.id));
			res.status(200).send(
				digitalTwins.map((twin) =>
					(edited !== null && !edited.includes(twin.groupId)) || levels?.twin.get(twin.id) === "see"
						? twinForViewer(twin)
						: twinForRole(twin, "Editor", administered.has(twin.orgId) ? null : roles?.get(twin.groupId))
				)
			);
		} catch (error) {
			next(error);
		}
	};

	private getStateOfDigitalTwinsManagedByUser = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groupIds = await groupIdsOfUser(req);
			const digitalTwinsState = groupIds === null ? await getStateOfAllDigitalTwins() : await getStateOfDigitalTwinsByGroupsIdArray(groupIds);
			res.status(200).send(await seenByUser(req, "twin", digitalTwinsState, (twin) => twin.digitalTwinId));
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinsInOrg = async (
		req: IRequestWithOrganization,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const digitalTwins = await getDigitalTwinsByOrgId(req.organization.id);
			res.status(200).send(digitalTwins);
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinsInGroup = async (
		req: IRequestWithGroupRole,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const digitalTwins = seen(req.folderAccess, "twin", await getDigitalTwinsByGroupId(req.group.id), (twin) => twin.id);
			res.status(200).send(
				digitalTwins.map((twin) =>
					levelOf(req.folderAccess, "twin", twin.id) === "see" ? twinForViewer(twin) : twinForRole(twin, req.groupRole, req.memberRole)
				)
			);
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinMqttTopicsInGroup = async (
		req: IRequestWithGroupRole,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const digitalTwinsInGroup = seen(req.folderAccess, "twin", await getDigitalTwinsByGroupId(req.group.id), (twin) => twin.id);
			const digitalTwinIdsArray = digitalTwinsInGroup.map((digitalTwin) => digitalTwin.id);
			const digitalTwinTopicsInfo = await getDigitalTwinMqttTopicsInfoFromByDTIdsArray(digitalTwinIdsArray);
			const assetTopicsInfo = await getAssetTopicsInfoFromByDTIdsArray(digitalTwinIdsArray);
			const digitalTwinMqttTopicsInfo = [...digitalTwinTopicsInfo, ...assetTopicsInfo];
			const digitalTwinMqttTopics = generateDigitalTwinMqttTopics(digitalTwinMqttTopicsInfo);
			res.status(200).send(digitalTwinMqttTopics);
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinByProp = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { propName, propValue } = req.params;
			if (!this.isValidTopicPropName(propName)) throw new InvalidPropNameExeception(req, res, propName);
			const digitalTwin = await getDigitalTwinByProp(propName, propValue);
			if (!digitalTwin) throw new ItemNotFoundException(req, res, "The digital twin", propName, propValue);
			res.status(200).json(twinForRole(digitalTwin, req.groupRole, req.memberRole));
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinData = async (req: IRequestWithGroup & Pick<IRequestWithGroupRole, "memberRole">, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { digitalTwinId } = req.params;
			const digitalTwin = await getDigitalTwinByProp("id", digitalTwinId);
			if (!digitalTwin) throw new ItemNotFoundException(req, res, "The digital twin", "id", digitalTwinId);
			const digitalTwinData = await getDigitalTwinData(req.group, digitalTwin);
			if (req.memberRole) {
				const layout = (await getViewerLayout(req.group.id, digitalTwin.id))?.layout ?? null;
				digitalTwinData.slideModels = Object.fromEntries(
					Object.entries(digitalTwinData.slideModels).filter(([scope]) => seesSlide(layout, req.memberRole, scope))
				);
			}
			// the viewer opens a control room or the organization overview with their panels (any member reads it)
			const asset = await getAssetByPropName("id", digitalTwin.assetId);
			digitalTwinData.assetContext = asset?.context ?? "asset";
			res.status(200).send(digitalTwinData);
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinGltfFile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { digitalTwinId } = req.params;
			const digitalTwin = await getDigitalTwinByProp("id", digitalTwinId);
			if (!digitalTwin) throw new ItemNotFoundException(req, res, "The digital twin", "id", digitalTwinId);
			const digitalTwinGltfFile = await getDigitalTwinGltfFile(digitalTwin, scopeOfQuery(req.query.slide) ?? "");
			res.status(200).send(digitalTwinGltfFile);
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinGlbFile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { digitalTwinId } = req.params;
			const digitalTwin = await getDigitalTwinByProp("id", digitalTwinId);
			if (!digitalTwin) throw new ItemNotFoundException(req, res, "The digital twin", "id", digitalTwinId);
			const response = await getDigitalTwinGlbFile(digitalTwin, scopeOfQuery(req.query.slide) ?? "");
			if (!response) throw new HttpException(req, res, 500, "The glb file does not exist");
			res.set("content-type", "model/gltf-binary");
			const stream = response.Body as Readable;
			stream.pipe(res);
		} catch (error) {
			next(error);
		}
	};

	// Only an Admin gives a digital twin expensive resources: a pipeline on GPU, knowledge base documents (RAG)
	private checkExpensiveSettings = (
		req: IRequestWithGroupRole,
		res: Response,
		data: { pipelineRequiresGpu?: boolean; knowledgeDocuments?: string[] },
		existent: { pipelineRequiresGpu?: boolean; knowledgeDocuments?: string[] } | null
	): void => {
		if (req.groupRole === "Admin") return;
		const gpuBefore = existent?.pipelineRequiresGpu === true;
		if (data.pipelineRequiresGpu !== undefined && data.pipelineRequiresGpu === true && !gpuBefore) {
			throw new HttpException(req, res, 403, "Only an administrator of the group can run a pipeline on GPU.");
		}
		if (data.knowledgeDocuments !== undefined) {
			const before = [...(existent?.knowledgeDocuments ?? [])].sort().join("\n");
			const after = [...(data.knowledgeDocuments ?? [])].sort().join("\n");
			if (before !== after) {
				throw new HttpException(
					req,
					res,
					403,
					"Only an administrator of the group can choose the knowledge base documents of a digital twin."
				);
			}
		}
	};

	private deleteDigitalTwinById = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { digitalTwinId } = req.params;
			const digitalTwin = await getDigitalTwinByProp("id", digitalTwinId);
			if (!digitalTwin || digitalTwin.groupId !== req.group.id) {
				throw new ItemNotFoundException(req, res, "The digital twin", "id", digitalTwinId);
			}
			// an Editor: only without expensive resources; anyone: confirming the loss of its stored measurements
			await checkDeletion(
				req,
				res,
				"this digital twin",
				() => expensiveResourcesOfDigitalTwin(digitalTwinId),
				() => topicsOfDigitalTwin(digitalTwinId)
			);
			// its calculations queued and running stop: their results would have nowhere to go
			await cancelFemJobsOfDigitalTwin(digitalTwinId);
			await deleteDigitalTwinById(digitalTwin);
			const orgId = digitalTwin.orgId;
			const groupId = digitalTwin.groupId;
			const bucketFolder = `org_data/org_${orgId}/group_${groupId}/digitalTwin_${digitalTwinId}`;
			await removeFilesFromBucketFolder(bucketFolder);
			const message = { message: "Digital twin deleted successfully" };
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private updateDigitalTwinById = async (
		req: IRequestWithGroup & IRequestWithGroupRole,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const digitalTwinData = req.body;
			const group = req.group;
			const { digitalTwinId } = req.params;
			const existentDigitalTwin = await getDigitalTwinByProp("id", digitalTwinId);
			if (!existentDigitalTwin)
				throw new ItemNotFoundException(req, res, "The digital twin", "id", digitalTwinId);
			this.checkExpensiveSettings(req, res, digitalTwinData, existentDigitalTwin);
			const digitalTwinUpdated: IDigitalTwin & UpdateDigitalTwinDto = {
				...existentDigitalTwin,
				...digitalTwinData,
			};

			const isSensorsRefOk = await checkExistentSensorsRef(
				digitalTwinUpdated.assetId,
				digitalTwinUpdated.sensorsRef ?? []
			);
			if (!isSensorsRefOk) throw new HttpException(req, res, 500, "Some indicated sensor has not been defined");

			if (digitalTwinData.isGltfFileModified) {
				await verifyAndCorrectDigitalTwinReferences(group, digitalTwinUpdated);
			}
			await updateDigitalTwinById(digitalTwinId, digitalTwinUpdated);
			const message = { message: "Digital twin updated successfully" };
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private createDigitalTwin = async (
		req: IRequestWithAssetAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const digitalTwinData: CreateDigitalTwinDto = req.body;
			const asset = req.asset;
			const group = req.group;
			this.checkExpensiveSettings(req as IRequestWithGroupRole, res, digitalTwinData, null);

			const existDigitalTwin = await getDigitalTwinByProp("digital_twin_uid", digitalTwinData.digitalTwinUid);
			if (existDigitalTwin)
				throw new HttpException(
					req,
					res,
					400,
					`A digital twin with uid: ${digitalTwinData.digitalTwinUid} already exist`
				);

			// the digital twin of a control room comes with it (Create control room)
			if (asset.context && asset.context !== "asset") {
				throw new HttpException(req, res, 400, "This asset is a control room: its digital twin is made with Create control room");
			}
			// one digital twin per root asset: a subasset has none, its root's pipeline speaks for it
			const above = await parentOfAsset(asset.id);
			if (above) {
				throw new HttpException(req, res, 409, "This asset is a subasset: only its root asset has a digital twin");
			}
			if (await getDigitalTwinByProp("asset_id", asset.id)) {
				throw new HttpException(req, res, 409, "This asset has already a digital twin");
			}

			const isSensorsRefOk = await checkExistentSensorsRef(asset.id, digitalTwinData.sensorsRef);
			if (!isSensorsRefOk) throw new HttpException(req, res, 500, "Some indicated sensor has not been defined");

			const digitalTwin = await createDigitalTwin(group, asset, digitalTwinData);
			if (!digitalTwin)
				throw new HttpException(req, res, 400, "The digital twin could not be created");

			const response = {
				message: `A new digital twin has been created`,
				digitalTwinId: digitalTwin.id,
			};

			res.status(200).send(response);
		} catch (error) {
			next(error);
		}
	};

	private uploadDigitalTwinFile = async (
		req: IRequestWithDigitalTwinAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		const { fileName, folder } = req.params;
		const slideId = scopeOfQuery(req.query.slide) ?? "";
		const fem = femOfRequest(folder, femOfQuery(req.query.fem) ?? "");
		try {
			const message = {
				message: `The file ${fileName} has been successfully uploaded in the S3 bucket`,
			};
			if (folder === "femGltfFile" || (folder === "femResJson" && fem)) {
				// a new FEM model: at most MAX_FEM_MODELS in a slide (the file uploaded is removed again)
				const models = (await getSlideModels(req.digitalTwin))[slideId]?.femModels ?? [];
				if (models.length > MAX_FEM_MODELS) {
					await deleteBucketFile(`${folderKey(req.digitalTwin, folder, slideId, fem)}/${fileName}`);
					throw new HttpException(req, res, 400, `A slide can have at most ${MAX_FEM_MODELS} FEM models.`);
				}
			}
			if (folder === "femResJson") {
				await checkMaxNumberOfFemResFiles(req.digitalTwin, slideId, fem);
				const context = {
					groupId: req.digitalTwin.groupId,
					digitalTwinId: req.digitalTwin.id,
					slideId,
					femModel: fem,
				};
				await natsClient.jsPublish("femResults", "create", req.digitalTwin.id, context);
			} else if (folder === "gltfFile" || folder === "femGltfFile") {
				await checkNumberOfGltfFiles(req.digitalTwin, slideId, folder, fem);
			} else if (folder === "viewerImages") {
				// too big, or too many: the file uploaded is removed again
				const file = (req as unknown as { file?: { size?: number; key?: string } }).file;
				const keyBase = `org_data/org_${req.group.orgId}/group_${req.params.groupId}/digitalTwin_${req.params.digitalTwinId}`;
				const images = await getBucketFolderInfoFileList(`${keyBase}/viewerImages`);
				const tooBig = (file?.size ?? 0) > VIEWER_IMAGE_MAX_BYTES;
				if (tooBig || images.length > VIEWER_IMAGES_MAX_FILES) {
					await deleteBucketFile(`${keyBase}/viewerImages/${fileName}`);
					throw new HttpException(
						req,
						res,
						400,
						tooBig
							? `A viewer image must have at most ${VIEWER_IMAGE_MAX_BYTES / 1024 / 1024} MB.`
							: `A digital twin can have at most ${VIEWER_IMAGES_MAX_FILES} viewer images.`
					);
				}
			}
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private downloadDigitalTwinFile = async (
		req: IRequestWithDigitalTwinAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		const { folder, fileName } = req.params;
		const slideId = scopeOfQuery(req.query.slide);
		if (slideId === null) return next(new HttpException(req, res, 400, "Invalid slide"));
		const fem = femOfQuery(req.query.fem);
		if (fem === null) return next(new HttpException(req, res, 400, "Invalid FEM model"));
		const fileKey = `${folderKey(req.digitalTwin, folder, slideId, fem)}/${fileName}`;
		const bucketParams = {
			Bucket: process_env.S3_BUCKET_NAME,
			Key: fileKey,
		};

		try {
			const data = await s3Client.send(new GetObjectCommand(bucketParams));
			// the images of the viewer with their type (the browser shows them as images, SVG included)
			if (folder === "viewerImages") {
				res.setHeader("Content-Type", viewerImageContentType(fileName));
				res.setHeader("X-Content-Type-Options", "nosniff");
				res.setHeader("Content-Security-Policy", "script-src 'none'; sandbox");
			}
			const stream = data.Body as unknown as ReadStream;
			stream.pipe(res);
		} catch (error) {
			next(error);
		}
	};

	private getFemResultsAccess = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const scope = scopeOfQuery(req.query.slide);
			if (!scope) throw new HttpException(req, res, 400, "The slide of the FEM results is missing or invalid: ?slide=<slide id>");
			const fem = femOfQuery(req.query.fem);
			if (fem === null) throw new HttpException(req, res, 400, "Invalid FEM model");
			const access = await getFemResultsAccess(req.digitalTwin, scope, fem);
			// the URLs are passwords while they last
			res.setHeader("Cache-Control", "no-store");
			res.status(200).json(access);
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinFileInfoList = async (
		req: IRequestWithDigitalTwinAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		const { folder } = req.params;
		const slideId = scopeOfQuery(req.query.slide);
		if (slideId === null) return next(new HttpException(req, res, 400, "Invalid slide"));
		const fem = femOfQuery(req.query.fem);
		if (fem === null) return next(new HttpException(req, res, 400, "Invalid FEM model"));
		const folderPath = folderKey(req.digitalTwin, folder, slideId, fem);
		try {
			const fileInfoList = await getBucketFolderInfoFileList(folderPath);
			res.status(200).send(fileInfoList);
		} catch (error) {
			next(error);
		}
	};

	private deleteDigitalTwinFile = async (
		req: IRequestWithDigitalTwinAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		const { folder, fileName } = req.params;
		const slideId = scopeOfQuery(req.query.slide);
		if (slideId === null) return next(new HttpException(req, res, 400, "Invalid slide"));
		const fem = femOfQuery(req.query.fem);
		if (fem === null) return next(new HttpException(req, res, 400, "Invalid FEM model"));
		const fileKey = `${folderKey(req.digitalTwin, folder, slideId, fem)}/${fileName}`;
		try {
			await deleteBucketFile(fileKey);
			if (folder === "femResJson") {
				const context = {
					groupId: req.digitalTwin.groupId,
					digitalTwinId: req.digitalTwin.id,
					slideId,
					femModel: fem,
				};
				await natsClient.jsPublish("femResults", "delete", req.digitalTwin.id, context);
			}
			const message = {
				message: `The file ${fileName} has been successfully deleted from the S3 bucket`,
			};
			infoLogger(req, res, 200, message.message);
			res.status(200).send(message);
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinTopicsUserManaged = async (
		req: IRequestWithUser,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const groupIds = await groupIdsOfUser(req);
			const digitalTwinTopics = groupIds === null ? await getAllDTTopics() : await getDTTopicsByGroupsIdArray(groupIds);
			res.status(200).send(await seenByUser(req, "twin", digitalTwinTopics, (topic) => topic.digitalTwinId));
		} catch (error) {
			next(error);
		}
	};

	private getDigitalTwinTopicsByDTid = async (
		req: IRequestWithDigitalTwinAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		const { digitalTwinId } = req.params;
		try {
			const digitalTwin = await getDigitalTwinByProp("id", digitalTwinId);
			if (!digitalTwin) throw new ItemNotFoundException(req, res, "The digital twin", "id", digitalTwinId);
			const digitalTwinTopics = await getDTTopicsByDigitalTwinId(digitalTwin.id);
			res.status(200).send(digitalTwinTopics);
		} catch (error) {
			next(error);
		}
	};

	// the tabs of the pipeline, as they are now
	private getPipeline = async (req: IRequestOfPipeline, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).send({ tabs: tabsForRole(await getPipelineTabs(req.digitalTwin.id), req.memberRole) });
		} catch (error) {
			next(error);
		}
	};

	// (POST and PATCH) the tabs sent are saved and started, the others are kept
	private savePipeline = async (req: IRequestOfPipeline, res: Response, next: NextFunction): Promise<void> => {
		try {
			const user = (req as unknown as IRequestWithUser).user?.login ?? "";
			const tabs = await savePipeline(req.digitalTwin.id, req.body as PipelineDto, req.group.id, { user, role: req.memberRole });
			res.status(200).send({ message: "The pipeline has been saved", tabs: tabsForRole(tabs, req.memberRole) });
		} catch (error) {
			next(error);
		}
	};

	// { problem }: why the tabs could not be saved, or null. Nothing is saved
	private checkPipeline = async (req: IRequestOfPipeline, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).send({ problem: await checkPipeline(req.digitalTwin, req.body as PipelineDto, req.group.id, req.memberRole) });
		} catch (error) {
			next(error);
		}
	};

	private deletePipeline = async (
		req: IRequestWithAssetAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { digitalTwinId } = req.params;
			const digitalTwinIdNum = digitalTwinId;
			await deleteDigitalTwinPipeline(digitalTwinIdNum, req.group.id);

			const response = {
				message: `The pipeline has been deleted`,
			};
			res.status(200).send(response);
		} catch (error) {
			next(error);
		}
	};

	private setPipelineAction = async (
		req: IRequestOfPipeline,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const digitalTwin = req.digitalTwin;
			const pipelineActionData: CreatePipelineActionDto = req.body;
			const { action, reinitialize, tabs } = pipelineActionData;

			const allowed = req.memberRole ? tabsToRun(req.memberRole, await getPipelineTabs(digitalTwin.id), tabs) : tabs;
			if (typeof allowed === "string") throw new HttpException(req, res, 403, allowed);
			await applyPipelineAction(digitalTwin, action, reinitialize, req.group.id, allowed);
			const response = {
				message: `The action '${action}' has been executed for pipeline of digital twin with id ${digitalTwin.id}`,
			};

			res.status(200).send(response);
		} catch (error) {
			next(error);
		}
	};

	// The twin's own viewer settings (its lighting): everyone opening the twin starts from them
	private updateViewerSettings = async (
		req: IRequestWithDigitalTwinAndGroup,
		res: Response,
		next: NextFunction
	): Promise<void> => {
		try {
			const { viewerSettings } = req.body as UpdateViewerSettingsDto;
			if (Array.isArray(viewerSettings) || JSON.stringify(viewerSettings).length > 20000) {
				throw new HttpException(req, res, 400, "The viewer settings must be a JSON object of at most 20 kB");
			}
			await updateDigitalTwinViewerSettings(req.digitalTwin.id, viewerSettings);
			res.status(200).send({
				message: `The viewer settings of the digital twin ${req.digitalTwin.digitalTwinUid} have been saved`,
			});
		} catch (error) {
			next(error);
		}
	};

	private isValidTopicPropName = (propName: string) => {
		const validPropName = ["id", "digital_twin_uid"];
		return validPropName.indexOf(propName) !== -1;
	};
}

export default DigitalTwinController;