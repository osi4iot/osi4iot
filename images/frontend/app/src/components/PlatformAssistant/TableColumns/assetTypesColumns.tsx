import { FC, useState, useEffect } from 'react';
import { useTable } from '../../../state';
import { toast } from 'react-toastify';
import { axiosAuth, getDomainName, getProtocol } from '../../../tools/tools';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import EditIcon from '../Utils/EditIcon';
import DeleteIcon from '../Utils/DeleteIcon';
import DeleteModal from '../../Tools/DeleteModal';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { setAssetTypeIdToEdit, setAssetTypeRowIndexToEdit, setAssetTypesOptionToShow, useAssetTypesDispatch } from '../../../contexts/assetTypesOptions';
import { ASSET_TYPES_OPTIONS } from '../Utils/platformAssistantOptions';
import { AxiosResponse, AxiosError } from 'axios';

export interface IAssetType {
    id: number;
    // null: a template of the platform, of every organization (stage G3d)
    orgId: number | null;
    assetTypeUid: string;
    type: string;
    iconSvgFileName: string;
    iconSvgString: string;
    geolocationMode: string;
    markerSvgFileName: string;
    markerSvgString: string;
    isPredefined: boolean;
    isPredefinedString: string;
    assetStateFormat: string;
    // physical or conceptual: the nature of the assets made with this template (stage G3a)
    nature?: string;
    // the topics, sensors and devices its assets get (stage G3b; GroupAdminOptions/assetTemplateStructure.ts)
    structure?: unknown;
    // its digital twin's viewer data, summarized (stage G3c): null when it has none
    twinSummary?: unknown;
    isPlatform?: boolean;
}

// the templates an organization can use: its own and those of the platform (stage G3d)
export const isTemplateOfOrg = (template: { orgId?: number | null }, orgId: number | null | undefined): boolean =>
    template.orgId === null || template.orgId === undefined || Number(template.orgId) === Number(orgId);

interface DeleteAssetTypeModalProps {
    rowIndex: number;
    orgId: number | null;
    assetTypeId: number;
    refreshAssetTypes: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

export const DeleteAssetTypeModal: FC<DeleteAssetTypeModalProps> = ({ rowIndex, orgId: ownOrg, assetTypeId, refreshAssetTypes }) => {
    // a template of the platform (stage G3d) through any organization of the user
    const orgsManaged = useTable("orgsManaged") as { id: number }[];
    const orgId = ownOrg ?? orgsManaged[0]?.id;
    const [isAssetTypeDeleted, setIsAssetTypeDeleted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "DELETE ASSET TYPE";
    const question = "Are you sure to delete this asset template? The assets made with it keep what they copied.";
    const consequences = "Icon and marker svg data are going to be lost.";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    }

    useEffect(() => {
        if (isAssetTypeDeleted) {
            refreshAssetTypes();
        }
    }, [isAssetTypeDeleted, refreshAssetTypes]);

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/asset_type/${orgId}/id/${assetTypeId}`;
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(url, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsAssetTypeDeleted(true);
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

interface EditAssetTypeProps {
    rowIndex: number;
    assetTypeId: number;
}

export const EditAssetType: FC<EditAssetTypeProps> = ({ rowIndex, assetTypeId }) => {
    const assetTypesDispatch = useAssetTypesDispatch()

    const handleClick = () => {
        const assetTypeIdToEdit = { assetTypeIdToEdit: assetTypeId };
        setAssetTypeIdToEdit(assetTypesDispatch, assetTypeIdToEdit);


        const assetTypeRowIndexToEdit = { assetTypeRowIndexToEdit: rowIndex };
        setAssetTypeRowIndexToEdit(assetTypesDispatch, assetTypeRowIndexToEdit);

        const assetTypesOptionToShow = { assetTypesOptionToShow: ASSET_TYPES_OPTIONS.EDIT_ASSET_TYPE };
        setAssetTypesOptionToShow(assetTypesDispatch, assetTypesOptionToShow);
    };


    return (
        <span onClick={handleClick}>
            <EditIcon rowIndex={rowIndex} />
        </span>
    )
}
