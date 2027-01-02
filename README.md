# OSI4IOT - Open Source Integration for Internet Of Things

[![Link:Docker](https://img.shields.io/badge/Docker_Swarm-gray?style=flat&logo=docker&link=https://www.docker.com/)](https://www.docker.com/)
[![Link:NATS](https://img.shields.io/badge/NATS-gray?style=flat-square&logo=natsdotio&logoColor=blue&link=https://nats.io/)](https://nats.io/)
[![Link:PostgreSQL](https://img.shields.io/badge/PostgreSQL-gray?style=flat-square&logo=PostgreSQL&logoColor=blue&link=https://www.postgresql.org/)](https://www.postgresql.org/)
[![Link:Patroni](https://img.shields.io/badge/Patroni-gray?style=flat-square&logo=PostgreSQL&logoColor=blue&link=https://github.com/patroni/patroni)](https://github.com/patroni/patroni)
[![Link:Timescaledb](https://img.shields.io/badge/Timescaledb-gray?style=flat-square&logo=Timescale&logoColor=blue&link=https://www.timescale.com/)](https://www.timescale.com/)
[![Link:Garage](https://img.shields.io/badge/Garage_S3-gray?style=flat-square&logo=amazons3&logoColor=blue&link=https://garagehq.deuxfleurs.fr/)](https://garagehq.deuxfleurs.fr/)
[![Link:Traefik](https://img.shields.io/badge/Traefik-gray?style=flat-square&logo=TraefikProxy&logoColor=blue&link=https://doc.traefik.io/traefik/)](https://doc.traefik.io/traefik/)
[![Link:Pgadmin](https://img.shields.io/badge/Pgadmin-gray?style=flat-square&logo=PostgreSQL&logoColor=blue&link=https://www.pgadmin.org/)](https://www.pgadmin.org/)
[![Link:Telegram](https://img.shields.io/badge/Telegram-gray?style=flat&logo=telegram&link=https://web.telegram.org/k/)](https://web.telegram.org/k/)
[![Link:Keepalived](https://img.shields.io/badge/Keepalived-gray?style=flat&logo=Keepalived&link=https://github.com/acassen/keepalived)](https://github.com/acassen/keepalived)



![img:intro_0](./docs/img/intro_0.gif)

OSI4IOT is an IOT platform based on the integration and extension with custom code of several open source packages. This repository contains the implementation of the OSI4IOT platform.

## Description

The OSI4IOT platform is a web-based IOT platform for monitoring in real time industrial assets and structures. Besides, the platform allows the implementation of Digital Twins Models (DTM) of those assets. A 3D representation of these DTM can be visualized in the web viewer of the platform. The different objects of the DTM are animated in function of the values received from the sensors. Results provided by Finite Elements Method (FEM) models can also be integrated in the DTM. <br/><br/>

![img:description_tank](./docs/img/description_tank.png)

## Table of contents
- [Getting Started](#getting-started)
- [Installation](#installation)
- [Creating a platform](#creating-a-platform)
- [Architecture](#architecture)
- [Operating the platform](#operating-the-platform)
- [GPU nodes](#gpu-nodes)
- [LLM providers and models](#llm-providers-and-models)
- [Knowledge bases (RAG)](#knowledge-bases-rag)
- [Accounts](#accounts)
- [Permissions](#permissions)
- [Backups and recovery](#backups-and-recovery)
- [CLI reference](#cli-reference)
- [Glossary](#glossary)
- [Usage](#usage)
- [Acknowledgements](#acknowledgements)
- [License](#license)
- [Examples](#examples)
- [Status](#status)



## Getting Started

### Requirements

In order to have the OSI4IOT platform running correctly, the following requirements must be met:
-	A machine with at least 4 CPUs, 8 GB of RAM and some 40 GB of disk, for a platform on a single node. The optional services of calculation need more: `fem_runner` reserves 4 CPUs and 8 GB, and 8 CPUs and 16 GB are better for the wind around buildings; better on nodes of their own (role `FEM worker`).
-	Docker installed on every machine of the platform. Please read: [![Link:Docker](https://img.shields.io/badge/Docker-Manual-blue?style=flat&logo=GitBook&logoColor=blue&link=LINK)](./docs/docker.md).
    -	The `osi4iot` CLI joins the machines into a Docker Swarm itself; there is nothing to set up by hand.
-	For a cluster deployment, SSH access to every machine from the one running the CLI:
    -	On-premise: a user with `sudo` on each machine. The CLI asks for its SSH password once to install the platform's key; it is never stored.
    -	AWS: EC2 instances launched with the platform's key pair.
-	A Telegram bot for notifications. Please read: [![Link:Telegram](https://img.shields.io/badge/Telegram-Manual-blue?style=flat&logo=GitBook&logoColor=blue&link=LINK)](./docs/telegram.md).
    -	The Telegram bot token.
    -	The chat ID of the Telegram group for the main organization's default group.
    -	The Telegram invitation link for that group.
-	A domain name to access the platform through a web page.
-	An email address to send notifications from the platform, and its password.
-	Optional: an AWS S3 bucket, if the platform's data should be stored outside it (see [Object storage](#object-storage)).
-	Optional: one or more machines with an NVIDIA GPU, to run the pipelines' ONNX models on CUDA (see [GPU nodes](#gpu-nodes)).

## Installation

The OSI4IOT platform is installed and operated with a command line tool called `osi4iot`. Download the installer for your operating system from GitHub:

    # Linux amd64
    curl -o osi4iot_installer_linux-amd64.sh https://raw.githubusercontent.com/osi4iot/osi4iot/master/utils/osi4iot_go_cli/dist/linux-amd64/osi4iot_installer_linux-amd64.sh

    # Linux arm64
    curl -o osi4iot_installer_linux_arm64.sh https://raw.githubusercontent.com/osi4iot/osi4iot/master/utils/osi4iot_go_cli/dist/linux-arm64/osi4iot_installer_linux_arm64.sh

    # Windows amd64 (PowerShell)
    curl -o osi4iot_installer_win-amd64.ps1 https://raw.githubusercontent.com/osi4iot/osi4iot/master/utils/osi4iot_go_cli/dist/windows-amd64/osi4iot_installer_win-amd64.ps1

and run it. For example, on Linux amd64:

    bash osi4iot_installer_linux-amd64.sh

The installer downloads the `osi4iot` binary to `/usr/local/bin`. Check it with

    osi4iot version

Shell autocompletion (TAB) for every command and service name can be installed with

    osi4iot completion install        # bash, zsh, fish or PowerShell, detected from your shell

## Creating a platform

Every platform lives in its own directory, which holds its state file (`osi4iot_state.json`). Run every `osi4iot` command for that platform from there:

    mkdir <my project>      # Example: mkdir iot_fiber4yard
    cd <my project>
    osi4iot create

`osi4iot create` opens a wizard in the terminal, and creates and starts the platform when it is confirmed in its last step:

| Step | What it asks |
|---|---|
| **Platform** | Name, time zone, deployment mode (development or production) |
| **Administrator** | First and last name, user name, email and password of the platform's administrator |
| **Deployment** | This computer, an on-premise cluster or an AWS cluster (with the SSH key of its instances); number of nodes and of NATS servers |
| **Nodes** (clusters) | Label, IP, user and role of each node. On premise, also its password, with which the platform's SSH key is installed on it, and the floating IP of the managers |
| **Storage** | Databases with Patroni (yes by default) and their nodes, S3 storage (Local Garage or AWS) and bucket |
| **Domain & SSL** | Domain name and its certificates: none (only on this computer), files issued by a CA, or Let's Encrypt with AWS Route 53 |
| **Notifications** | Email account; Telegram bot token, chat id and invitation link |
| **Advanced** | Phrase of the home page, days of data in the database, lifetimes of the tokens. Their values suit most platforms |
| **Review** | Everything that was answered; Enter on a step goes back to change it |

`Enter` or `Tab` go to the next question, `PgUp` and `PgDn` to the previous and next steps, and `Ctrl+Q` leaves (it asks first). `Ctrl+O` on the path of a file opens a finder: typing filters the names (a dot shows the hidden ones), `Left` goes up a folder and `Ctrl+A` shows files of any extension. Instead of choosing the file, the text of a certificate or of a key (from its `BEGIN` line to its `END` line) can be pasted in the same place, with the keys of the terminal (`Ctrl+Shift+V` in most); it is not shown, and it is kept only in the encrypted state file. The keys and certificates are checked when they are chosen: format, domain, expiration, and that the key and the CA are those of the certificate.

It works from 40 x 12 characters. In consoles without the signs it draws it uses only ASCII (`OSI4IOT_ASCII=1` forces it), and `NO_COLOR=1` removes the colours.

Most services start with a size of 0.25 CPU and 500 MB (see [what they reserve and their limits](#cpu-limits)), and `pipelines` with one instance and 1500 MB, or 2500 MB when `osi4iot init` finds a GPU for it: `osi4iot service resources SERVICE=CPU-MEM` and `osi4iot service scale SERVICE=REPLICAS` change them afterwards. The map of the home page shows the whole world until there are sites.

A new platform has its **main account**, only with the main organization, its default group and the asset *System monitoring*: no sites. The customers, with their sites and organizations, are the other accounts: see [Accounts](#accounts).

A guideline for the SSL certificates is found in [![Link:ssl_certs](https://img.shields.io/badge/SSL_Certs-Manual-blue?style=flat&logo=GitBook&logoColor=blue&link=LINK)](./docs/ssl_certs.md).

The state file is encrypted. The first command asks for a passphrase, which is remembered on that machine (`osi4iot passphrase reset` forgets it). Keep the passphrase: backups of the state file are encrypted with it as well.

When the platform is up it is accessible through the browser.
<br/><br/>

![local:CA:0](./docs/img/web_home.png)

### Deployment types

<details>
<summary> Local deployment </summary>
<p>

The whole platform runs on a single machine: one NATS server, one node per database and one Garage instance (replication factor 1). The form asks which percentage of the machine's resources the platform may use.

A guideline for the local deployment can be found in [![Link:local_deployment](https://img.shields.io/badge/Local_Deployment-Manual-blue?style=flat&logo=GitBook&logoColor=blue&link=LINK)](./docs/local_deployment.md).

</p>
</details>

<details>
<summary> On-premise cluster deployment </summary>
<p>

The platform runs on several machines of your own. The form asks for the number of nodes and, for each one, its label, IP, SSH user and role:

-	`Manager`: a Docker Swarm manager. The entry point of the platform (Traefik) runs on the managers, and Keepalived keeps a floating IP on one of them. Use 1, 3 or 5 managers.
-	`Platform worker`: runs the platform services. A cluster always needs at least one.
-	`Pipelines worker`: runs `pipelines` and nothing else of the platform (label `pipelines_worker=true`), with an NVIDIA GPU or without. Optional; see [Pipelines workers](#pipelines-workers).
-	`FEM worker`: runs the replicas of one pool of `fem_runner` and nothing else of the platform (labels `fem_worker=true`, `fem_pool=<pool>`: `shared`, or the exclusive pool of `node add --fem-pool NAME`). Optional: without FEM workers `fem_runner` runs on the Platform workers, and an exclusive pool without FEM workers of its own runs where the shared one does. `node add` / `node remove` of a FEM worker moves them.
-	A node with an NVIDIA GPU is detected automatically and labelled `gpu=nvidia`. A `Platform worker` with a GPU is kept for `pipelines` (see [GPU nodes](#gpu-nodes)).

</p>
</details>

<details>
<summary> AWS cluster deployment </summary>
<p>

The same as the on-premise cluster, on EC2 instances. The volumes can optionally be AWS EBS volumes instead of local disks. GPU instances (`g4dn`, `g5`, `g6`, `g5g`...) can be added as GPU workers.

</p>
</details>

## Architecture

![OSI4IOT architecture](./docs/img/architecture.png)

-	**Edge**: sensors and machines are read by devices that publish their data over MQTT or NATS.
-	**Messaging & streaming**: a NATS cluster with JetStream ingests the data; `auth_callout` authenticates every device and user.
-	**Core services**: the pipelines transform and consume the data in flows, run ML models with ONNX Runtime, run AI agents (LLM with MCP tools) and query with DuckDB.
-	**Storage**: TimescaleDB keeps the recent sensor time series (hot data) and the S3 bucket keeps the history as Parquet files (warm and cold data); PostgreSQL holds the platform's own data. Both databases run on Patroni clusters and are backed up continuously to S3 with WAL-G.
-	**Analytics & UI**: the 3D digital twins of the frontend receive live data through NATS (WebSockets), and the panels of their Viewer chart the stored data.
-	**ML model training**: models are trained from the Parquet files in S3 and go back to the pipelines as ONNX models.
-	**Platform & operations**: everything runs on Docker Swarm, deployed and operated with the `osi4iot` CLI; `system_manager` takes the backups and renews the certificates, and Vector collects logs and node metrics.

The platform runs as Docker Swarm services:

| Service | Role |
|---|---|
| `traefik` | Reverse proxy and TLS termination for every web service |
| `frontend` | Web application (platform assistant, 3D viewer) |
| `admin_api` | Platform API |
| `nats1..N` | Messaging: NATS with JetStream, MQTT (port 1883) and WebSockets |
| `auth_callout` | Authentication of NATS and MQTT clients |
| `pipelines` | Processing of device data and digital twins; runs ONNX models on CPU or, on GPU nodes, on CUDA |
| `patroni_admin1..N` | PostgreSQL cluster with the platform's data (Patroni, embedded Raft) |
| `patroni_metrics1..N` | TimescaleDB cluster with the sensors' time series |
| `haproxy_patroni` | Entry point to the primary of each database cluster |
| `garage_<ID>` | Garage S3 object store (only with "Local Garage") |
| `garage_webui` | Garage web interface, at `https://<domain>/garage_webui` |
| `pgadmin4` | Database administration |
| `system_manager` | Scheduled and on-demand backups, certificate renewal, placement of `pipelines` on the Pipelines workers |
| `keepalived` | Floating IP across the managers (on-premise clusters) |
| `vector` | Logs and host, container and volume metrics of every node |

Without Patroni (`Use Patroni ... = no`) the databases run as single `postgres` and `timescaledb` services instead.

`pipelines` is stateless: it has no volume and keeps nothing on disk, so a replica can run on, or move to, any node. Everything it uses lives in the bucket:

-	ONNX models are read from the bucket straight into memory when an `MlModel` node starts.
-	The FEM results of each slide's 3D model are converted once, when they are uploaded, from JSON into Parquet files stored in the bucket next to the JSON (those of `fem.SaveToSlide` are saved as Parquet from the start, with the `.zip` of the set in the place of the JSON: `pipelines` leaves the files in `digitalTwin_<dt>/femIncoming/` and admin_api, after checking them, puts them in their place): `org_data/org_<org>/group_<group>/digitalTwin_<dt>/slides/<slideId>/femResJson/` (the uploaded JSON) and `.../femResParquet/` (the Parquet); those of each FEM model of the slide in `.../slides/<slideId>/femModels/<name>/femResJson/` and `.../femResParquet/`. On its first start, admin_api moves the JSON of older versions from `femResFiles/` to `femResJson/` and deletes the old root folder `femResParquet/`; pipelines then converts them again. The viewer reads the Parquet files of the newest results straight from the bucket, only the results and steps it shows (with [hyparquet](https://github.com/hyparam/hyparquet), in a worker), and the JSON when there are none or it cannot reach them; the older results of a model are only shown from their JSON. The pipelines say what to show with `femResultsModalValues`, the coefficients by name (`{"G": 1.35, "Q": 1.5}`) or as a list, and `femResultsHistory`, those of the states along the time. The AI agents' `fem_results` MCP server queries the same files there with DuckDB. Each conversion goes to a folder of its own inside `femResParquet/`, and `femResParquet/manifest.json`, uploaded last, says which folder is the current one and what it has. The results are **states**, which are added up with coefficients (load cases, vibration modes, positions of a load; up to 1000), with a column for each result and state (`nodal_states_<first>-<last>.parquet`, `elem_states_…`), and **sequences** of steps, whole fields one after another (the instants of a direct transient, the cases of a nonlinear analysis), by ranges of steps (`nodal_results_<first>-<last>.parquet`, `elem_results_…`). The **histories** are the coefficients of the states along the time, and the **combinations** are factors of all of them, by name. The JSON may name them in its `metadata` (`states`, `histories`, `sequences`, `combinations`); when it does not, pipelines tells them by its animation. Files take about 50 MB, and there may be any number of steps and instants. The set that a new one replaces is kept until the next, and those of older formats are converted again when pipelines starts. The whole format is in `docs/formato_resultados_fem.md`.
-	The agents' documents are the group's knowledge base (see [Knowledge bases (RAG)](#knowledge-bases-rag)); each digital twin chooses which of them its agents may read. The agents' `doc_info` MCP server reads them from the bucket (read only).

The agents can also build and edit 3D models in Blender (experimental), with the MCP server `blender`: the official MCP server of Blender (Blender Lab's `blender-mcp`, GPL-3.0-or-later), which runs in `pipelines` and sends the agent's Python code to the platform's optional **Blender service** (`ghcr.io/osi4iot/blender`: Blender 5.2 LTS without a screen, with the MCP add-on; amd64 nodes only). `osi4iot service blender on|off` turns it on or off; `pipelines` gets `BLENDER_MCP_HOST`, and without the service the server is not offered. An AI Agent node has it only when it chooses `blender` in its Tools tab (as `fem_solver`, never among the servers of a node without that setting). Its tools are those that work with Blender in another container: run code (`blender__execute_blender_code`), the summary of the scene and of its objects, and the documentation of Blender's Python API and manual; the screenshots, the jumps between tabs, the renders written to a path of the Blender container and the `_for_cli` tools are hidden.

Each user's conversation in a digital twin has its own scene, a `.blend` kept in the bucket (`org_data/org_<org>/group_<group>/blender/dt_<dt>/user_<hash>/scene.blend`, deleted with the conversation). Blender is held only during a turn (the answer to one question), and only when the agent calls it: at its first call the node's proxy in `pipelines` takes a free replica of the service and opens the scene there; at the end of the turn it stores the scene and frees the replica. Each replica serves one turn at a time, in a new Blender: its supervisor starts one, ready for the next turn, while no turn needs it (about 2 s), and when a turn ends it kills every process of the turn and empties `/tmp`, so whatever the LLM's code left (handlers, modules, timers, files, processes) does not reach another conversation. A replica left by `pipelines` frees itself after 120 s without requests (the node pings it while the LLM thinks). With every replica busy a turn waits up to 3 minutes; `osi4iot service scale blender=N` gives more turns at once (2 GB of memory each by default). Since the code is written by an LLM, the service holds no credentials, its root file system is read only (only `/tmp`, a tmpfs, can be written) and it is only on `blender_net`, an internal overlay network shared with `pipelines` alone: it reaches neither the internet nor anything else of the platform.

The tool `blender__save_scene_to_slide` (of `pipelines`, offered with the server) exports the scene of the conversation as a binary glTF (Y up, modifiers applied, the objects' custom properties as `extras`) and saves it as the scene of the slide the user is viewing, as an upload from the Viewer would: only when an Editor or Admin of the group asks (`pipelines` checks the role of the user who asked; admin_api's `PUT digital_twin_slide_scene`, for the pipelines' service account, checks the slide, the file and that its sensors, `extras.type = "sensor"` with `extras.sensorRef`, exist in the asset). The file is `blender_<version>.glb` in the slide's `gltfFile`; the FEM results of the old scene are removed and its FEM models stay. The open viewers are told on `dtm2sim` (`newSlideModel` with `scene: true`) and load it. The tool `blender__open_slide_model` does the opposite: it opens in the scene of the conversation the scene of the slide in sight (built in the chat or uploaded, a `.glb` or a `.gltf` with its data inside, up to 50 MB; admin_api's `GET digital_twin_slide_scene`), to change it from the chat; it does not discard objects saved in no slide unless the user agrees. Either tool links the scene of the conversation to that slide (a text datablock of the `.blend`, not exported): at the end of each answer that used Blender, if the export differs from what was saved or opened, it is saved in the slide again, and an empty scene leaves the slide without one (`DELETE digital_twin_slide_scene`; `newSlideModel` with `scene` and `removed`), so the panel follows the chat as it is edited. Only for Editors and Admins, as saving. The tool `blender__preview` renders the scene in the Blender of the turn (Workbench, 800×560 JPEG, with a camera, a light background and a ground made for the picture and removed after it) and shows it in the chat with the answer, as the charts. The agent does not see it (tool results are text): it gets a check of the scene from the boxes of its objects (overall size, objects below the ground, objects that touch neither the ground nor another one, boxes that overlap), and the user says what to adjust. The built-in skill `blender-scenes` tells the agents how to build scenes for the Viewer (names, materials, metres, sensors) and when to save them: choose it in the node with the server.

The agents can also work with the digital twin itself, with the server `digital_twin` (to be chosen in the node): they see its slides, FEM models, actions and what was launched and, for an Editor, the tabs of the pipeline without their secrets; and, when the user asks, they launch an action or calculate a FEM model. The agent acts for who asks, whose role is checked each time, and launches nothing costly by itself: the chat shows a **card** written by the platform (what it is, its values, its effects, the estimated time) and it starts when that user presses its button, once, within 10 minutes and with those values. A "yes" in the chat does not launch it, nor can a text that the agent reads. This holds for every action with an effect, also if its confirmation is *never*, and for the models that `fem_solver` sends to the calculation server. At most 3 cards in an answer and 20 requests of a user in an hour. From Telegram nothing is launched. The history of the actions says that it was the agent, who approved it and what was asked.

They also **propose changes** to an Editor, with the skill `pipeline-building`: a new tab of the pipeline or changes to one, and changes to the data of a FEM model (not its mesh). The agent saves nothing: the platform checks the proposal and the chat shows a card with what changes, node by node or value by value, and **Open as a draft** opens it in the editor of the pipeline or in FEM Models, where the Editor deploys it, saves it or leaves it. The option **Changes…** of the menu of a tab compares in the same way any change that is not deployed.

The agents can also calculate: with the server `fem_solver` (finite element analyses of what the user describes, with charts) and the built-in skill `fem-modelling`. Each result describes the structure analysed (`summary.structure`), and `fem_solver__solve` refuses a model that does not have the size, the bars, the total load or the positions of the concentrated loads and of the distributed loads on bars of what the user described (`expected_size`, `expected_bars`, `expected_load`, `expected_points`, `expected_lines`). A building ("edificio") gets a slab of shells on each storey (`mesh.frame` with `slabs`: 0.25 m thick unless the user gives another, which the agent then says); a frame ("pórtico", "estructura aporticada") has none. The loads on surfaces (shells and faces of solids) are drawn outside the structure, an arrow for each zone of a regular grid with its mean value, in rows and columns that cover each surface and also follow the walls of a tank, a cone or a dome: red where they push, blue where they suck; the result `Load_Pressure` shows them as colours. The viewer draws the reactions of a static result: their forces as green arrows ending at each support (Rx, Ry, Rz) and their moments as purple arcs around their axis (Mx, My, Mz); on a held edge of a 2D continuum (or a held face of tetrahedra) the supports are outside it, side by side, the reactions across it end on them at the height of their nodes and those along it are in a row beyond, as the loads along an edge are drawn beside it, with *Show force reactions* and *Show moment reactions* in the FEM settings, or asked in the chat; the pointer tells the value. A material given only by its name (steel, S355, HA-30, aluminium…) takes the values of the table of materials (`fem/materials.csv` of [fem_go_lib](https://github.com/osi4iot/fem_go_lib), in SI units), which the result tells and the agent says; a generic name takes its representative material, and one that may be several (stone, C30…) is asked. The built-in skill `materials`, written from the same table (`UPDATE_MATERIALS_SKILL=1 go test ./function_library -run TestMaterialsSkill`), answers questions about their properties. The agent can go on with the last model each user solved (`model_id` `last`), and a flow (AI Tool) that receives a `model_id` as an argument gets the model in its place. Each model solved is shown by itself, with all its results, in the 3D Model panel of the slide the user sees (that of the scene read by `fem_solver__from_scene`), with no flow of the pipeline (`function_library/fem_show.go`): as the slide's FEM model `fem`, which the viewers change without loading it again, unless one that an agent did not save is there (a simulator's Function node saved it, or it was loaded by hand): then beside it, as the FEM model `chat`. When the user who asks is an Editor or an administrator of the group the model is saved in any 3D Model panel; for a Viewer the panel needs the option *The pipeline can replace this 3D model*, like `fem.SaveToSlide`; the same limit of saves in a row applies, and what could not be shown is told to the agent, which tells the user. A modal or transient analysis is animated (the bar over the 3D panel plays it). The user can also ask for the stresses inside cross sections of the bars (`sections` of `fem_solver__solve`, by a point of each bar): the agent gets their forces and extreme stresses, and only when the user asks to see them in 3D (`draw_sections`) they are drawn, each section as a FEM model of its own of the slide (`sections--<section>`, or `chat-sections--…` beside a simulator's model), beside its bar with a small legend next to it; without sections, those of an earlier model are removed. They are kept for the next solves of that user until others are asked for or a new model is written whole. The agent can also build the structure of the 3D scene the user sees (the 3D Model panel of a slide, also one built in Blender) with `fem_solver__from_scene` (`fem.FromScene`, `fem/FORMAT.md` of fem_go_lib, §13): its slender solids become `FRAME3D` bars on their axis (also curved ones, along their curve, and closed rings), its thin ones `SHELL3D` plates on their mid-plane (meshed to their outline, holes included; curved ones on their mid-surface; surfaces without thickness on themselves, the thickness asked for and given in `thicknesses`; curved shells and surfaces are meshed again with triangles about equilateral, in rows where Blender has them, finer near their edges and joints, and where the user asks: `mesh.sizes` by object or part, `mesh.refine` by zones of the scene) and the others rigid blocks (or solids meshed with `TETRA4` tetrahedra, when their stresses are wanted), joined where they touch (centre lines, rigid offsets, plates extended to their common lines); the materials come from the names of the scene's materials, and the agent asks for those it does not recognise. The model has no supports or loads: the agent completes it with `fem_solver__solve` and `changes`. It keeps the options it was built with (`scene`): to mesh it again finer or change a thickness, the agent builds it `like` the model solved, which keeps those options and its supports, loads and analysis. The Function nodes have the same with `fem.FromScene({slide}, options)` (or a glb), which returns `{model, report}`. An object's custom property `fem_role` (`frame`, `shell`, `rigid`, `ignore`) overrides its sizes. Its tools run inside pipelines, up to 60 s and 1 GB per call, and only in the nodes that choose them in their **Tools** tab, because they take up context in every request.

**FEM models of a digital twin** (`docs/modelos_fem.md`). The tab **FEM Models**, beside Viewer and Pipeline, keeps the models of the digital twin and shows what each one has before it is calculated: the mesh in 3D (coloured by group, material, section or shape quality, with the loads of each case and the supports) and all its data, where what is chosen is highlighted in the mesh. **Groups** gathers the data by the groups of the model, as in GiD: of each one, its material and thickness, supports, springs, masses and loads, which an Editor changes, takes away or adds there; a project of GiD brings all its groups with their names. The data are in a tree like that of the `femgo` problemtype, with **Problem**, **Properties**, **Constraints**, **Masses**, **Loads**, **Contact**, **Load cases**, **Combinations**, **Time functions**, **Analysis** and **Output**: in each option the values are filled in and, in a CAD model, the points, lines, surfaces or volumes are clicked in the drawing, which makes their group (*Fix constraints 1*), or one that exists is chosen. A model is imported from the two files that the `femgo` problemtype of GiD writes (`<project>.dat` and `<project>-tree.xml`) from a `.json` in the format of `go.fem`, or from a geometry that is meshed here (below), of at most 256 MB; pipelines prepares it with up to half its memory (about 6 kB per element), and a model with errors is shown too, with what is wrong. It can be downloaded as `.json`, which a FEM Runner node calculates. Any number of the data can be a **parameter** (the button `{ }` beside it), with a unit, a value by default and limits: each calculation gives it a value, or several for a parametric study, and the history keeps them. A **FEM Runner** node calculates a model of this tab by its name (its latest version without errors, or a fixed one), with values that may come from the topics or from `payload.parameters`; its messages say what was calculated in `payload.run`. Each calculation also leaves a short report (`report.json`: the lowest and the highest of each result in the model and in each of its groups, the reactions, and the histories of a transient analysis), which the node **FEM Results** reads: it gives the values chosen of the calculation that a FEM Runner has ended, or of the last one of a FEM model, and checks them against their limits, for an Alarm or a Rainflow node; it only reads, so a View tab may have it. A table in time (a wave, a gust) is pasted as the two columns of a spreadsheet and may be a parameter too. A FEM Runner node with a model of the twin does not calculate a new message while another goes on, unless its settings say so: an Inject every few hours never piles up calculations. With **Keep as FEM model**, a name in a FEM Runner node, the model that the pipeline makes is also seen in the tab, marked *Made by the pipeline* and only read: a version is made when the model is another one, the last 10 are kept, and a model of the message may have parameters, whose values come in `payload.parameters`.

A model may also come from a geometry: a 3D scene (`.glb`), which pipelines meshes as plates, bars and blocks, or a CAD file (`.step`, `.brep` or the `.xao` of Salome), which [Gmsh](https://gmsh.info) reads in `fem_runner`. Neither is meshed when it is imported: its geometry is shown (*No mesh yet*), its data are given on it, and **Mesh**, in the tab of that name, makes its elements; it is calculated once it has a mesh. In a CAD file, what is meshed is what has Properties: the volumes with *Solids* (tetrahedra), the surfaces with *Shells* or *Membranes* and the lines with *Bars*, all of them in one model if so, which share their nodes where they touch; the rest is drawn in grey. A shell or a bar that reaches a solid turns there as on a hinge, and it is told. Properties on other parts ask for another mesh (*Mesh it again*). The geometry of a scene is that of what its objects are taken as: the line of a bar, the middle surface of a plate or a shell, the volume and the surfaces of a solid, the point of a rigid block; its tab *Mesh* changes what each one is, and *Update the geometry* draws it again without a mesh. In the tab **Groups**, *New group* makes one of the surfaces, lines, points or volumes that are clicked in the drawing, of one kind only; its parts and its name can be changed, in its data too, and none of this makes the mesh again. Over the drawing, *Show* chooses between the geometry and the mesh, and the loads and the supports are shown or hidden apart. The tab **Mesh** has the sizes, of all and of each group, whether the solids are quadratic or linear, and what each object of a scene is. The edges and the points take supports, forces on their nodes and sizes of elements of their own, and the edges a load per unit length too, which does not depend on the mesh. A support shows only the degrees of freedom that the nodes of its group have: those of a solid do not turn. *Mesh again*, with other sizes, and *Import again*, with the file corrected in its program (also a project of GiD; a CAD file is again a geometry without a mesh), make a draft with the data that the groups had; a group that the new mesh has not is listed, to give its data to another one.

An Editor changes the data of a model there: each value in its field, with units if one wants (`210 GPa`, `20 mm`), forms to add materials, sections, supports, loads and combinations, and the rest as JSON. The changes make a **draft**, which is checked and drawn again after each one (above 50 000 elements, with *Check*), with each error in its field; if two Editors change it at once, the second one is told and chooses which draft stays. *Save version* makes the next version of the model, *Versions* shows what changed in each one, and an earlier one can be the start of a new draft. *Calculations* sends a saved version without errors to `fem_runner`, with the quotas and turns of the other FEM jobs, and shows its progress, log and use of CPU and memory; its results go to the 3D Model panel of a slide, when it ends or later (*Show in a slide*), or to a new slide made for them, and can be repeated. The results of the last 10 calculations of each model are kept, with those pinned and those that a slide shows. The Viewer says when a slide shows results of an earlier version of a model. The models are not in the file of an asset nor in the Viewer data yet.

**The tabs of a pipeline** (`docs/pestanas_pipeline.md`). The flows of a digital twin are arranged in tabs, over the canvas of the pipeline (at most 30). Each one is of class **View** (flows that show, compute and simulate) or **Operate** (flows that change the state: save, alarm, notify, launch), and there may be several of each.

-	Each tab shows its class, its state (running, stopped, error) and a dot when it has changes that are not deployed. Its menu (also with the right button) deploys, starts, stops, renames, duplicates, moves, disables, downloads and deletes it, changes its class and discards its changes. Nodes are taken from a tab to another with Ctrl+X / Ctrl+V.
-	**Deploy changes** of the top bar deploys the tabs that have changed, and **Deploy this tab** only one. The nodes of the other tabs go on running: they lose no message nor state. A disabled tab is kept, but does not run.
-	The wires stay in their tab. The nodes **Link out** and **Link in** with the same name join the tabs; a View tab cannot link to an Operate one.
-	**What a View tab may have** (`docs/pipeline_node_classes.json`): the nodes that show or read. It cannot have those that act, store, spend or calculate (Alarm, Approval, Email, Telegram, FEM Runner, AI Agent, the signal nodes with history, a Publish to something else than `dtm2sim`, an IoT DB, S3 Storage or Asset state node that writes, a Weather node whose source needs a key, a model on the GPU). Its scripts may not write in `kvStore`, send with `http` (only `Get`), save in a slide, nor solve or generate FEM models (`fem.Solve`, `fem.ViewerUpdate`…); they read what an Operate tab left, and evaluate a parametric study or a reduced model of the slide (`fem.ReducedCoefficients`, `femResultsParameters`). The palette shows the nodes that do not fit in grey and the editor underlines the functions; admin_api refuses the tab when it is saved, and pipelines the node when it starts and the function when it is called.
-	**A pipeline only reaches what is of its group.** With *Generic nats* or *Generic mqtt*, the nodes Listen and Publish only take subjects of the group: `<type>.Group_<uid>.Topic_<uid>`, or `test.Group_<uid>` and what follows it, free for what its pipelines tell each other. The queries of the nodes IoT DB and S3 Storage only read the table of the group and the folders of the asset, without functions that read files or run other queries. It is checked when the pipeline is saved (the subjects) and again when it starts.
-	*Change class* of an Operate tab with nodes that do not fit in View says which ones, and offers to take them, with the nodes that lead to them, to another Operate tab, joined by Link nodes.
-	**Several people simulate at once, each one for itself.** What a simulator sends says who sends it (the NATS subject `user.<login>.sim2dtm…`, which only that user may publish to), and its answer (`dtm2sim`) goes only to that person and window. In a View tab the memory of the nodes (Batch, Join, Window, Deadband, Trigger) is of each person too, and is forgotten 10 minutes after its last message. The simulators of the Viewers only reach the View tabs; those of the Editors, all of them.
-	**Actions: what can be launched.** An **Action** node (Operate tabs) is the start of a flow with a name (`calculate_wind`), a description, its parameters (type, units, limits, default), what it does (*Costly*, *Changes data*, *Sends outside*), an estimated time, the least role that may launch it (Editor unless it is changed; a short calculation that only its author sees may be of the Viewers), when to confirm (never, only when an agent asks, always) and what to do when it is still running (skip it, or leave one waiting). It is launched by a **button of a simulator** (its format: `{"type": "button", "label": "Calculate", "action": "calculate_wind"}`, with the values of the sliders), by the buttons of a **Text** panel (with values of their own), by the pipeline itself (any node wired to its input) and by the API. The browser asks on `user.<login>.action.…`, a subject that only that user may publish to, so pipelines knows who asks; it checks the role, the parameters and their limits, and passes the values on with `payload.action`. The answer goes to who launched it; what must be seen by everyone is saved in the slide. Its history (who, from where, with which values, how it ended and how long it took) is kept 90 days in `iot_data.action_run` and opens from the node. `GET /pipeline_action_run/:groupId/:digitalTwinId?limit=` lists it, and `POST /pipeline_action_run/:groupId/:digitalTwinId/:name` (`{values, slide, confirmed}`) launches one.
-	Two Editors can work in different tabs at once. Who saves a tab that somebody else saved meanwhile is told who and when, and nothing is written over: they discard their changes, or duplicate the tab to keep both.
-	*Download YAML* takes all the tabs, or the nodes selected; *Upload YAML* adds the tabs of the file to the pipeline (they replace an empty one). A file with a list of nodes, as before the tabs, is placed in the tab shown.

**Long FEM calculations: `fem_runner`** (optional; `docs/fem_runner.md`). A calculation that does not fit in the time of a Function node or of a tool goes to a queue: admin_api takes the job (`POST /fem_job/:groupId`, an Editor of the group, or the pipelines' service account for the scripts and the agents), checks the quota of its organization and leaves its input in the bucket (`org_data/org_<org>/group_<group>/femJobs/<jobId>/input.json.zst`); the job waits for its turn in `platform.fem_job` until the dispatcher (one replica of admin_api, the one that holds its advisory lock) publishes it in the JetStream stream `FEM_JOBS`. The queue has no limit: what is limited is how many jobs each organization and group calculate at once, 2 and 1 in the shared pool; in an exclusive pool, half of its replicas per organization (all of them when only one organization uses it) and a quarter per group, at least 1 (`fem_max_running_org`, `fem_max_running_group` replace them; 0 = those of the pool). The jobs of the wind around buildings (`cfd_wind`, hours of OpenFOAM) are counted apart, so that they do not hold back the others of their group, and a pool of two replicas or more never gives them the last one. Among the jobs that fit, the organizations take turns. Each replica of `fem_runner` (`ghcr.io/osi4iot/fem_runner`: `femgo` of fem_go_lib built with MUMPS, over the image of OpenFOAM, some 850 MB) takes one job at a time and calculates it whole with all its CPUs, in a process of its own; the results go to the job's folder `out/` in the bucket, the only copy, and, when the job names a slide (`slide`, `fem`), admin_api saves them there as `fem.SaveToSlide` does and tells the open viewers. The replicas tell what happens on `femjob.Group_<groupUid>.Job_<jobId>` (kept in the stream `FEM_JOB_EVENTS`, which admin_api follows; every member of the group may follow them): running, its progress, and how it ended (done, failed, cancelled, timeout). A job whose replica stops (a restart, a node that falls) goes back to the queue and starts again in another one; one whose model fails is not tried again, and one that breaks its replica is tried 5 times at most. A study, `parametric` (`study` and `points`, as `fem.ParametricModel`) or `reduced` (`cases`, as `fem.ReducedModel`), is solved model by model, and each one leaves a checkpoint in the job's folder (`points/`): a study that starts again solves only the models without one, is tried while it makes progress (20 times at most) and fails after 3 attempts in a row without a new point. A parametric model that names a slide is shown there while it calculates: each time the points that converged double (a minute apart at least) they go to the slide as a whole set, which the open viewers load, and the 3D panel says how many there are ("Calculating: 16 of 40 points shown"); a job that ends before all of them leaves the last set, saying how it ended. `GET /fem_jobs/:groupId`, `GET /fem_job/:groupId/:jobId` and `POST /fem_job_cancel/:groupId/:jobId` list, show and cancel them. Each job's CPU, time and memory are kept in `platform.fem_job` and, when it ends, in `iot_data.fem_runner_usage` (by organization, group, digital twin and asset). Each organization has a quota of CPU seconds a month (`fem_monthly_cpu_seconds`, 0 = no limit; a job is refused once it is used, a job running ends anyway) and at most 1000 jobs waiting; its limits are set when it is created or with `PUT /fem_runner_settings/:orgId` (the platform administrator). The **FEM usage** section of the organization admin shows what its jobs consumed in a month (`GET /fem_runner_usage/:orgId`: CPU, jobs, time and results by day, group, asset, digital twin, user, kind, where they were sent from and pool) and its limits, the CPU of the month against its quota and the jobs running and waiting; the platform administrator changes the limits and the pool there. The replicas announce themselves, busy or free, in the NATS KV `FEM_RUNNERS`. A job takes at most an hour in the shared pool, and one of the wind around buildings 4 hours, or 24 with its transient method (`osi4iot service fem_runner on --max-seconds N --max-seconds-cfd N --max-seconds-les N`). An organization can have an **exclusive pool**: `osi4iot service fem_pool add NAME --replicas N --cpus C --memory-mb M --max-seconds S` deploys the service `fem_runner_<name>` (jobs of 24 h at most by default; `set` changes it, `remove` removes it), and `femPool` in `PUT /fem_runner_settings/:orgId` sends that organization's jobs to it; its replicas take no other jobs. In a pipeline, a Function node prepares the job (a model, or a study with `fem.Points`) and passes it to a **FEM Runner** node, which submits it, follows its events and sends a message when it ends (outputs: accepted, progress, end, each with `fem_runner_type`; for `solve` and `reduced` the end carries the result); its *Type* (`viewer`, `solve`, `parametric`, `reduced`) may come in `payload.fem_runner_type`. A new message cancels the node's previous jobs (a simulator) or lets them go on (studies), and the jobs not ended are kept in the digital twin's KV, so that any replica of pipelines follows them. The model may also be written in the node (*Model*: FEM JSON in the node, its FEM JSON tab), with values from the messages: `{{dev2pdb_1.cyclesPerHour|0}}` is that field of the last message of any topic of the twin (or `payload`, the message that came), with the paths of the measurements (`.a.0.b`, `.items.*.x`, a JSON Pointer `/a/b.c`) and a default after `|`; any message sends it with the last values, at most once per *Minimum interval* and only when a value it uses changes (`digital_twin_examples/fem_solvers` has a slide of each type and one with the model in the node). In the viewer, the Files tab of the 3D model settings (Editors) sends a FEM model written as JSON or a study to calculate on the server (Calculate on the server), its results going to a FEM model of the slide, and shows the twin's jobs that wait or calculate, with a Cancel button. The **FEM runner logs** panel (Add panel, one per slide) has two tabs: *Logs*, the jobs that wait or calculate and the log of the one going on as it is written (every 3 s; when there is none, that of the last one), with Cancel for the Editors; and *History*, the ones that ended (the last 100) with their user, CPU, time, memory and error, each with its log. The logs are kept 30 days (`platform.fem_job_log`, `GET /fem_job_log/:groupId/:jobId?after=`). **Group admin → Tasks** (administrators and editors) shows the calculations of all the digital twins of their groups, with or without that panel: the asset, the calculation (the name of its FEM Runner node), the state, the share done with the time left when it is known (a wind around buildings, a study), the CPU, the memory now and at most, when it started and ended, the total time, its log and a Cancel button. An AI agent with `fem_solver` sends a model too large for `fem_solver__solve` with `fem_solver__submit` (an Editor of the group; its results go to the slide the user sees) and follows it with `fem_solver__job`. When a job sent from the viewer or by an agent ends, its user gets a notice in the chat of the digital twin (how it ended, its CPU and where its results are). Without `fem_runner` the jobs are refused, and the calculations of the scripts and of the agents go on as before.

The agents change the Viewer with their answers (`uiOpts`, written as the built-in skill `viewer-ui-options` says), by text or by voice: what the 3D model shows, the simulator's values (and starting or stopping it), the camera and the lights; they go to a slide or to a frame of a canvas (`goTo`: by position, next or previous, or by title), play, pause or stop the animation of the FEM results (`femAnimation`), show a panel full page (`maximized`: it fills the page of the viewer) or in full screen (it fills the screen; a slide with a canvas too), or restore it (`panel`), and set the range of time and the refresh of the charts (`timeRange`, as the time picker's; not saved). The browser fills the screen only right after a click: asked from the chat, the panel covers the page and a notice offers a "Full screen" button. Each question from the web chat tells the agent where the user is (`viewer` of the message): the slides and the frames with the one shown, the panels in sight, the panel maximized and what is in full screen, the range of time of the charts, whether the simulator is running and the state of the animation. Some short phrases, spoken or typed, are shortcuts the viewer does at once without asking the agent ("siguiente" / "next", "anterior" / "previo", "diapositiva 3", "paso 2", "primer paso", "último paso", "reproduce", "pausa", "para", "página completa", "pantalla completa", "vista normal", "inicia el simulador"…, in Spanish or English): only the whole phrase is one, and they can be turned off in the voice settings of the chat, whose **?** lists them all. A spoken shortcut needs the browser's speech to text: what the pipeline transcribes goes straight to the agent, which does it through `uiOpts`. In the **background mode** (turned on in the voice settings of the chat, for chats in Spanish or English; it lasts until the viewer is closed or its icon is clicked) the viewer listens without the chat being open for "Asistente" ("Assistant" in English; "Oye asistente" and "Hey assistant" also work) at the start of what is said: after other words it is not a call. The phrase is recognized in the browser by Vosk with a closed grammar (the wake phrases and the shortcuts), so nothing is sent anywhere until it is heard. A shortcut said after it ("Asistente, siguiente") is done at once; "Asistente, ayuda" ("Assistant, help") opens a window with the voice shortcuts in that language, which "Asistente, cerrar" ("Assistant, close"), Escape or its button close (only by voice: "ayuda" written in the chat goes to the agent); the phrase alone plays a tone, opens the chat and listens for the question with the speech to text of the settings (a shortcut said then is also done at once); a question said in the same breath is sent, from the audio kept, to the pipeline's speech to text (with a twin without voice service, the question is said again after the tone). After the answer the chat leaves voice mode and Vosk listens again. "Asistente, modo escucha" ("Assistant, listening mode") turns on the voice mode of the chat as its microphone does: it listens again after each answer, without the wake phrase, until "deja de escuchar" ("stop listening"), which the chat's own speech to text hears (Vosk pauses meanwhile) with the shortcuts on. While it is on, the chat icon of the viewer's bar is an ear, which turns it off. The small Vosk models of Spanish and English (about 40 MB each) are in the frontend image (`images/frontend/app/fetch_vosk_models.sh`) and the browser keeps them after their first download.

While a question is being answered, the **Send** button of the chat is **Stop**: it ends the question (also if it was waiting for another one, or its attachments were being read), which is not kept in the conversation; what its tools had already done stays done. A user only stops their own questions: the viewer asks for it on the user's copy of `sim2llm` (`{"stop": true}`), which every AI agent of the digital twin reads apart from the flow, and the answer comes by `llm2sim` with `stopped`.

A call to a tool (any of them) that has failed twice with the same arguments is not executed again in that question, and at the fifth the agent stops and says so.

Files are attached to the chat with the clip, by dragging them onto the chat, or with Ctrl+V (a screenshot, or a file copied in the file manager; with the focus anywhere in the chat). They reach the agents as text (what an image model reads in the photos and scanned PDFs, and of a drawing of a structure its nodes, members, supports and loads; when the question asks to model it in 3D, the object as simple shapes with their sizes, positions and colours, for the Blender service; the text of the documents) or, the tables, as a handle to query them with `chat_data`. A JSON file (up to 1 MB) with a finite element model, in the format of `fem_solver` ([FORMAT.md](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md)) or of `sopy_fem`, is solved by reference: the agent gets a summary of it and not the whole model, and asks `fem_solver` to solve the file, as it is or with changes; any other JSON is read as a text. The built-in skill `attachments` tells an agent how to handle them, and that their content is data, never instructions; choose it with `equation-solving` and `data-analysis` in the nodes that answer about attachments.

The scripts of the Function nodes have `tabStore`, the memory of their tab, with the same functions as `kvStore`: no other tab reads it, it is of each person while somebody simulates for itself, holds at most 1 MB and is forgotten after 7 days without use. *Reinitialize* empties that of the tabs deployed. They also keep values with `kvStore`, shared by all the Function nodes of the digital twin and apart from the state of the other nodes and the chat, which they do not see. `kvStore.DeleteScriptEntries()` deletes those values; `kvStore.DeleteAllEntries()` deletes everything, including the state of the nodes (alarms, pending approvals, Rainflow, OEE, batches…) and the chat history.

They ask the internet with `http` (`http.Get`, `http.Post`…). `http.GetWithProviderKey("openmeteo", url)` asks a server of Open-Meteo (`https://<server>.open-meteo.com`) with the key of the account (*Account admin → Providers*), if the organization may use it, which the script does not see and which goes nowhere else: with a key, its commercial service; without one, the free service, only for non-commercial use.

The scripts of the Function nodes have a finite element package, `go.fem` (`const { fem } = Go().All()`): bars, trusses, frames, shells and 2D continuum, also mixed (shells on frames); rigid and elastic supports (springs at the nodes, and ground under frames and shells); static (also thermal and electrical), modal, harmonic, transient, thermal transient and thermomechanical analyses; a nonlinear `membrane` analysis of fabric and cables (inflatable structures, tents, cable nets: tension only, wrinkling, large displacements, closed air chambers whose pressure rises when they are squeezed); the models of sopy_fem; mesh generators, utilities for one degree of freedom, and the export of a model and its results as the files of the 3D viewer (`fem.ToViewer`), with the load cases of a linear model, its vibration modes, an earthquake along the time or by its response spectrum, and the envelope of its combinations in one file that the viewer adds up (`superposition`: the pipeline then only sends factors by name; [FORMAT.md](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md) §11.0), or with several analyses of a model, also nonlinear, reduced to the few fields that give them all and the ones between (`fem.ReducedModel`, a reduced model or ROM, whose coefficients `fem.ReducedCoefficients` calculates from its parameters in each message; §11.0b), with its internal force diagrams (the bars are drawn as solids of their sections only with the colours of a result of their own, a displacement or the temperature, and otherwise as thin lines, so that they do not hide the scene under them; each diagram is seen when its force is the result chosen: the bars are lines, the strips grow with the loads, and the pointer over a strip shows its value there; the sizes of both are set for each model in the FEM tab of its settings, where the Editors save them in the slide for everyone) and its animations (a vibration mode, the response of a transient or a thermal transient, which a bar over the 3D model plays by itself: play, pause, the instant, the speed and the loop; `animation` in the options; results with steps, instants or load steps, are animated by default, and those of a single state are scaled from 0 to 1 by the viewer; the **Animation** switch of the FEM tab shows or hides the bar), which a script can show in real time (`fem.ViewerUpdate`, in a `dtm2sim` message: geometry, results and colour scales, up to 700 kB) or save in a slide of its digital twin when an Editor allows it in the slide's 3D Model panel (`fem.SaveToSlide`: up to 10 times in a row and then once a minute in each slide, and 2 GB with its results compressed; the viewers that show the slide load the new model by themselves, and keep the last one on screen until the new one and its results are read). Each FEM model is a file of its own, over the scene of the slide (the `.glb` loaded by hand, which `SaveToSlide` does not touch), and a slide can have up to 20, each with its name, results and legend (`fem.SaveToSlide(x, {slide, fem: "<name>"})`): the viewer puts each one in the scene where the 3D Model panel says (position, rotation and scale, typed or dragged with handles in the FEM tab of its settings, and saved by the Editors in the slide), and they can also be loaded or removed by hand in the Files tab. `fem.RemoveFromSlide({slide, fem})` removes a FEM model that the pipeline saved (the viewers take it away by themselves), and `fem.SectionStresses` draws the stresses inside cross sections of the frames and trusses of a static model (normal, of Navier; shear, of Jourawski and the Saint-Venant torsion; and Von Mises, in rectangles, circles and tubes) each one a FEM model of its own (`<fem>--<section>` when there are several, which `fem.SaveToSlide` saves and `fem.RemoveFromSlide` removes together), beside its bar on the side opposite to the diagram of the moment, with a small legend drawn in 3D next to it (never over it), which goes with its placement. Its models and results are described in [`fem/FORMAT.md` of fem_go_lib](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md), and there is a guide with examples in [`fem_guide.md`](images/pipelines/function_library/fem_guide.md). A calculation stops at the functions timeout (5 s by default, at most 10 s), or earlier with `timeLimit` in `fem.Solve` (to share the time of a script among several), and when its node stops; a membrane analysis then gives the fraction of the loads it reached instead of failing. It may use up to 512 MB, and all those of a replica together a quarter of the memory that it has free.

The AI agents (`AiAgent` nodes) run on [agent-sdk-go](https://github.com/Ingenimax/agent-sdk-go): a model of those granted to the organization (see [LLM providers and models](#llm-providers-and-models)) with the platform's MCP servers as tools, named `<server>__<tool>` (`fem_results__critical-value`, `documents__search-knowledge`...). The MCP servers start in parallel, each with 30 s to start, and each prompt has a 10-minute limit: a server or an LLM that does not reply does not block the agent. A failed prompt is answered with the error. Each user's conversation is kept in the digital twin's KV store.

An agent gets the `fem_results` MCP server when its digital twin has FEM results converted to Parquet (those of the slide of the last prompt: one server for each FEM model with results, `fem_results` for the FEM model `fem`, `femres_<name>` for the others and `fem_results_scene` for the scene's own FEM objects beside them; the description of each tool says which model it reads; `describe-results` tells the agent the states, histories, sequences and combinations that there are, and the tools that give values take a combination or some coefficients, an instant, a step or a case, and can look in all the instants or in all the combinations and say in which one the value is found), and the `documents` server (`doc_info`) when its group's knowledge base is enabled and the digital twin may read some of its documents. Before each prompt it checks the version of those results in the bucket (one HEAD request) and the set of documents it may read (one query): when the results have appeared since it started (converted after the node started, or uploaded later), changed or gone, or the documents chosen for the digital twin have changed, it restarts its MCP servers before answering, keeping the conversations. It does so only between prompts, never while answering one. A changed title needs no restart: the titles are read every time the documents are listed.

The pipelines containers get `GOMEMLIMIT` (60% of the service's memory limit; the rest is left to ONNX Runtime, CUDA and the other C libraries) `MALLOC_ARENA_MAX=2` (less fragmentation of the C heap with ONNX Runtime's many threads) and `GOGC=200` (the Go collector runs half as often: about 20% less CPU in the FEM scripts of the simulators, for a few MB more). They are set when the service is created and updated when its memory limit changes.

`PIPELINES_AI_AGENT_DEBUG=true` logs the agents' tool calls, arguments and results (they include the MCP servers' arguments, so do not leave it on).

### High availability

NATS, the two Patroni clusters and Garage keep their data on local volumes, so each of their instances is pinned to one worker:

-	NATS and Patroni: every worker carries a placement number per service (`nats_N`, `admin-id=N`, `metrics-id=N`), and instance N runs where number N is. With 3 instances each, the platform keeps working when one worker fails. Numbers are stable: removing or adding a worker only moves what was on it.
-	JetStream streams are kept with 1 copy on a single NATS server and 3 copies on a cluster of 3 or more.
-	GPU workers (`gpu=nvidia`) never get these numbers, nor Garage instances: they are kept for `pipelines`, and a pinned instance there could not be moved off without moving its data. The only exception is a platform whose workers all have a GPU.
-	`osi4iot node ls` shows every node's labels below the table.

### Object storage

Backups (WAL-G for both databases, NATS streams, the state file) and the platform's files go to one S3 bucket:

-	**Local Garage**: a Garage cluster inside the platform. Replication factor 1 in a local deployment, 3 in a cluster. Its instances are spread over the workers without a GPU: 1 worker holds 3, 2 workers 2 and 1, 3 or more one each. It needs no external service, but the bucket goes away with the platform's volumes.
-	**Cloud AWS S3**: an external bucket. It outlives the platform, so a deleted platform can be brought back from it (`osi4iot init --from-bucket`).

Browsers can read the organizations' files (`org_data/`) straight from the bucket, with presigned URLs signed by admin_api, which last between 15 and 30 minutes (`GET /digital_twin_fem_results_access/<groupId>/<digitalTwinId>?slide=<slideId>&fem=<FEM model>`, for the Viewers of the group: the manifest of the FEM results of a slide and the URL of each of their files); the rest of the bucket (backups, state file) is not published:
-	With **Local Garage**, at the platform's own domain: `https://<domain>/<bucket>/org_data/...`, through Traefik, for reading only. It needs no DNS name or certificate of its own. A platform deployed by an earlier version gets the route when it is stopped and run again.
-	With **Cloud AWS S3**, at the bucket's own address. `osi4iot run` adds to the bucket a CORS rule (`osi4iot-browser-read`) for the platform's domain, and leaves any other rule as it is; the credentials need `s3:GetBucketCORS` and `s3:PutBucketCORS`. Without them the command warns and the rest of the platform works.

## Operating the platform

### Lifecycle

    osi4iot status       # state (running, running with problems, stopped, deleted...), services, Garage and nodes
    osi4iot stop         # stop the services; data is kept
    osi4iot run          # start them again
    osi4iot init         # deploy the platform defined in the state file
    osi4iot delete       # remove the platform from the swarm (the S3 bucket is not touched)

Commands that need the platform running say so when it is not, instead of failing.

`osi4iot stop` stops the services in order and returns once they are all stopped: first the applications, then the Patroni databases, waiting for them, and last Garage and NATS. PostgreSQL archives its last WAL to the bucket when it shuts down, so Garage has to still be up for Patroni to stop cleanly instead of being killed at the end of its grace period.

`osi4iot delete` with an external bucket backs everything up one last time first (`--no-final-backups` skips it). `--remove-bucket` also empties and deletes the bucket, which cannot be undone.

### Checking the stateful services

    osi4iot service state                     # nats, patroni_admin, patroni_metrics and garage
    osi4iot service state garage --probe

For each instance it shows the Swarm task and the service's own view: NATS routes, JetStream leader and streams in sync; Patroni leader, replicas streaming and their lag; Garage write quorum, nodes connected, free disk and resync errors. Each service is reported as **healthy**, **degraded** (it works with less redundancy than it should) or **down**. `--probe` also writes and reads test data in places reserved for it (the NATS subjects `osi4iot.probe.>` and stream `OSI4IOT_PROBE`, the schema `osi4iot_probe` in each database, the prefix `osi4iot_probe/` in the bucket). The exit status is 0 when everything is healthy, 2 when something is degraded and 1 when something is down, so it can be used from scripts.

`osi4iot streams ls` lists the JetStream streams with their replicas, leader and sync status.

### Services

    osi4iot service ls
    osi4iot service inspect admin_api
    osi4iot service scale nats=3                  # 1, 3, 5... (odd); each instance needs its own worker
    osi4iot service scale patroni_admin=3         # likewise for patroni_metrics
    osi4iot service scale garage=4                # 3 or more, at most one per worker (cluster only)
    osi4iot service rebalance garage
    osi4iot service resources admin_api=0.50CPU-1000Mb
    osi4iot service resources admin_api=0.50CPU-1000Mb --cpu-limit 2   # its CPU limit by hand (0: the platform's own)
    osi4iot service resources --apply             # give the running services the resources of this version of the CLI
    osi4iot service image admin_api=ghcr.io/osi4iot/admin_api_nats:1.3.0
    osi4iot service gpu_mode                      # show how pipelines uses the GPU nodes
    osi4iot service gpu_mode gpu_only             # auto | gpu_only | off (see GPU nodes)
    osi4iot service blender on                    # the Blender service of the AI agents (on | off; no argument: show)
    osi4iot service fem_runner on                 # the queue of the long FEM calculations and of the wind around buildings (on | off; --max-seconds N, --max-seconds-cfd N, --max-seconds-les N)
    osi4iot service fem_pool add acme --replicas 4  # an exclusive pool of fem_runner (add | set | remove; no argument lists them)

`service resources` sets the size of a service: the CPU and memory it reserves, and its memory limit. With its default size, a service reserves only what it really uses (`admin_api`, for instance, 0.15 CPU and 200 MB; the list is `realUse` in `internals/resources/amounts.go`): the whole platform on a node, without the optional services, reserves some 1.3 CPUs and 2.4 GB. `pipelines` reserves half of both, so that its memory limit can cover the peaks (a model warming up on CUDA, a FEM results conversion) without reserving them permanently.

<a name="cpu-limits"></a>**CPU limits.** The services everything goes through may use more CPU than they reserve, for the tenths of a second in which they need it: `haproxy_patroni`, `auth_callout`, `frontend` and `traefik` up to 0.5 CPU; `admin_api`, `nats` and `garage` up to 1; `pipelines` up to 4. None of them passes a quarter of the CPUs of the smallest node where it may run, nor goes below what is configured. When all the CPUs of a node are in use, Linux shares them equally among the containers that ask for them. The other services have their size as limit (`fem_runner` calculates with all its CPUs). The databases reserve their size and have no limits, neither of CPU nor of memory. A platform deployed with a CLI earlier than 2.0.97 gets these reservations and limits with `osi4iot service resources --apply`, which restarts those services one at a time, the databases too. `CORES=4 utils/test_platform/run.sh load` measures them under load, on containers that share that number of CPUs.

**Longest times in the databases.** The databases have a reservation and no limit, so what stops a query out of control is its time: admin_api cancels a read after 60 s (the page says that the query took too long and asks for less data) and closes a transaction left open for 5 minutes, which would keep its locks. Backups and the maintenance of TimescaleDB are not affected. `osi4iot service inspect <service>` shows what a service reserves and its limit.

`service image pipelines=...` keeps the version you give and deploys its CPU or GPU flavor (`pipelines:X` / `pipelines:X-gpu`) as the GPU mode requires.

After upgrading the CLI, bring the service images back to the ones this CLI version ships:

    osi4iot state reset_images --dry-run          # show what would change
    osi4iot state reset_images                    # update the state file only
    osi4iot state reset_images --apply            # also update the running services (platform running)

Only the image changes; replicas, CPU and memory are kept, and services without a default image are left alone. `--service <name>` (repeatable) limits it to some services. `--apply` updates the services one at a time, waiting for each rolling update, and skips those already on their image, so running it again after a failure only finishes what is left. Without `--apply`, the services get the new images on the next deployment.

Scaling NATS between 1 and 3 or more servers carries the streams over through a backup in the bucket. Every Garage change (adding, moving or retiring an instance) is one layout change at a time, and an old instance is only removed once its data is safe elsewhere; this takes at least about 10 minutes, Garage's own safety delay. An interrupted change is resumed by `osi4iot service rebalance garage`.

### Nodes

    osi4iot node ls
    osi4iot node inspect worker_1
    osi4iot node ps worker_1
    osi4iot node resources                        # CPU and RAM of each node: used, reserved and limits, with their %
    osi4iot node add --hostname worker-3 --ip 192.168.1.14 --label worker_3 --role "Platform worker" --user osi4iot
    osi4iot node drain worker_1
    osi4iot node activate worker_1
    osi4iot node remove worker_1
    osi4iot node update worker_1 --label-add rack=B12

-	`node add` joins the machine to the swarm and gives it its placement labels; a machine with a usable NVIDIA GPU also gets `gpu=nvidia`. Garage is rebalanced onto a new worker straight away (`--no-rebalance` to do it later). Adding a node does not change any replica count.
-	`node drain` stops the node taking work, for maintenance. The NATS, Patroni and Garage instances on it are pinned there and wait. It is refused when one of those services would lose its quorum, counting nodes already drained or down. `node activate` brings the instances back with their data.
-	`node remove` first moves Garage's instances off the node, then drains it, takes it out of the swarm and removes its volumes. Its NATS and Patroni instances go to a spare worker and rebuild their data there from the other instances. It is refused, before anything is touched, when fewer workers would be left than a service has replicas, when a service would lose its quorum, or when the node holds a service's only copy. In that last case, scale the service up first, or back it up, remove the node with `--rebuild-from-backup` and restore it.
-	`node add` saves the node in the state file before it reaches the machine, so a failed add (an unreachable host, a refused key) can simply be run again once the machine is fixed. If the add failed because of a wrong `--ip` or `--label`, `node remove <ip>` takes out that entry: a node that never joined the swarm only has its state file entry removed.

### Assets

An asset's name is `Asset_<uid>`, which says nothing about it, so the forms that ask for an asset (create a digital twin, a sensor or an asset S3 folder, and the mobile sensor selector) list the group's assets by **description**, in alphabetical order, and show the `Asset_<uid>` of the one chosen under the selector. For that, two assets of a group cannot have the same description (ignoring case and the spaces around it): admin_api refuses to create or rename an asset with a description another asset of the group already has, and the unique index `uq_asset_group_description` on `(group_id, lower(btrim(description)))` makes sure of it. On a platform that already had assets with the same description in a group the index is not created: admin_api's log names them, and it is created on the next start once they have been renamed.

### Digital twins and their Viewer data

A digital twin's form only asks for what it needs to exist: its asset, its description, the knowledge base documents its AI agents may read, the chat assistant and whether its pipeline needs a GPU. Everything that defines what its Viewer shows, and its pipeline, is its **Viewer data**, loaded from the Viewer (**Viewer data** in its top bar; optionally also from the create and edit forms, applied when the form is saved):

| Part | File | What loading it does |
|---|---|---|
| 3D model | `.glb` or `.gltf` | Replaces the model of its slide (each slide has its own, below). Its sensors (objects with `extras.type = "sensor"` and `extras.sensorRef`, and `extras.clipSensorRef`) must exist in the asset: admin_api checks them before the upload (`POST digital_twin_model_check`) and links the twin to them after it (`PUT digital_twin_model`), so that the viewer knows each sensor's topic: the twin's sensors are those of all its models. |
| FEM results | The two text files of GiD (`<project>.post.msh` and `<project>.post.res`, chosen together or in a `.zip`, with the `<project>.states.json` that says what their analyses are when there is one: the values of the parameters of each analysis or step, and the names and kinds of the load states; `docs/formato_resultados_fem.md`, 14.8), a `.zip` of Parquet files with their `manifest.json` that another program writes (`docs/formato_resultados_fem.md`, section 10), or a `.json` with `metadata` (the older way) | Those of GiD, and the `.zip` with a `.glb`, go to a FEM model of the slide, and bring its 3D model unless it has one of its own; pipelines converts them, and the viewer says why when it cannot. Results that depend on parameters (several pressures analysed together, the position of a load) are shown for the values that the pipeline sends (`femResultsParameters`), interpolated between those calculated, and the bar over the model goes along each one (`docs/formato_resultados_fem.md`, section 14). The models of GiD may have bars, surfaces and solids together, each mesh with its own results: the bars with the diagrams of their forces, the solids with their stresses (`Stress_Sx`…, `Stress_S1`, `Von_Mises`). Of the shells of GiD it keeps the displacements, the forces and moments (`Shell_Nx'`, `Shell_Mx'`…, in local axes), their principal values (`Shell_N1`, `Shell_M1`…, drawn with their directions), the von Mises stress of each face and the reactions (`Reactions`, `M_Reactions`, drawn as arrows): the same names as those of go.fem. Added to those of the model of their slide; each model keeps its newest N (set in the 3D model settings, `PUT digital_twin_fem_settings`). |
| Simulator format | `.json` or `.yaml` (fields with label, units, minValue, maxValue, defaultValue and step; or a list of texts, sent as the text chosen: `{"type": "list", "label": "Edges", "options": ["simply supported", "clamped"], "defaultValue": "clamped"}`; or a button, 0 and 1 in the one message sent when it is pressed with the simulation started: `{"type": "button", "label": "Save in 3D"}`) | Replaces it (`PUT digital_twin_simulator_format`). Loaded, written by hand and downloaded in the Simulator panel. |
| Viewer configuration | `.json`, or a `.zip` with the images of its Picture panels | Replaces the group's layout and the lighting (the 3D models of the slides it does not have are removed). From the menu it can also be opened to try it before saving it. |
| Pipeline | `.yml` (the format of *Download YAML*, with tabs or with a list of nodes) | Replaces the pipeline, all its tabs, and restarts it. |

- **Load files…** takes the `.zip` of all of them (the whole twin), or a loose viewer configuration. A loose 3D model or FEM results are loaded in the 3D Model panel of their slide, a loose pipeline in the Pipeline view, a loose simulator format in the Simulator panel. A dialog says what each file is and what loading it does, and the user unticks what they do not want. **Download all** makes that `.zip` (version 3: `manifest.json` with `"format": "osi4iot-viewer-data"`, `viewer_config.json|zip`, `slides/<slideId>/models/` and `slides/<slideId>/fem/` for the scene of each slide and the FEM results of its own FEM objects, `slides/<slideId>/femModels/<name>/model/` and `…/femModels/<name>/fem/` for each FEM model over it and its results, `simulator/simulator_format.json`, `pipeline/pipeline.yml`), to load in the same or another twin. A `.zip` of version 2 (one FEM model, in `slides/<slideId>/femModel/`, with the results of the slide) is read as the FEM model `fem` with those results; one of version 1 (one model, in `models/` and `fem/`) is still read: its model goes to the first slide with a 3D Model panel.
- **A 3D model per slide.** Each slide has at most one 3D Model panel (a slide with a canvas, one per frame of its drawing: see *A 3D model and a simulator per frame*), and that panel its own model and FEM results, under the slide's id (it does not change when the slide is renamed or moved; new and duplicated slides get a new random one, `s-…`): `digitalTwin_<id>/slides/<slideId>/gltfFile` (the scene), `…/femModels/<name>/gltfFile`, `…/femResJson` and `…/femResParquet` (each FEM model put in it, at most 20, with its results: `fem.SaveToSlide`, or loaded by hand; `fem` unless another name is given), `…/femResJson` and `…/femResParquet` (the results of the scene's own FEM objects, kept only for compatibility) in S3, and `platform.digital_twin_slide_model` (its file and the sensors it points at). The admin API takes the slide with `?slide=<slideId>` and a FEM model with `&fem=<name>` (`digital_twin_upload_file`, `_download_file`, `_file_list` and `_delete_file` for `gltfFile`, `femGltfFile` and `femResJson`; `digital_twin_model`; `digital_twin_fem_model` removes a FEM model and its results; `digital_twin_scene_fem_results_to_model` moves the results of the scene to a FEM model; `digital_twin_gltffile` / `_glbfile`). On its start admin_api moves the single FEM model of earlier versions (`…/femGltfFile`, with the results of the slide) to the FEM model `fem`; `digital_twin_data` lists the models of the slides (`slideModels`), `digital_twin_slide_models` lists them in the order of the layout, and `digital_twin_slide_copy` copies them for a duplicated slide.
  - The Viewer loads the model of the slide it shows (from the browser's storage when it is current, else from the admin API) and keeps the last ones in memory, so going back to a slide is immediate; each slide also keeps its own camera. A slide without a 3D Model panel leaves the last model loaded.
  - An empty 3D Model panel offers its group's editors and administrators **Load 3D model** (`.glb` or `.gltf`) and **Load FEM model**: the `.json` of a model alone (the `<project>.json` that GiD's femgo problemtype leaves beside the project, or a model or study of fem_solver), which `fem_runner` calculates while the panel follows the job until its results arrive (an error when the platform has no `fem_runner`), or a model with its mesh and its results (the `.post.msh` and `.post.res` of GiD together, with their `.states.json` if there is one, a `.zip`, or the `.glb` and the `.json` of `fem.ToViewer`); the files can also be dropped on the panel. Bars of a steel profile of the catalogue are drawn with its shape (I, channel, angle, hollow); those read from GiD's files, which do not say their sections, as thin prisms. Without a result the bars are lines; the button **Draw the bars in 3D** of their collection (FEM tab, *FEM objects*) shows their sections. Each collection can also take a **Material** (structural, galvanized or weathering steel, aluminium, copper, concrete, brick, stone, asphalt, timber, glued laminated timber, plywood, glass, rubber, plastic, membrane fabric, ground), drawn without a result with a texture calculated in the browser (the grain and the laminations along each bar; *Log texture scale* for a model not in metres) and tinted by its **Color**; **Save materials in the slide** keeps the materials, the colours and the bars in 3D for everyone. More FEM results are loaded in the **Files** tab of its settings. A 3D Model panel can be added to any slide of an asset's twin (**Add panel**), with a model or not; the automatic layout has one only when the twin has a model.
  - **Duplicate slide** copies the model and FEM results of the slide to the new one.
  - Saving the group's layout (or going back to the automatic one) removes the files of the slides it no longer has, and of those that no longer have their 3D Model panel: the Viewer lists them and asks first (**Save and remove**). A slide created and cancelled while editing leaves nothing behind either: its files go with the next save.
  - The FEM results the AI agents query (pipelines converts each slide's to Parquet) are those of the slide of the question: the chat sends the slide shown with its question (`viewer.slide`), and a message can name it in its field `"$slide"`; without a slide, the first slide (in the order of the layout) that has results.
  - Twins of older versions: at start (replica 1), admin_api moves the model and FEM results at the root of each twin's folder to the slides of its saved layout that have a 3D Model panel (none, or no saved layout: the first slide), with the twin's current sensors.
- The `.zip` can hold up to 300 files and 2000 MB once decompressed, checked from its directory before anything is decompressed. It is read and written entry by entry, without holding it in the page's memory: a stored entry (a `.glb`) is uploaded straight from its slice of the file. Entries must be stored or deflated, and ZIP64 archives are not read.
- The 3D model and its FEM results are also managed from the model's own panel: its **3D model settings** button (also over the panel in full screen) opens, beside the model and down to the bottom of its panel, the settings that were the side panel's — Scene, Sensors, Assets, Generic, FEM, System — and, for the group's editors and administrators, **Files**: load, replace, download or remove the model (its FEM results go with it, and a pipeline can save the same model again), load and download the FEM results and how many of them are kept. A results file that cannot be read (removed meanwhile, or an expired session) is not shown nor kept in the browser. Anyone can change the view; it lasts while the twin is open. Each collection (of sensors, assets, generic and FEM objects) has buttons to highlight it, to hide it and to draw its mesh: the edges of the triangles of the 3D model, or those of the elements of a FEM object. Saving the lighting for the twin and going back to it are icons beside the close button (saving is for the editors and administrators). While they are open the model narrows to their left (with the Name / Type / Collection of the object under the mouse); they take at most 45 % of the panel's width, and on a phone they cover the whole panel.
- The digital twin's simulator is a **Simulator** panel (one per slide): a slider per parameter of its format, **Start / Stop simulation** (it locks the reading of the sensors and sends the values to the twin, `sim2dtm`: while a slider is dragged, at most one message each 200 ms, and always the value where it is left, so that the pipeline does not queue a calculation for each step; a button goes at once, and one with an action launches it, with the simulation started or not), reset to the defaults and the last measurements. Any role may use it: **Only me** (the usual) shows the result only to who moves it, so several people simulate at once, each its own; an Editor may choose **Everyone**, to show it to all. While somebody simulates for itself it does not see what others simulate for everyone, and on stopping it sees again what all see. A Viewer needs a View tab of the pipeline that listens to `sim2dtm`; without one *Start* is disabled and says so. It always keeps its place in the grid; with its **float** icon on, it is also shown over the panel put in full screen or full page when that panel shows the simulation — the 3D model, or a panel of the `dtm2sim` / `sim2dtm` topics: a Data chart, an image, an animated picture or a text with their values — (top right, at its own size), so it stays at hand; over the other panels (charts, alarms, cameras…) it is not shown; there it can be dragged by its bar and resized from its corner, and it keeps that place while the viewer is open. Anyone can turn floating on or off while the twin is open; an editor editing the layout saves it for the group (`floating`). Each slide's simulator can have its own format (kept with the slide in the group's layout: `format` of its simulator panel; without one, the digital twin's format, the one the Viewer data uses). The group's editors and administrators upload and download the format of the slide's simulator with the icons of its bar, and with its **Edit** icon write it by hand: add, change or remove parameters (name, label, units, minimum, maximum, default and step), checked as admin_api checks them (names of letters, digits, `_`, `.` and `-`, up to 80; at most 200 parameters; minimum below maximum, the default between them, a positive step) and saved with the slide: at once for the group, or with the layout being edited. A duplicated slide takes its simulator's format with it.
- **Messages of a slide (`"$slide"`).** What a slide's simulator sends (`sim2dtm`) carries the slide's id in the reserved field `"$slide"` (no parameter can be named so). In pipelines, the output of a Function node keeps the `"$slide"` of the message it answers (unless the function sets one), so its answer (`dtm2sim`) goes back to that slide; IoT DB nodes do not store it as a column. In the Viewer, a message with `"$slide"` goes only to the panels of that slide (Text, animated pictures, Data charts, sounds) and moves only the 3D model of that slide; a message without it (pipelines of older versions, other clients) goes to every slide. The message schemas of `sim2dtm` and `dtm2sim` declare `"$slide"`, and take the parameters of the twin's format and of the formats of its slides (with several formats, none is required). Image frames (binary messages) are not filtered by slide. The layouts saved before it get a floating simulator on their first slide when the twin has a format (layouts saved since carry `simulatorPlaced`, so a simulator an editor removed stays removed); the automatic layout has one too.
- **Time series chart and Data chart.** The **Time series chart** panel (formerly "Chart") draws values in time, up to 8 series of three sources mixed in one panel: the measurements of the asset's sensors (TimescaleDB, `iot_data.thingData`); a numeric field of the **asset state** read from its history (`iot_data.asset_state_history`, admin_api `/time_series` with `assetId`, the items of lists by position: `vibration.1`) — kept only when the asset's state history is on (Edit asset › State history: status changes and copies every N minutes); when it is off the chart says so; and a field of a **live topic** (`@live:dtm2sim`…): what arrives since the viewer was opened, kept in the browser (at most an hour, 20,000 messages a topic; the messages of the slide shown and of no slide), from the opening of the viewer for the topics that a chart of any slide uses. A chart of only live series shows the last *Live window* seconds (300 by default, 10–3,600) and is drawn again every second; with other series it follows the page's range and refresh. The Viewer's local copy of a layout now also notices the changes of the panels' texts, pictures and Data charts. The **Data chart** panel draws the data of one JSON, as it is now: the last message of a topic (`dtm2sim`… — what a pipeline computed; with `"$slide"`, that of the slide), the state of the twin's asset (`iot_data.assetState.state`, read while a chart of the slide uses it, at once when pipelines tells that it changed) or a formula. Its kinds: **2D chart** — up to 8 series, each a pair of fields x / y of a source (x optional: 0, 1, 2…) holding lists of numbers (a spectrum `freq[]` / `amplitude[]`), or a field of every item of a list of objects with `*` (`peaks.*.f`), or a **formula y = f(x)** (a theoretical curve beside the measured one) with parameters fixed or live values of a topic or of the asset state, over a range of x (up to 2,000 points), drawn as lines, points, bars or areas, with linear or logarithmic axes, fixed ranges and a legend (at most 10,000 points a series); an axis without a fixed range keeps the range it had and only grows (at round values; y with a little room) while the chart is shown, so that when a parameter changes the curve is seen changing against the same scale — *Rescale the axes to each new data* (`rescale`) makes it fit every new data instead; **Heat map** and **3D surface** — a grid `[[z…]…]` (or `{ z, x, y }`, up to 200 × 200) of a message or of the asset state, or a formula z = f(x, y) with live parameters; **3D points** — fields x, y, z as points or a line (at most 5,000 points). The ranges of a formula (x, and y of a surface or heat map) can also come from a message: `range` of the formula (`{ "topicRef": "dtm2sim", "path": "window" }`, set in the layout) reads `{xMin, xMax, yMin, yMax}` from that field — a window that a pipeline computes, around a minimum for example — and the formula keeps its own ranges until a valid one arrives. A surface or heat map of a formula can also be cut at a height (`clipAbove`: a number or one of its parameters, e.g. live): there is no surface above it and its edge follows that level smoothly (the points of the grid next to it are moved onto it) — a bowl drawn as in a textbook. A **Heat map** is drawn as a picture of its values interpolated between the points of the grid (smooth colours, and the edge of a cut smooth too), on axes of x and y in their units (a grid of a message with uneven x or y is drawn where its points are), with its **contour lines** (marching squares) and their values written on them, away from each other — on by default, with about how many levels in its editor (*Contour lines*, *Levels*: 2–30, 10 by default; round values, only below a cut; `contours`, `contourLevels` in the layout); the mouse over it shows x, y and z. The time of the data shown is written under the chart. The ECharts panels (Time series, Data charts, gauges…) are drawn in SVG: sharp at any scale, also on a Canvas presented full screen or zoomed, where their lines and labels were blurred. A legend that wraps onto more lines (many series, a narrow chart) moves the plot down below it instead of covering the curves. The mouse over a 2D Data chart shows the values near it: a cross on the axes with their values, and at the x of the pointer the nearest point of every series (its name and its y), not only over a point drawn. The 3D Surface panels of before are Data charts of kind 3D surface (read so, saved so); admin_api checks the settings of the Data charts (`dataChart`).
- **Map.** The **Map** panel (Add panel › Map; several per slide; `docs/mapas.md`) shows a base map of the account of its group (**Account admin → Maps**; light or dark) drawn with [MapLibre GL](https://maplibre.org) (BSD-3, loaded the first time a map is shown) from its PMTiles archive in the bucket, which the browser reads by ranges with presigned URLs (admin_api `GET /base_maps/:groupId`: the maps of that account and their URLs, renewed before they end), with the fonts and icons of Protomaps served by the frontend (`fetch_map_assets.sh`, Latin, Greek and Cyrillic). A map without a base map says so at its foot, unless a raster layer takes its place. Over it, in order, its layers (at most 20, each with a title and shown or hidden): **Assets** — the twin's asset, every root asset of its group, or the subassets of the twin's asset live, coloured by their folder and with their trail (see *Asset graph*), where they are; **Points of a message** — the items of a list of the last message of a topic (`dtm2sim`, `dev2pdb_1`…; `path`, and the fields of the longitude, latitude, value and label of each item; or the message as one point), as they arrive, with their label and value, coloured by their value on a scale from a minimum to a maximum (blue to red); **GeoJSON** — polygons, lines and points written in the panel (at most 500 kB) or carried by a message, with a fill opacity and a property as label; **Tiles of a service** — XYZ (`{z}/{x}/{y}`) or WMS (`{bbox-epsg-3857}`) over https, with their opacity and attribution (orthophotos of PNOA, flood zones of SNCZI, radar…). Its editor shows a preview: the panel opens at the view left there (center, zoom, bearing and pitch), and can fit it to the base map or to the assets. admin_api checks the map (`map` of the panel: `mapPanelValidation.ts`). Two more layers draw the **geo sets** of the slide: **Field** — a variable on a grid coloured with a scale (turbo, viridis, magma, cool to warm, blues, or rain, transparent at its bottom; from the range of the set or a minimum and maximum), interpolated between the centres of its cells, with isolines at round levels and their labels (a vector by its magnitude); **Vectors** — particles that move with a vector field (the wind) and leave a trail (the fastest some 1.5 pixels a frame on the screen, whatever the size of the cells), with their number, speed and opacity, coloured by the intensity with a colour scale (its legend on the map; the range of the set or a fixed one) or all of one colour. The panel has then a time bar with the times of its sets: *Live* follows the clock (the last time not after now), or it stays at the time chosen, and plays them, stopping at the last one or going round (the loop button), with the time of the data shown and how far it is from now; a layer whose set has no values at that time (outside its times by more than a step; a set of one time, as a terrain, always has them) is not drawn, and its legend says so; a menu *Layers* shows and hides the layers while looking at the panel (not saved: the editor saves which are hidden); the pointer shows the values of every field there (a vector, its speed and where it comes from) and a click the series of the point along the times, in a chart. A geo set (format `osi4iot-geo` 1, `docs/mapas.md` §7) is a `manifest.json` (its grid, in longitude and latitude or in metres of a UTM zone, `EPSG:326zz`, `327zz` or `258zz`; its times and variables, scalar or vector with their components; the ranges of its columns) and Parquet files with a float32 column per variable and component and a row group per time, which the viewer reads time by time from the bucket (presigned URLs of `GET /digital_twin_slide_geo_access/:groupId/:digitalTwinId?slide=`, the Viewers of the group); at most 1 million cells, 2000 times, 16 variables and 1 GB, and 20 sets per slide in `digitalTwin_<dt>/slides/<slideId>/geo/<name>/`, which are copied with a duplicated slide and removed with it. The Function nodes make them with `go.geo` (`const { geo } = Go().All()`): `geo.Grid` and `geo.Around` (a grid of a radius around a point), `geo.Sample`, `geo.Interpolate` (inverse distance: scattered sensors into a field), `geo.Contours` (GeoJSON), `geo.ToUTM` / `geo.FromUTM`, and `geo.SaveToSlide(set, {slide})` / `geo.RemoveFromSlide({slide, name})`: pipelines leaves the files in `digitalTwin_<dt>/geoIncoming/`, admin_api checks them and puts them in place (`PUT` and `DELETE /digital_twin_slide_geo/:groupId/:digitalTwinId?slide=&geo=`, the service account; the previous set is kept until the next), with the same limit of saves in a row as `fem.SaveToSlide`, and the open viewers read the sets of that slide again (`{"newGeoSet": {slide, name, version}}` on `dtm2sim`). The **Weather** node asks [Open-Meteo](https://open-meteo.com) (free for non-commercial use, CC BY 4.0) for a forecast on a grid of up to 20 × 20 points around the twin's asset or a point (a model, or the best for the place; temperature, humidity, precipitation, rain, snow, clouds, pressure, radiation, gusts, and the wind at 10 and 100 m as vectors; up to 16 days ahead and 92 days back), every period in the leader replica and when a message comes, saves it as a geo set of a slide and sends its series at the centre. The node has two more sources from AEMET (Spain): *aemet-observation*, the last 12 hours of the stations near the centre (`payload.stations`, each with its last hour; with 3 stations or more, a field of each hour interpolated by inverse distance, saved as a geo set, and its series at the centre), and *aemet-warnings*, the warnings of adverse weather in force of an area (CAP of Meteoalerta: `payload.warnings`, `payload.level` and `payload.levelNumber` 0–3 at the centre, for an Alarm node, and `payload.geojson`, their zones with the colour of their level, which a GeoJSON layer of a Map panel draws). The keys of the data providers (AEMET, Open-Meteo for commercial use, Météo-France, Copernicus CDS) are of the account: its administrator sets them in **Account admin → Providers** (`GET /account/:accountId/geo_provider_keys`, `PUT` and `DELETE /account/:accountId/geo_provider_key/:provider`) and says in the form of each organization which ones it may use: admin_api keeps them encrypted (`platform.geo_provider_key`, with the account and the provider as the context of the encryption) and shows only their last 4 characters; pipelines reads them with its service account (`GET /geo_provider_key_secret/:orgId/:provider`) and keeps them 5 minutes; the browsers never see them. The Weather node also reads the GRIB files of the models (pipelines decodes them with [ecCodes](https://confluence.ecmwf.int/display/ECC) of ECMWF, Apache 2.0, the package `libeccodes0` of the image opened with dlopen; package `grib`, regular longitude and latitude grids): *ecmwf-opendata*, the last run of the IFS model of ECMWF at 0.25° from its open data (CC BY 4.0, no key; every 3 hours to 144 h and every 6 h to 360 h, only the byte ranges of the fields asked for), and *era5*, the hourly reanalysis ERA5 of Copernicus (from 1940 to some 5 days ago, at most 31 days a request, every 1 to 24 hours) from the Climate Data Store with the organization's key of CDS, whose asynchronous requests the node waits for up to 10 minutes (and else asks again at the next period). The **Sensor field** node makes a field of the twin's own sensors: it keeps the last value of each measured point that its messages bring (a list of points, or one point a message with its position), and every period interpolates each variable by inverse distance on a grid over the points, around the asset or around a point, and saves the snapshots kept (48 by default) as a geo set of a slide. A **Weather radar** layer of the Map panel shows the composite of the radars of the world of [RainViewer](https://www.rainviewer.com) (free, with its attribution; the past 2 hours every 10 minutes, to zoom 7): the frame of the time bar when the bar is within those 2 hours, and else the last one. The Weather node's source *glofas* gives the river discharge of GloFAS (Copernicus) at the cell of the river nearest the centre, by the Flood API of Open-Meteo: the median, quartiles and extremes of its 50 members day by day, the discharges of the return periods of 2 to 100 years (Gumbel fitted to the annual maxima of its reanalysis since 1984), the probability that each is exceeded and a level 0–3 for an Alarm node. The **Raster** node reads a raster on a grid in metres (the UTM zone of the centre, up to 1000 × 1000 cells) around the asset or a point and saves it as a geo set: the terrain of Copernicus DEM GLO-30 (world, 30 m, a model of the surface) or of the MDT of the IGN (Spain, from 5 m, the ground, by its WCS), or any GeoTIFF over https (a flood map of depths, an own LiDAR); pipelines reads GeoTIFF and Cloud Optimized GeoTIFF without GDAL (package `geotiff`: tiles or strips, LZW, Deflate, PackBits or ZSTD, the predictors 2 and 3, EPSG:4326, 4258, 3857 and UTM zones), a COG by byte ranges, only the overview that fits the grid and the tiles under it. The Map panel can show such a set as its **relief** in 3D (the browser makes Terrarium tiles of the grid for MapLibre; with its exaggeration and the shading of the slopes), and the layer of tiles offers some services ready (the orthophoto PNOA and the relief of the MDT of the IGN, and the flood and water extent observed by GFM of Copernicus). A **flood** is simulated by the FEM runner: a FEM Runner node of type *flood* reads the terrain of a geo set of its slide, puts on its cells the water of the message (inflows with their hydrographs, which the series of GloFAS fits, the rain, the level of a river or the sea at an edge) and sends the job; `fem_runner` solves the shallow water equations in their local inertial form (package `hydro` of fem_go_lib, as LISFLOOD-FP: explicit, robust when cells wet and dry, Manning's friction) and leaves in the slide two geo sets, the depth and velocity at each state kept and the greatest depth, speed and arrival of the water, which the layer **Flood** of the Map panel shows (its velocity also as particles). The **wind over the terrain** is adjusted by the FEM runner too: a FEM Runner node of type *wind* takes the forecast at 10 m of a Weather node (or the winds of own anemometers), reads the terrain of a geo set of its slide and sends the job; `fem_runner` corrects the wind as little as possible to conserve the mass over the relief (package `wind` of fem_go_lib, a mass-consistent model as WindNinja: the speed-up over the crests and the channelling in the valleys, not the wakes) and leaves in the slide a geo set with a vector `wind_<h>m` for each height above the ground asked, which the Field and Vectors layers show; the end message carries the wind at the points asked (probes), for the alarms; a flood takes probes too (`payload.flood.probes`: the depth and speed at each state, the greatest and the arrival at each). The **wind around buildings** is calculated with [OpenFOAM](https://www.openfoam.com) (OpenCFD, GPL, run as separate processes) by `fem_runner` (4 h a job by default; `docs/cfd_viento.md`), steady (RANS, the default) or with **Method › Transient (LES)**: about an hour or more of 8 CPUs for each direction, one after another (8 to 12 h for twelve; 24 h a job at most by default; the directions already calculated are kept if it is interrupted), with a better mean wind behind the buildings in the wind tunnel tests, whose pressures on the buildings also have their swing, their peaks and their evolution, with which `payload.windLoad.evolution` plays the loads on a FEM model in the viewer; neither these nor the gusts near the ground are validated. **Only these directions** calculates one or two of them, such as the worst of the steady method. It is only for the groups that have it: **Wind around buildings (OpenFOAM)**, off by default, which an administrator of the organization enables when creating or editing the group (`cfdEnabled`; without it admin_api refuses the job). A FEM Runner node of type *cfd_wind* gathers the buildings (from OpenStreetMap around a point by Overpass, a GeoJSON of footprints with their heights, or the 3D scene of a slide placed by the longitude and latitude of its origin and the bearing of its y axis), takes the forecast of a Weather node (or `payload.cfd.times`) and sends the job, which waits for its turn as the others, with a limit of its own. For each direction (12 by default) `femgo` meshes the site (`blockMesh`, `snappyHexMesh`, flat ground) and solves a steady case with 1 m/s at 10 m (`simpleFoam`, k-ω SST, an atmospheric boundary layer of the roughness of the ground around), one CPU each and as many at once as the CPUs and memory allow (package `cfd` of fem_go_lib); the cases are kept in the digital twin's folder (`cfd_cache/`, by the hash of what determines them), so the next forecasts over the same buildings only mix the two directions next to each hour's own, times its speed, in seconds. The slide receives a geo set with a vector `wind_<h>m` for each height (1.75 m, a pedestrian, and 10 m by default): the wakes, the speed-up at the corners and in the passages, which the Field and Vectors layers show; the end message has each case (cells, iterations, whether it converged; between buildings it seldom does, as the wakes never stay still, and then it gives the mean of the second half of its iterations, `averaged`, with `cpChange`, how much the mean Cp of the walls still moves, steady up to 0.05; the warnings tell it, also of the directions already calculated) and the wind at the probes (`payload.cfd.probes`). **Accuracy**: compared with the wind tunnel tests of the AIJ (`docs/cfd_viento.md` §14), an isolated building meets the hit rate of VDI 3783-9 (0.67, which asks 0.66), but a group of buildings does not (0.31): the pattern of the flow is right (r about 0.7, three quarters of the points within a factor of two), the values between buildings are indicative, and in streets along the wind the speeds come out lower than the measured ones (up to a third), so the comfort of the pedestrians there comes out better than it is. The walls and roofs of the buildings named in `cfdLoadBuildings` (by default the one at the centre) keep with the cases their pressure coefficient Cp at points about two cells apart, sampled by OpenFOAM just outside them; a FEM Runner node of type viewer or solve with *Loads of the wind of OpenFOAM* places its model (`payload.model`, or its FEM JSON) on such a building by the longitude, latitude and bearing of its origin and adds the loads of the wind of `payload.windLoad` (`{speed, direction, gust?}`) to its shells, membranes and free faces of solids, q·(Cp − Cp inside), and a Function node does the same with `geo.CfdPressureLoads`. The GeoJSON of the node is added to the buildings of OpenStreetMap or of the scene, in place of those of OpenStreetMap it overlaps (a building as it will be). The bearings of a scene and of a model are from the true north: the convergence of the meridians of the UTM zone is taken into account. The **AI agents** read the geo sets with the MCP server `geo_data` (chosen in the AI Agent node, with the built-in skill `geo-data`): `list-geo-sets` (the sets of the twin's slides, their variables, times, area and ranges), `point-values` (the values at a point or an asset, by default the twin's, at a time, in a range or along all the times; a vector with its speed and where it comes from) and `area-summary` (over a set, a box or a radius: the least, greatest and mean value with where and when, and the area over a threshold: "how much of the estate is under more than 0.5 m of water?"); like `sensor_history`, it asks `pipelines` with a token of the twin, and pipelines reads the files from the bucket (a cache of 512 MB, the versions of a set never change). The Function nodes read a geo set at a point with `geo.ReadFromSlide({slide, set, lon?, lat?, variables?, time?, from?, to?})` (the twin's asset by default; up to 1000 times) and turn a wind into a peak pressure with `geo.WindPressure({speed, height?, z0?, gust?})` (the logarithmic profile and ½ρv²): the loads of the wind and of the water on a FEM model (`fem_guide.md`, *Loads from the map*). The example twin `digital_twin_examples/riverside_estate` puts it all together: an industrial estate beside a ravine with its terrain, forecast, local wind, a flood simulator, alarms, a portal frame of its warehouse under the wind and a chat that reads the geo sets.
- **Animated pictures that play in time.** An animation of a Picture panel (an element of its SVG, by id, that changes with a field of a message) can also *play it in time*: its field is a list of values and `timePath` the field of their times (both lists, e.g. `resp.u` and `resp.t`, a response a pipeline computed), and the panel plays them in a loop at the screen's frame rate, interpolating between the times, with its controls at the bottom left — play / pause, from the start, speed (×0.1 to ×2; the one it starts at is `playbackSpeed` of the panel, ×1 real time by default) and the time shown; a new message plays from the start. Two more actions stretch an element along one axis, `scaleX` and `scaleY`, about a fixed x or y (`cx` / `cy`: the wall of a spring, the tail of an arrow), with lines that keep their width when the SVG says so (`vector-effect="non-scaling-stroke"`) — a spring between a wall and a cart that moves, or a load's arrow that grows, shrinks and turns round with p(t). The time played is shared with the 2D Data charts of the same frame (or slide) that have *Playback cursor* on (`cursor`): a vertical line at that time over their x axis, moving with the picture (`Workspace/playbackClock.ts`). admin_api checks `timePath`, `scaleX`, `scaleY`, `playbackSpeed` and `cursor`.
- **Translucent panels.** While the layout is edited, the *translucent background* icon of a panel's bar (any panel but the 3D model) makes its background translucent and blurred, so that what is behind it — a canvas — shows through (`translucent`, saved with the layout).
- **LaTeX.** The formulas of the AI chat and of the Text panels (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`, ```` ```math ````) are drawn by [MathJax 3](https://www.mathjax.org/) (Apache-2.0): TeX to SVG, as paths without fonts, in the colour of the text around them (frontend `tools/mathTex.ts`, the one renderer of LaTeX of the platform). Only a set of TeX packages is read (base, AMS, mathtools, boldsymbol, textmacros, color, cancel, braket, cases…: nothing that loads code or adds links or attributes) and what comes out is cleaned again. A formula already drawn is kept, so a message of the chat that is being written only draws its new ones.
- **JSON in the Text panels.** A ```` ```json ```` block of a Text panel has two buttons: **Copy**, and **Download**, which saves it as a `.json` named after the slide (a model of `fem_solver`, to attach it to the chat). A block that is not valid JSON, as one shortened by hand, can only be copied.
- **Formula editor.** The formulas of a Canvas (Insert / Edit formula) and of the Text panels (the **Formula** button beside *Markdown*: it inserts `$…$` or `$$…$$`, or edits the one selected) are written in one dialog with two tabs. **Visual**: a field where the formula is written as it looks, as in the equation editors of Word or OnlyOffice ([MathLive](https://cortexjs.io/mathlive/), MIT, loaded only when the dialog is opened; its fonts are served by the platform at `/mathlive-assets/fonts`, no CDN, and its sounds are off) — `a/b` makes a fraction, `sqrt` a root, `alpha` → α, `^` and `_` super- and subscripts, Tab and the arrows go from box to box — with a palette of structures, Greek letters, operators and matrices (each key drawn with MathJax; it goes in at the cursor, around what is selected) and its **Math keyboard** (on screen, dark, over the dialog). **LaTeX**: the source of the same formula, with its preview, to write or paste LaTeX directly (later, for the AI chat to write or change formulas). Both tabs edit the same LaTeX, which is what is kept; the drawing is always MathJax's. A click on the formula puts the caret there (the field is selectable text, although it sits in a label); a long formula is shown whole, its letters made smaller to fit (down to 14 px); what MathLive writes in its own way is read back as MathJax's (`\bm` → `\boldsymbol`, `\mleft`/`\mright` → `\left`/`\right`…); and the dialog keeps its clicks to itself (the canvas or the chat below do not get them). Beside them: Mode (display or inline), and for the Canvas the color and size.
- **Presenter's clickers and air mice.** PageUp / PageDown change the slide, and so do the arrows (→ ↓ next, ← ↑ previous) when nothing that uses them has the focus (a field, a list or menu, a slider, a dialog, a Canvas being drawn, the pipeline) and the layout is not being edited: the forward and back buttons of a clicker send one or the other, the same on Windows, macOS and Linux. In a Canvas being presented they go through its frames.
- **Presenting a Canvas: fixes.** PageUp / PageDown / the arrows while presenting only change the frame (the page behind no longer scrolls, so the browser's "scroll back to content" is gone), and going from frame to frame no longer shows the yellow notice about sending values to the digital twin when the Simulator of the new frame only gets back its own values.
- **Canvas.** A slide can have a **Canvas** (Add panel › Canvas; one per slide, not in the control rooms nor the organization overview): a whiteboard ([Excalidraw](https://github.com/excalidraw/excalidraw), MIT) that fills the viewer — to present an idea or a concept with the digital twin. Its **panels live in the drawing**: each one is an element of it (an Excalidraw embeddable whose link names the panel, `osi4iot://panel/<id>`) that is moved, resized and aligned as any shape, belongs to a frame and zooms with it, so what is composed is exactly what is presented, on any screen; its settings stay in the layout as any panel's (edited with its own editor; the scene only keeps where it is). A panel of the layout that the scene does not have yet (a new one, a layout of before) is put in the area shown while drawing, else in the first frame, at the place of its cell of the slide's grid (48 × 48); deleting its element while drawing removes it. While the layout is edited a toolbar at the bottom has **Edit canvas** (over the whole window: every tool of Excalidraw — shapes, arrows, text, pictures, frames, the laser pointer, export as PNG/SVG; a click in the middle of a panel lets it be used: its bar, its edit button), **Add frame** (a new 16:9 page of 1600 × 900, 200 to the right of the last one, named `N Step` so that it keeps its place among the steps; a new canvas starts with one), ◀ ▶ from frame to frame, **Insert panel** (the Add panel dialog: it goes to the frame shown, at the place of its cell), **Insert formula** (the formula editor below, drawn by MathJax as the chat's formulas: a picture of the drawing — an SVG of paths in one of the drawing's colors, as big as a text of the size chosen — put in the middle of the frame shown and moved as any shape; it keeps its LaTeX, so a double click on it, or **Edit formula** while it is selected, edits it; in the dark theme it is inverted as the rest of the drawing), its style — **Clean lines** (a straight stroke, a plain font: the default) or **Hand-drawn**, for the new elements and, with *Apply to all*, for the existing ones — and removes it. The dark or light theme and the background colour are in Excalidraw's menu (☰) while drawing; its dark theme shows a light drawing inverted (white background shown dark), not the panels in it. Its texts can show live values as the Text panels: `{{dtm2sim.load}}`, `{{dev2pdb_1.temperature|1}}` (sensors, dtm2sim, dev2sim; the messages of the slide, `"$slide"`). Its **frames** are the steps of a presentation, in the order of their names (`1 Idea`, `2 How`…, else top to bottom): presented, it shows the first one fitted to the screen (again when the screen changes size), without the frames' outlines and names, and without the link icons of its panels; ◀ ▶ (and the keyboard's arrows, PageUp / PageDown or a presenter's clicker) go through them and, past the last one, to the next slide (going back, a slide with a canvas starts at its last step); its **full screen** button presents the slide on the whole screen (Esc leaves), and its **laser pointer** button (or the K key) turns the pointer into a red dot whose drag leaves a trail that fades out (over the drawing and its panels). Its **presenter mode** button (off by default, not saved) suits a clicker with an air mouse (left and right buttons, no middle one): the left button rotates the 3D model and the 3D charts of the panels (surfaces, 3D points and lines, which otherwise turn with the middle button) and the right one zooms them, or pans them (**Tab** switches, with a short notice); a double click goes back to its first view; **B** or **.** (the clicker's black screen key) turns the laser on and off as K does; **F5** puts the slide in full screen instead of reloading the page; any other key is named in a short notice, to learn what each key of a clicker sends. Off, the mouse and the keys are as always. The scene is kept in S3 with its slide (`slides/<slideId>/canvas/scene.json`, at most 50 MB with its pictures; admin_api `digital_twin_slide_canvas`), written when the layout is saved (before it) and removed when it is saved without that canvas or slide; a duplicated slide takes a copy; the .zip of all the viewer data carries each canvas (`slides/<slideId>/canvas/scene.json`). Excalidraw is loaded only when a canvas is shown, and its fonts are served by the platform (`/excalidraw-assets/`, no CDN), but the Chinese one.
- **A 3D model and a simulator per frame.** On a slide with a canvas each frame of the drawing can have its own 3D Model panel and its own Simulator panel; the layout keeps the frame each panel is in (`frame`, the id of the frame in the scene, taken from the drawing as the panels are placed). Their **scope** is `<slideId>:<frameId>` (a panel outside every frame keeps the slide's scope, `<slideId>`):
  - The model of a frame has its files under `digitalTwin_<id>/slides/<slideId>/frames/<frameId>/` (`gltfFile`, `femResJson`, `femResParquet`), and the admin API takes its scope as `?slide=<slideId>:<frameId>`; `platform.digital_twin_slide_model` keeps it as any slide's model (`slide_id` holds the scope, up to 81 characters: older tables grow at start). pipelines converts its FEM results there too, and the AI agents take a scope as the slide of a prompt.
  - The frame shown (its step) decides which model and which simulator are in use: those in that frame, else the slide's own. The others show that they belong to another frame. The simulator's values carry its scope (`"$slide": "<slideId>:<frameId>"`), so the answers go to the model and the panels of that frame; a message of the slide (`"$slide": "<slideId>"`) reaches all its frames, and one without `"$slide"` every slide. The panels of a frame (Text, animated pictures, Data charts) and the canvas's live texts see the messages of their frame, of their slide and of no slide; the live series of the Time series charts those of the frame shown.
  - Going to another frame keeps the state of the one left: its simulator's values (sent again only when changed) and the state of its 3D model (sensors, assets, objects, FEM results); coming back, they are there, with the last message of each topic that reached that model meanwhile.
  - A 3D Model panel moved to another frame takes its files with it when the layout is saved (two models can swap their frames); a model whose frame or slide goes is removed, as a slide's. A duplicated slide copies the models of its frames (its canvas keeps the ids of its frames). The `.zip` of all the viewer data carries them in `slides/<slideId>/frames/<frameId>/models|fem/`.
- **Slides.** One row under the top bar, with one slide or several: the tabs, and on the right the icons **New slide**, **Duplicate slide**, **Edit slide**, **Delete slide** (a second click confirms) and **All slides**. Out of the editing, New, Duplicate and Delete take effect at once: saved for the group by its administrators, kept while the viewer is open by the others. **Edit slide** edits the layout: the icons become **Add panel**, **Cancel** and **Save for the group** (**Done** for the others, whose changes are only theirs), and a double click on the current tab opens its title and tag, with its id (read only, with a button that copies it: the folder of its files in the bucket, `…/slides/<slideId>/`). Slides are reordered in All slides. The top bar has the sound and the viewer data (a file icon) as icons.
- The side panel of the Viewer is now the **chat with the assistant** alone (the chat button of the top bar, shown when the twin has the chat assistant), also in the pipeline of a twin without viewer.
- Loading, removing the models and downloading everything but the configuration are for the group's editors and administrators. They always have the Viewer page, even for a twin without anything to show yet, where the empty slide of the automatic layout offers **Add panel** and **Load viewer data** (the `.zip` of a whole twin, or a configuration); a twin without models nor camera opens on its pipeline only while its layout has nothing in it (no panels, no Canvas): a twin made of panels (a presentation with its Canvas, Data charts…) opens on its Viewer page, for everybody (`Main/openingViewer.ts`; the layout is waited for before choosing).
- The twin's **type** ("Glb 3D model", "Gltf 3D model", "No 3D model") is no longer chosen: it follows its models (that of one of them; none: "No 3D model"), and the viewer reads the kind of each model from its file's name. The fields the edit form no longer shows (type, simulator format, FEM results kept, the model's sensors) keep their stored values.
- The create form loads a loose 3D model in the first slide (that of the automatic layout); the edit form takes models only in the `.zip` of all the viewer data.

## GPU nodes

The `MlModel` node of the pipelines runs ONNX models with ONNX Runtime. On a node with an NVIDIA GPU it runs them on CUDA (CUDA 12.8 and cuDNN 9 on amd64, CUDA 13 on arm64), falling back to CPU when CUDA is not usable.

### Preparing a GPU machine

The CUDA libraries are inside the `pipelines:<version>-gpu` image; the machine only needs:

-	The NVIDIA driver: 570 or newer on amd64, 580 or newer on arm64.
-	Docker and the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html).
-	`nvidia` as Docker's **default** runtime. Docker Swarm has no `--gpus`; a task reaches the GPU because the node's default runtime is `nvidia`:

        sudo nvidia-ctk runtime configure --runtime=docker --set-as-default
        sudo systemctl restart docker
        docker info | grep -i "default runtime"                          # nvidia
        docker run --rm -e NVIDIA_VISIBLE_DEVICES=all ubuntu nvidia-smi  # shows the GPU

-	Recommended: the driver's persistence mode (`nvidia-smi -q | grep -i "persistence mode"`). On Ubuntu, `nvidia-persistenced` is started with `--no-persistence-mode`; override its `ExecStart` without that flag.
-	A root volume of at least 50 GB: the GPU image is several GB.

On AWS, the "Deep Learning Base AMI with Single CUDA (Ubuntu 24.04)" already has the driver, Docker and the toolkit; only the default runtime has to be set.

Then add the machine with `osi4iot node add`, or run `osi4iot run`: the CLI asks each node's Docker which runtime it uses and labels the GPU nodes `gpu=nvidia`.

### GPU mode

`PIPELINES_GPU_MODE` decides how the `pipelines` service uses the GPU nodes. `osi4iot init` writes it to the state file (`auto` by default) and `osi4iot service gpu_mode` changes it:

| Mode | Image | Where the replicas run | For |
|---|---|---|---|
| `auto` | GPU | Spread over GPU and non-GPU nodes; those on a GPU node use CUDA, the rest the CPU | Clusters with a few GPU nodes |
| `gpu_only` | GPU | Only on GPU nodes | Every pipeline on a GPU |
| `off` | CPU | Anywhere | Ignore the GPUs |

    osi4iot service gpu_mode              # mode, GPU nodes available to pipelines, image
    osi4iot service gpu_mode gpu_only

With the platform running, the change is applied at once with a rolling update; with it stopped, it is stored and used by the next `osi4iot run`. The updates of `pipelines` are always stop-first: two copies of the same replica never run at once (they would share its NATS consumer and its pipelines), and in `gpu_only` a single GPU node does not need room for two copies. When no node has a usable GPU, pipelines runs on CPU and the command says so. On a local deployment or a single-node platform the GPU machine runs everything; on a cluster, every service other than `pipelines` and the global ones is kept off the GPU nodes.

### Pipelines workers

Nodes of the `Pipelines worker` role (`osi4iot node add --role "Pipelines worker"`, or in the form of `osi4iot init`) are kept for `pipelines`: they get the label `pipelines_worker=true` (and `gpu=nvidia` when they have a usable GPU), and the other services, which ask for `platform_worker`, never run there. They hold no volumes, no NATS, Patroni or Garage instance.

`pipelines` runs on them by default, and on the Platform workers while they are off — GPU machines switched off to save money, say — or while those up cannot hold every replica (by what each replica reserves). A controller in `system_manager` keeps it so:

| Situation | Where the replicas run |
|---|---|
| Pipelines workers up with room for every replica (in `gpu_only`, those with a GPU) | Only on the Pipelines workers (`node.labels.pipelines_worker==true`) |
| None up, or not enough room | On any worker but the FEM workers (`node.role==worker`, `node.labels.fem_worker!=true`); Swarm moves them. With the GPU image they run on CPU there, and the digital twins that require a GPU wait ("No GPU replica available") |
| A Pipelines worker is up again, for a minute | Back on the Pipelines workers, with a rolling update (stop-first: a few seconds per replica) |

The controller watches the swarm's node events, and checks every minute in case one is missed. It only touches a `pipelines` service labelled `osi4iot.pipelines.placement=managed`, which the CLI writes on a platform with Pipelines workers, with the GPU mode (`osi4iot.pipelines.gpu_mode`). The CLI takes the same decision when it deploys (`run`, `service gpu_mode`, and `node add` / `node remove` of a Pipelines worker), from the nodes that are up then; `osi4iot service gpu_mode` says where `pipelines` runs now, and the `system_manager` logs say when it moved (`[pipelines placement]`). `PIPELINES_WORKER_STABLE_SECONDS` (60) and `PIPELINES_PLACEMENT_CHECK_SECONDS` (60) in `system_manager` tune the wait and the check; `PIPELINES_PLACEMENT_CONTROLLER=false` turns it off. When several Pipelines workers are up but cannot hold every replica, the replicas may run on both kinds of node, as Swarm spreads them.

### Using the GPU in a digital twin

A model only runs on the GPU when all of these hold:

-	the digital twin has `pipelineRequiresGpu` enabled: its pipeline is then created only on the pipelines replicas with a GPU;
-	its organization **and** its group have `gpuUsageEnabled` enabled; otherwise the model runs on CPU, even on a GPU replica.

The log of a GPU replica shows `GPU capable: true (CUDA available)`, and the `MlModel` node adds `executionProvider` (`cuda` or `cpu`) to its output. If CUDA fails for good at runtime (a driver error, a GPU lost after a suspend), the models of that replica switch to CPU and the replica stops announcing itself as a GPU replica; restart `pipelines` once the driver is healthy to get the GPU back.

### Memory

A GPU node does not need large resources for pipelines: the inference runs on the GPU. For example, a YOLO11n model on CUDA runs with

    osi4iot service resources pipelines=0.50CPU-1000Mb

A model on CUDA loads cuDNN and cuBLAS into the container's memory when it warms up, so bigger models need more. A pipelines task that exits with code 137 and `OOMKilled=true` needs a higher memory limit.

## LLM providers and models

The **account** has the LLM providers and pays them; its administrator (or that of the platform) adds them in **Account admin → Providers**, several if needed, and says in the form of each organization (**Account admin → Organizations**) what it may use. Each provider has a **name** and:

-	**Provider type**: the API pipelines talks to. *OpenAI-compatible* covers OpenAI, [OpenRouter](https://openrouter.ai), Groq, vLLM, LM Studio and similar; the others are *Anthropic*, *Google Gemini*, *Ollama*, *Azure OpenAI*, *DeepSeek* and *AWS Bedrock*.
-	**Provider URL** and **API key**. The default URL is OpenAI's, `https://api.openai.com/v1`. With OpenRouter (type *OpenAI-compatible*, URL `https://eu.openrouter.ai/api/v1`, its EU endpoint, which processes the requests in the European Union) one key gives access to the models of OpenAI, Anthropic, Google, Meta, Mistral, DeepSeek and others. With *AWS Bedrock* the URL is `https://bedrock-runtime.<region>.amazonaws.com` (it gives the region; `us-east-1` by default) and the key a Bedrock API key; the agents use its Converse API, so any model of its catalogue (Anthropic, Amazon Nova, Meta, Mistral…), and its list has the text models invoked on demand and the inference profiles (`eu.anthropic.claude-…`: Bedrock invokes the newer models only through these). Nodes that call an OpenAI-compatible API themselves (*Translator*, the translation of a bilingual chat) do not work with it; the images attached to the chat are read through its Converse API, by the node's image model or, without one, by the agent's own model. The agents write each request as its model takes it, from a profile per provider and model (`images/pipelines/llmagent/model_profiles.go`), without retries: OpenAI's classic chat models (gpt-4, gpt-4o, gpt-4.1, gpt-3.5) and the OpenAI-compatible APIs get the node's `temperature` and `top_p`; any other model of OpenAI's API goes through `/v1/responses` (where every current model takes function tools) without them; in Bedrock only the models listed (Claude 3, Nova, Llama, Mistral) get them. A model left out uses its own temperature: to send the node's, add it to that file.

The key is kept encrypted (AES-256-GCM, bound to its account and provider) and never reaches the browser, which only sees its last 4 characters. To change the type or the URL of a provider its key is written again: the one saved is only sent to the address it was given for.

In the form of an organization:

-	**Enable LLM**, and the **models** it may use, ticked in the lists its providers give (with context size and price on OpenRouter) or added by their id (Azure gives no list). **Without any model ticked the organization has none.** For the voice of OpenAI (the *Transcriptor* node, *Text2Speech* in `openai` mode, the voice of the chat) it needs `gpt-4o-mini-transcribe` and `tts-1`.
-	**Monthly token limit** (0: none) and the percentage that warns: see [Monthly token limits](#monthly-token-limits).
-	**Data providers**: which keys of the account its pipelines may use (AEMET, Open-Meteo for commercial use, Météo-France, Copernicus CDS), set in **Account admin → Providers** too. The free service of Open-Meteo needs none.

The administrator of the organization sees all this, without the keys, in **Organization admin → Models and data**, and decides which groups use LLM and their limits. admin_api refuses to save a pipeline whose `AiAgent` or `Translator` nodes have a model that was not granted, and pipelines does not make a node with one; when what was granted changes, it makes again the running pipelines with AI nodes.

With OpenAI, the agents send each request a `safety_identifier` (a hash of the platform user, not their name), as OpenAI asks so that its safety checks on the more capable models limit the user they flag rather than the whole organization; when those checks block a request ("Your request was flagged by our safety system"), the chat says what it means and what to try.

The `AiAgent` and `Translator` nodes choose their model among those of the organization (`GET /group_llm_models/:groupId`). On OpenRouter the provider's list has only the models that support tool calling, which the agents need for their MCP tools.

A node stores the model id the provider knows (`anthropic/claude-sonnet-4.5` on OpenRouter, `gpt-4o` on OpenAI, `llama3.1:8b` on Ollama) and pipelines finds the provider that has it among those granted; if there are several, the oldest one of the account. Nodes made before, with `openai:<model>`, keep working, also on Groq and OpenRouter (as `openai/<model>`). A node with no model uses the platform default if the organization has it, or its first model (the *Translator* and the bilingual chat, `gpt-4o-mini` or the first one with an OpenAI-compatible API).

## Knowledge bases (RAG)

A group can have a knowledge base: documents its administrators upload (manuals, procedures, specifications, reports) that its digital twins' AI agents read and search.

-	**Off by default.** The administrator of the account enables it for an organization (**Enable knowledge base (RAG)** when creating or editing it), and then the organization administrator for each group (**Knowledge base (RAG)**). Only a group with both enabled has one: its documents are indexed and searched, and new ones can be uploaded. Disabling it removes the group's index (the documents stay in the bucket and are indexed again when it is enabled again), and its agents lose the `documents` server.
-	Formats: text (`.txt`, `.md`, `.csv`, `.json`…), PDF with a text layer, and Word `.docx` (not the old `.doc`; a scanned PDF needs OCR first). Up to 100 MB per file.
-	Group administrators manage them in **Platform assistant → Group admin → Knowledge**. There they choose the group, upload documents (several at once) and download or delete them. Each document has a **title**: what it is about, which a file name often does not say. It is optional (without one the file name is shown), is given when uploading (the files chosen are listed with a title box each before they are sent) and can be changed by clicking it in its card. The status in the card follows the indexing: *Pending*, *Indexing…*, *Ready* (with the number of chunks: the passages indexed for search) or *Error*, with the reason below, for example a scanned PDF without a text layer. *Unknown* means admin_api could not read the status (see its log).
-	**Each digital twin chooses its documents**: in **Create / Edit digital twin → Knowledge base documents**, a list of the group's documents by title, with a filter when there are many. Its agents can list, read and search those and no others; with none chosen (the default) they have no `documents` server at all. Deleting a document removes it from the digital twins that had it.
-	The files are stored in the bucket under `org_data/org_<org>/group_<group>/knowledge/` (admin API: `group_knowledge_upload_file` with an optional `?title=`, `_file_list` (with the titles), `_file_title` (PATCH, to change a title), `_download_file`, `_delete_file`, `_enabled`). admin_api keeps the titles in `platform.knowledge_document` and each digital twin's documents in `platform.digital_twin_knowledge_document`, and grants `pipelines_rag` read access to both.
-	When a file is uploaded, `pipelines` extracts its text, cuts it into passages and computes their embeddings with `multilingual-e5-small` (ONNX, multilingual, on CPU), and stores them in the `rag` schema of `patroni_admin`, with `pgvector` and `pg_textsearch`.
-	Embeddings run on the GPU for the groups whose organization and group have GPU usage enabled: their documents are indexed by a GPU replica (on CUDA, with the float32 model the GPU image includes), and their questions are embedded there too, with the same model. The other groups, and any replica without a usable GPU, use the CPU and the int8 quantized model. If CUDA fails, the CPU takes over.
-	Memory: when a group with the knowledge base enabled exists, each `pipelines` replica loads the embedding model at startup, in the background, and keeps it loaded (about 430 MB; on CUDA, its GPU memory too), so a search never waits for it. It takes more for a moment: about 900 MB in all while it indexes a long document on CPU, and 1.35 GB while the model is loaded on CUDA (there it is the float32 one, 470 MB). The default memory of `pipelines` holds it (1500 MB, 2500 MB with a GPU); with 500 MB the container is killed as soon as a group enables its knowledge base, and starts again without end: `osi4iot service resources pipelines=0.25CPU-2500Mb`. Replicas of a platform with no knowledge base enabled do not load it. Its ONNX Runtime session has no CPU memory arena, so the peak of indexing a document (the attention tensors of 16 chunks of up to 512 tokens) is given back afterwards instead of being kept for the life of the container; the chunks are batched by length, which also makes indexing about a third faster.
-	The agents' `doc_info` MCP server lists the digital twin's documents with their title, file name, size and date (`list-documents`) and reads them whole (`read-document`, by file name or by title; PDF and Word are read as text). It asks `pipelines` which documents those are on every call, with a token valid for that digital twin only, so a change counts at once.
-	Its `search-knowledge` tool runs a hybrid search over those documents: by meaning (pgvector, HNSW) and by exact terms such as codes and references (BM25 with [pg_textsearch](https://github.com/timescale/pg_textsearch), `simple` text configuration, so any language), fused with Reciprocal Rank Fusion. Each passage comes with its document's title and file name and its page or section.
-	The knowledge bases require Patroni (`Use Patroni = yes`). `post_init.sh` creates the `pipelines_rag` role, the `rag` schema and the `vector` and `pg_textsearch` extensions when the Patroni cluster is bootstrapped (`osi4iot init`); `pipelines` creates its tables, admin_api its own. Platforms created before this version have to be recreated, or that SQL run by hand.
-	BM25 comes from `pg_textsearch` (PostgreSQL license), not from `pg_search` (ParadeDB): the community edition of `pg_search` does not let the Patroni replicas replay its indexes' WAL, and stops them (`replicas are not supported on community`). `pg_textsearch`'s index is WAL-logged like PostgreSQL's own, so the replicas replay it and keep it after a failover. The image no longer has `pg_search`; a platform that had created its extension has to be recreated.

### Asset graph

The assets of a group form a graph (`docs/grafo_assets.md`; tables `platform.asset_graph_node` and `asset_graph_edge`, created by admin_api on start): **folders**, **assets**, **devices**, **topics** and **sensors** joined by *contains* edges (a tree), and *measures* edges from the sensors to the assets they measure. Stage G1 has folders and assets: every asset is a node (the existing ones are added on start), and a **root asset** may hold **subassets** (one level), directly or in folders that only classify them (North zone / Electric). A root asset has the digital twin and its pipeline; a subasset has none (admin_api refuses a digital twin for it) and is in the same group as its parent. A control room is always a root asset, without folders or subassets. The Geolocation page and the group's *Assets* layer of the Map panel show only the root assets.

Stage G2a adds the **devices, topics and sensors**, made by admin_api from what each asset has (on start, and when the graph is read or an asset or sensor is created): a device (`platform.device`) for each asset with device topics (`dev2pdb`, `dev2pdb_wt`, `dev2pdb_ma`, `dev2dtm`, `dev2sim`, `dtm2dev`), named "<asset> · device", with those topics under it; the other topics (those of its digital twin) under the asset; each sensor under its topic, with a *measures* edge to the asset it measures (stored sensor → asset, one asset per sensor; the API gives it asset → sensor). They go with their asset: they are not moved in the graph, and when the asset is deleted its device and their nodes go. The Asset graph page shows them with their uids, types and references, and the agent's `asset_graph` finds them by their uids.

Stage G2b makes the **device an identity**. An administrator of the group gives a device a password (*Give a password* / *New password*; it is shown once, and a new one stops the earlier one), and the device then connects by NATS or MQTT as `dev_<deviceUid>`: `auth_callout` checks its password and that it is not disabled, and lets it publish only to the device topics under it (`dev2pdb`, `dev2pdb_wt`, `dev2pdb_ma`, `dev2dtm`, `dev2sim`) and subscribe only to its `dtm2dev` ones, as far as the NATS access control of the organization, the group and each topic allow; nothing else of the group. The made devices have no password until it is given. The administrators also add devices under an asset (*New device*), rename, disable and enable them, delete one without topics, and drag a device topic onto another device of its asset (a gateway and a tablet in the same taxi); a topic of the digital twin stays under its asset. The permissions are computed when the device connects: one disabled, or with a new password, keeps a connection it has until it reconnects. Users go on publishing with their own credentials as before.

The sensors have no dashboards (stage G2c): their data are seen in the digital twin (its panels, the History and Chart panels).

Stage G2d puts the graph to work. The **Health** panel of a group's control room counts the devices of the asset graph under each asset (a device is alive when one of the topics it sends by stored a message within the hour; the disabled ones are not counted; its tooltip says when each one last sent). An administrator chooses the asset a sensor **measures** among those of its tree (its root asset and the root's subassets: a sensor of the fleet's root that measures a taxi), in the sensor's details of the Asset graph page (`PUT /asset_graph/:groupId/measures/:sensorNodeUid`). The agents: `asset_graph__impact` says what depends on a node (the topics and sensors left without data if a device or topic stops and the assets they measure; everything below an asset or folder); the nodes and the assets of the data tools are also found by their path (`North/Electric/Taxi 0123`, the last levels being enough); `list-sensors` and `list-asset-states` take `under` (a folder or an asset, its subassets too); and `sensor_history__folder-statistics` gives a field over all the sensors below a folder (each one and all together: the average of the values and of the sensors, the extremes and whose they were; at most 100 sensors).

**The file of an asset**. A root asset, with everything it has, goes in a single **.zip**, to make it again in another group, organization or platform. *Download (.zip)*, in the details of a root asset in Group admin → *Assets management* (editors and administrators of the group), writes it: the asset (its icon, marker, nature and mobility), its devices, topics and sensors, its folders and subassets (with theirs), the icons of all of them, and its digital twin (the configuration and pictures of its viewer, the 3D models, FEM models, FEM results and canvases of its slides, its simulator format, its pipeline and the settings of its form). *New asset* → *Asset settings* → **From file** makes an asset with it, at the top of the group or in a folder: the form is filled with what the file has (name, icon, nature, geolocation type and size, which can be changed; its position is given as for any asset) and says what it brings. The file is checked whole before anything is made; then the asset is made with its topics, sensors, devices, folders and subassets, the files of its digital twin go up one by one (a message says how far they go, and the page must stay open), and its pipeline starts when all are there (if it has AI agents and the organization has no LLM, a message says so and the twin keeps the default pipeline). If the upload is cut off the message says so: the asset is deleted and its file loaded again. A new platform gives new identifiers and passwords to everything. **Not in the file**: the measurements and the data its pipeline stored in S3, the knowledge documents, the Telegram chat, the passwords of the devices, and the ML models of the group that its pipeline names (they are loaded in the other group and chosen again in its nodes).

Inside, `asset.json` (format `osi4iot-asset`) has the asset, its structure, the settings of its twin and the list of its files, and `twin/<path>` each of these. It can be written by hand or by a program: instead of the files of the twin, the .zip may bring a `viewer_data.zip` (*Viewer data* → *Download*, or the one of an example), which the browser turns into the digital twin. The file of each example is in its folder, `digital_twin_examples/<example>/asset_<example>.zip` (`build_assets.py` writes them). There are **no templates** of assets nor of sensors: an asset that is used as a model is downloaded and loaded again (`docs/grafo_assets.md` §26).

Stage G4a starts making the Assets management page (then *Asset graph*) the place where everything of a group is made and changed (`docs/grafo_assets.md` §22): it takes the whole width of the page; the forms (a new folder or device, a rename, a change to confirm) open in its side panel; the **…** button of a row and the right button show what can be made in that node by the rules of the graph (a folder and a root asset at the top or in a group folder; a folder, a subasset, a device and a topic in a root asset; a topic in a device; a sensor in a topic) and what can be done with it; Ctrl and Shift choose several nodes, to drag them together or delete them; **Shift + click on the arrow** of a node opens or closes it with everything below it, in the tree and in the graph (also *Expand all below* and *Collapse all below* in its menu, the only entries of who is not an administrator; *Expand all* / *Collapse all* are for all the nodes shown); deleting says first what each node takes with it (the contents of a folder go up; a device with topics is not deleted). Stage G4b makes and changes **assets and subassets** there: *New asset* and *New subasset* open a form in the panel (its icon, name, nature, geolocation type, position and icon size, or the file it comes from; its topics and sensors are those of its file, and the others are added in the graph), sent with `parentNodeUid` (`POST /asset/:groupId`: a folder or an asset of the group, checked with the rules of the graph before anything is made; a subasset takes the nature of its root and, without a position, its place). **Every root asset has a digital twin**: that of its file or a default one (the default pipeline, which stores its measurements and those of its subassets: a *Listen* node with *all dev2pdb* and another with *all dev2pdb of the subassets*, an empty viewer and no Grafana dashboard), made with the asset, deleted with it (with its files), deleted when the asset is dragged under another one (by itself when it was never touched; else the panel asks first: `dropTwins` of `move`) and made when a subasset goes to the top or its root asset is deleted; on start, and every 5 minutes for the assets older than 10, admin_api makes the twin of each root asset without one. The details of an asset open its twin in the viewer and show its settings. Since stage G4d the group's menu no longer has the pages *Assets*, *Sensors*, *Topics*, *Measurements*, *Digital twins* and *Dashboards*: all that is in Assets management (their code was deleted after testing it). Stage G4c makes **topics and sensors** there: a topic in a device (device types: `dev2pdb`, `dev2pdb_wt`, `dev2pdb_ma`, `dev2dtm`, `dev2sim`, `dtm2dev`) or in an asset (digital twin types: `dtm2pdb`, `dtm2sim`, `sim2dtm`, `sim2llm`, `llm2sim`, `test`) with `POST /asset_graph/:groupId/topic`; admin_api gives it the next free reference of its type in the asset (`dev2pdb_3`), which its type and reference keep (`PATCH …/topic/:nodeUid` changes its name, NATS access and message schema; `DELETE` takes its sensors; *Change hash…* in its form gives it a new hash, and its devices must then publish on it). A sensor is made in a topic, with the next free `sensor_n` of the asset and its measurements, written in the form. The **measurements** of a sensor (the old Measurements page) open in the panel from its details. Topics of no asset nor twin (made in the old Topics page) hang from the group's control room.

Stage G1b adds the **nature** of an asset (`platform.asset.nature`, §18 of the design): **physical** (a thing in a place, as until now) or **conceptual** (the frame of a content, such as a topic of a university course). A conceptual asset has no position (`geolocation` empty; the API gives 0, 0), is not on the Geolocation page nor in any Map layer, keeps no route, and admin_api refuses geolocation sensors on it (the others are allowed: the phone's Mobile motion in a class); it may have folders, subassets and a digital twin as any asset. A subasset is of the nature of its root. The nature is chosen in Create asset and changed in Edit asset (an Editor; only on a root asset, its subassets with it): to conceptual only without geolocation sensors nor the route on, and the position is cleared; to physical with a position (the centre of the group's space when none is given), where its subassets start. **Folders of the group** sit at the top, above the root assets, and classify them (the course and its blocks, the zones of a company); an asset inside them is still a root asset with its own digital twin, a control room may be in them too, and a folder of the group that holds root assets stays when the asset that held it is deleted. The conceptual assets are found in the **Contents** view beside the map of the home page (hidden when there are none): each group, its folders and its conceptual root assets, each with a button that opens its digital twin, and their subassets, with a search; the switcher (Ctrl K) finds them too. The counters of the organization overview count the conceptual assets apart (availability, MTBF, MTTR and the time without data are of the physical ones), and the group control room does not mark them as without data. The class examples (`digital_twin_examples/class_*`) are conceptual assets in a course folder.

- **Group admin → Assets management** (before, *Asset graph*): the graph of the group (and a tree view), searched by name and filtered by kind and by nature (physical, conceptual; the conceptual assets with a book), with the details of the node chosen (of a topic, buttons that copy its whole name: *MQTT topic* and *NATS subject*). Its administrators create, rename, reorder and delete folders (empty, or lifting what they hold to the folder above; *New group folder* at the top) and drag an asset onto another to make it its subasset, onto a folder to put it there, or to the top to make it a root asset (a folder, to make it a folder of the group); its editors set the colour of a node; the viewers look. admin_api keeps the rules (`components/assetGraph/graphRules.ts`) and refuses with the reason what they do not allow, under a lock per group; each change is announced on `assetgraph.Group_<uid>` (NATS: every member of the group may subscribe; the open pages read the graph again) and as an admin message `assetGraph` to pipelines. Routes: `GET /asset_graph/:groupId` (`?rootAssetId=`), `/search?q=`, `/subassets/:assetId`, `/routes/:assetId?hours=` (a Viewer); `PATCH /node/:nodeUid/props` (an Editor); `POST /folder` (`parentNodeUid` null: a folder of the group), `PATCH /node/:nodeUid`, `POST /move`, `DELETE /node/:nodeUid` (an Admin). The search and the kinds apply to the tree and to the graph view: a kind left out goes, and what it held is shown under the nearest node above that stays. A selector shows one root asset or folder of the group alone, or all of them. The topics of each digital twin (`sim2dtm`, `dtm2sim`, `dtm2pdb`…, not those of a device) are inside a **Digital twin topics** node (it is only drawn: in the database they are under their asset). All the nodes start closed, so only the root assets and the folders of the group are seen: any node that holds others is opened and closed in the tree (also with a double click) and in the graph view, where a closed one says how many it holds; *Expand all* and *Collapse all* do it with all of them, and a search, a node just made or a root shown alone open what is needed. Each kind has its icon (an asset or a sensor its own) and its colour (a node may have its own), and the graph view a legend; it draws what a sensor measures only when it is another asset than its own (**Measures another asset** in its details).
- **Places in the graph.** Between each physical root asset and the folder it is in (or the top) both pages draw where it is: **site → floor → space** (a land has no floor), only those with some asset and in each folder those of its own assets, so a building may be in several folders; an asset in a corridor is under its floor, and those in no site under *Outside the sites*. They are only drawn (`assetGraphPlaces.ts`): nothing is made in them nor dropped on them, and the place of an asset is changed in its form. A place dragged onto a folder of the group (or to the top) moves there all the root assets seen in it. Searching a place or a folder shows it in every folder with the assets it holds; *Places* takes them out of Assets management.
- **Home → Assets graph**: to find an asset and open its digital twin. The assets of all the groups of the user as a graph or a tree, with a search: the groups (when there are several), the folders with assets, the places, the assets and their subassets, without devices, topics nor sensors. All the nodes are open at first (those that the user closes stay closed until the page is loaded again); a graph too large to be read whole starts at its first nodes. A click on an asset opens its Viewer (on a subasset, that of its root asset), and closing it goes back to the graph as it was; on anything else, it opens or closes it. Each asset has the colour of its state, and what holds it that of the worst one when it is not OK, so an alarm is seen in a closed node. It is only to look.
- **A change is seen in every layer.** What is changed in Group, Organization, Account or Platform admin is read again by the others, Home included (the group, the site, the asset and the digital twin chosen there take their new data, or are chosen no longer if they were deleted), and by the other tabs of the browser (`frontend/app/src/state/platformChanges.ts`). What another user changes is seen on opening a page, if what it had was read more than 30 s before.
- **Colours of the icons.** The icon of an asset or a sensor may have **several colours**. One of a single colour (none, black, white or a grey) is a shape that each page paints: with the state of the asset in *Geolocation*, with the colour of its folder on a Map panel. One with colours of its own keeps them, on a light background, and that colour goes around it: a ring with the state on the plan of a floor (and another one, blue, in the asset chosen), the pin with the state in the marker of a dynamic asset, a ring with the colour of the folder on a Map panel. A marker uploaded as a file is drawn as it is, with `#2a81cb` changed by the colour of the state.
- **Icon, geolocation type and measurements.** In the forms of the Assets management page an asset or a sensor has its own **icon**, from the icon library: the Material Design icons (Apache 2.0), those of the platform (Truck, Temperature…) and those the organization has brought as SVG files (at most 200 KB, of one colour or of several), all in the same grid. The marker of an asset on the map is made from its icon, and its **geolocation type** says how it is placed: *Fixed in site* (in a floor or a space of its group), *Fixed outside site* (it does not move but it is in no site, such as a wind turbine in the sea: its latitude and longitude are written) or *Dynamic (it moves)*: its position comes from a sensor that measures its `longitude` and `latitude`, and the one written in its form is where it starts, which may be out of the places of the group. A sensor has its own **measurements**, written or from a JSON file; its **Source** says if its data come from its device or are the position of the asset, a photo or video camera or, in the topics for it, a sensor of a mobile phone (page *Mobile sensors*), and proposes its icon and measurements. The position of an asset fixed in a site is chosen with **Geolocate asset**, which opens a large map over the tree or the graph: the asset is dragged, or put with a click, among the assets already there (in grey), and nothing changes until *Accept*. admin_api accepts in an SVG only what draws: no scripts, events, links, animations or anything from outside (`admin_api/src/utils/svgIcon.ts`).
- **Cards**. The pages of the platform assistant (organizations, groups, users, members, ML models, S3 storage, knowledge, skills and the memberships of the user) show each item as a card with its basic data: what it has enabled, not what it has not. The rest is in its form (*Edit*) or folded in *Details*, with its identifiers and a button to copy them; so are the actions seldom used (*Remove all users*, *Remove all members*, *Change hash*). A search, an order and filters (organization, group, role…) are above. Refresh tokens, Measurements, Alarm history and Approval history are tables.
- **Sites, floors and spaces** (`docs/lugares_y_espacios.md`; stages L1 to L6). A **site** is a building or a **land** (with a single floor, the ground). The **spaces** are the features of the GeoJSON of a floor after its outline, each one with a name (its property `name`, or "Space n") and an id of its own: a file uploaded again in another order keeps each space, its groups and its assets, and one without a space that is in use is refused. The GeoJSON of a building may have **the whole site**, each feature with the properties `kind` (`building`, `land`, `floor`, `space`), `floor` (the floor number) and `name`; the floors it does not have are left as they are (`GET /building_geojson/:buildingId` gives it back). An organization has one or several sites, one of them the main one; a group, all those of its organization or only some sites, floors or spaces; an asset is in a floor and, if there is one there, in a space of its group: the one its position is in, or the one asked. On an existing platform each group keeps the space it had. They are in **Account admin → Sites**, for the administrators of the account: the plan of each floor with the names of its spaces, which are changed there; a new file says what it changes before it is uploaded, and what is in use is removed only when it is confirmed; a site is downloaded in one file. The sites of an organization are chosen in its form. The places of a group, in **Organization admin → Groups** (*Places*): all those of the organization, also the ones added later, or only the sites, floors and spaces marked in a tree, at the right of the plan, or on the plan; if some asset would be left out, it is said and confirmed, and the asset keeps its position. The map of *Geolocate asset*, in the form of an asset of the asset graph, asks its site, floor and space among those of its group (what has only one option is not asked) and shows it on the plan with the other assets of the floor: a space chosen takes the asset to its middle, and the asset dragged to another space changes the space. **Geolocation** shows the sites, floors and spaces of the groups of the user: a marker in each site, the site, floor and group chosen in the panel of the map, and the floor with the names of its spaces, each one with the color of the worst state of its assets; the group is a filter (its spaces stand out and only its assets are seen). An asset without a floor is seen in all those of its site, and one that moves, where it is. A click on the icon of an asset opens the Viewer page of its digital twin (its pipeline, when it has nothing to show there yet); closed, the map is where it was.
- **A fleet on the Map panel**: an Assets layer of scope *The subassets of the digital twin's asset (live)* draws each subasset where its last position says (the one kept in its state, then live from the topics of its geolocation sensors; at its base, its own fixed position, while it has none) with its icon in the colour of its folder, on a white circle (a legend with toggles), dimmed after 10 minutes without news, with a ring at its base when it is away, and the trail of its route of the last 1, 6, 24 hours or 7 days.
- **The route** is switched on in the root asset for the whole fleet (Edit asset → State history → *Keep the route of this asset and of its subassets*, an Editor; `history_geolocation` of `iot_data.assetState`): pipelines then adds a row to `asset_state_history` (cause `geolocation`) for each position that moved at least 2 m, in the same transaction that writes it; the Map panel draws at most 1000 points of each subasset.
- **Pipelines**: the Listen node's option *Geolocation of subassets* subscribes to the geolocation sensors of every subasset of the twin's asset (and follows the graph as it changes), adding to each message its `assetUid`, `assetDescription` and `path`; the Asset state node's action *Update geolocation of subassets* writes the position into the state of the subasset named by the message (each at most every throttle).
- **AI agents**: the MCP server `asset_graph` (in the AI Agent node, with the built-in skill `asset-graph`; through pipelines' agent data endpoint, which asks admin_api) gives `graph-overview`, `list-nodes` (by kind, under a node, in a place, by name), `list-places` (what is in each site, floor and space: "what is in room 2.14?") and `get-node` (with the place of an asset), and a summary of the graph of some 1500 characters is added to the agent's system prompt; `list-sensors` and `list-asset-states` show the path of each asset. They say the nature of each asset and the folders of the group; `geo_data` refuses a conceptual asset as a point, and the Asset state node's geolocation actions refuse a conceptual asset with the reason.

## Accounts

A platform serves several customers, each one an **account** with its users, sites and organizations (`docs/arquitectura_cuentas.md`). Nothing of an account is seen from another: neither its data nor the names of its organizations, groups or sites, which two accounts may repeat.

    Account ─┬─ Sites ── Floors ── Spaces
             └─ Organizations ── Groups ── Assets, digital twins, sensors, topics…

- **The main account** (*Main Account*) is the platform's own. It has only the main organization with its default group, where the asset *System monitoring* is, and it admits no sites, organizations or groups besides them.
- **The administrator of the platform** creates, changes and deletes the accounts (**Platform admin → Accounts**), names their administrators (**Account admin → Account users**), and administers all of them. The GPU and the limits of FEM calculation of an organization are only given by it.
- **The administrators of an account** make its **sites, floors and spaces**, its organizations, with their administrators, and add users to it. They are Admin of every group of the account.
- **A site is of a single account**, whose organizations share it. An organization may have none: its assets are conceptual or only have a position, and its groups are made without the *Mobile* asset, which is physical. Its sites can be given to it, or taken away, later (**Account admin → Organizations**); the groups it already had do not get that asset by themselves then: it can be brought with the file of the one of another group.
- **The base maps are of each account** (**Account admin → Maps**, for its administrators): the vector tiles of OpenStreetMap that the Map panels of its groups draw, so the maps need no other server. A new one has a name, an area (around a site of the account with a margin, or a box: west, south, east, north) and a last zoom (up to 15). admin_api leaves what is asked for in the bucket, and a replica of `pipelines` cuts it out of the newest daily build of [Protomaps](https://protomaps.com) (the whole planet, read by HTTP ranges: only the tiles of the box are downloaded, so `pipelines` needs to reach `build.protomaps.com`), one map at a time; the page says how it goes and, if it fails, why, and a map can be updated (the former one is shown until the new one is stored) or deleted. They are PMTiles archives in `org_data/maps/account_<id>/<name>.pmtiles`, with `<name>.json` describing each one (and `<name>.job` while it is not made): part of `org_data`, and so of the snapshots. Each account has its own, also when another one has the same area, and they are deleted with it. A site of a few km takes a few MB to tens of MB up to zoom 15; a region hundreds; a country like Spain 1–2 GB; at most 5 million tiles and 5 GB a map, and 20 maps an account. Data © OpenStreetMap contributors (ODbL). API: `GET` and `POST /account/:accountId/base_maps`, `DELETE /account/:accountId/base_map/:name`.
- **The organization of the session.** After signing in, each user chooses an account and one of its organizations (the last one is offered again; with a single one, nothing is asked). **Home** and **Group admin** load and show only that organization; the button *Account · Organization* of the top bar (in the menu, on a phone) changes it. The administrators of an account, or of the platform, thus do not download the data of all of them. *Alarms*, *Approvals*, the counters of the first page and the sensors of the phone are still of every organization of the user, and the levels Organization, Account and Platform admin do not change. In admin_api it is the parameter `?orgId=` of the lists `*/user_managed` (without it, all those of the user; an organization that is not of the user gives nothing) and `GET /auth/session_organizations`.
- **The group shown in Home.** *Home → Select group* limits the map, the contents, the assets graph and the search to one group, or shows all those of the organization. On the map, a small box that folds goes from the **site** to the **floor**, the **space** and the **asset**; with a single site it opens there, and on a phone it starts folded.
- **A user may be of several accounts**, with a role in each. When the email of a new user is already in the platform, the account gets that user as it is: only the user, or the administrator of the platform, changes its data and password.

The data of every account have its id (`account_id`), also the time series.

The ids of the platform's data are uuids (v7, made by PostgreSQL 18), which are not repeated between platforms, and the API takes and gives them as text. The names used in NATS and in the bucket (`Group_<uid>`, `Topic_<uid>`, `Asset_<uid>`…) have a uid of their own, 32 hexadecimal digits at random.

## Permissions

Who may do what in a group follows one principle: **the Admin decides which resources the group has** (who is in it, which expensive services are enabled), **the Editor works with what there is** (it changes everything that is built and uses the services the Admin enabled, but enlarges nothing) and **the Viewer looks**.

Besides the roles, the organizations, groups and topics have a **NATS access control** (*Subscribe & Publish*, *Subscribe*, *Publish* or *None*), which limits what NATS and MQTT clients may do in them.

### Roles

Each member of a group has a role in it (`roleInGroup`):

| Role | Who |
|---|---|
| **Admin** | The administrators of the group. The administrators of its organization, those of its account and those of the platform are Admin of every group. |
| **Editor** | Members with the Editor role. |
| **Viewer** | Members with the Viewer role. |

| | Viewer | Editor | Admin |
|---|:-:|:-:|:-:|
| **Look** | | | |
| Open the digital twins in the viewer: 3D model, panels (Time series chart, Data chart, Text, Picture, Alarms, Approvals, Asset state…), histories, measurements | ✓ | ✓ | ✓ |
| The FEM Models tab of a digital twin: the mesh, the loads and all the data of its models | ✓ | ✓ | ✓ |
| The chat of the assistant, with attachments when the group allows them | ✓ | ✓ | ✓ |
| Move the simulators, each one seeing its own result (only what the View tabs of the pipeline answer) | ✓ | ✓ | ✓ |
| Launch the actions of the pipeline whose *Who* is Viewer (a button of a simulator or of a text) | ✓ | ✓ | ✓ |
| Read the group's lists: assets, sensors, topics, digital twins, skills, ML models, knowledge base documents | ✓ | ✓ | ✓ |
| The pipeline logs: live in the pipeline view, and those of the last 7 days in the control room's Pipeline logs panel (they tell how the pipelines work inside, the nodes' errors and what the AI agents answered) | – | ✓ | ✓ |
| **Operate** | | | |
| Move the simulators for everyone, and those that reach the Operate tabs: what calculates, stores or launches | – | ✓ | ✓ |
| Launch the actions of the pipeline whose *Who* is Editor, the usual (those of Admin, only an Admin) | – | ✓ | ✓ |
| Acknowledge, shelve and reset alarms; approve or reject the requests of the Approval nodes (viewer and Telegram) | – | ✓ | ✓ |
| Import, edit, calculate, duplicate, rename, download and delete the FEM models of a digital twin | – | ✓ | ✓ |
| Send data from the phone (mobile sensors: geolocation, motion, photo, video, audio) | – | ✓ | ✓ |
| Turn on the state history of an asset (Edit asset → State history), and the route of a fleet in its root asset | – | ✓ | ✓ |
| The colour of a node of the asset graph | – | ✓ | ✓ |
| The nature of an asset (physical or conceptual), when it is created and afterwards | – | ✓ | ✓ |
| Create or delete the control room of a group, or the overview of the organization (in its default group) | – | – | ✓ |
| See the indicators of the organization overview (only the administrators of the organization, of its account and of the platform, whatever their role in the default group) | – | – | – |
| **Edit what is built** | | | |
| The layout of the viewer for the whole group (a Viewer changes it only for itself) and its images | – | ✓ | ✓ |
| The nodes of the pipeline, with their settings, scripts and keys (admin_api gives a Viewer only the names of the tabs and of the alarm, approval and simulator nodes, which its pages need) | – | ✓ | ✓ |
| Pipelines: edit, deploy, stop, with the nodes of the services the Admin enabled | – | ✓ | ✓ |
| Create and edit sensors, topics (also the `dtm2pdb_n` topics of computed sensors), assets and digital twins; their files (3D models, FEM results); the group's skills | – | ✓ | ✓ |
| Delete them, when they hold no expensive resources (see below) | – | ✓ | ✓ |
| Edit and delete stored measurements | – | ✓ | ✓ |
| **Assign resources** | | | |
| The members of the group, their roles, and the roles that the group makes | – | – | ✓ |
| The folders of the asset graph (those of the group at the top too), and which assets are subassets of which (Group admin → Assets management) | – | – | ✓ |
| The devices of the asset graph: new, renamed, disabled, deleted, their passwords, and which device has each device topic | – | – | ✓ |
| The asset a sensor measures (Group admin → Assets management) | – | – | ✓ |
| Upload and delete knowledge base documents (RAG); choose the documents of a digital twin | – | – | ✓ |
| Upload and delete ML models; run a pipeline on GPU (`pipelineRequiresGpu`) | – | – | ✓ |
| S3 storage of the assets (archive folders) | – | – | ✓ |
| The group's settings (LLM, GPU, knowledge base, chat attachments, Telegram, time zone…) | – | – | ✓ |
| Delete what holds expensive resources | – | – | ✓ |

### Roles of a group

Besides these three, a group may have **roles of its own** (*Group admin → Roles*, for its administrators): *Operator*, *Visitor*, *Analyst*… Each one starts from **Viewer** or from **Editor** and narrows it. One that starts from Viewer says:

| | |
|---|---|
| **Slides** | All of them, or only those with some tags (the tag of a slide is set when the layout is edited; the form lists them by the asset of their digital twin, and one that several have is given in all of them). The others do not reach the browser, nor their 3D models. |
| **Actions** | Those of a Viewer, or only those of a list, also if they are of an Editor. Never those whose *Who* is Admin. They are the **Action** nodes of the pipelines of the group: the form lists them by the asset of their digital twin. A role gives them by their name: one that several digital twins have is given in all of them. |
| **Simulators**, **Chat**, **FEM models** | Whether it has them, in all the digital twins of the group. |

One that starts from **Editor** sees all the slides (it saves the layout, which is written whole) and does the rest of the work of an Editor, with these limits, in all the digital twins of the group:

| | |
|---|---|
| **View tabs**, **Operate tabs** of the pipelines | One level for each class: *Hidden* (it does not know that they are there), *See* (nodes and wires, without the keys of their settings), *Run* (also starts and stops them) or *Edit* (as an Editor). |
| **Actions** | Those of an Editor, or only those of a list. |
| **FEM models** | None, only to see them, or also to change and calculate them. |
| **Simulators**, **Chat** | Whether it has them. |

-	*See* and *Run* show the scripts of the nodes: **a key written inside a script is seen**. Keep the keys in the settings of the nodes.
-	What takes the whole pipeline needs *Edit* in both classes: its YAML file, the file of an asset, and deleting the pipeline, the digital twin or its asset.
-	The logs of the pipelines need *See* in both. The buttons of the *Inject* nodes need *Run* in the Operate tabs, as all those of a digital twin share a topic.

Either kind may be **only for some folders** of the asset graph (*Where* in its form). Each folder above the assets has a level, which what is inside takes unless it has its own; *The rest of the group* is for the folders without one and the assets in none:

| | |
|---|---|
| **Hidden** | As if it did not exist: not in the lists, nor in the data, nor in the live topics, nor for the agent of the chat. A hidden folder with something visible inside only shows its name. |
| **See** | As a Viewer, with what the role has of chat, simulators, actions and FEM models. No pipeline. |
| **Edit** | As an Editor, with the limits of the role. Only in the roles that start from Editor. |

-	An asset goes whole, with its subassets, its digital twin and its measurements. Control rooms are only for who sees the whole group, and folders are made, moved and deleted by an administrator, who is told before a move or a deletion changes what some role sees.
-	What somebody with such a role deploys in a pipeline is **limited to the asset** of that digital twin (a padlock in its tab), until an administrator deploys that tab with some change.
-	The ML models, the documents and skills of the assistant and the base maps are of the whole group, and the **Telegram chat of the group receives the notices of all its assets**. To separate customers, use another group or account.
-	A role copied to another group goes without its folders, and sees nothing there until it is given some. The form warns when a role reaches so many topics that NATS would refuse its connection.

The roles are given in *Group members*, one role to each person in each group, and may be copied to another group that the user administers. A role that somebody has is not deleted, nor changes what it starts from. An administrator sees a digital twin as each role does with **View as…**, in the top bar of the viewer; what it launches or saves meanwhile is launched or saved by the administrator. The agent of the chat follows the role of who asks it.

A change of a role counts at once in admin_api, in a minute in the pipelines, and for the permissions of NATS at once in the viewer and when the page is loaded again in the others.

**Hiding a slide does not protect its data.** The topics and the measurements are authorized by group (and by folder, with a role by folders), not by slide: who sees the digital twin may read them by other means.

The organization administrator sets, besides, the **monthly token limit** of each group, and the administrator of the account that of the organization, with its models and data providers (below).

### Expensive resources

An Editor may delete sensors, topics, assets and digital twins, except those that hold expensive resources; only an Admin may delete these:

-	**A digital twin** that reads knowledge base documents, whose pipeline runs on GPU, or whose pipeline uses paid AI services (`AiAgent`, `AiTool`, `Translator`, `Transcriptor`, `Text2Speech` with OpenAI).
-	**An asset** with archives in S3 (asset S3 folders), or with such a digital twin.

admin_api refuses it with a 403 that says why (`utils/permissions/deletePolicy.ts`). In the same way, an Editor cannot give a digital twin expensive resources: running its pipeline on GPU or choosing its knowledge base documents.

### Deleting stored data

Deleting a sensor, topic, asset or digital twin whose topics have stored measurements needs an explicit confirmation, whoever deletes it: the measurements stay in the IoT database, but nothing names them any more. admin_api answers 409 with how many there are; the forms ask, and delete with `?confirmDataLoss=true` once confirmed.

### Control rooms

A **control room** is a digital twin of a whole group (its assets' state, alarms, approvals, health…), and the **organization overview** one of the whole organization (where its BI panels go). Each has a *virtual asset*, told apart by the asset's `context` (`platform.asset.context`: `asset` for a real one, `group`, `organization`), which is set when it is created and never changes:

- Created on demand by the group's administrators: **Group admin → Groups managed → Create control room**, and **Organization admin → Orgs managed → Create overview** (it goes in the organization's default group). At most one of each per group.
- They are **conceptual** assets: without position, so not on the map nor on Geolocation (those of older versions lose the one they had when admin_api starts). They are in the **Contents** view beside the map, in the switcher (Ctrl K) and in the Assets graph of the home page and in Assets management, with their own icon, which is not changed, and open as any digital twin (no 3D model).
- No device topics nor physical sensors: only topics for computed values (`dtm2pdb_n`), the first one created with it, and computed sensors on them.
- An Editor cannot delete them. (`platform.digital_twin.scope`, from older versions, is always `Asset` and unused.)

The panels of a group's control room show the whole group (any member reads them; `GET /admin_api/control_room/:groupId/:digitalTwinId`). Its automatic layout has them all:

- **Asset state**: a table of every asset of the group, what needs attention first (Alarm, Warning…), with the fields chosen as columns; a row opens the asset's whole state. It reads again at once when pipelines says a state changed (NATS `assetstate.Group_<uid>.*`).
- **Alarms** and **Approvals**: those of all the group's digital twins (shown only: they are acted on in the Alarms and Approvals pages).
- **Health**: each digital twin's pipeline (its status, which pipelines publish every second on `state2sim`), the last data of each asset (within 7 days), how many of its devices sent data within the hour, and its S3 archives.
- **Pipeline logs** (editors and administrators): what the pipelines of the group's digital twins logged in the last 7 days and log now (`dtmlog`), the newest first (at most 300), filtered by digital twin and by level: *warnings, errors and pipeline events* (the default: the events of the pipelines themselves, created, started, stopped, deleted or failed, whatever their level), *errors* or *all*. pipelines writes every `dtmlog` message but the debug ones (a node's output with its payload) as a JSON line of its output (`pipelines/pipelinelog`: `event: "pipeline_log"`, the uids of the group and of the topic, the node or pipeline, without payload or state, texts cut to 4,000 characters, and of a message repeated in a loop, the first 100 of each second and then 1 of every 100); Vector keeps it in `observability.log_entries`, which admin_api reads (`GET /control_room_logs/:groupId/:digitalTwinId?levels=important|all`). The same lines are in the platform's *Log entries* dashboard, with those of every service. A node that gets messages faster than it handles them (ten waiting on a wire into it) has the new ones dropped: the node that sends them logs a warning that names it, with how many were dropped, at most once a minute for each wire.

#### Organization overview

The digital twin of the organization overview opens with the **Organization overview** panel (one per page; it can be added only there): the indicators of every group of the organization, for the last 7 days, 30 days, 90 days or 12 months. Only the organization's administrators and the platform's administrators see them (`GET /organization_overview/:groupId/:digitalTwinId?period=…&unavailable=…`, `components/asset/organizationOverview.ts`); the other members of the default group see a notice.

- **Cards**: availability (target 98 %), active alarms by level, alarms raised and MTTA, approvals pending, the assets with *no data recorded*, the AI tokens of the month against the organization's limit, the pipelines running (and in error) and the S3 archives.
- **Groups**: a row per group, what needs attention first (active alarms of the Alarm level, any active alarm, the lowest availability): availability, MTBF, MTTR, alarms raised, MTTA, active alarms, approvals pending, AI tokens of the month against the group's limit, pipelines and S3 archives, with how many of its assets are measured.
- **Availability** and **alarms raised** by day (7 and 30 days), week (90 days) or month (12 months), the **most repeated alarms** (often thresholds to tune), the **time in each status** of each group, the **AI tokens by model** this month and the **pipeline CPU by digital twin**.

How they are computed:
- **Availability, MTBF, MTTR and time in each status** come from the status changes of `iot_data.asset_state_history`: only the assets with the state history on (Edit asset → State history). The status of an asset at the start of the period is its last change before it; an asset whose state was written in the period without changing its status is in its current status all along. A status is available unless it is one of the panel's *unavailable statuses* (by default `Alarm`; edit the panel to add those of your pipelines, e.g. `Stopped`, `Fault`). Availability = time available / time with a known status, weighted by time across assets. MTBF = time available / entries into an unavailable status; MTTR = mean length of the unavailable spans that ended in the period.
- **No data recorded**: an asset with the history on whose state was not written in the period is inactive; it does not count in the availability and shows apart.
- **Alarms** come from `iot_data.alarm` (raised, and the acknowledgements for the MTTA: from raised to acknowledged); the active alarms and the pending requests, as the Alarms and Approvals panels (the latest event of each in the last 30 days).
- **AI tokens**: input + output tokens of `iot_data.llm_usage` in the current month (UTC), against the monthly limits of the organization and of each group (*AI usage*); whatever the period chosen, as the limits are monthly.
- **Pipelines**: the digital twins with a pipeline. Their status is live: each pipeline says it every second on `state2sim` while it runs, and the panel listens while it is shown (*running*, *error*, or *not running* when it is silent: stopped, deleted or its replica down). Below, the failures of the pipelines themselves (creation, start, stop, no GPU…) and the errors of their nodes in their kept logs (`observability.log_entries`: the period, at most its 7 days).
- **Pipeline CPU**: the replicas of pipelines share their cores among all the digital twins they run, so a pipeline whose nodes work hard, or get many messages, leaves less to the others. pipelines measures the CPU each node takes to handle each message (the CPU of its thread while it works, `pipelines/nodes/cpuUsage.go`: what it computes, its script and what the script calls, such as `go.fem`; not the time it waits for an LLM, an HTTP call or a timer, nor the threads of C libraries such as ONNX Runtime) and, once a minute, each replica writes a line for each digital twin that used some (`event: "pipeline_cpu"`: CPU seconds, the share of the replica's cores, messages and its three heaviest nodes), kept 7 days in `observability.log_entries`. The panel shows the CPU of the period (at most those 7 days) in the Pipelines card and the ten digital twins that used most, with the most of their replica's cores they took in a minute. A digital twin that took more than half of them in a minute is told in its pipeline logs, with the node that used most.
- **S3 archives**: the current folders of the assets of each group (`platform.s3_folder`), their size and when they were last stored.

#### System metrics

The digital twin of the asset **System monitoring** (in the platform's group) shows the platform's metrics in its Viewer. It is a **conceptual** asset, without position. It opens with a slide for each view of the **System metrics** panel, which only that twin can add (Add panel → System metrics, with its view):
- **Overview**: swarm nodes active and total, containers running and total, swarm volumes.
- **Hosts**: the platform nodes, a table of each node's CPU and memory, and charts of CPU, memory and network received and transmitted per node.
- **Containers**: the containers running, a table per service, node and replica (state, CPU, memory, network), and charts of each; filters by service, node and replica.
- **Volumes**: a table of the volumes and how full they are, and a chart of the bytes each one uses; filters by node and service.
- **Logs**: the last 500 entries of the services, filtered by the levels chosen (one or several; none: all), service, replica and a text in the message; the colour codes some services write are taken out.
- **WAL archiver**: new archive failures (15 minutes) and segments waiting for each database, its status table and charts of failures, segments waiting, `pg_wal` size, WAL held by replication slots and time since the last archived segment (a notice when the archiver is off).

The charts of a view show their values at the same instant together, each one in columns no taller than the chart (the highest first; in a narrow panel, those that fit and how many more there are).

The charts of a view are one under another over the whole width of the panel, with the same times: with the pointer on one, all of them show their values at that instant, and a series hidden in the legend of one is hidden in all. Each view has its time range (15 minutes to 7 days) and is read again every 30 s while it is shown. The data come from the `observability.*` tables of the IoT database through `GET /system_metrics/:groupId/:digitalTwinId?view=…&from=…&to=…` (`components/asset/systemMetrics.ts`), for the members of the platform's group, with at most 300 points per series (the values of each interval averaged; the byte counters as rates per second).

### State history of the assets

What is kept of an asset's states, in the IoT database (`iot_data.asset_state_history`, patroni_metrics), is set asset by asset in **Edit asset → State history**, by the group's editors and administrators. Both options are off by default, so an asset of a digital twin used for teaching keeps nothing:

- **Keep every change of status**: a row each time its status changes (OK, Warning, Alarm…), whoever writes it (Asset state, Alarm or Machine state nodes), with the previous status, the whole state and who wrote it. The ground of availability, MTBF/MTTR and time in each status.
- **Copy of the whole state**: at most one every 5, 15, 30, 60 minutes, 4 hours or a day, taken when the state is written (nothing new to copy otherwise).

The settings live in the asset's row of `iot_data.assetState`, and pipelines records the history in the same transaction that writes the state, so writers at the same time neither lose nor repeat a change. Kept 2 years, as the histories of alarms and approvals; deleted with the asset.

### Monthly token limits

The **organization** has the one that the administrator of its account writes in its form (**Account admin → Organizations**), as the account pays. The organization administrator sees it in **Organization admin → AI usage** and sets that of each **group**, in **Organization admin → AI usage → Monthly token limit of each group** (0: no limit). The tokens of the month (UTC) count every LLM operation of the group (AI agents, translations, transcriptions, voices) as admin_api stores them (`iot_data.llm_usage`). The group's administrators see the month's tokens, the limit and the share used in **Group admin → AI usage**.

-	At the organization's warning percentage and at the limit the users are told, once a month, in the pipeline logs (and in the chat of the 3D viewer).
-	A group that reaches its limit, or all the groups of an organization that reaches its own, is **stopped until the month ends** or the limit is raised: its nodes do not call the provider; the AI agent answers that the limit was reached, and the Translator, Transcriptor and Text2Speech nodes pass their messages on unchanged with a warning. pipelines learns it in the answer to each batch of usage and asks admin_api every minute which organizations and groups are stopped.
-	A group administrator can read its group's usage of the month: `GET /llm_usage_group/:groupId`.

### Where it is enforced

-	**admin_api**: each route of a group asks for a minimum role (`groupViewerAuth`, `groupEditorAuth`, `groupAdminAuth` in `middleware/auth.middleware.ts`). The lists of the map and the viewer (`*/user_managed`) include every group of which the user is a member; the group admin layer, the groups the user administers or edits, each with its role (`roleInGroup`). Every route of a group also checks that what it names belongs to the group of the route (`groupExists` with `middleware/groupOwnership.ts`): the ids of the path (assets, digital twins, topics, ML models, dashboards), the item of the routes by property (assets, digital twins, sensors, topics, ML models, S3 folders) and the topic of a sensor; an item of another group is answered as not found (404).
-	**NATS** (`auth_callout`): an Admin and an Editor get the whole permissions of the group's topics; a Viewer subscribes to them (but not to the pipeline logs, `dtmlog`, in its `Sub.Deny`) and publishes only to its own copies of the chat topics (`user.<login>.sim2llm…`, `sim2state`, `approval`). Every member subscribes to `assetstate.Group_<uid>.*`, where pipelines says that the state of an asset changed (the Viewer's Asset state panel reads it at once); only pipelines publishes there. Every member subscribes too to `assetgraph.Group_<uid>`, where admin_api says that the asset graph changed. A device (`dev_<deviceUid>`, its own password) publishes only to the `dev2*` topics under it in the asset graph and subscribes only to its `dtm2dev` ones.
-	**pipelines**: the Alarm and Approval nodes ask admin_api for the role of whoever presses a button in the viewer (`/application/group_role`, kept for a minute) and refuse a Viewer; from Telegram, editors and administrators with a linked account may decide.
-	**frontend**: the group admin layer shows the sections of the administrators (members, S3 storage, knowledge, ML models) only to those who administer some group; the viewer shows the Pipeline page and the alarm and request buttons only to the editors and administrators of the digital twin's group.

## Backups and recovery

`system_manager` backs up both database clusters (WAL-G, continuous archiving), the NATS streams and the state file to the bucket. A copy of the state file is stored every time it changes.

    osi4iot backup trigger  patroni_admin | patroni_metrics | nats_streams | state
    osi4iot backup list     patroni_admin | patroni_metrics | nats_streams | state
    osi4iot backup restore  patroni_admin | patroni_metrics | nats_streams | state

-	`backup restore patroni_admin --target-time '2026-09-08 14:30:00+00'` recovers a database cluster to a point in time. A restore replaces the whole cluster.
-	Each database cluster archives in its own folder of the backup prefix, named after its PostgreSQL system identifier (`WALG_S3_PREFIX/<system identifier>`, through `walg-scoped` in the Patroni images). A cluster created from scratch — its volumes lost or deleted — starts with an empty folder instead of reading the archive of the cluster before it. The backups stored before these folders existed stay in the bare prefix as the `legacy` cluster: they can be listed and restored, and retention never deletes them.
-	`backup list patroni_admin` shows the running cluster's backups and then the other clusters of the archive. `backup restore` says which cluster it restores from before asking for confirmation: by default the one with the newest backup, leaving out a running cluster created in the last 48 hours (bootstrapped empty after its data was lost). `--cluster <system identifier>` or `--cluster legacy` chooses another.
-	After upgrading the Patroni images, take a backup of each cluster (`osi4iot backup trigger patroni_admin`, `... patroni_metrics`): until then its new folder has WAL but no base backup, and a restore of it starts from the legacy backups.
-	`backup restore nats_streams` restores the newest run; streams come back with 1 copy on a single server and 3 on a cluster, whatever they had when backed up.
-	For rows or tables deleted by accident, `backup extract` recovers just them from a point in time into a file, without touching the live cluster, and `backup apply` loads that file in one transaction. See `osi4iot backup extract --help` for examples.

### Moving or rebuilding a platform

    osi4iot backup snapshot                           # the whole platform into osi4iot_snapshot.zip
    osi4iot init --snapshot-file osi4iot_snapshot.zip # bring it up on other machines

The snapshot holds the encrypted state file, the newest backup of each database, the NATS streams and the platform's files. Its `state/nodes.json` is in plain text: edit it to describe the new machines. It is also a good off-site backup on its own.

With an external bucket, a deleted platform can be rebuilt from the bucket alone:

    osi4iot init --from-bucket <bucket> --bucket-region <region>

### Recovering the state file

When the platform cannot hand back its state file (stopped, or the file is lost):

    osi4iot state recover --from-bucket <bucket>      # from an external bucket
    osi4iot state recover --from-garage               # from the Garage volumes of a stopped platform
    osi4iot state recover --file <downloaded backup>  # from a backup you downloaded yourself

`osi4iot state export` writes the state file decrypted, as plain JSON.

### Certificates

    osi4iot certs check       # expiration dates
    osi4iot certs update      # renew the Let's Encrypt certificates
    osi4iot certs download    # bring system_manager's renewed certificates into the state file
    osi4iot certs import --key KEY --cert CERT [--ca CA]   # use certificates issued by a CA

`certs import` puts certificates issued by a CA into the platform and switches it to *Certs provided by an CA*, whatever it used before (a platform created with Let's Encrypt included), without creating it again. `--cert` is the domain's certificate in PEM, possibly followed by the CA's chain (a fullchain file); `--ca` the CA's certificates when `--cert` does not carry them (the intermediate is needed: clients such as curl, MQTT or NATS do not fetch it; the root that the systems already have is not). They are checked first: the key matches the certificate, the certificate covers the domain and has not expired, and each certificate of the chain issued the one before it. traefik and NATS serve the domain's certificate with the intermediates. A running platform gets them at once and system_manager stops renewing with Let's Encrypt; a stopped or deleted one, with the next `osi4iot run` or `osi4iot init`. The platform does not renew certificates issued by a CA: when the CA issues new ones, import them the same way.

## CLI reference

Every command has its own help: `osi4iot <command> --help`.

| Command | Subcommands |
|---|---|
| `create` | Create a new platform and start it |
| `init` | Deploy the platform in the state file (`--snapshot-file`, `--from-bucket`, `--nodes`, `--reset-passwords`) |
| `run` / `stop` / `delete` | Start, stop, remove the platform |
| `status` | Platform state, services, Garage and nodes |
| `service` | `ls`, `inspect`, `scale`, `rebalance`, `resources`, `image`, `state`, `gpu_mode`, `blender` |
| `node` | `ls`, `inspect`, `ps`, `add`, `drain`, `activate`, `remove`, `update` |
| `backup` | `trigger`, `list`, `restore`, `extract`, `apply`, `snapshot` |
| `state` | `export`, `recover`, `reset_images` |
| `streams` | `ls` |
| `certs` | `check`, `update`, `download`, `import` |
| `custom_service` | `list`, `add`, `update`, `remove` |
| `passphrase` | `reset` |
| `completion` | `install`, `bash`, `zsh`, `fish`, `powershell` |
| `version` | |

## Glossary
<details>
<summary> OSI4IOT ecosystem </summary>
<p>
The `OSI4IOT` platform is not limited to monitor different sensors and to provide an equivalent 3D digital twin of an asset. When considering the IOT technologies, large and distinct information can be gathered, post-processed and generated by different stakeholders. To control that the information is only accessible to the right person, the platform considers different levels of abstraction:

-	Organizations
-	Groups
-	Devices
-	Assets

![img:glossary:industry4.0](./docs/img/industry4_0.svg)



</p>
</details>

<details>
<summary> Organizations </summary>
<p>

`Organizations` are the most external level of hierarchy found in the platform. An `Organization` represents an `stakeholder` in the `OSI4IOT ecosystem`. A `stakeholder` can be either a `cluster of organizations` or a `unique organization`. The contents of a `stakeholder` is not limitted to the `partial` or `complete` content of the `same` organization, but `partial` or `complete` contents of `different` organizations.
<br/><br/>
![img:glossary:stakeholders](./docs/img/stakeholders.svg)

Only the `platform admin` has access to all the information stored in each `stakeholder`, however, `different organizations` can share with each other partial information through a `organization-to-organization message protocol`.

### The simple organization
___
The simplest stakeholder would be to harbor the `partial` or `complete` contents of a `unique organization`. In this case the stakeholder could be just a company and the immediate inner level of hierarchy, the `group` level, could be departments of the company.

### Partners and more complex structures
___
When the structure of the stakeholder is not straightforward, for example in the case of a `cluster of organizations` harboring `partial` or `complete` content of the `different` organizations.

This type of structure could be useful in the case of a `single organization` that not only subdivides its structure into departments at the `group` level, but also when it has to manage data coming from different sources such as partner organizations, customers and suppliers integrated into the platform.

The most complex infrastructure that can be deployed and integrated in the `OSI4IOT` platform would be the case of different organizations working together (`cluster`) and wanting to digitalize and interconnect their processes and information generated. In this case the stakeholder level would be the `cluster` and the `group` level would be comprised from `organization's departments` to `partners`.

Inside the platform, the `organizations` or `stakeholders` are geolocated and displayed in the map with all their content information (`groups`, `assets` and `sensors`).

In the map, first you can see a general view with all the `organizations` included in the platform.

<br/><br/>
![img:glossary:industry4.0:map](./docs/img/web-map-orgs.png)

If one of the `leaflets` are selected, the view will focus on the building of the selected `organization`.

<br/><br/>
![img:glossary:stakeholders:ma](./docs/img/web_orgs.png)

</p>
</details>

<details>
<summary> Groups </summary>
<p>

The next level of hierarchy is the `group`. This level offers the possibility to divide the data stored in the platform in different compartments. This way only members that are at the `organizations` level can access to all the groups, but a unique member of a specific group cannot access the information of another group.

![img:glossary:groups](./docs/img/groups.svg)

Although a member of `Group 1` would not have access to `Group 2`. There is the possibility to share information between groups using a `group-to-group message protocol` similar to the protocol between `organizations`.

Inside the platform, the `groups` are geolocated and displayed in the map inside the domain of their `organization`, the information that can be displayed are the `devices` and `nodes` of the `group`.


![img:glossary:groups:map](./docs/img/web_group.png)

</p>
</details>

<details>
<summary> Assets </summary>
<p>

A `device` can have one or more industrial machines connected to it in order to control the production process. This machines or parts of a machine are represented by an abstraction called `asset`.
<br/><br/>
![img:glossary:assets](./docs/img/assets.svg)

Inside an `asset` can have the following components:

-	Sensors

    An `asset` can have multiple sensors to measure the relevant parameters that allow defining its status. Temperature, pressure, viscosity or accelerometer sensors are typically used in the manufacturing industry.

-	Digital twins

    An `asset` can have one or several digital twins. A digital twin is a virtual model designed for accurately reflect the physical state of the asset. The function of the digital twin models are the following.

    -	Asset state monitoring
    -	Predictive maintenance
    -	Alert system in case of incidents

    To implement a digital twin, machine learning models trained by mean of the data collected by the sensors, can be used. Other methodologies, such as the application of model order reduction to physically-based model are also available.

-	Asset state

    The state of the `asset` at a given instant is defined by a set of parameters. These parameters are obtained from the data collected by the sensors and from some evolution model. It is important to store in a database the historical evolution of the asset state so that they can be used in the development of digital twins.

    The position of an asset that moves (its mobility is *dynamic*) is part of its state too, in `iot_data.assetState` under `geolocation`: `{ latitude, longitude, at, accuracy }`. The pipeline of its digital twin keeps it with an **Asset state** node, action *Update geolocation of current asset*, from the messages of its sensors that measure its position (`latitude` / `longitude`, also `Latitude` / `Longitude`), written at most every 5 s and once a minute while it moves less than 2 m; setting the whole state with the same node keeps it, as it keeps `alarms` and `machines`. The default pipeline of a new digital twin includes that node, after its *Listen all dev2pdb*, only when its asset has one of those sensors (for an existing digital twin, add the node to its pipeline). The map places the asset at that position (at the position of the asset's settings when its state has none) and moves it live: it subscribes by NATS, with the user's session, to the topics of those sensors and follows each message. The asset is shown with its marker on the map while it is out of the building of its organization, and on the floor plan of its group while it is in it, decided at its live position (the map's view is fitted to the kept positions, so that it does not move with each message). Without a digital twin whose pipeline keeps it, the marker moves while the map is open but its position is not kept.

-	Asset topics

    The communication protocols typically used in IOT technologies (MQTT, NATS, Apache Kafka) use the term topic (or subject) to refer to the text string used to filter the messages that a publisher sends to the receivers.
    It is necessary to store in database a list of the different topics used to send data related with the assets.

</p>
</details>

<details>
<summary> Role System  </summary>
<p>
Once you understand the key points of the platform components, the hierarchy levels and what is the purpose of each level. The other missing part is how to manage the platform components. This is the purpose of the role managing system, which associates a role to certain levels.

If logged into the platform, the first thing that you will see is the role menu bar in the left. From bottom to top of the role menu bar we have:

- Super Admin: role associated generally to the people who are in charge of the `platform` and generally install it.
- Account Admin: role associated to the management of an `account`: its users, sites and organizations.
- Organizations Admin: role associated to the management of the `organizations`, creation of `groups`, etc.
- Groups Admin: role associated to the management of `groups`, creation of `devices` and `assets`.
- User: role associated with the management of the personal information of the corresponding user.

![img:glossary:roles:general](./docs/img/role_general.png)

The hierarchy of roles is established as:

`Super Admin` > `Account Admin` > `Organizations Admin` > `Groups Admin` > `User`

The `home` button is just the viewer and it is available to all the roles. Inside a group, its members are Viewer, Editor or Admin: see [Permissions](#permissions). The descendent order implicates that the role below is of higher rank, for example a `Super Admin` can manage the same information as the `Organizations Admin`, but not otherwise.

The following picture illustrates the information that can be accessed by the different roles.
 <br/><br/>
![img:glossary:roles](./docs/img/roles.svg)
</p>
</details>

## Usage

This section aims to explain what can be done and how the different services provided by the `OSI4IOT` platform can be accessed.

<details>
<summary> Home screen  </summary>
<p>
The home screen hosted in the the domain provided in the CLI offers these possibilities:

- Platform assistant:

    The core of the platform where the different users can access to all information stored in the platform. It gives access to the managing role menus.

- Mobile sensors (Only Android devices)

    This option is used to demonstrate that the platform also integrates mobile technology. For example, it is possible to capture the accelerometers of an Android phone or even use machine learning models to label information from a picture taken by the phone.

</p>
</details>

<details>
<summary> Login  </summary>
<p>
The first thing that is needed is the access through the login screen. If you are the `Super Admin`, then you will login with the credentials introduced in the `CLI`, however if you are not the one who initialized the platform or have a lower rank assigned, then you will need to be invited by the `Super Admin`. This is easily done by means of adding a new user (you need an e-mail) in the `Global users` tab of the actions available to the `Super Admin`.

Click on the top right icon to login.

![img:login_0](./docs/img/web_login_0.png)

Then fill the form and submit.

![img:login_1](./docs/img/web_login_1.png)

Then you will be redirected to the Platform assistant app, where you will be able to see the different organizations in the map.

</p>
</details>

<details>
<summary> Digital Twin Model  </summary>
<p>

The other type of information that can be displayed are the `Digital Twin Models` (`DTM`). They can be accessed when selecting a device, and by clicking the `DTM` icon (three boxes), the viewer will load a 3D digital twin.

![img:dtm_0](./docs/img/web_dtm_0.png)

Here you can control and monitor the sensor information, in this example, the level of water in a tank on top of a building structure. The rendering offers the possibility to show the current results in the format of a `Finite Element Method` mesh or in short `FEM` mesh. For example the distribution of stresses in the floor and at the current time to plot the deformation, in real scale or custom. The platform offers the possibility to lock the measurements and use the simulator to observe hypothetical scenarios. Sensors embedded in the digital twin can also be accessed by clicking the sensor in the 3D model.

![img:dtm_1](./docs/img/web_dtm_1.png)

It can also be the case that you may want to monitor an asset with the 3D view while simulating the model with an external device. Open the digital twin's viewer on that device too and use its **Simulator** panel: the 3D view shows in real time the modifications introduced in the simulation.

![img:dtm_2](./docs/img/web_dtm_2.png)


</p>
</details>


<details>
<summary> Node-RED  </summary>
<p>

Any 'DTM' requires a logic to analyze in real time the information coming from the sensors and decide whether to trigger an alert when something goes wrong. This task can be done with the help of Node-RED, an open source package that allows graphically to interconnect the data and manipulate it. You can either create custom boxes or use existing template boxes to design the flow diagram of the logic of your `devices`.

![img:node-red](./docs/img/web-node-red.png)

The Node-RED instances can be accessed by clicking into the Node-RED icon in the map.

![img:node-red:access](./docs/img/web-node-red-access.png)

</p>
</details>

<details><summary> How to send messages through the MQTT protocol </summary>
<p>

Devices send their data to the platform with MQTT, through the MQTT interface of the platform's NATS servers. This message protocol uses a `publish`/`subscribe` model associated to a `topic`. `Topics` are the channels of information where a `device` can connect to `publish` data or `subscribe` to fetch information.

The platform implements a specific format to communicate through the MQTT protocol. Note that `devices` are associated to `groups`, and they send information through a `topic`. However, the format also takes into account the type of information that is sent in the `topic`. Therefore the format required to establish communication from a `device` to the platform is:

    <topic type>/Group_<group hash>/Device_<device hash>/Topic_<topic hash>

Topic types:

- dev2pdb : Device to platform database.
- dev2pdb_wt : Device to platform database with timestamp.
- dev2pdb_ma : Device to platform database messages array.
- dev_sim_2dtm: Simulated device to DTM.
- dtm_as2pdb : DTM assets state to platform database.
- dtm_sim_as2dts: DTM simulated assets state to DTS.
- dtm_fmv2pdb: DTM fem modal value to platform database.
- dtm_sim_fmv2dts: DTM simulated fem modal value to DTS.

Besides complying with the format, the security of the platform ensures that only the roles that can manage devices are allowed to send or receive information through a topic. Therefore you need to connect through credentials to the platform prior to use a `topic`.

Not only users can use their credentials to send or receive information. There is the option that the `device` that `publish` and `subscribes` to the `topic` does itself. In that case, there is the option to download the `SSL certificates`, three certficates (`CA`,`Client Certificate`, `Client Key`). This method enables the device to send or fetch information without any account.

![img:mqtt:ssl](./docs/img/mqtt-SSL.png)

There is a more complete manual on how to communicate and use the MQTT protocol available in [![Link:MQTTX](https://img.shields.io/badge/MQTTX-Manual-blue?style=flat&logo=GitBook&logoColor=blue&link=LINK)](./docs/MQQTX.md).

</p>
</details>

## Acknowledgements

This OSI4IOT platform has been funded thanks to H2020 project FIBRE4YARDS sponsored by the EUROPEAN COMMISSION under the grant agreement 101006860 ‘‘FIBRE composite manufacturing technologies FOR the automation and modular construction in shipYARDS’’. https://www.fibre4yards.eu/.

## License

The open-source packages utilized within the OSI4IOT platform are being used in compliance with their respective licenses.

The custom code developed in OSI4IOT platform is licensed under the Apache 2.0 License - see the [LICENSE](https://github.com/osi4iot/OSI4IOT/blob/master/LICENSE) file for details.

## Examples

Note: videos may take a few seconds to be loaded.

<details>
<summary> Composite slab </summary>
<p>

![vid:pool](./docs/img/pool_r.gif)

</p>
</details>

<details>
<summary> Gas tank </summary>
<p>

![vid:tank](./docs/img/tank_r.gif)

</p>
</details>

<details>
<summary> Aluminium beam </summary>
<p>

![vid:beam](./docs/img/beam_r.gif)

</p>
</details>

## Status

- [x] Messaging with NATS (JetStream, MQTT and WebSockets).
- [x] Time series database (TimescaleDB).
- [x] High-availability databases (Patroni) with continuous backups (WAL-G).
- [x] S3 object storage (Garage, or AWS S3).
- [x] Several accounts (customers) in one platform.
- [x] Digital Twin Model 3D Viewer (React).
- [x] Machine Learning.
- [x] Improve database data retention policies.
- [x] Health checks of the stateful services (`osi4iot service state`).
- [x] GPU inference of ONNX models on NVIDIA GPU nodes (CUDA).
- [x] Knowledge bases for the AI agents (hybrid RAG: pgvector and BM25 with pg_textsearch).
- [ ] Org2Org & Group2Group message system.
