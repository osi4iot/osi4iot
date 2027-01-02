// The layout of the Viewer page of a digital twin, the same for the whole group:
//
//   GET    /viewer_layout/:groupId/:digitalTwinId   { layout, updatedBy, updatedAt } or { layout: null }
//                                                   (null: the frontend builds the automatic layout)
//                                                   Who has a role of the group that sees some tags of slides receives
//                                                   those, or { layout: null, noSlides: true }. An Admin sees what a role
//                                                   sees with ?viewAs=<role id>
//   PUT    /viewer_layout/:groupId/:digitalTwinId   body { layout }: saves it (group administrators)
//   DELETE /viewer_layout/:groupId/:digitalTwinId   back to the automatic layout (group administrators)
//
// Saving (or going back to the automatic layout) removes the files of the 3D models of the slides it no longer has,
// or whose 3D Model panel it no longer has (slideModels.ts): the answer names them (removedSlideModels).
//
// The viewer itself (digital_twin_data) is opened by group administrators, so reading needs the same rights.
import { newRouter } from "../../types/id";
import { removeGeoOfSlides, removedGeoSlides } from "../digitalTwin/geoSets";
import { NextFunction, Response } from "express";
import IController from "../../interfaces/controller.interface";
import digitalTwinAndGroupExist from "../../middleware/digitalTwinAndGroupExist.middleware";
import { groupViewerAuth, groupEditorAuth, IRequestWithGroupRole } from "../../middleware/auth.middleware";
import { isId } from "../../types/id";
import { layoutForRole } from "../groupRole/groupRole";
import { getGroupRole } from "../groupRole/groupRoleDAL";
import IRequestWithDigitalTwinAndGroup from "../group/interfaces/requestWithDigitalTwinAndGroup.interface";
import HttpException from "../../exceptions/HttpException";
import { deleteViewerLayout, getViewerLayout, saveViewerLayout } from "./viewerLayoutDAL";
import { IViewerLayout } from "./viewerLayoutValidation";
import { femResultSources,
	getSlideModels, movedModels, moveModels, removedModelSlides, removeSlideFiles } from "../digitalTwin/slideModels";
import { getCanvasSlides, removedCanvasSlides, removeSlideCanvas } from "../digitalTwin/slideCanvas";
import { refreshTopicsMessageSchema, topicIdsOfDigitalTwin } from "../topic/messageSchema";
import { validateViewerLayout } from "./viewerLayoutValidation";
import natsClient from "../../config/natsConfig";

type Req = IRequestWithDigitalTwinAndGroup & Pick<IRequestWithGroupRole, "groupRole" | "memberRole"> & { user?: { login?: string; name?: string; email?: string } };

class ViewerLayoutController implements IController {
	public path = "/viewer_layout";

	public router = newRouter();

	constructor() {
		this.initializeRoutes();
	}

	private initializeRoutes(): void {
		this.router
			.get(`${this.path}/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupViewerAuth, this.getLayout)
			.put(`${this.path}/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.saveLayout)
			.delete(`${this.path}/:groupId/:digitalTwinId`, digitalTwinAndGroupExist, groupEditorAuth, this.deleteLayout);
	}

	// the twin must belong to the group of the URL
	private checkTwinOfGroup = (req: Req, res: Response): void => {
		if (req.digitalTwin.groupId !== req.group.id) {
			throw new HttpException(req, res, 404, "The digital twin does not belong to this group");
		}
	};

