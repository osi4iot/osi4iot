import { FC, useState, useEffect } from 'react';
import { toast } from 'react-toastify';
import { axiosAuth, getDomainName, getProtocol } from '../../../tools/tools';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import EditIcon from '../Utils/EditIcon';
import DeleteIcon from '../Utils/DeleteIcon';
import DeleteModal from '../../Tools/DeleteModal';
import { GROUP_MEMBERS_OPTIONS } from '../Utils/platformAssistantOptions';
import {
    useGroupMembersDispatch,
    setGroupMemberGroupIdToEdit,
    setGroupMemberUserIdToEdit,
    setGroupMemberRowIndexToEdit,
    setGroupMembersOptionToShow
} from '../../../contexts/groupMembersOptions';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { AxiosResponse, AxiosError } from 'axios';

export interface IGroupMember {
    groupId: number;
    userId: number;
    firstName: string;
    surname: string;
    login: string;
    email: string;
    roleInGroup: string;
}

interface DeleteGroupMemberModalProps {
    rowIndex: number;
    groupId: number;
    userId: number;
    refreshGroupMembers: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

export const DeleteGroupMemberModal: FC<DeleteGroupMemberModalProps> = ({ rowIndex, groupId, userId, refreshGroupMembers }) => {
    const [isGroupMemberDeleted, setIsGroupMemberDeleted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "DELETE GROUP MEMBER";
    const question = "Are you sure to delete this group member?";
    const consequences = "The member are going to be remove of the group but continues active in the org.";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    }

    useEffect(() => {
        if (isGroupMemberDeleted) {
            refreshGroupMembers();
        }
    }, [isGroupMemberDeleted, refreshGroupMembers])

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/group/${groupId}/member/id/${userId}`;
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(url, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsGroupMemberDeleted(true);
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
    const [showModal] = DeleteModal(title, question, consequences, action, isSubmitting, showLoader);

    return (
        <DeleteIcon action={showModal} rowIndex={rowIndex} />
    )
}

interface EditGroupMemberProps {
    rowIndex: number;
    groupId: number;
    userId: number;
}

export const EditGroupMember: FC<EditGroupMemberProps> = ({ rowIndex, groupId, userId }) => {
    const groupMembersDispatch = useGroupMembersDispatch()

    const handleClick = () => {
        const groupMemberGroupIdToEdit = { groupMemberGroupIdToEdit: groupId };
        setGroupMemberGroupIdToEdit(groupMembersDispatch, groupMemberGroupIdToEdit);

        const groupMemberUserIdToEdit = { groupMemberUserIdToEdit: userId };
        setGroupMemberUserIdToEdit(groupMembersDispatch, groupMemberUserIdToEdit);
        
        const groupMemberRowIndexToEdit = { groupMemberRowIndexToEdit: rowIndex };
        setGroupMemberRowIndexToEdit(groupMembersDispatch, groupMemberRowIndexToEdit );

        const groupMembersOptionToShow = { groupMembersOptionToShow: GROUP_MEMBERS_OPTIONS.EDIT_GROUP_MEMBER };
        setGroupMembersOptionToShow(groupMembersDispatch, groupMembersOptionToShow);
    };


    return (
        <span onClick={handleClick}>
            <EditIcon rowIndex={rowIndex} />
        </span>
    )
}
