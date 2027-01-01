# Riverside estate

A warehouse at the west end of the Polígon Industrial L'Estació of Paiporta (Valencia), some 200 m from the Barranco del
Poyo: the example of the Map panel (docs/mapas.md, deliveries M6 and M7; docs/cfd_viento.md §15–17). It stands where there
is a real one, but its size and the yard beside it are invented. To move it, change `CENTER` and `WAREHOUSE` in `build.py`,
and the same constants in the nodes.

Load `viewer_data.zip` in a digital twin (**Viewer data › Load files…**). Its asset is the warehouse: give it its
position (−0.41725, 39.43235) so that the chat and the Assets layer find it.

## What it does

| Slide | Panels | Nodes |
|---|---|---|
| **site** | Map (orthophoto PNOA, relief of the terrain, the flood's greatest depth and arrival, the rain of the forecast, the local wind as colours and particles, the warehouse), flood simulator, forecast, local wind, the flood at the warehouse | Raster (IGN MDT, 1.5 km around, 15 m) → set `terrain`; Weather (Open-Meteo, hourly) → set `forecast` → *Forecast* (it keeps the forecast in the twin's store; nothing is calculated by itself); simulator, *Calculate the local wind* → *Local wind scenario* → FEM Runner wind → set `local_wind` (10 and 30 m); simulator → *Flood scenario* → FEM Runner flood → sets `flood`, `flood_max` → *Flood report* |
| **geometry** | 3D: what OpenFOAM receives, what is analysed in red and the other buildings in collections by where their height comes from, inside the domain of a wind (its inlet blue, its outlet orange); *Draw the geometry*, with the direction of that wind; *Draw the mesh of OpenFOAM*, its real cells in the place of the geometry; how many heights come from each place | the simulator → *Wind scenario* (`payload.cfd.draw`) → FEM Runner cfd_wind, which reads the buildings of OpenStreetMap and the floors of the Spanish Catastro, with the buildings that only it has (`cfdCatastro`), and replaces the 3D model of this slide (`cfdModelSlide`) without calculating, or sends a job that only makes the mesh of that direction (`payload.cfd.mesh`) and draws it when it ends → *Wind around the buildings* |
| **buildings** | Map (the relief, the wind at 1.75 m as colours and particles, at 10 m hidden), a simulator (a wind at 10 m and where it comes from; *Calculate this wind*, *Transient (LES), this wind*, *Calculate the forecast*, *Calculate the comfort*), the wind at the door or the comfort, how it is calculated, FEM runner logs (OpenFOAM's log, the jobs waiting, Cancel) | the simulator → *Wind scenario* (the wind chosen, or the last forecast kept by *Forecast* in the twin's store) → FEM Runner cfd_wind (the buildings of OpenStreetMap within 250 m, the warehouse with its gabled roof, the scene of the slide **yard** placed east of it (`cfdScenes`), on the relief of a Raster node of the IGN at 5 m on this slide (`cfdTerrainSet`), a paved ground of z₀ = 0.05 m (`cfdGroundRoughness`), a square of 300 m around the warehouse in cells of 3 m, 12 directions, 1000 iterations a direction, of which it gives the mean of the last 500, the jobs queued) → set `cfd_wind` (`wind_1_75m`, `wind_10m`) → *Wind around the buildings*; *Calculate the comfort* → the same cases with 10 years of ERA5 → set `cfd_comfort` (the classes of Lawson, layer *Comfort at 1.75 m*) |
| **warehouse** | 3D model: a portal frame of the warehouse with its bending moments; how it is loaded | *Warehouse under the wind*: the strongest hour of the local wind at the warehouse (`geo.ReadFromSlide`), its peak pressure (`geo.WindPressure`) and the frame, with its four loads as parameters → FEM Runner viewer with *Keep as FEM model* (`warehouse_frame`) → *FEM Results: the frame* (the greatest moment, the drift of the eaves with its limit h/150, the reactions of the feet) → *Frame report* |
| **loads** | 3D model: the warehouse as a skin of shells under the wind of OpenFOAM; a simulator (a wind at 10 m, where it comes from, a gust factor; *Load the warehouse*, *Play the pressures*), the loads (q, the range of the pressures, the force), how it is loaded | the simulator → *Warehouse loads scenario* (a skin of 20 × 42 m, 8 m to the eaves and 10 m to the ridge, and `payload.windLoad`) → FEM Runner viewer with *Loads of the wind of OpenFOAM* (placed by its south-west corner; the Cp that the node cfd_wind keeps on the warehouse, `cfdLoadBuildings`; inside Cp +0.2; its model kept as `warehouse_openfoam`) → *Warehouse loads report*, and its end → *FEM Results: the warehouse* (displacements, von Mises of the walls and of the roof) → the same report |
| **yard** | 3D: the scene (`scenes/yard.glb`: two concrete tanks of 8 × 10 m and a steel canopy of 12 × 8 m on four columns) with the structure under the wind drawn over it (the FEM model `loads`); a simulator (a wind, *Load the yard*), the loads, how it is loaded | the simulator → *Yard loads scenario* (`fem.FromScene` of the scene: the tanks shells on their skin, `fem_role` surface; the canopy a shell, `fem_role` shell; the columns bars, out of the wind with `cfd` = ignore; fixed at `base`) → FEM Runner viewer with *Loads of the wind of OpenFOAM* and *Scene of the model* = yard (the pressures that the node cfd_wind keeps on `scene:yard`, each object at its height, the canopy loaded by the difference of its two sides) → *Yard loads report* |

