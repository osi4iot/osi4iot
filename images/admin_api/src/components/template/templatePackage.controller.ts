import { ReadStream } from "fs";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { NextFunction, Response, Router } from "express";
import multer from "multer";
import multerS3 from "multer-s3";
import process_env from "../../config/api_config";
import s3Client from "../../config/s3Config";
import HttpException from "../../exceptions/HttpException";
import IController from "../../interfaces/controller.interface";
import { organizationAdminAuth } from "../../middleware/auth.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import infoLogger from "../../utils/logger/infoLogger";
import { getAssetTypeByTypeAndOrgId } from "../asset/assetDAL";
import { isControlRoomAssetType } from "../asset/controlRoom";
import IRequestWithOrganization from "../organization/interfaces/requestWithOrganization.interface";
import { exportPackage, finishImport, importPackage, TEMPLATE_MAX_FILE_BYTES, templateFilePath } from "./templatePackage";
import { getTemplateTwin, templateOrgOf, templateTwinKeyBase } from "./templateTwin";
import pool from "../../config/dbconfig";

// The .zip of an asset template, to take it to another platform (templatePackage.ts, stage G3c2): an organization
// administrator downloads its parts and uploads them in another organization or platform.

interface IRequestWithTemplate extends IRequestWithOrganization {
	// orgId null: a template of the platform, of every organization (stage G3d)
	template?: { id: number; assetTypeUid: string; orgId: number | null };
	templateFile?: string;
}

const isPlatformAdmin = (req: IRequestWithOrganization): boolean =>
	(req as unknown as { user?: { isPlatformAdmin?: boolean } }).user?.isPlatformAdmin === true;

// the template of the route, of the route's organization, and the file path of ?path=
const templateOfRoute = async (req: IRequestWithTemplate, res: Response, next: NextFunction): Promise<void> => {
	try {
		const id = Number(req.params.assetTypeId);
		const found = Number.isInteger(id) ? await getTemplateTwin(id) : null;
		const templateOrg = found ? templateOrgOf(found.orgId) : null;
		if (!found || (templateOrg !== null && templateOrg !== Number(req.params.orgId))) {
			throw new HttpException(req, res, 404, "The asset template does not exist in this organization");
		}
		// a template of the platform is read by every organization, and written only by a platform administrator
		if (templateOrg === null && req.method !== "GET" && !isPlatformAdmin(req)) {
			throw new HttpException(req, res, 403, "A template of the platform is changed only by a platform administrator");
		}
		req.template = { id, assetTypeUid: found.assetTypeUid, orgId: templateOrg };
		if (req.query.path !== undefined) {
			const path = templateFilePath(req.query.path);
			if (!path) throw new HttpException(req, res, 400, "The path of the file is not valid (slides/… or viewerImages/…)");
			req.templateFile = path;
		}
		next();
	} catch (error) {
		next(error);
	}
};

const templateNameInUse = async (type: string): Promise<boolean> =>
	(await pool.query(`SELECT 1 FROM platform.asset_type WHERE type = $1 LIMIT 1`, [type])).rowCount > 0;

const uploadTemplateFile = multer({
	limits: { fileSize: TEMPLATE_MAX_FILE_BYTES, files: 1 },
	storage: multerS3({
		s3: s3Client,
		bucket: process_env.S3_BUCKET_NAME,
		key: (req: IRequestWithTemplate, _file, cb) => {
			if (!req.template || !req.templateFile) return cb(new Error("The path of the file is missing: ?path=<path>"));
			cb(null, `${templateTwinKeyBase(req.template.orgId, req.template.assetTypeUid)}/${req.templateFile}`);
		},
	}),
});

class TemplatePackageController implements IController {
	public path = "/asset_type";
	public router = Router();

