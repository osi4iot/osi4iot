// The 3D view of a FEM model that has not been calculated: its mesh, coloured by what is asked, the symbols of its loads and
// supports, and what is chosen in its data.
import { FC, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, ThreeEvent, useThree } from "@react-three/fiber";
import { GizmoHelper, GizmoViewport, Line, OrbitControls } from "@react-three/drei";
import styled from "styled-components";
import { panelColors as c } from "../AssistantPanel/controls";
import { partsNear } from "./modelMesh";
import { orbitMouseButtons } from "../Workspace/canvas/presenterMode";
import { BARE, type Coloured, type Drawing, type Highlight, withoutBars } from "./modelView";

const HIGHLIGHT = "#ffd54a";
const SYMBOL_COLOURS = { loads: "#ff6b57", suctions: "#4da3ff", supports: "#58d68d" };

// (a geometry is freed when it is not used any more)
const useGeometry = (make: () => THREE.BufferGeometry, deps: unknown[]): THREE.BufferGeometry => {
    const geometry = useMemo(make, deps); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => geometry.dispose(), [geometry]);
    return geometry;
};

// the points of some indices one by one, so that each triangle has its own colour
const spread = (points: Float32Array, indices: Uint32Array): Float32Array => {
    const out = new Float32Array(3 * indices.length);
    indices.forEach((p, i) => {
        out[3 * i] = points[3 * p];
        out[3 * i + 1] = points[3 * p + 1];
        out[3 * i + 2] = points[3 * p + 2];
    });
    return out;
};
const geometryOf = (positions: Float32Array): THREE.BufferGeometry => new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3));

// (another mesh of a model, or other data, draw it again at nearly the same place: the camera stays)
const nearlyAt = (a: THREE.Box3, b: THREE.Box3): boolean => {
    const reach = 0.1 * a.getSize(new THREE.Vector3()).length();
    return a.min.distanceTo(b.min) <= reach && a.max.distanceTo(b.max) <= reach;
};

// looks at the whole model when it is another one or it is asked
const Fit: FC<{ box: THREE.Box3; dim: number; request: number }> = ({ box, dim, request }) => {
    const { camera, controls, invalidate } = useThree();
    useEffect(() => {
        const [centre, size] = [box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3()).length() || 1];
        const from = dim === 3 ? new THREE.Vector3(1, -1.4, 0.9).normalize() : new THREE.Vector3(0, 0, 1);
        const perspective = camera as THREE.PerspectiveCamera;
        const angle = (Math.min(perspective.fov, perspective.fov * perspective.aspect) * Math.PI) / 360;
        camera.position.copy(centre).addScaledVector(from, (0.55 * size) / Math.sin(angle));
        camera.near = size / 1000;
        camera.far = size * 100;
        camera.updateProjectionMatrix();
        const orbit = controls as unknown as { target: THREE.Vector3; update: () => void } | null;
        if (orbit) {
            orbit.target.copy(centre);
            orbit.update();
        } else camera.lookAt(centre);
        invalidate();
    }, [box, dim, request, camera, controls, invalidate]);
    return null;
};

export interface SceneOptions {
    edges: boolean;
    // the lines of the geometry, in place of the mesh
    outline?: boolean;
    loads: boolean;
    supports: boolean;
    // the load case whose loads are drawn; null: all
    loadCase: string | null;
    solid: boolean;
}

interface SceneProps {
    drawing: Drawing;
    coloured: Coloured;
    highlight: Highlight | null;
    options: SceneOptions;
    fitRequest: number;
    // the element, and its triangle in the drawing if it is not a bar
    onPick: (element: number | null, triangle?: number) => void;
    // a surface of the geometry that has no elements
    onPickFace?: (face: number) => void;
    // the edges or the points of the geometry are drawn, and those clicked are told, in place of the elements
    choosing?: "edges" | "points";
    onChoose?: (tag: number) => void;
}

const Hint = styled.div`
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    max-width: 80%;
    padding: 6px 12px;
    border-radius: 8px;
    border: 1px solid ${c.border};
    background: ${c.surface};
    color: ${c.text};
    font-size: 12px;
    pointer-events: none;
`;

const Symbols: FC<{ symbol: Drawing["symbols"][number]; onLabel: (label: string | null) => void }> = ({ symbol, onLabel }) => {
    const geometry = useGeometry(() => {
        const g = geometryOf(symbol.points);
        g.setIndex(new THREE.BufferAttribute(symbol.triangles, 1));
        return g;
    }, [symbol]);
    const move = (e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        const label = e.face ? symbol.labelOf[e.face.a] : 0;
        onLabel(label > 0 ? (symbol.labels[label - 1] ?? null) : null);
    };
    return (
        <mesh geometry={geometry} onPointerMove={move} onPointerOut={() => onLabel(null)}>
            <meshBasicMaterial color={SYMBOL_COLOURS[symbol.kind]} side={THREE.DoubleSide} />
        </mesh>
    );
};

