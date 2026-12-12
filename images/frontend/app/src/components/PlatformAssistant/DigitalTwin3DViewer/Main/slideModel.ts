// The 3D model of the slide shown. Each slide of a twin's Viewer has its own model (admin_api slideModels.ts:
// digitalTwin_<id>/slides/<slideId>/gltfFile), listed with the twin (slideModels). The Viewer shows the model of the
// slide it shows: it is read from the browser's storage when it is there and current (slideModelCacheKey), else
// downloaded, and parsed; the last ones parsed are kept in memory, so going back to a slide is immediate. A slide may
// also have FEM models over its scene (femModels/<name>), read the same way and put in the scene (femScene.ts).
import { useEffect, useMemo, useRef, useState } from "react";
import { getAxiosInstance } from "../../../../tools/axiosIntance";
import { existGltfDataLocallyStored, read3DModelFile, slideModelCacheKey, write3DModelFile } from "../../../../tools/fileSystem";
import formatDateString from "../../../../tools/formatDate";
import { loadAndParseGltfFile } from "../../../../tools/loadAndParseGltfFile";
import { axiosAuth } from "../../../../tools/tools";
import { DOMAIN_NAME, PROTOCOL } from "../Utils/constants";
import { IDigitalTwinGltfData, SlideModelInfo, createUrl } from "../ViewerTools/ViewerUtils";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";
import { composeFemScene } from "./femScene";
import { DEFAULT_FEM_MODEL, femModelsOf, keepsSceneFem } from "./femModels";
import type { ObjectMap } from "../../../../tools/loadAndParseGltfFile";

export interface LoadedModel {
    gltfFile: unknown;
    url: string;
    // the other addresses made for it (those of the FEM models, with a scene)
    urls?: string[];
}

// the slide has a model: a scene, FEM models, or both
export const hasSlideModel = (info: SlideModelInfo | undefined): boolean => !!info?.gltfFileName || femModelsOf(info).length > 0;

// what identifies a slide's model: its slide, its files and their dates (a new upload is another model). Whether the
// scene keeps its FEM objects is part of it (they are drawn as other objects)
export const slideModelKey = (slideId: string | null, info: SlideModelInfo | undefined): string | null =>
    slideId && info && hasSlideModel(info)
        ? `${slideId}|${info.gltfFileName}|${info.gltfFileDate}${femModelsOf(info)
              .map((m) => `|${m.name}:${m.gltfFileName}|${m.gltfFileDate}`)
              .join("")}${femModelsOf(info).length > 0 && keepsSceneFem(info) ? "|sceneFem" : ""}`
        : null;

// Whether a camera left on a model of a slide (its key) is good for another one: the same model, or the same scene with
// other FEM models over it (the pipeline saved new results: the user keeps the zoom and the rotation). A slide without
// a scene shows only its FEM model: another one may be another structure, and it is framed again
export const sameView = (a: string | undefined, b: string | undefined): boolean => {
    if (a === b) return true;
    const sceneOf = (key: string | undefined) => {
        const [slide, file, date] = (key ?? "").split("|");
        return file && file !== "null" && file !== "undefined" ? `${slide}|${file}|${date}` : null;
    };
    const scene = sceneOf(a);
    return scene !== null && scene === sceneOf(b);
};

// the name shown of a slide's model
const modelNameOf = (info: SlideModelInfo | undefined): string => info?.gltfFileName || femModelsOf(info)[0]?.gltfFileName || "";

// the models parsed, by key: the newest MODELS_IN_MEMORY
const MODELS_IN_MEMORY = 4;
const parsed = new Map<string, LoadedModel>();
const remember = (key: string, model: LoadedModel) => {
    parsed.delete(key);
    parsed.set(key, model);
    while (parsed.size > MODELS_IN_MEMORY) {
        const [oldest, old] = parsed.entries().next().value as [string, LoadedModel];
        parsed.delete(oldest);
        for (const url of [old.url, ...(old.urls ?? [])]) URL.revokeObjectURL(url);
    }
};
export const forgetSlideModels = () => {
    for (const model of parsed.values()) for (const url of [model.url, ...(model.urls ?? [])]) URL.revokeObjectURL(url);
    parsed.clear();
};

