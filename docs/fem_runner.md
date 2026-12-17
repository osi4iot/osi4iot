# `fem_runner`: cálculos FEM largos en una cola (entrega 10)

Diseño aprobado el 2026-12-17. Completa la sección 14 de
[`formato_resultados_fem.md`](formato_resultados_fem.md) (14.11, «Estudios largos») y se apoya en la
[arquitectura multi-cuenta](arquitectura_cuentas.md).

## 1. El problema

Hoy todo cálculo FEM ocurre dentro de pipelines, de forma síncrona:

- un script (`fem.Solve`, `fem.ToViewer`, `fem.ParametricModel`…) tiene el timeout del nodo Function: 5 s por defecto,
  10 como mucho;
- un agente (`fem_solver__solve`) tiene 60 s, 5 min para un transitorio explícito;
- el resultado vive en memoria hasta que `fem.SaveToSlide` lo sube.

Un estudio de cien puntos no lineales, un modelo de sólidos de un millón de grados de libertad o un ROM con muchos casos
no caben ahí. Además ocupan la memoria y la CPU que necesitan los flujos de todos.

## 2. Decisiones tomadas

| # | Decisión |
|---|---|
| 1 | Un servicio propio, `fem_runner`, con una cola de JetStream. Tantas réplicas como hagan falta. |
| 2 | **Un trabajo lo calcula entero una sola réplica.** El paralelismo es el de sus CPU: el ensamblado, MUMPS con varios hilos y, en un estudio, varios puntos a la vez. |
| 3 | **S3 es la única fuente de verdad de los resultados.** El frontend los descarga desde la diapositiva. |
| 4 | Réplicas **compartidas** por todas las cuentas, con cuotas, y réplicas **exclusivas** para las cuentas grandes. |
| 5 | El consumo de cada trabajo se guarda en la base de datos por cuenta, organización, grupo y asset. |
| 6 | **La cuota se mide en segundos de CPU** al mes. Superada, **se rechaza** el trabajo. |
| 7 | Los resultados se escriben en **partes de 50 MB como mucho**, que se suben a medida que se crean. |
| 8 | **Reinicio**: un trabajo interrumpido por algo ajeno al cálculo (corte de luz, reinicio del nodo) sigue desde donde iba, o desde un punto cercano. |
| 9 | **Resultados parciales visibles** mientras se calcula. |
| 10 | Lanzan trabajos los **scripts de los pipelines**, los **agentes del chat** (`fem_solver`) y un **botón del frontend**. |
| 11 | **Duración máxima**: 1 h en las réplicas compartidas y 24 h en las exclusivas, configurables. |
| 12 | Los **transitorios con variables** y el reinicio desde el estado interno de un cálculo van a la **entrega 11**. |
| 13 | En el pool compartido, como mucho **6 trabajos por organización y 2 por grupo** (en cola y en curso), configurables al crear la organización. |
| 14 | La entrada de un estudio es la **lista de modelos**, comprimida. Un modelo base con sustituciones, más adelante si el tamaño lo pide. |
| 15 | El proceso hijo escribe las partes en el **disco temporal** de la réplica y el runner las sube. |
| 16 | **Sin prioridades** en la cola por ahora: orden de llegada. |
| 17 | Al terminar, además del nodo FEM job y del frontend, un **aviso en el chat** del usuario que lanzó el trabajo. |

Los modelos pequeños se siguen calculando en el script o en el agente, como hoy. El runner es para lo que no cabe.

## 3. Piezas

```
 script ─┐                       ┌──────────────── fem_runner (réplicas) ─────────────────┐
 agente ─┼─► admin_api ─► JetStream FEM_JOBS ─► consumidor ─► proceso hijo femgo job ─► S3
 botón  ─┘   (permisos,          (femjobs.shared.<org>     (uno a la vez)   (MUMPS, N hilos)   partes de ≤ 50 MB
             cuota, S3)           femjobs.pool.<pool>.<org>)        │                          manifest.json
                 ▲                                                  ▼
                 └──── estado (KV FEM_JOBS) y eventos femjob.Group_<uid>.Job_<id> ──► nodo «FEM job», frontend
```

