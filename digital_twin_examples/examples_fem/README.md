# Examples_FEM: what go.fem can do, one example per slide

A digital twin with 91 worked examples of the finite element solver of the platform (`go.fem`), one per slide,
and a chat assistant that builds geometry and FEM models. The examples cover every capability of `go.fem`: frames
and trusses, load combinations, plates and shells, the 2D and 3D continuum, buckling, geometric and material
nonlinearity, contact and ground supports, modal, spectrum, harmonic and transient dynamics, heat and electricity,
bodies of revolution, large plastic strains, residual stresses, thermal contact and wear,
fabric and cables, and the tools that import models (sopy_fem, Blender scenes). Where an example is a benchmark,
its slide shows the target value, the difference and the reference.

## Each slide

- **Simulator** (left). Its title says which sliders are live:
  - **Live sliders** (loads, temperatures, pressures, instants): press *Start simulation* and move them. Nothing is solved: the model
    saved in the slide already has the results of each load, or of a grid of values, and the sliders only combine them.
  - **Calculate**: the other sliders and the lists (geometry, mesh, supports, type of analysis) need a new analysis. Choose the values
    and press the button.
  - Every role may do both, Viewers too, and each person sees its own results.
- **3D model**: the mesh and the results.
- **Results (live)** and, where the example has curves, a chart.
- **About this example**: what it shows, the benchmark with its reference, and the results at the default values.
- **Model JSON (default values)**: the model given to `fem.Solve`, to copy into a Function node or into the chat.

The first slide has the index of the examples; the last, **Workshop**, an empty 3D Model panel for the chat.

## Setting it up

1. Images `pipelines`, `admin_api` and `frontend` from the branch `multi_account`, published together (the examples from 75
   on need the latest `go.fem`: bodies of revolution, large strains, two-way thermomechanics, wear).
2. Create an asset from `assetTopicsRef.json` and `assetSensorsRef.json` (the examples use no devices), and in it a
   digital twin with the chat assistant on. The icon is `examples_fem.svg`.
3. In the Viewer: *Viewer data › Load files…* with `viewer_data.zip`, and load everything. It brings the layout, the
   pipeline, the FEM models of every slide and the Blender scene of the slide *A structure from a 3D scene*.
4. If the node **FEM and Blender assistant** does not start, open it and choose a language model (the pipeline leaves
   `eu.anthropic.claude-haiku-5-5`). The Blender service (`osi4iot service blender on`) is needed only for geometry from the chat.
5. Saving models from the chat needs the panel's permission, which an Editor gives; viewing does not. Slide 88, whose node saves
   its model (`modelFromPipeline: true` in its header), has it already; its button *Save in the slide* is for Editors, and so is
   the study of slide 92.

## The pipeline

It has tabs (docs/pestanas_pipeline.md), written by `build.py`:

| Tab | Class | What it has |
|---|---|---|
| One per category with live sliders, with its name | View | `Listen sim2dtm` → one Function per example → `Publish dtm2sim`. It solves nothing |
| *Calculate: …*, one per category | Operate | One **Action** per button (`calculate_<slide>`) → the Function of the example, which builds the model, solves it and answers who pressed it → `Publish dtm2sim` |
| *Server* | Operate | Slide 92: its FEM Runner node and what it says |
| *Assistant* | Operate | The chat |

Each node answers only the messages of its slide (`$slide`). The chat: `Listen sim2llm` → **AI Agent** (MCP servers `fem_solver`, `fem_results`,
`blender`, `calculate_expression1`; skills `fem-modelling`, `materials`, `blender-scenes`…) → `Publish llm2sim`.

## The examples

The number is that of the file in `examples/`. The Viewer counts the introduction as slide 1, so the example 91 is its slide 92;
the texts of the slides use the numbers of the Viewer.

