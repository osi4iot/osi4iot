// The FEM jobs of fem_runner (docs/fem_runner.md):
//
//   POST /fem_job/:groupId
//       { kind: "viewer" | "solve", model, viewer, digitalTwinId, slide, fem, maxSeconds } submits a job (an Editor of the
//       group; the pipelines' service account adds source, nodeUid, nodeName, userName and byEditor). A flood is { kind: "flood",
//       flood, geo, digitalTwinId, slide, maxSeconds }: its results are two geo sets of the slide (geo.name and its _max);
//       a wind is { kind: "wind", wind, geo, … }: its result is the geo set geo.name of the slide; a wind around buildings
//       is { kind: "cfd_wind", cfd, geo, … } (docs/cfd_viento.md), calculated with OpenFOAM.
//       With femModel { name, version } in place of model, and parameters, it calculates a version (0: the last one
//       without errors) of a FEM model of the digital twin (../femModel). With keepModel, a name, its model is kept as a
//       FEM model of the digital twin that is only read there; a model with parameters may have parameters too.
//       Answers 201 with the job, which waits for its turn (docs/fem_runner.md, 6.3), or 429 (the quota of the month,
//       too many waiting), 403 (the slide does not take the models, or a cfd_wind in a group without cfdEnabled) or 503 (no fem_runner).
//   GET /fem_jobs/:groupId?digitalTwinId=&limit=
//       The latest jobs of the group, or of one of its digital twins, with the names of their asset and digital twin (a
//       Viewer): those queued or running are always among them.
//   GET /fem_job/:groupId/:jobId
//       One job: its state, progress, CPU and, when it ended, its files under femJobs/<jobId>/out/ (a Viewer).
//   GET /fem_job_log/:groupId/:jobId?after=
//       The log of the calculation, kept 30 days: its parts { id, attempt, from, lines } that came after the part "after"
//       (a Viewer).
//   POST /fem_job_cancel/:groupId/:jobId
//       Cancels a job queued or running (an Editor).
//   POST /fem_jobs_cancel/:groupId/:digitalTwinId
//       Cancels all the jobs queued or running of a digital twin (an Editor): before its viewer data are loaded again,
//       as when it is deleted. Answers { cancelled }.
//   GET /fem_runner_settings/:orgId
//       The limits of the organization (its administrator) with the CPU seconds of the month and its jobs running and
//       waiting.
//   PUT /fem_runner_settings/:orgId
//       { femMonthlyCpuSeconds, femMaxRunningOrg, femMaxRunningGroup, femPool } (the platform administrator).
//   GET /fem_runner_usage/:orgId?from=YYYY-MM-DD&to=YYYY-MM-DD
//       What the jobs that ended consumed, by day, group, asset, digital twin, user, kind, source and pool (its
//       administrator; the current month by default, at most 400 days).
import { IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { seenIds } from "../groupRole/folderAccess";
import { type Id, isId, newRouter } from "../../types/id";
import { NextFunction, Response } from "express";
import IController from "../../interfaces/controller.interface";
import HttpException from "../../exceptions/HttpException";
import groupExists from "../../middleware/groupExists.middleware";
import organizationExists from "../../middleware/organizationExists.middleware";
import {
	femModelsEditable,
	groupEditorAuth,
	groupViewerAuth,
	organizationAdminAuth,
	superAdminAuth,
} from "../../middleware/auth.middleware";
import IRequestWithUserAndGroup from "../group/interfaces/requestWithUserAndGroup.interface";
import IRequestWithOrganization from "../organization/interfaces/requestWithOrganization.interface";
import pool from "../../config/dbconfig";
import { getViewerLayout } from "../viewerLayout/viewerLayoutDAL";
import { pipelineModelProblem } from "../digitalTwin/slideFemModel";
import { geoSlideProblem } from "../digitalTwin/geoSets";
import {
	femRunnerSettingsProblem,
	getFemJob,
	getFemJobLog,
	getFemRunnerSettings,
	IFemRunnerSettings,
	listFemJobs,
	updateFemRunnerSettings,
} from "./femJobDAL";
import { cancelFemJob, FemJobRefused, isGeoJob, readFemJobRequest, submitFemJob } from "./femJobService";
import { cancelFemJobsOfDigitalTwin, finishFemJob } from "./femJobEvents";
import { jobOfSentModel } from "../femModel/femModelKept";
import { jobOfAskedModel, RunRefused } from "../femModel/femModelRuns";
import { getFemUsageSummary } from "./femJobUsage";
import { usageRange } from "../llmUsage/llmUsage.controller";

const JOB_ID = /^fj_[A-Za-z0-9]{8,60}$/;
const MAX_LISTED = 200;

const FEM_USAGE_MAX_DAYS = 400;

class FemJobController implements IController {
	public path = "/fem_job";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.post(`${this.path}/:groupId`, groupExists, groupEditorAuth, femModelsEditable, this.submit)
			.get(`${this.path}s/:groupId`, groupExists, groupViewerAuth, this.list)
			.get(`${this.path}/:groupId/:jobId`, groupExists, groupViewerAuth, this.getOne)
			.get(`${this.path}_log/:groupId/:jobId`, groupExists, groupViewerAuth, this.getLog)
			.post(`${this.path}_cancel/:groupId/:jobId`, groupExists, groupEditorAuth, femModelsEditable, this.cancel)
			.post(`${this.path}s_cancel/:groupId/:digitalTwinId`, groupExists, groupEditorAuth, femModelsEditable, this.cancelOfTwin)
			.get("/fem_runner_settings/:orgId", organizationAdminAuth, organizationExists, this.getSettings)
			.put("/fem_runner_settings/:orgId", superAdminAuth, organizationExists, this.putSettings)
			.get("/fem_runner_usage/:orgId", organizationAdminAuth, organizationExists, this.getUsage);
	}

	private submit = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const trusted = req.user?.isPlatformAdmin === true;
			const request = readFemJobRequest(req.body, trusted, req.user?.login ?? "");
			if (typeof request === "string") throw new HttpException(req, res, 400, request);
			let assetId: Id | null = null;
			if (request.digitalTwinId !== null) {
				const twin = await pool.query(
					`SELECT asset_id AS "assetId" FROM platform.digital_twin WHERE id = $1 AND group_id = $2`,
					[request.digitalTwinId, req.group.id]
				);
				if (!twin.rows[0]) throw new HttpException(req, res, 404, "The digital twin is not in this group");
				assetId = twin.rows[0].assetId === null ? null : twin.rows[0].assetId;
				if (request.slide) {
					const layout = (await getViewerLayout(req.group.id, request.digitalTwinId))?.layout ?? null;
					const refused = isGeoJob(request.kind)
						? geoSlideProblem(layout, request.slide)
						: pipelineModelProblem(layout, request.slide, request.byEditor);
					if (refused) throw new HttpException(req, res, 403, refused);
				}
			}
			try {
				if (request.askedModel) {
					const twin = { orgId: req.group.orgId, groupId: req.group.id, id: request.digitalTwinId };
					Object.assign(request, await jobOfAskedModel(twin, request.kind as "viewer" | "solve", request.askedModel));
				}
				if (request.model && (request.keepModel || request.givenParameters !== undefined)) {
					const twin = { orgId: req.group.orgId, groupId: req.group.id, id: request.digitalTwinId };
					Object.assign(request, await jobOfSentModel(twin, request.model, request.givenParameters, request.keepModel, request.userName || request.nodeName));
				}
				const job = await submitFemJob(request, {
					orgId: req.group.orgId,
					groupId: req.group.id,
					groupUid: req.group.groupUid,
					assetId,
					cfdEnabled: req.group.cfdEnabled === true,
				});
				res.status(201).json(job);
			} catch (error) {
				if (error instanceof FemJobRefused || error instanceof RunRefused) throw new HttpException(req, res, error.status, error.message);
				throw error;
			}
		} catch (error) {
			next(error);
		}
	};

	private list = async (req: IRequestWithGroupRole, res: Response, next: NextFunction): Promise<void> => {
		try {
			const asked = req.query.digitalTwinId;
			const twin = isId(asked) ? asked : null;
			if (asked !== undefined && twin === null)
				throw new HttpException(req, res, 400, "digitalTwinId must be the id of a digital twin");
			const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
			if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LISTED) {
				throw new HttpException(req, res, 400, `limit must be a whole number from 1 to ${MAX_LISTED}`);
			}
			res.status(200).json(await listFemJobs(req.group.id, twin, limit, seenIds(req.folderAccess, "twin")));
		} catch (error) {
			next(error);
		}
	};

	private jobOf = async (req: IRequestWithUserAndGroup, res: Response) => {
		const jobId = req.params.jobId;
		if (!JOB_ID.test(jobId)) throw new HttpException(req, res, 400, "Invalid job id");
		const job = await getFemJob(req.group.id, jobId);
		if (!job) throw new HttpException(req, res, 404, "The FEM job is not in this group");
		return job;
	};

	private getOne = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).json(await this.jobOf(req, res));
		} catch (error) {
			next(error);
		}
	};

	private getLog = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const after = req.query.after === undefined ? 0 : Number(req.query.after);
			if (!Number.isSafeInteger(after) || after < 0)
				throw new HttpException(req, res, 400, "after must be the id of a part of the log");
			const job = await this.jobOf(req, res);
			res.status(200).json(await getFemJobLog(job.id, after));
		} catch (error) {
			next(error);
		}
	};

	private cancel = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const job = await this.jobOf(req, res);
			if (job.state !== "queued" && job.state !== "running") {
				throw new HttpException(req, res, 409, `The FEM job already ended: ${job.state}`);
			}
			res.status(200).json(await cancelFemJob(job, finishFemJob));
		} catch (error) {
			next(error);
		}
	};

	private cancelOfTwin = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const digitalTwinId = req.params.digitalTwinId;
			const twin = await pool.query(`SELECT 1 FROM platform.digital_twin WHERE id = $1 AND group_id = $2`, [
				digitalTwinId,
				req.group.id,
			]);
			if (!twin.rows[0]) throw new HttpException(req, res, 404, "The digital twin is not in this group");
			res.status(200).json({ cancelled: await cancelFemJobsOfDigitalTwin(digitalTwinId) });
		} catch (error) {
			next(error);
		}
	};

	private getSettings = async (req: IRequestWithOrganization, res: Response, next: NextFunction): Promise<void> => {
		try {
			const orgId = req.organization.id;
			const settings = await getFemRunnerSettings(orgId);
			const usage = await pool.query(
				`SELECT COALESCE(SUM(cpu_seconds) FILTER (WHERE finished_at IS NULL OR
					finished_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')), 0) AS cpu,
				COUNT(*) FILTER (WHERE state IN ('queued', 'running') AND dispatch = 'sent') AS running,
				COUNT(*) FILTER (WHERE state = 'queued' AND dispatch <> 'sent') AS waiting
				FROM platform.fem_job WHERE org_id = $1`,
				[orgId]
			);
			res.status(200).json({
				...settings,
				monthCpuSeconds: Number(usage.rows[0].cpu),
				jobsRunning: Number(usage.rows[0].running),
				jobsWaiting: Number(usage.rows[0].waiting),
			});
		} catch (error) {
			next(error);
		}
	};

	private getUsage = async (req: IRequestWithOrganization, res: Response, next: NextFunction): Promise<void> => {
		try {
			const range = usageRange(req.query.from, req.query.to);
			if (!range || range.to.getTime() - range.from.getTime() > FEM_USAGE_MAX_DAYS * 24 * 3600 * 1000) {
				throw new HttpException(
					req,
					res,
					400,
					`from and to must be days (YYYY-MM-DD), from not after to, at most ${FEM_USAGE_MAX_DAYS} days apart`
				);
			}
			res.status(200).json(await getFemUsageSummary(req.organization.id, range.from, range.to));
		} catch (error) {
			next(error);
		}
	};

	private putSettings = async (req: IRequestWithOrganization, res: Response, next: NextFunction): Promise<void> => {
		try {
			const b = (req.body ?? {}) as Record<string, unknown>;
			const settings: Partial<IFemRunnerSettings> = {
				monthlyCpuSeconds: b.femMonthlyCpuSeconds as number | undefined,
				maxRunningOrg: b.femMaxRunningOrg as number | undefined,
				maxRunningGroup: b.femMaxRunningGroup as number | undefined,
				pool: b.femPool as string | undefined,
			};
			const problem = femRunnerSettingsProblem(settings);
			if (problem) throw new HttpException(req, res, 400, problem);
			await updateFemRunnerSettings(req.organization.id, settings);
			res.status(200).json({ message: "The limits of the FEM jobs of the organization have been updated" });
		} catch (error) {
			next(error);
		}
	};
}

export default FemJobController;
