// The download of an asset as a .zip and the upload of the digital twin of one made with a file (assetFile.ts), each with
// a toast that says how far it goes. They go on while the page is open.
import type { AxiosError, AxiosInstance } from "axios";
import { toast } from "react-toastify";
import { getDomainName, getProtocol } from "../../../tools/tools";
import { downloadBlob } from "../DigitalTwin3DViewer/Workspace/viewerConfig";
import { buildAssetZip, ReadAssetFile, sendTwinFiles } from "./assetFile";

const base = () => `${getProtocol()}://${getDomainName()}/admin_api`;

export const messageOfError = (error: unknown): string => {
    const e = error as AxiosError<{ message?: string }>;
    return e?.response?.data?.message || (error instanceof Error ? error.message : "Unknown error");
};

// the browser asks before the page is closed
const stay = (e: BeforeUnloadEvent) => e.preventDefault();

const withToast = async (first: string, work: (step: (text: string) => void) => Promise<string>, failure: (reason: string) => string): Promise<void> => {
    const id = toast.loading(first);
    window.addEventListener("beforeunload", stay);
    try {
        const render = await work((text) => toast.update(id, { render: text }));
        toast.update(id, { render, type: "success", isLoading: false, autoClose: 5000 });
    } catch (error) {
        toast.update(id, { render: failure(messageOfError(error)), type: "error", isLoading: false, autoClose: false, closeOnClick: true });
    } finally {
        window.removeEventListener("beforeunload", stay);
    }
};

// http: a new client for each request, with the token it has then
export interface Http {
    http: () => AxiosInstance;
    config: (type?: string) => object;
}

export const downloadAsset = (groupId: number, asset: { id: number; name: string }, { http, config }: Http): Promise<void> =>
    withToast(
        `Preparing the file of ${asset.name}…`,
        async (step) => {
            const { name, zip } = await buildAssetZip(
                {
                    getAsset: async () => (await http().get(`${base()}/asset_file/${groupId}/${asset.id}`, config())).data,
                    getPart: async (path) =>
                        (
                            await http().get(`${base()}/asset_file_part/${groupId}/${asset.id}?path=${encodeURIComponent(path)}`, {
                                ...config(),
                                responseType: "blob",
                            })
                        ).data,
                },
                step,
            );
            downloadBlob(zip, name);
            return `${name} downloaded`;
        },
        (reason) => `${asset.name} could not be downloaded: ${reason}`,
    );

export const uploadTwinOfFile = (groupId: number, asset: { id: number; name: string }, read: ReadAssetFile, { http, config }: Http): Promise<void> =>
    withToast(
        `Loading the digital twin of ${asset.name}…`,
        async (step) => {
            const pipelineProblem = await sendTwinFiles(
                read,
                {
                    putPart: async (path, data) => {
                        const form = new FormData();
                        form.append("file", data, path.split("/").pop() ?? "file");
                        await http().post(`${base()}/asset_file_part/${groupId}/${asset.id}?path=${encodeURIComponent(path)}`, form, config("multipart/form-data"));
                    },
                    done: async (twin) => (await http().post(`${base()}/asset_file_done/${groupId}/${asset.id}`, { twin }, config())).data?.pipelineProblem ?? "",
                },
                step,
            );
            if (pipelineProblem) {
                toast.warning(
                    `The pipeline of the file could not be put in ${asset.name}, which has the default one: ${pipelineProblem} Once it is solved, delete the asset and load its file again, or load the pipeline in its viewer.`,
                    { autoClose: false },
                );
            }
            return pipelineProblem ? `${asset.name} is loaded, without its pipeline` : `The digital twin of ${asset.name} is complete`;
        },
        (reason) => `The digital twin of ${asset.name} is not complete (${reason}): delete the asset and load its file again`,
    );
