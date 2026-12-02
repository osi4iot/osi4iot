// A new model of the slide shown (the pipeline saved it: a model solved in the chat) replaces the one shown at once,
// with its FEM results: until they are read, the last model stays with its own, so that the Viewer neither goes
// empty nor shows the new model grey, or with results that are not its own.
import { useEffect, useMemo, useRef, useState } from "react";
import type { IDigitalTwinGltfData } from "../ViewerTools/ViewerUtils";

// what waits at most for the results of a new model
export const MODEL_SWAP_MAX_MS = 15000;

// The data with the last model, while the new one waits for its results; null: the new one is shown. Only a new
// model of the same slide waits; `ready` is the model whose results have been read (or that has none).
export const heldModel = (
    incoming: IDigitalTwinGltfData,
    last: IDigitalTwinGltfData | null,
    ready: string | undefined,
    expired: boolean,
): IDigitalTwinGltfData | null => {
    if (!incoming.modelKey || !last?.modelKey || !last.gltfFile || incoming.modelKey === last.modelKey) return null;
    if (incoming.slideId !== last.slideId || ready === incoming.modelKey || expired) return null;
    const slide = last.slideId;
    const lastInfo = slide ? last.slideModels?.[slide] : undefined;
    return {
        ...incoming,
        gltfFile: last.gltfFile,
        digitalTwinGltfUrl: last.digitalTwinGltfUrl,
        gltfFileName: last.gltfFileName,
        modelKey: last.modelKey,
        slideModels: slide && lastInfo ? { ...incoming.slideModels, [slide]: lastInfo } : incoming.slideModels,
    };
};

export const useModelSwap = (incoming: IDigitalTwinGltfData, ready: string | undefined): IDigitalTwinGltfData => {
    // the last data shown with its own model (it does not change while a new model waits)
    const lastShown = useRef<IDigitalTwinGltfData | null>(null);
    const [expired, setExpired] = useState<string | undefined>(undefined);
    const last = lastShown.current;
    const waiting = heldModel(incoming, last, ready, expired === incoming.modelKey) !== null;
    const data = useMemo(
        () => (waiting && last ? (heldModel(incoming, last, undefined, false) as IDigitalTwinGltfData) : incoming),
        [incoming, last, waiting],
    );
    useEffect(() => {
        if (!waiting) lastShown.current = incoming;
    }, [incoming, waiting]);
    const waitingFor = waiting ? incoming.modelKey : undefined;
    useEffect(() => {
        if (!waitingFor) return;
        const timer = window.setTimeout(() => setExpired(waitingFor), MODEL_SWAP_MAX_MS);
        return () => window.clearTimeout(timer);
    }, [waitingFor]);
    return data;
};
