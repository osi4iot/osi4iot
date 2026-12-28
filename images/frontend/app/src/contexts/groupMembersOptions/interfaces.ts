export interface GroupMembersDispatch {
	(arg0: { type: string; payload?: any; error?: any }): void;
}

export interface GroupMembersContextProps {
	groupMembersOptionToShow: string;
	groupMemberGroupIdToEdit: Id;
	groupMemberUserIdToEdit: Id;
	groupMemberRowIndexToEdit: number;
}

export interface GroupMembersActionPayload {
	groupMembersOptionToShow: string;
	groupMemberGroupIdToEdit: Id;
	groupMemberUserIdToEdit: Id;
	groupMemberRowIndexToEdit: number;
}

export interface GroupMembersAction {
	type: string;
	payload: GroupMembersActionPayload;
	error: string;
}


export interface IGroupMembersOptionToShow {
	groupMembersOptionToShow: string;
}

export interface IGroupMemberGroupIdToEdit {
	groupMemberGroupIdToEdit: Id;
}

export interface IGroupMemberUserIdToEdit {
	groupMemberUserIdToEdit: Id;
}

export interface IGroupMemberRowIndexToEdit {
	groupMemberRowIndexToEdit: number;
}