| # | Example | Category | Benchmark |
|---|---|---|---|
| 01 | Cantilever beam | Beams and frames | tip deflection P·L³/(3EI) + q·L⁴/(8EI) |
| 02 | Simply supported beam | Beams and frames | midspan deflection by the influence line, reactions by statics |
| 03 | Load cases and combinations (EN 1990) | Beams and frames | hogging moment over the middle support (w1 + w2)·L²/16 |
| 04 | Support settlement | Beams and frames | M = 6EIΔ/L² (both ends clamped), 3EIΔ/L² (propped) |
| 05 | Hinges and semi-rigid connections | Beams and frames | end moment qL²/12 / (1 + 2EI/(kL)) |
| 06 | Deep beams (Timoshenko) | Beams and frames | P·L³/(3EI) + P·L/(G·Av), Av = 5/6·b·h |
| 07 | Inclined supports | Beams and frames | R = P/(2·cos α) across the plane |
| 08 | Beam on elastic foundation (Winkler) | Beams and frames | Hetényi: w = P·λ/(2k), M = P/(4λ), λ = (k/4EI)^¼ |
| 09 | 3D building frame with slabs | Beams and frames | equilibrium: the reactions balance the weight, the live load and the wind |
| 10 | Rigid offsets | Beams and frames | beam hinged at the faces: M = q·Lc²/8 over the clear span Lc |
| 11 | 3D frame in bending and torsion | Beams and frames | δ = P·a³/3EI + P·b³/3EI + P·b²·a/GJ |
| 12 | Stresses in cross sections | Beams and frames | σ = N/A + M·(h/2)/I at the bottom of the beam |
| 13 | Temperature loads on frames | Beams and frames | N = −E·A·α·ΔT (restrained), tip deflection α·ΔTy·L²/(2h) (free) |
| 14 | Pratt truss bridge | Trusses and bars | method of sections: top chord at midspan −M/h, end diagonal −R/sin θ |
| 15 | Space truss (tripod) | Trusses and bars | the leg forces from the equilibrium of the apex (3 × 3 system) |
| 16 | Tension-only bracing | Trusses and bars | the working diagonal carries H·√2; the other one is slack |
| 17 | Supports that only push | Trusses and bars | the far end lifts off qL⁴/(24EI); the loaded span is simply supported |
| 18 | Bars in tension (BAR02, BAR03) | Trusses and bars | u(L) = P·L/EA + q·L²/(2EA); N(0) = P + q·L |
| 19 | Euler buckling of columns | Stability and large displacements | Pcr = π²EI/(K·L)²: K = 1, 2, 0.699, 0.5 |
| 20 | Buckling with its own weight | Stability and large displacements | P + 0.3·q·L ≈ π²EI/(4L²) (Timoshenko & Gere) |
| 21 | Lateral–torsional buckling | Stability and large displacements | Mcr = (π/L)·√(E·Iy·G·J) under a uniform moment |
| 22 | Columns past buckling (elastica) | Stability and large displacements | elastica: P/Pe = (2K(p)/π)², δ/L = p/K(p); imperfect: δ = a·(P/Pe)/(1 − P/Pe) |
| 23 | Snap-through of a shallow truss | Stability and large displacements | limit load 2·EA·h³/(3√3·L³) (von Mises truss) |
| 24 | A cantilever rolled into a circle | Stability and large displacements | tip at (EI/M)·sin θ, (EI/M)·(1 − cos θ), θ = M·L/EI |
| 25 | Large deflection of a cantilever | Stability and large displacements | Bisshopp & Drucker / Mattiasson: the elastica of a cantilever under a tip load |
| 26 | Plastic collapse of a clamped beam | Plasticity | first hinges at 12·Mp/L², collapse at 16·Mp/L² |
| 27 | Pushover of a portal frame | Plasticity | sway mechanism: base shear 4·Mp/h |
| 28 | Plasticity of the continuum (von Mises) | Plasticity | εp = (σ − fy)/H; the strip contracts across by ν·σ/E + εp/2 |
| 29 | Plastic collapse of a plate | Plasticity | Mp = (2/√3)·fy·b·t²/4 in plane strain (about 4 % less with 7 points across) |
| 30 | 2D elements: a cantilever in plane stress | 2D continuum | Timoshenko beam: P·L³/(3EI) + P·L/(κ·G·A), κ = 5/6 |
| 31 | Plate with a hole (Kirsch) | 2D continuum | Kt = 3 (Kirsch); finite width Kt = (2 + (1 − d/W)³)/(1 − d/W) (Heywood) |
| 32 | Thick cylinder under pressure (Lamé) | 2D continuum | Lamé: σθ(a) = p·(a² + b²)/(b² − a²), u(a) in plane strain |
| 33 | Gravity dam | 2D continuum | the water push γ·hw²/2 and the weight ρ·g·A are the reactions |
| 34 | Rectangular plate (Navier) | Shells and plates | w = α·q·a⁴/D (Timoshenko & Woinowsky-Krieger, tables 8 and 35) |
| 35 | Scordelis–Lo roof | Shells and plates | vertical displacement at the middle of the free edge 0.3024 (MacNeal & Harder, 1985) |
| 36 | Rectangular water tank | Shells and plates | the reactions carry the weight of the water γ·lx·ly·hw |
| 37 | Line hinges in slabs | Shells and plates | hinged strip: clamp moment q·a²·b; Σ reactions q·2a·b |
| 38 | Composite laminate (CFRP) | Shells and plates | classical lamination theory: ply stresses and Tsai–Wu index computed by hand |
| 39 | Thick plates (DKMT) | Shells and plates | a plate strip as a Timoshenko beam: P·L³/(3EI) + P·L/(κ·G·A) |
| 40 | Buckling of a plate in compression | Shells and plates | Ncr = k·π²·D/b², k = min over m of (m·b/a + a/(m·b))² |
| 41 | Solids: tetrahedra, bricks, wedges and pyramids | Solids | Timoshenko beam: P·L³/(3EI) + P·L/(κ·G·A) |
| 42 | Footing on the ground (one-way) | Contact and ground | p max = N/B·(1 + 6e/B) within the core; 2N/(3·(B/2 − e)) beyond B/6 (only pushing) |
| 43 | Hertz contact of a cylinder | Contact and ground | Hertz: a = √(4PR/(πE*)), p0 = 2P/(πa) |
| 44 | Contact between meshes that do not match | Contact and ground | the contact patch test: a uniform pressure goes through uniform |
| 45 | Sliding with friction | Contact and ground | the friction force μ·N once it slides |
| 46 | Self contact | Contact and ground | a square tube crushed into plastic lobes (explicit dynamics, precomputed; its slider lowers the head): mean force of Abramowicz–Jones, within 25 % |
| 47 | A block that slides to a stop | Contact and ground | it stops after v0²/(2μg), having dissipated ½·m·v0² |
| 48 | Natural frequencies of a cantilever | Dynamics | f = λ²/(2πL²)·√(EI/ρA), λ = 1.8751, 4.6941, 7.8548 |
| 49 | Shear building | Dynamics | ωj = 2·√(k/m)·sin((2j − 1)·π/(2(2n + 1))) for n equal storeys |
| 50 | Vibration of a plate | Dynamics | f_mn = (π/2)·(m²/a² + n²/b²)·√(D/(ρt)) (simply supported) |
| 51 | Response spectrum (EN 1998-1) | Dynamics | Sa(T) of EN 1998-1 §3.2.2; base shear m·Sa for one mass |
| 52 | Frequency response (harmonic) | Dynamics | the resonance at f1 = 1.8751²/(2πL²)·√(EI/ρA); peak ≈ static/(2ξ) |
| 53 | Harmonic base motion and fem.Amplification | Dynamics | relative amplitude (A/ωn²)·D(β, ξ), D = 1/√((1 − β²)² + (2ξβ)²) |
| 54 | A load applied suddenly (Newmark) | Dynamics | peak = static·(1 + e^(−πξ/√(1 − ξ²))): twice the static without damping |
| 55 | Earthquake time history | Dynamics | the portal as one degree of freedom: fem.SdofDuhamel (exact for piecewise linear ground motion) |
| 56 | A pendulum (large rotations in time) | Dynamics | period 4·√(L/g)·K(sin²(θ0/2)), longer than 2π·√(L/g) at large amplitudes |
| 57 | Heat through a wall | Heat and electricity | q = (Tin − Tout)/(1/h_in + L/k + 1/h_out) |
| 58 | A cooling fin | Heat and electricity | T(L) = T∞ + (Tb − T∞)/cosh(mL); Q = √(hPkA)·(Tb − T∞)·tanh(mL) |
| 59 | Heat generated inside | Heat and electricity | Tmax = T0 + qv·L²/(8k) |
| 60 | Radiation and convection | Heat and electricity | q = h·(T − T∞) + ε·σ·(T⁴ − Tsur⁴) solved for T |
| 61 | Heating in time | Heat and electricity | a semi-infinite body: T = T0 + (T1 − T0)·erfc(x/(2√(α·t))) |
| 62 | Thermal stresses in time (thermomechanical) | Heat and electricity | at the end the bar is at the air's temperature: N = −E·A·α·(T∞ − Tref) |
| 63 | A restrained plate heated | Heat and electricity | σ = −E·α·ΔT/(1 − ν) (plane stress, held on all its sides) |
| 64 | A Wheatstone bridge (electrical) | Heat and electricity | the current in the bridge by nodal analysis; 0 when R1/R2 = R3/R4 |
| 65 | A hanging cable (elastic catenary) | Membranes and cables | Irvine's elastic catenary (solved exactly by bisection): sag and horizontal tension |
| 66 | An air-supported hall | Membranes and cables | a cylinder under pressure: hoop N = p·R, axial N = p·R/2 (far from the ends) |
| 67 | A model of sopy_fem | Tools | the results of sopy_fem itself (testdata/sopy/structural_TRUSS02): N = F·√2, ux = 0.19142·F/10 |
| 68 | A structure from a 3D scene | Tools | Σ reactions = the weight of steel and granite + the load on the top |
| 69 | A cable struck by a load (membrane dynamics) | Membranes and cables | without damping the energy is kept (balance ≈ 10⁻⁸); with damping it comes to rest: reactions = weight + P |
| 70 | Airbag: two flat discs into a sphere | Membranes and cables | a balloon of neo-Hookean rubber inflated to a volume: p = 2·μt/R, tension μt, every point within 2 % of the sphere |
| 71 | A cube into a sphere | Membranes and cables | the same for a closed cube: its edges and corners disappear |
| 72 | Two contact methods: penalty and dual multipliers | Contact and ground | a roller dragged over a soft block, solved by both: shear = μ·p where it slides; penetration, pressures and iterations side by side |
| 73 | Contact in 3D: a half ring dragged askew, two methods | Contact and ground | friction between solids in 3D by both methods: size μ·N, direction against the drag (it turns with it); penetration, pressures and iterations side by side |
| 74 | Hertz contact in 3D: a ball on a plane | Contact and ground | a = ∛(3PR/(4E*)), p0 = 3P/(2πa²) (within 2 %); the pressure on the print against Hertz's; small and large displacements |
| 75 | Necking of a round bar (large plastic strains) | Plasticity | Considère, for the straight bar: the load is largest where σ = H, Pmax = A0·H·e^(−(1 − fy/H)) |
| 76 | Centrifugal stresses in a spinning disc (body of revolution) | 2D continuum | σθ(a) = ρω²/4·((3 + ν)·b² + (1 − ν)·a²) at the edge of the hole (Timoshenko) |
| 77 | A strip that heats as it is pulled (two-way coupling) | Heat and electricity | pulled fast: ΔT = χ·∫σ·dεp/(ρc) − T0·α·σ/(ρc) |
| 78 | Residual stresses of a weld (hot plasticity) | Heat and electricity | cold again, the seam is left in tension at its yield strength at 20 °C, in equilibrium with the compression beside it |
| 79 | A gap that closes with the heat (thermal contact) | Contact and ground | p = E/(2L)·(α·L·(Th − Tc) − gap); q = (Th − Tc)/(2L/k + 1/h(p)) |
| 80 | A brake pad: the heat of the friction | Contact and ground | the heat held by the two bodies is the work of the friction, μ·p·A·s |
| 81 | A round pin that wears flat (Archard) | Contact and ground | the volume worn is k·N·s, whatever the shape of the pressure |
| 82 | A mesh of bricks, wedges, pyramids and tetrahedra | Solids | in tension the stress is uniform, exactly F/A in every element: the patch test |
| 83 | A double pendulum (explicit method with hinges) | Dynamics | the equations of the double pendulum of two point masses, integrated by Runge–Kutta |
| 84 | Load cases and an earthquake, added up in the viewer | Dynamics | each combination against `fem.Solve` of all its loads together; the earthquake against the direct transient (Newmark) |
| 85 | Response spectrum combined with the loads, and the envelope | Dynamics | the spectrum against the `spectrum` analysis of `fem.Solve`; the envelope against the combinations one by one |
| 86 | Reduced model (ROM) of a nonlinear analysis | Stability and large displacements | a strip that bends and twists, 25 analyses as 11 fields (precomputed; the sliders only change their coefficients): against two analyses that are not among the cases, and the elastica |
| 87 | Save a model in a slide (`fem.SaveToSlide`) | Tools | a building designed with the sliders that a button saves in the slide, for everyone and for later; the reactions balance the loads |
| 88 | A pressure vessel (solid of revolution) | 2D continuum | Lamé: thick tube with closed ends, σθ(a) = p·(a² + b²)/(b² − a²), and thick sphere, p·(b³ + 2a³)/(2(b³ − a³)) |
| 89 | An inflated hall under two winds (parametric model) | Membranes and cables | the hoop force p·R at the crown; a point between the analyses (400 Pa, side wind 75 Pa) against its own analysis |
| 90 | A truck crossing a bridge (moving load) | Beams and frames | the moment over the first pier, interpolated between two positions, against fem.Solve with the truck exactly there |
| 91 | Calculate on the server (FEM Runner node) | Tools | the hoop force p·R at the crown, live; a button sends a study of 143 membrane analyses (finer mesh, about a minute of CPU) to fem_runner through a FEM Runner node, and its results come back to the slide |

