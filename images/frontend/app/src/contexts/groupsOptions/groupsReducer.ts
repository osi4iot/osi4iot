import { GroupsContextProps, GroupsAction } from "./interfaces";
import { browserTimeZone } from "../../tools/timeZones";
import { GROUPS_OPTIONS } from "../../components/PlatformAssistant/Utils/platformAssistantOptions";


export const initialState = {
    groupsOptionToShow: GROUPS_OPTIONS.TABLE,
    groupIdToEdit: 0,
    groupRowIndexToEdit: 0,
    groupInputFormData: {
        orgId: 1,
        orgAcronym: "",
        name: "",
        acronym: "",
        folderPermission: "Viewer",
        telegramInvitationLink: "",
        telegramChatId: "",
        groupPlaces: { mode: "all" as const, places: [] },
        mqttAccessControl: "Pub & Sub",
        llmEnabled: false,
        gpuUsageEnabled: false,
        timezone: browserTimeZone(),
        groupAdminDataArray: [
            {
                firstName: "",
                surname: "",
                email: "",
            }
        ]
    }
};

export const GroupsReducer = (initialState: GroupsContextProps, action: GroupsAction) => {
    switch (action.type) {
        case "GROUPS_OPTION_TO_SHOW":
            return {
                ...initialState,
                groupsOptionToShow: action.payload.groupsOptionToShow
            };

        case "GROUP_ID_TO_EDIT":
            return {
                ...initialState,
                groupIdToEdit: action.payload.groupIdToEdit
            };

        case "GROUP_ROW_INDEX_TO_EDIT":
            return {
                ...initialState,
                groupRowIndexToEdit: action.payload.groupRowIndexToEdit
            };

        case "GROUP_INPUT_DATA":
            return {
                ...initialState,
                groupInputFormData: action.payload.groupInputFormData
            };

        default:
            throw new Error(`Unhandled action type: ${action.type}`);
    }
};