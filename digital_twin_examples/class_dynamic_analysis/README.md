# Dynamic analysis of structures — a digital twin with an interactive presentation

A digital twin to teach the class of *Dynamic analysis*. It is one slide with a Canvas of 20 frames: the theory in
formulas, a simulator in each lesson and a real experiment with an aluminium bar and a phone.

## Files

| File | What for |
|---|---|
| `viewer_data.zip` | The whole Viewer: layout (35 panels), Canvas, 3D model and FEM results of the frame of the experiment, simulator format and pipeline |
| `build.py` | Builds `viewer_data.zip` from the files below |
| `canvas.json` | The Canvas: texts, drawings and the LaTeX of the formulas (`build.py` draws them as the platform does) |
| `viewer_config.json` | The slide and its 35 panels |
| `pictures/` | The drawings of the cart, which the panels move |
| `simulator_format.json` | The simulator of the experiment |
| `pipeline.yml`, `nodes/` | The pipeline and its three Function nodes: *Lessons*, *The bar moves* and *Vibration analysis* (`build.py` puts the scripts of `nodes/` in the pipeline) |
| `assetTopicsRef.json` | Topics of the asset: `dev2pdb_1` (the accelerations of the phone) and `dev2pdb_2` (the results of the analysis) |
| `assetSensorsRef.json` | Sensors of the asset, in `dev2pdb_2`: sensor_1 `frequency` (Hz), sensor_2 `young_modulus` (GPa) and sensor_3 `damping_ratio` (%) / `log_decrement`. In `dev2pdb_1`: sensor_4, *Mobile motion*. The displays of the GLB already use sensor_1 and sensor_2 |
| `dynamic_analysis.svg` | The icon of the digital twin |

## Steps

1. **Create the asset** from `assetTopicsRef.json` and `assetSensorsRef.json`, and its digital twin (with `sim2dtm` and
   `dtm2sim`).

   > **A conceptual asset.** A topic of a course is not a thing in a place: create its asset with the nature
   > **Conceptual** (Create asset › Nature), which has no position and is not on the map. Its sensors, the Mobile
   > motion of the phone among them, are allowed: only geolocation sensors are not. In *Group admin › Asset graph* put
   > it in the folders of the group that make the course (*New group folder*: the course, then a folder per block),
   > with the other topics. The students find it in the **Contents** view, beside the map of the home page, and
   > open its digital twin from there.

2. **Load the data:** in the Viewer, *Viewer data › Load files…* with `viewer_data.zip`, and load everything. The model
   `Aluminum_bar_20cm_80cm.glb` and its FEM results go to frame 18.
3. **Try the lessons:** present the slide. In each frame with a simulator, press **Start simulation** and move the
   sliders: each student moves its own. In frames 9, 12, 13 and 15, which solve with `go.fem`, press **Calculate**. In frame
   19, *Set the bar* (only the Editors can) keeps the data of the bar.
4. **Do the experiment:**
   - Lay the phone flat on the bar, near the tip.
   - On the phone: *Mobile sensors*, topic `dev2pdb_1`, **Mobile motion**, at 50 Hz and for 30 s. (*Mobile
     accelerations* also works, but the 3D model then moves with the acceleration turned into a deflection, not with
     the rotation measured.)
   - Give the tip a sharp blow and do not touch the bar again.
   - In frame 18, the 3D model moves with the bar and the displays give *f* and *E*. The analysis is in frame 19.

## Frames

