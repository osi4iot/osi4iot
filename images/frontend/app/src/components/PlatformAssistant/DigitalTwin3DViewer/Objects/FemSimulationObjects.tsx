import * as THREE from "three";
import { clipWeight } from "../Utils/clipWeight";
import React, { FC, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useFrame } from "@react-three/fiber";
import { toast } from "react-toastify";
import {
    defaultOpacity,
    defaultVisibility,
    FemSimObjectVisibilityState,
    FemSimulationObjectState,
    IDigitalTwinGltfData,
    behindFemMesh,
} from "../ViewerTools/ViewerUtils";
import { IFemSimulationObject, IResultRenderInfo } from "../Main/Model";
import createSharedArrayBuffersForFemResults from "../../../../webWorkers/createSharedArrayBuffersForFemResults";
import calFemResultwithSABCode from "../../../../webWorkers/calFemResultwithSABCode";
import femResultCalcWorkersManager from "../../../../webWorkers/femResultCalcWorkersManager";
import { ElemTooltip } from "../Utils/ElemTooltip";
import FemErrorBoundary from "./FemErrorBoundary";
import { NodeTooltip } from "../Utils/NodeTooltip";
import { FEM_PROBE, FemProbe } from "./femProbe";
import { FEM_VALUE, femNormalized } from "./femResultMaterial";
import { setFemValues } from "./femCurved";
import {
    availableResult,
    deformationSignsOf,
    drawFemMesh,
    femResultUnits,
    femRole,
    femSpinMatrix,
    femSpinOf,
    femVertexValues,
    femWireframe,
    isDrawnInPage,
    NONE_RESULT,
    ownerIndex,
    rangeOf,
    reactionFields,
    symbolsAct,
    valuesOf,
    vectorOf,
    widensBars,
    type FemSpin,
} from "./femDisplay";
import type { FemMix } from "./femContent";
import type { FemSet } from "./femSet";
import { neededResults, withoutSpectrum } from "./femPlay";
import FemLocalAxes from "./FemLocalAxes";
import { type FemMaterialName, isFemMaterial } from "./femLook";
import { FemMaterial, femMaterialGrain, femMaterialOpacity } from "./femMaterials";
import { FEM_TEXTURE, setFemTexture } from "./femTextureCoords";
import FemVectors from "./FemVectors";


interface FemSimulationObjectProps {
    femSimulationGeneralInfo: Record<string, IResultRenderInfo>;
    femResultData: any;
    meshIndex: number;
    femElemLabels: number[];
    femNodeLabels: number[];
    femSimulationObject: IFemSimulationObject;
    femSimulationObjectState: FemSimulationObjectState;
    femSimulationStateString: string;
    blinking: boolean;
    opacity: number;
    hideObject: boolean;
    showFemMesh: boolean;
    femSimulationResult: string;
    showFemSimulationDeformation: boolean;
    femSimulationDefScale: number;
    femBarSize: number;
    // the bars are drawn as lines: the loads and the supports go back to their axis
    femBarsAreLines?: boolean;
    femDiagramScale: number;
    setFemMinValues: React.Dispatch<React.SetStateAction<number[]>>;
    setFemMaxValues: React.Dispatch<React.SetStateAction<number[]>>;
    setFemResultLoaded: (femResultLoaded: boolean) => void;
    femResultNames: string[];
    enableWebWorkes: boolean;
    numWebWorkers: number;
    logElapsedTime: boolean;
    onlyFemObjects: boolean;
    // shells: their local axes
    showLocalAxes?: boolean;
    // the bars without a result, as the solids of their sections
    solidBars?: boolean;
    // its material without the colours of a result (none: that of the model), and the scale of its texture
    materialName?: FemMaterialName;
    textureScale?: number;
    // the results drawn with arrows, separated by "|" (FemVectors), and the one of them that is the result chosen
    vectors?: string;
    chosenVector?: string;
    // the colour of the mesh without results; that of the model if none
    color?: string;
    // of a set of Parquet files: the values to draw it have come
    valuesLoaded?: boolean;
    // the smallest and the largest value drawn of a result
    onFemRange?: (result: string, low: number, high: number) => void;
    // a body that turns: the mesh is drawn turning
    spin?: FemSpin | null;
}

const highlightColor = new THREE.Color(0x00ff00);
const noEmitColor = new THREE.Color(0, 0, 0);

