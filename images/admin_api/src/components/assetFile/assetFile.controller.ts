import { isId, newRouter } from "../../types/id";
import { ReadStream } from "fs";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { NextFunction, Response } from "express";
import multer from "multer";
import multerS3 from "multer-s3";
import process_env from "../../config/api_config";
import s3Client from "../../config/s3Config";
import HttpException from "../../exceptions/HttpException";
import ItemNotFoundException from "../../exceptions/ItemNotFoundException";
import IController from "../../interfaces/controller.interface";
import { groupEditorAuth, IRequestWithGroupRole, wholePipeline } from "../../middleware/auth.middleware";
import groupExists from "../../middleware/groupExists.middleware";
import infoLogger from "../../utils/logger/infoLogger";
import { getAssetByPropName } from "../asset/assetDAL";
import IAsset from "../asset/asset.interface";
import IDigitalTwin from "../digitalTwin/digitalTwin.interface";
import { twinKeyBase } from "../digitalTwin/slideModels";
import IRequestWithGroup from "../group/interfaces/requestWithGroup.interface";
import { ASSET_FILE_MAX_BYTES, checkedTwin, exportAsset, twinFilePath } from "./assetFile";
import { finishTwin, twinOfAsset } from "./assetTwin";

// The file of an asset (assetFile.ts): an editor of the group downloads a root asset as a .zip, and makes another with it
// in any group or platform (POST /asset/:groupId with `file`, then its files and asset_file_done).

interface IRequestWithTwin extends IRequestWithGroup, Pick<IRequestWithGroupRole, "memberRole"> {
	fileAsset?: IAsset;
	fileTwin?: IDigitalTwin;
	filePath?: string;
}

// the asset of the route, of the route's group and with a digital twin, and the path of ?path=
const twinOfRoute = async (req: IRequestWithTwin, res: Response, next: NextFunction): Promise<void> => {
	try {
		const id = req.params.assetId;
		const asset = isId(id) ? await getAssetByPropName("id", id) : null;
		if (!asset || asset.groupId !== req.group.id) {
			throw new ItemNotFoundException(req, res, "The asset", "id", req.params.assetId);
		}
		if ((asset.context ?? "asset") !== "asset") throw new HttpException(req, res, 400, "A control room has no file: it is made in its group");
		const twin = await twinOfAsset(id);
		if (!twin) throw new HttpException(req, res, 400, "The asset has no digital twin: a subasset goes in the file of its root asset");
		req.fileAsset = asset;
		req.fileTwin = twin;
		if (req.query.path !== undefined) {
			const path = twinFilePath(req.query.path);
			if (!path) throw new HttpException(req, res, 400, "The path of the file is not valid (slides/… or viewerImages/…)");
			req.filePath = path;
		}
		next();
	} catch (error) {
		next(error);
	}
};

const uploadTwinFile = multer({
	limits: { fileSize: ASSET_FILE_MAX_BYTES, files: 1 },
	storage: multerS3({
		s3: s3Client,
		bucket: process_env.S3_BUCKET_NAME,
		key: (req: IRequestWithTwin, _file, cb) => {
			if (!req.fileTwin || !req.filePath) return cb(new Error("The path of the file is missing: ?path=<path>"));
			cb(null, `${twinKeyBase(req.fileTwin)}/${req.filePath}`);
		},
	}),
});

class AssetFileController implements IController {
	public path = "/asset_file";
	public router = newRouter();

	constructor() {
		const route = "/:groupId/:assetId";
		this.router
			.get(`${this.path}${route}`, groupExists, groupEditorAuth, wholePipeline, twinOfRoute, this.getAssetFile)
			.get(`${this.path}_part${route}`, groupExists, groupEditorAuth, wholePipeline, twinOfRoute, this.getPart)
			.post(`${this.path}_part${route}`, groupExists, groupEditorAuth, wholePipeline, twinOfRoute, uploadTwinFile.single("file"), this.postPart)
			.post(`${this.path}_done${route}`, groupExists, groupEditorAuth, wholePipeline, twinOfRoute, this.postDone);
	}

	// asset.json: the asset without the files of its digital twin, which it lists
	private getAssetFile = async (req: IRequestWithTwin, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).json(await exportAsset(req.group.id, req.fileAsset, req.fileTwin));
		} catch (error) {
			next(error);
		}
	};

	private getPart = async (req: IRequestWithTwin, res: Response, next: NextFunction): Promise<void> => {
		try {
			if (!req.filePath) throw new HttpException(req, res, 400, "The path of the file is missing: ?path=<path>");
			const data = await s3Client.send(
				new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: `${twinKeyBase(req.fileTwin)}/${req.filePath}` })
			);
			res.setHeader("Content-Type", "application/octet-stream");
			res.setHeader("X-Content-Type-Options", "nosniff");
			(data.Body as unknown as ReadStream).on("error", next).pipe(res);
		} catch (error) {
			next(error);
		}
	};

	private postPart = (req: IRequestWithTwin, res: Response): void => {
		res.status(200).json({ message: `${req.filePath} uploaded` });
	};

	// the files are in their place: the FEM results are converted and the pipeline starts. body { twin: <that of asset.json> }
	private postDone = async (req: IRequestWithTwin, res: Response, next: NextFunction): Promise<void> => {
		try {
			const twin = checkedTwin((req.body as { twin?: unknown } | undefined)?.twin);
			if (typeof twin === "string") throw new HttpException(req, res, 400, twin);
			const { files, pipelineProblem } = await finishTwin(req.fileTwin, twin, req.memberRole);
			const message = { message: `The digital twin of ${req.fileAsset.description} is complete`, files, pipelineProblem };
			infoLogger(req, res, 200, message.message);
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};
}

export default AssetFileController;
