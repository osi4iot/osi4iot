import { NextFunction, Response } from "express";
import { getGroupByProp } from "../components/group/groupDAL";
import GroupNotFoundException from "../exceptions/GroupNotFoundException";
import { getMLModelByProp } from "../components/ml_model/ml_modelDAL";
import MLModelNotFoundException from "../exceptions/MLModelNotFoundException";
import IRequestWithMLModelAndGroup from "../components/ml_model/requestWithMLModelAndGroup.interface";

const isId = (value: string) => /^\d{1,15}$/.test(value);

const mlModelAndGroupExist = async (
	request: IRequestWithMLModelAndGroup,
	response: Response,
	next: NextFunction
): Promise<void> => {
	try {
		const { groupId, mlModelId } = request.params;
		const existingGroup = isId(groupId) ? await getGroupByProp("id", groupId) : undefined;
		if (!existingGroup) return next(new GroupNotFoundException(request, response, "id", groupId));
		const existMlModel = isId(mlModelId) ? await getMLModelByProp("id", mlModelId) : undefined;
		// one of another group is not found here: the role in the group must not reach it
		if (!existMlModel || Number(existMlModel.groupId) !== Number(existingGroup.id)) {
			return next(new MLModelNotFoundException(request, response, "id", mlModelId));
		}
		request.group = { ...existingGroup };
		request.mlModel = { ...existMlModel };
		next();
	} catch (error) {
		next(error);
	}
}

export default mlModelAndGroupExist;
