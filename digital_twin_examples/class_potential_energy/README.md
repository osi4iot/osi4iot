# Principle of minimum total potential energy — a presentation on a Canvas (viewer_data.zip)

A digital twin that is a presentation: one slide with a Canvas of 13 frames (steps) that explains the principle in
continuum mechanics, two bar examples with the surface Π(u) in 3D, and the case of two-dimensional solids in plane
stress, with a cantilever of 3-node triangles calculated with `go.fem`. Each example has **its own simulator** in its
frame, and the surface, the charts and the results are calculated again as the parameters move.

## Contents of `viewer_data.zip`

| Path | What it is |
|---|---|
| `viewer_config.zip` | Layout: one slide *Total potential energy* with a Canvas and 11 panels, each in its frame (`frame`) |
| `slides/energy/canvas/scene.json` | The scene of the Canvas (clean lines, 13 frames) |
| `slides/energy/frames/<frame 12>/models/fem_….glb` and `…/fem/fem_….json` | The initial 3D model of the cantilever (that of frame 12), with the default values of its simulator |
| `simulator/simulator_format.json` | The simulator format of the digital twin: EA, L, P, q, kr (each frame carries its own in its panel) |
| `pipeline/pipeline.yml` | Pipeline: Listen sim2dtm → *Bar solution* and *Cantilever in plane stress (TR03)* → Publish dtm2sim |
| `manifest.json` | Manifest (`osi4iot-viewer-data`, version 2) |

## Steps

1. Create a digital twin (of any asset, without sensors or 3D model), with its topics `sim2dtm` and `dtm2sim`. The
   icon is `potential_energy.svg`.

   > **A conceptual asset.** A topic of a course is not a thing in a place: create its asset with the nature
   > **Conceptual** (Create asset › Nature), which has no position and is not on the map. In *Group admin › Asset
   > graph* put it in the folders of the group that make the course (*New group folder*: the course, then a folder per
   > block), with the other topics. The students find it in the **Contents** view, beside the map of the home page, and
   > open its digital twin from there.

2. In the Viewer: **Viewer data › Load files…** with `viewer_data.zip`, and load everything. The pipeline last.
3. Present the slide (full screen if you like). In frames 6 and 8, press **Start simulation** in the panel of
   parameters and move the sliders. In frame 12, choose the values and press **Calculate**. Each student has its own values
   and results.

## Formulas

The formulas of the frames are formulas of the platform (**Insert formula** of the Canvas): SVG pictures drawn by
MathJax that keep their LaTeX, colour and size. They are edited in the platform: with the Canvas being edited, double
click on a formula (or select it and **Edit formula**). `build.py` makes them with the same code as the frontend
(`../render_formulas.ts` → `canvasFormula.ts`), so they are identical to those inserted by hand.

## Building `viewer_data.zip`

`python3 build.py` (from any folder) writes `viewer_data.zip` next to the script. It needs PyYAML, the frontend of this
repository with its `node_modules` (`../../images/frontend/app`: the formulas are drawn with its `canvasFormula.ts`
and its `tsx`) and, for the 3D model of frame 12, Go (`fem_viewer/` runs `nodes/cantilever.js` with the platform's
`go.fem` from `../../images/pipelines` and keeps its `fem.ToViewer` as `fem.SaveToSlide` would). The adjustments made
by hand in the platform (the ball and its label on the cover, the lines and arrows of the solid in frame 2, the
contours of the map with kr = 0) are in the script (`ADJUSTED` and the panel `ex2-contours-0`). The loose files go to
`out/` (not in git).

## Units

EA in kN, L in m, P in kN (0 to 40), q in kN/m (0 to 40), kr in kN/mm. The displacements are in mm and the energy in
J (= kN·mm), with k = EA/L = EA/(1000·L) kN/mm. The default values are EA = 2000 kN, L = 1 m, P = 10 kN, q = 10 kN/m
and kr = 2 kN/mm.

## Frames

1. **Cover**.
2. **Total potential energy**: Π = U − W, with the strain energy, the potential of the loads and the kinematically
   admissible fields.
3. **The principle**:
   - δΠ = 0 ⇔ virtual work ⇒ equilibrium (Euler–Lagrange).
   - δ²Π > 0 ⇒ minimum, and uniqueness.
   - Clapeyron: Π* = −U* = −½W*.
4. **Bar and finite elements**:
   - Linear element: kₑ and fₑ (with q, nodal loads qL/2).
   - Π(u) = ½uᵀKu − fᵀu and Ku = f.
   - K is the Hessian.
5. **Example 1 · The problem**:
   - A fixed bar with two elements, a uniform q and P at the end.
   - Π(u₂,u₃), K, f, det K = k².
   - Solution: u₂* = (PL + 3qL²/2)/EA, u₃* = (2PL + 2qL²)/EA. It is exact at the nodes.
6. **Example 1 · The surface**:
   - The 3D surface of Π(u₂,u₃), drawn as a bowl: only where Π ≤ Π* + 2|Π*| (the rim, at +|Π*|, smooth:
     `clipAbove`), in a window centred on the minimum that holds it; the pipeline calculates the rim (`cap`) and the
     window (`window`).
   - A simulator with EA, L, P and q.
   - A chart of u(x): the exact solution (formula) and the FEM nodes.
   - At the top, the live minimum: u₂*, u₃* and Π*.
