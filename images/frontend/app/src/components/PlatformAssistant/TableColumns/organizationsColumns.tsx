import { FC, useState, useEffect } from "react";
import { reloadTable } from "../../../state";
import { toast } from "react-toastify";
import EditIcon from "../Utils/EditIcon";
import DeleteIcon from "../Utils/DeleteIcon";
import DeleteModal from "../../Tools/DeleteModal";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { useAuthState, useAuthDispatch } from "../../../contexts/authContext";
import { ORGS_OPTIONS } from "../Utils/platformAssistantOptions";
import {
    setOrgIdToEdit,
    setOrgRowIndexToEdit,
    setOrgsOptionToShow,
    useOrgsDispatch,
} from "../../../contexts/orgsOptions";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import { AxiosResponse, AxiosError } from "axios";

export interface IOrganization {
    id: number;
    accountId: number;
    name: string;
    acronym: string;
    role: string;
    address: string;
    city: string;
    zipCode: string;
    state: string;
    country: string;
    buildingId: string;
    orgHash: string;
    natsAccessControl: string;
    llmEnabled: boolean;
    llmProviderUrl?: string;
    llmProviderType?: string;
    llmAllowedModels?: string[];
    llmProviderApiKey?: string;
    gpuUsageEnabled: boolean;
    ragEnabled?: boolean;
    telegramEnabled: boolean;
    changeTelegramSettings?: boolean;
    telegramBotToken?: string;
}

interface DeleteOrgModalProps {
    rowIndex: number;
    orgId: number;
    refreshOrgs: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

export const DeleteOrgModal: FC<DeleteOrgModalProps> = ({ rowIndex, orgId, refreshOrgs }) => {
    const [isOrgDeleted, setIsOrgDeleted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "DELETE ORGANIZATION";
    const question = "Are you sure to delete this organization?";
    const consequences =
        "All groups, assets, sensors, and sensor measurements belonging to this org are going to be lost.";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    };

    useEffect(() => {
        if (isOrgDeleted) {
            refreshOrgs();
            reloadTable("orgsManaged");
            reloadTable("orgUsers");
            reloadTable("orgsMembership");
            reloadTable("groups");
            reloadTable("groupsMembership");
            reloadTable("groupsManaged");

            reloadTable("orgsOfGroupsManaged");
            reloadTable("groupMembers");
            reloadTable("topics");
            reloadTable("digitalTwins");
        }
    }, [isOrgDeleted, refreshOrgs]);

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/organization/id/${orgId}`;
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(url, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsOrgDeleted(true);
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

interface EditOrgProps {
    rowIndex: number;
    orgId: number;
}

export const EditOrg: FC<EditOrgProps> = ({ rowIndex, orgId }) => {
    const orgsDispatch = useOrgsDispatch();

    const handleClick = () => {
        const orgIdToEdit = { orgIdToEdit: orgId };
        setOrgIdToEdit(orgsDispatch, orgIdToEdit);

        const orgRowIndexToEdit = { orgRowIndexToEdit: rowIndex };
        setOrgRowIndexToEdit(orgsDispatch, orgRowIndexToEdit);

        const orgsOptionToShow = { orgsOptionToShow: ORGS_OPTIONS.EDIT_ORG };
        setOrgsOptionToShow(orgsDispatch, orgsOptionToShow);
    };

    return (
        <span onClick={handleClick}>
            <EditIcon rowIndex={rowIndex} />
        </span>
    );
};