const FemSimulationObjectBase: FC<FemSimulationObjectProps> = ({
    femSimulationGeneralInfo,
    femResultData,
    meshIndex,
    femElemLabels,
    femNodeLabels,
    femSimulationObject,
    femSimulationObjectState,
    femSimulationStateString,
    blinking,
    opacity,
    hideObject,
    showFemMesh,
    femSimulationResult,
    showFemSimulationDeformation,
    femSimulationDefScale,
    femBarSize,
    femBarsAreLines = false,
    femDiagramScale,
    setFemMinValues,
    setFemMaxValues,
    setFemResultLoaded,
    femResultNames,
    enableWebWorkes,
    numWebWorkers,
    logElapsedTime,
    onlyFemObjects,
    showLocalAxes = false,
    solidBars = false,
    materialName,
    textureScale = 0,
    vectors = "",
    chosenVector,
    color,
    valuesLoaded = true,
    onFemRange,
    spin = null,
}) => {
    const [paramsSABMap, setParamsSABMap] = useState<Map<string, SharedArrayBuffer> | null>(null);
    const [originaGeometrySAB, setOriginaGeometrySAB] = useState<SharedArrayBuffer | null>(null);
    const [elemConnectivitiesSAB, setElemConnectivitiesSAB] = useState<SharedArrayBuffer | null>(null);
    const [lutRgbArraySABMap, setLutRgbArraySABMap] = useState<Map<string, SharedArrayBuffer> | null>(null);
    const [femResultModalValueSABMap, setFemResultModalValueSABMap] = useState<Map<string, SharedArrayBuffer> | null>(
        null,
    );
    const [femResultNodalValueSABMap, setFemResultNodalValueSABMap] = useState<Map<string, SharedArrayBuffer> | null>(
        null,
    );
    const [workers, setWorkers] = useState<Worker[]>([]);
    const [nodalIndex, setNodalIndex] = useState<Map<number, number>>(new Map<number, number>());

    const objectRef = useRef<THREE.Group>(null);
    const meshRef = useRef<THREE.LineSegments>(null);
    const geometryRef = useRef<THREE.Mesh>(null);
    // what is drawn of this mesh with the result chosen (a strip is only seen with its own; the bars, without colours)
    const role = femRole(femResultData, meshIndex, femSimulationResult, solidBars);
    const notDrawn = hideObject || role === "hidden";
    const coloured = role === "coloured" || role === "diagram";
    const defOpacity = defaultOpacity(femSimulationObject.node) * (coloured ? 1 : femMaterialOpacity(materialName));
    const drawnInPage = isDrawnInPage(femResultData?.meshResults?.[meshIndex]);
    // its own copy of the material of the model (the meshes of a model share it): its colour can be changed
    const ownMaterial = useMemo(() => {
        const original = femSimulationObject.originalMaterial as THREE.MeshStandardMaterial;
        if (materialName) {
            const own = new FemMaterial(materialName);
            behindFemMesh(own);
            return own;
        }
        return original?.clone ? original.clone() : original;
    }, [femSimulationObject.originalMaterial, materialName]);
    useEffect(() => {
        if (ownMaterial instanceof FemMaterial) return () => ownMaterial.dispose();
    }, [ownMaterial]);
    useEffect(() => {
        if (ownMaterial instanceof FemMaterial) ownMaterial.setTextureScale(Math.pow(10, textureScale));
    }, [ownMaterial, textureScale]);
    useEffect(() => {
        const m = ownMaterial as THREE.MeshStandardMaterial;
        const original = femSimulationObject.originalMaterial as THREE.MeshStandardMaterial;
        if (!m?.color || !original?.color) return;
        if (color) m.color.set(color);
        else m.color.copy(m instanceof FemMaterial ? m.ownColor : original.color);
        m.needsUpdate = true;
    }, [ownMaterial, color, femSimulationObject.originalMaterial]);
    const material = !coloured ? ownMaterial : Object.assign(femSimulationObject.femResultMaterial);
    const shownLut = femSimulationGeneralInfo?.[femSimulationResult]?.resultLut;
    useEffect(() => {
        if (shownLut) femSimulationObject.femResultMaterial.setLut(shownLut);
    }, [shownLut, femSimulationObject.femResultMaterial]);

    material.transparent = defOpacity * opacity === 1 ? false : true;
    let lastIntervalTime = 0;
    let meshResult: any = null;
    const isThereFemResData = femResultData && Object.keys(femResultData).length !== 0;
    if (isThereFemResData) {
        // only results of this mesh: those of another model (other meshes, or another number of vertices) are not drawn
        const mesh = femResultData.meshResults?.[meshIndex];
        const vertices = femSimulationObject.node.geometry.attributes.position.count;
        if (mesh?.elemConnectivities?.array && ((drawnInPage && !femResultData.set) || mesh.elemConnectivities.array.length === vertices)) {
            meshResult = mesh;
        }
    }
    let deformationFields: string[] = [];
    if (isThereFemResData && femResultData.metadata.deformationFields) {
        deformationFields = femResultData.metadata.deformationFields;
    }
    const deformationSigns = deformationSignsOf(isThereFemResData ? femResultData : null);
    const [mixer, setMixer] = useState<THREE.AnimationMixer | null>(null);
    const [clipsDuration, setClipsDuration] = useState(0);
    const currentJobIdRef = useRef(0);

    const [workersCompleted, setWorkersCompleted] = useState(false);
    const workersCompletedRef = useRef(false);

    const onWorkersCompleted = useCallback(() => {
        setWorkersCompleted((prev) => !prev);
        workersCompletedRef.current = true;
    }, []);

    const calcElemPosition = useCallback(
        (elemId: number) => {
            if (!meshResult || !femSimulationObject?.node.geometry || femElemLabels.length === 0 || !showFemMesh) {
                return;
            }

            const pos = femSimulationObject.node.geometry.attributes.position.array;
            const i = (elemId - 1) * 9;

            return new THREE.Vector3(
                (pos[i] + pos[i + 3] + pos[i + 6]) * 0.3333333333333333,
                (pos[i + 1] + pos[i + 4] + pos[i + 7]) * 0.3333333333333333,
                (pos[i + 2] + pos[i + 5] + pos[i + 8]) * 0.3333333333333333,
            );
        },
        [meshResult, femSimulationObject.node.geometry, femElemLabels, showFemMesh],
    );

    const calcNodePosition = useCallback(
        (nodeId: number) => {
            if (!meshResult || nodalIndex.size === 0 || femNodeLabels.length === 0 || !showFemMesh) {
                return;
            }

            if (!nodalIndex.has(nodeId)) {
                console.error(`Node ID ${nodeId} not found in nodalIndex map.`);
                return;
            }

            const nodeIndex = nodalIndex.get(nodeId);
            if (nodeIndex === undefined) {
                return;
            }
            const positionArray = femSimulationObject.node.geometry.attributes.position.array;

            return new THREE.Vector3(
                positionArray[nodeIndex * 3],
                positionArray[nodeIndex * 3 + 1],
                positionArray[nodeIndex * 3 + 2],
            );
        },
        [
            meshResult,
            nodalIndex,
            femSimulationObject.node.geometry.attributes.position.array,
            femNodeLabels,
            showFemMesh,
        ],
    );

    const connectivities = meshResult?.elemConnectivities.array;
    useEffect(() => {
        const nodalIndex = new Map<number, number>();
        for (let i = 0; i < (connectivities?.length ?? 0); i++) {
            const node = connectivities[i];
            if (nodalIndex.has(node)) continue;
            nodalIndex.set(node, i);
        }
        setNodalIndex(nodalIndex);
    }, [femSimulationObject.node.geometry.attributes.position.count, connectivities]);

    useEffect(() => {
        // the results of this mesh (for a moment the names can still be those of the model shown before)
        const names = femResultNames.filter((name) => meshResult?.resultFields?.[name] && femSimulationGeneralInfo?.[name]);
        if (meshResult && !drawnInPage && names.length !== 0) {
            try {
                createSharedArrayBuffersForFemResults(
                    names,
                    meshResult,
                    femSimulationObject,
                    femSimulationGeneralInfo,
                    femSimulationObjectState,
                    setParamsSABMap,
                    setOriginaGeometrySAB,
                    setElemConnectivitiesSAB,
                    setLutRgbArraySABMap,
                    setFemResultModalValueSABMap,
                    setFemResultNodalValueSABMap,
                );
            } catch (e: any) {
                toast.error("Error setting SharedArrayBuffer for FEM results. Check results bounds.");
            }
        }
    }, [femResultNames, femSimulationGeneralInfo, femSimulationObject, femSimulationObjectState, meshResult, drawnInPage]);

    // the value under the pointer of a mesh the workers colour: computed when the pointer first needs it
    const resultModalValues = femSimulationObjectState?.resultFieldModalValues?.[femSimulationResult];
    useEffect(() => {
        if (drawnInPage) return;
        const node = femSimulationObject.node;
        if (!meshResult || role !== "coloured") {
            delete node.userData[FEM_PROBE];
            return;
        }
        let values: Float32Array | null = null;
        node.userData[FEM_PROBE] = {
            field: femSimulationResult,
            units: femResultUnits(femResultData, femSimulationResult),
            get values() {
                if (!values) values = femVertexValues(femResultData, meshIndex, femSimulationObjectState, femSimulationResult) ?? new Float32Array(0);
                return values;
            },
            selectable: true,
        } satisfies FemProbe;
        return () => {
            if (node.userData[FEM_PROBE]) delete node.userData[FEM_PROBE];
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [drawnInPage, femSimulationObject, meshResult, role, femResultData, meshIndex, femSimulationResult, resultModalValues]);

    useEffect(() => {
        if (drawnInPage) return;
        const workers: Worker[] = [];
        const maxNumWebWorkers = window.navigator.hardwareConcurrency || 1;
        for (let iworker = 0; iworker < maxNumWebWorkers; ++iworker) {
            workers[iworker] = new Worker(calFemResultwithSABCode);
        }
        setWorkers(workers);

        return () => {
            for (let iworker = 0; iworker < maxNumWebWorkers; ++iworker) {
                workers[iworker].terminate();
            }
        };
    }, [drawnInPage]);

    useEffect(() => {
        if (
            femSimulationObject.node.animations.length !== 0 &&
            !(femSimulationObject.node.animations as any).includes(undefined) &&
            objectRef.current
        ) {
            if (femSimulationObject.node.userData.clipName) {
                const mixer = new THREE.AnimationMixer(meshRef.current as any);
                const clip = femSimulationObject.node.animations[0];
                const action = mixer.clipAction(clip);
                action.play();
                const clipsDuration = femSimulationObject.node.animations[0].duration - 0.00001;
                setClipsDuration(clipsDuration);
                setMixer(mixer);
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [femSimulationObject.node.animations, objectRef]);

    useEffect(() => {
        if (meshRef.current) {
            meshRef.current.visible = false;
        }
        const size = femSimulationObject.node.geometry.attributes.position.count * 3;
        const resultColors = new Float32Array(size).fill(255);
        femSimulationObject.node.geometry.setAttribute("color", new THREE.BufferAttribute(resultColors, 3));
        // the values of the result, normalised (femResultMaterial.ts): until they are computed
        const count = femSimulationObject.node.geometry.attributes.position.count;
        if (!femSimulationObject.node.geometry.getAttribute(FEM_VALUE)) {
            femSimulationObject.node.geometry.setAttribute(FEM_VALUE, new THREE.BufferAttribute(new Float32Array(count), 1));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (
            mixer &&
            clipsDuration &&
            femSimulationObjectState !== undefined &&
            femSimulationObjectState.clipValue !== null
        ) {
            const maxValue = femSimulationObject.node.userData.clipMaxValue;
            const minValue = femSimulationObject.node.userData.clipMinValue;
            const weigth = clipWeight(femSimulationObjectState.clipValue, minValue, maxValue);
            const clipsDuration = femSimulationObject.node.animations[0].duration - 0.00001;
            mixer.setTime(weigth * clipsDuration);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mixer, femSimulationObjectState]);

    useEffect(() => {
        const group = objectRef.current;
        if (!group || !spin) return;
        group.matrixAutoUpdate = false;
        return () => {
            group.matrix.identity();
            group.matrixAutoUpdate = true;
            group.matrixWorldNeedsUpdate = true;
        };
    }, [spin]);

    useFrame(({ clock }) => {
        // (the mesh, its lines and its labels turn together: the supports and the loads stay)
        if (spin && objectRef.current) {
            const { node } = femSimulationObject;
            node.updateMatrix();
            objectRef.current.matrix.copy(femSpinMatrix(spin, clock.elapsedTime, node.matrix));
            objectRef.current.matrixWorldNeedsUpdate = true;
        }
        if (notDrawn) {
            if (objectRef.current) objectRef.current.visible = false;
        } else {
            if (blinking) {
                if (lastIntervalTime === 0) {
                    lastIntervalTime = clock.elapsedTime;
                }
                const deltaInterval = clock.elapsedTime - lastIntervalTime;
                if (deltaInterval <= 0.3) {
                    material.emissive = noEmitColor;
                    material.opacity = defOpacity * opacity;
                    material.transparent = defOpacity * opacity === 1 ? false : true;
                    material.needsUpdate = true;
                } else if (deltaInterval > 0.3 && deltaInterval <= 0.6) {
                    material.emissive = highlightColor;
                    material.opacity = 1;
                    material.needsUpdate = true;
                } else if (deltaInterval > 0.6) {
                    lastIntervalTime = clock.elapsedTime;
                }
            } else {
                // lit under the pointer only without a result: its light would change the colours of the result, whose
                // value the pointer shows
                if (femSimulationObjectState !== undefined && femSimulationObjectState.highlight && femSimulationResult === NONE_RESULT) {
                    if (objectRef.current) objectRef.current.visible = true;
                    material.opacity = 1;
                    material.emissive = highlightColor;
                    material.needsUpdate = true;
                } else {
                    if (objectRef.current) objectRef.current.visible = defaultVisibility(femSimulationObject.node);
                    material.emissive = noEmitColor;
                    material.opacity = defOpacity * opacity;
                    material.transparent = defOpacity * opacity === 1 ? false : true;
                    material.needsUpdate = true;
                }
            }
        }
    });

    useEffect(() => {
        if (drawnInPage) {
            // (a set of another model: its values are of other vertices)
            if (femResultData.set && !meshResult) return;
            if (onlyFemObjects && meshResult) setFemResultLoaded(true);
            const geometry = femSimulationObject.node.geometry;
            const { positions, values } = drawFemMesh(
                femResultData,
                meshIndex,
                femSimulationObject.originalGeometry,
                femSimulationObjectState,
                femSimulationResult,
                showFemSimulationDeformation ? Math.pow(10.0, femSimulationDefScale) : 0,
                femBarSize,
                Math.pow(10.0, femDiagramScale),
                femBarsAreLines,
                solidBars,
            );
            const count = positions.length / 3;
            // a strip keeps its values, which the pointer shows (femProbe.ts)
            if ((role === "diagram" || role === "coloured") && values) {
                const units = femResultUnits(femResultData, femSimulationResult);
                femSimulationObject.node.userData[FEM_PROBE] = {
                    field: femSimulationResult,
                    units,
                    values,
                    selectable: role === "coloured",
                } satisfies FemProbe;
            } else if (meshResult?.labels && meshResult.labelOf) {
                // the loads and the supports: what each is, under the pointer
                const index = meshResult.elemConnectivities.array;
                const labelOf = new Float32Array(index.length);
                for (let i = 0; i < index.length; i++) labelOf[i] = meshResult.labelOf[index[i] - 1] ?? 0;
                femSimulationObject.node.userData[FEM_PROBE] = { field: "", units: "", values: labelOf, labels: meshResult.labels } satisfies FemProbe;
            } else delete femSimulationObject.node.userData[FEM_PROBE];
            const lut = femSimulationGeneralInfo[femSimulationResult]?.resultLut;
            // (white, for a material of the model with the colours of its vertices)
            const colors = new Float32Array(positions.length).fill(1);
            // the values normalised to the colour scale: the GPU looks up their colours (femResultMaterial.ts)
            const normalized = new Float32Array(count);
            if (values && lut) {
                for (let i = 0; i < count; i++) normalized[i] = femNormalized(values[i], lut.minV, lut.maxV);
            }
            // (the reactions are arrows over a mesh without colours)
            const range = values ?? (chosenVector && meshResult && role === "plain" ? valuesOf(femResultData, meshIndex, chosenVector, femSimulationObjectState) : null);
            const [minValue, maxValue] = range ? rangeOf(range) : [NaN, NaN];
            const setAt = (value: number) => (prev: number[]) => {
                if (Object.is(prev[meshIndex], value)) return prev;
                const next = [...prev];
                next[meshIndex] = value;
                return next;
            };
            setFemMinValues(setAt(minValue));
            setFemMaxValues(setAt(maxValue));
            if (range) onFemRange?.(values ? femSimulationResult : chosenVector!, minValue, maxValue);
            // another number of vertices: every attribute changes with it
            if (geometry.attributes.position.count !== count) {
                geometry.dispose();
                for (const name of Object.keys(geometry.attributes)) geometry.deleteAttribute(name);
            }
            geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
            geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
            setFemValues(geometry, normalized, positions);
            geometry.computeVertexNormals();
            geometry.computeBoundingBox();
            geometry.computeBoundingSphere();
            if (meshRef.current) {
                meshRef.current.visible = showFemMesh && !notDrawn;
                if (meshRef.current.visible) {
                    meshRef.current.geometry.dispose();
                    meshRef.current.geometry = femWireframe(geometry, meshResult);
                }
            }
            onWorkersCompleted();
            return;
        }
        if (window.Worker && enableWebWorkes) {
            const times: number[] = [];
            times[0] = performance.now();
            if (onlyFemObjects && meshResult) {
                setFemResultLoaded(true);
            }
            if (
                (femSimulationResult === "None result" || !meshResult?.resultFields?.[femSimulationResult]) &&
                !(showFemSimulationDeformation && meshResult)
            ) {
                // it shows no values
                const without = (prev: number[]) => (Number.isFinite(prev[meshIndex]) ? Object.assign([...prev], { [meshIndex]: NaN }) : prev);
                setFemMinValues(without);
                setFemMaxValues(without);
                const currentPositions = new Float32Array(femSimulationObject.originalGeometry);
                femSimulationObject.node.geometry.setAttribute(
                    "position",
                    new THREE.BufferAttribute(currentPositions, 3),
                );

                if (meshRef.current) {
                    if (showFemMesh) {
                        const wireframeGeometry = femWireframe(femSimulationObject.node.geometry, meshResult);
                        meshRef.current.geometry = wireframeGeometry;
                        meshRef.current.visible = true;
                    } else meshRef.current.visible = false;
                }
            } else {
                if (
                    workers.length !== 0 &&
                    paramsSABMap &&
                    originaGeometrySAB &&
                    elemConnectivitiesSAB &&
                    lutRgbArraySABMap &&
                    femResultModalValueSABMap &&
                    femResultNodalValueSABMap
                ) {
                    try {
                        workersCompletedRef.current = false;
                        femResultCalcWorkersManager(
                            numWebWorkers,
                            logElapsedTime,
                            workers,
                            femSimulationResult,
                            deformationFields,
                            deformationSigns,
                            showFemSimulationDeformation,
                            femSimulationDefScale,
                            showFemMesh,
                            paramsSABMap as Map<string, SharedArrayBuffer>,
                            originaGeometrySAB as SharedArrayBuffer,
                            elemConnectivitiesSAB as SharedArrayBuffer,
                            lutRgbArraySABMap as Map<string, SharedArrayBuffer>,
                            femResultModalValueSABMap as Map<string, SharedArrayBuffer>,
                            femResultNodalValueSABMap as Map<string, SharedArrayBuffer>,
                            setFemMinValues,
                            setFemMaxValues,
                            femSimulationObject,
                            femSimulationObjectState,
                            meshIndex,
                            meshRef.current,
                            meshResult,
                            currentJobIdRef,
                            onWorkersCompleted,
                        );
                        currentJobIdRef.current++;
                    } catch (e: any) {
                        toast.error("Error calculating FEM results in web workers");
                    }
                }
            }
        } else {
            let startTime = 0;
            if (logElapsedTime) {
                startTime = Date.now();
            }
            let currentPositions: Float32Array;
            if (onlyFemObjects && meshResult) {
                setFemResultLoaded(true);
            }
            if (femSimulationResult === "None result" || !meshResult?.resultFields?.[femSimulationResult]) {
                currentPositions = femSimulationObject.originalGeometry;
            } else {
                const numberOfModes = meshResult.resultFields[femSimulationResult].numberOfModes;
                const lut = femSimulationGeneralInfo[femSimulationResult].resultLut;
                const normalized = new Float32Array(femSimulationObject.node.geometry.attributes.position.count);
                let femMinValue: any;
                let femMaxValue: any;

                for (let i = 0; i < femSimulationObject.node.geometry.attributes.position.count; i++) {
                    let totalcolorValue = 0;
                    for (let imode = 1; imode <= numberOfModes; imode++) {
                        let resultpath = `${femSimulationResult}__${imode}`;
                        let modalValue = 0.0;
                        if (
                            femSimulationObjectState.resultFieldModalValues[femSimulationResult] !== undefined &&
                            femSimulationObjectState.resultFieldModalValues[femSimulationResult][imode - 1] !==
                                undefined
                        ) {
                            modalValue =
                                femSimulationObjectState.resultFieldModalValues[femSimulationResult][imode - 1];
                        }
                        if (modalValue === 0.0) continue;
                        if (meshResult.resultFields[femSimulationResult].resultLocation === "OnNodes") {
                            const resultValues = meshResult.resultFields[femSimulationResult].modalValues[resultpath];
                            const inode = meshResult.elemConnectivities.array[i] - 1;
                            totalcolorValue += resultValues.array[inode] * modalValue;
                        } else if (meshResult.resultFields[femSimulationResult].resultLocation === "OnGaussPoints") {
                            const resultValues = meshResult.resultFields[femSimulationResult].modalValues[resultpath];
                            totalcolorValue += resultValues.array[i] * modalValue;
                        }
                    }

                    if (femMinValue === undefined) femMinValue = totalcolorValue;
                    if (totalcolorValue < femMinValue) femMinValue = totalcolorValue;
                    if (femMaxValue === undefined) femMaxValue = totalcolorValue;
                    if (totalcolorValue > femMaxValue) femMaxValue = totalcolorValue;

                    normalized[i] = femNormalized(totalcolorValue, lut.minV, lut.maxV);
                }

                setFemMinValues((prevFemMinValues: number[]) => {
                    const newFemMinValues = [...prevFemMinValues];
                    newFemMinValues[meshIndex] = femMinValue;
                    return newFemMinValues;
                });

                setFemMaxValues((prevFemMaxValues: number[]) => {
                    const newFemMaxValues = [...prevFemMaxValues];
                    newFemMaxValues[meshIndex] = femMaxValue;
                    return newFemMaxValues;
                });
                setFemValues(femSimulationObject.node.geometry, normalized, femSimulationObject.originalGeometry);
            }

            if (
                showFemSimulationDeformation &&
                deformationFields.length === 3 &&
                deformationFields.every((field) => meshResult?.resultFields?.[field])
            ) {
                const currentPositionArray = [];
                const deformationScale = Math.pow(10.0, femSimulationDefScale);
                for (let i = 0; i < femSimulationObject.node.geometry.attributes.position.count; i++) {
                    let currentCoordX = femSimulationObject.originalGeometry[i * 3];
                    let currentCoordY = femSimulationObject.originalGeometry[i * 3 + 1];
                    let currentCoordZ = femSimulationObject.originalGeometry[i * 3 + 2];
                    const inode = meshResult.elemConnectivities.array[i] - 1;

                    const numberOfModesDispX = meshResult.resultFields[deformationFields[0]].numberOfModes;
                    for (let imode = 1; imode <= numberOfModesDispX; imode++) {
                        let dispXPath = `${deformationFields[0]}__${imode}`;
                        const modalDispX = meshResult.resultFields[deformationFields[0]].modalValues[dispXPath];
                        const modalValueX =
                            deformationSigns[0] * femSimulationObjectState.resultFieldModalValues[deformationFields[0]][imode - 1];
                        currentCoordX += modalDispX.array[inode] * modalValueX * deformationScale;
                    }

                    const numberOfModesDispY = meshResult.resultFields[deformationFields[1]].numberOfModes;
                    for (let imode = 1; imode <= numberOfModesDispY; imode++) {
                        let dispYPath = `${deformationFields[1]}__${imode}`;
                        const modalDispY = meshResult.resultFields[deformationFields[1]].modalValues[dispYPath];
                        const modalValueY =
                            deformationSigns[1] * femSimulationObjectState.resultFieldModalValues[deformationFields[1]][imode - 1];
                        currentCoordZ += modalDispY.array[inode] * modalValueY * deformationScale;
                    }

                    const numberOfModesDispZ = meshResult.resultFields[deformationFields[2]].numberOfModes;
                    for (let imode = 1; imode <= numberOfModesDispZ; imode++) {
                        let dispZPath = `${deformationFields[2]}__${imode}`;
                        const modalDispZ = meshResult.resultFields[deformationFields[2]].modalValues[dispZPath];
                        const modalValueZ =
                            deformationSigns[2] * femSimulationObjectState.resultFieldModalValues[deformationFields[2]][imode - 1];
                        currentCoordY += modalDispZ.array[inode] * modalValueZ * deformationScale;
                    }

                    currentPositionArray.push(currentCoordX, currentCoordY, currentCoordZ);
                }
                currentPositions = new Float32Array(currentPositionArray);
            } else {
                currentPositions = femSimulationObject.originalGeometry;
            }

            femSimulationObject.node.geometry.setAttribute(
                "position",
                new THREE.BufferAttribute(new Float32Array(currentPositions), 3),
            );

            if (meshRef.current) {
                if (showFemMesh) {
                    const wireframeGeometry = femWireframe(femSimulationObject.node.geometry, meshResult);
                    meshRef.current.geometry = wireframeGeometry;
                    meshRef.current.visible = true;
                } else meshRef.current.visible = false;
            }

            if (logElapsedTime) {
                const endTime = Date.now();
                console.log(`Elapsed time using main thread: ${endTime - startTime}ms`);
            }
        }

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        meshResult,
        femSimulationResult,
        femSimulationStateString,
        femSimulationObjectState,
        showFemSimulationDeformation,
        femSimulationDefScale,
        // (the meshes that are not bars are not drawn again)
        role === "line" || widensBars(femResultData, meshIndex, femSimulationResult, solidBars) ? femBarSize : 0,
        role === "diagram" ? femDiagramScale : 0,
        femBarsAreLines,
        solidBars,
        showFemMesh,
        workers,
        paramsSABMap,
        originaGeometrySAB,
        elemConnectivitiesSAB,
        lutRgbArraySABMap,
        femResultModalValueSABMap,
        femResultNodalValueSABMap,
        enableWebWorkes,
        numWebWorkers,
        logElapsedTime,
        onWorkersCompleted,
        drawnInPage,
        notDrawn,
        femSimulationGeneralInfo,
        valuesLoaded,
        chosenVector,
    ]);

    // where each vertex is in the material (after the mesh is drawn, which may change its vertices)
    const textured = useRef<unknown[]>([]);
    useEffect(() => {
        if (!materialName) return;
        const { geometry } = femSimulationObject.node;
        const grain = femMaterialGrain(materialName);
        const from = [geometry, meshResult?.positions ?? femSimulationObject.originalGeometry, grain];
        if (from.every((x, i) => textured.current[i] === x) && geometry.getAttribute(FEM_TEXTURE)?.count === geometry.attributes.position.count) return;
        textured.current = from;
        setFemTexture(geometry, femSimulationObject.originalGeometry, meshResult, grain);
    }, [materialName, meshResult, femSimulationObject, workersCompleted]);

    return (
        <group ref={objectRef as React.MutableRefObject<THREE.Group>}>
            <mesh
                ref={
                    geometryRef as React.MutableRefObject<
                        THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>
                    >
                }
                castShadow
                receiveShadow
                material={material}
            >
                <primitive material={material} object={femSimulationObject.node}>
                    {showLocalAxes && !notDrawn && meshResult?.localX && (
                        <FemLocalAxes geometry={femSimulationObject.node.geometry} localX={meshResult.localX} drawn={workersCompleted} />
                    )}
                    {showLocalAxes && !notDrawn && meshResult?.barAxes && meshResult.rings && (
                        <FemLocalAxes
                            geometry={femSimulationObject.node.geometry}
                            bars={{ barAxes: meshResult.barAxes, rings: meshResult.rings, index: meshResult.elemConnectivities.array }}
                            drawn={workersCompleted}
                        />
                    )}
                    {!notDrawn && meshResult && vectors && vectors.split("|").map((result) => (
                        <FemVectors
                            key={result}
                            data={femResultData}
                            meshIndex={meshIndex}
                            state={femSimulationObjectState}
                            result={result}
                            geometry={femSimulationObject.node.geometry}
                            lut={result === chosenVector ? femSimulationGeneralInfo[result]?.resultLut : undefined}
                            drawn={workersCompleted}
                            valuesLoaded={valuesLoaded}
                        />
                    ))}
                </primitive>
            </mesh>
            <primitive ref={meshRef} object={femSimulationObject.wireFrameMesh} />
            {showFemMesh && femElemLabels.length > 0 && (
                <group>
                    {femElemLabels.map((label, index) => (
                        <ElemTooltip
                            key={`elem-${index + 1}-${workersCompleted}`}
                            elemId={label}
                            position={calcElemPosition(label) || new THREE.Vector3()}
                        />
                    ))}
                </group>
            )}
            {showFemMesh && femNodeLabels.length > 0 && (
                <group>
                    {femNodeLabels.map((label, index) => (
                        <NodeTooltip
                            key={`node-${index + 1}-${workersCompleted}`}
                            nodeId={label}
                            position={calcNodePosition(label) || new THREE.Vector3()}
                        />
                    ))}
                </group>
            )}
        </group>
    );
};

const areEqual = (prevProps: FemSimulationObjectProps, nextProps: FemSimulationObjectProps) => {
    return (
        prevProps.femSimulationObjectState !== undefined &&
        nextProps.femSimulationObjectState !== undefined &&
        prevProps.femSimulationGeneralInfo === nextProps.femSimulationGeneralInfo &&
        prevProps.femSimulationObjectState.highlight === nextProps.femSimulationObjectState.highlight &&
        prevProps.femSimulationObjectState.clipValue === nextProps.femSimulationObjectState.clipValue &&
        prevProps.femSimulationObjectState.resultFieldModalValues ===
            nextProps.femSimulationObjectState.resultFieldModalValues &&
        prevProps.femSimulationObjectState.femMix === nextProps.femSimulationObjectState.femMix &&
        prevProps.valuesLoaded === nextProps.valuesLoaded &&
        prevProps.blinking === nextProps.blinking &&
        prevProps.opacity === nextProps.opacity &&
        prevProps.hideObject === nextProps.hideObject &&
        prevProps.showFemMesh === nextProps.showFemMesh &&
        prevProps.femSimulationResult === nextProps.femSimulationResult &&
        prevProps.femSimulationStateString === nextProps.femSimulationStateString &&
        prevProps.showFemSimulationDeformation === nextProps.showFemSimulationDeformation &&
        prevProps.femBarSize === nextProps.femBarSize &&
        prevProps.femBarsAreLines === nextProps.femBarsAreLines &&
        prevProps.femDiagramScale === nextProps.femDiagramScale &&
        prevProps.femSimulationDefScale === nextProps.femSimulationDefScale &&
        prevProps.femResultData === nextProps.femResultData &&
        prevProps.femElemLabels === nextProps.femElemLabels &&
        prevProps.femNodeLabels === nextProps.femNodeLabels &&
        prevProps.showLocalAxes === nextProps.showLocalAxes &&
        prevProps.solidBars === nextProps.solidBars &&
        prevProps.materialName === nextProps.materialName &&
        prevProps.textureScale === nextProps.textureScale &&
        prevProps.vectors === nextProps.vectors &&
        prevProps.chosenVector === nextProps.chosenVector &&
        prevProps.color === nextProps.color &&
        prevProps.spin === nextProps.spin
    );
};

const FemSimulationObject = React.memo(FemSimulationObjectBase, areEqual);

interface FemSimulationObjectsProps {
    digitalTwinGltfData: IDigitalTwinGltfData;
    femResultData: any;
    femSimulationGeneralInfo: Record<string, IResultRenderInfo>;
    femSimulationObjects: IFemSimulationObject[];
    femSimulationObjectsOpacity: number;
    highlightAllFemSimulationObjects: boolean;
    hideAllFemSimulationObjects: boolean;
    // the loads and the supports: undefined, shown only when the bars are lines (an internal force is shown)
    showFemLoads?: boolean;
    showFemSupports?: boolean;
    // the forces and the moments of the reactions: hidden unless true
    showFemForceReactions?: boolean;
    showFemMomentReactions?: boolean;
    // a body that turns (the load spin) is drawn turning unless false
    showFemRotation?: boolean;
    femSimulationObjectsState: FemSimulationObjectState[];
    femSimulationResult: string;
    showFemAllMeshes: boolean;
    showFemSimulationDeformation: boolean;
    femSimulationDefScale: number;
    femBarSize: number;
    femDiagramScale: number;
    femSimulationObjectsVisibilityState: Record<string, FemSimObjectVisibilityState>;
    femElemLabels: number[];
    femNodeLabels: number[];
    setFemMinValues: React.Dispatch<React.SetStateAction<number[]>>;
    setFemMaxValues: React.Dispatch<React.SetStateAction<number[]>>;
    setFemResultLoaded: (femResultLoaded: boolean) => void;
    femResultNames: string[];
    enableWebWorkes: boolean;
    numWebWorkers: number;
    logElapsedTime: boolean;
    onlyFemObjects: boolean;
    onFemRange?: (result: string, low: number, high: number) => void;
}

const noSubscription = () => () => undefined;
const noVersion = () => 0;

const FemSimulationObjects: FC<FemSimulationObjectsProps> = ({
    digitalTwinGltfData,
    femResultData,
    femSimulationGeneralInfo,
    femSimulationObjects,
    femSimulationObjectsOpacity,
    highlightAllFemSimulationObjects,
    hideAllFemSimulationObjects,
    showFemLoads,
    showFemSupports,
    showFemForceReactions,
    showFemMomentReactions,
    showFemRotation,
    femSimulationObjectsState,
    femSimulationResult,
    showFemAllMeshes,
    showFemSimulationDeformation,
    femSimulationDefScale,
    femBarSize,
    femDiagramScale,
    femSimulationObjectsVisibilityState,
    femElemLabels,
    femNodeLabels,
    setFemMinValues,
    setFemMaxValues,
    setFemResultLoaded,
    femResultNames,
    enableWebWorkes,
    numWebWorkers,
    logElapsedTime,
    onlyFemObjects = false,
    onFemRange,
}) => {
    // the options and the result of each mesh
    const chosen = femSimulationObjects.map((obj, index) => {
        // (a new model: its options come a moment after its objects)
        const own = femSimulationObjectsVisibilityState[obj.collectionName];
        // the strips of the diagrams, the loads and the supports follow the options of the structure
        const owner = femSimulationObjects[ownerIndex(femResultData, index)]?.collectionName;
        const options = femSimulationObjectsVisibilityState[owner] ?? own;
        if (!options) return null;
        const all = availableResult(femResultData, femSimulationResult);
        const wanted = all === NONE_RESULT ? availableResult(femResultData, options.femSimulationResult) : all;
        // what is not a bar does not show the diagrams
        const result = femRole(femResultData, index, wanted) === "plain" ? NONE_RESULT : wanted;
        // the results drawn with arrows: the one chosen, and the reactions over any other
        const symbols = !!femResultData?.meshResults?.[index]?.symbols || !!femResultData?.meshResults?.[index]?.diagram;
        const chosenVector = !symbols && vectorOf(femResultData, wanted) ? wanted : undefined;
        const reactions = symbols ? [] : [...(showFemForceReactions ? reactionFields(femResultData, "reactions") : []), ...(showFemMomentReactions ? reactionFields(femResultData, "reaction_moments") : [])];
        const vectors = [...new Set([...(chosenVector ? [chosenVector] : []), ...reactions])];
        // (not while the values of a result chosen are loading)
        const solidBars = !!options.showBarSections && wanted === NONE_RESULT;
        return { options, result, chosenVector, vectors, solidBars };
    });
    // The values of a set of Parquet files come as they are needed (femSet.ts). Until those of other coefficients are
    // here, the mesh is drawn with the last ones
    const set: FemSet | undefined = femResultData?.set;
    useSyncExternalStore(set?.subscribe ?? noSubscription, set?.getVersion ?? noVersion);
    const wantedMix = set ? (femSimulationObjectsState.find((s) => s?.femMix)?.femMix ?? set.mix) : undefined;
    const deformed = showFemSimulationDeformation || chosen.some((s) => s?.options.showDeformation);
    const needed = set ? neededResults(femResultData, chosen.flatMap((s) => (s ? [s.result, ...s.vectors] : [])), deformed) : [];
    const neededKey = needed.join("|");
    useEffect(() => {
        if (set && wantedMix) set.need(neededKey ? neededKey.split("|") : [], wantedMix);
    }, [set, wantedMix, neededKey]);
    const lastDrawn = useRef<{ set: FemSet; mix: FemMix } | null>(null);
    const last = lastDrawn.current;
    const mix = !set || !wantedMix || set.has(needed, wantedMix) || last?.set !== set || !set.has(needed, last.mix) ? wantedMix : last.mix;
    const valuesLoaded = !set || !mix || set.has(needed, mix);
    useEffect(() => {
        if (set && mix && valuesLoaded) lastDrawn.current = { set, mix };
    }, [set, mix, valuesLoaded]);
    const objectsState = useMemo(
        () => (mix ? femSimulationObjectsState.map((s) => s && { ...s, femMix: mix }) : femSimulationObjectsState),
        [femSimulationObjectsState, mix],
    );
    // a result that cannot be given for these coefficients is not shown, and it is said why
    const problem = set && mix ? needed.map((r) => set.problem(r, mix)).find(Boolean) : withoutSpectrum(femResultData);
    useEffect(() => {
        if (problem) toast.warning(`FEM results: ${problem}`, { toastId: problem });
    }, [problem]);
    const given = (result: string) => !!set && !!mix && set.has([result], mix) && !set.problem(result, mix);
    const shown = !set || !mix
        ? chosen
        : chosen.map((s, index) => {
              if (!s) return s;
              const here = s.result === NONE_RESULT || (femResultData.meshResults[index]?.resultFields[s.result] && given(s.result));
              const vectors = s.vectors.filter((v) => femResultData.meshResults[index]?.resultFields[v] && given(v));
              return { ...s, result: here ? s.result : NONE_RESULT, vectors, chosenVector: s.chosenVector && vectors.includes(s.chosenVector) ? s.chosenVector : undefined };
          });
    // the bars drawn as lines: the loads and the supports go back to their axis (on the solid bars, on their surface)
    const spin = useMemo(() => (showFemRotation === false ? null : femSpinOf(femResultData)), [femResultData, showFemRotation]);
    const lines = shown.some((s, index) => s && femRole(femResultData, index, s.result, s.solidBars) === "line");
    const symbolShown = (index: number) => {
        const kind = femResultData?.meshResults?.[index]?.symbols;
        if (!kind) return true;
        if (!symbolsAct(femResultData, index, mix, femSimulationObjectsState[index])) return false;
        if (kind === "reactions") return !!showFemForceReactions;
        if (kind === "reaction_moments") return !!showFemMomentReactions;
        return (kind === "loads" ? showFemLoads : showFemSupports) ?? true;
    };
    return (
        <>
            {femSimulationObjects.map((obj, index) => {
                const s = shown[index];
                // (and its state, a moment after its objects too)
                if (!s || !objectsState[index]) return null;
                const { options, result, chosenVector, vectors, solidBars } = s;
                return (
                    <FemErrorBoundary key={obj.node.uuid} resetKey={femResultData}>
                    <FemSimulationObject
                        femSimulationGeneralInfo={femSimulationGeneralInfo}
                        femResultData={femResultData}
                        meshIndex={index}
                        femElemLabels={femElemLabels}
                        femNodeLabels={femNodeLabels}
                        femSimulationObject={obj}
                        valuesLoaded={valuesLoaded}
                        onFemRange={onFemRange}
                        femSimulationObjectState={objectsState[index]}
                        femSimulationStateString={JSON.stringify(objectsState[index])}
                        blinking={
                            highlightAllFemSimulationObjects ||
                            options.highlight
                        }
                        opacity={
                            femSimulationObjectsOpacity *
                            options.opacity
                        }
                        hideObject={
                            hideAllFemSimulationObjects || options.hide || !symbolShown(index)
                        }
                        showFemMesh={
                            // (not the loads nor the supports, nor the strips of the diagrams)
                            (showFemAllMeshes || options.showMesh) &&
                            !femResultData?.meshResults?.[index]?.symbols &&
                            !femResultData?.meshResults?.[index]?.diagram
                        }
                        showLocalAxes={!!options.showLocalAxes}
                        solidBars={solidBars}
                        vectors={vectors.join("|")}
                        chosenVector={chosenVector}
                        // (the loads and the supports keep theirs)
                        color={femResultData?.meshResults?.[index]?.symbols ? undefined : options.color}
                        materialName={!femResultData?.meshResults?.[index]?.symbols && isFemMaterial(options.material) ? options.material : undefined}
                        textureScale={options.textureScale}
                        femSimulationResult={result}
                        showFemSimulationDeformation={
                            showFemSimulationDeformation ||
                            options.showDeformation
                        }
                        femSimulationDefScale={femSimulationDefScale}
                        femBarSize={femBarSize}
                        femBarsAreLines={!!femResultData?.meshResults?.[index]?.symbols && lines}
                        femDiagramScale={femDiagramScale}
                        setFemMinValues={setFemMinValues}
                        setFemMaxValues={setFemMaxValues}
                        setFemResultLoaded={setFemResultLoaded}
                        femResultNames={femResultNames}
                        enableWebWorkes={enableWebWorkes}
                        numWebWorkers={numWebWorkers}
                        logElapsedTime={logElapsedTime}
                        onlyFemObjects={onlyFemObjects}
                        spin={femResultData?.meshResults?.[index]?.symbols ? null : spin}
                    />
                    </FemErrorBoundary>
                );
            })}
        </>
    );
};

export default FemSimulationObjects;

