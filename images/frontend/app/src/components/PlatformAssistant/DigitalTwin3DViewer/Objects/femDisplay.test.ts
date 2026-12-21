import { describe, expect, it } from "vitest";
import { availableResult, barSizeOf, DEFAULT_BAR_SIZE, diagramShown, deformationSignsOf, modelAxesOf, barsAreLines, diagramNames, diagramScaleOf, hasDiagrams, hasLocalAxes, hasReactions, hasSymbols, drawFemMesh, femResultUnits, femRole, femVertexValues, isDrawnInPage, modalValuesOf, NONE_RESULT, ownerIndex, rangeOf, resolveShown, symbolsAct, withDerived, resultIn, resultNamesOf, reactionFields, femSpinMatrix, femSpinOf, femWireframe, SPIN_SECONDS_PER_TURN, widensBars, type FemResultData } from "./femDisplay";
import { applyFemModelUpdate, fitsModel, femModelUpdateOf, sameMeshes, shownFemModel } from "./femUpdate";
import { createLiveValueStore } from "../Workspace/liveValues";
import * as THREE from "three";
import { femProbeLabel, femProbeValue } from "./femProbe";

const field = (name: string, list: number[], location = "OnNodes") => ({
    numberOfModes: 1,
    defaultModalValues: [1],
    resultLocation: location,
    modalValues: { [`${name}__1`]: { array: list } },
});
const zeros = (n: number) => Array(n).fill(0);

// a bar along x of section 1 × 1 (two points per section), and the strip of its moment
const barPositions = new Float32Array([0, -0.5, 0, 0, 0.5, 0, 10, 0.5, 0]);
const data = (): FemResultData => ({
    metadata: {
        resultFields: ["Dx", "Dz", "Dy", "M", "S"].map((resultName) => ({ resultName, units: "", minValue: 0, maxValue: 1 })),
        deformationFields: ["Dx", "Dy", "Dz"],
    },
    meshResults: [
        {
            name: "m",
            elemConnectivities: { array: [1, 2, 3] },
            rings: [0, 0, 1],
            resultFields: { Dx: field("Dx", zeros(3)), Dy: field("Dy", zeros(3)), Dz: field("Dz", [1, 1, 3]), M: field("M", [5, 5, 5], "OnGaussPoints"), S: field("S", [1, 2, 3]) },
        },
        {
            name: "m_Mz",
            elemConnectivities: { array: [1, 2, 3] },
            diagram: { field: "M", offsets: [0, 0, 0, 0, 1, 0, 0, 1, 0], scale: 0.1 },
            resultFields: { Dx: field("Dx", zeros(3)), Dy: field("Dy", zeros(3)), Dz: field("Dz", [1, 1, 3]), M: field("M", [4, 4, -8], "OnGaussPoints"), S: field("S", zeros(3)) },
        },
    ],
});
const strip = new Float32Array([0, 0, 0, 0, 0, 0, 10, 0, 0]);
const list = (a: ArrayLike<number>) => Array.from(a, (x) => Math.round(x * 1000) / 1000);

