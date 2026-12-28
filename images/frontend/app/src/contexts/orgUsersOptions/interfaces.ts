export interface OrgUsersDispatch {
	(arg0: { type: string; payload?: any; error?: any }): void;
}

export interface OrgUsersContextProps {
	orgUsersOptionToShow: string;
	orgUserOrgIdToEdit: Id;
	orgUserUserIdToEdit: Id;
	orgUserRowIndexToEdit: number;
}

export interface OrgUsersActionPayload {
	orgUsersOptionToShow: string;
	orgUserOrgIdToEdit: Id;
	orgUserUserIdToEdit: Id;
	orgUserRowIndexToEdit: number;
}

export interface OrgUsersAction {
	type: string;
	payload: OrgUsersActionPayload;
	error: string;
}

export interface IOrgUsersOptionToShow {
	orgUsersOptionToShow: string;
}

export interface IOrgUserOrgIdToEdit {
	orgUserOrgIdToEdit: Id;
}

export interface IOrgUserUserIdToEdit {
	orgUserUserIdToEdit: Id;
}

export interface IOrgUserRowIndexToEdit {
	orgUserRowIndexToEdit: number;
}




