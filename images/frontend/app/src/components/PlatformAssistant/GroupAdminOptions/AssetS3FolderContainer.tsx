import React, { FC, useCallback, useMemo, useState } from 'react'
import { Box, Clock, FolderArchive, HardDrive, Users } from "lucide-react";
import { useTable } from "../../../state";
import CardList, { CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS, optionFilter } from "../Utils/cardModel";
import { ASSET_S3_FOLDER_OPTIONS } from '../Utils/platformAssistantOptions';
import {
    setAssetS3FolderOptionToShow,
    useAssetS3FolderDispatch,
    useAssetS3FolderOptionToShow
} from '../../../contexts/assetS3FolderOptions';
import CreateAssetS3Folder from './CreateAssetS3Folder';
import EditAssetS3Folder from './EditAssetS3Folder';
import IAssetS3Folder, {
    DeleteAssetS3FolderModal,
    DownLoadZipFile,
    EditAssetS3Folder as EditFolderButton,
} from '../TableColumns/assetS3FolderColumns';

const SORTS: CardSort<IAssetS3Folder>[] = [
    { label: "By name", compare: (a, b) => byText<IAssetS3Folder>((f) => f.folderName)(a, b) || b.version - a.version },
    { label: "Largest first", compare: (a, b) => (b.parquetTotalBytes ?? 0) - (a.parquetTotalBytes ?? 0) },
];
const isCurrent = (f: IAssetS3Folder) => f.isCurrent !== "No" && f.isCurrent !== false;

interface AssetS3FolderContainerProps {
    assetS3Folders: IAssetS3Folder[];
    refreshAssetS3Folders: () => void;
}

const AssetS3FolderContainer: FC<AssetS3FolderContainerProps> = ({
    assetS3Folders,
    refreshAssetS3Folders
}) => {
    const assetS3FolderDispatch = useAssetS3FolderDispatch();
    const assetS3FolderOptionToShow = useAssetS3FolderOptionToShow();

    const showAssetS3FolderTableOption = () => {
        setAssetS3FolderOptionToShow(assetS3FolderDispatch, { assetS3FolderOptionToShow: ASSET_S3_FOLDER_OPTIONS.TABLE });
    }

    // the earlier versions of the folders
    const [showHistory, setShowHistory] = useState(false);
    const shown = useMemo(() => (showHistory ? assetS3Folders : assetS3Folders.filter(isCurrent)), [assetS3Folders, showHistory]);
    const groupsManaged = useTable("groupsManaged");
    const assets = useTable("assets");
    const groupNames = useMemo(() => new Map(groupsManaged.map((g) => [Number(g.id), g.name])), [groupsManaged]);
    const assetNames = useMemo(() => new Map(assets.map((a) => [Number(a.id), a.description])), [assets]);
    const filters = useMemo(
        () => optionFilter("Group", "All the groups", assetS3Folders, (f) => f.groupId, (f) => groupNames.get(Number(f.groupId)) ?? `Group ${f.groupId}`),
        [assetS3Folders, groupNames],
    );
    const card = useCallback(
        (f: IAssetS3Folder): CardView => {
            // the form looks for it among all of them, shown or not
            const index = assetS3Folders.indexOf(f);
            return {
                title: f.folderName,
                subtitle: `Version ${f.version}`,
                icon: <FolderArchive size={22} />,
                color: isCurrent(f) ? CARD_COLORS.amber : CARD_COLORS.grey,
                lines: [
                    { icon: <Box size={14} />, text: assetNames.get(Number(f.assetId)) },
                    { icon: <Users size={14} />, text: groupNames.get(Number(f.groupId)) },
                    { icon: <HardDrive size={14} />, text: `${f.parquetFileCount ?? 0} files · ${f.parquetTotalMBytes} MB` },
                    { icon: <Clock size={14} />, text: f.lastS3Storage !== "-" ? `Last stored ${f.lastS3Storage}` : "Nothing stored yet" },
                ],
                tags: isCurrent(f) ? [] : [{ label: "Earlier version", color: CARD_COLORS.grey }],
                // only the current one is changed, downloaded and deleted
                actions: isCurrent(f) && (
                    <>
                        <EditFolderButton assetS3FolderId={f.id as number} rowIndex={index} />
                        <DownLoadZipFile groupId={f.groupId} assetId={f.assetId} folderName={f.folderName} />
                        <DeleteAssetS3FolderModal
                            groupId={f.groupId}
                            assetId={f.assetId}
                            folderName={f.folderName}
                            rowIndex={index}
                            refreshAssetS3Folders={refreshAssetS3Folders}
                        />
                    </>
                ),
            };
        },
        [assetS3Folders, assetNames, groupNames, refreshAssetS3Folders],
    );

    return (
        <>
            {
                assetS3FolderOptionToShow === ASSET_S3_FOLDER_OPTIONS.CREATE_ASSET_S3_FOLDER &&
                <CreateAssetS3Folder
                    backToTable={showAssetS3FolderTableOption}
                    refreshAssetS3Folders={refreshAssetS3Folders}
                />
            }
            {
                assetS3FolderOptionToShow === ASSET_S3_FOLDER_OPTIONS.EDIT_ASSET_S3_FOLDER &&
                <EditAssetS3Folder
                    assetS3Folders={assetS3Folders}
                    backToTable={showAssetS3FolderTableOption}
                    refreshAssetS3Folders={refreshAssetS3Folders}
                />
            }
            {assetS3FolderOptionToShow === ASSET_S3_FOLDER_OPTIONS.TABLE &&
                <CardList
                    title="S3 storage"
                    items={shown}
                    keyOf={(f) => f.id ?? `${f.assetId}-${f.folderName}-${f.version}`}
                    card={card}
                    sorts={SORTS}
                    filters={filters}
                    itemName="S3 folder"
                    reload={refreshAssetS3Folders}
                    extraButtons={
                        <button type="button" aria-pressed={showHistory} onClick={() => setShowHistory((now) => !now)}>
                            {showHistory ? "Hide history" : "Show history"}
                        </button>
                    }
                    onCreate={() => setAssetS3FolderOptionToShow(assetS3FolderDispatch, { assetS3FolderOptionToShow: ASSET_S3_FOLDER_OPTIONS.CREATE_ASSET_S3_FOLDER })}
                />
            }
        </>
    )
}

export default AssetS3FolderContainer;