| Pieza | Qué hace | Dónde |
|---|---|---|
| fem_go_lib | Ejecuta un trabajo desde un directorio de entrada; escribe los resultados por partes; informa del progreso; sabe continuar un estudio a medias | `femgo job`, paquetes `fem` y `results` |
| `images/fem_runner` | Toma trabajos de la cola, lanza el proceso hijo, mide CPU y memoria, sube las partes, informa del estado | servicio nuevo en Go |
| admin_api | Única entrada de trabajos: permisos, cuota, entrada en S3, publicación en la cola; registro, consumo y cuotas | componente `femJob` |
| pipelines | `fem.Submit`, `fem.Job` y `fem.Cancel` en los scripts; nodo **FEM job**; herramientas del agente | `function_library`, `nodes` |
| frontend | Botón de cálculo, lista de trabajos con progreso, resultados parciales en la diapositiva | panel 3D Model, pestaña Files |
| auth_callout | Permisos de los subjects nuevos | `auth_model.go` |
| CLI | Despliegue de las réplicas compartidas y de los pools exclusivos | `internals/services` |

## 4. El trabajo

### 4.1 Tipos

| `kind` | Entrada | Salida |
|---|---|---|
| `viewer` | un modelo y las opciones de `fem.ToViewer` (también `superposition`) | un conjunto de resultados en la diapositiva |
| `parametric` | `study`, `points` (o solo el estudio: los puntos los da `fem.Points`) y un generador de modelos (4.3) | la secuencia de `fem.ParametricModel` |
| `reduced` | los casos de `fem.ReducedModel` | los campos del ROM y su `rom` |
| `solve` | un modelo | el `Result` de `fem.Solve`, como JSON en S3, sin visor (para los agentes y los scripts que solo quieren números) |

### 4.2 El mensaje

La entrada nunca va en el mensaje de NATS (1 MB como mucho): admin_api la deja en S3 y el mensaje lleva su clave.

```json
{
  "jobId": "fj_01J…", "kind": "parametric",
  "input": "org_data/org_3/group_12/femJobs/fj_01J…/input.json.zst",
  "target": { "digitalTwinId": 41, "slide": "slide-7", "fem": "hall" },
  "origin": { "source": "pipeline", "orgId": 3, "groupId": 12, "assetId": 88, "digitalTwinId": 41,
              "nodeUid": "…", "userName": "…" },
  "limits": { "maxSeconds": 3600, "maxMemoryMB": 16000 },
  "submittedAt": "2026-12-17T10:00:00Z"
}
```

- `target` es opcional: sin él, los resultados quedan en la carpeta del trabajo y el flujo decide (por ejemplo,
  `fem.SaveToSlide` de lo que ya está en S3, sin volver a subirlo).
- `origin.assetId` es el asset del gemelo. Con `accountId` cuando existan las cuentas.

### 4.3 Estudios: los modelos de cada punto

En `fem.ParametricModel` el script genera un modelo por punto. Enviar cien modelos enteros es mucho cuando solo cambian
unas cargas. Hay dos formas:

1. **Lista de modelos**: la de hoy, `[{parameters, model}]`, comprimida en `input.json.zst`. Sirve siempre.
2. **Modelo base con sustituciones**: un modelo y, por variable, las rutas que cambia:
   `{"p_int": [{"path": "chambers[0].p"}], "w_side": [{"path": "loads[1].p", "factor": -1}]}`. Es más corto, pero solo
   vale para lo que es un número del modelo.

En esta entrega, **la 1** (decisión 14). La 2, si el tamaño lo pide.

## 5. El flujo

1. **Envío.** Script, agente o botón llaman a admin_api (`POST /fem_jobs/:groupId`; pipelines con su cuenta de servicio,
   como en `SaveToSlide`). admin_api:
   - comprueba el permiso (Editor del grupo; un agente, el del usuario que pregunta);
   - comprueba la cuota del mes (6.2) y los trabajos en cola y en curso de la organización y del grupo (6.3);
   - escribe la entrada en S3, crea la fila del trabajo (`queued`) y publica en la cola de su pool;
   - responde `{jobId}` o el motivo del rechazo.
2. **Cola.** Stream `FEM_JOBS`, retención *WorkQueue*. Un consumidor *pull* por pool: el compartido filtra
   `femjobs.shared.>` y cada pool exclusivo `femjobs.pool.<pool>.>`. Cada réplica pide un trabajo (`Fetch(1)`) y no pide
   otro hasta acabar.
