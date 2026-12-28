import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const files = vi.hoisted(() => ({
    exists: vi.fn(),
    read: vi.fn(),
    write: vi.fn(),
}));
const server = vi.hoisted(() => ({ file: "fem_1.json", access: vi.fn() }));
const openSet = vi.hoisted(() => vi.fn());
const toastWarning = vi.hoisted(() => vi.fn());
const dispatch = vi.hoisted(() => () => {});

vi.mock("../../../../contexts/authContext/authContext", () => ({
    useAuthState: () => ({ accessToken: "a", refreshToken: "r" }),
    useAuthDispatch: () => dispatch,
    useLoggedUserLogin: () => "tester",
}));
vi.mock("../../../../tools/fileSystem", () => ({
    existFemResFileLocallyStored: files.exists,
    readFemResFile: files.read,
    writeFemResFile: files.write,
    slideModelCacheKey: (uid: string, slide: string) => `${uid}/${slide}`,
}));
vi.mock("../../../../tools/axiosIntance", () => ({
    getAxiosInstance: () => ({
        get: (url: string) =>
            url.includes("fem_results_access")
                ? server.access()
                : Promise.resolve({ data: [{ fileName: server.file, lastModified: "2026-12-02T10:00:00Z" }] }),
    }),
}));
vi.mock("../ViewerTools/ViewerUtils", () => ({ readFemSimulationInfo: vi.fn() }));
vi.mock("../Objects/femSetReader", () => ({ FEM_SET_FORMAT: 3, openFemSet: openSet }));
vi.mock("../../../../state", () => ({ reloadTable: vi.fn() }));
vi.mock("react-toastify", () => ({ toast: { warning: toastWarning, success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { useFemResults } from "./customHooks";

const results = { metadata: { resultFields: [{ resultName: "Disp_X" }] }, meshResults: [] };

// a worker that answers each request with what is given, and the file it is of (or another one); several hooks
// listen to it (the results of each FEM model)
const worker = (answer: unknown, url?: string) => {
    const listeners = new Set<(e: { data: unknown }) => void>();
    const w: any = {
        postMessage: vi.fn(({ urlFemResFile }) =>
            setTimeout(() => listeners.forEach((l) => l({ data: { urlFemResFile: url ?? urlFemResFile, femResData: answer } }))),
        ),
        addEventListener: vi.fn((type: string, l: (e: { data: unknown }) => void) => type === "message" && listeners.add(l)),
        removeEventListener: vi.fn((type: string, l: (e: { data: unknown }) => void) => type === "message" && listeners.delete(l)),
    };
    return w as Worker;
};

// the same objects in every render, as the viewer gives them
const twin = { groupId: "1", id: 2, digitalTwinUid: "dt" } as any;
const renderer = {} as any;
const opts = {} as any;
const hook = (w: Worker) => renderHook(() => useFemResults(twin, renderer, opts, w, "chat", "m1"));

describe("useFemResults", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // jsdom has no workers: the hook downloads with the one it is given
        vi.stubGlobal("Worker", class {});
        files.exists.mockResolvedValue(false);
        server.file = "fem_1.json";
        server.access.mockResolvedValue({ data: { manifest: null, urls: {}, expiresAt: "", status: "converting" } });
    });

    it("shows and keeps the results downloaded", async () => {
        const { result } = hook(worker(results));
        await waitFor(() => expect(result.current.femResultData).toEqual(results));
        expect(files.write).toHaveBeenCalledTimes(1);
        expect(result.current.ready).toBe("m1");
        expect(result.current.femResultModel).toBe("m1");
    });

    it("does not take the answer to an earlier request, of another file", async () => {
        const w = worker(results, "https://other/fem_0.json");
        const { result } = hook(w);
        await waitFor(() => expect(w.postMessage).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(result.current.femResultData).toBeNull();
        expect(files.write).not.toHaveBeenCalled();
    });

    it("does not take an answer of error for results, nor keep it", async () => {
        const { result } = hook(worker({ femResFileError: 404 }));
        await waitFor(() => expect(result.current.ready).toBe("m1"));
        expect(result.current.femResultData).toBeNull();
        expect(files.write).not.toHaveBeenCalled();
        expect(toastWarning).toHaveBeenCalled();
    });

    it("downloads again a copy in the browser that is not results", async () => {
        files.exists.mockResolvedValue(true);
        files.read.mockResolvedValue({ message: "Not found" });
        const w = worker(results);
        const { result } = hook(w);
        await waitFor(() => expect(result.current.femResultData).toEqual(results));
        expect(w.postMessage).toHaveBeenCalledTimes(1);
    });

    const ready = (fileName: string) => ({ data: { manifest: { format: 3, fileName }, urls: {}, expiresAt: "", status: "ready" } });

    it("reads the Parquet files when there are, and does not download the JSON", async () => {
        server.access.mockResolvedValue(ready("fem_1.json"));
        openSet.mockResolvedValue(results);
        const w = worker({});
        const { result } = hook(w);
        await waitFor(() => expect(result.current.femResultData).toEqual(results));
        expect(result.current.ready).toBe("m1");
        expect(w.postMessage).not.toHaveBeenCalled();
        expect(files.write).not.toHaveBeenCalled();
    });

    it("shows the JSON when the Parquet files cannot be read, or admin_api does not know them", async () => {
        for (const access of [() => Promise.resolve(ready("fem_1.json")), () => Promise.reject(new Error("404"))]) {
            server.access.mockImplementation(access);
            openSet.mockRejectedValue(new Error("the storage answered 500"));
            const { result, unmount } = hook(worker(results));
            await waitFor(() => expect(result.current.femResultData).toEqual(results));
            unmount();
        }
    });

    it("says why the results of GiD are not shown, and does not read them as JSON", async () => {
        server.file = "slab.zip";
        server.access.mockResolvedValue({ data: { manifest: null, urls: {}, expiresAt: "", status: "failed", problem: "no nodes" } });
        const w = worker(results);
        const { result } = hook(w);
        await waitFor(() => expect(toastWarning).toHaveBeenCalledWith(expect.stringContaining("no nodes")));
        expect(result.current.ready).toBe("m1");
        expect(w.postMessage).not.toHaveBeenCalled();
    });
});
