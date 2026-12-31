// The FEM models of a digital twin (docs/modelos_fem.md), its tab FEM Models:
//
//   GET /fem_models/:groupId/:digitalTwinId
//       Its models, each with its last version: state, summary and problems (a Viewer).
//   GET /fem_model/:groupId/:femModelId
//       One of them (a Viewer).
//   GET /fem_model_data/:groupId/:femModelId/:version
//       { version, urls: { data, view }, expiresAt }: presigned URLs of what the tab shows, gzip of JSON (a Viewer).
//   GET /fem_model_download/:groupId/:femModelId/:version
//       { urls: { mesh, data, source }, sourceName }: those of the model itself, whose keys are the ones of mesh and data
//       together (an Editor).
//   POST /fem_model/:groupId/:digitalTwinId
//       { name, title, sourceName } makes a model that waits for its file (an Editor). Answers 201 with it.
//   POST /fem_model_source/:groupId/:femModelId
//       Its file (multipart, field "file"): pipelines prepares it then (an Editor).
//   PATCH /fem_model/:groupId/:femModelId
//       { name, title } (an Editor).
//   POST /fem_model_copy/:groupId/:femModelId
//       { name, title }: a copy of its last version in the same digital twin (an Editor).
//   DELETE /fem_model/:groupId/:femModelId
//       (an Editor).
//   POST /fem_model_claim/:groupId/:femModelId/:version, POST /fem_model_prepared/:groupId/:femModelId/:version
//       Those of pipelines, with its service account: it takes a preparation (409: another replica has it) and gives what
//       came of it.
import { NextFunction, Response } from "express";
import multer from "multer";
import multerS3 from "multer-s3";
import { type Id, newRouter } from "../../types/id";
import IController from "../../interfaces/controller.interface";
import HttpException from "../../exceptions/HttpException";
import groupExists from "../../middleware/groupExists.middleware";
import { groupEditorAuth, groupViewerAuth } from "../../middleware/auth.middleware";
import IRequestWithUserAndGroup from "../group/interfaces/requestWithUserAndGroup.interface";
import process_env from "../../config/api_config";
import s3Client from "../../config/s3Config";
import natsClient from "../../config/natsConfig";
import { getDigitalTwinByProp } from "../digitalTwin/digitalTwinDAL";
import { copyPrefix, removePrefix } from "../digitalTwin/slideModels";
import {
	claimPreparation,
	copyVersion,
	deleteFemModel,
	getFemModel,
	getFemModelVersion,
	IFemModel,
	IFemModelVersion,
	insertFemModel,
	isNameTaken,
	listFemModels,
	lostPreparations,
	MAX_FEM_MODELS_OF_TWIN,
	MAX_SOURCE_BYTES,
	PREPARED_STATES,
	savePrepared,
	sourceUploaded,
	updateFemModel,
} from "./femModelDAL";
import { readNames, readPrepared, SOURCE_NAME } from "./femModelRequests";
import { femModelFolder, signFiles, sourceKey } from "./femModelStore";

interface IRequestWithFemModel extends IRequestWithUserAndGroup {
	femModel?: IFemModel;
}

const twinOf = (req: IRequestWithFemModel, digitalTwinId: Id) => ({ orgId: req.group.orgId, groupId: req.group.id, id: digitalTwinId });

const upload = multer({
	limits: { fileSize: MAX_SOURCE_BYTES, files: 1 },
	storage: multerS3({
		s3: s3Client,
		bucket: process_env.S3_BUCKET_NAME,
		key: (req: IRequestWithFemModel, _file, cb) => {
			const model = req.femModel;
			cb(null, sourceKey(twinOf(req, model.digitalTwinId), model.id, model.version.version, model.version.sourceName));
		},
	}),
}).single("file");

const versionOf = (req: IRequestWithFemModel, res: Response): number => {
	const text = req.params.version;
	if (!/^[1-9]\d{0,8}$/.test(text)) throw new HttpException(req, res, 400, "The version must be a whole number from 1");
	return Number(text);
};

