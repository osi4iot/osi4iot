import type { Id } from "../../types/id";
export default interface IS3Folder {
	id?: Id;
	orgId: Id;
	groupId: Id;
	groupUid: string;
	assetId: Id;
	assetUid: string;
	folderName: string;
	lastS3Storage: string;
	parquetSchema: string;
	parquetFileCount: number;
	parquetTotalBytes: number;
	version: number;
	isCurrent: boolean;
	validFrom: string;
	validTo: string;
	created?: string;
	updated?: string;
}