3. **Cálculo.** La réplica:
   - marca el trabajo `running` en el KV y en la base de datos;
   - descarga la entrada y lanza `femgo job <dir>` como **proceso hijo**, con los hilos de MUMPS y de Go iguales a las CPU
     del contenedor y su límite de memoria;
   - mientras el hijo vive, llama a `InProgress()` cada 30 s (`AckWait` de 2 min);
   - sube cada parte que el hijo termina y reescribe `manifest.json` (sección 7);
   - publica el progreso en `femjob.Group_<uid>.Job_<id>` y en el KV.
4. **Fin.** Hecho, fallido o cancelado:
   - escribe la fila de consumo (6.1) y el estado final;
   - hace `Ack` del mensaje (o `Term` si falló por el propio cálculo, para que no se reintente);
   - publica el evento final, que reciben el nodo **FEM job** del gemelo y el frontend.
5. **Diapositiva.** Si había `target`, la diapositiva apunta a los resultados nuevos desde la primera parte (sección 7.3).

## 6. Consumo, cuotas y reparto

### 6.1 Consumo

Una tabla en la base de métricas, como `iot_data.llm_usage` (hypertable, retención de 2 años, agregado mensual):

```sql
iot_data.fem_runner_usage (
  time timestamptz,            -- fin del trabajo
  job_id text, kind text, status text,       -- done | failed | cancelled | timeout
  account_id int, org_id int, group_id int, asset_id int, digital_twin_id int,
  source text,                 -- pipeline | agent | frontend
  node_uid text, user_name text,
  pool text, replica text,
  cpu_seconds double precision, wall_seconds double precision, peak_memory_mb int,
  points int, points_failed int, result_bytes bigint
)
```

- `cpu_seconds` es la CPU del proceso hijo (`rusage`): todos sus hilos. Es lo que se cobra.
- Un trabajo largo escribe además una fila parcial cada 10 min (`status = running`), para que la cuota del mes esté al
  día mientras calcula. La de cierre lleva solo lo que faltaba.
- Un trabajo reiniciado tras una caída suma la CPU de todos sus intentos.

### 6.2 Cuotas

- Por organización: `monthly_fem_cpu_seconds` (0 = sin límite), en la base de plataforma, como `monthlyTokenLimit`.
  Con las cuentas, también por cuenta.
- Se comprueba **al enviar**: la CPU del mes (filas cerradas, parciales y lo que llevan los trabajos en curso, del KV)
  contra el límite. Superado, se rechaza con el consumo y el límite en el mensaje.
- Un trabajo aceptado termina aunque cruce el límite durante el cálculo. Lo que se rechaza es el siguiente.
- Aviso al pasar el porcentaje configurado, una vez al mes, como con los tokens.
- El panel de la organización muestra el consumo del mes por grupo y asset.

### 6.3 Reparto en el pool compartido

JetStream entrega en orden de llegada: una organización que envía cien trabajos ocuparía todas las réplicas. Para
evitarlo, admin_api limita al enviar **los trabajos en cola y en curso**:

- **6 por organización y 2 por grupo** por defecto;
- se fijan al crear la organización (`fem_max_jobs_org`, `fem_max_jobs_group`) y se pueden cambiar después;
- un trabajo que supera alguno de los dos se rechaza diciendo cuál y cuántos hay en curso.

No hay prioridades: el orden es el de llegada (decisión 16). Más adelante, si hace falta, un planificador con pesos por
cuenta como el de Blender (arquitectura_cuentas.md, 5.2).

### 6.4 Pools exclusivos

- Un pool es un servicio `fem_runner` con su consumidor filtrado, su número de réplicas y sus límites de CPU, memoria y
  duración. La CLI lo despliega como `fem_runner_<pool>`.
- admin_api guarda qué organización (o cuenta) usa qué pool. Al enviar elige el subject; sin pool exclusivo, el
  compartido.
- Pasar una cuenta a exclusivo es desplegar el pool y cambiar esa asignación: sin cambios de código.

### 6.5 Duración máxima

- `maxSeconds` del pool: 3600 en el compartido y 86 400 en los exclusivos por defecto. Se configuran en la CLI, con
  la posibilidad de un valor por cuenta.
- Al llegar al límite, el runner para el proceso hijo. Lo calculado hasta entonces queda en S3 (en un estudio, los puntos
  terminados) y el trabajo acaba con `timeout`.