describe("what is drawn of a FEM model", () => {
    it("shows a strip only when its force is chosen, and then the bars without colours", () => {
        const d = data();
        expect([NONE_RESULT, "S", "M"].map((r) => [femRole(d, 0, r), femRole(d, 1, r)])).toEqual([
            // without a result the bars are lines: they do not hide the scene under the FEM model
            ["line", "hidden"],
            ["coloured", "hidden"],
            ["line", "diagram"],
        ]);
        expect(Array.from(diagramNames(d))).toEqual(["m_Mz"]);
        expect([ownerIndex(d, 0), ownerIndex(d, 1)]).toEqual([0, 0]);
    });

    it("gives the values under the pointer of a coloured mesh, with its modes combined", () => {
        const d = data();
        d.metadata.resultFields[4].units = "m";
        expect(list(femVertexValues(d, 0, undefined, "S")!)).toEqual([1, 2, 3]);
        expect(list(femVertexValues(d, 0, { resultFieldModalValues: { S: [2] } }, "S")!)).toEqual([2, 4, 6]);
        expect(femResultUnits(d, "S")).toBe("m");
        // not coloured: the strip, a force of the bars, no result
        expect(femVertexValues(d, 1, undefined, "M")).toBeNull();
        expect(femVertexValues(d, 0, undefined, "M")).toBeNull();
        expect(femVertexValues(d, 0, undefined, NONE_RESULT)).toBeNull();
        const probe = { field: "Disp_X", units: "m", values: [0, 0, 0] };
        expect(femProbeLabel(probe, 3.4387e-5)).toBe("Disp X = 3.44e-5 m");
    });

    it("draws the bars as lines with a result of the shells, which they do not have", () => {
        const d = data();
        d.metadata.resultFields.push({ resultName: "Shell_Mx", units: "N", minValue: 0, maxValue: 1 } as any);
        d.meshResults[0].resultFields.Shell_Mx = field("Shell_Mx", zeros(3));
        expect(femRole(d, 0, "Shell_Mx")).toBe("line");
        // nor with those of the 2D solids; with their own (a displacement, the temperature), solids with its colours
        expect(["Von_Mises", "Stress_Sx", "Heat_Flux_Y", "Heat_Flux", "Temperature", "Disp_Z"].map((r) => femRole(d, 0, r))).toEqual(["line", "line", "line", "coloured", "coloured", "coloured"]);
        delete d.meshResults[0].rings;
        expect(femRole(d, 0, "Shell_Mx")).toBe("coloured");
    });

    it("knows the stresses by the names they had", () => {
        expect(resultIn(["Stress_Sx", "Stress_Tzx"], "Stress_XX")).toBe("Stress_Sx");
        expect(resultIn(["Stress_Sx", "Stress_Tzx"], "Stress_XZ")).toBe("Stress_Tzx");
        expect(resultIn(["Stress_XX"], "Stress_Sx")).toBe("Stress_XX");
    });

    it("draws the edges of the elements, each once, and not the diagonals", () => {
        // a quadrilateral in two triangles
        const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
        const index = [1, 2, 3, 1, 3, 4];
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(index.flatMap((k) => corners[k - 1])), 3));
        const mesh = { name: "m", elemConnectivities: { array: index }, resultFields: {} };
        expect(femWireframe(geometry, { ...mesh, edges: "36" }).getAttribute("position").count).toBe(8);
        expect(femWireframe(geometry, mesh).getAttribute("position").count).toBe(10);
        // the digits repeat along the mesh
        expect(femWireframe(geometry, { ...mesh, edges: "0" }).getAttribute("position").count).toBe(0);
        // without its results: the lines of the triangles
        expect(femWireframe(geometry, null).getAttribute("position").count).toBe(10);
    });

    it("widens the thin bars of a model that does not move to the size of the lines", () => {
        const d = data();
        const thin = (size: number) => {
            d.metadata.deformationFields = [];
            return drawFemMesh(d, 0, new Float32Array([0, 0.001, 0, 0, -0.001, 0, 10, 0.001, 0]), undefined, "S", 0, size).positions;
        };
        d.meshResults[0].rings = [0, 0, 1];
        expect(femRole(d, 0, "S")).toBe("coloured");
        d.metadata.deformationFields = [];
        expect(widensBars(d, 0, "S")).toBe(true);
        expect(thin(1)[1]).toBeCloseTo(0.1, 3);
        expect(thin(2)[1]).toBeCloseTo(0.2, 3);
        // one that moves shows its sections as they are
        d.metadata.deformationFields = ["Disp_X", "Disp_Z", "Disp_Y"];
        expect(widensBars(d, 0, "S")).toBe(false);
    });

    it("turns a body that spins about its axis, where it is placed", () => {
        const spin = femSpinOf({ metadata: { spin: { at: [0, 0, 0], axis: [0, 1, 0], speed: 300 } } })!;
        const placed = new THREE.Matrix4().makeTranslation(5, 0, 0);
        const quarter = femSpinMatrix(spin, SPIN_SECONDS_PER_TURN / 4, placed);
        const p = new THREE.Vector3(6, 2, 0).applyMatrix4(quarter);
        expect([p.x, p.y, p.z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([5, 2, -1]);
        expect(femSpinOf({ metadata: {} })).toBeNull();
    });

    it("gives each mesh of the results of GiD only its own results, and each strip its bars", () => {
        const mesh = (name: string, results: string[], more = {}) => ({ name, elemConnectivities: { array: [1, 2, 3] }, resultFields: Object.fromEntries(results.map((r) => [r, field(r, zeros(3))])), ...more });
        const d = {
            metadata: { resultFields: ["Axial_Force", "Disp_X", "Stress_Sx", "Beam_Max_Sx"].map((resultName) => ({ resultName, units: "", minValue: 0, maxValue: 1 })) },
            meshResults: [
                mesh("cables", ["Axial_Force", "Disp_X"], { rings: [0, 0, 1] }),
                mesh("steel beams", ["Axial_Force", "Disp_X", "Beam_Max_Sx"], { rings: [0, 0, 1] }),
                mesh("solid", ["Disp_X", "Stress_Sx"]),
                mesh("_N-steel_beams", ["Axial_Force"], { diagram: { field: "Axial_Force", offsets: [], scale: 1 } }),
            ],
            set: {},
        } as any;
        const roles = (result: string) => [0, 1, 2, 3].map((i) => femRole(d, i, result));
        expect(roles("Disp_X")).toEqual(["coloured", "coloured", "coloured", "hidden"]);
        expect(roles("Stress_Sx")).toEqual(["line", "line", "coloured", "hidden"]);
        expect(roles("Beam_Max_Sx")).toEqual(["line", "coloured", "plain", "hidden"]);
        expect(roles("Axial_Force")).toEqual(["line", "line", "plain", "diagram"]);
        expect(ownerIndex(d, 3)).toBe(1);
    });

    it("draws the loads and the supports with their own colour, in the page, and does not list them", () => {
        const d = data();
        d.meshResults.push({ name: "m_loads", symbols: "loads", elemConnectivities: { array: [1, 2, 3] }, resultFields: { S: field("S", zeros(3)) } } as any);
        expect(femRole(d, 2, "S")).toBe("plain");
        expect(femRole(d, 2, "M")).toBe("plain");
        expect(isDrawnInPage(d.meshResults[2])).toBe(true);
        expect(Array.from(diagramNames(d))).toEqual(["m_Mz", "m_loads"]);
        expect(ownerIndex(d, 2)).toBe(0);
        expect(hasSymbols(d)).toBe(true);
        expect(hasSymbols(data())).toBe(false);
        // the reactions: only a mesh with some arrow (a static result) offers them
        expect(hasReactions(d)).toBe(false);
        d.meshResults.push({ name: "m_reactions", symbols: "reactions", labels: [], elemConnectivities: { array: [1, 1, 1] }, resultFields: {} } as any);
        expect(hasReactions(d)).toBe(false);
        d.meshResults[3].labels = ["Rz = 10.0 kN (node 0)"];
        expect(hasReactions(d)).toBe(true);
        expect(hasReactions(d, "reaction_moments")).toBe(false);
        d.meshResults.push({ name: "m_reaction_moments", symbols: "reaction_moments", labels: ["My = 11.0 kN·m (node 0)"], elemConnectivities: { array: [1, 1, 1] }, resultFields: {} } as any);
        expect(hasReactions(d, "reaction_moments")).toBe(true);
        // a mesh of shells, with the local x of its elements, can show its local axes
        const shells = data();
        shells.meshResults[0].localX = [1, 0, 0];
        expect(hasLocalAxes(shells, 0)).toBe(true);
        expect(hasLocalAxes(shells, 1)).toBe(false);
    });

    it("shows the loads and the supports by themselves when the bars are lines", () => {
        const d = data();
        expect(barsAreLines(d, ["M"])).toBe(true);
        expect(barsAreLines(d, ["S"])).toBe(false);
        expect(barsAreLines(d, [NONE_RESULT, "M"])).toBe(true);
        expect(barsAreLines(d, [undefined])).toBe(true);
        // a model without bars has none
        delete d.meshResults[0].rings;
        expect(barsAreLines(d, [NONE_RESULT])).toBe(false);
        expect(barsAreLines(null, ["M"])).toBe(false);
    });

    it("draws the bars without a result as the solids of their sections when it is asked", () => {
        const d = data();
        const original = new Float32Array([0, 1, 0, 0, -1, 0, 10, 1, 0]);
        d.meshResults[0].rings = [0, 0, 1];
        expect(femRole(d, 0, NONE_RESULT, true)).toBe("plain");
        // the diagrams need the lines, and a result of the bars its colours
        expect(femRole(d, 0, "M", true)).toBe("line");
        expect(femRole(d, 0, "S", true)).toBe("coloured");
        const draw = (solid: boolean) => drawFemMesh(d, 0, original, undefined, NONE_RESULT, 0, 1, 1, !solid, solid);
        expect(Array.from(draw(true).positions)).toEqual(Array.from(original));
        expect(draw(true).values).toBeNull();
        expect(Math.abs(draw(false).positions[1])).toBeLessThan(0.2);
    });

    it("tells whether a diagram is drawn: its force is the result chosen, of the model or of a collection", () => {
        const d = data();
        expect(diagramShown(d, ["M"])).toBe(true);
        expect(diagramShown(d, [NONE_RESULT])).toBe(false);
        expect(diagramShown(d, ["S"])).toBe(false);
        expect(diagramShown(d, [undefined, "M"])).toBe(true);
        expect(diagramShown(null, ["M"])).toBe(false);
    });

    it("draws the loads and the supports on the surface of the bars, and on their axis when they are lines", () => {
        const d = data();
        // an arrow of one triangle, lifted 0.5 up (y of the glTF) to the top face of the bar
        d.meshResults.push({ name: "m_loads", symbols: "loads", elemConnectivities: { array: [1, 2, 3] }, lifts: [0, 0.5, 0, 0, 0.5, 0, 0, 0.5, 0], resultFields: { S: field("S", zeros(3)) } } as any);
        const arrow = new Float32Array([0, 0.5, 0, 0, 1.5, 0, 1, 1.5, 0]);
        expect(list(drawFemMesh(d, 2, arrow, undefined, "S", 0).positions)).toEqual(list(arrow));
        // without a result the bars are lines
        expect(list(drawFemMesh(d, 2, arrow, undefined, NONE_RESULT, 0).positions)).toEqual([0, 0, 0, 0, 1, 0, 1, 1, 0]);
        expect(list(drawFemMesh(d, 2, arrow, undefined, "M", 0).positions)).toEqual([0, 0, 0, 0, 1, 0, 1, 1, 0]);
        // as the viewer draws them: without a result, told that the bars are lines
        expect(list(drawFemMesh(d, 2, arrow, undefined, NONE_RESULT, 0, undefined, undefined, true).positions)).toEqual([0, 0, 0, 0, 1, 0, 1, 1, 0]);
        expect(list(drawFemMesh(d, 2, arrow, undefined, NONE_RESULT, 0, undefined, undefined, false).positions)).toEqual(list(arrow));
        // also in a live update
        const u = update();
        u.meshes[0].lifts = F([0, 0.5, 0, 0, 0.5, 0, 0, 0.5, 0]);
        expect(list(applyFemModelUpdate(data(), u)!.meshResults[0].lifts!)).toEqual([0, 0.5, 0, 0, 0.5, 0, 0, 0.5, 0]);
    });

    it("tells under the pointer what a load or a support is", () => {
        const probe = { field: "", units: "", values: [1, 1, 1, 2, 2, 2, 0, 0, 0], labels: ["Fz = −15.0 kN", "Fixed (node 4)"] };
        expect(femProbeLabel(probe, 2)).toBe("Fixed (node 4)");
        const position = new THREE.BufferAttribute(new Float32Array(27), 3);
        const object = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", position));
        const hit = (a: number) => ({ face: { a, b: a + 1, c: a + 2 }, object, point: new THREE.Vector3() }) as any;
        expect(femProbeValue(probe, hit(0))).toBe(1);
        expect(femProbeValue(probe, hit(3))).toBe(2);
        expect(femProbeValue(probe, hit(6))).toBeUndefined();
    });

    it("a mesh without marks is drawn as always", () => {
        const d = data();
        delete d.meshResults[0].rings;
        delete d.meshResults[1].diagram;
        expect(femRole(d, 0, "M")).toBe("coloured");
        expect(femRole(d, 1, NONE_RESULT)).toBe("plain");
    });

    it("gives a strip its width, and leaves it flat when it is hidden", () => {
        const shown = drawFemMesh(data(), 1, strip, undefined, "M", 0);
        expect(list(shown.positions)).toEqual([0, 0, 0, 0, 0.4, 0, 10, -0.8, 0]);
        expect(rangeOf(shown.values!)).toEqual([-8, 4]);
        const hidden = drawFemMesh(data(), 1, strip, undefined, "S", 1);
        expect(list(hidden.positions)).toEqual(list(strip));
        expect(hidden.values).toBeNull();
    });

    it("the strip follows the deformed bar, and its width does not depend on the deformation scale", () => {
        const { positions } = drawFemMesh(data(), 1, strip, undefined, "M", 2);
        expect(list(positions)).toEqual([0, 2, 0, 0, 2.4, 0, 10, 5.2, 0]);
    });

    it("moves the mesh by each deformation field with its sign: go.fem gives Disp_Y, which the +Z of the glTF has the other way", () => {
        const d = data();
        d.meshResults[0].resultFields.Dy = field("Dy", [1, 2, 3]);
        const moved = (signs?: unknown) => {
            const e = structuredClone(d);
            if (signs !== undefined) (e.metadata as any).deformationSigns = signs;
            return list(drawFemMesh(e, 0, barPositions, undefined, "S", 1).positions).filter((_, i) => i % 3 === 2);
        };
        expect(moved()).toEqual([1, 2, 3]); // GiD, and go.fem with Deform_Y
        expect(moved([1, -1, 1])).toEqual([-1, -2, -3]);
        expect(moved([1, 2, 1])).toEqual([1, 2, 3]); // wrong: as if there were none
        expect(deformationSignsOf(null)).toEqual([1, 1, 1]);
    });

    it("the axes drawn are those of the model, whose names the results have", () => {
        const of = (metadata: object) => modelAxesOf({ metadata, meshResults: [] });
        const zUp = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
        const yUp = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
        expect(of({ axes: zUp, deformationFields: [] })).toEqual(zUp);
        // without axes: where the displacements move the mesh
        const disp = ["Disp_X", "Disp_Y", "Disp_Z"];
        expect(of({ deformationFields: disp, deformationSigns: [1, -1, 1] })).toEqual(zUp);
        expect(of({ deformationFields: ["Disp_X", "Deform_Y", "Disp_Z"] })!.map((a) => a.map((x) => x + 0))).toEqual(zUp);
        expect(of({ deformationFields: ["Disp_X", "Disp_Z", "Disp_Y"], deformationSigns: [1, 1, 1] })).toEqual(yUp);
        expect(of({ deformationFields: disp })![2]).toEqual([0, 1, 0]); // GiD
        expect(of({ axes: [[1, 1, 0], [0, 1, 0], [0, 0, 1]], deformationFields: [] })).toBeNull();
        expect(modelAxesOf(null)).toBeNull();
    });

    it("the bar is a line where the deformation leaves it", () => {
        const line = drawFemMesh(data(), 0, barPositions, undefined, "M", 2);
        expect(line.values).toBeNull();
        expect(Math.abs(line.positions[4] - line.positions[1])).toBeLessThan(0.1);
        expect((line.positions[4] + line.positions[1]) / 2).toBeCloseTo(2, 5);
        const whole = drawFemMesh(data(), 0, barPositions, undefined, "S", 0);
        expect(list(whole.positions)).toEqual(list(barPositions));
        expect(list(whole.values!)).toEqual([1, 2, 3]);
    });

    it("a bar cut before a joint reaches its node as a line, and not a joint farther along its axis", () => {
        // a bar along x, cut at 4.5 before the block of the joint at 5 (half size 0.5), with three points per section
        const joint = (at: number) => {
            const points = [
                [0, -0.5, -0.5], [0, 0.5, -0.5], [0, 0, 0.5],
                [4.5, -0.5, -0.5], [4.5, 0.5, -0.5], [4.5, 0, 0.5],
                ...[0, 1, 2, 3, 4, 5, 6, 7].map((c) => [at + (c & 1 ? 0.5 : -0.5), c & 2 ? 0.5 : -0.5, c & 4 ? 0.5 : -0.5]),
            ];
            const index = [1, 2, 5, 1, 5, 4, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 7];
            const d: FemResultData = {
                metadata: { resultFields: [{ resultName: "Shell_Mx", units: "", minValue: 0, maxValue: 1 }] },
                meshResults: [
                    {
                        name: "m",
                        elemConnectivities: { array: index },
                        rings: [0, 0, 0, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2],
                        resultFields: { Shell_Mx: field("Shell_Mx", zeros(14)) },
                    },
                ],
            };
            const original = new Float32Array(index.flatMap((n) => points[n - 1]));
            const { positions } = drawFemMesh(d, 0, original, undefined, "Shell_Mx", 0);
            // the x of the vertices of the end of the bar
            return index.flatMap((n, i) => (n >= 4 && n <= 6 ? [positions[3 * i]] : []));
        };
        joint(5).forEach((x) => expect(x).toBeCloseTo(5, 5));
        joint(20).forEach((x) => expect(x).toBeCloseTo(4.5, 5));
    });

    it("the ends of a bar cut at a joint go back to their node as a line (axisShift)", () => {
        const points = [
            [0, -0.5, -0.5], [0, 0.5, -0.5], [0, 0, 0.5],
            [4.5, -0.5, -0.5], [4.7, 0.5, -0.5], [4.5, 0, 0.5],
        ];
        const index = [1, 2, 5, 1, 5, 4, 2, 3, 6];
        const d: FemResultData = {
            metadata: { resultFields: [{ resultName: "Shell_Mx", units: "", minValue: 0, maxValue: 1 }] },
            meshResults: [
                {
                    name: "m",
                    elemConnectivities: { array: index },
                    rings: [0, 0, 0, 1, 1, 1],
                    // the points of the end (from 0), cut 0.5 and 0.3 before the node at 5
                    axisShift: [3, 0.5, 0, 0, 4, 0.3, 0, 0, 5, 0.5, 0, 0],
                    resultFields: { Shell_Mx: field("Shell_Mx", zeros(6)) },
                },
            ],
        };
        const original = new Float32Array(index.flatMap((n) => points[n - 1]));
        const { positions } = drawFemMesh(d, 0, original, undefined, "Shell_Mx", 0);
        index.forEach((n, i) => n >= 4 && expect(positions[3 * i]).toBeCloseTo(5, 5));
        // as a solid, the end stays cut
        d.metadata.resultFields.push({ resultName: "S", units: "", minValue: 0, maxValue: 1 });
        d.meshResults[0].resultFields.S = field("S", zeros(6));
        expect(drawFemMesh(d, 0, original, undefined, "S", 0).positions[3 * 2]).toBeCloseTo(4.7, 5);
    });

    it("the size of the bar is that of its model, and never more than its section", () => {
        const width = (size: number) => {
            const { positions } = drawFemMesh(data(), 0, barPositions, undefined, "M", 0, size);
            return positions[4] - positions[1];
        };
        const diagonal = Math.hypot(10, 1);
        expect(width(0.15)).toBeCloseTo(0.003 * diagonal, 5);
        expect(width(1)).toBeCloseTo(0.02 * diagonal, 5);
        expect(width(50)).toBeCloseTo(1, 5);
        expect(["a", "b", "c", undefined].map((scope) => barSizeOf({ a: 1, b: 99 }, scope))).toEqual([1, 2, DEFAULT_BAR_SIZE, DEFAULT_BAR_SIZE]);
        expect(barSizeOf(undefined, "a")).toBe(DEFAULT_BAR_SIZE);
        expect(resolveShown({ a: 1, shown: 0.5 }, "b")).toEqual({ a: 1, b: 0.5 });
        expect(resolveShown({ shown: 0.5 }, undefined)).toEqual({});
        expect(resolveShown({ a: 1 }, "b")).toBeNull();
        expect(hasDiagrams(data())).toBe(true);
        const plain = data();
        delete plain.meshResults[1].diagram;
        expect(hasDiagrams(plain)).toBe(false);
    });

    it("a result that the model does not have is none", () => {
        expect(availableResult(data(), "M")).toBe("M");
        expect(availableResult(data(), "Shell_Mx")).toBe(NONE_RESULT);
        expect(availableResult(null, "M")).toBe(NONE_RESULT);
    });

    it("the coefficients of another number of modes are not of this model", () => {
        const mesh = data().meshResults[0];
        expect(modalValuesOf({ resultFieldModalValues: { S: [2] } }, mesh, "S")).toEqual([2]);
        for (const S of [[1, 0, 0, 0], 0, undefined]) expect(modalValuesOf({ resultFieldModalValues: { S } }, mesh, "S")).toEqual([1]);
    });
});