	constructor() {
		this.router
			.get(`${this.path}_package/:orgId/:assetTypeId`, organizationAdminAuth, organizationExists, templateOfRoute, this.getPackage)
			.get(`${this.path}_file/:orgId/:assetTypeId`, organizationAdminAuth, organizationExists, templateOfRoute, this.getFile)
			.post(`${this.path}_import/:orgId`, organizationAdminAuth, organizationExists, this.postImport)
			.post(
				`${this.path}_upload_file/:orgId/:assetTypeId`,
				organizationAdminAuth,
				organizationExists,
				templateOfRoute,
				uploadTemplateFile.single("file"),
				this.postUploaded
			)
			.post(`${this.path}_import_done/:orgId/:assetTypeId`, organizationAdminAuth, organizationExists, templateOfRoute, this.postImportDone);
	}

	private getPackage = async (req: IRequestWithTemplate, res: Response, next: NextFunction): Promise<void> => {
		try {
			const pkg = await exportPackage(Number(req.params.orgId), req.template.id);
			if (!pkg) throw new HttpException(req, res, 404, "The asset template does not exist in this organization");
			res.status(200).json(pkg);
		} catch (error) {
			next(error);
		}
	};

	private getFile = async (req: IRequestWithTemplate, res: Response, next: NextFunction): Promise<void> => {
		try {
			if (!req.templateFile) throw new HttpException(req, res, 400, "The path of the file is missing: ?path=<path>");
			const key = `${templateTwinKeyBase(req.template.orgId, req.template.assetTypeUid)}/${req.templateFile}`;
			const data = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: key }));
			res.setHeader("Content-Type", "application/octet-stream");
			res.setHeader("X-Content-Type-Options", "nosniff");
			(data.Body as unknown as ReadStream).pipe(res);
		} catch (error) {
			next(error);
		}
	};

	// body { package: <template.json>, type?: <its name here>, platform?: true (a template of every organization, by a
	// platform administrator) }
	private postImport = async (req: IRequestWithOrganization, res: Response, next: NextFunction): Promise<void> => {
		try {
			const body = (req.body ?? {}) as { package?: unknown; type?: unknown; platform?: unknown };
			const platform = body.platform === true;
			if (platform && !isPlatformAdmin(req)) {
				throw new HttpException(req, res, 403, "Only a platform administrator loads a template of the platform");
			}
			const pkg = body.package as { template?: { type?: unknown } } | undefined;
			const type = String(body.type ?? pkg?.template?.type ?? "").trim();
			if (!type || type.length > 40) throw new HttpException(req, res, 400, "The name of the template is required (40 characters at most)");
			if (isControlRoomAssetType(type)) throw new HttpException(req, res, 400, `"${type}" is the name of the control rooms' template`);
			const orgId = Number(req.params.orgId);
			if (await getAssetTypeByTypeAndOrgId(orgId, type)) {
				throw new HttpException(req, res, 409, `The organization already has an asset template "${type}"`);
			}
			// (a template of the platform: no organization may have one with its name)
			if (platform && (await templateNameInUse(type))) {
				throw new HttpException(req, res, 409, `An organization already has an asset template "${type}"`);
			}
			const result = await importPackage(orgId, body.package, type, platform);
			if ("problems" in result) throw new HttpException(req, res, 400, result.problems.join(". "));
			const made = result.sensorTemplatesMade.length ? ` Sensor templates made: ${result.sensorTemplatesMade.join(", ")}.` : "";
			const message = {
				message: `The asset template "${type}" has been loaded${platform ? " for every organization" : ""}.${made}`,
				id: result.template.id,
				files: result.files,
			};
			infoLogger(req, res, 200, message.message);
			res.status(200).json(message);
		} catch (error) {
			next(error);
		}
	};

	private postUploaded = (req: IRequestWithTemplate, res: Response): void => {
		res.status(200).json({ message: `${req.templateFile} uploaded` });
	};

	private postImportDone = async (req: IRequestWithTemplate, res: Response, next: NextFunction): Promise<void> => {
		try {
			const files = await finishImport(req.template.id);
			if (files === null) throw new HttpException(req, res, 400, "The template has no digital twin to complete");
			res.status(200).json({ message: `The digital twin of the template is complete (${files} files)`, files });
		} catch (error) {
			next(error);
		}
	};
}

export default TemplatePackageController;
