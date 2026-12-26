import { FC, useState, useEffect } from 'react';
import { toast } from 'react-toastify';
import { axiosAuth, getDomainName, getProtocol } from '../../../tools/tools';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import EditIcon from '../Utils/EditIcon';
import DeleteIcon from '../Utils/DeleteIcon';
import DeleteModal from '../../Tools/DeleteModal';
import { ORG_USERS_OPTIONS } from '../Utils/platformAssistantOptions';
import {
    setOrgUserOrgIdToEdit,
    setOrgUsersOptionToShow,
    setOrgUserUserIdToEdit,
    setOrgUserRowIndexToEdit,
    useOrgUsersDispatch
} from '../../../contexts/orgUsersOptions';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { AxiosResponse, AxiosError } from 'axios';

export interface IOrgUser {
    orgId: number;
    userId: number;
    firstName: string;
    surname: string;
    login: string;
    email: string;
    roleInOrg: string;
    lastSeenAtAge: string;
    edit: string;
    delete: string;
}

interface DeleteOrgUserModalProps {
    rowIndex: number;
    orgId: number;
    userId: number;
    refreshOrgUsers: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

export const DeleteOrgUserModal: FC<DeleteOrgUserModalProps> = ({ rowIndex, orgId, userId, refreshOrgUsers }) => {
    const [isOrgUserDeleted, setIsOrgUserDeleted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "REMOVE USER FROM ORG";
    const question = "Are you sure to delete this org user?";
    const consequences = "The user are going be removed of all groups beloging to the org.";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    }

    useEffect(() => {
        if (isOrgUserDeleted) {
            refreshOrgUsers();
        }
    }, [isOrgUserDeleted, refreshOrgUsers]);

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/organization/${orgId}/user/id/${userId}`;
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(url, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsOrgUserDeleted(true);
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

interface EditOrgUserProps {
    rowIndex: number;
    orgId: number;
    userId: number;
}

export const EditOrgUser: FC<EditOrgUserProps> = ({ rowIndex, orgId, userId }) => {
    const orgUsersDispatch = useOrgUsersDispatch()

    const handleClick = () => {
        const orgUserOrgIdToEdit = { orgUserOrgIdToEdit: orgId };
        setOrgUserOrgIdToEdit(orgUsersDispatch, orgUserOrgIdToEdit);

        const orgUserUserIdToEdit = { orgUserUserIdToEdit: userId };
        setOrgUserUserIdToEdit(orgUsersDispatch, orgUserUserIdToEdit);

        const orgUserRowIndexToEdit = { orgUserRowIndexToEdit: rowIndex };
        setOrgUserRowIndexToEdit(orgUsersDispatch, orgUserRowIndexToEdit);

        const orgUsersOptionToShow = { orgUsersOptionToShow: ORG_USERS_OPTIONS.EDIT_ORG_USER };
        setOrgUsersOptionToShow(orgUsersDispatch, orgUsersOptionToShow);
    };


    return (
        <span onClick={handleClick}>
            <EditIcon rowIndex={rowIndex} />
        </span>
    )
}
