// The runs of the FEM models of a digital twin (femModelRuns.ts, docs/modelos_fem.md, section 6):
//
//   POST /fem_model_run/:groupId/:femModelId
//       { version, parameters, slide, fem, maxSeconds } (or { repeat: the id of a run }, with its version and values) calculates a saved version without errors (an Editor). Without slide, its
//       results wait to be shown. Answers 201 with the job (../femJob), which follows the quotas and the turns of all.
//   GET /fem_model_runs/:groupId/:femModelId
//       The runs of a model, the last one first (a Viewer).
//   GET /fem_model_shown/:groupId/:digitalTwinId
//       [{ slide, fem, modelId, model, version, lastVersion, jobId }]: the results of runs that the slides show (a Viewer).
//   GET /fem_model_last_run/:groupId/:digitalTwinId?model=<its name>&version=
//       The job of the last calculation of a model that has its results (version 0: of whatever version), as GET /fem_job (a Viewer).
//   POST /fem_model_run_show/:groupId/:jobId
//       { slide, fem } puts the results of a run in a slide, without calculating again (an Editor).
//   PATCH /fem_model_run/:groupId/:jobId
//       { pinned }: the results of a pinned run are not removed when there are KEPT_RUNS later ones (an Editor).
//   DELETE /fem_model_run/:groupId/:jobId
//       Its results and the run (an Editor). 409 while it is being calculated.
import { NextFunction, Response } from "express";
import { type Id, newRouter } from "../../types/id";
import IController from "../../interfaces/controller.interface";
import HttpException from "../../exceptions/HttpException";
import groupExists from "../../middleware/groupExists.middleware";
import { femModelsAllowed, femModelsEditable, groupEditorAuth, groupViewerAuth } from "../../middleware/auth.middleware";
import type IRequestWithUserAndGroup from "../group/interfaces/requestWithUserAndGroup.interface";
import { getDigitalTwinByProp } from "../digitalTwin/digitalTwinDAL";
import { pipelineModelProblem } from "../digitalTwin/slideFemModel";
import { getFemJob, IFemJobRow } from "../femJob/femJobDAL";
import { saveToSlide } from "../femJob/femJobEvents";
import { FemJobRefused, submitFemJob } from "../femJob/femJobService";
import { getViewerLayout } from "../viewerLayout/viewerLayoutDAL";
import { femModelExists, IRequestWithFemModel, twinOf } from "./femModel.controller";
import { FEM_MODEL_NAME, getFemModel, getFemModelVersion } from "./femModelDAL";
import { readRun, readTarget } from "./femModelRequests";
import { jobOfVersion, lastRunOfModel, listRuns, pinRun, removeResults, RunRefused, shownRuns } from "./femModelRuns";

const JOB_ID = /^fj_[A-Za-z0-9]{8,60}$/;

