import { NextFunction, Response } from "express";
import { getGroupByProp } from "../components/group/groupDAL";
import GroupNotFoundException from "../exceptions/GroupNotFoundException";
import IRequestWithAssetAndGroup from "../components/group/interfaces/requestWithAssetAndGroup.interface";
import AsssetNotFoundException from "../exceptions/AssetNotFoundException";
import { getAssetByPropName } from "../components/asset/assetDAL";

const isId = (value: string) => /^\d{1,15}$/.test(value);

export const assetAndGroupExist = async (
	request: IRequestWithAssetAndGroup,
	response: Response,
	next: NextFunction
): Promise<void> => {
	try {
		const { groupId, assetId } = request.params;
		const existingGroup = isId(groupId) ? await getGroupByProp("id", groupId) : undefined;
		if (!existingGroup) return next(new GroupNotFoundException(request, response, "id", groupId));
		const existingAssset = isId(assetId) ? await getAssetByPropName("id", assetId) : undefined;
		// one of another group is not found here: the role in the group must not reach it
		if (!existingAssset || Number(existingAssset.groupId) !== Number(existingGroup.id)) {
			return next(new AsssetNotFoundException(request, response, "id", assetId));
		}
		request.group = { ...existingGroup };
		request.asset = { ...existingAssset };
		next();
	} catch (error) {
		next(error);
	}
}