class FemModelController implements IController {
	public path = "/fem_model";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(`${this.path}s/:groupId/:digitalTwinId`, groupExists, groupViewerAuth, this.list)
			.get(`${this.path}/:groupId/:femModelId`, groupExists, groupViewerAuth, this.modelExists, this.getOne)
			.get(`${this.path}_data/:groupId/:femModelId/:version`, groupExists, groupViewerAuth, this.modelExists, this.getData)
			.get(`${this.path}_download/:groupId/:femModelId/:version`, groupExists, groupEditorAuth, this.modelExists, this.getDownload)
			.post(`${this.path}/:groupId/:digitalTwinId`, groupExists, groupEditorAuth, this.create)
			.post(`${this.path}_source/:groupId/:femModelId`, groupExists, groupEditorAuth, this.modelExists, this.waitsForFile, this.receive, this.uploaded)
			.patch(`${this.path}/:groupId/:femModelId`, groupExists, groupEditorAuth, this.modelExists, this.update)
			.post(`${this.path}_copy/:groupId/:femModelId`, groupExists, groupEditorAuth, this.modelExists, this.copy)
			.delete(`${this.path}/:groupId/:femModelId`, groupExists, groupEditorAuth, this.modelExists, this.remove)
			.post(`${this.path}_claim/:groupId/:femModelId/:version`, groupExists, groupEditorAuth, this.fromPipelines, this.claim)
			.post(`${this.path}_prepared/:groupId/:femModelId/:version`, groupExists, groupEditorAuth, this.fromPipelines, this.prepared);
	}

	private modelExists = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			req.femModel = await getFemModel(req.params.femModelId);
			if (!req.femModel) throw new HttpException(req, res, 404, "The FEM model was not found");
			next();
		} catch (error) {
			next(error);
		}
	};

	private fromPipelines = (req: IRequestWithFemModel, res: Response, next: NextFunction): void => {
		if (req.user?.isPlatformAdmin === true) next();
		else next(new HttpException(req, res, 403, "Only the pipelines service prepares the FEM models"));
	};

	private announce = async (req: IRequestWithFemModel, femModelId: Id, version: number): Promise<void> => {
		await natsClient.jsPublish("femModel", "create", femModelId, { groupId: req.group.id, version });
	};

	private list = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			for (const { id, version } of await lostPreparations(req.params.digitalTwinId)) await this.announce(req, id, version);
			res.status(200).json(await listFemModels(req.params.digitalTwinId));
		} catch (error) {
			next(error);
		}
	};

	private getOne = (req: IRequestWithFemModel, res: Response): void => {
		res.status(200).json(req.femModel);
	};

	// a version that was prepared, and has files
	private preparedVersion = async (req: IRequestWithFemModel, res: Response): Promise<IFemModelVersion> => {
		const version = await getFemModelVersion(req.femModel.id, versionOf(req, res));
		if (!version) throw new HttpException(req, res, 404, "The version of the FEM model was not found");
		if (version.state !== "ready" && version.state !== "invalid") {
			throw new HttpException(req, res, 409, "This version of the FEM model has not been prepared");
		}
		return version;
	};

	private sign = async (req: IRequestWithFemModel, res: Response, keys: Record<string, string>) => {
		const signed = await signFiles(keys);
		if (!signed) throw new HttpException(req, res, 503, "Browsers do not reach the S3 store of the platform");
		// the URLs are passwords while they last
		res.setHeader("Cache-Control", "no-store");
		return signed;
	};

	private getData = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			const version = await this.preparedVersion(req, res);
			const folder = `${femModelFolder(twinOf(req, req.femModel.digitalTwinId), req.femModel.id)}/versions/${version.version}`;
			const signed = await this.sign(req, res, { data: `${folder}/data.json.gz`, view: `${folder}/view.json.gz` });
			res.status(200).json({ version, ...signed });
		} catch (error) {
			next(error);
		}
	};

	private getDownload = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { version, meshHash, sourceName } = await this.preparedVersion(req, res);
			const twin = twinOf(req, req.femModel.digitalTwinId);
			const folder = femModelFolder(twin, req.femModel.id);
			const signed = await this.sign(req, res, {
				mesh: `${folder}/mesh/${meshHash}/mesh.json.gz`,
				data: `${folder}/versions/${version}/data.json.gz`,
				source: sourceKey(twin, req.femModel.id, version, sourceName),
			});
			res.status(200).json({ sourceName, ...signed });
		} catch (error) {
			next(error);
		}
	};

	// makes the row of a model, with the answers of what may be wrong
	private insert = async (req: IRequestWithFemModel, res: Response, digitalTwinId: Id, sourceName: string): Promise<Id> => {
		const names = readNames(req.body);
		if (typeof names === "string") throw new HttpException(req, res, 400, names);
		try {
			const id = await insertFemModel(digitalTwinId, names.name, names.title, sourceName, req.user?.login ?? "");
			if (!id) throw new HttpException(req, res, 400, `A digital twin can have at most ${MAX_FEM_MODELS_OF_TWIN} FEM models`);
			return id;
		} catch (error) {
			if (isNameTaken(error)) throw new HttpException(req, res, 409, `The digital twin already has a FEM model ${names.name}`);
			throw error;
		}
	};

	private create = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			const twin = await getDigitalTwinByProp("id", req.params.digitalTwinId);
			if (!twin) throw new HttpException(req, res, 404, "The digital twin was not found");
			const sourceName: unknown = req.body?.sourceName;
			if (typeof sourceName !== "string" || !SOURCE_NAME.test(sourceName)) {
				throw new HttpException(req, res, 400, "sourceName must be the name of a .json or .zip file: letters, digits, _, - and .");
			}
			const id = await this.insert(req, res, req.params.digitalTwinId, sourceName);
			res.status(201).json(await getFemModel(id));
		} catch (error) {
			next(error);
		}
	};

	// (checked before the file is read: the one of a version already there is not written over)
	private waitsForFile = (req: IRequestWithFemModel, res: Response, next: NextFunction): void => {
		if (req.femModel.version.state === "uploading") next();
		else next(new HttpException(req, res, 409, "This FEM model already has its file"));
	};

	private receive = (req: IRequestWithFemModel, res: Response, next: NextFunction): void => {
		upload(req, res, (error: unknown) => {
			if ((error as { code?: string })?.code === "LIMIT_FILE_SIZE") {
				next(new HttpException(req, res, 413, `The file of a FEM model must have at most ${MAX_SOURCE_BYTES / 1024 / 1024} MB`));
			} else if (error) next(error);
			else next();
		});
	};

	private uploaded = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			if (!req.file) throw new HttpException(req, res, 400, "The file is missing: field file of a multipart form");
			const { id, version } = req.femModel;
			if (!(await sourceUploaded(id, version.version, req.file.size ?? 0))) {
				throw new HttpException(req, res, 409, "This FEM model already has its file");
			}
			await this.announce(req, id, version.version);
			res.status(200).json(await getFemModel(id));
		} catch (error) {
			next(error);
		}
	};

	private update = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			const names = readNames({ name: req.femModel.name, title: req.femModel.title, ...req.body });
			if (typeof names === "string") throw new HttpException(req, res, 400, names);
			await updateFemModel(req.femModel.id, names.name, names.title);
			res.status(200).json(await getFemModel(req.femModel.id));
		} catch (error) {
			next(isNameTaken(error) ? new HttpException(req, res, 409, "The digital twin already has a FEM model with this name") : error);
		}
	};

	private copy = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { id: from, digitalTwinId, version } = req.femModel;
			if (!PREPARED_STATES.includes(version.state)) throw new HttpException(req, res, 409, "The FEM model has not been prepared yet");
			const twin = twinOf(req, digitalTwinId);
			const id = await this.insert(req, res, digitalTwinId, version.sourceName);
			try {
				if (version.meshHash) {
					const mesh = `mesh/${version.meshHash}`;
					await copyPrefix(`${femModelFolder(twin, from)}/${mesh}`, `${femModelFolder(twin, id)}/${mesh}`);
				}
				await copyPrefix(`${femModelFolder(twin, from)}/versions/${version.version}`, `${femModelFolder(twin, id)}/versions/1`);
				await copyVersion(from, version.version, id);
			} catch (error) {
				await deleteFemModel(id);
				await removePrefix(femModelFolder(twin, id));
				throw error;
			}
			res.status(201).json(await getFemModel(id));
		} catch (error) {
			next(error);
		}
	};

	private remove = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { id, digitalTwinId, name } = req.femModel;
			await deleteFemModel(id);
			await removePrefix(femModelFolder(twinOf(req, digitalTwinId), id));
			res.status(200).json({ message: `The FEM model ${name} has been deleted` });
		} catch (error) {
			next(error);
		}
	};

	private claim = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			const version = versionOf(req, res);
			if (!(await claimPreparation(req.params.femModelId, version))) throw new HttpException(req, res, 409, "There is nothing to prepare");
			const model = await getFemModel(req.params.femModelId);
			if (!model) throw new HttpException(req, res, 404, "The FEM model was not found");
			const twin = twinOf(req, model.digitalTwinId);
			res.status(200).json({ folder: femModelFolder(twin, model.id), source: sourceKey(twin, model.id, version, model.version.sourceName) });
		} catch (error) {
			next(error);
		}
	};

	private prepared = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			const result = readPrepared(req.body);
			if (typeof result === "string") throw new HttpException(req, res, 400, result);
			if (!(await savePrepared(req.params.femModelId, versionOf(req, res), result))) {
				throw new HttpException(req, res, 409, "The FEM model was not being prepared");
			}
			res.status(200).json({ message: "saved" });
		} catch (error) {
			next(error);
		}
	};
}

export default FemModelController;
