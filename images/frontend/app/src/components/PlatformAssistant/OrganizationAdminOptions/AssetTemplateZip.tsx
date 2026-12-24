// Download and load the .zip of an asset template (stage G3c2; assetTemplatePackage.ts)
import { FC, useRef, useState } from "react";
import styled from "styled-components";
import { AxiosError } from "axios";
import { Id, toast } from "react-toastify";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import DownloadFileIcon from "../Utils/DownloadFileIcon";
import { downloadBlob } from "../DigitalTwin3DViewer/Workspace/viewerConfig";
import { useTable } from "../../../state";
import { buildTemplateZip, importTemplateZip, readTemplateZip, TemplateFile, TemplatePackage, withViewerData } from "./assetTemplatePackage";
import { viewerDataToTwin } from "./viewerDataTemplate";
import { readModel } from "../DigitalTwin3DViewer/Workspace/viewerDataApi";

const domainName = getDomainName();
const protocol = getProtocol();
const base = `${protocol}://${domainName}/admin_api`;

const messageOf = (error: unknown): string => {
    const e = error as AxiosError<{ message?: string }>;
    return e?.response?.data?.message || (error instanceof Error ? error.message : "Unknown error");
};

// one toast that shows the steps, then the result
const progressToast = () => {
    let id: Id | null = null;
    return {
        step: (text: string) => {
            if (id === null) id = toast.loading(text);
            else toast.update(id, { render: text });
        },
        end: (text: string, ok: boolean) => {
            if (id === null) {
                if (ok) toast.success(text);
                else toast.error(text);
            } else toast.update(id, { render: text, type: ok ? "success" : "error", isLoading: false, autoClose: ok ? 5000 : 10000 });
        },
    };
};

const useAdminApi = () => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    return { axios: () => getAxiosInstance(refreshToken, authDispatch), config: (type?: string) => axiosAuth(accessToken, type) as object };
};

export const DownloadTemplateZip: FC<{ rowIndex: number; orgId: number | null; assetTypeId: number }> = ({ rowIndex, orgId: ownOrg, assetTypeId }) => {
    const api = useAdminApi();
    // a template of the platform (stage G3d) through any organization the user manages
    const orgsManaged = useTable("orgsManaged") as { id: number }[];
    const orgId = ownOrg ?? orgsManaged[0]?.id;
    const [busy, setBusy] = useState(false);
    const download = async () => {
        if (busy) return;
        setBusy(true);
        const progress = progressToast();
        try {
            progress.step("Preparing the template…");
            const { name, zip } = await buildTemplateZip(
                {
                    getPackage: async () => (await api.axios().get(`${base}/asset_type_package/${orgId}/${assetTypeId}`, api.config())).data,
                    getFile: async (path) =>
                        (
                            await api.axios().get(`${base}/asset_type_file/${orgId}/${assetTypeId}?path=${encodeURIComponent(path)}`, {
                                ...api.config(),
                                responseType: "blob",
                            })
                        ).data,
                },
                progress.step,
            );
            downloadBlob(zip, name);
            progress.end(`${name} downloaded`, true);
        } catch (error) {
            progress.end(`The template could not be downloaded: ${messageOf(error)}`, false);
        } finally {
            setBusy(false);
        }
    };
    return (
        <span title="Download the template as a .zip (to load it in another organization or platform)" onClick={() => void download()}>
            <DownloadFileIcon rowIndex={rowIndex} />
        </span>
    );
};

const LoadButton = styled.button`
    margin-left: 15px;
    background-color: #202226;
    padding: 10px;
    color: white;
    border: 1px solid #3274d9;
    border-radius: 10px;
    cursor: pointer;

    &:hover {
        background-color: #2c3235;
    }

    &:disabled {
        opacity: 0.6;
        cursor: wait;
    }
`;

export const LoadTemplateZip: FC<{ reload: () => void }> = ({ reload }) => {
    const api = useAdminApi();
    const { userRole } = useAuthState();
    const orgsManaged = useTable("orgsManaged") as { id: number; acronym: string }[];
    const input = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);

    const orgOf = (): number | null => {
        if (orgsManaged.length === 1) return orgsManaged[0].id;
        const acronyms = orgsManaged.map((o) => o.acronym).join(", ");
        const answer = window.prompt(`The organization to load the template in (${acronyms}):`, orgsManaged[0]?.acronym ?? "");
        if (answer === null) return null;
        const org = orgsManaged.find((o) => o.acronym.toLowerCase() === answer.trim().toLowerCase());
        if (!org) toast.warning(`You do not manage an organization "${answer}"`);
        return org?.id ?? null;
    };

    const load = async (file: File) => {
        // a platform administrator may load it for every organization: one copy of its files (stage G3d)
        const platform =
            userRole === "PlatformAdmin" &&
            window.confirm("Load it as a template of the platform, for every organization? (Cancel: for one organization)");
        const orgId = platform ? orgsManaged[0]?.id ?? null : orgOf();
        if (orgId === null) return;
        setBusy(true);
        const progress = progressToast();
        try {
            progress.step("Reading the zip…");
            const zipRead = await readTemplateZip(file);
            if ("error" in zipRead) throw new Error(zipRead.error);
            // a template of the examples: its twin from its viewer_data.zip (stage G3d)
            if (zipRead.viewerData) progress.step("Reading the viewer data of its digital twin…");
            const read = await withViewerData(zipRead, (zip) => viewerDataToTwin(zip, readModel));
            if (read.warnings.length) toast.warning(`Left out of its digital twin: ${read.warnings.slice(0, 5).join("; ")}`);
            const type = read.pkg.template.type;
            const postImport = async (pkg: TemplatePackage, name: string): Promise<{ id: number; message: string }> => {
                for (;;) {
                    try {
                        const response = await api.axios().post(`${base}/asset_type_import/${orgId}`, { package: pkg, type: name, ...(platform ? { platform: true } : {}) }, api.config());
                        return response.data;
                    } catch (error) {
                        // a template with that name: another name, or stop
                        if ((error as AxiosError)?.response?.status !== 409) throw error;
                        const other = window.prompt(`${messageOf(error)}. Another name for the template:`, `${name} 2`);
                        if (!other?.trim()) throw new Error("Loading cancelled");
                        name = other.trim();
                    }
                }
            };
            const message = await importTemplateZip(
                read,
                type,
                {
                    postImport,
                    upload: async (assetTypeId: number, f: TemplateFile) => {
                        const form = new FormData();
                        form.append("file", f.data, f.path.split("/").pop() ?? "file");
                        await api
                            .axios()
                            .post(`${base}/asset_type_upload_file/${orgId}/${assetTypeId}?path=${encodeURIComponent(f.path)}`, form, api.config("multipart/form-data"));
                    },
                    done: async (assetTypeId: number) => {
                        await api.axios().post(`${base}/asset_type_import_done/${orgId}/${assetTypeId}`, {}, api.config());
                    },
                },
                progress.step,
            );
            progress.end(message, true);
        } catch (error) {
            progress.end(`The template could not be loaded: ${messageOf(error)}`, false);
        } finally {
            setBusy(false);
            reload();
        }
    };

    return (
        <>
            <LoadButton disabled={busy} onClick={() => input.current?.click()} title="Load an asset template downloaded from this or another platform">
                Load template (.zip)
            </LoadButton>
            <input
                ref={input}
                type="file"
                accept=".zip,application/zip"
                style={{ display: "none" }}
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void load(file);
                }}
            />
        </>
    );
};