	// The files of the slides' 3D models that the layout no longer has (a slide removed, or its 3D Model panel;
	// slideModels.ts, removedModelSlides): removed once the layout is saved. The slides removed.
	private removeModelsOfLayout = async (req: Req, previous: IViewerLayout | null, next: IViewerLayout | null): Promise<string[]> => {
		const models = await getSlideModels(req.digitalTwin);
		const stored = Object.keys(models);
		// a 3D Model panel moved to another frame of its canvas takes its files (movedModels); the scope it left goes.
		// The FEM results it took (those of its scene and of each of its FEM models) are converted again there
		const moves = movedModels(previous, next);
		const filled = await moveModels(req.digitalTwin, moves, stored);
		for (const scope of filled) {
			const from = moves.find((m) => m.to === scope)?.from;
			for (const femModel of femResultSources(from ? models[from] : undefined)) {
				await natsClient.jsPublish("femResults", "create", req.digitalTwin.id, {
					groupId: req.digitalTwin.groupId,
					digitalTwinId: req.digitalTwin.id,
					slideId: scope,
					femModel,
				});
			}
		}
		const removed = removedModelSlides(previous, next, stored);
		await removeSlideFiles(req.digitalTwin, removed);
		// and the scenes of the canvases it no longer has (slideCanvas.ts)
		await removeSlideCanvas(req.digitalTwin, removedCanvasSlides(previous, next, await getCanvasSlides(req.digitalTwin)));
		// and the geo sets of the slides it no longer has (geoSets.ts)
		await removeGeoOfSlides(req.digitalTwin, removedGeoSlides(previous, next));
		return removed;
	};

	private getLayout = async (req: Req, res: Response, next: NextFunction): Promise<void> => {
		try {
			this.checkTwinOfGroup(req, res);
			const row = await getViewerLayout(req.group.id, req.digitalTwin.id);
			let role: Parameters<typeof layoutForRole>[1] = req.memberRole;
			if (req.query.viewAs !== undefined) {
				role = req.groupRole === "Admin" && isId(req.query.viewAs) ? await getGroupRole(req.group.id, req.query.viewAs) : null;
				if (!role) throw new HttpException(req, res, 404, "The role does not exist in this group, or you do not administer it");
			}
			const { layout, noSlides } = layoutForRole(row?.layout ?? null, role);
			if (noSlides) res.status(200).send({ layout: null, noSlides });
			else res.status(200).send(row ? { ...row, layout } : { layout: null });
		} catch (error) {
			next(error);
		}
	};

	private saveLayout = async (req: Req, res: Response, next: NextFunction): Promise<void> => {
		try {
			this.checkTwinOfGroup(req, res);
			const layout = validateViewerLayout(req.body?.layout);
			if (typeof layout === "string") throw new HttpException(req, res, 400, layout);
			const user: { login?: string; name?: string; email?: string } = req.user ?? {};
			const previous = (await getViewerLayout(req.group.id, req.digitalTwin.id))?.layout ?? null;
			const row = await saveViewerLayout(
				req.group.id,
				req.digitalTwin.id,
				layout,
				user.login || user.name || user.email || ""
			);
			const removedSlideModels = await this.removeModelsOfLayout(req, previous, layout);
			// the simulators of the slides may have their own formats: the schemas of sim2dtm and dtm2sim follow them
			await refreshTopicsMessageSchema(await topicIdsOfDigitalTwin(req.digitalTwin.id));
			res.status(200).send({
				...row,
				removedSlideModels,
				message: `The layout of the viewer of ${req.digitalTwin.digitalTwinUid} has been saved for the group`,
			});
		} catch (error) {
			next(error);
		}
	};

	private deleteLayout = async (req: Req, res: Response, next: NextFunction): Promise<void> => {
		try {
			this.checkTwinOfGroup(req, res);
			const previous = (await getViewerLayout(req.group.id, req.digitalTwin.id))?.layout ?? null;
			await deleteViewerLayout(req.group.id, req.digitalTwin.id);
			const removedSlideModels = await this.removeModelsOfLayout(req, previous, null);
			await refreshTopicsMessageSchema(await topicIdsOfDigitalTwin(req.digitalTwin.id));
			res.status(200).send({ layout: null, removedSlideModels, message: "The viewer is back to the automatic layout" });
		} catch (error) {
			next(error);
		}
	};
}

export default ViewerLayoutController;
