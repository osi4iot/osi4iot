// The FEM models of a slide besides its main one (femModels.ts): each one with its own results, its result chosen, its
// deformation and its legend, all shown at once (a frame and the stresses of its cross sections; the temperatures and
// the stresses of a thermo-mechanical model). The main one keeps the FEM settings of the viewer and the live
// messages of the pipeline; these have theirs in femModelOptions, by name, in the FEM settings of the 3D model.
import { FC, useEffect, useMemo, useRef } from "react";
import styled from "styled-components";
import type * as THREE from "three";
import FemSimulationObjects from "../Objects/FemSimulationObjects";
import { availableResult, NONE_RESULT } from "../Objects/femDisplay";
export { DEFAULT_FEM_MODEL_VIEW, femModelViewOf } from "./femModels";
import { useFemResults } from "../Utils/customHooks";
import type { FemModelView, Viewer3DProps } from "../Types/types";
import type { FemSimObjectVisibilityState, FemSimulationObjectState, IDigitalTwinGltfData } from "../ViewerTools/ViewerUtils";
import type { IFemSimulationObject, IResultRenderInfo } from "./Model";

// the results of a FEM model, as useFemResults reads them
export interface FemModelResults {
    dates: string[];
    fileNames: string[];
    data: any;
    info: Record<string, IResultRenderInfo> | null;
    // the model (modelKey) they are of
    model?: string;
}

export const resultNamesOf = (data: any): string[] =>
    Array.isArray(data?.metadata?.resultFields) ? data.metadata.resultFields.map((f: { resultName: string }) => f.resultName) : [];

interface LoaderProps {
    name: string;
    digitalTwinSelected: Viewer3DProps["digitalTwinSelected"];
    legendRenderer: THREE.WebGLRenderer | null;
    fetchFemResFileWorker: Worker;
    slideId?: string;
    modelKey?: string;
    femResultDate: string;
    onResults: (name: string, results: FemModelResults | null) => void;
}

