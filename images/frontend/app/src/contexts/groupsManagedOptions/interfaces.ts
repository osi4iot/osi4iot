export interface GroupsManagedDispatch {
	(arg0: { type: string; payload?: any; error?: any }): void;
}

export interface IGroupManagedData {
    groupId: Id;
    name: string;
    acronym: string;
	orgId: Id;
    telegramInvitationLink: string;
    telegramChatId: string;
}

export interface GroupsManagedContextProps {
	groupsManagedOptionToShow: string;
	groupManagedIdToCreateGroupMembers: Id;
	groupManagedIdToRemoveAllGroupMembers: Id;
	groupManagedRowIndex: number;
	groupManagedIdToEdit: Id;
	groupManagedBuildingId: Id;
	groupManagedInputFormData: IGroupManagedData;
}

export interface GroupsManagedActionPayload {
	groupsManagedOptionToShow: string;
	groupManagedIdToCreateGroupMembers: Id;
	groupManagedIdToRemoveAllGroupMembers: Id;
	groupManagedRowIndex: number;
	groupManagedIdToEdit: Id;
	groupManagedBuildingId: Id;
	groupManagedInputFormData: IGroupManagedData;
}

export interface GroupsManagedAction {
	type: string;
	payload: GroupsManagedActionPayload;
	error: string;
}

export interface IGroupsManagedOptionToShow {
	groupsManagedOptionToShow: string;
}

export interface IGroupManagedIdToCreateGroupMembers {
	groupManagedIdToCreateGroupMembers: Id;
}

export interface IGroupManagedIdToRemoveAllGroupMembers{
	groupManagedIdToRemoveAllGroupMembers: Id;
}

export interface IGroupManagedRowIndex {
	groupManagedRowIndex: number;
}

export interface IGroupsManagedIdToEdit {
	groupManagedIdToEdit: Id;
}

export interface IGroupsManagedBuildingId {
	groupManagedBuildingId: Id;
}

export interface IGroupsManagedInputFormData {
	groupManagedInputFormData: IGroupManagedData;
}