Five Alarm nodes update the status of the asset: the gust and the rain of the next 24 h, the peak pressure on the
warehouse, the wind at its door (OpenFOAM, at 1.75 m) and the water at the warehouse in the last flood simulated.

The warehouse is a defined building of 20 × 42 m, 8 m to the eaves and 10 m to a gabled ridge (`SPAN`, `LENGTH`,
`EAVES`, `RIDGE` in `build.py`): the node cfd_wind adds it (its GeoJSON, with `roof:shape`) to the buildings of
OpenStreetMap, in place of those under it, and keeps the pressures on its walls and roof for the slide **loads**. The
scene of the yard is written by `build.py` (`scenes/yard.glb`, `YARD`, `TANKS`, `CANOPY`): its canopy is drawn 1.5 m
deep so that the cells of 1 m of OpenFOAM see its two sides.

The wind around the buildings needs `fem_runner` (`osi4iot service fem_runner on`) and **Wind around buildings
(OpenFOAM)** enabled in the settings of the group (an administrator of its organization does it): its first job
calculates the 12 directions with OpenFOAM (about two hours each, one CPU each, as many at a time as the CPUs and the memory allow: some nine hours with
8 CPUs and 16 GB), the next ones only mix them. *Transient (LES), this wind* calculates one direction in time, some hours
with all the CPUs; the slide **loads** plays its pressures after it. **Group admin → Tasks** shows how it goes.

The chat (an AI Agent node with the MCP servers `geo_data`, `asset_state`, `sensor_history` and the skill `geo-data`)
answers from the geo sets: "will the warehouse flood?", "when is the strongest wind?", "how much of the estate is under
more than half a metre of water?".

## The FEM models of the warehouse

The pipeline makes the two models, and the tab **FEM Models** shows them (*Made by the pipeline*: they are only read there, and
are changed in their Function nodes, or duplicated):

- `warehouse_frame`: the frame. Its loads are parameters, so that each wind is a calculation of the same version, with its
  values in *Calculations*; *Calculate* takes others.
- `warehouse_openfoam`: the skin of shells with the load of each element. Each wind is a version of its own, and the last ten
  are kept. *Play the pressures* is a study, with a model for each instant: it is not kept.

`runner/` checks that the frame gives the same results as one whose loads are numbers, from the west and from the east.

## Tabs of the pipeline

| Tab | Class | What it has |
|---|---|---|
| *Wind scenario*, *Flood scenario* | View | What the sliders say, to who moves them: any role |
| *Forecast* | Operate | The terrain, the forecast, the local wind and the warehouse under it, with their alarms |
| *Wind (CFD)* | Operate | The wind around the buildings with OpenFOAM, and the alarm of the door |
| *Flood* | Operate | The flood, its report and its alarm |
| *Warehouse and yard* | Operate | The structures under the pressures of OpenFOAM |
| *Assistant* | Operate | The chat |

Each button that calculates launches an **Action** node of an Operate tab (`simulate_flood`, `wind_around_buildings`…), of
Editors, with its history in the node. Nothing is calculated by itself.

## Files

- `nodes/*.js`: the Function nodes.
- `scenes/yard.glb`: the scene of the slide yard, written by `build.py`.
- `map.txt`: the position of the asset, and a base map for the slides **site** and **buildings** (optional: they open with
  the orthophoto). The administrator of the account makes it once in **Account admin → Maps**.
- `runner/`: runs them through a session with the go.fem and geo of `images/pipelines` (the geo sets of the bucket
  are simulated), and stops on what is wrong.
- `build.py`: runs `runner/`, then writes `pipeline.yml`, `viewer_config.json` and `viewer_data.zip`. Run
  `python3 build.py` after changing a node.

A demonstration on a coarse terrain: not a flood study, and the frame is a sketch, not a design.
