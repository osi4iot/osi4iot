import { FC, useState, useEffect } from 'react';
import { ORGS_MANAGED_OPTIONS } from '../Utils/platformAssistantOptions';
import {
    useOrgsManagedDispatch,
    setOrgManagedIdToCreateOrgUsers,
    setOrgManagedRowIndex,
    setOrgsManagedOptionToShow
} from '../../../contexts/orgsManagedOptions';
import { toast } from 'react-toastify';
import { axiosAuth, getDomainName, getProtocol } from '../../../tools/tools';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import DeleteModalWithSelect from '../../Tools/DeleteModalWithSelect';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { AxiosResponse, AxiosError } from 'axios';
import { UserPlus, UserX } from "lucide-react";
import { CardButton } from "../Utils/cardActions";

interface AddOrgUsersProps {
    rowIndex: number;
    orgManagedId: number;
}


export const AddOrgUsers: FC<AddOrgUsersProps> = ({ rowIndex, orgManagedId }) => {
    const orgsManagedDispatch = useOrgsManagedDispatch()

    const handleClick = () => {
        const orgManagedIdToCreateOrgUsers = { orgManagedIdToCreateOrgUsers: orgManagedId };
        setOrgManagedIdToCreateOrgUsers(orgsManagedDispatch, orgManagedIdToCreateOrgUsers);

        const orgManagedRowIndex = { orgManagedRowIndex: rowIndex };
        setOrgManagedRowIndex(orgsManagedDispatch, orgManagedRowIndex);

        const orgsManagedOptionToShow = { orgsManagedOptionToShow: ORGS_MANAGED_OPTIONS.CREATE_ORG_USERS };
        setOrgsManagedOptionToShow(orgsManagedDispatch, orgsManagedOptionToShow);
    };

    return (
        <CardButton type="button" onClick={handleClick}>
            <UserPlus size={14} /> Add users
        </CardButton>
    )
}

interface RemoveAllOrgUsersModalProps {
    orgId: number;
    refreshOrgUsers: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

export const RemoveAllOrgUsersModal: FC<RemoveAllOrgUsersModalProps> = ({ orgId, refreshOrgUsers }) => {
    const [isGroupMembersRemoved, setIsGroupMembersRemoved] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "REMOVE ALL ORG USERS";
    const consequences = "Depending of the chosen option are going to be removed of the org: all non group admin users, all non org admin users or simply all users of the org.";
    const question = "Choose what users to remove of the org:";
    const options = [
        { value: 'allNotGroupsAdminUsers', label: 'All not group admin users' },
        { value: 'allNotOrgAdminUsers', label: 'All not org admin users' },
        { value: 'allUsers', label: 'All users' },
    ];
    const width = 380;
    const height = 390;
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    }

    useEffect(() => {
        if (isGroupMembersRemoved) {
            refreshOrgUsers();
        }
    }, [isGroupMembersRemoved, refreshOrgUsers]);

    const action = (hideModal: () => void, whoToRemove: string) => {
        const url = `${protocol}://${domainName}/admin_api/organization/${orgId}/users/${whoToRemove}`;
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

    const [showModal] =
        DeleteModalWithSelect(
            title,
            question,
            consequences,
            action,
            isSubmitting,
            showLoader,
            options,
            width,
            height
        );

    return (
        <CardButton type="button" $danger onClick={showModal}>
            <UserX size={14} /> Remove all users
        </CardButton>
    )
}

export interface IOrgManaged {
    id: number;
    name: string;
    acronym: string;
    role: string;
    city: string;
    country: string;
    buildingId: number | null;
    orgHash: string;
    natsAccessControl: string;
    llmEnabled: boolean;
    llmProviderUrl: string;
    gpuUsageEnabled: boolean;
    ragEnabled?: boolean;
}
