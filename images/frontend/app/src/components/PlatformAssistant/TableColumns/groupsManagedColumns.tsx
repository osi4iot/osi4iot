import { FC, useState, useEffect } from 'react';
import { RefreshCcw, UserPlus, UserX } from "lucide-react";
import { CardButton } from "../Utils/cardActions";
import EditIcon from '../Utils/EditIcon';
import {
    setGroupManagedIdToCreateGroupMembers,
    setGroupManagedIdToEdit,
    setGroupManagedInputFormData,
    setGroupManagedRowIndex,
    setGroupsManagedOptionToShow,
    useGroupsManagedDispatch
} from '../../../contexts/groupsManagedOptions';
import { GROUPS_MANAGED_OPTIONS } from '../Utils/platformAssistantOptions';
import { toast } from 'react-toastify';
import { axiosAuth, getDomainName, getProtocol } from '../../../tools/tools';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import DeleteModal from '../../Tools/DeleteModal';
import ChangeModal from '../../Tools/ChangeModal';
import { IGroupManagedData } from '../../../contexts/groupsManagedOptions/interfaces';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { AxiosResponse, AxiosError } from 'axios';


interface AddGroupMembersProps {
    rowIndex: number;
    groupManagedId: number;
}

export const AddGroupMembers: FC<AddGroupMembersProps> = ({ rowIndex, groupManagedId }) => {
    const groupsManagedDispatch = useGroupsManagedDispatch()

    const handleClick = () => {
        const groupManagedIdToCreateGroupMembers = { groupManagedIdToCreateGroupMembers: groupManagedId };
        setGroupManagedIdToCreateGroupMembers(groupsManagedDispatch, groupManagedIdToCreateGroupMembers);

        const groupManagedRowIndex = { groupManagedRowIndex: rowIndex };
        setGroupManagedRowIndex(groupsManagedDispatch, groupManagedRowIndex);

        const groupsManagedOptionToShow = { groupsManagedOptionToShow: GROUPS_MANAGED_OPTIONS.CREATE_GROUP_MEMBERS };
        setGroupsManagedOptionToShow(groupsManagedDispatch, groupsManagedOptionToShow);
    };

    return (
        <CardButton type="button" onClick={handleClick}>
            <UserPlus size={14} /> Add members
        </CardButton>
    )
}

interface RemoveAllGroupMembersModalProps {
    groupId: number;
    refreshGroupMembers: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

export const RemoveAllGroupMembersModal: FC<RemoveAllGroupMembersModalProps> = ({ groupId, refreshGroupMembers }) => {
    const [isGroupMembersRemoved, setIsGroupMembersRemoved] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "REMOVE ALL GROUP MEMBERS";
    const question = "Are you sure to remove all members of this group?";
    const consequences = "All members with Viewer or Editor role are going to be remove of the group but continue active in the org.";
    const width = 380;
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    }

    useEffect(() => {
        if (isGroupMembersRemoved) {
            refreshGroupMembers();
        }
    }, [isGroupMembersRemoved, refreshGroupMembers]);

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/group/${groupId}/members`;
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(url, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsGroupMembersRemoved(true);
                setIsSubmitting(false);
                const data = response.data;
                toast.success(data.message);
                hideModal();
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                setIsSubmitting(false);
                hideModal();
            })
    }

    const [showModal] = DeleteModal(title, question, consequences, action, isSubmitting, showLoader, width);

    return (
        <CardButton type="button" $danger onClick={showModal}>
            <UserX size={14} /> Remove all members
        </CardButton>
    )
}


interface ChangeGroupHashModalProps {
    groupId: number;
    refreshGroupsManaged: () => void;
}

export const ChangeGroupHashModal: FC<ChangeGroupHashModalProps> = ({ groupId, refreshGroupsManaged }) => {
    const [isGroupHashChanged, setIsGroupHashChanged] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "CHANGE GROUP HASH";
    const question = "Are you sure to change the group hash?";
    const consequences = "The mqtt topics of this group must be change to reference to new the hash. Group hash used in dashboards are going to be updated automatically.";
    const width = 380;
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    }

    useEffect(() => {
        if (isGroupHashChanged) {
            refreshGroupsManaged();
        }
    }, [isGroupHashChanged, refreshGroupsManaged]);

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/group/${groupId}/change_uid`;
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .patch(url, null, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsGroupHashChanged(true);
                setIsSubmitting(false);
                const data = response.data;
                toast.success(data.message);
                hideModal();
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                setIsSubmitting(false);
                hideModal();
            })
    }

    const [showModal] = ChangeModal(title, question, consequences, action, isSubmitting, showLoader, width);

    return (
        <CardButton type="button" $danger onClick={showModal}>
            <RefreshCcw size={14} /> Change hash
        </CardButton>
    )
}

interface EditGroupManagedProps {
    rowIndex: number;
    groupId: number;
    groupManagedData: IGroupManagedData;
}

export const EditGroupManaged: FC<EditGroupManagedProps> = ({ rowIndex, groupId, groupManagedData}) => {
    const groupsManagedDispatch = useGroupsManagedDispatch();

    const handleClick = () => {
        const groupManagedIdToEdit = { groupManagedIdToEdit: groupId };
        setGroupManagedIdToEdit(groupsManagedDispatch, groupManagedIdToEdit);

        const groupManagedInputFormData = { groupManagedInputFormData: groupManagedData }
        setGroupManagedInputFormData(groupsManagedDispatch, groupManagedInputFormData);

        const groupManagedRowIndex = { groupManagedRowIndex: rowIndex };
        setGroupManagedRowIndex(groupsManagedDispatch, groupManagedRowIndex);

        const groupsManagedOptionToShow = { groupsManagedOptionToShow: GROUPS_MANAGED_OPTIONS.EDIT_GROUP_MANAGED };
        setGroupsManagedOptionToShow(groupsManagedDispatch, groupsManagedOptionToShow);
    };

    return (
        <span onClick={handleClick}>
            <EditIcon rowIndex={rowIndex} />
        </span>
    )
}

export interface IGroupManaged {
    id: number;
    name: string;
    acronym: string;
    orgId: number;
    folderPermission: string;
    groupUid: string;
    natsAccessControl: string;
    telegramInvitationLink: string;
    telegramChatId: string;
    isOrgDefaultGroup: boolean;
    floorNumber: number;
    featureIndex: number;
    outerBounds: number[][];
    sslCerts: string;
    llmEnabled: boolean;
    gpuUsageEnabled: boolean;
    ragEnabled?: boolean;
    // the user's role in the group (README, "Permissions"); the administrators of the org and platform: Admin
    roleInGroup?: "Admin" | "Editor" | "Viewer";
}