## Building it again

`python3 build.py` runs every example with the platform's own code (`runner/`, Go with goja, the `fem` package of
`images/pipelines`), checks each benchmark against its tolerance, each slider at its ends and every list option,
the time (under 3.5 s) and the size of each update (under 700 kB), and writes `viewer_config.json`,
`pipeline.yml` and `viewer_data.zip` (the old one goes to `backups/`). `python3 build.py <ids…>` tries some examples
without writing anything; `--check` adds the variants.

An example too long to solve live has `precomputed: true` in its header (`46_self_contact`, the crushed tube by
explicit dynamics, about a minute): the runner solves it once with a long time limit, saves its animation in the
slide, and the node is given its results (`PRECOMPUTED`, prelude_precomputed.js), without a button *Calculate*.
Its function `precomputedAt(PRECOMPUTED, p)` says what its sliders choose, such as an instant of that run: the results there, and the
animation of the 3D model stopped at it. In `86_reduced_model` they change the coefficients of a reduced model, which the
function returns in `message`; the files saved in the slide are then those of `export` in what `example` returns.

Each example is `examples/NN_<slide>.js`: a YAML header (title, category, benchmark, simulator, about, charts) and a
function `example(p, fem)` that returns the model, the options of the viewer and a report (rows with their targets).
`prelude.js` is the part that the nodes that calculate share, `table.js` the table of results, `prelude_view.js` that of the
nodes of the View tabs.

**Live sliders.** The header `live: {P: load, q: load}` names the sliders that the View tab answers, each with its kind:

| Kind | What the build does | Exact |
|---|---|---|
| `load` | One analysis with that load alone, a state of the saved model; the slider is its factor | Yes, in a linear model |
| `speed` | The same, with the square of the slider (centrifugal loads) | Yes |
| `ends` | A parametric model with the slider at its two ends | Only if the results are linear in it |
| `all` | A parametric model with every value of the slider (nonlinear analyses) | At those values |

`build_live.js` makes those analyses, `live.js` combines them, and `build.py` compares the live answer with `fem.Solve` at values
that are not among them: the report within the tolerance of the example, and each field of the 3D model. With another slider away from
its default value, the View node asks to press *Calculate*. `liveFirst` keeps only the first item of a long list of the report, and
`liveTolerance` sets another tolerance. A View script may not exceed 400 kB nor take more than 300 ms.

It needs Go; the platform's go.fem is read from `../../images/pipelines` in this repository. build.py sets `GOFLAGS` and
`CGO_LDFLAGS` itself.