## 7. Resultados por partes

### 7.1 Las partes

El formato 3 ya reparte los Parquet en archivos de unos 50 MB por rangos de steps, y el visor descarga solo el que
contiene el step que pide. Lo nuevo es escribirlos **durante** el cálculo:

- el proceso hijo cierra una parte al llegar a 50 MB, o al terminar un punto si es lo que falta para cerrarla, y avisa;
- el runner la sube con un nombre fijo, el mismo si se vuelve a calcular, y reescribe `manifest.json` con las partes
  subidas;
- el `manifest.json` lleva `"status": {"state": "running", "done": 37, "total": 120}` hasta el final.

### 7.2 Lo que se ve mientras calcula

- La diapositiva muestra los puntos ya calculados. En un estudio, las familias con huecos se interpolan entre los que hay
  y el visor avisa de los que faltan, igual que con un punto que no convergió.
- El frontend recibe los eventos del trabajo y recarga el `manifest.json` como mucho cada 10 s.
- Cuando termina, `status` desaparece y quedan los rangos de color definitivos. Mientras tanto se recalculan con lo que
  hay.

### 7.3 La diapositiva

- La primera parte cambia el modelo FEM de la diapositiva (`femModels/<fem>`) al trabajo nuevo, con la versión del
  trabajo en los nombres de los archivos, como hoy `SaveToSlide`.
- Los archivos de la versión anterior no se borran hasta que el trabajo termina bien. Si falla sin ningún punto
  calculado, la diapositiva vuelve a la versión anterior.
- El registro del modelo de la diapositiva (`digital_twin_slide_model`) lo actualiza admin_api, como ahora. El runner no
  escribe en la base de plataforma: se lo pide a admin_api, que es quien comprueba el permiso de la diapositiva
  (`modelFromPipeline`).

## 8. Reinicio

| Interrupción | Qué pasa |
|---|---|
| La réplica o el nodo caen (luz, reinicio, se mata el contenedor) | Sin `InProgress()`, JetStream entrega el trabajo a otra réplica al cabo de `AckWait`. La nueva lee el `manifest.json` y continúa. |
| El proceso hijo falla por sí mismo (panic, sin memoria, ningún punto converge) | El runner lo detecta, marca el trabajo `failed` con el motivo y hace `Term`: no se reintenta. |
| Se cancela | `fem.Cancel`, el botón o la API: el runner para el hijo y marca `cancelled`. |
| Se agota `maxSeconds` | Como la cancelación, con `timeout`. |

- **Estudios (`parametric`, `reduced`).** El punto de control es la lista de puntos ya subidos. Un trabajo reiniciado
  solo calcula los que faltan. No hace falta guardar variables internas: cada punto empieza de cero.
- **Un solo cálculo (`viewer`, `solve`).** En esta entrega vuelve a empezar. Guardar y restaurar el estado (desplazamientos,
  velocidades, factor de carga, variables internas de plasticidad, estado del contacto) va con los transitorios en la
  entrega 11.
- **Bucles de caídas.** Un trabajo que hace caer la réplica (por ejemplo, el contenedor entero se queda sin memoria) se
  vería como una interrupción externa. Para que no tumbe réplicas en bucle: `MaxDeliver` 5, y un contador de intentos sin
  progreso en el KV. Tres intentos seguidos sin ninguna parte nueva lo marcan `failed`.

## 9. Quién lanza trabajos

### 9.1 Scripts

```js
const { fem } = Go().All();
const job = fem.Submit({ kind: "parametric", study, points, options: {}, slide: "slide-7", fem: "hall" });
// job = { jobId: "fj_01J…" } o una excepción con el motivo (cuota, permiso, límite de trabajos)
fem.Job(job.jobId);    // { state, done, total, cpuSeconds, problem }
fem.Cancel(job.jobId);
```

- `fem.Submit` no espera: devuelve en milisegundos.
- **Nodo FEM job** (tipo nuevo, en pipelines y en el frontend): emite un mensaje cuando cambia el estado de un trabajo
  del gemelo (o solo de los que lanzó un nodo dado), con `{jobId, state, done, total, problem, results}`. Con él el flujo
  sigue cuando el cálculo termina: avisar en el chat, mandar un mensaje a la diapositiva, lanzar otro trabajo.

