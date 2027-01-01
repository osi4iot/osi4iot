# Modelos FEM: preproceso, cálculo y resultados (pestaña FEM Models)

**Aprobado el 2026-12-31.** Entrega 1 programada (§12.1), sin probar todavía en una plataforma real; el resto, no. Se apoya en [`fem_runner.md`](fem_runner.md) (la cola
de cálculos), [`formato_resultados_fem.md`](formato_resultados_fem.md) (los resultados) y el formato del modelo de
[fem_go_lib](https://github.com/osi4iot/fem_go_lib/blob/main/fem/FORMAT.md).

## 1. El problema

Hoy la plataforma guarda trabajos y resultados, pero no modelos:

- El modelo nace dentro de un nodo Function o del FEM JSON de un FEM Runner y viaja en un mensaje. No se ve antes de calcularlo.
- La entrada de un trabajo se borra del bucket cuando termina (`femJobEvents.ts`, `finishFemJob`). Después no se sabe con qué
  modelo se obtuvo un resultado, ni se puede repetir.
- Un resultado nuevo sustituye al anterior en su diapositiva: no se pueden comparar.
- El preproceso, el cálculo y el postproceso se reparten entre Function, FEM Runner y el panel 3D Model sin una frontera clara.

## 2. Decisiones

Acordadas con el usuario el 2026-12-31:

| # | Decisión |
|---|---|
| 1 | La **geometría y los datos asignados sobre ella** se hacen en un programa especializado: GiD, Salome, Blender. La plataforma no es un preprocesador. **Cambiado el 2027-01-01** (§15): la geometría se sigue dibujando fuera, pero sus datos también se pueden dar en la plataforma, sobre la geometría y antes de mallar. |
| 2 | En la plataforma se editan los **datos sencillos** (§5.3). |
| 3 | La malla se puede **generar en la plataforma** a partir de una geometría sin mallar (§7). |
| 4 | **Todos los datos del modelo se ven** en la plataforma, también los que no se pueden editar. Es lo más importante. |
| 5 | No es un panel: es una **pestaña** del gemelo, junto a Viewer y Pipeline, con formularios para crear, elegir, editar y borrar los modelos de ese gemelo. |

Propuestas en este documento:

| # | Decisión |
|---|---|
| 6 | Los datos que se asignan en la plataforma van a **grupos con nombre**, no a números de nodo o de elemento (§4.2). |
| 7 | Cada modelo tiene **versiones** que no cambian; una ejecución siempre es de una versión (§3). |
| 8 | Los resultados se siguen viendo en el **Viewer**. La pestaña enseña el modelo y sus ejecuciones, no los campos. |
| 9 | Los cálculos pequeños en vivo (`fem.Solve` en un Function) y los gemelos actuales **siguen funcionando** igual. |
| 10 | El pipeline puede **lanzar un modelo ya definido**, también de forma periódica con datos actualizados (§8.1). Pedido por el usuario. |

## 3. Conceptos

```
 MODELO «nave»                    EJECUCIÓN                        VISTA
 ├─ versión 1                     ├─ versión del modelo            ├─ diapositiva
 ├─ versión 2                     ├─ valores de los parámetros     ├─ ejecución que muestra
 └─ versión 3 (actual)   ──────►  ├─ trabajo de fem_runner  ─────► └─ campos, casos, escala
     ├─ origen (archivo)          ├─ log, CPU, avisos
     ├─ malla + grupos            └─ resultados
     └─ datos
     Preproceso                   Proceso                          Postproceso
     pestaña FEM Models           fem_runner                       pestaña Viewer
```

- **Modelo**: un nombre dentro del gemelo (`warehouse`) y sus versiones.
- **Versión**: el origen, la malla con sus grupos y los datos. No se modifica: guardar un cambio crea otra. Si solo cambian los
  datos, la versión nueva usa la misma malla, que no se copia.
- **Borrador**: los cambios que un Editor aún no ha guardado como versión. Uno por modelo.
- **Parámetro**: un valor con nombre que se da al calcular (velocidad del viento, nivel del agua) sin crear una versión.
- **Ejecución**: un trabajo de `fem_runner` con la versión y los parámetros que usó.
- **Vista**: lo que una diapositiva muestra de una ejecución.

**Nombres.** Hoy «FEM model» también es el nombre de los resultados sobre una escena (`femModels/<name>`, *FEM model* en el panel
3D Model). En la interfaz esos pasarían a llamarse **FEM results**. Las carpetas, `fem.SaveToSlide` y el campo `fem` no cambian.

### Estados

| Estado del modelo | Cuándo |
|---|---|
| *Importing*, *Meshing* | se está leyendo el archivo o mallando |
| *No mesh* | hay geometría, pero no malla |
| *Incomplete* | faltan datos o la comprobación da errores |
| *Ready* | la versión actual es válida |
| *Calculating* | una ejecución suya espera o se calcula |

Y aparte, en la lista y en las diapositivas: **Results from version 3; the model is at version 4**, cuando lo que se ve no es de la
versión actual.

## 4. El modelo

### 4.1 Malla y datos, por separado

El JSON de `go.fem` se guarda en dos archivos, que juntos son un modelo válido:

| Archivo | Contiene | Tamaño |
|---|---|---|
| `mesh.json.zst` | `nodes`, `elements`, `elemType`, `sets`, `elementSets` | hasta cientos de MB |
| `data.json` | `problem`, `materials`, `sections`, `properties`, `supports`, `springs`, contactos, `loads`, `loadCases`, `combinations`, `analysis`…, y los parámetros | unos kB |

El navegador solo descarga `data.json`, el resumen de la malla y su dibujo; nunca la malla entera. Editar un espesor en un modelo
de un millón de elementos mueve unos kB.

`data.json` usa las claves de `go.fem`, no un formato nuevo: lo que admita la librería lo admite la plataforma. Solo añade
`parameters` (§4.3), que `go.fem` no conoce y rechazaría. Por eso, al calcular o descargar, se quita y se sustituyen sus valores; una
versión descargada lleva los de por defecto y se calcula tal cual con `femgo run`. Un modelo cuya malla la hace un generador (la clave
`mesh`: `beam`, `box`…) se guarda con ella ya generada.

### 4.2 Grupos

Un grupo es una parte de la malla con nombre, como en GiD: sus nodos, sus elementos, y las líneas y caras que no son elementos del modelo.
**Todo lo que se da a una parte de la estructura nombra a su grupo**, así que se encuentra y se cambia por él: propiedades y espesor,
apoyos, muelles del terreno, masas, cargas, contactos. En `go.fem` es la clave `groups` (`FORMAT.md` §3.1); los conjuntos que ya tenía,
`sets` (nodos) y `elementSets` (elementos), se ven en la pestaña como un grupo más. Vienen de:

| Origen | Grupos |
|---|---|
| GiD | todos los del proyecto, con su nombre, también los que no tienen datos |
| Blender (`.glb`) | los objetos de la escena y sus partes |
| Salome, CAD | los grupos de la geometría o de la malla (§7.3) |
| JSON | `groups`, `sets` y `elementSets` |

En la pestaña, **Groups** enseña de cada grupo qué datos tiene. Se dan y se cambian en *Data* (§15.9).

Un JSON puede asignar datos sin grupos, por coordenadas (`{"x": 0}`) o por números (`[0, 4, 7]`). Se admite y se ve, como *nodes with x = 0* o
*3 nodes*, y se resalta igual. Al mallar de nuevo, los de coordenadas siguen valiendo; los de números no, y se avisa como de un grupo
que falta.

Al asignar los datos por nombre, se puede remallar o traer una geometría corregida sin perderlos. **Al importar de nuevo** se
comparan los grupos y se enseña antes de guardar:

- los que siguen: conservan sus datos;
- los que faltan: se listan con los datos que se quedarían sin sitio. Se puede reasignar cada uno a otro grupo; si no, la versión
  no es válida;
- los nuevos: sin datos, con un aviso.

Si el archivo trae también datos (GiD), se pregunta si valen **los del archivo** o **los de la plataforma**.

**Caras.** Una carga en las caras de un sólido usa `{"boundary": <grupo>}`: si el grupo tiene caras, esas; si solo tiene nodos (lo que da GiD
a las condiciones sobre nodos), las caras libres con todos sus nodos en él, que en una esquina puede ser una de más.

### 4.3 Parámetros

```json
"parameters": {
  "wind_speed": { "label": "Wind speed", "unit": "m/s", "default": 25, "min": 0, "max": 60 },
  "water_level": { "label": "Water level", "unit": "m", "default": 1.5, "min": 0, "max": 8 }
}
```

En `data.json` se usan con los marcadores que FEM Runner ya tiene (`nodes/femjson`): `"level": "{{param.water_level}}"`. Sin
expresiones: lo que haya que calcular lo hace antes un Function.

Los parámetros no cambian la malla en esta propuesta: un tamaño de malla o una dimensión de la geometría crea una versión.

### 4.4 Los que genera el pipeline

Un modelo que construye un Function (`payload.model`) también se puede ver en la pestaña. Se activa en FEM Runner con **Keep as FEM
model** y un nombre. Queda marcado *Made by the pipeline* y es de **solo lectura**: se cambia en su Function. *Duplicate* hace una copia
editable.

Para que un simulador no cree miles de versiones, solo se guarda una nueva si cambia el modelo (por su hash), y se conservan las
10 últimas más las que use alguna ejecución guardada.

## 5. La pestaña FEM Models

```
┌ Viewer │ Pipeline │ FEM Models ────────────────────────────────────────────────────┐
│ MODELS          [+ New] │                               │ warehouse · v4 ▾  [Check] │
│ ▣ warehouse       Ready │                               │ ▸ Origin                  │
│   v4 · 1792 shells      │                               │ ▸ Groups            5     │
│ ▣ tank         ● 63 %   │        vista 3D               │ ▾ Materials         2     │
│   v2 · 214 000 tetra    │   (malla, grupos, apoyos,     │     steel   E 210 GPa  ✎  │
│ ▣ frame    Incomplete   │    cargas)                    │     concrete E 30 GPa  ✎  │
│                         │                               │ ▸ Supports          1     │
│                         │  Color by: material ▾         │ ▸ Loads             3 casos│
│                         │                               │ ▸ Analysis      static    │
│                         │                               │ ▸ Runs              6     │
└─────────────────────────┴───────────────────────────────┴───────────────────────────┘
```

### 5.1 Lista

- Tarjetas (como las demás listas de la plataforma) con nombre, estado, versión, tamaño y última ejecución.
- **New**: nombre y origen (§7). **Duplicate**, **Rename**, **Download** (la versión como JSON de `go.fem`), **Delete**.
- **Delete** dice antes qué se perdería: cuántas versiones y ejecuciones, qué diapositivas muestran sus resultados y qué nodos lo usan.
  Un modelo con un trabajo en marcha pide cancelarlo primero. Los resultados ya puestos en una diapositiva se quedan en ella.

### 5.2 Vista 3D

- La superficie de la malla (en un sólido, solo su piel), con las aristas, los símbolos de apoyos y cargas y los ejes locales: los mismos
  dibujos que hoy tienen los resultados.
- **Color by**: grupo, material, sección, espesor o calidad de los elementos.
- Elegir algo en el árbol lo resalta y atenúa lo demás. Pulsar un elemento dice a qué grupos pertenece y qué datos tiene.
- Selector de caso de carga: solo se dibujan sus cargas.

### 5.3 Datos: todos se ven, los sencillos se editan

| Sección | Se ve | Se edita |
|---|---|---|
| **Origin** | archivo, programa, fecha, quién lo subió, unidades | *Import again* |
| **Groups** | nombre, tipo, número de nodos, elementos o caras, medida (m, m², m³) | – |
| **Mesh** | tipos de elemento, nodos, tamaños, calidad y los peores elementos | tamaños, si la malla se hace aquí |
| **Materials** | todas las propiedades, curvas incluidas, y en qué grupos | valores; crear y borrar; curvas como tabla |
| **Sections** | espesores, perfiles con su dibujo, excentricidades, capas | espesor, perfil del catálogo; asignar a otro grupo |
| **Supports, springs** | grupo, direcciones, valores | direcciones y valores; añadir uno sobre un grupo |
| **Contacts, hinges** | superficies, rozamiento, liberaciones | valores numéricos |
| **Loads** | por caso: grupo, tipo, valor | valores; añadir una carga sencilla (presión, fuerza, peso propio) sobre un grupo |
| **Combinations** | tabla de casos y factores | sí |
| **Analysis** | tipo y todas sus opciones, solver | tipo y opciones habituales |
| **Output** | qué se guarda | sí |
| **Parameters** | nombre, unidad, límites, dónde se usa | sí |
| **Runs** | historial (§6.3) | – |

**Nada queda oculto.** Lo que la interfaz no conozca, por ser nuevo en la librería o poco usual, sale en **Other data** con su JSON. Una
prueba automática lo asegura: recorre los ejemplos de `fem_go_lib` y falla si alguna clave no aparece en ninguna sección.

Los valores se escriben con su unidad y se guardan en SI, que es el convenio de `go.fem`. Un **JSON avanzado** permite editar
`data.json` entero a quien lo prefiera, con la misma comprobación al guardar.

### 5.4 Guardar

Los formularios cambian el borrador. *Save version* lo comprueba y crea la versión, con una nota opcional; *Discard* vuelve a la
actual. Con un error se puede guardar, pero la versión no se puede calcular.

Si dos Editores trabajan a la vez, el segundo que guarda recibe un aviso (*The model changed: version 5 by …*) y no pisa al otro.

*Compare versions* lista las diferencias de los datos (`steel.fy: 235 → 355 MPa`) y, de la malla, si cambió y su tamaño.

## 6. El cálculo

### 6.1 Comprobación

*Check*, y siempre antes de guardar una versión:

- lo que ya valida `go.fem` (`fem.Validate`), con cada error en el campo al que se refiere;
- la estimación (`fem.EstimateModel`): ecuaciones y memoria, comparada con la de una réplica de `fem_runner`. El análisis de membranas no
  la tiene;
- avisos: grupos sin material, elementos de mala calidad, unidades sospechosas (un `E` de 210 en lugar de 210·10⁹), cargas nulas,
  parámetros sin usar.

La duración no se promete: no se puede estimar bien. Se enseña la de la última ejecución con la misma malla, si la hay.

### 6.2 Lanzar

- **Calculate** en la pestaña: valores de los parámetros, dónde mostrar los resultados (una diapositiva, una nueva que se crea para ellos, o ninguna) y tiempo máximo.
- **FEM Runner** (§8), desde un sensor, un simulador o una previsión.
- El asistente del chat, con las mismas reglas.

Con varios valores de un parámetro (`10, 20, 30`) se lanza un estudio (`parametric`), como los de hoy. Todos pasan por
`submitFemJob`: mismas cuotas y mismos turnos.

El trabajo recibe la **referencia a la versión**, no el modelo: `fem_runner` junta la malla, los datos y los parámetros. Una malla
grande no pasa por NATS ni por la memoria de pipelines o de admin_api, y no se sube otra vez en cada ejecución. El límite de 256 MB
de la entrada (`FEM_JOB_MAX_INPUT_BYTES`) deja de afectarle.

### 6.3 Historial

Cada ejecución: versión, parámetros, quién o qué nodo la lanzó, estado, duración, CPU, memoria, avisos, log y tamaño. Acciones:

- **Show in slide**: pone sus resultados en una diapositiva, o en una nueva, sin recalcular;
- **Repeat**: la misma versión con los mismos parámetros;
- **Compare**: tabla de máximos, reacciones y diferencias entre dos ejecuciones; con la misma malla, también el campo diferencia;
- **Pin**: no se borra sola; **Delete**.

**Conservación.** Se guardan las 10 últimas ejecuciones de cada modelo, las fijadas y las que muestre alguna diapositiva. De las
demás se borran los resultados, pero queda su fila. La pestaña dice cuánto ocupa cada modelo.

## 7. De dónde viene el modelo

### 7.1 Entradas

| Entrada | Qué trae | Hoy | Entrega |
|---|---|---|---|
| JSON de `go.fem` | todo | se lee | 1 |
| GiD (`<project>.dat` + `<project>-tree.xml`, sueltos o en `.zip`) | malla, grupos y datos | lo lee `gidmodel`, en `femgo` | 1 |
| Escena `.glb` (Blender o una diapositiva) | geometría y nombres | `fem.FromScene` la malla | 4 |
| CAD `.step`, `.brep`, `.xao` | geometría; grupos, el `.xao` | se malla con Gmsh (§7.3) | 4 |
| Salome `.med` | malla y grupos | no | 5 |

El archivo original se guarda con la versión: se puede descargar y volver a mallar con otros tamaños.

### 7.2 Mallar una escena

`fem.FromScene` ya hace láminas, barras y bloques rígidos, con tamaños por objeto (`meshSizes`) y zonas refinadas (`refine`). La pestaña pone
formularios a esas opciones: qué es cada objeto (lámina, barra, sólido, nada), su espesor y su tamaño. En los sólidos usa cubos; para
una malla que siga la superficie hace falta Gmsh.

### 7.3 Mallar un CAD

**Gmsh**, como programa aparte en la imagen de `fem_runner`: triángulos en superficies y tetraedros en sólidos (`TETRA10`, `TETRA4`), con un
tamaño general y otro por grupo, que crece con la distancia. Su licencia es GPL: se ejecuta como proceso, sin enlazarlo, igual que Blender y
OpenFOAM.

- **No se malla al importar** (desde el 2027-01-01, §15): primero se ve la geometría y se le dan sus datos; *Mesh* es otro paso.
- **Los nombres en STEP**, comprobado con dos piezas reales: los sólidos a veces lo traen y las caras casi nunca (del 99 al 100 % no lo
  tienen). Por eso **se da nombre a las caras en la vista 3D**. El `.xao` de Salome sí trae sus grupos, y se leen.
- **Versión**: la 4.14 de Ubuntu (GPL, amd64 y arm64, con OpenCASCADE), unos 410 MB más de imagen. La 5.0 de pip lleva módulos AGPL y no
  se usa. La de Ubuntu no lee `.med`: la entrega 5 necesita otra vía.

### 7.4 Quién hace el trabajo

admin_api es TypeScript y no sabe de FEM. El código va en `fem_go_lib` y se ejecuta en dos sitios:

| Tarea | Dónde | Por qué |
|---|---|---|
| Leer JSON y GiD, comprobar, estimar, dibujar | **pipelines** | siempre está desplegado y responde en segundos. Ya convierte los resultados FEM |
| Lo mismo con modelos grandes, y mallar | **fem_runner**, tipo nuevo `prepare` | tarda y usa mucha memoria |

El umbral es la memoria de pipelines (6 kB por elemento, hasta la mitad de la que tiene); un CAD va siempre a `fem_runner`. En pipelines se hace de uno en uno por réplica, con la
memoria limitada, para no quitársela a los flujos.

**Problema de turnos.** En el pool compartido un grupo solo tiene **un** trabajo en curso (`fem_runner.md` §6.3): mallar esperaría a que
acabase un cálculo de horas. Los `prepare` se cuentan aparte, como ya se hace con `cfd_wind`, y duran 15 min como mucho. Con una sola
réplica ocupada tendrán que esperar igualmente; la pestaña dice si espera o si ya se está haciendo.

Sin `fem_runner` desplegado, la pestaña funciona para ver y editar modelos que no sean grandes, y *Calculate* explica qué falta.

## 8. El pipeline

**FEM Runner** gana una opción en *Model*, junto a las dos de hoy (del mensaje, o FEM JSON en el nodo): **FEM model of the twin**.

- Ajustes: el modelo, *Latest valid version* o una versión fija, y de dónde sale cada parámetro.
- Entrada: `{ "payload": { "parameters": { "wind_speed": 25 } } }`, o marcadores a topics (`{{dev2pdb_1.speed|0}}`), como los del FEM JSON.
- Un parámetro desconocido o fuera de límites rechaza el trabajo (salida 0) y dice cuál.
- La salida de fin añade `payload.run`: modelo, versión, parámetros y ejecución.

### 8.1 Cálculos periódicos con datos actualizados

El caso de referencia es la fatiga de una torre eólica flotante con el viento y las corrientes del momento. El modelo está en la pestaña y no
cambia; el flujo solo le da valores:

```
Inject (cada 6 h) ─► Weather / Function (viento, oleaje, corriente) ─► FEM Runner (modelo del gemelo) ─► FEM Results ─► Rainflow ─► Alarm
```

- Un parámetro puede ser un número o una **tabla** (una función del tiempo: fuerza del viento, del oleaje), porque la fatiga necesita historias.
- **Si el cálculo anterior no ha terminado**: se salta el nuevo (por defecto) o espera su turno. Nunca se acumulan.
- Cada ejecución guarda sus valores de entrada con su fecha: se sabe con qué viento se obtuvo cada daño.
- El daño acumulado sale de sumar ejecuciones: va a la base de datos con el nodo de fatiga, y no depende de las 10 que se conservan (§13).
- Muchos estados de mar al año no se calculan uno a uno: un estudio paramétrico o un modelo reducido, calculado una vez, da la respuesta
  de cada estado, y el flujo periódico solo la evalúa. El cálculo completo queda para comprobarlo de vez en cuando.

**FEM Results** (nodo nuevo): da los resultados de una ejecución sin tocar el modelo. Entrada: el fin de un FEM Runner, o cualquier mensaje para
la última ejecución buena de un modelo. Salida: máximos, reacciones y valores en grupos o puntos, con comprobaciones sencillas
(`max(Von_Mises) < 235e6`) para un nodo Alarm. Sustituye a los Function de informe que repiten casi todos los ejemplos.

**No se añade un nodo «FEM Model»**, que sí estaba en la primera idea: con la pestaña, el modelo ya no forma parte del flujo.

**Viento y CFD.** `cfd_wind`, `flood` y `wind` siguen como están. Un modelo del gemelo puede llevar una carga *Wind of OpenFOAM* sobre un grupo,
que usa las presiones guardadas por un nodo `cfd_wind` (lo que hoy se ajusta en FEM Runner). Llevar el CFD entero a la pestaña, con su
geometría, su malla y sus direcciones, sería un diseño posterior.

## 9. Dónde se guarda

### 9.1 Bucket

```
org_data/org_<org>/group_<group>/digitalTwin_<dt>/fem/<modelId>/
    source/<hash>/<archivo>          el archivo original
    mesh/<hash>/mesh.json.zst        la malla y sus grupos
    mesh/<hash>/summary.json         tipos, tamaños, calidad, grupos
    mesh/<hash>/preview.glb          el dibujo de la malla
    versions/<n>/data.json           los datos
    versions/<n>/symbols.glb         el dibujo de apoyos y cargas
    runs/<jobId>/                    los resultados (formato 3) y result.json
```

Está dentro de la carpeta del gemelo, que ya se borra con él. Las mallas y los archivos van por su hash: varias versiones comparten la
misma, y se borran cuando ninguna la usa.

### 9.2 Base de datos (`platform`)

```sql
CREATE TABLE platform.fem_model (
	id              uuid PRIMARY KEY DEFAULT uuidv7(),
	digital_twin_id uuid         NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
	account_id      uuid         NOT NULL REFERENCES platform.account(id),
	name            varchar(40)  NOT NULL,            -- [A-Za-z0-9_-], el que usan los nodos
	title           varchar(190) NOT NULL DEFAULT '',
	origin          varchar(20)  NOT NULL,            -- json, gid, scene, cad, med, pipeline
	draft           jsonb,                            -- los datos sin guardar
	draft_base      integer,                          -- la versión de la que parte
	draft_by        varchar(190) NOT NULL DEFAULT '',
	current_version integer      NOT NULL DEFAULT 0,
	created         timestamptz  NOT NULL DEFAULT now(),
	updated         timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (digital_twin_id, name)
);

CREATE TABLE platform.fem_model_version (
	fem_model_id uuid         NOT NULL REFERENCES platform.fem_model(id) ON DELETE CASCADE,
	version      integer      NOT NULL,
	account_id   uuid         NOT NULL REFERENCES platform.account(id),
	state        varchar(20)  NOT NULL,               -- preparing, valid, invalid, failed
	source_hash  varchar(64)  NOT NULL DEFAULT '',
	mesh_hash    varchar(64)  NOT NULL DEFAULT '',
	data_hash    varchar(64)  NOT NULL DEFAULT '',
	summary      jsonb        NOT NULL DEFAULT '{}'::jsonb,  -- nodos, elementos, estimación
	problems     jsonb        NOT NULL DEFAULT '[]'::jsonb,  -- [{path, message, level}]
	note         varchar(500) NOT NULL DEFAULT '',
	created_by   varchar(190) NOT NULL DEFAULT '',
	created      timestamptz  NOT NULL DEFAULT now(),
	PRIMARY KEY (fem_model_id, version)
);

ALTER TABLE platform.fem_job
	ADD COLUMN fem_model_id      uuid REFERENCES platform.fem_model(id) ON DELETE SET NULL,
	ADD COLUMN fem_model_version integer,
	ADD COLUMN parameters        jsonb   NOT NULL DEFAULT '{}'::jsonb,
	ADD COLUMN pinned            boolean NOT NULL DEFAULT false;
```

Las ejecuciones son las filas de `fem_job`, sin otra tabla. Las dos nuevas van en `ACCOUNT_PARENTS`, y el cambio, en una entrada de
`SCHEMA_CHANGES`.

Qué ejecución muestra cada diapositiva se guarda junto a sus resultados (`run.json`, con modelo, versión, parámetros y trabajo). Es lo que
permite el aviso de resultados anteriores, también en un gemelo descargado y cargado en otro sitio.

### 9.3 Trabajos sin modelo

Los que llegan con el modelo en el mensaje siguen borrando su entrada al terminar, salvo con *Keep as FEM model* (§4.4). Así no crece el bucket
de los gemelos actuales.

## 10. API (admin_api, componente `femModel`)

| Ruta | Qué hace | Rol mínimo |
|---|---|---|
| `GET /fem_models/:groupId/:digitalTwinId` | la lista | Viewer |
| `GET /fem_model/:groupId/:femModelId` | un modelo, sus versiones y su borrador | Viewer |
| `GET /fem_model_data/:groupId/:femModelId/:version` | los datos y URL firmadas de los dibujos y el resumen | Viewer |
| `GET /fem_model_download/:groupId/:femModelId/:version` | URL firmada de la versión completa | Editor |
| `POST /fem_model/:groupId/:digitalTwinId` | crea: nombre y origen; devuelve dónde subir el archivo | Editor |
| `PATCH /fem_model/:groupId/:femModelId` | nombre, título y borrador | Editor |
| `POST /fem_model_version/:groupId/:femModelId` | guarda el borrador como versión (`base`: 409 si ya no es la actual) | Editor |
| `POST /fem_model_mesh/:groupId/:femModelId` | malla otra vez la geometría (`meshing`, `revision`), para el borrador | Editor |
| `POST /fem_model_file/:groupId/:femModelId?revision=&name=&keep=` | otro archivo, con los datos de la plataforma o los del archivo | Editor |
| `POST /fem_model_run/:groupId/:femModelId` | calcula: versión, parámetros, diapositiva | Editor |
| `PATCH`, `DELETE /fem_model_run/:groupId/:jobId` | fija o borra una ejecución | Editor |
| `DELETE /fem_model/:groupId/:femModelId` | borra; con ejecuciones fijadas, `?confirmDataLoss=true` | Editor |

- Cada ruta comprueba que el modelo es de un gemelo del grupo (`middleware/groupOwnership.ts`).
- Un **Viewer** ve la pestaña sin botones de edición. La del pipeline no la ve, pero aquí conviene: es quien revisa los datos. Si el modelo es
  confidencial, §13.
- Los avisos de que una preparación ha terminado van por un subject nuevo, `femmodel.Group_<uid>`, que se añade a `auth_callout`.

## 11. Qué cambia en cada parte

| Parte | Cambio |
|---|---|
| **fem_go_lib** | separar y juntar malla y datos; `faceSets`; resumen y calidad de la malla; el dibujo de un modelo **sin resolverlo**; `gidmodel` desde archivos en memoria; tipo `prepare` en `femgo job`; Gmsh |
| **admin_api** | componente `femModel`, tablas, trabajos por referencia, conservación, turnos de `prepare` |
| **pipelines** | preparar modelos que no sean grandes; FEM Runner con modelo del gemelo; nodo FEM Results; el asistente lee y propone cambios |
| **fem_runner** | leer una versión del bucket, aplicar los parámetros; imagen con Gmsh |
| **frontend** | pestaña (`activeViewer: "fem"`), árbol, formularios, vista 3D; ajustes de los nodos; *FEM results* en el panel 3D Model |
| **auth_callout** | el subject `femmodel` |
| **Archivos** | *Viewer data* (versión 4) y el archivo del asset llevan la versión actual de cada modelo con su origen, sin ejecuciones |

`DigitalTwin3DViewer.tsx` ya pasa de 4000 líneas: la pestaña va en su propia carpeta (`FemModels/`), cargada solo al abrirla, con su propia escena 3D.

## 12. Entregas

Cada una se puede publicar y usar por sí sola.

| # | Contenido | Comprobaciones |
|---|---|---|
| **1. Ver** (programada) | Tablas, bucket, importación de JSON y GiD, pestaña con lista, vista 3D y **todos los datos en solo lectura**; duplicar, descargar, borrar | Los ejemplos de `fem_go_lib`, importados y descargados, dan los mismos resultados. Ninguna clave se queda sin mostrar. `utils/test_platform/run.sh`: una cuenta no ve los modelos de otra |
| **2. Editar y calcular** | Borrador, formularios, versiones, *Check*, *Calculate*, historial, *Show in slide*, aviso de resultados anteriores | Un modelo calculado desde la pestaña da lo mismo que enviado por mensaje. Dos Editores a la vez no se pisan |
| **3. Pipeline** | Parámetros (también tablas), FEM Runner con el modelo del gemelo, cálculos periódicos (§8.1), FEM Results, *Keep as FEM model* | La nave de `riverside_estate` pasa a este esquema y da las mismas cargas y tensiones |
| **4. Mallar** (programada) | Escena `.glb`; CAD con Gmsh; importar de nuevo conservando los datos | Un depósito y una pieza maciza, mallados con dos tamaños, conservan sus datos y convergen al mismo valor |
| **6. Datos sobre la geometría** (§15) | Geometría sin malla, pestaña *Groups*, árbol como el de GiD, escena `.glb` como geometría | §15.5 |
| **5. Más** | Salome `.med`, comparar ejecuciones, herramientas del asistente | Un caso de Salome con grupos, comparado con su solución |

El orden de los programas es GiD, después Blender (escena `.glb`) y por último Salome.

### 12.1 Entrega 1: cómo ha quedado

- `fem_go_lib`: `fem.ViewModel` (dibujo, selecciones, calidad y símbolos de un modelo sin resolver) y el paquete `femmodel` (leer JSON o el
  `.zip` de GiD, separar malla y datos, preparar).
- `admin_api`: componente `femModel`, tablas `fem_model` y `fem_model_version`. Los archivos son `versions/<n>/source/<archivo>`,
  `versions/<n>/{data,view}.json.gz` y `mesh/<hash>/mesh.json.gz`: gzip y no zstd, que el navegador no abre, y un dibujo propio en lugar de
  `.glb`, porque lleva el elemento de cada triángulo. El borrador y las columnas de `fem_job` llegan con las entregas 2 y 3.
- `pipelines` prepara (`flows_manager/fem_model.go`), uno a la vez en cada réplica: la réplica lo pide a admin_api, que se lo da a una sola.
  Si se pierde, se repite hasta 3 veces.
- La pestaña pregunta cada 3 s mientras un modelo se prepara: no hace falta todavía el subject `femmodel`.
- Límites: 256 MB de archivo, y los elementos que quepan en la mitad de la memoria de pipelines (6 kB por elemento). Medido: 215 000 TETRA10,
  5 s y 1,1 GB; 750 000, 17 s y 3,9 GB. Lo mayor irá a `fem_runner` (`prepare`).
- Por encima de 100 000 elementos no se estima la memoria del cálculo: numerar las ecuaciones cuesta varios GB.
- **Falta**: el archivo del asset y *Viewer data* no llevan todavía los modelos; los símbolos de los problemas térmicos y eléctricos no se dibujan
  (sus datos sí se ven).

### 12.2 Entrega 2: cómo ha quedado

- **Borrador**: la fila de versión 0 de `fem_model_version`, una por modelo, con sus archivos en `draft/<revision>/{data,view}.json.gz`. Cada
  cambio le da otra `revision`, y quien envía uno dice sobre cuál lo hizo: si ya no es esa, admin_api responde 409 y la pestaña deja elegir
  entre *Load theirs* y *Keep mine*. Los cambios se envían 1 s después del último; hasta 50 000 elementos pipelines lo comprueba y lo dibuja
  solo, y por encima con el botón *Check*.
- *Save version* convierte el borrador comprobado en la versión siguiente, con una nota. Una con errores se guarda pero no se calcula. De una
  versión anterior se parte con *Edit from this version*. La malla no cambia. Límites: 8 MB de datos y 500 versiones.
- **Datos**: cada valor en su campo, que admite unidades de su magnitud («210 GPa», «20 mm»); los grupos, materiales y secciones se eligen;
  hay formularios para añadir materiales, espesores, perfiles, asignaciones, apoyos, muelles, cargas, casos y combinaciones, y lo demás se
  edita como JSON. Los errores salen en su campo. La lista de cambios entre dos versiones se calcula en el navegador.
- **Avisos** nuevos de la comprobación (`femmodel/doubts.go`): E menor de 1 MPa, tamaño mayor de 5 km, materiales o secciones sin usar y
  un cálculo estático sin cargas.
- **Ejecuciones**: son filas de `fem_job` y sus resultados siguen en `femJobs/<id>/out/`; `fem_runner` descarga la malla y los datos por
  separado y `femgo` los une. Se conservan las 10 últimas, las fijadas y las que muestra una diapositiva; de las demás queda la fila, que
  cuenta para la cuota. Borrar una la oculta, por lo mismo.
- Qué versión muestra una diapositiva va en el `manifest.json` de sus resultados (`run`): viaja con ellos al mover o duplicar la diapositiva.
  Con él, el Viewer avisa cuando el modelo tiene una versión posterior.
- Comprobado: el mismo modelo, entero o en malla y datos, da los mismos resultados (`TestJobModelFiles`); dos Editores a la vez, en
  `utils/test_platform/run.sh` y en los tests de la pestaña.
- **Falta**: la memoria estimada se enseña, pero no se compara con la de las réplicas; el tiempo no se estima; comparar los resultados de dos
  ejecuciones es de la entrega 5.

### 12.3 Grupos: cómo ha quedado

- `fem_go_lib`: clave `groups`; un selector puede nombrar varios grupos (`["Walls", "Base"]`); `on` en los muelles (`k` por m o por m²) y en las
  masas (`mPerLength`, `mPerArea`) reparte lo del grupo entre sus nodos; `thickness` en `properties`; `unilateral` por grado de libertad.
- **GiD**: antes los muelles y las masas de una superficie llegaban repartidos en cientos de muelles de nodos sueltos, y el espesor en una
  sección que compartían varios grupos: no se podían editar. Ahora cada condición del árbol es **un** dato con el nombre de su grupo
  (`deposito_shells`: de 41 kB de datos a 0,5 kB). Los resultados de siete proyectos reales son los mismos (diferencia menor de 1e-10).
- Hay que actualizar el problemtype para que lleguen también los grupos sin condiciones; con el anterior llegan los que las tienen.
- Un grupo cuyos elementos toma en parte otro conserva sus propiedades en *<grupo> (its own)*.

### 12.4 Entrega 4: cómo ha quedado

- **Entradas nuevas**: `.glb`, que malla pipelines con `fem.FromScene`, y `.step`, `.brep` y `.xao`, que malla `fem_runner` con Gmsh. La
  primera malla sale con un tamaño automático; el STEP dice sus unidades y en los otros se eligen.
- **Pestaña *Mesh***: la receta (`femmodel.Meshing`) con formularios. De un CAD, elemento, tamaño general, elementos por círculo y tamaño de
  cada grupo; al hacer clic en las caras, las aristas o los puntos del dibujo se les da nombre (a una cara, también a su sólido), y ese nombre
  es un **grupo**, como los de GiD, de una sola clase. Desde la entrega 2 de §15 se hacen al dar cada dato.
  De una escena, qué es cada objeto, su espesor y su tamaño. Lo demás (zonas refinadas, materiales), como JSON.
- ***Mesh again* e *Import again*** hacen el borrador. Los datos se conservan por el nombre de su grupo; los que mallador y archivo dieron
  y nadie cambió pasan a los nuevos. Un grupo que ya no está sale en *Data*, con los datos que lo nombran, para darlos a otro. Los que
  nombraban nodos por su número no se pueden conservar: quedan como un grupo que falta. Al traer un proyecto de GiD o un JSON se puede
  elegir también *Those of the file*.
- **Grupos de aristas y de puntos**: la malla da sus líneas (`lines`) y sus nodos (`nodes`). Admiten apoyos, fuerzas en sus nodos y un tamaño
  propio de los elementos, y las aristas una **carga por longitud** (`{"on": <grupo>, "per": "length", "qz": …}`), que no depende de la malla:
  una fuerza en cada nodo suma más cuantos más nodos hay. Una fuerza o un apoyo en un solo punto de un sólido da ahí una tensión que crece al
  refinar. Los modelos mallados antes no tienen sus aristas ni sus puntos hasta que se mallan otra vez.
- **Un apoyo enseña solo los grados de libertad que tienen los nodos de su grupo** (`dofs` del resumen): los de un sólido no giran. Lo que les
  falta a muchos nodos se dice una vez, y no una por nodo.
- **Las caras se encuentran en un archivo corregido** (y las aristas y los puntos) por dónde están en la caja de la geometría y su tamaño: su número cambia de uno a otro. Si
  la pieza cambia mucho de proporciones, alguna puede no encontrarse, y se avisa como grupo que falta.
- Mientras se malla no se editan los datos. Si falla, el borrador conserva la malla y los datos de antes.
- **`prepare`**: tipo de trabajo de `fem_runner`, de 15 minutos como mucho, con sus turnos aparte. No se puede enviar por `POST /fem_job`,
  no cuenta como cálculo del modelo y en *Tasks* sale como *preparation of a FEM model*. pipelines le pasa lo que no le cabe en memoria.
- Un `TETRA10` mayor que la curva que tiene al lado se dobla y no se puede calcular: se le ponen los bordes rectos y un aviso dice cuántos hay
  y cómo evitarlo (menos tamaño ahí, o más elementos por círculo). Los STEP se mallan en mm.
- **Tablas**: `meshing`, `task` y `job_id` en `fem_model_version`. El archivo de un borrador va en `draft/<revision>/source/`. Las mallas que
  no usa ninguna versión se borran al guardar o descartar.
- Comprobado en `fem_go_lib` con dos tamaños, conservando los datos: un depósito (4010 y 16 576 elementos), 3,142e-6 y 3,182e-6 m; una placa con
  agujero (unos 1570 y 4300 `TETRA10`), 1,1693e-6 y 1,1725e-6 m.

La 1 resuelve lo principal, ver qué se calcula, y no toca nada de lo que ya funciona. La prueba de los nombres en STEP (§7.3) conviene
hacerla durante la 1 o la 2: si sale mal, cambia la entrega 4.

### 12.5 Entrega 3, primera parte: cómo ha quedado

**Parámetros** (§4.3; `fem/parameters.go`, `FORMAT.md` §3.2).

- `"{{param.nombre}}"` ocupa el sitio entero de un valor. Sin valor en el cálculo se usa el de por defecto, también al comprobar, dibujar
  y ejecutar con `femgo run`. Un marcador de un parámetro que no existe es un error; un parámetro que nadie usa, un aviso.
- En la pestaña *Data*, el botón `{ }` junto a un número lo convierte en parámetro, con su unidad; otra vez, vuelve a ser fijo. La sección
  *Parameters* cambia su nombre (en todos sus sitios), etiqueta, unidad, valor por defecto y límites.
- *Calculate* pide los valores. Varios con comas (`10, 20, 30`) se calculan como un estudio paramétrico en un solo trabajo, con un paso
  por valor (500 cálculos como mucho). El historial dice los valores de cada ejecución y *Repeat* la repite con los mismos.

**FEM Runner con un modelo del gemelo** (`modelSource: "twin"`).

- Se elige el modelo por su nombre, y su versión: la última sin errores, o una fija. Cada parámetro toma un valor, una lista (estudio) o el
  campo de un topic (`{{dev2pdb_1.speed|0}}`). `payload.parameters` de un mensaje va por delante de los del nodo.
- El nodo manda `{femModel: {name, version}, parameters}` a `POST /fem_job/:groupId`; la malla no viaja por NATS. admin_api comprueba los
  valores con los que declara la versión: uno desconocido o fuera de límites no se calcula, y la salida 0 dice cuál.
- Los mensajes llevan `payload.run = {model, version, parameters}`. Las ejecuciones del nodo salen en *Calculations* del modelo.
- Con un mensaje nuevo mientras calcula, además de cancelar o esperar, puede **no calcularse** (`onNew: "skip"`), para los periódicos (§8.1).

### 12.6 Entrega 3, segunda parte: cómo ha quedado

**Informe de cada cálculo** (`fem/report.go`, `FORMAT.md` §7.9). Los Parquet del visor no tienen ni los grupos del modelo ni sus
reacciones, así que cada trabajo *viewer*, *solve* o paramétrico deja además `out/report.json`, pequeño sea cual sea el modelo: el mínimo y
el máximo de cada resultado en el modelo y en cada grupo (con su nodo o elemento, instante, combinación o punto del estudio), las
reacciones, y las historias de un transitorio. Los cálculos anteriores a esta versión no lo tienen: hay que repetirlos.

**Nodo FEM Results** (`nodes/femResultsLogic.go`). Solo lee, así que también puede estar en una pestaña View.

- De qué cálculo: el del mensaje (el final de un FEM Runner, su salida 2) o el último con resultados de un modelo del gemelo
  (`GET /fem_model_last_run/:groupId/:digitalTwinId?model=&version=`), con cualquier mensaje.
- Qué valores: nombre, resultado (`uz`, `vonMises`, `My`, `reaction fz`…), grupo, qué se toma (máximo, mínimo, mayor en valor absoluto o su
  historia), escala y, si se quiere, una comprobación (`<`, `<=`, `>`, `>=`) con su límite.
- Salida 0: `payload.values`, `where`, `checks`, `ok`, `series` y `run`. Salida 1: el mismo mensaje cuando una comprobación no se cumple.

**Tablas en el tiempo.** En *Data*, *Functions of time* añade una tabla con sus dos columnas pegadas de una hoja de cálculo, y *Parameters* la
convierte en parámetro; se ve su curva. *Calculate* admite otra tabla para ese cálculo, y el nodo FEM Runner también. En *Output* se añaden
las historias de un transitorio, que son las que FEM Results da como serie.

**Cálculos periódicos** (§8.1). Inject (cada 6 h) → Weather o Function (`payload.parameters`) → FEM Runner (modelo del gemelo) → salida 2 →
FEM Results (una historia) → Rainflow (`payload.series.<nombre>`) → Alarm. Con un modelo del gemelo, lo que propone el nodo es no calcular el
nuevo mientras sigue el anterior. `payload.run.at` dice cuándo se pidió el cálculo, y `payload.run.parameters` con qué valores.

### 12.7 Entrega 3, tercera parte: cómo ha quedado

***Keep as FEM model*** (§4.4; `femModelKept.ts`, ajuste `keepModel` del FEM Runner). Con un nombre en ese ajuste, el modelo que el nodo envía (del
mensaje o del FEM JSON del nodo, tipos *viewer* y *solve*) se guarda en la pestaña, marcado *Made by the pipeline*.

- Solo se lee: ni borrador, ni otra malla, ni otro nombre (409 en admin_api, y la pestaña no lo ofrece). Se puede calcular, descargar,
  duplicar (la copia ya es editable) y borrar; si se borra, el siguiente mensaje lo crea otra vez.
- Hay versión nueva solo cuando el modelo no es el de la última, por su hash. Quedan las 10 últimas y las de los cálculos que conservan sus
  resultados; las demás se borran al terminar un cálculo.
- Un modelo del mensaje puede declarar **parámetros**, con sus valores en `payload.parameters`: la versión no cambia y cada mensaje es un
  cálculo de ella. Aquí un valor por parámetro: una lista (estudio) solo la admite un modelo del gemelo.
- Un nombre que ya tiene un modelo de un Editor rechaza el trabajo: no se escribe encima.
- Un estudio (`payload.study` y `payload.points`, o la evolución de las presiones de un LES) tiene un modelo por punto y no se guarda.

**La nave de `riverside_estate`.** El pórtico, que resolvía un Function con `fem.Solve`, es ahora Function → FEM Runner (*Keep as FEM model*
`warehouse_frame`, con sus cuatro cargas como parámetros) → FEM Results → informe. La piel de láminas con las presiones de OpenFOAM se guarda como
`warehouse_openfoam`, con la carga de cada elemento, y FEM Results da sus desplazamientos y tensiones. `runner/` comprueba que el pórtico da lo mismo
que con las cargas escritas como números, con viento del oeste y del este. El momento máximo sale un 0,1 % mayor que antes porque el informe
lo busca a lo largo de la barra (está a 7,48 m del pie) y el Function solo miraba los extremos.

Con esto termina la entrega 3. Queda para después que un modelo de la pestaña lleve las cargas de un `cfd_wind` (§8): hoy se ponen sobre
el modelo del mensaje.

## 13. Decidido el 2026-12-31

| # | Pregunta | Respuesta |
|---|---|---|
| 1 | ¿Ve un Viewer los datos del modelo? | Sí, sin poder descargarlo |
| 2 | ¿Cuántas ejecuciones se guardan? | 10 por modelo, más las fijadas y las que se muestran |
| 3 | ¿Límite de espacio por organización? | Al principio solo enseñar cuánto ocupa |
| 4 | ¿Poner nombre a caras en la vista 3D, si el CAD no los trae? | Decidirlo con la prueba de §7.3 |
| 5 | ¿Programa principal para la entrega 4? | GiD, después Blender y por último Salome |

## 14. Fuera de esta propuesta

Dibujar o modificar geometría; asignar datos seleccionando nodos sueltos; optimización; el preproceso del CFD en la pestaña (§8); parámetros que
cambian la geometría.

## 15. Los datos sobre la geometría, como en GiD (2027-01-01)

Pedido por el usuario tras probar la importación de un `.step`: que no se malle solo y que los datos se den como en el problemtype `femgo`.

### 15.1 El recorrido

1. **Importar** la geometría: se ve la del archivo, sin malla.
2. **Dar los datos** sobre ella: puntos, líneas, superficies y volúmenes. Cada dato nuevo crea su grupo.
3. **Mallar**, con un botón.
4. **Calcular**, que solo se puede con malla.

Cambiar un dato después de mallar no obliga a mallar otra vez: el grupo se busca en la malla que hay. Cambiar los tamaños, o dar
Properties a partes que no las tenían, sí. Lo que llega mallado (GiD, JSON) no tiene geometría: usa el mismo árbol sobre sus grupos.

### 15.2 El árbol

Como el del problemtype, con sus nombres: **Properties** (Bars, Shells, Membranes, Line hinges, Solids, Materials, Sections), **Constraints** (Fix,
Elastic), **Masses** y **Loads** (Point, Bar, Shell, Pressure on solids, Temperature change, Self weight…). En cada opción: se rellenan los
valores, se elige entre puntos, líneas, superficies o volúmenes (solo lo que GiD admite ahí), se seleccionan en el dibujo y *Ok*. El grupo se
llama como la opción, con un número (*Fix constraints 1*), y se puede renombrar; también se puede elegir uno que ya existe. Una prueba compara
el árbol con el del problemtype.

El **tipo de elemento sale de Properties**: una superficie en *Shells* se malla con láminas y un volumen en *Solids* con tetraedros. En *Mesh*
quedan solo los tamaños. Una lámina unida a un sólido por una arista queda articulada ahí: se avisa.

### 15.3 La pestaña *Groups*

La lista de los grupos, cada uno con sus datos. Al pulsar uno se ve en el dibujo. Los grupos se crean y cambian desde las opciones del árbol.

### 15.4 Escenas `.glb`

La malla de Blender hace de geometría: las superficies y las líneas se deducen por el ángulo entre triángulos. En formas suaves salen peor, y un
perfil que pasa a ser una barra conserva su línea, no sus caras.

### 15.5 Entregas

| # | Contenido |
|---|---|
| **1** (programada) | CAD sin malla, botón *Mesh*, selector *Geometry / Mesh*, pestaña *Groups*, casillas *Loads* y *Supports* separadas |
| **2** (programada) | Árbol de GiD con Properties, Constraints, Masses y Loads, y grupos automáticos |
| **3** (programada) | El resto del árbol; barras, láminas y sólidos en un mismo modelo según Properties |
| **4** (programada) | La escena `.glb` como geometría |

### 15.6 Entrega 1: cómo ha quedado

- **Estado `geometry`** (*No mesh yet*) de una versión. `prepare` con `"geometry": true` lee el CAD y solo lo dibuja: los triángulos de sus
  superficies y, bajo los de un sólido, una costra muy fina de tetraedros, para que los grupos, los apoyos y las presiones se dibujen con el
  mismo código y con su sentido. La malla guardada lleva `geometry.unmeshed`, y `go.fem` no la calcula; admin_api tampoco la encola.
- **Grupos sin Gmsh**: `geometry.groups` dice de qué partes es cada grupo. Hacer, cambiar, renombrar o quitar uno los busca en la malla que
  hay (la dibujada o la de verdad) y no la hace de nuevo. Va en el borrador (`PUT fem_model_draft` con `meshing`), con sus datos y su *Undo*.
- **Pestaña *Groups***: *New group* (superficies, líneas, puntos o volúmenes), *Its parts*, renombrar (también en los datos y en los tamaños que lo nombran) y
  quitar. Los grupos que trae un `.xao` no se quitan ni
  se renombran.
- **Selector *Geometry / Mesh*** en los modelos de un CAD; *Mesh* no se puede elegir hasta que la haya. *Mesh* conserva todos los datos.
- *Import again* de un CAD vuelve a la geometría, con los datos en sus grupos. Se puede guardar una versión sin malla.
- Los modelos de CAD mallados antes no tienen `geometry.groups`: se ven y se calculan igual, y lo tienen al mallarlos otra vez.
- Comprobado en el navegador con un `.step` y Gmsh: importar, dar un apoyo y una presión sobre la geometría, y mallar.

### 15.7 Entrega 2: cómo ha quedado

- **El árbol** (`treeOptions.ts`, la lógica; `DataTree.tsx`, la interfaz) sustituye en *Data* a Materials, Sections, Assignment, Supports y
  Loads. Tiene los contenedores de `femgo` con sus opciones, nombres y campos. *Analysis* queda delante; *Contacts*, los casos, las funciones y
  *Output* quedan detrás, como estaban, hasta la entrega 3.
- **Un dato nuevo**: se abre la opción, se eligen *Points*, *Lines*, *Surfaces* o *Volumes* (solo lo que GiD admite en ella y tiene la
  geometría), se pulsan en el dibujo y *Ok*. El grupo se llama como la opción con el primer número libre (*Fix constraints 1*) y se puede
  renombrar, o elegir uno que ya hay. El dato y su grupo van en el mismo cambio, y *Undo* quita los dos.
- **Cambiar un dato**: el mismo formulario; *Its surfaces* cambia las partes de su grupo. *All values* enseña cada valor por separado, para
  ponerle un parámetro o verlo como JSON.
- **No se pierde nada**: un dato solo se abre con su formulario si al guardarlo sin cambios queda igual. Si tiene algo que los campos no dicen, se
  conserva, y si no se puede, se enseña por sus valores. Lo que ninguna opción toma está en *Others*.
- **Borrar un dato** borra también su grupo si tiene el nombre automático, se hizo aquí y nada más lo nombra ni le da tamaño.
- **Modelos de GiD y JSON**: el mismo árbol, sobre los grupos que traen. Un Viewer solo ve lo que hay.
- **Las opciones que el modelo no puede usar** lo dicen: en un sólido, *Shells* avisa de que sus elementos son sólidos. El tipo sigue en
  *Mesh*, *Elements*, hasta la entrega 3.
- **Pestaña *Groups***: bajo cada grupo estaban las opciones que puede tomar, con el mismo formulario (se quitaron después, §15.9). *New group* hace uno sin datos, por
  ejemplo para darle un tamaño de malla.
- **Comparación con GiD**: `gidTree.py` saca de `femgo.spd` las opciones, sobre qué se dan y sus campos (`gidTree.json`), y una prueba falla si
  al árbol le falta alguno. Tras cambiar el problemtype se ejecuta otra vez. Aún sin formulario: rótulas plásticas, plasticidad de
  las láminas y endurecimiento; si el modelo las trae, se conservan.

### 15.8 Entrega 3: cómo ha quedado

**Barras, láminas y sólidos en un mismo modelo** (`femmodel/assign.go` de `fem_go_lib`)

- **Solo se malla lo que tiene Properties**: un volumen con *Solids*, con tetraedros; una superficie con *Shells* o *Membranes*, con triángulos; una
  línea con *Bars*, con barras (una biela o un cable, con una sola de punta a punta). Un archivo puede tener solo líneas.
- **Lo que no tiene Properties** se ve en gris (*Without elements*) y se puede elegir. Al importar, los volúmenes ya las tienen, con S275; las
  superficies sueltas, no.
- **Donde se tocan comparten nodos**: un volumen, una lámina que se apoya en él y una línea se unen al leer el archivo. Con sólidos cuadráticos,
  cada triángulo de seis nodos da cuatro láminas y cada arista dos barras.
- **Una lámina o una barra que llega a un sólido queda articulada**, porque sus nodos no giran, y se avisa. Si solo se apoya ahí, es un mecanismo
  y no se puede calcular. Para empotrarla, se da *Shells* también a la superficie del sólido sobre la que está.
- **Dar Properties a otras partes después de mallar** deja el modelo sin calcular, con el aviso *The mesh is not that of these data* y el botón
  *Mesh it again*.
- **Pestaña *Mesh***: los tamaños, y si los sólidos son cuadráticos o lineales.
- **Formato**: la malla con varios tipos lleva `elemTypes` (`{"SHELL3D": [primero, cuántos, …]}`; `FORMAT.md` §4.5). `geometry.meshed` dice qué partes se
  mallaron, y `geometry.bare`, las que no, solo para dibujarlas.

**El resto del árbol** (`treeOptions.ts`; `treeSettings.ts` para lo que es de todo el modelo)

- El orden es el de GiD: Problem, Properties, Constraints, Masses, Loads, Contact, Load cases, Combinations, Time functions, Analysis y Output.
- **Contact**: cada par, en un formulario, con sus superficies (un grupo, o pulsadas en el dibujo, que hacen *Contact surface 1*…) y sus valores. En
  GiD las superficies se dan aparte y nombran su par; en los datos van dentro de él, y aquí también.
- **Combinations**: las cuatro de EN 1990 son casillas. Las otras, por sus factores: `G: 1.35, Q: 1.5`.
- **Problem, Analysis y Output** son campos siempre a la vista, que cambian al elegir o al salir de ellos. Solo se ven los que el análisis
  admite. Al cambiar de tipo se van los que solo eran del anterior y se ponen los que el nuevo necesita (*Time step*, *Steps*). Lo que no tiene
  campo se conserva y se ve debajo.
- **Output**: los instantes con resultados completos, cada tantos pasos, y las historias. Las casillas de GiD que quitan resultados no están:
  en la plataforma se elige qué se ve al verlo.
- **Rótulas plásticas** en *Bars*. La **plasticidad** está en *Shells* y *Solids*, y no en el material como en GiD, porque en los datos es de las
  Properties.
- No están *Gravity* de Problem (se da en cada carga de peso) ni *Calculation* (es del programa de GiD).
- La comparación con `femgo.spd` cubre ahora todo el árbol.

Comprobado en el navegador con un `.step` de un bloque, una lámina de pie sobre él, una línea suelta y otro bloque: dar las propiedades, un
apoyo, una carga de barra y un contacto, mallar, añadir la barra y mallar otra vez.

### 15.9 Entrega 4: cómo ha quedado

Un `.glb` se importa como un CAD: primero la geometría, sin malla (*No mesh yet*); sobre ella, los datos y sus grupos; después, *Mesh*. No necesita
Gmsh ni fem_runner: lo prepara pipelines.

- **La geometría es la idealizada** (`FORMAT.md` §13), no las caras del objeto de Blender (`femmodel/scene.go`): de una barra, su línea y sus extremos;
  de una placa o una lámina, su superficie media; de un sólido, su volumen y las superficies que lo limitan; de un bloque rígido, un punto con su masa.
- **Superficies y líneas**: una superficie acaba donde los triángulos giran más de 40°; una línea, donde acaba o se corta una superficie, y en sus
  esquinas. En los sólidos se toman del objeto dibujado, no de sus tetraedros. Las superficies de menos de dos diezmilésimas del objeto, que deja la malla en
  los cantos redondeados, se unen a la de al lado.
- **Qué es cada objeto** se ve y se cambia en *Mesh* (barra, lámina, sólido, bloque rígido o fuera), y *Update the geometry* la dibuja otra vez sin mallarla
  (`POST fem_model_mesh` con `geometry: true`). Aquí el tipo de elemento sale de ahí y no de Properties, que vienen hechas con los materiales y los
  espesores de la escena: dar *Bars* a una línea que no es de una barra, o *Shells* a una superficie de un sólido, lo dice.
- **Los grupos** (`meshing.scene.groups`) se buscan en cada malla por su sitio, con más holgura que en un CAD, porque las partes se miden en la malla. Lo que
  deja de existir, por ejemplo la cara de un sólido que pasa a ser un bloque rígido, se dice para dar sus datos a otro grupo.
- Una escena que solo tiene bloques (el cubo con el que empieza Blender) se toma como sólidos, y lo avisa: como bloques rígidos no quedaría nada que
  calcular. Si se pide que sean rígidos, se rechaza.
- Los tamaños de la malla siguen siendo por objeto. Un grupo de una escena no tiene tamaño propio.
- Las barras se dibujan gruesas y con su color en *Geometry*, también las de un CAD. Los desfases de las uniones, elemento a elemento, van plegados en
  *Of the mesh, element by element*.

Comprobado en el navegador con una mesa de Blender: importar, pasar el bloque de encima a sólido, apoyar las cuatro patas por sus puntos, el peso, mallar
y calcular.

**Después de probarla** (1 de enero de 2027):

- **Material por defecto**: el de una escena cuyo nombre no dice cuál es se toma como S275, igual que en un CAD, y un aviso lo dice. Lo que el mallador no supo
  (*Still to give*, por ejemplo el espesor de una superficie) solo se muestra en *Mesh* mientras el modelo tiene errores.
- **Un borrador sin cambios desaparece**: al acabar de prepararlo, admin_api lo compara con la última versión (fichero, malla, receta y datos), y si es igual lo
  borra (`keepPrepared`). Aceptar un formulario sin cambiar nada no hace borrador. Uno que parte de una versión anterior se queda: sirve para volver a ella.
- *Versions* dice también cuándo cambió la malla, aunque los datos sean los mismos.
- **La cámara** se queda donde está al cambiar datos o mallar de nuevo; solo se encuadra con otro modelo, con *Fit* o si el tamaño cambia más de una décima parte.
- **El ratón** es el del panel *3D Model* (`orbitMouseButtons`): izquierdo, desplazar; central, girar; derecho o rueda, acercar.
- ***Save and calculate***, en *Calculations*: con un borrador, lo guarda como versión y calcula esa versión en un solo paso. Si el cálculo no se acepta (por
  ejemplo, no hay fem_runner), la versión queda guardada. Con errores o sin malla, dice qué falta.
- ***Groups* solo enseña** los datos de cada grupo: se dan y se cambian en *Data*. Ahí se sigue haciendo el grupo, cambiando sus partes y su nombre, o borrándolo.
- **Las opciones con datos** se ven en negrita, con su número en azul.
- **Sin parpadeos** al cambiar un dato, mallar o guardar: el lienzo no cambia de tamaño (el aviso de que el dibujo va por detrás está encima, y solo sale si
  tarda), los colores llegan con la malla, y los datos y los avisos de antes se ven hasta que están los nuevos.
- ***Ok*, *Cancel* y borrar cierran el dato** y deja de resaltarse en el dibujo.
- **El botón `{ }` junto a cada número de los formularios** lo hace parámetro, con lo escrito como valor por defecto, o lo vuelve a dejar fijo. El parámetro se
  crea con *Ok*, y se borra cuando ningún valor lo usa. No lo tienen la gravedad, las rpm ni la densidad del líquido: lo que se guarda se calcula con ellos. El
  botón que enseña los valores uno a uno se llama *All values* (antes *Parameters*, que parecía crear uno).