// Lines of several pixels, two points each: those of WebGL are of one, which is lost among those of the mesh
const Thick: FC<{ drawing: Drawing; lines: Uint32Array; color?: string; colours?: Float32Array; width: number; order: number; hidden?: boolean }> = ({ drawing: d, lines, color, colours, width, order, hidden }) => {
    const points = useMemo(() => Array.from(lines, (p): [number, number, number] => [d.points[3 * p], d.points[3 * p + 1], d.points[3 * p + 2]]), [d, lines]);
    const each = useMemo(() => colours && points.map((_, i): [number, number, number] => [colours[3 * i], colours[3 * i + 1], colours[3 * i + 2]]), [colours, points]);
    if (points.length === 0) return null;
    // (transparent, so that they are drawn after the mesh; hidden: what is behind is seen too)
    return <Line key={points.length} segments points={points} color={color} vertexColors={each} lineWidth={width} renderOrder={order} depthTest={!hidden} transparent raycast={() => null} />;
};

const REACH = { edges: 8, points: 12 }; // pixels
const PART = "#3ddbd9";

// The edges or the points of the geometry, to choose them with a click near one: the nearest that nothing hides or, if all
// of them are behind, the nearest
const Parts: FC<{ drawing: Drawing; kind: "edges" | "points"; onChoose: (tag: number) => void }> = ({ drawing: d, kind, onChoose }) => {
    const { camera, gl } = useThree();
    const points = useGeometry(() => geometryOf(spread(d.points, d.geometryPoints)), [d]);
    const solid = useGeometry(() => {
        const g = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(d.points, 3));
        return g.setIndex(new THREE.BufferAttribute(d.triangles, 1));
    }, [d]);
    useEffect(() => {
        const element = gl.domElement;
        const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
        const mesh = new THREE.Mesh(solid, material);
        let from: [number, number] | null = null;
        const down = (e: PointerEvent) => {
            from = e.button === 0 ? [e.clientX, e.clientY] : null;
        };
        const up = (e: PointerEvent) => {
            // (the model was turned, not clicked)
            if (!from || Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 4) return;
            from = null;
            const { left, top, width, height } = element.getBoundingClientRect();
            const v = new THREE.Vector3();
            const near = partsNear(d, kind, [e.clientX - left, e.clientY - top], REACH[kind], ([x, y, z]) => {
                v.set(x, y, z).project(camera);
                return v.z > 1 ? null : [((v.x + 1) * width) / 2, ((1 - v.y) * height) / 2];
            });
            const seen = near.slice(0, 8).find(({ point }) => {
                const ray = v.set(...point).sub(camera.position);
                const far = ray.length();
                const hit = new THREE.Raycaster(camera.position, ray.normalize(), camera.near, far * 0.998).intersectObject(mesh);
                return hit.length === 0;
            });
            const found = seen ?? near[0];
            if (found) onChoose(found.tag);
        };
        element.addEventListener("pointerdown", down);
        element.addEventListener("pointerup", up);
        return () => {
            element.removeEventListener("pointerdown", down);
            element.removeEventListener("pointerup", up);
            material.dispose();
        };
    }, [d, kind, solid, camera, gl, onChoose]);
    return kind === "edges" ? (
        <Thick drawing={d} lines={d.geometryLines} color={PART} width={3} order={1} />
    ) : (
        <points geometry={points} raycast={() => null} renderOrder={1}>
            <pointsMaterial color={PART} size={10} sizeAttenuation={false} transparent />
        </points>
    );
};

