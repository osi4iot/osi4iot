declare function postMessage(message: any, transfer?: Transferable[] | undefined): void;

const calFemResultwithSAB = () => {
    // the value normalised to the colour scale (0 at its minimum, 1 at its maximum): the GPU looks up its colour in
    // each pixel (Objects/femResultMaterial.ts, femNormalized)
    const normalized = (value: number, minV: number, maxV: number) => {
        if (!(maxV > minV)) return 0;
        const a = (value - minV) / (maxV - minV);
        return a <= 0 || a !== a ? 0 : a >= 1 ? 1 : a;
    };
    let currentJobId = 0;
    let cancelPrevious = false;

    // eslint-disable-next-line no-restricted-globals
    self.onmessage = (event: MessageEvent<any>) => {
        const {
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
        } = event.data;
        const jobId = generalData.jobId;
        if (jobId !== currentJobId) {
            cancelPrevious = true;
        }
        const initialIndex = generalData.initialIndex;
        const finalIndex = generalData.finalIndex;
        const femSimulationDefScale = generalData.femSimulationDefScale;
        const [signX, signY, signZ]: number[] = generalData.deformationSigns ?? [1, 1, 1];
        const resultType = generalData.resultType;
        const count = generalData.count;
        const paramsArray = new Float32Array(paramsBuffer);
        const resultLocation: number = paramsArray[0]; //0:  "OnNodes", 1: "OnGaussPoints"
        const minV: number = paramsArray[1];
        const maxV: number = paramsArray[2];

        const originalGeometry = new Float32Array(originalGeometryBuffer);
        const elemConnectivities = new Float32Array(elemConnectivitiesBuffer);
        const resultFieldModalValues = new Float32Array(resultFieldModalValuesBuffer);
        const dispXModalValues = new Float32Array(dispXModalValuesBuffer);
        const dispYModalValues = new Float32Array(dispYModalValuesBuffer);
        const dispZModalValues = new Float32Array(dispZModalValuesBuffer);
        const resultNodalValues = new Float32Array(resultNodalValuesBuffer);
        const dispXNodalValues = new Float32Array(dispXNodalValuesBuffer);
        const dispYNodalValues = new Float32Array(dispYNodalValuesBuffer);
        const dispZNodalValues = new Float32Array(dispZNodalValuesBuffer);

        let currentJobArray: Float32Array;
        let resultValues: Float32Array;
        let currentPositions = new Float32Array((finalIndex - initialIndex) * 3);
        let MinMaxValues: Float32Array;

        const values: number[] = [];
        let femMinValue: any;
        let femMaxValue: any;
        let numberOfModes = resultFieldModalValues.length;
        if (resultType === 2) {
            numberOfModes = dispXModalValues.length;
        }
        const currentPositionArray: number[] = [];

        let ipos = 0;
        for (let i = initialIndex; i < finalIndex; i++) {
            if (cancelPrevious) {
                const currentJobArray = new Float32Array([currentJobId]);
                const result = {
                    buffer0: currentJobArray.buffer,
                };
                currentJobId++;
                postMessage(result, [currentJobArray.buffer]);
                return;
            }
            if (resultType === 1 || resultType === 3) {
                let totalcolorValue = 0;
                for (let imode = 1; imode <= numberOfModes; imode++) {
                    const modalValue = resultFieldModalValues[imode - 1];
                    if (modalValue === 0.0) continue;
                    if (resultLocation === 0) {
                        //"OnNodes"
                        const inode = elemConnectivities[i] - 1;
                        const resultValue = resultNodalValues[inode + (imode - 1) * count];
                        totalcolorValue += resultValue * modalValue;
                    } else if (resultLocation === 1) {
                        //"OnGaussPoints"
                        totalcolorValue += resultNodalValues[i + (imode - 1) * count] * modalValue;
                    }
                }

                if (femMinValue === undefined) femMinValue = totalcolorValue;
                if (totalcolorValue < femMinValue) femMinValue = totalcolorValue;
                if (femMaxValue === undefined) femMaxValue = totalcolorValue;
                if (totalcolorValue > femMaxValue) femMaxValue = totalcolorValue;

                values[ipos] = normalized(totalcolorValue, minV, maxV);
            }

            if (resultType === 2 || resultType === 3) {
                const deformationScale = Math.pow(10.0, femSimulationDefScale);
                let currentCoordX = originalGeometry[i * 3];
                let currentCoordY = originalGeometry[i * 3 + 1];
                let currentCoordZ = originalGeometry[i * 3 + 2];
                const inode = elemConnectivities[i] - 1;

                for (let imode = 1; imode <= numberOfModes; imode++) {
                    const nodalDispX = dispXNodalValues[(imode - 1) * count + inode];
                    const modalValueX = dispXModalValues[imode - 1];
                    currentCoordX += signX * nodalDispX * modalValueX * deformationScale;

                    const nodalDispY = dispYNodalValues[(imode - 1) * count + inode];
                    const modalValueY = dispYModalValues[imode - 1];
                    currentCoordZ += signY * nodalDispY * modalValueY * deformationScale;

                    const nodalDispZ = dispZNodalValues[(imode - 1) * count + inode];
                    const modalValueZ = dispZModalValues[imode - 1];
                    currentCoordY += signZ * nodalDispZ * modalValueZ * deformationScale;
                }

                currentPositionArray.push(currentCoordX, currentCoordY, currentCoordZ);
                if (i === finalIndex - 1) {
                    currentPositions.set(currentPositionArray);
                }
            }
            ++ipos;
        }

        currentJobArray = new Float32Array([currentJobId]);
        MinMaxValues = new Float32Array([femMinValue, femMaxValue]);
        resultValues = new Float32Array(values);

        const result = {
            buffer0: currentJobArray.buffer,
            buffer1: MinMaxValues.buffer,
            buffer2: resultValues.buffer,
            buffer3: currentPositions.buffer,
        };
        
        postMessage(result, [
            currentJobArray.buffer,
            MinMaxValues.buffer,
            resultValues.buffer,
            currentPositions.buffer,
        ]);
        currentJobId++;
    };
};

let code = calFemResultwithSAB.toString();
code = code.substring(code.indexOf("{") + 1, code.lastIndexOf("}"));

const blob = new Blob([code], { type: "application/javascript" });
const calFemResultwithSABCode = URL.createObjectURL(blob);

export default calFemResultwithSABCode;
