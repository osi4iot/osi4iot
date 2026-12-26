import { FC, useState, useEffect } from "react";
import { reloadTable } from "../../../state";
import { toast } from "react-toastify";
import { FeatureCollection } from "geojson";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { useAuthState, useAuthDispatch } from "../../../contexts/authContext";
import EditIcon from "../Utils/EditIcon";
import DeleteIcon from "../Utils/DeleteIcon";
import DeleteModal from "../../Tools/DeleteModal";
import { GROUPS_OPTIONS } from "../Utils/platformAssistantOptions";
import {
    setGroupIdToEdit,
    setGroupRowIndexToEdit,
    setGroupsOptionToShow,
    setGroupInputData,
    useGroupsDispatch,
} from "../../../contexts/groupsOptions";
import { IGroupInputData } from "../../../contexts/groupsOptions/interfaces";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import { AxiosResponse, AxiosError } from "axios";

export interface IGroup {
    id: number;
    orgId: number;
    name: string;
    acronym: string;
    folderPermission: string;
    groupUid: string;
    telegramInvitationLink: string;
    telegramChatId: string;
    isOrgDefaultGroup: boolean;
    isAdminGroup: boolean;
    floorNumber: number;
    featureIndex: number;
    geoJsonData: FeatureCollection;
    outerBounds: number[][];
    natsAccessControl: string;
    llmEnabled: boolean;
    gpuUsageEnabled: boolean;
    ragEnabled?: boolean;
    chatAttachmentsEnabled?: boolean;
    timezone?: string;
}

interface DeleteGroupModalProps {
    rowIndex: number;
    orgId: number;
    groupId: number;
    refreshGroups: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

export const DeleteGroupModal: FC<DeleteGroupModalProps> = ({ rowIndex, orgId, groupId, refreshGroups }) => {
    const [isGroupDeleted, setIsGroupDeleted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "DELETE GROUP";
    const question = "Are you sure to delete this group?";
    const consequences =
        "All teams, folders, assets, sensors, and sensor measurements belonging to this group are going to be lost.";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    };

    useEffect(() => {
        if (isGroupDeleted) {
            refreshGroups();
            reloadTable("groupsManaged");
            reloadTable("groupsMembership");
            reloadTable("orgsOfGroupsManaged");
            reloadTable("groupMembers");
            reloadTable("topics");
            reloadTable("digitalTwins");
            reloadTable("assets");
            reloadTable("sensors");
        }
    }, [isGroupDeleted, refreshGroups]);

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/group/${orgId}/id/${groupId}`;
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(url, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsGroupDeleted(true);
                setIsSubmitting(false);
                const data = response.data;
                toast.success(data.message);
                hideModal();
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                setIsSubmitting(false);
                hideModal();
            });
    };

    const [showModal] = DeleteModal(title, question, consequences, action, isSubmitting, showLoader);

    return <DeleteIcon action={showModal} rowIndex={rowIndex} />;
};

interface EditGroupProps {
    rowIndex: number;
    groupId: number;
    groupInputData: IGroupInputData;
}

export const EditGroup: FC<EditGroupProps> = ({ rowIndex, groupId, groupInputData }) => {
    const groupsDispatch = useGroupsDispatch();

    const handleClick = () => {
        const groupIdToEdit = { groupIdToEdit: groupId };
        setGroupIdToEdit(groupsDispatch, groupIdToEdit);

        const groupRowIndexToEdit = { groupRowIndexToEdit: rowIndex };
        setGroupRowIndexToEdit(groupsDispatch, groupRowIndexToEdit);

        const groupInputFormData = { groupInputFormData: groupInputData };
        setGroupInputData(groupsDispatch, groupInputFormData);

        const groupsOptionToShow = { groupsOptionToShow: GROUPS_OPTIONS.EDIT_GROUP };
        setGroupsOptionToShow(groupsDispatch, groupsOptionToShow);
    };

    return (
        <span onClick={handleClick}>
            <EditIcon rowIndex={rowIndex} />
        </span>
    );
};

// what the form of a group starts with
export const groupInputDataOf = (group: IGroup): IGroupInputData => ({
    name: group.name,
    acronym: group.acronym,
    folderPermission: group.folderPermission,
    telegramInvitationLink: group.telegramInvitationLink,
    telegramChatId: group.telegramChatId,
    natsAccessControl: group.natsAccessControl || "Pub & Sub",
    llmEnabled: group.llmEnabled,
    gpuUsageEnabled: group.gpuUsageEnabled,
    ragEnabled: group.ragEnabled === true,
    chatAttachmentsEnabled: group.chatAttachmentsEnabled === true,
    timezone: group.timezone || "",
});
