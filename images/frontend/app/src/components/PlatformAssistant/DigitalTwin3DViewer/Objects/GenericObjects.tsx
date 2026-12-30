import * as THREE from "three";
import { clipWeight } from "../Utils/clipWeight";
import React, { FC, useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { toast } from "react-toastify";
import {
    defaultOpacity,
    defaultVisibility,
    GenericObjectState,
    isBackdrop,
    ObjectVisibilityState,
} from "../ViewerTools/ViewerUtils";
import { IGenericObject } from "../Main/Model";
import { changeMaterialPropRecursively } from "../../../../tools/tools";
import { IThreeMesh } from "../Types/threeInterfaces";
import { useMeshLines } from "./meshLines";


interface GenericObjectProps {
    obj: IThreeMesh;
    blinking: boolean;
    opacity: number;
    showDeepObjects: boolean;
    visible: boolean;
    showMesh: boolean;
    genericObjectState: GenericObjectState;
    genericObjectStateString: string;
}

const highlightColor = new THREE.Color(0x00ff00);
const noEmitColor = new THREE.Color(0, 0, 0);

const GenericObjectBase: FC<GenericObjectProps> = ({
    obj,
    blinking,
    opacity = 1,
    visible = true,
    showDeepObjects = false,
    showMesh,
    genericObjectState,
    genericObjectStateString,
}) => {
    const lines = useMeshLines(obj, showMesh);
    // a wall around the rest of the model (isBackdrop): it gives no shadow, and stays translucent when it is highlighted
    const backdrop = isBackdrop(obj);
    const meshRef =
        useRef<THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.MeshLambertMaterial | THREE.Material[]>>(null);

    const material = obj.material;

    const defOpacity = defaultOpacity(obj);
    const recursiveTransparency = obj.userData.recursiveTransparency;
    if (recursiveTransparency === undefined || recursiveTransparency === "true") {
        // La transparencia propia de los materiales glTF (BLEND) se conserva en changeMaterialPropRecursively;
        // aquí solo se activa cuando el usuario baja la opacidad.
        const isTransparent = defOpacity * opacity < 1;
        changeMaterialPropRecursively(obj, "transparent", isTransparent);
        changeMaterialPropRecursively(obj, "depthWrite", !showDeepObjects);
    }

    let lastIntervalTime = 0;
    const [mixer, setMixer] = useState<THREE.AnimationMixer | null>(null);
    const [clipsDuration, setClipsDuration] = useState(0);

    useEffect(() => {
        if (obj.animations.length !== 0 && !(obj.animations as any).includes(undefined) && meshRef.current) {
            const mixer = new THREE.AnimationMixer(meshRef.current as any);
            obj.animations.forEach((clip) => mixer.clipAction(clip).play());
            const clipsDuration = obj.animations[0].duration - 0.00001;
            setClipsDuration(clipsDuration);
            setMixer(mixer);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [obj.animations, meshRef]);

    useEffect(() => {
        if (obj.userData.animationType && obj.userData.animationType === "customEndless") {
            try {
                const mixer = new THREE.AnimationMixer(obj);
                const time = obj.userData.clipTime;
                const lastIndex = obj.userData.clipTime.length - 1;
                const clipDuration = obj.userData.clipTime[lastIndex];
                const properties = Object.keys(obj.userData.clipValues);
                for (const key of properties) {
                    const trackName = `.${key}`;
                    const clipName = `Action_${obj.name}_${key}`;
                    const values = obj.userData.clipValues[key];
                    const customTrack = new THREE.NumberKeyframeTrack(trackName, time, values);
                    var customClip = new THREE.AnimationClip(clipName, clipDuration, [customTrack]);
                    mixer.clipAction(customClip).play();
                }
                setClipsDuration(clipDuration);
                setMixer(mixer);
            } catch (error: any) {
                toast.error("Error in custom endless animation: ", error.message);
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [obj]);

    useEffect(() => {
        if (
            mixer &&
            clipsDuration &&
            genericObjectState.clipValue !== null &&
            obj.userData.animationType &&
            obj.userData.animationType === "blenderTemporary"
        ) {
            const maxValue = obj.userData.clipMaxValue;
            const minValue = obj.userData.clipMinValue;
            const weigth = clipWeight(genericObjectState.clipValue, minValue, maxValue);
            const clipsDuration = obj.animations[0].duration - 0.00001;
            mixer.setTime(weigth * clipsDuration);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mixer, genericObjectState.clipValue]);

    useFrame(({ clock }, delta) => {
        if (
            obj.blenderAnimationTypes.includes("blenderEndless") ||
            (obj.userData.animationType && obj.userData.animationType === "customEndless")
        ) {
            let newDelta = delta;
            if (genericObjectState.clipValue !== null) {
                newDelta = delta * genericObjectState.clipValue;
            }
            mixer?.update(newDelta);
        }
        if (visible) {
            if (blinking) {
                if (lastIntervalTime === 0) {
                    lastIntervalTime = clock.elapsedTime;
                }
                const deltaInterval = clock.elapsedTime - lastIntervalTime;
                if (deltaInterval <= 0.3) {
                    changeMaterialPropRecursively(obj, "emissive", noEmitColor);
                    changeMaterialPropRecursively(obj, "opacity", defOpacity * opacity);
                } else if (deltaInterval > 0.3 && deltaInterval <= 0.6) {
                    changeMaterialPropRecursively(obj, "emissive", highlightColor);
                    changeMaterialPropRecursively(obj, "opacity", backdrop ? defOpacity * opacity : 1.0);
                } else if (deltaInterval > 0.6) {
                    lastIntervalTime = clock.elapsedTime;
                }
            } else {
                if (genericObjectState.highlight) {
                    if (meshRef.current) meshRef.current.visible = true;
                    changeMaterialPropRecursively(obj, "emissive", highlightColor);
                    changeMaterialPropRecursively(obj, "opacity", backdrop ? defOpacity * opacity : 1.0);
                } else {
                    if (meshRef.current) meshRef.current.visible = defaultVisibility(obj);
                    changeMaterialPropRecursively(obj, "emissive", noEmitColor);
                    changeMaterialPropRecursively(obj, "opacity", defOpacity * opacity);

                    if (recursiveTransparency === undefined || recursiveTransparency === "true") {
                        const isTransparent = defOpacity * opacity < 1;
                        changeMaterialPropRecursively(obj, "transparent", isTransparent);
                        changeMaterialPropRecursively(obj, "depthWrite", !showDeepObjects);
                    }
                }
            }
        } else {
            if (meshRef.current) meshRef.current.visible = visible;
        }
    });

    const model = obj.type === "Group" ||
        obj.animations.length !== 0 ||
        obj.customAnimationObjectNames.length !== 0 ||
        obj.children.length !== 0 ? (
        <mesh ref={meshRef as React.MutableRefObject<IThreeMesh>} castShadow receiveShadow material={material}>
            <primitive material={material} object={obj} />
        </mesh>
    ) : (
        // Se dibuja el objeto original del glTF (no una copia de su geometría): así conserva
        // morph targets, esqueleto y nombre (necesario para enlazar sus animaciones).
        <primitive
            ref={meshRef as React.MutableRefObject<IThreeMesh>}
            object={obj}
            castShadow={!backdrop}
            receiveShadow={!backdrop}
        />
    );

    return (
        <>
            {model}
            {lines && <primitive object={lines} />}
        </>
    );
};

const areEqual = (prevProps: GenericObjectProps, nextProps: GenericObjectProps) => {
    return (
        prevProps.blinking === nextProps.blinking &&
        prevProps.opacity === nextProps.opacity &&
        prevProps.showDeepObjects === nextProps.showDeepObjects &&
        prevProps.visible === nextProps.visible &&
        prevProps.showMesh === nextProps.showMesh &&
        prevProps.genericObjectState.highlight === nextProps.genericObjectState.highlight &&
        prevProps.genericObjectState.clipValue === nextProps.genericObjectState.clipValue &&
        prevProps.genericObjectStateString === nextProps.genericObjectStateString
    );
};

const GenericObject = React.memo(GenericObjectBase, areEqual);

interface GenericObjectsProps {
    genericObjects: IGenericObject[];
    genericObjectsOpacity: number;
    genericObjectsShowDeepObjects: boolean;
    highlightAllGenericObjects: boolean;
    hideAllGenericObjects: boolean;
    showAllGenericObjectsMesh?: boolean;
    genericObjectsState: Record<string, GenericObjectState>;
    genericObjectsVisibilityState: Record<string, ObjectVisibilityState>;
}

const GenericObjects: FC<GenericObjectsProps> = ({
    genericObjects,
    genericObjectsOpacity = 1,
    genericObjectsShowDeepObjects = false,
    highlightAllGenericObjects,
    hideAllGenericObjects,
    showAllGenericObjectsMesh = false,
    genericObjectsState,
    genericObjectsVisibilityState,
}) => {
    return (
        <>
            {genericObjects.map((obj, index) => {
                // a new model: its objects come a moment before their state (by name) and options; drawn once they have them
                if (!genericObjectsState[obj.node.name] || !genericObjectsVisibilityState[obj.collectionName]) return null;
                let showDeepObjects = false;
                if (genericObjectsShowDeepObjects) {
                    showDeepObjects = true;
                } else {
                    if (genericObjectsVisibilityState[obj.collectionName].showDeepObjects ?? false) {
                        showDeepObjects = true;
                    }
                }
                return (
                    <GenericObject
                        key={obj.node.uuid}
                        obj={obj.node}
                        blinking={
                            highlightAllGenericObjects || genericObjectsVisibilityState[obj.collectionName].highlight
                        }
                        opacity={genericObjectsOpacity * genericObjectsVisibilityState[obj.collectionName].opacity}
                        visible={!(genericObjectsVisibilityState[obj.collectionName].hide || hideAllGenericObjects)}
                        showMesh={showAllGenericObjectsMesh || !!genericObjectsVisibilityState[obj.collectionName].showMesh}
                        showDeepObjects={showDeepObjects}
                        genericObjectState={genericObjectsState[obj.node.name]}
                        genericObjectStateString={JSON.stringify(genericObjectsState[obj.node.name])}
                    />
                );
            })}
        </>
    );
};

export default GenericObjects;