const Mesh: FC<Omit<SceneProps, "fitRequest">> = ({ drawing: d, coloured, highlight, options, onPick, onPickFace, choosing, onChoose }) => {
    const faces = useGeometry(() => {
        const g = geometryOf(spread(d.points, d.triangles));
        g.computeVertexNormals();
        return g;
    }, [d]);
    const bars = useGeometry(() => geometryOf(spread(d.points, d.lines)), [d]);
    // (the colours of a geometry do not change its identity: another frame is asked for. Before the next one is drawn, or the
    // model would blink without them)
    const invalidate = useThree((s) => s.invalidate);
    useLayoutEffect(() => {
        faces.setAttribute("color", new THREE.BufferAttribute(coloured.triangles, 3));
        bars.setAttribute("color", new THREE.BufferAttribute(coloured.lines, 3));
        invalidate();
    }, [faces, bars, coloured, invalidate]);
    const edges = useGeometry(() => geometryOf(spread(d.points, d.edges)), [d]);
    const bare = useGeometry(() => {
        const g = geometryOf(spread(d.points, d.bareTriangles));
        g.computeVertexNormals();
        return g;
    }, [d]);
    // the lines of the geometry, without those that are bars: these have the colour of their elements
    const outlines = useMemo(() => withoutBars(d), [d]);
    const marks = useGeometry(() => geometryOf(highlight ? spread(d.points, highlight.triangles) : new Float32Array()), [d, highlight]);
    const markPoints = useGeometry(() => geometryOf(highlight?.points ?? new Float32Array()), [highlight]);
    const faded = highlight !== null || !options.solid;
    return (
        <group>
            {d.triangles.length > 0 && (
                <mesh geometry={faces} onClick={(e) => e.delta < 4 && !choosing && onPick(d.triangleElements[e.faceIndex ?? 0], e.faceIndex ?? 0)}>
                    <meshStandardMaterial
                        key={String(faded)}
                        vertexColors
                        side={THREE.DoubleSide}
                        roughness={0.85}
                        transparent={faded}
                        opacity={faded ? 0.35 : 1}
                        depthWrite={!faded}
                        polygonOffset
                        polygonOffsetFactor={1}
                        polygonOffsetUnits={1}
                    />
                </mesh>
            )}
            {options.outline && d.bareTriangles.length > 0 && (
                <mesh geometry={bare} onClick={(e) => e.delta < 4 && !choosing && onPickFace?.(d.bareFaces[e.faceIndex ?? 0])}>
                    <meshStandardMaterial key={String(faded)} color={BARE} side={THREE.DoubleSide} roughness={0.85} transparent opacity={faded ? 0.25 : 0.7} depthWrite={!faded} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
                </mesh>
            )}
            {d.lines.length > 0 && (
                <lineSegments geometry={bars} onClick={(e) => e.delta < 4 && !choosing && onPick(d.lineElements[Math.floor((e.index ?? 0) / 2)])}>
                    <lineBasicMaterial vertexColors />
                </lineSegments>
            )}
            {options.edges && d.edges.length > 0 && (
                <lineSegments geometry={edges} raycast={() => null}>
                    <lineBasicMaterial color="#10141a" transparent opacity={faded ? 0.25 : 0.55} />
                </lineSegments>
            )}
            {options.outline && choosing !== "edges" && <Thick drawing={d} lines={d.lines} colours={coloured.lines} width={3} order={1} />}
            {options.outline && choosing !== "edges" && <Thick drawing={d} lines={outlines} color={faded ? "#9aa7b8" : "#10141a"} width={1.5} order={1} />}
            {choosing && onChoose && <Parts drawing={d} kind={choosing} onChoose={onChoose} />}
            {highlight && (
                <>
                    <mesh geometry={marks} raycast={() => null}>
                        <meshBasicMaterial color={HIGHLIGHT} side={THREE.DoubleSide} />
                    </mesh>
                    <Thick drawing={d} lines={highlight.lines} color={HIGHLIGHT} width={4} order={2} hidden />
                    <points geometry={markPoints} raycast={() => null} renderOrder={2}>
                        <pointsMaterial color={HIGHLIGHT} size={12} sizeAttenuation={false} depthTest={false} transparent />
                    </points>
                </>
            )}
        </group>
    );
};

const FemModelScene: FC<SceneProps> = (props) => {
    const { drawing: d, options, fitRequest, onPick } = props;
    const [label, setLabel] = useState<string | null>(null);
    const shown = useRef(label);
    const box = useMemo(() => new THREE.Box3().setFromBufferAttribute(new THREE.BufferAttribute(d.points, 3)), [d]);
    const [framed, setFramed] = useState(box);
    if (framed !== box && !nearlyAt(framed, box)) setFramed(box);
    const symbols = d.symbols.filter((s) => (s.kind === "supports" ? options.supports : options.loads && (options.loadCase === null || s.case === options.loadCase)));
    const say = (next: string | null) => {
        if (shown.current === next) return;
        shown.current = next;
        setLabel(next);
    };
    return (
        <>
            <Canvas
                // (the vertical is z in 3D and y in 2D, and the controls take it once)
                key={d.dim}
                frameloop="demand"
                camera={{ up: d.dim === 3 ? [0, 0, 1] : [0, 1, 0], fov: 35 }}
                raycaster={{ params: { Line: { threshold: box.getSize(new THREE.Vector3()).length() / 200 } } as THREE.RaycasterParameters }}
                onPointerMissed={() => onPick(null)}
            >
                <ambientLight intensity={1.6} />
                <directionalLight position={[1, -2, 3]} intensity={1.6} />
                <directionalLight position={[-2, 1, 1]} intensity={0.7} />
                <Mesh {...props} />
                {symbols.map((s) => (
                    <Symbols key={`${s.kind} ${s.case}`} symbol={s} onLabel={say} />
                ))}
                {/* (the buttons of the 3D Model panel) */}
                <OrbitControls makeDefault enableDamping={false} enableRotate={d.dim === 3} mouseButtons={orbitMouseButtons(false, false)} />
                <Fit box={framed} dim={d.dim} request={fitRequest} />
                <GizmoHelper alignment="bottom-right" margin={[60, 60]}>
                    <GizmoViewport axisColors={["#e5484d", "#46a758", "#3e7bfa"]} labelColor="#ffffff" />
                </GizmoHelper>
            </Canvas>
            {label && <Hint role="status">{label}</Hint>}
        </>
    );
};

export default FemModelScene;
