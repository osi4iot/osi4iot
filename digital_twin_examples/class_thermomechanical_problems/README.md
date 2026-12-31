# Class · Thermomechanical problems

Follows slides 27 and 28 of the course's *Introduction to the FEM* (σ = D(ε − ε⁰) + σ⁰, f_ε and f_σ). It is an OSI4IOT
digital twin with one Canvas slide of 14 frames, four simulators and a pipeline that solves them with go.fem.

## Files

| File | What it is |
|---|---|
| `viewer_data.zip` | What is loaded in the platform: Canvas, panel layout, initial 3D models, simulator and pipeline |
| `build.py` | Builds `viewer_data.zip` (and loose copies in `out/`, not kept in git) |
| `nodes/plate.js` | Function node of cases a, b and c (plates with a ΔT, TR03, plane stress) |
| `nodes/wall.js` | Function node of the furnace wall (transient thermomechanical, one-way coupling) |
| `fem_viewer/` | Go program that makes the initial 3D models with the platform's go.fem (it only reads it) |
| `thermomechanical_problems.svg` | Icon of the digital twin |

The formulas are drawn by `../render_formulas.ts`, as the platform's *Insert formula* draws them.

## How to use it

> **A conceptual asset.** A topic of a course is not a thing in a place: create its asset with the nature
> **Conceptual** (Create asset › Nature), which has no position and is not on the map. In *Group admin › Asset
> graph* put it in the folders of the group that make the course (*New group folder*: the course, then a folder per
> block), with the other topics. The students find it in the **Contents** view, beside the map of the home page, and
> open its digital twin from there.

1. In the digital twin: **Viewer data › Load files…** and choose `viewer_data.zip`. The Canvas, the panels, the four
   initial 3D models, the simulator format and the pipeline (an Action per simulator → Plates | Wall → Publish) are loaded.
2. Deploy the pipeline if the platform asks for it.
3. Go through the frames with ◀ ▶ (or PageUp / PageDown).
4. In frames 9, 10, 11 and 13 choose the values in their simulator and press **Calculate**: the 3D, the charts and
   the result texts are updated for who pressed it.

## The frames

| # | Content |
|---|---|
| 1 | Title |
| 2 | Starting point: slides 27 and 28 (σ = D(ε − ε⁰) + σ⁰, K a − f = q, f_ε, f_σ, f_b, f_t) |
| 3 | When ε⁰ (thermal, shrinkage, fabrication…) and σ⁰ (residual, prestress, ground…) appear |
| 4 | The 3-node triangle: B, ε⁰ = αΔT[1 1 0]ᵀ, f_ε = Bᵀ D ε⁰ t A = EαΔT t /(2(1−ν)) [b₁ c₁ b₂ c₂ b₃ c₃]ᵀ |
| 5 | Assembly, stresses σ = D(B a − ε⁰) + σ⁰, reactions and the three cases that follow |
| 6 | Transient thermal problem: equation, boundary conditions, C Ṫ + K_T T = F and its matrices in the triangle |
| 7 | Time integration with the θ method and the characteristic time e²/a |
| 8 | One-way thermomechanical coupling: the scheme of each step and when it is not enough |
| 9 | **Simulator a**: determinate supports, uniform ΔT → it expands, σ = 0 and R = 0 (ΔL = αΔT·L exactly) |
| 10 | **Simulator b**: indeterminate, uniform ΔT → σx = −EαΔT and R = EαΔT·h·t (sliders, exact); fixed ends, peaks at the corners |
| 11 | **Simulator c**: determinate with a hotter core → R = 0 but self-equilibrated stresses (chart of the cut x = L/2) |
| 12 | The wall of a furnace: model, data of the refractory concrete and the free-plate formula |
| 13 | **Wall simulator**: furnace T, thickness, inner convection and instant shown; 3D at that instant, profiles T(x), σy(x) against the theory and the history of temperatures |
| 14 | Conclusions |

### The simulators

- **a, b, c** (`plate.js`): structured "cross" mesh (4 triangles per cell), plane stress, 10 cm thick, ν = 0.3. The
  colours of the 3D go from −EαΔT to +EαΔT in cases b and c, so that they can be compared. In case a, whose stresses
  are zero (the mesh only gives numerical noise, of the order of 1e-5 Pa), they go from −1 Pa to +1 Pa: the legend
  shows they are almost zero and everything has the colour of zero. Each simulator is told by its parameters:
  `support` is b and `dTn` is c.
- **Wall** (`wall.js`): a slice 4e high, plane strain, 16 × 64 cells. The furnace rises from 20 °C to T_h in 2 h.
  48 h are simulated in 96 steps with θ = 1; each step solves the thermal problem and then the mechanical one. It
  takes about 120 ms. Determinate supports: the wall lengthens and bends freely, so the stresses σy are only those of
  the non-linear part of T(x). They match the free-plate formula inside the wall. At the hot face, at the start, the
  mesh gives a bit less than the theory, because the gradient is very steep. At 48 h, with a thin wall, T is almost
  linear and σy → 0. The 3D also has `Stress_Sz`, the stress along the wall, which is large because that expansion is
  prevented (case b). That is why furnaces have expansion joints.
- The node keeps the history of the row at mid-height (the temperature of its nodes and σy of the triangles that touch
  them, at the 97 instants), without asking for the whole fields of the wall. That history depends only on T_h, e and
  hᵢ and the node caches it: changing the instant t only remakes the 3D (`fem.ViewerUpdate`, which simulates the
  48 h again). Changing T_h, e or hᵢ costs two analyses.
- go.fem has no load of initial stresses σ⁰: σ⁰ is explained in the theory (frames 2 to 5) and the simulators use
  thermal strains.

## Rebuilding the zip

It needs Python 3 with PyYAML, Go (for `fem_viewer`, which uses `../../../images/pipelines` only as a dependency) and
the dependencies of the frontend installed (`images/frontend/app`, for `tsx` and MathJax).

```bash
python3 build.py
```

If the presentation is retouched in the platform and exported again, the exported zip is the good one. Running the
script again would undo those retouches unless they are carried into `build.py`.
