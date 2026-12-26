import React, { FC, useCallback, useMemo } from 'react';
import { useTable } from "../../../state";
import { Box, Boxes, Landmark, Network } from "lucide-react";
import CardList, { CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS, newestFirst, optionFilter } from "../Utils/cardModel";
import { iconImage } from "../GroupAdminOptions/iconLibrary";
import { structureSummary, twinSummaryText } from "../GroupAdminOptions/assetTemplateStructure";
import { ASSET_TYPES_OPTIONS } from '../Utils/platformAssistantOptions';
import { DeleteAssetTypeModal, EditAssetType as EditTemplateButton, IAssetType } from '../TableColumns/assetTypesColumns';
import { setAssetTypesOptionToShow, useAssetTypesDispatch, useAssetTypesOptionToShow } from '../../../contexts/assetTypesOptions';
import CreateAssetType from './CreateAssetType';
import EditAssetType from './EditAssetType';
import { DownloadTemplateZip, LoadTemplateZip } from './AssetTemplateZip';

const SORTS: CardSort<IAssetType>[] = [{ label: "By name", compare: byText((t) => t.type) }, newestFirst()];
const searchText = (t: IAssetType) => [t.assetTypeUid];
// a template of the platform, of every organization (stage G3d)
const isOfPlatform = (t: IAssetType) => t.orgId === null || t.orgId === undefined;

interface AssetTypesContainerProps {
    assetTypes: IAssetType[];
    refreshAssetTypes: () => void;
}

const AssetTypesContainer: FC<AssetTypesContainerProps> = ({
    assetTypes,
    refreshAssetTypes
}) => {
    const assetTypesDispatch = useAssetTypesDispatch();
    const assetTypesOptionToShow = useAssetTypesOptionToShow();
    const orgsManagedTable = useTable("orgsManaged");

    const showAssetTypesTableOption = useCallback(() => {
        setAssetTypesOptionToShow(assetTypesDispatch, { assetTypesOptionToShow: ASSET_TYPES_OPTIONS.TABLE });
    }, [assetTypesDispatch]);

    const orgNames = useMemo(() => new Map(orgsManagedTable.map((o) => [Number(o.id), o.name])), [orgsManagedTable]);
    const orgOf = useCallback((t: IAssetType) => (isOfPlatform(t) ? "Every organization" : orgNames.get(Number(t.orgId))), [orgNames]);
    const filters = useMemo(
        () => [
            ...optionFilter("Organization", "All the organizations", assetTypes, (t) => (isOfPlatform(t) ? "platform" : t.orgId), (t) => orgOf(t) ?? `Organization ${t.orgId}`),
            ...optionFilter("Origin", "Predefined and own", assetTypes, (t) => (t.isPredefined ? "Predefined" : "Own")),
        ],
        [assetTypes, orgOf],
    );
    const card = useCallback(
        (t: IAssetType, index: number): CardView => ({
            title: t.type,
            icon: t.iconSvgString ? <img src={iconImage(t.iconSvgString)} alt="" /> : <Box size={22} />,
            color: CARD_COLORS.green,
            lines: [
                { icon: <Landmark size={14} />, text: orgOf(t) },
                { icon: <Network size={14} />, text: structureSummary(t) },
                { icon: <Boxes size={14} />, text: twinSummaryText(t) },
            ],
            tags: [
                ...(isOfPlatform(t) ? [{ label: "Platform", color: CARD_COLORS.blue, title: "Of every organization" }] : []),
                ...(t.isPredefined ? [{ label: "Predefined", color: CARD_COLORS.grey }] : []),
                ...(t.nature === "conceptual" ? [{ label: "Conceptual", color: CARD_COLORS.violet }] : []),
            ],
            actions: (
                <>
                    <EditTemplateButton assetTypeId={t.id} rowIndex={index} />
                    <DownloadTemplateZip assetTypeId={t.id} orgId={t.orgId} />
                    <DeleteAssetTypeModal assetTypeId={t.id} orgId={t.orgId} rowIndex={index} refreshAssetTypes={refreshAssetTypes} />
                </>
            ),
        }),
        [orgOf, refreshAssetTypes],
    );

    return (
        <>

            {assetTypesOptionToShow === ASSET_TYPES_OPTIONS.CREATE_ASSET_TYPE &&
                <CreateAssetType
                    orgsManagedTable={orgsManagedTable}
                    backToTable={showAssetTypesTableOption}
                    refreshAssetTypes={refreshAssetTypes}
                />
            }
            {assetTypesOptionToShow === ASSET_TYPES_OPTIONS.EDIT_ASSET_TYPE &&
                <EditAssetType
                    orgsManagedTable={orgsManagedTable}
                    assetTypes={assetTypes}
                    backToTable={showAssetTypesTableOption}
                    refreshAssetTypes={refreshAssetTypes}
                />
            }
            {assetTypesOptionToShow === ASSET_TYPES_OPTIONS.TABLE &&
                <CardList
                    title="Asset templates"
                    items={assetTypes}
                    keyOf={(t) => t.id}
                    card={card}
                    searchText={searchText}
                    sorts={SORTS}
                    filters={filters}
                    itemName="asset template"
                    reload={refreshAssetTypes}
                    extraButtons={<LoadTemplateZip reload={refreshAssetTypes} />}
                    onCreate={() =>
                        setAssetTypesOptionToShow(assetTypesDispatch, { assetTypesOptionToShow: ASSET_TYPES_OPTIONS.CREATE_ASSET_TYPE })
                    }
                />
            }
        </>
    )
}

export default AssetTypesContainer;