const pack = (values: number[], type: typeof Float32Array | typeof Uint32Array | typeof Uint16Array) => btoa(String.fromCharCode(...new Uint8Array(new type(values).buffer)));
const F = (v: number[]) => pack(v, Float32Array);
const U = (v: number[]) => pack(v, Uint32Array);
const U16 = (v: number[]) => pack(v, Uint16Array);
// the model with another length, and one more triangle in the bar
const update = (): any => {
    const bar = [0, -0.5, 0, 0, 0.5, 0, 20, 0.5, 0];
    return {
        version: 1,
        fields: ["Dx", "Dz", "Dy", "M", "S"].map((resultName) => ({ resultName, units: "", minValue: -2, maxValue: 2 })),
        deformationFields: ["Dx", "Dy", "Dz"],
        modeScales: [1],
        coefs: [1],
        meshes: [
            { name: "m", points: F(bar), index: U([1, 2, 3, 3, 2, 1]), rings: U([0, 0, 1]), values: [[""], [F([1, 1, 3])], [""], [""], [F([1, 2, 3])]] },
            {
                name: "m_Mz",
                points: F([0, 0, 0, 0, 0, 0, 20, 0, 0]),
                index: U([1, 2, 3, 3, 3, 3]),
                diagram: { field: "M", offsets: F([0, 0, 0, 0, 1, 0, 0, 1, 0]), scale: 0.5 },
                values: [[""], [""], [""], [F([1, 1, 2, 2, 2, 2])], [""]],
            },
        ],
    };
};