### 9.2 Agentes del chat

- `fem_solver__submit`: lo mismo que `fem.Submit` para un modelo del agente. `fem_solver__solve` lo sugiere cuando
  `EstimateModel` dice que el modelo no cabe en el tiempo de la herramienta.
- `fem_solver__job`: el estado de un trabajo.
- Al terminar, el agente lo cuenta en el chat por el evento.

### 9.3 Frontend

- En la pestaña **Files** del panel 3D Model: **Calcular en el servidor**, con un modelo JSON (el de `fem_solver`) o un
  estudio. Solo para Editores.
- Lista de trabajos del gemelo: estado, progreso, CPU consumida, cancelar.

### 9.4 Aviso al terminar

Cuando un trabajo termina (bien, con fallo, cancelado o por tiempo), el usuario que lo lanzó recibe un aviso en su chat:
el gemelo, la diapositiva, el tipo, el estado, la CPU consumida y, si falló, el motivo. Para un trabajo de un script es el
usuario que guardó el flujo, como en los demás avisos de pipelines (los de los tokens).
- La diapositiva muestra los resultados parciales (7.2).

## 10. fem_go_lib

- `femgo job <dir>`: lee `input.json(.zst)`, calcula y deja las partes en `<dir>/out/` a medida que se cierran. Escribe
  el progreso, una línea JSON por evento, en la salida estándar.
- `results`: un escritor por partes (hoy el conjunto se escribe entero al final).
- `fem.ExportParametric` por puntos: calcular un punto y añadirlo al conjunto. Continuar desde un `manifest.json` con
  puntos hechos.
- MUMPS con varios hilos, y varios puntos a la vez según la memoria (`EstimateModel`).
- La imagen se compila con la etiqueta `mumps`. Los zip de GiD siguen sin MUMPS.

## 11. Pasos de la entrega

| | Contenido | Dónde |
|---|---|---|
| **10a** | Servicio, cola, KV y eventos; `femgo job` para `viewer` y `solve`; admin_api (envío, registro, permisos); consumo y cuotas; duración máxima; despliegue en la CLI (pool compartido) | fem_go_lib, fem_runner, admin_api, auth_callout, CLI |
| **10b** | Estudios y ROM: partes durante el cálculo, reinicio por puntos, resultados parciales en la diapositiva | fem_go_lib, fem_runner, frontend |
| **10c** | `fem.Submit`, `fem.Job` y `fem.Cancel`, nodo FEM job; herramientas del agente; botón y lista de trabajos | pipelines, frontend |
| **10d** | Pools exclusivos; panel de consumo de la organización; ejemplo en examples_fem | CLI, admin_api, frontend, ejemplos |

**Comprobaciones.** Un estudio calculado en el runner da lo mismo que `fem.ParametricModel` en el script. Al matar una
réplica a mitad de un estudio, otra lo termina sin repetir puntos. La CPU del mes cuadra con la suma de los trabajos.
Una cuota superada rechaza el siguiente trabajo. Un trabajo exclusivo no lo toma nunca una réplica compartida.

## 12. Por decidir

Nada: las cinco cuestiones de la revisión del 2026-12-17 están en las decisiones 13 a 17.

## 13. Estado

### 13.1 Entrega 10a (2026-12-17, sin probar en una plataforma)

| Pieza | Dónde |
|---|---|
| `femgo job <carpeta>`: `viewer` y `solve`, eventos en JSON por la salida estándar | fem_go_lib `cmd/femgo/job.go`, v0.12.0; la imagen la compila con su propio `go.mod` (`FEM_GO_LIB_VERSION` del Dockerfile) |
| El servicio: cola, proceso hijo, latidos, CPU por `/proc` y `rusage`, reintentos, cancelación, tiempo máximo, pools | `images/fem_runner` |
| Envío, límites, cuota, tabla de trabajos, consumo, eventos, guardado en la diapositiva, rutas | admin_api `components/femJob` |
| Identidad `fem_runner` en NATS y `femjob.Group_<uid>.*` para los miembros del grupo | auth_callout `infra.go`, `group.go` |
| `osi4iot service fem_runner on\|off [--max-seconds N]`, nkey, secreto de configuración, servicio | CLI |

Cómo se ha concretado lo que el diseño dejaba abierto:

