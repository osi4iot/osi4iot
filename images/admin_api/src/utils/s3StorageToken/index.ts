import type { Id } from "../../types/id";
import jwt from 'jsonwebtoken';
import process_env from '../../config/api_config';
import { haveThisUserGroupAdminPermissions } from '../../components/group/groupDAL';
import { getUserByProp } from '../../components/user/userDAL';
import IGroup from '../../components/group/interfaces/Group.interface';

export const generateS3StorageToken = (
	userId: Id,
	groupId: Id,
	assetId: Id,
	s3FolderName: string,
	initDate: string,
	finalDate: string
) => {
	const payload = {
		userId,
		groupId,
		assetId,
		s3FolderName,
		initDate,
		finalDate,
	}
	const token = jwt.sign(payload, process_env.ACCESS_TOKEN_SECRET, { expiresIn: '300s' });
	return { token };
}

interface IS3StoragePayload extends jwt.JwtPayload {
	userId: Id;
	groupId: Id;
	assetId: Id;
	s3FolderName: string;
	initDate: string;
	finalDate: string;
}

export const isS3StorageTokenValid = async (
	group: IGroup,
	assetId: string,
	s3FolderName: string,
	initDate: string,
	finalDate: string,
	token: string
) => {
	if (token == null) return false;
	try {
		const decoded = jwt.verify(token, process_env.TOKEN_SECRET as string) as IS3StoragePayload;
		const user = await getUserByProp("id", decoded.userId);
		if (!user) return false;
		if (group.id !== decoded.groupId ||
			assetId !== decoded.assetId ||
			s3FolderName !== decoded.s3FolderName ||
			initDate !== decoded.initDate ||
			finalDate !== decoded.finalDate
		) return false;
		const orgId = group.orgId;
		const groupId = group.id;
		let isGroupAdmin = await haveThisUserGroupAdminPermissions(user.id, groupId, orgId);
		if (user.isPlatformAdmin) isGroupAdmin = true;
		if (!isGroupAdmin) return false;
		return true;
	} catch (err) {
		return false;
	}
}