7. **Example 2 · The problem**:
   - A spring kr and one element.
   - Π(u₁,u₂), K, det K = kr·k.
   - Solution: u₁* = (qL+P)/kr.
8. **Example 2 · The surface**:
   - The 3D surface of Π(u₁,u₂), drawn only where Π is below the rim of the bowl of a spring as stiff as the bar
     (kr = k), in a window that does not depend on kr: as kr is lowered the bowl stretches and sinks along u₁ = u₂, and
     with kr = 0 it is an open channel that goes down without limit until it leaves the window.
   - A simulator with kr (from 0 to 10).
   - A chart of Π along the bottom of the valley: a parabola, and with kr = 0 a straight line that goes down without
     limit.
   - At the top, the minimum or the warning "THERE IS NO MINIMUM", and det K.
   - As kr is lowered, the minimum moves towards the corner of the window and then leaves it.
9. **When kr → 0**:
   - Fixed contours of Π with kr = 2 (closed, with a minimum) and with kr = 0 (open, without minimum).
   - The null vector (1,1) of K: a rigid body motion.
   - The cases qL + P ≠ 0 (no minimum) and qL + P = 0 (infinitely many minima).
10. **2D solids · Voigt notation**:
    - ε = [εx, εy, γxy]ᵀ (with the operator of derivatives on u = [u, v]ᵀ) and σ = [σx, σy, τxy]ᵀ.
    - Plane stress: σ = D ε, with a symmetric D(E, ν); σz = τxz = τyz = 0, dΩ = t dA, dΓ = t ds.
    - Π = ∫½ εᵀD ε t dA − ∫uᵀb t dA − ∫uᵀt̄ t ds, and with indices Π = ∫½ εₖDₖₗεₗ t dA − ∫uⱼbⱼ t dA − ∫uⱼt̄ⱼ t ds.
11. **2D solids · derivative with respect to a**:
    - u = N a ⇒ uⱼ = Nⱼₚaₚ; ε = B a ⇒ εₖ = Bₖₚaₚ (a: the displacements of the nodes).
    - U = ∫½ Bₖₚaₚ Dₖₗ Bₗᵣaᵣ t dA ⇒ ∂U/∂aᵢ = (∫Bₖᵢ Dₖₗ Bₗᵣ t dA) aᵣ = Kᵢᵣ aᵣ (with ∂aₚ/∂aᵢ = δₚᵢ and Dₖₗ = Dₗₖ).
    - ∂W/∂aᵢ = fᵢ = ∫Nⱼᵢbⱼ t dA + ∫Nⱼᵢt̄ⱼ t ds.
    - ∂Π/∂aᵢ = Kᵢᵣaᵣ − fᵢ = 0 ⇒ K a = f, with K = ∫BᵀDB t dA and f = ∫Nᵀb t dA + ∫Nᵀt̄ t ds.
    - The 3-node triangle: constant B, Kₑ = t Aₑ BᵀDB (6 × 6), with its degrees of freedom a₁ … a₆.
12. **2D solids · cantilever**:
    - A cantilever of L × h and thickness t, fixed on the left, with a vertical q (kN/m of edge) on the right edge:
      P = q·h.
    - A simulator with t (mm), h (m), L (m), E (GPa) and q (kN/m); ν = 0.3.
    - A structured "cross" mesh of TR03 triangles: each cell (10 in the depth and, along, those that leave them almost
      square, from 12 to 100) is split into 4 triangles with a node at its centre. It is symmetric and each node of the
      boundary touches the same triangles, so the stresses averaged at the nodes come out smooth (with alternating
      diagonals, σx waved near the clamp).
    - A button **Calculate** and its 3D model (`fem.ViewerUpdate`): the deformed shape and the results (choose *Von_Mises* or *Stress_Sx* in
      the panel).
    - At the top: the deflection at the tip against beam theory (bending + Timoshenko shear; with this mesh the TR03
      gives −1 % to −5 %), Π*, |u*| and the largest von Mises stress.
    - A chart of Π along the direction of the solution, u = s·u*/|u*|: Π(s) = ½W*(s/|u*|)² − W*(s/|u*|), with
      W* = fᵀu*. It is a parabola with its minimum at s = |u*|, where Π* = −½W*. |u*| is the norm of the vector of all
      the nodal displacements, so it depends on the mesh.
13. **Conclusions**.

The pipeline has two tabs. *Bars* (View): the simulators of examples 1 and 2 send their values with the scope of their frame
(`"$slide": "energy:<frame>"`) and the node *Bar solution*, a formula, answers in `dtm2sim` with the same scope. *Cantilever*
(Operate): the button launches the Action `calculate_cantilever`, and `nodes/cantilever.js` solves it. So the answer of example 1 does not reach the panels of example 2
nor the other way round. The formulas of the surfaces take EA, L, P, q and kr from that answer; before the first
answer they use the default values.