describe("several states in the results (go.fem options.superposition)", () => {
    it("shows the loads of a case when it acts", () => {
        const two = data();
        two.metadata.states = [{ id: 1, name: "G" }, { id: 2, name: "Q" }];
        const mesh = two.meshResults[0];
        mesh.symbols = "loads";
        mesh.of = ["Q"];
        mesh.resultFields.Dx = { numberOfModes: 2, defaultModalValues: [1, 0], resultLocation: "OnNodes", modalValues: { Dx__1: { array: zeros(3) }, Dx__2: { array: zeros(3) } } };
        expect(symbolsAct(two, 0, undefined)).toBe(false);
        expect(symbolsAct(two, 0, undefined, { resultFieldModalValues: { Dx: [1, 0.3] } })).toBe(true);
        // without the names of the states, or of no case: always
        expect(symbolsAct(two, 1, undefined)).toBe(true);
        delete two.metadata.states;
        expect(symbolsAct(two, 0, undefined)).toBe(true);
    });

    it("calculates the results of a JSON that come from others, unless its states are added up", () => {
        const some: any = data();
        expect(withDerived(some)).toBe(some);
        some.metadata.resultFields.push({ resultName: "N1", units: "", minValue: 0, maxValue: 1, derived: { rule: "planeMax", of: { xx: "Dz", yy: "Dx", xy: "Dy" } } });
        const d = withDerived(some);
        expect(list(d.meshResults[0].resultFields.N1.modalValues.N1__1.array)).toEqual([1, 1, 3]);
        expect(list(femVertexValues(d, 0, undefined, "N1")!)).toEqual([1, 1, 3]);
        expect(some.meshResults[0].resultFields.N1).toBeUndefined();
        some.metadata.resultFields.pop();
        some.metadata.states = [{ id: 1, name: "G" }];
        some.metadata.resultFields.push({ resultName: "Size", units: "m", minValue: 0, maxValue: 1, derived: { rule: "magnitude", of: { x: "Dx" } } });
        expect(withDerived(some).metadata.resultFields.map((f: any) => f.resultName)).toEqual(["Dx", "Dz", "Dy", "M", "S"]);
        expect(withDerived({ error: "no" })).toEqual({ error: "no" });
    });

    it("finds a result by the names of its time, and does not offer the hidden ones", () => {
        const names = ["Disp_Magnitude", "Shell_Mx'", "Shell_Top_Von_Mises", "Mx"];
        expect(["Displacements", "Shell_Mx", "Mx'", "Shell_Von_Mises", "Mx", "My", undefined].map((n) => resultIn(names, n))).toEqual([
            "Disp_Magnitude", "Shell_Mx'", "Shell_Mx'", "Shell_Top_Von_Mises", "Mx", undefined, undefined,
        ]);
        // a model saved before
        expect(resultIn(["Shell_Mx"], "Shell_Mx'")).toBe("Shell_Mx");
        const d: any = data();
        d.metadata.resultFields[0].hidden = true;
        d.metadata.resultFields[4].vector = { kind: "force", of: { x: "Dx" } };
        expect(resultNamesOf(d)).toEqual(["Dz", "Dy", "M", "S"]);
        expect(reactionFields(d, "reactions")).toEqual(["S"]);
        expect([hasReactions(d, "reactions"), hasReactions(d, "reaction_moments")]).toEqual([true, false]);
        // arrows over a mesh without colours
        expect(femRole(d, 0, "S")).toBe("line");
    });
});