| # | Frame | Interactive |
|---|---|---|
| 1 | Cover | — |
| 2 | Dynamic loads: deterministic and random, periodic and non-periodic | A chart with the kinds of load |
| 3 | Static against dynamic: inertia forces (D'Alembert) | — |
| 4 | A system of 1 DOF; the bar with the phone as 1 DOF: k = 3EI/a³, m ≈ M + 33/140·ρAL → ≈ 2.19 Hz | m, k, ξ, u₀, u̇₀, p₀, f_p → the animated cart (spring, damper, arrow of p(t)) and u(t) with p(t)/k and the cursor |
| 5 | Undamped free vibration | m, k, u₀, u̇₀ → the cart without damper, u(t), ω, T, f, A, ψ |
| 6 | Damped free vibration, logarithmic decrement | f, ξ, u₀, u̇₀ → the cart with damper, u(t) with its envelope and the three cases |
| 7 | Harmonic load | β, ξ, f, p₀/k → the cart with p(t), D(β) with its point and the response (transient + steady state) |
| 8 | Resonance and response zones | D(β) on a log scale and φ(β) |
| 9 | Arbitrary load (Duhamel) | A rectangular, half-sine or triangular pulse; t_d/T, ξ → u(t) and the shock spectrum |
| 10 | Several DOF: virtual work → M ä + C ȧ + K a = P(t) | — |
| 11 | Natural modes: eigenvalues, orthogonality, normalization | — |
| 12 | Modes of the bar (Hermite beam elements) | Number of elements, E and mass of the phone → shapes and error of f₁–f₃ |
| 13 | Rayleigh damping | f₁, f₂, ξ₁, ξ₂ → α, β, ξ(f) and the ξ of the modes of the bar |
| 14 | Modal equations | — |
| 15 | Modal superposition: a blow at the tip | Modes added (1–3), ξ and impulse → the response and the contribution of each mode |
| 16 | Direct integration: Newmark | — |
| 17 | Newmark: stability and accuracy | Method (average, linear, central differences), Δt/T and ξ → exact against Newmark |
| 18 | Experiment: the real bar | The 3D model moving, displays and live accelerations |
| 19 | Experiment: analysis | The signal with its peaks and the fit e^(−ξωt), the spectrum; a simulator with L, mass of the phone, nominal E and 3D scale |
| 20 | Conclusions | — |

## Pipeline (three tabs)

- ***Lessons* (View) and *Calculate* (Operate): Listen sim2dtm, or the Action of a button → Lessons → Publish dtm2sim.**
  - Each simulator sends its frame in `"$slide"`, and the answer goes back to that frame only.
  - The pipeline calculates the curves: closed-form solutions, Newmark, beam modes by inverse iteration with consistent
    matrices and the point mass of the phone, and Rayleigh.
- ***Experiment* (Operate): Listen dev2pdb_1 (phone) → The bar moves → Publish dtm2sim (frame 18).**
  - Each sample moves the 3D model: u = −a/ω² at the phone, taken to the tip with the shape of mode 1 →
    `femResultsModalValues`.
- **Listen dev2pdb_1 → Every 2 s (Batch) → Vibration analysis.** With the last 20 s:
  - It takes the axis that vibrates most and resamples it uniformly.
  - It calculates the spectrum (Hann window, from 0.5 to 12 Hz, every 0.02 Hz).
  - It takes the frequency from the period between the peaks of the free decay, or from the peak of the spectrum if
    there is no clear decay.
  - It calculates ξ from the fit of ln(peaks) against t.
  - It calculates E = E_nom·(f_measured/f_model)², with the beam model with the phone.
  - It sends the results to two places: `dev2pdb_2` (displays and database) and `dtm2sim` (frame 19).

With a synthetic signal of 2.1 Hz and ξ = 0.6 %, the analysis recovers f and E with an error < 0.1 %.

## The bar

- Aluminium, 40 × 3 mm, 80 cm as a cantilever and 20 cm clamped on the table. EI = 6.21 N·m².
- Mass of the bar: 259 g (ρAL). A phone of 190 g at 6.8 cm from the tip.
- Frequencies of the model with E = 69 GPa: f₁ = 2.105 Hz, f₂ = 20.9 Hz, f₃ = 64.7 Hz. Without the phone,
  f₁ = 3.83 Hz.
- If the free length or the phone are different, adjust them in the simulator of frame 19.

## Changing it

Edit `canvas.json`, `viewer_config.json`, `nodes/` or the pictures and run:

```
python3 build.py
```

It writes `viewer_data.zip` and `pipeline.yml` again, and keeps a copy of the old zip in `backups/` (not in git). It
needs the frontend of this repository with its `node_modules` (`../../images/frontend/app`), to draw the formulas.

## Notes

- The formulas are formulas of the platform (*Insert formula*): they are edited with a double click while the Canvas
  is being edited.
- The displays go back to 0.00 after 60 s without messages (timeout of the GLB). The pipeline only publishes results
  when the bar vibrates (RMS > 0.05 m/s²).
- Sample at 50 Hz: at 25 Hz mode 2 (≈ 21 Hz) overlaps (aliasing).
