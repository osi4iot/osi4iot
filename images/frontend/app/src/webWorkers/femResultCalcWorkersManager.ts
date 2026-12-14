import * as THREE from "three";
import { toast } from "react-toastify";
import { IFemSimulationObject } from "../components/PlatformAssistant/DigitalTwin3DViewer/Main/Model";
import { femWireframe, modalValuesOf } from "../components/PlatformAssistant/DigitalTwin3DViewer/Objects/femDisplay";
import { setFemValues } from "../components/PlatformAssistant/DigitalTwin3DViewer/Objects/femCurved";
import { FemSimulationObjectState } from "../components/PlatformAssistant/DigitalTwin3DViewer/ViewerTools/ViewerUtils";

const femResultCalcWorkersManager = (
    numWorkers: number,
    logElapsedTime: boolean,
    workers: Worker[],
    femSimulationResult: string,
    deformationFields: string[],
    // the sign of each deformation field (femDisplay.ts, deformationSignsOf)
    deformationSigns: number[],
    showFemSimulationDeformation: boolean,
    femSimulationDefScale: number,
    showFemMesh: boolean,
    paramsSABMap: Map<string, SharedArrayBuffer>,
    originaGeometrySAB: SharedArrayBuffer,
    elemConnectivitiesSAB: SharedArrayBuffer,
    lutRgbArraySABMap: Map<string, SharedArrayBuffer>,
    femResultModalValueSABMap: Map<string, SharedArrayBuffer>,
    femResultNodalValueSABMap: Map<string, SharedArrayBuffer>,
    setFemMinValues: React.Dispatch<React.SetStateAction<number[]>>,
    setFemMaxValues: React.Dispatch<React.SetStateAction<number[]>>,
    femSimulationObject: IFemSimulationObject,
    femSimulationObjectState: FemSimulationObjectState,
    meshIndex: number,
    meshRefCurrent: any,
    meshResult: any,
    currentJobIdRef: React.MutableRefObject<number>,
    onWorkersCompleted: () => void
) => {
    let startTime: number = 0;
    if (logElapsedTime) startTime = Date.now();
    const paramsBuffer = paramsSABMap.get(femSimulationResult);
    const originalGeometryBuffer = originaGeometrySAB;
    const elemConnectivitiesBuffer = elemConnectivitiesSAB;
    const resultFieldModalValuesBuffer = femResultModalValueSABMap.get(femSimulationResult);
    const dispXModalValuesBuffer = femResultModalValueSABMap.get(deformationFields[0]);
    const dispYModalValuesBuffer = femResultModalValueSABMap.get(deformationFields[1]);
    const dispZModalValuesBuffer = femResultModalValueSABMap.get(deformationFields[2]);
    const resultNodalValuesBuffer = femResultNodalValueSABMap.get(femSimulationResult);
    const dispXNodalValuesBuffer = femResultNodalValueSABMap.get(deformationFields[0]);
    const dispYNodalValuesBuffer = femResultNodalValueSABMap.get(deformationFields[1]);
    const dispZNodalValuesBuffer = femResultNodalValueSABMap.get(deformationFields[2]);

    const count = femSimulationObject.node.geometry.attributes.position.count;
    const interval = Math.round(count / numWorkers);
    const MinValuesArray: number[] = [];
    const MaxValuesArray: number[] = [];
    // the value of each vertex normalised to the colour scale (Objects/femResultMaterial.ts)
    const resultValues = new Float32Array(count);
    const originalGeometry = new Float32Array(originalGeometryBuffer);
    let currentPositions = new Float32Array(originalGeometry);
    let resultType = 1;
    if (femSimulationResult !== "None result" && meshResult) {
        resultType = 1;
        if (showFemSimulationDeformation) resultType = 3;
    } else {
        // (the deformation needs the results of this mesh)
        if (showFemSimulationDeformation && meshResult) resultType = 2;
    }

    if (resultType === 1 || resultType === 3) {
        const resultFieldModalValuesAB = new Float32Array(resultFieldModalValuesBuffer as SharedArrayBuffer);
        resultFieldModalValuesAB.set(modalValuesOf(femSimulationObjectState, meshResult, femSimulationResult));
    }

    if (resultType === 2 || resultType === 3) {
        const dispXModalValuesAB = new Float32Array(dispXModalValuesBuffer as SharedArrayBuffer);
        dispXModalValuesAB.set(modalValuesOf(femSimulationObjectState, meshResult, deformationFields[0]));
        const dispYModalValuesAB = new Float32Array(dispYModalValuesBuffer as SharedArrayBuffer);
        dispYModalValuesAB.set(modalValuesOf(femSimulationObjectState, meshResult, deformationFields[1]));
        const dispZModalValuesAB = new Float32Array(dispZModalValuesBuffer as SharedArrayBuffer);
        dispZModalValuesAB.set(modalValuesOf(femSimulationObjectState, meshResult, deformationFields[2]));
    }

    let numWorkerCompleted = 0;
    const currentJobId = currentJobIdRef.current;
    for (let iworker = 1; iworker <= numWorkers; ++iworker) {
        const initialIndex = (iworker - 1) * interval;
        let finalIndex = iworker * interval;
        if (iworker === numWorkers) finalIndex = count;

        const generalData = {
            jobId: currentJobId,
            initialIndex,
            finalIndex,
            femSimulationDefScale,
            deformationSigns,
            resultType,
            count,
            iworker,
        };

        const message = {
            generalData,
            paramsBuffer,
            originalGeometryBuffer,
            elemConnectivitiesBuffer,
            resultFieldModalValuesBuffer,
            dispXModalValuesBuffer,
            dispYModalValuesBuffer,
            dispZModalValuesBuffer,
            resultNodalValuesBuffer,
            dispXNodalValuesBuffer,
            dispYNodalValuesBuffer,
            dispZNodalValuesBuffer,
        };

        workers[iworker - 1].postMessage(message);

        // eslint-disable-next-line no-loop-func
        workers[iworker - 1].onmessage = (e: MessageEvent<string>) => {
            const { buffer0, buffer1, buffer2, buffer3 } = e.data as any;

            const currentJobArray = new Float32Array(buffer0);
            const jobId = currentJobArray[0];
            if (currentJobId !== jobId) {
                return;
            }
            numWorkerCompleted++;

            if (resultType === 1 || resultType === 3) {
                const MinMaxValues = new Float32Array(buffer1);
                MinValuesArray.push(MinMaxValues[0]);
                MaxValuesArray.push(MinMaxValues[1]);
                const resultValues_i = new Float32Array(buffer2);
                resultValues.set(resultValues_i, initialIndex);
                if (numWorkerCompleted === numWorkers) {
                    let minValue = MinValuesArray[0];
                    let maxValue = MaxValuesArray[0];
                    for (let i = 1; i < numWorkers; ++i) {
                        if (MinValuesArray[i] < minValue) minValue = MinValuesArray[i];
                        if (MaxValuesArray[i] > maxValue) maxValue = MaxValuesArray[i];
                    }
                    setFemMinValues((prevFemMinValues: number[]) => {
                        const newFemMinValues = [...prevFemMinValues];
                        newFemMinValues[meshIndex] = minValue;
                        return newFemMinValues;
                    });

                    setFemMaxValues((prevFemMaxValues: number[]) => {
                        const newFemMaxValues = [...prevFemMaxValues];
                        newFemMaxValues[meshIndex] = maxValue;
                        return newFemMaxValues;
                    });
                    setFemValues(femSimulationObject.node.geometry, resultValues, femSimulationObject.originalGeometry);
                }
            }

            if (resultType === 2 || resultType === 3) {
                const currentPositions_i = new Float32Array(buffer3);
                currentPositions.set(currentPositions_i, initialIndex * 3);
            }

            if (numWorkerCompleted === numWorkers) {
                femSimulationObject.node.geometry.setAttribute(
                    "position",
                    new THREE.BufferAttribute(currentPositions, 3)
                );
                if (meshRefCurrent) {
                    if (showFemMesh) {
                        const wireframeGeometry = femWireframe(femSimulationObject.node.geometry, meshResult);
                        meshRefCurrent.geometry = wireframeGeometry;
                        meshRefCurrent.visible = true;
                    } else meshRefCurrent.visible = false;
                }

                if (onWorkersCompleted) {
                    setTimeout(() => {
                        onWorkersCompleted();
                    }, 0);
                }
            }

            if (logElapsedTime && numWorkerCompleted === numWorkers) {
                const endTime = Date.now();
                console.log(`Elapsed time with ${numWorkers} workers: ${endTime - startTime}ms`);
            }
        };
        workers[iworker - 1].onerror = (event: ErrorEvent) => {
            const errorMessage = `Error in fem result calculation for worker ${iworker}`;
            toast.warning(errorMessage);
        };
    }
};

export default femResultCalcWorkersManager;
