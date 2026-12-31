# Floating wind turbine

The digital twin of a floating wind turbine: the **OC4 DeepCwind semisubmersible platform with the NREL 5 MW turbine**, two
reference designs for research, off the east coast of Gran Canaria. It moves with the wind and the waves of the forecast of
Open-Meteo, or with those of real devices.

| Slide | What it shows |
|---|---|
| **Turbine** | The 3D scene, live: the platform drifts, heaves and leans, the nacelle turns to the wind, the rotor turns at its speed and the sea has the height, the period and the direction of the waves. A simulator tries another weather |
| **Motions** | The platform in a sea to choose: two minutes of its motion on a drawing (play), its response to each period of wave and what to expect in a storm of 3 hours |
| **Structure** | *Calculate* takes the worst moment of the tower in half an hour to a finite element model of the tower and the platform (go.fem): forces, stresses, and the frequency of the tower against those of the rotor |
| **Site** | The map with the wind and the weather warnings of AEMET, and the next two days: energy, waves and when a boat can come alongside |
| **Watch** | Alarms, the fatigue of the weld at the foot of the tower (rainflow, DNV-RP-C203) and the history of the sensors |
| **About** | The data, the method and its limits |

The chat answers about all of it from the sensors, the state of the asset and the forecast.

## Its devices

| Topic | Fields | Sensors |
|---|---|---|
| `dev2pdb_1` | `windSpeed`, `windDirection`, `waveHeight`, `wavePeriod`, `waveDirection` | `sensor_1`, `sensor_2` |
| `dev2pdb_2` | `power`, `rotorSpeed`, `bladePitch`, `yaw` | `sensor_3` |
| `dev2pdb_3` | `drift`, `heave`, `lean`, `acceleration` | `sensor_4`, `sensor_5` |
| `dev2pdb_4` | `Eps_1` to `Eps_4` (north, east, south, west; µε) and, optional, `series`: rows of the four at a constant rate, for the fatigue | `sensor_6` |

Until there are any, the node *Virtual sensors* writes every 10 s what they would read. With real ones, disconnect it from
their topic; what they publish goes the same way (database, alarms, fatigue), and with a real `dev2pdb_1` the platform moves
with the weather measured.

## Its pipeline

| Tab | Class | What it has |
|---|---|---|
| *Motions* | View | The scene, live, and the simulators of **Turbine** and **Motions**: any role moves them, each person sees its own |
| *Weather* | Operate | The forecast, the response of the platform, the map and the warnings of AEMET |
| *Structure* | Operate | The finite elements, with their button (Editors) |
| *Acquisition* | Operate | The virtual sensors, the devices and the database |
| *Fatigue and alarms* | Operate | What watches the readings, which come by links |
| *Assistant* | Operate | The chat |

## Its files

- `nodes/`: the Function nodes. `common.js` is the model of the turbine and the platform, which `build.py` puts before each, and `moves.js`
  what the two nodes that move the scene share.
- `scenes/turbine.glb`: the 3D scene, in metres. `build_scene.py` makes it from the Blender model of the turbine (not in the
  repository) and is needed only to change it.
- `runner/`: takes the nodes through a session with the go.fem of the pipelines and stops on what is wrong. It checks the own
  periods of the platform (surge 107 s, pitch 25 s, heave 17 s), that its weight is that of the water it displaces and that the loads
  of the finite element model balance.
- `build.py`: `python3 build.py` runs the nodes and writes `viewer_config.json`, `pipeline.yml` and `viewer_data.zip`. Then
  `python3 ../build_assets.py floating_wind_turbine` makes `asset_floating_wind_turbine.zip`, the file of its asset.
- `map.txt`: the base map of the slide **Site**. The administrator of the account makes it once in **Account admin → Maps**, with
  the name `gran_canaria`, the one the panel has chosen; with another name, choose it in its settings (**Base map**) and save.

## Where the numbers come from

- Platform, tower, water and moorings: A. Robertson et al., *Definition of the Semisubmersible Floating System for Phase II of
  OC4*, NREL/TP-5000-60601, 2014.
- Turbine: J. Jonkman et al., *Definition of a 5-MW Reference Wind Turbine for Offshore System Development*,
  NREL/TP-500-38060, 2009. The thrust above the rated wind is approximate.
- Wind and waves: [Open-Meteo](https://open-meteo.com) (CC BY 4.0). Without a key, only for non-commercial use; with the key of the
  account (**Account admin → Providers**), if the organization may use it, everything in the twin uses its commercial service.

- Weather warnings: © AEMET ([AEMET OpenData](https://opendata.aemet.es)), of the Canary Islands (area 65), every half hour. They need
  the free key of AEMET in **Account admin → Providers**, and that the organization may use it. Without it the table says so, the node
  *Warnings of AEMET* leaves an error in the log, and everything else works. With no warnings in force the map draws none.

A linear, simplified model to see and to understand how such a turbine works, not to certify one: its limits are in the slide **About**.
