// The actions of the pipeline of a digital twin, its Action nodes (docs/pestanas_pipeline.md §6):
//
//   GET  /pipeline_action_run/:groupId/:digitalTwinId?limit=n
//       What was launched in the last 90 days, newest first: { runs: [...], retentionDays }.
//   POST /pipeline_action_run/:groupId/:digitalTwinId/:name   { values?, slide?, confirmed? }
//       Launches an action, as a button of a slide does: pipelines checks the role that the action asks for, and
//       answers { ok, runId, state } or whether it was skipped or queued because it is running.
import { newRouter } from "../../types/id";
import { NextFunction, Response } from "express";
import IController from "../../interfaces/controller.interface";
import digitalTwinAndGroupExist from "../../middleware/digitalTwinAndGroupExist.middleware";
import { groupViewerAuth } from "../../middleware/auth.middleware";
import IRequestWithDigitalTwinAndGroup from "../group/interfaces/requestWithDigitalTwinAndGroup.interface";
import HttpException from "../../exceptions/HttpException";
import { ACTION_LIST_MAX_ROWS, ACTION_RETENTION_DAYS, getActionRuns, launchAction } from "./pipelineActionDAL";

const ACTION_NAME = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const SCOPE = /^[A-Za-z0-9_:-]{1,120}$/;

class PipelineActionController implements IController {
	public path = "/pipeline_action_run";

	public router = newRouter();

	constructor() {
		this.router
			.get(`${this.path}/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupViewerAuth, this.getRuns)
			.post(`${this.path}/:groupId/:digitalTwinId/:name`, digitalTwinAndGroupExist, groupViewerAuth, this.launch);
	}

	private getRuns = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const asked = Number(req.query.limit);
			const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, ACTION_LIST_MAX_ROWS) : 100;
			const runs = await getActionRuns(req.group.id, req.digitalTwin.id, limit);
			res.status(200).send({ runs, retentionDays: ACTION_RETENTION_DAYS });
		} catch (error) {
			next(error);
		}
	};

	private launch = async (req: IRequestWithDigitalTwinAndGroup, res: Response, next: NextFunction): Promise<void> => {
		try {
			const name: string = req.params.name;
			const { values, slide, confirmed } = (req.body ?? {}) as Record<string, unknown>;
			if (!ACTION_NAME.test(name)) throw new HttpException(req, res, 400, "Invalid name of an action");
			if (values !== undefined && (values === null || typeof values !== "object" || Array.isArray(values))) {
				throw new HttpException(req, res, 400, "values must be an object with the parameters of the action");
			}
			if (slide !== undefined && (typeof slide !== "string" || !SCOPE.test(slide))) throw new HttpException(req, res, 400, "Invalid slide");
			const answer = await launchAction(req.digitalTwin.id, req.user.login, { name, values, slide, confirmed: confirmed === true });
			if (!answer) {
				throw new HttpException(req, res, 409, `The pipeline of the digital twin does not answer: it is stopped, or it has no action ${name}`);
			}
			res.status(answer.ok ? 200 : 400).send(answer.ok ? answer : { ...answer, message: answer.error });
		} catch (error) {
			next(error);
		}
	};
}

export default PipelineActionController;