const isGlb = (fileName: string) => fileName.toLowerCase().endsWith(".glb");

export interface SlideModelSource {
    digitalTwinUid: string;
    groupId: number;
    digitalTwinId: number;
    auth: ApiAuth;
}

// the file of a slide's model (the scene, or a FEM model over it: fem its name): from the browser's storage, or
// downloaded (and kept there)
const readModelFile = async (
    source: SlideModelSource,
    slideId: string,
    file: { name: string; date: string; size: number; fem?: string },
    onProgress: (fraction: number) => void,
): Promise<Blob | string> => {
    const femKey = file.fem === undefined ? "" : file.fem === DEFAULT_FEM_MODEL ? "--fem" : `--fem-${file.fem}`;
    const cacheKey = `${slideModelCacheKey(source.digitalTwinUid, slideId)}${femKey}`;
    const date = formatDateString(file.date);
    const glb = isGlb(file.name);
    try {
        if (await existGltfDataLocallyStored(cacheKey, file.name, date)) {
            const stored = await read3DModelFile(cacheKey, file.name);
            onProgress(1);
            return glb ? (stored as Blob) : JSON.stringify(stored);
        }
    } catch {
        // not readable: downloaded again
    }
    const twin = `${source.groupId}/${source.digitalTwinId}`;
    const slide = `slide=${encodeURIComponent(slideId)}`;
    const address = file.fem !== undefined
        ? `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_download_file/${twin}/femGltfFile/${encodeURIComponent(file.name)}?${slide}&fem=${encodeURIComponent(file.fem)}`
        : `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_${glb ? "glbfile" : "gltffile"}/${twin}?${slide}`;
    const response = await getAxiosInstance(source.auth.refreshToken, source.auth.authDispatch).get(address, {
        ...(axiosAuth(source.auth.accessToken) as object),
        responseType: glb ? "blob" : "text",
        onDownloadProgress: (e: { loaded: number; total?: number }) => {
            const total = e.total || file.size;
            if (total) onProgress(Math.min(1, e.loaded / total));
        },
    } as any);
    const data: Blob | string = glb ? (response.data as Blob) : typeof response.data === "string" ? response.data : JSON.stringify(response.data);
    try {
        await write3DModelFile(cacheKey, data, file.name, date);
    } catch {
        // the browser keeps nothing: downloaded again next time
    }
    return data;
};

const parseModelFile = async (data: Blob | string): Promise<{ map: ObjectMap; url: string }> => {
    const url = createUrl(data);
    try {
        return { map: await loadAndParseGltfFile(url), url };
    } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
    }
};