// Reads the results of a FEM model (draws nothing)
export const FemModelResultsLoader: FC<LoaderProps> = ({
    name,
    digitalTwinSelected,
    legendRenderer,
    fetchFemResFileWorker,
    slideId,
    modelKey,
    femResultDate,
    onResults,
}) => {
    const r = useFemResults(digitalTwinSelected, legendRenderer, { femResultDate }, fetchFemResFileWorker, slideId, modelKey, name);
    useEffect(() => {
        onResults(name, {
            dates: r.femResultDates,
            fileNames: r.femResultFileNames,
            data: r.femResultData,
            info: r.femSimulationGeneralInfo,
            model: r.femResultModel,
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [r.femResultDates, r.femResultFileNames, r.femResultData, r.femSimulationGeneralInfo, r.femResultModel]);
    useEffect(
        () => () => onResults(name, null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [name],
    );
    return null;
};

// the state of its objects: the modal values of the results (those of the file: the live messages are of the main one)
export const femModelObjectsState = (objects: IFemSimulationObject[], data: any): FemSimulationObjectState[] =>
    objects.map((_, imesh) => {
        const resultFieldModalValues: Record<string, number[]> = {};
        for (const name of resultNamesOf(data)) {
            resultFieldModalValues[name] = data?.meshResults?.[imesh]?.resultFields?.[name]?.defaultModalValues ?? [];
        }
        return { highlight: false, clipValue: null, resultFieldModalValues };
    });

interface ObjectsProps {
    objects: IFemSimulationObject[];
    // its results, if they are of the model shown (modelKey)
    data: any;
    info: Record<string, IResultRenderInfo> | null;
    view: FemModelView;
    digitalTwinGltfData: IDigitalTwinGltfData;
    opacity: number;
    highlightAll: boolean;
    hideAll: boolean;
    femBarSize: number;
    femDiagramScale: number;
    enableWebWorkes: boolean;
    numWebWorkers: number;
    logElapsedTime: boolean;
    setFemMinValues: React.Dispatch<React.SetStateAction<number[]>>;
    setFemMaxValues: React.Dispatch<React.SetStateAction<number[]>>;
}

const noop = () => undefined;

// The objects of a FEM model, with its results (in the canvas)
export const FemModelObjects: FC<ObjectsProps> = ({
    objects,
    data,
    info,
    view,
    digitalTwinGltfData,
    opacity,
    highlightAll,
    hideAll,
    femBarSize,
    femDiagramScale,
    enableWebWorkes,
    numWebWorkers,
    logElapsedTime,
    setFemMinValues,
    setFemMaxValues,
}) => {
    const state = useMemo(() => femModelObjectsState(objects, data), [objects, data]);
    const resultNames = useMemo(() => resultNamesOf(data), [data]);
    // its collections follow the options of the FEM model
    const visibility = useMemo(() => {
        const out: Record<string, FemSimObjectVisibilityState> = {};
        for (const obj of objects) {
            out[obj.collectionName] = {
                hide: view.hide,
                showMesh: view.showMesh,
                showDeformation: false,
                highlight: false,
                opacity: 1,
                femSimulationResult: NONE_RESULT,
            };
        }
        return out;
    }, [objects, view.hide, view.showMesh]);
    if (objects.length === 0) return null;
    return (
        <FemSimulationObjects
            digitalTwinGltfData={digitalTwinGltfData}
            femResultData={data}
            femSimulationGeneralInfo={info ?? {}}
            femSimulationObjects={objects}
            femSimulationObjectsOpacity={opacity}
            highlightAllFemSimulationObjects={highlightAll}
            hideAllFemSimulationObjects={hideAll}
            femSimulationObjectsState={state}
            femSimulationResult={availableResult(data, view.femSimulationResult)}
            showFemAllMeshes={false}
            showFemSimulationDeformation={view.showFemSimulationDeformation}
            femSimulationDefScale={view.femSimulationDefScale}
            femBarSize={femBarSize}
            femDiagramScale={femDiagramScale}
            femSimulationObjectsVisibilityState={visibility}
            femElemLabels={[]}
            femNodeLabels={[]}
            setFemMinValues={setFemMinValues}
            setFemMaxValues={setFemMaxValues}
            setFemResultLoaded={noop}
            femResultNames={resultNames}
            enableWebWorkes={enableWebWorkes}
            numWebWorkers={numWebWorkers}
            logElapsedTime={logElapsedTime}
            onlyFemObjects={false}
        />
    );
};

const Legends = styled.div`
    position: absolute;
    top: 50%;
    right: 20px;
    transform: translateY(-50%);
    display: flex;
    flex-direction: row-reverse;
    gap: 10px;
    z-index: 900;
    pointer-events: none;
`;

const LegendBox = styled.div`
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    border-radius: 15px;
    background-color: #212121;
    border: 1px solid #141619;
    padding: 6px 0 8px;
    overflow: hidden;
    color: #e0e0e0;
    font-size: 0.75rem;

    canvas {
        width: 180px;
        height: 360px;
    }

    span.name {
        font-weight: 600;
    }
`;

// the legend of a result: drawn once by the legend renderer (shared by every legend) and copied
const LegendPicture: FC<{ info: IResultRenderInfo }> = ({ info }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        if (!canvas) return;
        const renderer = info.legendRenderer;
        renderer.clear();
        renderer.render(info.legendScene, info.legendCamera);
        const source = renderer.domElement;
        canvas.width = source.width;
        canvas.height = source.height;
        canvas.getContext("2d")?.drawImage(source, 0, 0);
        info.dispose?.();
    }, [info]);
    return <canvas ref={ref} />;
};

export interface FemModelLegend {
    name: string;
    info: IResultRenderInfo;
    min?: number;
    max?: number;
    units: string;
}

// the minimum and the maximum of the meshes that show the result (the others are NaN)
export const rangeOfMeshes = (min: number[] | undefined, max: number[] | undefined): { min?: number; max?: number } => {
    const lows = (min ?? []).filter(Number.isFinite);
    const highs = (max ?? []).filter(Number.isFinite);
    return { min: lows.length ? Math.min(...lows) : undefined, max: highs.length ? Math.max(...highs) : undefined };
};

const valueText = (v: number | undefined, units: string) => (v === undefined ? "-" : `${v.toExponential(4)} ${units}`);

// The legends of the FEM models, at the right of the 3D model (that of the main one is at its left)
export const FemModelLegends: FC<{ legends: FemModelLegend[] }> = ({ legends }) =>
    legends.length === 0 ? null : (
        <Legends data-testid="fem-model-legends">
            {legends.map((l) => (
                <LegendBox key={l.name} aria-label={`Legend of the FEM model ${l.name}`}>
                    <span className="name">{l.name}</span>
                    <LegendPicture info={l.info} />
                    <span>Min: {valueText(l.min, l.units)}</span>
                    <span>Max: {valueText(l.max, l.units)}</span>
                </LegendBox>
            ))}
        </Legends>
    );