- **Sin KV.** El estado de un trabajo vive en `grafanadb.fem_job`, que admin_api actualiza con los eventos. Los eventos
  van al stream `FEM_JOB_EVENTS` (lo crea admin_api) y los toma un consumidor durable compartido por sus réplicas: cada
  evento se aplica una vez. La CPU de cada intento se guarda aparte (`attempt_cpu`), así que un evento repetido o
  desordenado no cuenta dos veces.
- **El runner solo habla con NATS y S3**: ni base de datos ni admin_api. Usa la clave S3 de pipelines.
- **La cuota** cuenta la CPU de los trabajos terminados este mes y la que llevan los que siguen en curso (los eventos de
  progreso, cada 10 s): no hacen falta las filas parciales de 6.1.
- **Reintentos**: un trabajo se intenta 5 veces como mucho, contando las interrupciones (en 10b, «tres intentos sin
  ninguna parte nueva»).
- **Cancelación**: uno en cola sale del stream al momento; uno en curso lo para su réplica (`femrunner.cancel.<id>`).
- **Sin `fem_runner`**, publicar en `FEM_JOBS` falla y el envío se rechaza con 503.
- El aviso en el chat (9.4) y el nodo FEM job van en la 10c.

### 13.2 Entrega 10b (2026-12-17, sin probar en una plataforma)

| Pieza | Dónde |
|---|---|
| `fem.StudyRun`: un estudio (`NewParametricRun`) o un ROM (`NewReducedRun`) modelo a modelo; `Solve` da el punto de control de cada uno, `Restore` lo repone sin resolverlo, `Parametric` exporta los puntos hechos. `ExportParametric` y `ExportReduced` usan lo mismo | fem_go_lib `fem/study_run.go` |
| `femgo job` de tipo `parametric` y `reduced`: un punto de control por modelo en `points/`, reanudación, conjuntos parciales en `partial/<n>/` | fem_go_lib `cmd/femgo/job_study.go`, v0.13.0 (`FEM_GO_LIB_VERSION` del Dockerfile) |
| El runner sube cada punto de control al momento, los descarga al empezar otro intento, sube los parciales y los avisa; intentos de un estudio | `images/fem_runner/study.go` |
| Estudios en el envío; los parciales a la diapositiva, de uno en uno por trabajo; `status` en el `manifest.json` de la diapositiva; limpieza al terminar | admin_api `components/femJob`, `slideFemModel.ts` |
| Aviso en el panel 3D con los puntos calculados | frontend `Workspace/FemStatusNotice.tsx` |

Cómo se ha concretado:

- **El punto de control es el estado del punto, no los Parquet.** Los archivos de un conjunto no cambian nunca (el
  navegador los guarda para siempre), así que un conjunto que crece no puede reescribirse en la misma carpeta. Cada
  modelo resuelto deja su estado (el resultado, los desplazamientos y las pendientes de las barras, en `gob` comprimido
  con zstd) en `femJobs/<id>/points/`. Al reanudar se repone sin resolverlo y la exportación es idéntica, byte a byte, a
  la de calcularlo todo seguido (lo comprueban las pruebas, también con membranas y ROM). Un punto de control de otro
  modelo, de otro estudio o de otra versión del formato no se toma: ese modelo se resuelve otra vez.
- **Los resultados parciales son conjuntos enteros**, escritos cuando los puntos que convergieron se duplican (1, 2, 4,
  8…) y con un minuto entre dos como mínimo. Así todos juntos ocupan menos que el último. admin_api guarda cada uno en la
  diapositiva con una versión propia (los visores lo cargan solos) y borra los anteriores de la carpeta del trabajo. Con
  un candado por trabajo, un parcial nunca pisa a otro más nuevo ni al final.
- **El ROM no tiene parciales**: sus campos salen de todos los casos a la vez. Sí tiene puntos de control.
- **Intentos de un estudio**: hasta 20, y falla tras 3 seguidos sin ningún punto nuevo (`attempts.json` en la carpeta
  del trabajo). Un cálculo de un solo modelo sigue con 5.
- **Si el trabajo termina sin todos los puntos** (falla, se cancela o se agota el tiempo), la diapositiva se queda con el
  último parcial y su `status` dice cómo terminó.
- Al terminar, admin_api borra los puntos de control, los parciales y `attempts.json`.

