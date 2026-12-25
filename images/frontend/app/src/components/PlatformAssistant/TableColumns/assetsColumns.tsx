import { findAssetType } from "../Geolocation/typeLookup";
import { FC, useState, useEffect } from 'react';
import { deleteConfirmingDataLoss } from "../../../tools/deleteConfirmingDataLoss";
import { reloadTable } from "../../../state";
import { Column } from '../Utils/platformTable';
import { toast } from 'react-toastify';
import { axiosAuth, getDomainName, getProtocol } from '../../../tools/tools';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import EditIcon from '../Utils/EditIcon';
import DeleteIcon from '../Utils/DeleteIcon';
import DeleteModal from '../../Tools/DeleteModal';
import { ASSETS_OPTIONS } from '../Utils/platformAssistantOptions';
import {
    setAssetIdToEdit,
    setAssetInputData,
    setAssetRowIndexToEdit,
    setAssetsOptionToShow,
    useAssetsDispatch
} from '../../../contexts/assetsOptions';

import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { IAssetInputData } from '../../../contexts/assetsOptions/interfaces';
import { IAssetType } from './assetTypesColumns';
import { IGroupManaged } from './groupsManagedColumns';
import { IOrgOfGroupsManaged } from './orgsOfGroupsManagedColumns';
import { AxiosResponse, AxiosError } from 'axios';


export interface IAsset {
    id: number;
    orgId: number;
    groupId: number;
    assetUid: string;
    // the template it was made with (null: it was deleted; the asset keeps its copy)
    assetTypeId: number | null;
    description: string;
    // copied from its template (stage G3a): the name, icon, marker and geolocation mode
    assetType: string;
    iconSvgString?: string;
    markerSvgString?: string;
    iconRadio: number;
    iconSizeFactor: number;
    latitude: number;
    longitude: number;
    geolocationMode: string;
    // the floor and the space it is in (docs/lugares_y_espacios.md; null: none)
    floorId?: number | null;
    spaceId?: number | null;
    // asset: a real one; group / organization: the virtual asset of a control room (ControlRoomButton)
    context?: "asset" | "group" | "organization";
    // the asset above it in the asset graph (null: a root asset; docs/grafo_assets.md)
    parentAssetId?: number | null;
    // physical: a thing in a place; conceptual: the frame of a content (a topic of a course), without position (§18)
    nature?: AssetNature;
}

export type AssetNature = "physical" | "conceptual";

export const NATURE_OPTIONS = [
    { label: "Physical (a thing in a place)", value: "physical" },
    { label: "Conceptual (the frame of a content, without position)", value: "conceptual" },
];

export const isConceptualAsset = (asset: { nature?: string } | null | undefined): boolean => asset?.nature === "conceptual";


interface IAssetColumn extends IAsset {
    edit: string;
    delete: string;
}

