// The results of a FEM mesh that are drawn with arrows (femVectors.ts), over the mesh as it is drawn (deformed too): the
// reactions as solid arrows with their tip at the node (a moment with two heads, by the rule of the right hand), and the
// principal directions of the shells as lines. They are not under the pointer.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type Lut from "../Utils/Lut";
import { FC, useEffect, useMemo } from "react";
import { vectorOf, type FemMeshState, type FemResultData } from "./femDisplay";
import { femNormalized } from "./femResultMaterial";
import { nodalArrows, principalSegments } from "./femVectors";

// the colours of the reactions of go.fem (pipelines fem/viewer.go)
const COLORS = { force: new THREE.Color().setRGB(0.15, 0.7, 0.3), moment: new THREE.Color().setRGB(0.62, 0.3, 0.85) };
// the length of the largest arrow, from the size of the model
const LARGEST = 0.1;

// an arrow of length 1 along +y, with its tip at the origin
const arrowGeometry = (double: boolean): THREE.BufferGeometry => {
    const heads = double ? [0, 0.2] : [0];
    const parts: THREE.BufferGeometry[] = heads.map((back) => new THREE.ConeGeometry(0.07, 0.24, 12).translate(0, -0.12 - back, 0));
    const shaft = 0.8 - heads[heads.length - 1];
    parts.push(new THREE.CylinderGeometry(0.022, 0.022, shaft, 8).translate(0, -1 + shaft / 2, 0));
    const out = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());
    return out;
};

interface Props {
    data: FemResultData;
    meshIndex: number;
    state: FemMeshState | undefined;
    result: string;
    geometry: THREE.BufferGeometry;
    // the colour scale, when it is the result shown
    lut?: Lut;
    // changes when the mesh has been drawn again
    drawn: unknown;
    valuesLoaded: boolean;
}

const FemVectors: FC<Props> = ({ data, meshIndex, state, result, geometry, lut, drawn, valuesLoaded }) => {
    const object = useMemo<THREE.Mesh | THREE.LineSegments | null>(() => {
        const positions = geometry.attributes.position?.array as ArrayLike<number> | undefined;
        const kind = vectorOf(data, result)?.kind;
        if (!positions || !kind) return null;
        if (kind === "principalMax" || kind === "principalMin") {
            const points = principalSegments(data, meshIndex, result, state, positions);
            if (points.length === 0) return null;
            const g = new THREE.BufferGeometry();
            g.setAttribute("position", new THREE.BufferAttribute(points, 3));
            const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x101010 }));
            lines.raycast = () => undefined;
            return lines;
        }
        const arrows = nodalArrows(data, meshIndex, result, state, positions);
        if (arrows.length === 0) return null;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        const size = LARGEST * geometry.boundingBox!.getSize(new THREE.Vector3()).length();
        // (the largest of the model, so that the arrows of its meshes can be compared)
        const top = data.metadata.resultFields.find((f) => f.resultName === result)?.maxValue;
        const largest = arrows.reduce((most, a) => Math.max(most, a.size), top && Number.isFinite(top) ? top : 0);
        const mesh = new THREE.InstancedMesh(arrowGeometry(kind === "moment"), new THREE.MeshStandardMaterial({ roughness: 0.6 }), arrows.length);
        const up = new THREE.Vector3(0, 1, 0);
        const matrix = new THREE.Matrix4();
        const turn = new THREE.Quaternion();
        arrows.forEach((a, i) => {
            turn.setFromUnitVectors(up, new THREE.Vector3(...a.direction));
            const l = size * (0.35 + (0.65 * a.size) / largest);
            mesh.setMatrixAt(i, matrix.compose(new THREE.Vector3(...a.at), turn, new THREE.Vector3(l, l, l)));
            mesh.setColorAt(i, lut ? lut.lut[Math.round(femNormalized(a.size, lut.minV, lut.maxV) * (lut.lut.length - 1))] : COLORS[kind]);
        });
        // (the arrows go out of the box of the one that is instanced)
        mesh.frustumCulled = false;
        mesh.raycast = () => undefined;
        return mesh;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [data, meshIndex, state, result, geometry, lut, drawn, valuesLoaded]);
    useEffect(
        () => () => {
            object?.geometry.dispose();
            (object?.material as THREE.Material | undefined)?.dispose();
            (object as THREE.InstancedMesh | null)?.dispose?.();
        },
        [object],
    );
    return object && <primitive object={object} />;
};

export default FemVectors;