export const loadSlideModel = async (
    source: SlideModelSource,
    slideId: string,
    info: SlideModelInfo,
    onProgress: (fraction: number) => void = () => undefined,
): Promise<LoadedModel> => {
    const key = slideModelKey(slideId, info) as string;
    const known = parsed.get(key);
    if (known) return known;
    const scene = info.gltfFileName ? { name: info.gltfFileName, date: info.gltfFileDate, size: info.gltfFileSize } : null;
    const fems = femModelsOf(info).map((m) => ({ name: m.gltfFileName, date: m.gltfFileDate, size: m.gltfFileSize, fem: m.name }));
    const files = [...(scene ? [scene] : []), ...fems];
    // the progress of the downloads, by their sizes
    const total = files.reduce((sum, f) => sum + (f.size || 0), 0) || 1;
    const done = files.map(() => 0);
    const progress = (i: number, size: number) => (f: number) => {
        done[i] = f * size;
        onProgress(Math.min(1, done.reduce((a, b) => a + b, 0) / total));
    };
    const data = await Promise.all(files.map((f, i) => readModelFile(source, slideId, f, progress(i, f.size || 0))));
    const parsedFiles: { map: ObjectMap; url: string }[] = [];
    try {
        for (let i = 0; i < files.length; i++) {
            try {
                parsedFiles.push(await parseModelFile(data[i]));
            } catch (error) {
                const fem = (files[i] as { fem?: string }).fem;
                throw fem === undefined ? error : new Error(`the FEM model ${fem} (${files[i].name}): ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    } catch (error) {
        for (const p of parsedFiles) URL.revokeObjectURL(p.url);
        throw error;
    }
    const parsedScene = scene ? parsedFiles[0] : null;
    const parsedFems = parsedFiles.slice(scene ? 1 : 0);
    const gltfFile =
        fems.length > 0
            ? composeFemScene(parsedScene?.map ?? null, fems.map((f, i) => ({ name: f.fem, map: parsedFems[i].map })), keepsSceneFem(info))
            : (parsedScene as { map: ObjectMap }).map;
    const [first, ...others] = parsedFiles;
    const model: LoadedModel = { gltfFile, url: first.url, urls: others.map((p) => p.url) };
    remember(key, model);
    return model;
};

// The model to show: that of the key, as soon as it is parsed (also in the render where the key changes, before the
// state follows it); while it is read, the last one of the same slide, so that the Viewer does not go empty. Another
// slide shows nothing until its model is there.
export interface ShownModel {
    key: string;
    fileName: string;
    model: LoadedModel;
}
export const modelShown = (last: ShownModel | null, key: string | null, slideId: string | null, fileName = ""): ShownModel | null => {
    if (key && last?.key === key) return last;
    const parsedNow = key ? parsed.get(key) : undefined;
    if (key && parsedNow) return { key, fileName, model: parsedNow };
    if (key && last && slideId && last.key.startsWith(`${slideId}|`)) return last;
    return null;
};

export interface SlideModelState {
    // the twin's data with the model of the slide (none: gltfFile and digitalTwinGltfUrl null)
    data: IDigitalTwinGltfData;
    // the model is being read (fraction of its download)
    loading: number | null;
    error: string | null;
}

// The twin's data with the model of a slide. slideId null: the last one stays (a slide without a 3D Model panel shows
// no model, and going back needs nothing new).
export const useSlideModel = (
    base: IDigitalTwinGltfData,
    slideId: string | null,
    source: SlideModelSource | null,
): SlideModelState => {
    const [shown, setShown] = useState<string | null>(slideId);
    useEffect(() => {
        if (slideId !== null) setShown(slideId);
    }, [slideId]);
    const info = shown ? base.slideModels?.[shown] : undefined;
    const key = slideModelKey(shown, info);
    const [model, setModel] = useState<ShownModel | null>(() =>
        key && parsed.get(key) ? { key, fileName: modelNameOf(info), model: parsed.get(key) as LoadedModel } : null,
    );
    const [loading, setLoading] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const sourceRef = useRef(source);
    sourceRef.current = source;

    useEffect(() => {
        setError(null);
        if (!key || !shown || !info) {
            setLoading(null);
            return;
        }
        const known = parsed.get(key);
        if (known) {
            setModel({ key, fileName: modelNameOf(info), model: known });
            setLoading(null);
            return;
        }
        const src = sourceRef.current;
        if (!src) return;
        let cancelled = false;
        setLoading(0);
        loadSlideModel(src, shown, info, (f) => !cancelled && setLoading(f))
            .then((loaded) => {
                if (cancelled) return;
                setModel({ key, fileName: modelNameOf(info), model: loaded });
                setLoading(null);
            })
            .catch((e) => {
                if (cancelled) return;
                setLoading(null);
                const glb = isGlb(modelNameOf(info));
                setError(
                    `The 3D model ${modelNameOf(info)} could not be loaded${
                        !glb && /firefox/i.test(navigator.userAgent) ? " (glTF files are not fully supported by Firefox: use GLB)" : ""
                    }: ${e instanceof Error ? e.message : String(e)}`,
                );
            });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    const data = useMemo<IDigitalTwinGltfData>(() => {
        const current = modelShown(model, key, shown, modelNameOf(info));
        return {
            ...base,
            slideId: shown ?? undefined,
            gltfFile: current ? current.model.gltfFile : null,
            digitalTwinGltfUrl: current ? current.model.url : null,
            gltfFileName: current?.fileName ?? "",
            modelKey: current?.key,
        };
    }, [base, shown, model, key, info]);

    return { data, loading, error };
};