class FemModelRunController implements IController {
	public path = "/fem_model_run";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.post(`${this.path}/:groupId/:femModelId`, groupExists, groupEditorAuth, femModelsEditable, femModelExists, this.calculate)
			.get(`${this.path}s/:groupId/:femModelId`, groupExists, groupViewerAuth, femModelsAllowed, femModelExists, this.list)
			.get("/fem_model_shown/:groupId/:digitalTwinId", groupExists, groupViewerAuth, this.shown)
			.get("/fem_model_last_run/:groupId/:digitalTwinId", groupExists, groupViewerAuth, this.last)
			.post(`${this.path}_show/:groupId/:jobId`, groupExists, groupEditorAuth, femModelsEditable, this.show)
			.patch(`${this.path}/:groupId/:jobId`, groupExists, groupEditorAuth, femModelsEditable, this.pin)
			.delete(`${this.path}/:groupId/:jobId`, groupExists, groupEditorAuth, femModelsEditable, this.remove);
	}

	// refuses a slide that has no place for the results
	private slideTakes = async (req: IRequestWithUserAndGroup, res: Response, digitalTwinId: Id, slide: string): Promise<void> => {
		const layout = (await getViewerLayout(req.group.id, digitalTwinId))?.layout ?? null;
		const refused = pipelineModelProblem(layout, slide, true);
		if (refused) throw new HttpException(req, res, 409, refused);
	};

	private runOf = async (req: IRequestWithUserAndGroup, res: Response): Promise<IFemJobRow> => {
		const job = JOB_ID.test(req.params.jobId) ? await getFemJob(req.group.id, req.params.jobId) : null;
		if (!job?.femModelId || job.kind === "prepare" || job.results === "hidden") throw new HttpException(req, res, 404, "The run was not found");
		return job;
	};

	private calculate = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { id, digitalTwinId, name } = req.femModel;
			const asked = readRun(req.body, name);
			if (typeof asked === "string") throw new HttpException(req, res, 400, asked);
			if (asked.repeat) {
				const before = JOB_ID.test(asked.repeat) ? await getFemJob(req.group.id, asked.repeat) : null;
				if (before?.femModelId !== id || before.kind === "prepare") throw new HttpException(req, res, 404, "The run was not found");
				asked.version = before.femModelVersion;
				asked.parameters = before.parameters;
			}
			const calculated = jobOfVersion(twinOf(req, digitalTwinId), { id, name }, await getFemModelVersion(id, asked.version), "viewer", asked.parameters);
			const digitalTwin = await getDigitalTwinByProp("id", digitalTwinId);
			if (!digitalTwin) throw new HttpException(req, res, 404, "The digital twin was not found");
			if (asked.slide) await this.slideTakes(req, res, digitalTwinId, asked.slide);
			const job = await submitFemJob(
				{
					...calculated,
					digitalTwinId,
					slide: asked.slide,
					fem: asked.slide ? asked.fem : "",
					maxSeconds: asked.maxSeconds,
					source: "frontend",
					nodeUid: "",
					nodeName: "",
					userName: req.user?.login ?? "",
					byEditor: true,
				},
				{
					orgId: req.group.orgId,
					groupId: req.group.id,
					groupUid: req.group.groupUid,
					assetId: digitalTwin.assetId ?? null,
					cfdEnabled: false,
				}
			);
			res.status(201).json(job);
		} catch (error) {
			next(error instanceof FemJobRefused || error instanceof RunRefused ? new HttpException(req, res, error.status, error.message) : error);
		}
	};

	private list = async (req: IRequestWithFemModel, res: Response, next: NextFunction): Promise<void> => {
		try {
			res.status(200).json(await listRuns(req.femModel.id));
		} catch (error) {
			next(error);
		}
	};

	private shown = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const digitalTwin = await getDigitalTwinByProp("id", req.params.digitalTwinId);
			if (!digitalTwin) throw new HttpException(req, res, 404, "The digital twin was not found");
			res.status(200).json(await shownRuns(digitalTwin));
		} catch (error) {
			next(error);
		}
	};

	private last = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const { model, version = "0" } = req.query;
			if (typeof model !== "string" || !FEM_MODEL_NAME.test(model)) throw new HttpException(req, res, 400, "model is the name of a FEM model");
			if (typeof version !== "string" || !/^\d{1,9}$/.test(version)) throw new HttpException(req, res, 400, "version must be a version of the FEM model, or 0: of whatever version");
			const job = await lastRunOfModel(req.params.digitalTwinId, model, Number(version));
			if (!job) throw new HttpException(req, res, 404, `There is no calculation of the FEM model ${model}${version === "0" ? "" : `, version ${version},`} with its results`);
			res.status(200).json(job);
		} catch (error) {
			next(error);
		}
	};

	private show = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const job = await this.runOf(req, res);
			const model = await getFemModel(job.femModelId);
			const asked = readTarget(req.body, model?.name ?? "fem");
			if (typeof asked === "string" || !asked.slide) {
				throw new HttpException(req, res, 400, typeof asked === "string" ? asked : "slide is the slide where the results are shown");
			}
			if (job.state !== "done" || job.results !== "kept") throw new HttpException(req, res, 409, "The run has no results");
			const problem = await saveToSlide({ ...job, slide: asked.slide, fem: asked.fem, byEditor: true });
			if (problem) throw new HttpException(req, res, 409, problem);
			res.status(200).json({ message: `The results are in the slide ${asked.slide}` });
		} catch (error) {
			next(error);
		}
	};

	private pin = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const job = await this.runOf(req, res);
			if (typeof req.body?.pinned !== "boolean") throw new HttpException(req, res, 400, "pinned must be true or false");
			if (job.results !== "kept") throw new HttpException(req, res, 409, "The run has no results");
			await pinRun(job.id, req.body.pinned);
			res.status(200).json({ message: "saved" });
		} catch (error) {
			next(error);
		}
	};

	private remove = async (req: IRequestWithUserAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const job = await this.runOf(req, res);
			if (job.state === "queued" || job.state === "running") throw new HttpException(req, res, 409, "Cancel the calculation first");
			await removeResults(job, "hidden");
			res.status(200).json({ message: "The run has been deleted" });
		} catch (error) {
			next(error);
		}
	};
}

export default FemModelRunController;