interface DeleteAssetModalProps {
    rowIndex: number;
    groupId: number;
    assetId: number;
    refreshAssets: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

const DeleteAssetModal: FC<DeleteAssetModalProps> = ({ rowIndex, groupId, assetId, refreshAssets }) => {
    const [isAssetDeleted, setIsAssetDeleted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "DELETE ASSET";
    const question = "Are you sure to delete this asset?";
    const consequences = "Sensors of this asset are going to be lost.";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    }

    useEffect(() => {
        if (isAssetDeleted) {
            refreshAssets();
            reloadTable("sensors");
            reloadTable("topics");
            reloadTable("dashboards");
            reloadTable("digitalTwins");
        }
    }, [isAssetDeleted, refreshAssets]);

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/asset/${groupId}/id/${assetId}`;
        const config = axiosAuth(accessToken);
        deleteConfirmingDataLoss(getAxiosInstance(refreshToken, authDispatch), url, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsAssetDeleted(true);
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

interface EditAssetProps {
    rowIndex: number;
    assetId: number;
    assetInputData: IAssetInputData;
}

const EditAsset: FC<EditAssetProps> = ({ rowIndex, assetId, assetInputData }) => {
    const assetsDispatch = useAssetsDispatch()

    const handleClick = () => {
        const assetIdToEdit = { assetIdToEdit: assetId };
        setAssetIdToEdit(assetsDispatch, assetIdToEdit);

        const assetInputFormData = { assetInputFormData: assetInputData }
        setAssetInputData(assetsDispatch, assetInputFormData);

        const assetRowIndexToEdit = { assetRowIndexToEdit: rowIndex };
        setAssetRowIndexToEdit(assetsDispatch, assetRowIndexToEdit);

        const assetsOptionToShow = { assetsOptionToShow: ASSETS_OPTIONS.EDIT_ASSET };
        setAssetsOptionToShow(assetsDispatch, assetsOptionToShow);
    };


    return (
        <span onClick={handleClick}>
            <EditIcon rowIndex={rowIndex} />
        </span>
    )
}


export const Create_ASSETS_COLUMNS = (
    orgsOfGroupManaged: IOrgOfGroupsManaged[],
    groupsManaged: IGroupManaged[],
    assetTypes: IAssetType[],
    refreshAssets: () => void
): Column<IAssetColumn>[] => {
    return [
        {
            Header: "Id",
            accessor: "id",
            filter: 'equals'
        },
        {
            Header: "OrgId",
            accessor: "orgId",
            filter: 'equals'
        },
        {
            Header: "GroupId",
            accessor: "groupId",
            filter: 'equals'
        },
        {
            Header: "AssetUid",
            accessor: "assetUid",
            filter: 'equals'
        },
        {
            Header: "Type",
            accessor: "assetType",
        },
        {
            Header: "Description",
            accessor: "description"
        },
        {
            Header: "Nature",
            accessor: "nature",
            Cell: (props: any) => (isConceptualAsset(props.row?.original) ? "Conceptual" : "Physical"),
        },
        {
            // the asset that holds it in the asset graph (Group admin → Asset graph); empty: a root asset
            Header: "Parent",
            accessor: "parentAssetId",
            Cell: (props: any) => {
                const parentId = props.row?.original?.parentAssetId;
                if (parentId == null) return "";
                const rows = (props.data ?? []) as IAsset[];
                const parent = rows.find((a) => a.id === parentId);
                return parent ? parent.description || parent.assetUid : `#${parentId}`;
            },
        },
        {
            Header: () => <div style={{ backgroundColor: '#202226' }}>Icon<br />radio</div>,
            accessor: "iconRadio",
            disableFilters: true,
            disableSortBy: true
        },
        {
            Header: () => <div style={{ backgroundColor: '#202226' }}>Icon size<br />factor</div>,
            accessor: "iconSizeFactor",
            disableFilters: true,
            disableSortBy: true
        },
        {
            Header: "Longitude",
            accessor: "longitude",
            disableFilters: true,
            disableSortBy: true
        },
        {
            Header: "Latitude",
            accessor: "latitude",
            disableFilters: true,
            disableSortBy: true
        },
        {
            Header: "",
            accessor: "edit",
            disableFilters: true,
            disableSortBy: true,
            Cell: (props: any) => {
                const rowIndex = parseInt(props.row.id, 10);
                const row = props.rows.filter((row: any) => row.index === rowIndex)[0];
                // by the row's data, not by the position of its cells (which moves when a column is added)
                const asset = (row?.original ?? {}) as IAsset;
                const assetId = asset.id;
                const orgId = asset.orgId;
                const assetType = asset.assetType;
                const orgAcronym = orgsOfGroupManaged.filter((org: any) => org.id === orgId)[0].acronym;
                const groupId = asset.groupId;
                const groupAcronym = groupsManaged.filter((group: any) => group.id === groupId)[0].acronym;
                const iconSvgString = findAssetType(assetTypes, asset).iconSvgString;
                const assetInputData = {
                    orgAcronym,
                    orgId,
                    groupAcronym,
                    groupId,
                    assetUid: asset.assetUid,
                    assetType,
                    description: asset.description,
                    iconRadio: asset.iconRadio,
                    iconSizeFactor: asset.iconSizeFactor,
                    longitude: asset.longitude,
                    latitude: asset.latitude,
                    iconSvgString,
                    nature: asset.nature ?? "physical",
                }
                return <EditAsset assetId={assetId} rowIndex={rowIndex} assetInputData={assetInputData} />
            }
        },
        {
            Header: "",
            accessor: "delete",
            disableFilters: true,
            disableSortBy: true,
            Cell: (props: { row: { id: string; }; rows: any[]; }) => {
                const rowIndex = parseInt(props.row.id, 10);
                const row = props.rows.filter(row => row.index === rowIndex)[0];
                const assetId = row?.original?.id;
                const groupId = row?.original?.groupId;
                return <DeleteAssetModal assetId={assetId} groupId={groupId} rowIndex={rowIndex} refreshAssets={refreshAssets} />
            }
        }
    ]
}
