import { GroupPlaces } from "../../components/PlatformAssistant/OrganizationAdminOptions/groupPlacesModel";

export interface GroupsDispatch {
	(arg0: { type: string; payload?: any; error?: any }): void;
}

export interface IGroupAdminData {
    firstName: string;
    surname: string;
    email: string;
}

export interface IGroupInputData {
	orgId?: Id;
	orgAcronym?: string;
    name: string;
    acronym: string;
    telegramInvitationLink: string;
    telegramChatId: string;
	// the places of its organization it has, when it is created (docs/lugares_y_espacios.md)
	groupPlaces?: GroupPlaces;
	natsAccessControl: string;
	llmEnabled: boolean;
	gpuUsageEnabled: boolean;
	ragEnabled?: boolean;
	// the wind around buildings (jobs cfd_wind of the FEM Runner nodes)
	cfdEnabled?: boolean;
	// images attached to the chat of the digital twins (needs the LLM)
	chatAttachmentsEnabled?: boolean;
	// IANA time zone of the group ("": not set, UTC)
	timezone?: string;
    groupAdminDataArray?: IGroupAdminData[];
}

export interface IGroupInputFormData {
	groupInputFormData: IGroupInputData;
}

export interface GroupsContextProps {
	groupsOptionToShow: string;
	groupIdToEdit: Id;
	groupRowIndexToEdit: number;
	groupInputFormData: IGroupInputData;
}

export interface GroupsActionPayload {
	groupsOptionToShow: string;
	groupIdToEdit: Id;
	groupRowIndexToEdit: number;
	groupInputFormData: IGroupInputData;	
}

export interface GroupsAction {
	type: string;
	payload: GroupsActionPayload;
	error: string;
}

export interface IGroupsOptionToShow {
	groupsOptionToShow: string;
}

export interface IGroupIdToEdit {
	groupIdToEdit: Id;
}

export interface IGroupRowToEdit {
	groupRowIndexToEdit: number;
}
