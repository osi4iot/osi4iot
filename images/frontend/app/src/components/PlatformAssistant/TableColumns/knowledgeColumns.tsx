import { FC, useState, useEffect } from "react";
import { toast } from "react-toastify";
import styled from "styled-components";
import { AxiosResponse, AxiosError } from "axios";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { useAuthState, useAuthDispatch } from "../../../contexts/authContext";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import DeleteIcon from "../Utils/DeleteIcon";
import { DownloadButton } from "../Utils/cardActions";
import DeleteModal from "../../Tools/DeleteModal";

// A document of a group's knowledge base, as admin_api's
// group_knowledge_file_list returns it.
export interface IKnowledgeFile {
    fileName: string;
    // Optional: "" shows the file name.
    title: string;
    lastModified: string;
    size: number;
    // pending | indexing | ready | error | disabled | unknown
    status: string;
    numChunks: number;
    error: string;
}

export interface IKnowledgeFileRow extends IKnowledgeFile {
    lastModifiedString: string;
}

// 512 B, 12.3 KB, 4.56 MB: readable also for small files.
export const formatFileSize = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes < 0) return "";
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB"];
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value.toFixed(value < 10 ? 2 : value < 100 ? 1 : 0)} ${units[unit]}`;
};

const domainName = getDomainName();
const protocol = getProtocol();

export const STATUS_LABELS: Record<string, { label: string; color: string; title: string }> = {
    pending: { label: "Pending", color: "#c9c9c9", title: "Uploaded, waiting for pipelines to index it" },
    indexing: { label: "Indexing…", color: "#f2cc0c", title: "pipelines is extracting the text and computing the embeddings" },
    ready: { label: "Ready", color: "#73bf69", title: "Indexed: the group's AI agents can search it" },
    error: { label: "Error", color: "#f2495c", title: "It could not be indexed" },
    unknown: { label: "Unknown", color: "#8e8e8e", title: "admin_api could not read the indexing status (see its log)" },
    disabled: { label: "Not indexed", color: "#8e8e8e", title: "This platform has no knowledge database (it needs Patroni)" },
};

const TitleCell = styled.span<{ untitled: boolean }>`
    display: inline-flex;
    align-items: center;
    gap: 8px;
    white-space: normal;
    color: ${(props) => (props.untitled ? "#8e8e8e" : "white")};
    font-style: ${(props) => (props.untitled ? "italic" : "normal")};
    cursor: pointer;

    &:hover .edit-title {
        color: #3274d9;
    }
`;

const EditTitleMark = styled.span`
    color: #8e8e8e;
    font-size: 12px;
`;

const TitleEditInput = styled.input`
    width: 100%;
    min-width: 200px;
    background-color: #0c0d0f;
    color: white;
    border: 1px solid #3274d9;
    border-radius: 4px;
    padding: 4px 8px;
    font-size: 14px;
    outline: none;
`;

const knowledgeFileUrl = (action: string, groupId: number, fileName: string) =>
    `${protocol}://${domainName}/admin_api/group_knowledge_${action}/${groupId}/${encodeURIComponent(fileName)}`;

interface EditableTitleProps {
    groupId: number;
    fileName: string;
    title: string;
    refreshKnowledgeFiles: () => void;
}

// The document's title: click to edit; Enter or leaving the field saves,
// Escape cancels. An empty title shows the file name.
export const EditableTitle: FC<EditableTitleProps> = ({ groupId, fileName, title, refreshKnowledgeFiles }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const [editing, setEditing] = useState(false);
    const [value, setValue] = useState(title);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!editing) setValue(title);
    }, [title, editing]);

    const save = () => {
        const newTitle = value.trim();
        if (saving) return;
        if (newTitle === title) {
            setEditing(false);
            return;
        }
        setSaving(true);
        getAxiosInstance(refreshToken, authDispatch)
            .patch(knowledgeFileUrl("file_title", groupId, fileName), { title: newTitle }, axiosAuth(accessToken))
            .then(() => {
                setSaving(false);
                setEditing(false);
                refreshKnowledgeFiles();
            })
            .catch((error: AxiosError) => {
                setSaving(false);
                axiosErrorHandler(error, authDispatch);
            });
    };

    if (editing) {
        return (
            <TitleEditInput
                autoFocus
                value={value}
                maxLength={200}
                disabled={saving}
                placeholder={fileName}
                onChange={(e) => setValue(e.target.value)}
                onBlur={save}
                onKeyDown={(e) => {
                    if (e.key === "Enter") save();
                    if (e.key === "Escape") {
                        setValue(title);
                        setEditing(false);
                    }
                }}
            />
        );
    }
    return (
        <TitleCell untitled={!title} title="Click to edit the title" onClick={() => setEditing(true)}>
            {title || fileName}
            <EditTitleMark className="edit-title">✎</EditTitleMark>
        </TitleCell>
    );
};

interface DownloadKnowledgeFileProps {
    groupId: number;
    fileName: string;
}

export const DownloadKnowledgeFile: FC<DownloadKnowledgeFileProps> = ({ groupId, fileName }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const handleClick = () => {
        const config = { ...axiosAuth(accessToken), responseType: "blob" as const };
        getAxiosInstance(refreshToken, authDispatch)
            .get(knowledgeFileUrl("download_file", groupId, fileName), config)
            .then((response: AxiosResponse<Blob>) => {
                const url = URL.createObjectURL(response.data);
                const link = document.createElement("a");
                link.href = url;
                link.download = fileName;
                document.body.appendChild(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
            });
    };

    return (
        <DownloadButton title={`Download ${fileName}`} onClick={handleClick} />
    );
};

interface DeleteKnowledgeFileModalProps {
    rowIndex: number;
    groupId: number;
    fileName: string;
    refreshKnowledgeFiles: () => void;
}

export const DeleteKnowledgeFileModal: FC<DeleteKnowledgeFileModalProps> = ({
    rowIndex,
    groupId,
    fileName,
    refreshKnowledgeFiles,
}) => {
    const [isFileDeleted, setIsFileDeleted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "DELETE DOCUMENT";
    const question = `Are you sure to delete ${fileName}?`;
    const consequences = "It is also removed from the digital twins that had access to it.";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    };

    useEffect(() => {
        if (isFileDeleted) {
            refreshKnowledgeFiles();
        }
    }, [isFileDeleted, refreshKnowledgeFiles]);

    const action = (hideModal: () => void) => {
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(knowledgeFileUrl("delete_file", groupId, fileName), config)
            .then((response: AxiosResponse<any, any>) => {
                setIsFileDeleted(true);
                setIsSubmitting(false);
                toast.success(response.data.message);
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