describe("a FEM model in a message", () => {
    it("brings what its states are, and the cases of its loads", () => {
        const u: any = update();
        u.states = [{ id: 1, name: "G" }];
        u.meshes[0].of = ["G"];
        const live = applyFemModelUpdate(data(), u)!;
        expect(live.metadata.states).toEqual([{ id: 1, name: "G" }]);
        expect(live.meshResults[0].of).toEqual(["G"]);
    });

    it("brings its model, which takes the place of that of the file (the AI agent solves the one shown)", () => {
        const base = data();
        base.metadata.model = { problem: "structural", loads: [] };
        expect(shownFemModel(base)).toEqual({ problem: "structural", loads: [] });
        const live = applyFemModelUpdate(base, { ...update(), model: { problem: "structural", loads: [{ nodes: 1, fy: -5 }] } })!;
        expect(shownFemModel(live)).toEqual({ problem: "structural", loads: [{ nodes: 1, fy: -5 }] });
        // an update without its model (too large for the message): no model, not that of the file
        expect(shownFemModel(applyFemModelUpdate(base, update()))).toBeNull();
        expect(shownFemModel(null)).toBeNull();
        expect(shownFemModel({ metadata: { model: [1] } })).toBeNull();
    });

    it("reads the integers as uint16, and the values of the symbols by label", () => {
        const u = update();
        u.meshes[0] = { ...u.meshes[0], uint16: true, index: U16([1, 2, 3, 3, 2, 1]), rings: U16([0, 0, 1]) };
        const base = data();
        base.meshResults.push({ name: "m_reactions", symbols: "reactions", elemConnectivities: { array: [1, 2, 3, 3, 4, 1] }, resultFields: {} } as any);
        // two arrows of two points each; Dz of each arrow, by label
        const reactions = {
            name: "m_reactions",
            symbols: "reactions",
            uint16: true,
            perLabel: true,
            points: F([0, 0, 0, 1, 0, 0, 5, 0, 0, 6, 0, 0]),
            index: U16([1, 2, 3, 3, 4, 1]),
            labels: ["Rz = 1 kN (node 0)", "Rz = 2 kN (node 2)"],
            labelOf: U16([1, 1, 2, 2]),
            values: [[""], [F([0.5, 2])], [""], [""], [""]],
        };
        u.meshes.push(reactions);
        const d = applyFemModelUpdate(base, u)!;
        expect(Array.from(d.meshResults[0].elemConnectivities.array)).toEqual([1, 2, 3, 3, 2, 1]);
        expect(Array.from(d.meshResults[0].rings!)).toEqual([0, 0, 1]);
        const r = d.meshResults[2] as any;
        expect(Array.from(r.labelOf)).toEqual([1, 1, 2, 2]);
        expect(Array.from(r.resultFields.Dz.modalValues.Dz__1.array)).toEqual([0.5, 0.5, 2, 2]);
        expect(r.resultFields.Dz.resultLocation).toBe("OnNodes");
        // values that are not one per label, or a point without a label: not this model
        expect(applyFemModelUpdate(base, { ...u, meshes: [u.meshes[0], u.meshes[1], { ...reactions, values: [[""], [F([0.5, 2, 3, 4])], [""], [""], [""]] }] })).toBeNull();
        expect(applyFemModelUpdate(base, { ...u, meshes: [u.meshes[0], u.meshes[1], { ...reactions, labelOf: U16([1, 1, 0, 2]) }] })).toBeNull();
    });

    it("without its geometry takes that of the model shown, if it has as many points", () => {
        const u = update();
        const values = [[""], ["3*" + F([2])], [""], [""], [F([1, 2, 3])]];
        u.meshes = [{ name: u.meshes[0].name, points: "", index: "", same: [3, 3], values, rings: u.meshes[0].rings }, u.meshes[1]] as any;
        const d = applyFemModelUpdate(data(), u)!;
        const mesh = d.meshResults[0];
        expect(mesh.positions).toBeUndefined();
        expect(isDrawnInPage({ ...mesh, rings: undefined })).toBe(true);
        expect(Array.from(mesh.elemConnectivities.array)).toEqual([1, 2, 3]);
        expect(Array.from(mesh.resultFields.Dz.modalValues.Dz__1.array)).toEqual([2, 2, 2]);
        expect(list(drawFemMesh(d, 0, barPositions, undefined, "S", 0).positions)).toEqual(list(barPositions));
        const other = { ...u, meshes: [{ ...u.meshes[0], same: [3, 6] }, u.meshes[1]] };
        expect(applyFemModelUpdate(data(), other)).toBeNull();
    });

    it("brings its animation, or none", () => {
        const animation = { kind: "transient", times: [0, 1], frames: [[1], [0]], duration: 2, loop: true };
        const base = data();
        (base.metadata as any).animation = { kind: "mode", times: [0, 1], frames: [[0], [1]] };
        expect((applyFemModelUpdate(base, { ...update(), animation })!.metadata as any).animation).toEqual(animation);
        expect((applyFemModelUpdate(base, update())!.metadata as any).animation).toBeUndefined();
        const spin = { at: [0, 0, 0], axis: [0, 1, 0], speed: 300 };
        expect(femSpinOf(applyFemModelUpdate(base, { ...update(), spin } as any))).toEqual(spin);
        expect(femSpinOf(applyFemModelUpdate(base, update()))).toBeNull();
    });

    it("changes the geometry, the values, the diagrams and the ranges", () => {
        const d = applyFemModelUpdate(data(), update())!;
        expect(d.metadata.resultFields[3].maxValue).toBe(2);
        const bar = drawFemMesh(d, 0, barPositions, undefined, "S", 0);
        expect(bar.positions.length).toBe(18);
        expect(list(bar.positions.slice(6, 9))).toEqual([20, 0.5, 0]);
        expect(list(bar.values!)).toEqual([1, 2, 3, 3, 2, 1]);
        const m = drawFemMesh(d, 1, strip, undefined, "M", 0);
        expect(list(m.positions.slice(3, 9))).toEqual([0, 0.1, 0, 20, 0.2, 0]); // the scale of the saved model, not its own
        expect(list(m.values!)).toEqual([1, 1, 2, 2, 2, 2]);
    });

    it("the strips grow with the loads: the scale is that of the saved model, or of the first update that has one", () => {
        const height = (base: FemResultData, load: number, change: (d: any) => void = () => {}) => {
            const u = update();
            u.meshes[1].values[3] = [F([1, 1, 2, 2, 2, 2].map((v) => v * load))];
            u.meshes[1].diagram.scale = load ? 0.5 / load : 0;
            change(u.meshes[1].diagram);
            return drawFemMesh(applyFemModelUpdate(base, u)!, 1, strip, undefined, "M", 0).positions[7];
        };
        const saved = data();
        expect([1, 10, 0].map((load) => height(saved, load))).toEqual([0.2, 2, 0].map((v) => expect.closeTo(v, 5)));
        expect(height(saved, 10, (d) => (d.fixed = true))).toBeCloseTo(1, 5);
        const without = data();
        without.meshResults[1].diagram!.scale = 0;
        expect([0, 1, 10].map((load) => height(without, load))).toEqual([0, 1, 10].map((v) => expect.closeTo(v, 5)));
    });

    it("the size of the diagrams is chosen in the settings, and saved in the slide", () => {
        const top = drawFemMesh(data(), 1, strip, undefined, "M", 0, 0.15, 10).positions[4];
        expect(top).toBeCloseTo(4, 5);
        expect(diagramScaleOf({ a: 1 }, "a", { femDiagramScale: -1 })).toBe(1);
        expect(diagramScaleOf({ a: 1 }, "b", { femDiagramScale: -1 })).toBe(-1);
        expect(diagramScaleOf(undefined, "b")).toBe(0);
        expect(barSizeOf({ a: 1 }, "b", { femBarSize: 0.4 })).toBe(0.4);
    });

    it("is ignored when it is of another model, or wrong", () => {
        const wrong: ((u: any) => void)[] = [
            (u) => (u.version = 2),
            (u) => (u.meshes[0].name = "x"),
            (u) => u.meshes.pop(),
            (u) => (u.meshes[0].index = U([1, 2, 9])),
            (u) => (u.meshes[0].values[4] = [F([1])]),
            (u) => (u.meshes[0].values[4] = []),
            (u) => (u.meshes[0].points = "%"),
            (u) => (u.meshes[1].diagram.offsets = F([1])),
            (u) => (u.meshes[0].rings = U([0])),
            (u) => (u.meshes[0].lifts = F([0, 1, 0])),
            (u) => delete u.meshes[1].diagram.scale,
        ];
        for (const change of wrong) {
            const u = update();
            change(u);
            expect(applyFemModelUpdate(data(), u)).toBeNull();
        }
        expect(applyFemModelUpdate(null, update())).toBeNull();
        expect(applyFemModelUpdate(data(), null)).toBeNull();
    });

    it("takes the place of the model shown only if it is like it", () => {
        const same = update();
        same.meshes[0].index = U(Array.from({ length: data().meshResults[0].elemConnectivities.array.length }, () => 1));
        same.meshes[0].values = same.meshes[0].values.map(() => [""]);
        const ownScales = (u: any) => u.meshes.forEach((mesh: any, m: number) => mesh.diagram && (mesh.diagram.scale = (data() as any).meshResults[m].diagram.scale));
        ownScales(same);
        expect(fitsModel(data(), same)).toBe(true);
        const other = update();
        other.meshes[0].index = U(Array.from({ length: data().meshResults[0].elemConnectivities.array.length + 3 }, () => 1));
        other.meshes[0].values = other.meshes[0].values.map(() => [""]);
        ownScales(other);
        expect(applyFemModelUpdate(data(), other)).not.toBeNull();
        expect(fitsModel(data(), other)).toBe(false);
        expect(fitsModel(null, same)).toBe(false);
        // its diagrams could not be seen with the scales of the one shown
        const scaled = (k: number, fixed?: boolean) => {
            const u = JSON.parse(JSON.stringify(same));
            const base: any = data();
            u.meshes.forEach((mesh: any, m: number) => {
                if (mesh.diagram) mesh.diagram = { ...mesh.diagram, fixed, scale: base.meshResults[m].diagram.scale * k };
            });
            return fitsModel(base, u);
        };
        expect([scaled(1), scaled(0.3), scaled(3.9), scaled(0.1), scaled(10), scaled(10, true)]).toEqual([true, true, true, false, false, true]);
        expect(fitsModel(data(), { ...same, meshes: [] })).toBe(false);
    });

    it("fits a model saved before a newer go.fem added meshes: those it has, by name", () => {
        const base = data();
        const same = update();
        same.meshes[0].index = U(Array.from({ length: base.meshResults[0].elemConnectivities.array.length }, () => 1));
        same.meshes[0].values = same.meshes[0].values.map(() => [""]);
        same.meshes[1].diagram.scale = (base as any).meshResults[1].diagram.scale;
        // the reactions, after the mesh of the bar and at the end
        const reactions = { name: "m_reactions", symbols: "reactions", points: F([0, 0, 0]), index: U([1, 1, 1]), values: same.meshes[0].values.map(() => [""]) };
        const newer = { ...same, meshes: [same.meshes[0], { ...reactions, name: "m_loads" }, same.meshes[1], reactions] };
        expect(sameMeshes(base, newer)).toBe(true);
        const live = applyFemModelUpdate(base, newer)!;
        expect(live.meshResults.map((m) => m.name)).toEqual(["m", "m_Mz"]);
        expect(live.meshResults[1].diagram?.field).toBe("M");
        expect(fitsModel(base, newer)).toBe(true);
        // a mesh of the model that the update lacks, or in another order: another model
        expect(sameMeshes(base, { ...same, meshes: [same.meshes[0], reactions] })).toBe(false);
        expect(sameMeshes(base, { ...same, meshes: [same.meshes[1], same.meshes[0]] })).toBe(false);
    });

    it("is read from the message, and does not reach the panels", () => {
        expect(femModelUpdateOf('{"femModelUpdate":{"version":1}}')).toEqual({ version: 1 });
        expect(femModelUpdateOf('{"a":1}')).toBeNull();
        expect(femModelUpdateOf('"femModelUpdate"')).toBeNull();
        const store = createLiveValueStore();
        store.publish("dtm2sim", { a: 1, femModelUpdate: { version: 1 } });
        expect(store.get("dtm2sim")?.payload).toEqual({ a: 1 });
        expect(store.fields("dtm2sim")).toEqual(["a"]);
    });
});
