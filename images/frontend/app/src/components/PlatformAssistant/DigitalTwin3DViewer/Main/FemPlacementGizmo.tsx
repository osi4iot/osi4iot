// The handles that move, turn or scale the FEM model in its scene (femScene.ts): they hold an empty object where the
// placement is, and each change of it is a new placement (shown at once; saved with the fields of the model's settings)
import { FC, MutableRefObject, useLayoutEffect, useMemo } from "react";
import * as THREE from "three";
import { TransformControls } from "@react-three/drei";
import type { FemPlacement } from "../Workspace/workspaceLayout";
import { femPlacementMatrix, femPlacementOf } from "./femScene";

export type FemGizmoMode = "translate" | "rotate" | "scale";

interface FemPlacementGizmoProps {
    placement: FemPlacement;
    mode: FemGizmoMode;
    onChange: (placement: FemPlacement) => void;
    // the camera's controls: still while the handles are dragged
    controlsRef?: MutableRefObject<{ enabled: boolean } | null>;
}

const FemPlacementGizmo: FC<FemPlacementGizmoProps> = ({ placement, mode, onChange, controlsRef }) => {
    const handle = useMemo(() => new THREE.Object3D(), []);
    // the handles follow the placement (also when the fields change it)
    useLayoutEffect(() => {
        femPlacementMatrix(placement).decompose(handle.position, handle.quaternion, handle.scale);
        handle.updateMatrix();
    }, [placement, handle]);
    return (
        <>
            <primitive object={handle} />
            <TransformControls
                object={handle}
                mode={mode}
                space="world"
                onMouseDown={() => {
                    if (controlsRef?.current) controlsRef.current.enabled = false;
                }}
                onMouseUp={() => {
                    if (controlsRef?.current) controlsRef.current.enabled = true;
                }}
                onObjectChange={() => {
                    // a uniform scale: the handles of one axis scale all of them
                    if (mode === "scale") {
                        const s = (handle.scale.x + handle.scale.y + handle.scale.z) / 3;
                        handle.scale.set(s, s, s);
                    }
                    handle.updateMatrix();
                    onChange(femPlacementOf(handle.matrix));
                }}
            />
        </>
    );
};

export default FemPlacementGizmo;
