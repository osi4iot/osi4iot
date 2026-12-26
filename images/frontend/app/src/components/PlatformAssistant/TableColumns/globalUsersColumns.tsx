import { FC, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { axiosAuth, getDomainName, getProtocol } from '../../../tools/tools';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import EditIcon from '../Utils/EditIcon';
import DeleteIcon from '../Utils/DeleteIcon';
import DeleteModal from '../../Tools/DeleteModal';
import { useGlobalUsersDispatch } from '../../../contexts/globalUsersOptions';
import { GLOBAL_USERS_OPTIONS } from '../Utils/platformAssistantOptions';
import {
    setGlobalUserIdToEdit,
    setGlobalUserRowIndexToEdit,
    setGlobalUsersOptionToShow
} from '../../../contexts/globalUsersOptions';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { AxiosResponse, AxiosError } from 'axios';

export interface IGlobalUser {
    id: number;
    firstName: string;
    surname: string;
    login: string;
    email: string;
    roleInPlatform: string;
    lastSeenAtAge: string;

}

interface DeleteGlobalUserModalProps {
    rowIndex: number;
    globalUserId: number;
    refreshGlobalUsers: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

export const DeleteGlobalUserModal: FC<DeleteGlobalUserModalProps> = ({ rowIndex, globalUserId, refreshGlobalUsers }) => {
    const [isGlobalUserDeleted, setIsGlobalUserDeleted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "DELETE GLOBAL USER";
    const question = "Are you sure to delete this global user?";
    const consequences = "The user are going to be removed of the platform.";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    }

    useEffect(() => {
        if (isGlobalUserDeleted) {
            refreshGlobalUsers();
        }
    }, [isGlobalUserDeleted, refreshGlobalUsers]);

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/application/global_user/id/${globalUserId}`;
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(url, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsGlobalUserDeleted(true);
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

interface EditGlobalUsersProps {
    rowIndex: number;
    globalUserId: number;
}

export const EditGlobalUsers: FC<EditGlobalUsersProps> = ({ rowIndex, globalUserId }) => {
    const globalUsersDispatch = useGlobalUsersDispatch()

    const handleClick = () => {
        const globalUserIdToEdit = { globalUserIdToEdit: globalUserId };
        setGlobalUserIdToEdit(globalUsersDispatch, globalUserIdToEdit);

        const globalUserRowIndexToEdit = { globalUserRowIndexToEdit: rowIndex };
        setGlobalUserRowIndexToEdit(globalUsersDispatch, globalUserRowIndexToEdit);

        const globalUsersOptionToShow = { globalUsersOptionToShow: GLOBAL_USERS_OPTIONS.EDIT_GLOBAL_USER };
        setGlobalUsersOptionToShow(globalUsersDispatch, globalUsersOptionToShow);
    };


    return (
        <span onClick={handleClick}>
            <EditIcon rowIndex={rowIndex} />
        </span>
    )
}
