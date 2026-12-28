export interface OrgsManagedDispatch {
	(arg0: { type: string; payload?: any; error?: any }): void;
}

export interface OrgsManagedContextProps {
	orgsManagedOptionToShow: string;
	orgManagedIdToCreateOrgUsers: Id;
	orgManagedIdToRemoveAllOrgUsers: Id;
	orgManagedRowIndex: number;
}

export interface OrgsManagedActionPayload {
	orgsManagedOptionToShow: string;
	orgManagedIdToCreateOrgUsers: Id;
	orgManagedIdToRemoveAllOrgUsers: Id;
	orgManagedRowIndex: number;
}

export interface OrgsManagedAction {
	type: string;
	payload: OrgsManagedActionPayload;
	error: string;
}

export interface IOrgsManagedOptionToShow {
	orgsManagedOptionToShow: string;
}

export interface IOrgManagedIdToCreateOrgUsers {
	orgManagedIdToCreateOrgUsers: Id;
}

export interface IOrgManagedIdToRemoveAllOrgUsers {
	orgManagedIdToRemoveAllOrgUsers: Id;
}

export interface IOrgsManagedRowIndex {
	orgManagedRowIndex: number;
}




