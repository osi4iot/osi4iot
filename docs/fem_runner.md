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
                 └──── estado (KV FEM_JOBS) y eventos femjob.Group_<uid>.Twin_<id>.Job_<id> ──► nodo «FEM job», frontend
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
| `flood` | `flood` (el modelo de `hydro` de fem_go_lib: el terreno, la rugosidad, el agua y los contornos) y `geo` (el nombre, la rejilla y el inicio de sus conjuntos) | dos conjuntos geo en la diapositiva, `<nombre>` y `<nombre>_max`, y `result.json` (`docs/mapas.md` §8.2) |
| `wind` | `wind` (el modelo del paquete `wind` de fem_go_lib: el terreno, la rugosidad, las capas, las alturas y los vientos de cada instante) y `geo` (el nombre, la rejilla y el inicio de su conjunto) | un conjunto geo en la diapositiva, `<nombre>`, con un vector `wind_<h>m` por altura, y `result.json` (el viento en las sondas, la velocidad y la aceleración mayores) |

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
   - descarga la entrada y lanza `femgo job <dir>` como **proceso hijo**, con tantos hilos de Go como CPU tiene el
     contenedor, los de MUMPS que elige femgo (4 u 8 como mucho) y su límite de memoria;
   - mientras el hijo vive, llama a `InProgress()` cada 30 s (`AckWait` de 2 min);
   - sube cada parte que el hijo termina y reescribe `manifest.json` (sección 7);
   - publica el progreso en `femjob.Group_<uid>.Twin_<id>.Job_<id>` y en el KV.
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

### 6.3 Reparto: admin_api decide qué se calcula (revisión del 2026-12-17)

La cola no tiene límite: lo que se limita es **cuántas réplicas usa a la vez** cada cuenta, organización y grupo.
JetStream no sabe de quién es un mensaje, así que el reparto lo hace admin_api:

- Un trabajo enviado queda `queued` en `platform.fem_job` y **no** se publica en `FEM_JOBS`.
- Una sola réplica de admin_api, la que tiene el candado del repartidor (`pg_try_advisory_lock`; si cae, otra lo toma),
  publica en `FEM_JOBS` los que caben: los de las cuentas, organizaciones y grupos por debajo de su límite de trabajos
  **en curso** (publicados y todavía sin terminar). Repasa al llegar un trabajo, al terminar uno y cada pocos segundos.
- Entre los que caben, las organizaciones se turnan (la que menos tiene en curso primero; dentro de cada una, por orden
  de llegada). Sin prioridades (decisión 16).
- Las réplicas no cambian: toman lo que hay en `FEM_JOBS`, que solo tiene trabajos que ya pueden calcularse.
- La cuota de CPU del mes se comprueba al enviar, como antes.
- Un tope técnico de 1000 trabajos esperando por organización, para que un script en un bucle no llene la base de datos.

| Pool | Cuenta | Organización | Grupo |
|---|---|---|---|
| Compartido | 4 | 2 | 1 |
| Exclusivo | (el pool es suyo) | la mitad de las réplicas, al menos 1; todas si la cuenta tiene una sola organización | una cuarta parte, al menos 1 |

Un pool exclusivo es de una cuenta, que puede tener varias organizaciones: ninguna debe dejar sin réplicas a las demás.
Un trabajo no se interrumpe para dar paso a otro (puede durar 24 h), así que el límite no puede ser «lo que esté libre»:
la mitad garantiza que las otras organizaciones encuentran sitio pronto. Con una sola organización no hay a quién
bloquear y puede usarlo entero.

Los de organización y grupo se fijan al crear la organización y se pueden cambiar. En un pool exclusivo son fracciones
de su **número máximo** de réplicas (6.6), no de las que haya en ese momento: así no oscilan con el autoescalado. El de
cuenta llega con las cuentas (`arquitectura_cuentas.md`).

Los trabajos `cfd_wind` (horas de OpenFOAM, `docs/cfd_viento.md` §18) se cuentan aparte de los demás en esos límites, y un
pool con dos réplicas o más nunca les da la última. Los `prepare`, que mallan o leen un modelo de la pestaña FEM Models (15 minutos
como mucho, `docs/modelos_fem.md` §7.4), también se cuentan aparte: no esperan a que acabe un cálculo del mismo grupo.

### 6.4 Pools exclusivos

- Un pool es un servicio `fem_runner` con su consumidor filtrado, su número de réplicas (mínimo y máximo) y sus límites
  de CPU, memoria y duración. La CLI lo despliega como `fem_runner_<pool>`. (`osi4iot service fem_pool`, 13.4).
- admin_api guarda qué organización (o cuenta) usa qué pool. Al publicar elige el subject; sin pool exclusivo, el
  compartido.
- Pasar una cuenta a exclusivo es desplegar el pool y cambiar esa asignación: sin cambios de código.

### 6.5 Duración máxima

- `maxSeconds` del pool: 3600 en el compartido y 86 400 en los exclusivos por defecto; un `cfd_wind` del compartido, 14 400, y 86 400 si su método es `les` (`method` en el mensaje del trabajo). Se configuran en la CLI, con
  la posibilidad de un valor por cuenta.
- Al llegar al límite, el runner para el proceso hijo. Lo calculado hasta entonces queda en S3 (en un estudio, los puntos
  terminados) y el trabajo acaba con `timeout`.

### 6.6 Autoescalado (futuro: system_manager)

El autoescalado de las réplicas lo hará system_manager, como ya coloca las de pipelines (`internal/pipelinesplacement`:
una decisión pura y un controlador que habla con Docker). Lo que se prepara desde ahora para que encaje:

- **La señal es `FEM_JOBS`.** Como admin_api solo publica lo que puede calcularse, los mensajes pendientes del
  consumidor de un pool (`num_pending`) son demanda que más réplicas atenderían. Los trabajos parados por los límites de
  su organización no están ahí, y no piden réplicas: más réplicas no los adelantarían. system_manager lee la información
  del consumidor; no necesita admin_api.
- **Las réplicas se anuncian** en un KV de NATS (`FEM_RUNNERS`, con TTL): pool, réplica, libre u ocupada y desde cuándo.
  Sirve para escalar hacia abajo (réplicas libres) y para ver el estado del pool.
- **La definición de los pools** (mínimo y máximo de réplicas, recursos, duración máxima) es de la plataforma: la escribe
  la CLI, y system_manager la publica en un KV (`FEM_POOLS`) del que admin_api lee el máximo de cada pool para sus
  límites. Mientras no haya autoescalado, mínimo = máximo = las réplicas desplegadas.
- **Bajar réplicas sin perder trabajo.** Swarm, al reducir réplicas, para tareas cualquiera. system_manager pedirá antes
  a una réplica libre que deje de tomar trabajos (`femrunner.drain.<réplica>`) y la quitará después. Si aun así se para
  una ocupada, el trabajo vuelve a la cola: un estudio sigue desde sus puntos de control y un cálculo de un modelo
  empieza otra vez. Con Kubernetes (cuentas), el coste de borrado de cada pod lo resuelve mejor.

**Autoescalado de nodos (más adelante).** Dos niveles, con tiempos muy distintos:

| Nivel | Qué cambia | Tiempo | Señal |
|---|---|---|---|
| Réplicas | tareas del servicio en los nodos que hay | segundos | `num_pending` de `FEM_JOBS` |
| Nodos | máquinas del clúster | minutos | réplicas que no caben en ningún nodo (tareas pendientes de Swarm, o `Fits` de pipelinesplacement) |

- Lo decide system_manager, que ya sabe lo que cabe en cada nodo. Lo ejecuta un proveedor (la API de AWS, Hetzner…):
  la máquina nueva arranca con cloud-init y se une al swarm con el token de worker.
- Solo se crean y se quitan nodos de un **grupo autoescalable**, marcados con una etiqueta (`osi4iot.autoscale=fem_runner`);
  nunca managers ni los que tienen estado (patroni, nats, garage). Para bajar uno: `drain` del nodo, esperar a que sus
  réplicas acaben y quitarlo.
- Un pool exclusivo puede tener **sus propios nodos** (aislamiento y coste por cuenta): su servicio lleva la restricción
  de la etiqueta de su grupo de nodos.
- Opcional: una plataforma en máquinas propias no tiene proveedor y se queda con sus nodos.
- Con Kubernetes lo harían Cluster Autoscaler o Karpenter; en Swarm hay que escribirlo.

Lo que se prepara desde ahora: las réplicas no guardan nada en disco que no sea temporal (ya es así), reservan lo que
usan (reserva = límite, ya es así, para que Swarm y system_manager sepan qué cabe) y el servicio se coloca por una
etiqueta de nodo propia de su pool (`fem_pool=shared` en los FEM workers, 13.3; sin ellos, los Platform workers).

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

### 9.1 Nodo FEM Runner (revisión del 2026-12-17)

Los Function tienen 10 s y no deben esperar un cálculo: no envían trabajos (sin `fem.Submit`, `fem.Job` ni
`fem.Cancel`). Un Function prepara el trabajo y lo pasa en un mensaje a un nodo **FEM Runner**, que lo envía, sigue sus
eventos y avisa al terminar.

- Entrada: `payload` = `{kind, model}`, `{kind: "parametric", study, points}` o `{kind: "reduced", cases}`, con
  `viewer` opcional.
- Ajustes: tipo por defecto, diapositiva y modelo FEM de destino, tiempo máximo, y qué hacer si llega un mensaje con un
  trabajo suyo en curso: **cancelar el anterior** (lo natural en un simulador) o **encolar** (estudios).
- Salidas: aceptado (`jobId`, o el motivo del rechazo), progreso (opcional y espaciado) y fin (estado, CPU, problema y
  resultados: `result.json` de `solve`, `rom.json` de un ROM, la carpeta del conjunto).
- Sigue los eventos de sus trabajos (`femjob.Group_<uid>.>`). Los trabajos en curso de cada nodo van al KV de NATS, para
  que una réplica de pipelines que cae o un reparto nuevo no los pierda.
- Un estudio enorme que no quepa en un mensaje entre nodos: el Function lo deja en el bucket y pasa la referencia
  (por comprobar al implementarlo).

**Tipo y modelo en el nodo (2026-12-22).** El tipo se llama *Type* en el panel y `payload.fem_runner_type` en los
mensajes (`payload.kind` sigue valiendo, como nombre antiguo; las salidas llevan `fem_runner_type`). *Model*: el del
mensaje, o **FEM JSON in the node**, un modelo escrito en una pestaña del nodo (tipos `viewer` y `solve`) cuyos valores
salen de los mensajes con marcadores `{{<origen><ruta>|<defecto>}}`:

- origen: `payload` (el mensaje que llega) o cualquier referencia de tópico del gemelo (`dev2pdb_1`, `sim2dtm`…): el
  último payload llegado por ese tópico. Una referencia desconocida rechaza el nodo al desplegarlo.
- ruta, la de las medidas de un sensor (`utils/measurements`): puntos entre niveles, números para los elementos de un
  array, `*` para todos (da la lista), o un JSON Pointer (`/power/dc.v`, para claves con punto).
- defecto tras `|`: JSON o, si no lo es, texto. Sin él, un valor que falta rechaza el trabajo (salida 0).
- un marcador que es todo un texto, o va sin comillas, se sustituye por el valor (un número sigue siendo número); dentro
  de un texto se escribe en él.

Cualquier mensaje envía el modelo con los últimos valores. *Minimum interval between jobs*: los que llegan antes esperan
y el reloj del líder envía los últimos al cumplirse; *Only when a value changes*: un modelo igual al del último trabajo
no se envía. Los últimos payloads de cada tópico, la hora y el hash del último trabajo van al KV del gemelo, con su propio
prefijo (`…femrunner_<uid>_template`). Código: `images/pipelines/nodes/femjson` (sin dependencias: lo usan también los
runners de los ejemplos) y `femRunnerNode.go`. El gemelo `digital_twin_examples/fem_solvers` tiene una diapositiva de
cada tipo y una con el modelo en el nodo.

### 9.2 Agentes del chat

- `fem_solver__submit`: lo mismo que `fem.Submit` para un modelo del agente. `fem_solver__solve` lo sugiere cuando
  `EstimateModel` dice que el modelo no cabe en el tiempo de la herramienta.
- `fem_solver__job`: el estado de un trabajo.
- Al terminar, el agente lo cuenta en el chat por el evento.

### 9.3 Frontend

- En la pestaña **Files** del panel 3D Model: **Calcular en el servidor**, con un modelo JSON (el de `fem_solver`) o un
  estudio. Solo para Editores.
- Trabajos del gemelo que esperan o se calculan: estado, progreso, CPU consumida, cancelar. El log y los terminados, en
  el panel **FEM runner logs** (9.5).

### 9.4 Aviso al terminar

Cuando un trabajo termina (bien, con fallo, cancelado o por tiempo), el usuario que lo lanzó recibe un aviso en su chat:
el gemelo, la diapositiva, el tipo, el estado, la CPU consumida y, si falló, el motivo. Para un trabajo de un script es el
usuario que guardó el flujo, como en los demás avisos de pipelines (los de los tokens).
- La diapositiva muestra los resultados parciales (7.2).

### 9.5 Panel FEM runner logs (2026-12-18)

La lista de trabajos de la pestaña Files crecía sin límite y solo se guardaba la última línea del log. Ahora:

- **fem_runner** (`joblog.go`): cada evento lleva las líneas nuevas del log (`lines`) y el número de la primera en su
  intento (`linesFrom`), cada 3 s. Las de un evento que no se pudo publicar van en el siguiente. Máximo 200 líneas y
  100 KB por evento; tras 5000 líneas de un intento, solo la última de cada evento. `log` sigue siendo la última línea.
- **admin_api**: las guarda en `platform.fem_job_log` (clave: trabajo, intento y primera línea, así que un evento
  repetido no las duplica) durante 30 días. `GET /fem_job_log/:groupId/:jobId?after=<id>` da las partes posteriores a
  `after` (Viewer).
- **frontend** (`Workspace/FemRunnerPanel.tsx`, tipo de panel `femRunnerLogs`, uno por diapositiva): pestaña *Logs* con
  los trabajos que esperan o se calculan, el log del que se calcula y *Cancel* (Editor); sin ninguno, el log del último.
  Pestaña *History* con los terminados (los 100 últimos) y el log de cada uno. Pregunta a admin_api cada 3 s mientras
  hay trabajos y cada 10 s si no.
- Los trabajos anteriores a este cambio solo tienen su última línea.

### 9.6 Página Tasks de Group admin (2026-12-31)

El panel solo existe si alguien lo añade a una diapositiva, así que un cálculo podía estar en marcha sin que se viera.
**Group admin → Tasks** (`GroupAdminOptions/TasksContainer.tsx`) lista los trabajos de los grupos que el usuario administra
o edita, los 100 últimos de cada uno y siempre los que esperan o se calculan:

- Activo, nombre del cálculo (el del nodo FEM Runner, `node_name`; sin él, el tipo), estado, porcentaje y tiempo
  restante, CPU (y núcleos de media), memoria actual y máxima, inicio, fin y tiempo total. Al abrir uno: tipo,
  diapositiva, cuándo se envió, cuánto esperó, quién lo envió, avisos y su log. *Cancel* pide confirmación.
- **Porcentaje** (`percent`): femgo lo dice con el evento `progress` (hoy, `cfd_wind`); en un estudio sale de sus puntos;
  en los demás no se sabe y se ve «—».
- **Memoria** (`memory_mb`, `peak_memory_mb`): la suma de los procesos del trabajo, medida cada vez que se cuenta el
  avance. Antes el máximo era el del mayor proceso, y un `cfd_wind` con tres direcciones a la vez decía un tercio.
- Las columnas `node_name`, `memory_mb` y `percent` llegan a las plataformas que ya existen con el cambio 2 del esquema.
- `GET /fem_jobs/:groupId` da además `assetName` y `digitalTwinName`.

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

Nada: las cinco cuestiones de la revisión del 2026-12-17 están en las decisiones 13 a 17. En la segunda revisión del
mismo día: los límites pasan de los trabajos enviados a las réplicas en uso (6.3), los scripts no envían trabajos (los
envía el nodo FEM Runner, 9.1) y se prevé el autoescalado (6.6).

## 13. Estado

### 13.1 Entrega 10a (2026-12-17, sin probar en una plataforma)

| Pieza | Dónde |
|---|---|
| `femgo job <carpeta>`: `viewer` y `solve`, eventos en JSON por la salida estándar | fem_go_lib `cmd/femgo/job.go`, v0.12.0; la imagen la compila con su propio `go.mod` (`FEM_GO_LIB_VERSION` del Dockerfile) |
| El servicio: cola, proceso hijo, latidos, CPU por `/proc` y `rusage`, reintentos, cancelación, tiempo máximo, pools | `images/fem_runner` |
| Envío, límites, cuota, tabla de trabajos, consumo, eventos, guardado en la diapositiva, rutas | admin_api `components/femJob` |
| Identidad `fem_runner` en NATS y `femjob.Group_<uid>.>` para los miembros del grupo (gemelo a gemelo, con un rol por carpetas) | auth_callout `infra.go`, `group.go` |
| `osi4iot service fem_runner on\|off [--max-seconds N]`, nkey, secreto de configuración, servicio | CLI |

Cómo se ha concretado lo que el diseño dejaba abierto:

- **Sin KV.** El estado de un trabajo vive en `platform.fem_job`, que admin_api actualiza con los eventos. Los eventos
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


### 13.3 Entrega 10c (en curso, 2026-12-17, sin probar en una plataforma)

| Pieza | Dónde |
|---|---|
| El repartidor: los trabajos esperan en `fem_job` (`dispatch`: `input` mientras se guarda su entrada, `waiting`, `sent`) y la réplica con el candado `fem_job_dispatcher` publica los que caben, cada 3 s y al llegar o terminar uno | admin_api `femJob/femJobDispatcher.ts` |
| A quién le toca (función pura): límites de organización y grupo por pool, turnos entre organizaciones | admin_api `femJob/femJobTurns.ts` |
| Límites en curso de la organización: `fem_max_running_org`, `fem_max_running_group` (0: los del pool); sustituyen a `fem_max_jobs_*`, que se borran | admin_api `femJobDAL.ts`, DTO de organizaciones |
| Las réplicas se anuncian en el KV `FEM_RUNNERS` (`<pool>.<réplica>`: libre u ocupada, desde cuándo; TTL de 3 latidos) | `images/fem_runner/announce.go`, permisos en auth_callout |

Cómo se ha concretado:

- **Envío.** Se comprueban la cuota de CPU y el tope de 1000 trabajos esperando; se guarda la entrada y el trabajo pasa
  a `waiting`. Si `FEM_JOBS` no existe (sin fem_runner) se rechaza al momento (503), como antes.
- **Publicación.** Con el id del trabajo como id del mensaje (JetStream descarta un duplicado). Uno marcado `sent` sin
  secuencia durante más de un minuto (una réplica de admin_api que se paró entre medias) se envía otra vez.
- **Cancelar** uno que espera lo termina sin pasar por la cola; si el repartidor lo envía a la vez, se borra de
  `FEM_JOBS` o se para cuando una réplica lo empieza.
- **Tamaño de un pool exclusivo**: el `maxReplicas` de su clave en el KV `FEM_POOLS` (nadie lo escribe todavía) o, si
  no hay, las réplicas que se anuncian en `FEM_RUNNERS`; al menos 1.
- **El límite de cuenta** (4 en el compartido) llegará con las cuentas: todavía no existen.

Nodo FEM Runner (9.1):

| Pieza | Dónde |
|---|---|
| Lógica: ajustes, el cuerpo del envío, los mensajes de sus tres salidas | `images/pipelines/nodes/femRunnerLogic.go` (con pruebas) |
| Nodo: envía a admin_api, guarda sus trabajos sin terminar en el KV del gemelo, sigue `femjob.Group_<uid>.>` (suscripción en cola: un evento llega a una réplica), toma el fin de forma atómica; el líder pregunta cada minuto por los trabajos sin noticias | `nodes/femRunnerNode.go`; `Manager.FemJobRequest` (admin/admin.go) |
| Paleta, ajustes, ayuda | frontend `Pipeline/` (`signalNodes.ts`, `SignalNodesSettings.tsx`, `nodeHelp.ts`…) |

- Ajustes: tipo (si `payload.kind` no lo dice), diapositiva y modelo FEM, tiempo máximo, qué hacer con un mensaje nuevo
  (`cancel` o `queue`) y mensajes de progreso. `payload.cancel = true` cancela los trabajos del nodo.
- La salida de fin lleva el trabajo como lo guarda admin_api; si el evento llega antes de que admin_api lo haya aplicado,
  espera unos segundos y si no, usa el del evento. Para `solve` y `reduced`, `payload.result` (hasta 8 MB).
- El payload pasa por JSON antes de comprobarse: lo que devuelve un Function puede tener valores de Go.
- Como máximo 100 trabajos sin terminar por nodo (en modo `queue`).
- `fem.Submit`, `fem.Job` y `fem.Cancel` no llegaron a existir en los scripts: no hay nada que quitar.

Herramientas de los agentes (9.2), en los nodos que eligen `fem_solver` (`images/pipelines/nodes/aiAgentFemJobs.go`):

- `fem_solver__submit`: un modelo (`model`, `model_id`, `changes`, como `solve`), `kind` `viewer` o `solve`,
  `max_seconds`. Solo para un Editor del grupo que pregunta en el chat. Un `viewer` va a la diapositiva que el usuario ve,
  al modelo FEM que elegiría `fem_solver__solve` (`function_library.AgentTarget`: el de la diapositiva o
  `AgentFemModel` junto a uno que no guardó un agente). Desde P4a no se envía hasta que el usuario pulsa la tarjeta del chat
  (`docs/pestanas_pipeline.md` §10.1).
- `fem_solver__job`: de un trabajo, o del último que el usuario envió desde el chat, el estado, la CPU y, de un `solve` terminado, el `summary` de su `result.json`.
- `fem_solver__solve` las sugiere cuando el modelo es demasiado grande o se agota su tiempo, con el `model_id`; la
  skill fem-modelling (1.70) lo explica.

Frontend (9.3): en la pestaña **Files** de los ajustes del modelo 3D (Editores), el bloque **Calculate on the server**
(`AssistantPanel/FemJobsBlock.tsx`, `Workspace/femJobsApi.ts`):

- Un `.json` con un modelo (el formato de fem_solver, también `{model: …}`), un estudio (`{study, points}`) o un ROM
  (`{cases}`) se envía con la diapositiva en uso y el modelo FEM que se escriba (`fem` por defecto).
- El panel vacío del modelo 3D también envía un `.json` de datos solo (**Load FEM model** o soltándolo): el
  `<proyecto>.json` del problemtype femgo de GiD, o un modelo o estudio de fem_solver, con el modelo FEM `fem` de la
  diapositiva como destino. Los resultados de `fem.ToViewer` (empiezan por `metadata`, o tienen `meshResults`) se
  cargan como antes. El panel lee el trabajo cada 5 s y dice cómo va o por qué acabó sin resultados
  (`Main/DigitalTwin3DViewer.tsx`, `Workspace/EmptyModelPanel.tsx`).
- Debajo, los 20 últimos trabajos del gemelo: tipo, destino, quién, estado, puntos, CPU, tiempo, el error, y Cancel en
  los que esperan o calculan. Se vuelve a leer cada 5 s mientras alguno sigue, cada minuto si no.

Aviso en el chat (9.4):

- admin_api, al terminar un trabajo enviado desde el visor o por un agente (con usuario y gemelo), publica
  `femjob_notice` (NATS, sin persistencia) con el trabajo; una réplica de pipelines (grupo de cola) lo escribe en la
  conversación del usuario con el gemelo como mensaje del asistente y lo envía a su buzón de `llm2sim`, donde los visores
  abiertos lo muestran (`flows_manager/fem_job_notice.go`). El agente lo ve en la conversación.
- El texto: qué era, cómo terminó, puntos, CPU, tiempo, el error y dónde están los resultados.
- Los trabajos de un nodo FEM Runner no avisan en el chat: los cuenta el nodo (no se sabe quién guardó el flujo).
- Si no hay ninguna réplica de pipelines en ese momento, el aviso se pierde; el trabajo sigue en la lista.

Nodos FEM (CLI):

- Rol de nodo **FEM worker** (`osi4iot node add --role "FEM worker"`, el formulario de `init`, `nodes.json` de los
  snapshots): etiquetas `fem_worker=true` y `fem_pool=shared`. Sin volúmenes ni instancias de NATS, Patroni o Garage.
- fem_runner va a `node.labels.fem_pool==shared` si hay algún FEM worker; si no, a los Platform workers (o a los
  managers), como antes (`services.FemRunnerConstraints`). `node add` / `node remove` de un FEM worker y
  `service fem_runner on` lo recolocan.
- Ningún otro servicio va a un FEM worker: los demás piden `platform_worker` o `pipelines_worker`, y pipelines, cuando
  se abre a cualquier worker, pide `fem_worker!=true` (en la CLI y en el controlador de system_manager, que necesita
  imagen nueva).
- `fem_pool` lleva el nombre del pool: los pools exclusivos (6.4) y el autoescalado de nodos (6.6) tendrán los suyos;
  `fem_worker` los marca a todos.

### 13.4 Entrega 10d (en curso, 2026-12-17, sin probar en una plataforma)

Pools exclusivos en la CLI (6.4):

- `PlatformInfo.FemPools`: nombre, réplicas, CPU y memoria de cada réplica (reserva = límite) y duración máxima
  (86 400 s por defecto). `osi4iot service fem_pool` los lista; `add NAME`, `set NAME` (solo cambia lo que dicen las
  opciones) y `remove NAME`.
- Cada pool es el servicio `fem_runner_<nombre>`: la imagen de fem_runner y su secreto `fem_pool_config_<nombre>` con
  `pool: <nombre>`, que da el consumidor `fem_runner_pool_<nombre>` filtrado por `femjobs.pool.<nombre>.>`. La clave de
  NATS es la de fem_runner (auth_callout no cambia).
- Solo se despliegan con fem_runner encendido; `service fem_runner off` los quita también y `on` los vuelve a crear.
  `set` con la plataforma en marcha cambia el secreto, las réplicas, los recursos y la colocación del servicio.
- Un FEM worker puede ser de un pool (`node add --role "FEM worker" --fem-pool NAME`, `nodeFemPool` en `nodes.json`):
  `fem_pool=<nombre>`. Un pool sin FEM workers propios va donde va el compartido (`services.FemPoolConstraints`).
- Qué organizaciones usan el pool se decide en admin_api (`femPool`, ya existía). `remove` avisa de que hay que
  devolverlas al compartido: sus trabajos esperarían en la cola (7 días como mucho) a un consumidor sin réplicas.
- Pendiente: `FEM_POOLS` (el máximo de réplicas de cada pool) sigue sin escribirse; admin_api cuenta las réplicas
  anunciadas en `FEM_RUNNERS`.

Panel de consumo (6.2):

- `GET /fem_runner_usage/:orgId?from=&to=` (administrador de la organización; el mes en curso por defecto, 400 días
  como mucho; `femJob/femJobUsage.ts`): de `iot_data.fem_runner_usage`, los trabajos terminados por día, grupo, asset,
  gemelo, usuario, tipo, origen y pool, con su CPU, tiempo, la mayor memoria y el tamaño de los resultados.
- Frontend: la sección **FEM usage** de la administración de la organización (`FemUsageContainer.tsx`, con los estilos
  de AI usage): mes, cifras, CPU por día y desglose; arriba los límites (`GET /fem_runner_settings`), la CPU del mes
  contra la cuota (con los trabajos en curso) y los trabajos en curso y esperando. El administrador de la plataforma
  cambia ahí la cuota, los trabajos a la vez de la organización y de cada grupo y el pool.
- La CPU del panel es la de los trabajos terminados; la de la cuota incluye los que calculan.

Ejemplo (examples_fem, diapositiva 91 `server_study`):

- El pabellón del 89 en vivo, y un botón (la acción `calc_server_study`) que envía un estudio de 143 análisis de membrana (malla el doble de fina,
  unos 0,4 s cada uno: un minuto de CPU, 17 MB de entrada) a un nodo FEM Runner (`parametric`, la diapositiva, cancela
  el anterior, progreso). Sus tres salidas van a un Function «Server status» que lo cuenta en el panel de resultados
  (`dtm2sim.server_study.server`) y, al terminar bien, apunta el trabajo en el KV del gemelo: desde entonces los
  deslizadores envían `femResultsParameters`.
- `prelude.js`: un ejemplo con `submit` devuelve un segundo mensaje (el trabajo); build.py da dos salidas a su Function
  y añade los dos nodos (`server: true` en la cabecera). El runner simula `KvStore` y comprueba que el botón genere
  el trabajo. El límite de tiempo de build.py pasa de 3,5 a 6 s (dos ejemplos de contacto ya pasaban de 3,5 s con
  fem_go_lib v0.11.0).


### 13.5 Primera prueba en una plataforma y comparación de solvers (2026-12-17)

Imágenes 2.0.1 y fem_runner 1.0.1 probadas en una plataforma local con la diapositiva 91: fem_runner calculó el estudio
(143 puntos, 27 s), pero admin_api no aplicaba ningún evento (`text > integer` en `applyFemJobEvent`: el intento se
convertía primero a texto). Por eso ningún trabajo terminaba, no se guardaba en la diapositiva ni contaba en *FEM
usage*, y el trabajo perdido ocupaba el único sitio del pool. Arreglado (33933b97), y además:

- cancelar un trabajo enviado que ya no está en `FEM_JOBS` y que ninguna réplica anuncia en `FEM_RUNNERS` lo termina
  como `cancelled` (antes quedaba en curso para siempre);
- el nodo FEM Runner da el fin cuando admin_api ha guardado los resultados en la diapositiva, y su mensaje de fin lleva
  `savedToSlide` y `saveError` (93f57586); el ejemplo 91 solo usa el estudio del servidor si está guardado (386a9810).

Comparación de solvers: fem_go_lib v0.14.0 añade `analysis.solver` (`auto`, `skyline`, `mumps`; `mumps` no valida sin
MUMPS, es decir, fuera de fem_runner), y las Function tienen `fem.Estimate(model)` (ecuaciones, perfil, memoria y
operaciones sin resolver). El gemelo `digital_twin_examples/fem_solvers` resuelve el mismo bloque con mallas cada vez
más finas en fem_runner con uno u otro solver y guarda cada ejecución en una tabla y una gráfica. En el PC, TETRA10:
n = 6, 1,8 s con skyline y 0,8 s con MUMPS; n = 8, 10,9 s y 2,4 s; n = 12, el skyline necesita unos 5 GB (más de los
4 GB de una réplica) y MUMPS lo resuelve. Imágenes admin_api, frontend y pipelines 2.0.2, fem_runner 2.0.2 (femgo de
v0.14.0).

`osi4iot run` espera a que todos los contenedores estén sanos y fallaba con fem_runner, cuya imagen no tenía
`HEALTHCHECK`. Desde fem_runner 2.0.2 la réplica toca `/tmp/fem_runner.alive` cada 10 s mientras está conectada a NATS
(`health.go`), y `fem_runner health`, el `HEALTHCHECK` de la imagen, falla si el archivo tiene más de 45 s.

Un trabajo perdido (enviado, sin réplica que lo tenga y cuyo fin no se oyó) seguía bloqueando su grupo: el límite del
pool compartido es 1 por grupo, y los trabajos siguientes esperaban su turno para siempre. Desde admin_api 2.0.3 el
repartidor, cada 30 s, termina como `failed` los trabajos enviados que no están en `FEM_JOBS`, que ninguna réplica
anuncia en `FEM_RUNNERS` y que llevan 2 minutos sin eventos (`endLostJobs`); el nodo FEM Runner da su fin al
preguntar a admin_api por sus trabajos.

Recursos de fem_runner: la CLI preveía para el pool compartido 4 CPU y 8 GB (`DefaultFemRunnerServiceData`), pero
`NewSvcResourcesMap` no lo incluía y el servicio se creaba sin límites; sin límite en el contenedor, fem_runner suponía
4096 MB por trabajo. Desde la CLI 2.0.11 el servicio recibe sus recursos, también uno que ya existía (`osi4iot service
fem_runner on` los aplica), y desde fem_runner 2.0.4 el límite por defecto de un trabajo (`maxMemoryMB` vacío) es el
80 % de la memoria que la réplica tiene de verdad: el límite de su contenedor (cgroup v2 o v1) o la memoria de la
máquina (`MemTotal`), la menor; 4096 MB solo si no puede leer ninguna.

Memoria de MUMPS (2026-12-18): fem_go_lib v0.16.0 compara con el límite del trabajo lo que MUMPS pide cuando ha ordenado
la matriz, antes de factorizar, y el log lo dice. La estimación de antes (0,6 del perfil) se quedaba corta: TETRA10 con
418 000 ecuaciones se estimaba en 6389 MB y pide 7420 MB. El límite cuenta las matrices, no el modelo ni los resultados
(entre 1 y 2,5 GB más en los ejemplos medidos).

Desde fem_go_lib v0.17.1 (fem_runner 2.0.7) esa estimación ya no rechaza nada con MUMPS: al principio solo se comparan las
matrices con el límite, y los factores cuando MUMPS ha ordenado la matriz. En láminas era unas cuatro veces mayor de lo
debido: la cubierta de 963 000 ecuaciones de `fem_solvers` se rechazaba con 10 927 MB y pide 2799 MB. Ahí manda el
proceso, que llega a 7,9 GB (11 GB con 1,27 M de ecuaciones), y lo vigila `watchMemory`.

Solver iterativo (2026-12-18): fem_go_lib v0.17.0 añade `analysis.solver: "iterative"` (gradiente conjugado con el
multimalla de AMGCL), para el estático de sólidos 3D, lineal y con Newton; la imagen compila femgo con
`-tags "mumps amgcl"`. No factoriza, así que su memoria crece con la malla: TETRA10 con 418 000 ecuaciones, 7,6 s y 3,7 GB
de proceso frente a 33 s y 9,3 GB con MUMPS. `auto` no lo elegía hasta la v0.18.0. En una réplica de 8 GB llega a unas 700 000 ecuaciones.

Con él manda la memoria del modelo y de los resultados, que el límite del trabajo no cuenta: 1,4 M de ecuaciones pasan
el límite (5,5 GB de matrices) y el proceso necesita 13 GB. Por eso la réplica mira cada 250 ms la memoria del proceso
(`watchMemory`, `process.go`) y, al pasar del 93 % de la suya, lo termina: el trabajo acaba como `failed`, con el
motivo y sin reintentos. Antes el núcleo mataba el proceso y el trabajo se intentaba 5 veces.

Desde fem_go_lib v0.17.3 (fem_runner 2.0.8) ese pico es un tercio menor, en el mismo tiempo: 2,6 GB con 418 000 ecuaciones
y 8,6 GB con 1,38 M, que caben en una réplica de 12 GB. El multimalla se prepara con menos copias de la matriz, y femgo
recoge antes la basura de Go (`GOGC=50`), lo que baja también el pico con MUMPS. El log dice lo que ocupa el multimalla
(1,1 GB con 807 000 ecuaciones): el resto es el modelo, sus matrices y sus resultados. La v0.17.2 es igual que la v0.17.1.

Desde fem_go_lib v0.18.0 (fem_runner 2.0.9) `auto` elige el iterativo en los sólidos 3D compactos y grandes: estático sin
grandes desplazamientos, 20 000 ecuaciones o más, grosor medio (2·volumen/superficie) de al menos 0,045 del largo,
elementos poco estirados, ν hasta 0,45, rigideces hasta 10 a 1 y hasta 4 combinaciones de cargas. Ahí fue más rápido que
MUMPS en todos los modelos medidos (de 1,1 a 3,4 veces). Si no converge en 200 iteraciones sigue un solver directo. El log
dice siempre qué solver resuelve, quién lo eligió y por qué: `solver: MUMPS (direct), chosen by auto: a large matrix; not
the iterative one: a thin or slender piece, its mean thickness 0.02 of its length`.

Desde fem_go_lib v0.18.1 (fem_runner 2.0.10) las matrices del análisis estático con contacto también se guardan dispersas cuando
las factoriza MUMPS; antes ocupaban el perfil completo. Una junta atornillada de 134 000 ecuaciones con fricción pasó de 6782 a
233 MB de matrices, y el proceso tiene un pico de 4 GB (antes moría a los 19). La dinámica con contacto sigue con el perfil.

Desde fem_go_lib v0.19.0 (fem_runner 2.0.11) el análisis estático con geometría no lineal admite cables (`CABLE3D`) y membranas
(`MEMBRANE3`) con su pretensado (`prestress`) entre las barras, láminas y sólidos (FORMAT.md §6.1b).

Desde fem_go_lib v0.21.0 (fem_runner 2.0.12, pipelines 2.0.4) una sección puede ser un perfil de acero del catálogo de la
librería: `"shape": {"profile": "IPE 200"}` (IPE, IPN, HE, UPN, UPE, angulares, tubos, UB, UC…; FORMAT.md §4.3).

Desde fem_go_lib v0.22.0 (fem_runner 2.0.13, pipelines 2.0.5) el log del análisis no lineal da en cada iteración el mayor
desequilibrio sobre la mayor carga del escalón (el residuo se quedaba en 1 aunque bajara) y dice si los pasos de prueba se
conservan o se descartan; el criterio de convergencia es el mismo. Con geometría no lineal, los muelles de nodos que solo
empujan (`unilateral`) se resuelven en un solo análisis, dentro de las iteraciones de Newton, no repitiéndolo entero.

fem_go_lib v0.23.0 (fem_runner 2.0.14, pipelines 2.0.6) no cambia el cálculo: añade opciones a los ficheros de GiD y limita
los hilos de MUMPS a 4 (8 en matrices grandes), sin pasar de las CPU del contenedor, porque con más va más lento. La réplica
ya no los fija a todas sus CPU: los elige femgo. Para fijarlos a mano está `OPENBLAS_NUM_THREADS` en el entorno del servicio.

MUMPS con OpenMP (2026-12-29, fem_runner 2.0.35 con fem_go_lib v0.39.0). La medida anterior era de una sola lámina. Con la cubierta de
Scordelis-Lo de 963 000 ecuaciones se ve la causa: el MUMPS de Debian no tiene OpenMP, solo se reparten los productos de
bloques de OpenBLAS y 4,9 s de los 10,7 de la factorización no bajan con más hilos. La imagen compila ahora su MUMPS (5.6.2, con
`gid/solvers/mumps.sh`, el mismo de los programas de GiD) y OpenBLAS con OpenMP, y reparte también las ramas del árbol de
eliminación (`KEEP(401)`, un control interno de MUMPS 5.5 y 5.6: revisarlo al cambiar de versión). Factorización, en s:

| Hilos | MUMPS de Debian | MUMPS con OpenMP |
|---|---|---|
| 1 | 10,5 | 10,4 |
| 4 | 6,9 | 3,6 |
| 8 | 6,6 | 2,2 |
| 12 | 7,3 | 2,6 |

- Usa las CPU de la réplica, 8 hilos como mucho (`OMP_NUM_THREADS` los fija). Con 4 CPU, las que da la CLI, el cálculo
  completo de esa cubierta baja de 24,2 a 21,0 s (de 23,2 a 19,8 con 8) y gasta 33 s de CPU en vez de 50: el resto del
  cálculo no es MUMPS. Una lámina no lineal de 119 000 baja de 22,0 a 18,3 s con 4 CPU y de 20,6 a 15,9 con 8. Con 1 CPU usa un
  solo hilo.
- No definir `OMP_PROC_BIND`: los hilos de Go heredan el núcleo al que OpenMP ata el principal, y el cálculo tarda más (láminas de
  963 000 ecuaciones, 19,5 → 22,9 s; no lineal de 119 000, 15,5 → 25,2 s).
- Con varios hilos, las últimas cifras de un resultado pueden cambiar de un cálculo a otro (redondeo).
- En sólidos 3D lo mejor sigue siendo el iterativo: 3,7 s frente a 5,9 en una columna de 180 000 ecuaciones, y 4,3 frente a 10,6
  en una de 55 000 con grandes desplazamientos (que `auto` no le da, porque no vigila la estabilidad).
- Los bloques grandes de memoria se devuelven al sistema (`mallopt`): sin ello, una lámina no lineal con 8 hilos pasaba de 2 a
  6 GB.

fem_go_lib v0.25.0 (fem_runner 2.0.15, pipelines 2.0.7) no cambia el cálculo: el visor dibuja las barras de un perfil del
catálogo con su forma (I, U, angular en sus ejes principales, tubos con su hueco). El frontend 2.0.5 envía a fem_runner el
`.json` de datos que se carga en el panel vacío del modelo 3D.

Desde la 2.0.16, la imagen de fem_runner compila su OpenBLAS (0.3.28, el mismo de los zips de GiD desde fem_go_lib
v0.25.1) sin los núcleos AVX-512, y no toma el de Debian 12 (0.3.21), que los elige donde el procesador los tiene: con los
de la 0.3.20, en las máquinas de GitHub, MUMPS daba por singular un modelo que en otras resuelve. En fem_runner no se ha
visto ese fallo; es una precaución. Al construirla, la imagen resuelve un modelo con MUMPS y otro con el solver iterativo.

fem_go_lib v0.25.1 (fem_runner 2.0.17, pipelines 2.0.8) no cambia el cálculo: solo la construcción de los zips de GiD.

fem_go_lib v0.26.0 (fem_runner 2.0.18, pipelines 2.0.9): en el análisis estático lineal con el solver iterativo, las
matrices de los elementos sólidos se apartan mientras se resuelve y se rehacen al liberar el multigrid (con 900 000
ecuaciones, el pico pasa de 6,0 a 4,9 GB). La estimación y el límite de memoria cuentan también los elementos, y femgo
termina diciendo la memoria máxima del proceso.

fem_runner 2.0.19 define `OMP_WAIT_POLICY=PASSIVE`: con la libgomp de Debian 12, los hilos del solver iterativo esperaban
activamente unos 3 ms tras cada bucle, y en un procesador con hyper-threading y núcleos de dos tipos las iteraciones
tardaban el triple (10 s frente a 2,8 con 900 000 ecuaciones).

fem_go_lib v0.26.3 (fem_runner 2.0.20, pipelines 2.0.10): la escala por defecto de los diagramas de esfuerzos sigue a la
barra completa más larga (los elementos alineados que GiD divide cuentan como una), no a los elementos: un pórtico
mallado en elementos de 0,25 m dibujaba el momento flector 20 veces más pequeño.

fem_go_lib v0.27.0 (fem_runner 2.0.21, pipelines 2.0.11): la imperfección inicial (`analysis.imperfection`, una forma
del pandeo lineal sumada a la geometría) vale también en los transitorios con geometría no lineal, el directo y el
explícito, y puede limitarse a unos elementos (`"elements"`, un selector): un tubo aplastado pliega desde la zona
imperfecta, no a lo largo de todo él.

fem_go_lib v0.27.2 (fem_runner 2.0.22, pipelines 2.0.12): el método explícito de láminas con plasticidad es un 16 % más
rápido con los mismos resultados (la inversión de 5 × 5 de la ley de Hill sin reservar memoria, el estado plástico
intercambiado y no copiado en cada subpaso, todas las CPU y no 16 como mucho); el registro dice cuándo se calcula el
pandeo de la imperfección y escribe bien los tiempos al redondear ("4 min 0 s", no "3 min 60 s").

fem_go_lib v0.28.0 (fem_runner 2.0.23, pipelines 2.0.13): un material usual puede llevar su propia densidad o su fy,
`{"usual": "6061-T6", "rho": 270000, "fy": 240e6}` (una masa escalada para el método explícito, por ejemplo); el resto
es el de la tabla. En el problemtype de GiD los materiales muestran solo lo que usan.

pipelines 2.0.14 y frontend 2.0.7 (CLI 2.0.34): el nodo FEM Runner con *Type* y `payload.fem_runner_type`, y el modelo
escrito en el nodo (FEM JSON con valores de los tópicos, intervalo mínimo y solo cuando cambia un valor); fem_runner no
cambia.

pipelines 2.0.15 y frontend 2.0.8 (CLI 2.0.35): un Function de varias salidas cuyas últimas no tienen wire responde
con un mensaje por salida (antes fallaba con "processed data is not of type Message") y una salida que se queda sin
wires conserva su índice; el editor de los Function conoce las opciones de `fem.Solve` y los campos de su resultado.

admin_api 2.0.8 y frontend 2.0.9 (CLI 2.0.36): el panel Map (entrega M1 de `docs/mapas.md`), con los mapas base de
`osi4iot maps` en `org_data/maps/` del bucket (`GET /base_maps/:groupId`); fem_runner y pipelines no cambian.

pipelines 2.0.16, admin_api 2.0.9 y frontend 2.0.10 (CLI 2.0.37): los campos meteorológicos del panel Map (entrega M2
de `docs/mapas.md`): los conjuntos geo de una diapositiva, `go.geo` y `geo.SaveToSlide`, el nodo Weather con
Open-Meteo y las capas de campo y de partículas con la barra de tiempo; fem_runner no cambia.

pipelines 2.0.17, admin_api 2.0.10 y frontend 2.0.11 (CLI 2.0.38): las claves de los proveedores de datos por
organización (Organization admin › Data providers) y AEMET en el nodo Weather (observación de las estaciones y avisos),
primera parte de la entrega M3 de `docs/mapas.md`; fem_runner no cambia.

pipelines 2.0.18, admin_api 2.0.11 y frontend 2.0.12 (CLI 2.0.39): el nodo Sensor field, la capa de radar del panel
Map, los GRIB con ecCodes (`libeccodes0` en la imagen de pipelines) y las fuentes ecmwf-opendata y era5 del nodo
Weather, segunda parte de la entrega M3 de `docs/mapas.md`; fem_runner no cambia.

pipelines 2.0.19, admin_api 2.0.12 y frontend 2.0.13 (CLI 2.0.40): la entrega M4 de `docs/mapas.md`: el lector de
GeoTIFF y COG, el nodo Raster (Copernicus DEM, MDT del IGN, un GeoTIFF por https), la fuente glofas del nodo Weather y
el relieve del panel Map; fem_runner no cambia.

pipelines 2.0.20, admin_api 2.0.13, frontend 2.0.14 y fem_runner 2.0.24 (CLI 2.0.41): la entrega M5 de `docs/mapas.md`,
las inundaciones simuladas: el tipo de trabajo `flood` (fem_go_lib v0.29.0, paquete `hydro`), el nodo FEM Runner de tipo
`flood` y la capa `flood` del panel Map.

El viento sobre el relieve (2026-12-23, entrega M5b de `docs/mapas.md`): el tipo de trabajo `wind` (fem_go_lib
v0.30.0, paquete `wind`, y el paquete `geoset` que comparte con `hydro`) y el nodo FEM Runner de tipo `wind`.

Imágenes (2026-12-23): fem_runner 2.0.25 con `FEM_GO_LIB_VERSION=v0.30.0` (el tipo `wind`), pipelines 2.0.21, admin_api
2.0.14 y frontend 2.0.15; la CLI las despliega.

Las sondas de las inundaciones (2026-12-23, entrega M6 de `docs/mapas.md`): fem_go_lib v0.31.0 (`hydro.Probes`; el
`result.json` de un trabajo `flood` lleva el agua en cada sonda). Imágenes: fem_runner 2.0.26 con
`FEM_GO_LIB_VERSION=v0.31.0`, pipelines 2.0.22, admin_api 2.0.15 y frontend 2.0.16; la CLI las despliega.

El viento entre edificios con OpenFOAM (2026-12-23, entrega M7a de `docs/mapas.md`, `docs/cfd_viento.md`): fem_go_lib
v0.32.0 (paquete `cfd`, trabajo `cfd_wind`). Imágenes: fem_runner 2.0.27 con `FEM_GO_LIB_VERSION=v0.32.0`, la nueva
fem_runner_cfd 2.0.27 (OpenFOAM v2606), pipelines 2.0.23, admin_api 2.0.16 y frontend 2.0.19; la CLI las despliega.

La CPU de un trabajo en curso cuenta los procesos hijos de `femgo` (OpenFOAM en `cfd_wind`: el progreso decía CPU 0).
Imágenes (2026-12-23): fem_runner y fem_runner_cfd 2.0.28; la CLI las despliega.

El confort de peatones (`cfd.comfort`, docs/cfd_viento.md §12) y la k en los casos de `cfd_wind`: fem_go_lib v0.33.0.
Imágenes (2026-12-23): fem_runner y fem_runner_cfd 2.0.29 con `FEM_GO_LIB_VERSION=v0.33.0`, pipelines 2.0.25,
admin_api 2.0.17 y frontend 2.0.20; la CLI las despliega.

Las presiones de OpenFOAM en muros y cubiertas como cargas de modelos FEM (`cases.pressures`, `cfd.PressureLoads`,
docs/cfd_viento.md §13): fem_go_lib v0.34.0. Imágenes (2026-12-23): fem_runner y fem_runner_cfd 2.0.30 con
`FEM_GO_LIB_VERSION=v0.34.0`, pipelines 2.0.26 y frontend 2.0.21; la CLI las despliega.

El relieve, las escenas geolocalizadas y la rugosidad del suelo del sitio en el viento con OpenFOAM (`cases.terrain`,
`buildings[k].base`, `cases.groundRoughness`, docs/cfd_viento.md §14 y §15): fem_go_lib v0.35.0. Imágenes
(2026-12-24): fem_runner y fem_runner_cfd 2.0.31 con `FEM_GO_LIB_VERSION=v0.35.0`, pipelines 2.0.27 y frontend
2.0.22; la CLI las despliega.

Las cubiertas inclinadas y curvas y las presiones en los objetos de las escenas en el viento con OpenFOAM
(`buildings[k].roof`, superficies en `cases.pressures`, docs/cfd_viento.md §16): fem_go_lib v0.36.0. Imágenes
(2026-12-24): fem_runner y fem_runner_cfd 2.0.32 con `FEM_GO_LIB_VERSION=v0.36.0`, pipelines 2.0.28 y frontend
2.0.23; la CLI las despliega.

Las cargas del viento sobre los edificios de las escenas glb y las láminas con aire por las dos caras
(`PressureLoads`, docs/cfd_viento.md §17): fem_go_lib v0.37.0. Imágenes (2026-12-24): fem_runner y fem_runner_cfd
2.0.33 con `FEM_GO_LIB_VERSION=v0.37.0`, pipelines 2.0.29 y frontend 2.0.24; la CLI las despliega.

El rol `surface` de `fem.FromScene` (un depósito cerrado de Blender como lámina sobre su piel) y los triángulos
degenerados de los bordes de su tapa y su fondo, quitados: fem_go_lib v0.38.0. Imágenes (2026-12-24): fem_runner y
fem_runner_cfd 2.0.34 con `FEM_GO_LIB_VERSION=v0.38.0`, pipelines 2.0.30 y frontend 2.0.25; la CLI las despliega.

Los límites de trabajos a la vez se cuentan por pool (2026-12-24): un trabajo `cfd_wind` de una hora en las réplicas
de `fem_runner_cfd` (pool `cfd`) retenía, con el límite de 1 por grupo del pool compartido, el viento local y la
inundación del mismo grupo, que esperaban en `dispatch = 'waiting'` aunque `fem_runner` estuviera libre (lo vio
riverside_estate). El despachador cuenta los trabajos en curso de cada organización y grupo en cada pool
(`runningKey` de `femJobTurns.ts`); entre organizaciones sigue yendo primero la que menos tiene en curso en total.

Los cálculos de un gemelo se cancelan (2026-12-24) al borrarlo (antes de borrarlo, en su ruta), al cargar de nuevo su
viewer data con pipeline o layout (el frontend llama a `POST /fem_jobs_cancel/:groupId/:digitalTwinId` antes de
cargarlo) y, cuando se borra con su asset, su grupo o su organización, en la siguiente pasada del despachador que mira
cada 30 s los trabajos sin terminar de gemelos que ya no existen (`cancelFemJobsOfDigitalTwin(null)`). Los que esperan
turno salen al momento; los que se calculan los para su réplica.

Imágenes (2026-12-24): admin_api 2.0.18 (límites por pool, cancelación de los trabajos de un gemelo borrado o recargado)
y frontend 2.0.26; la CLI las despliega.

Imágenes (2026-12-24): admin_api 2.0.19, frontend 2.0.27, pipelines 2.0.31 y auth_callout 2.0.2, con el grafo de
assets (etapas G1 y G1b: subassets, carpetas, assets físicos y conceptuales, la vista Contenidos); fem_runner y
fem_runner_cfd siguen en 2.0.34. La CLI las despliega.

Imágenes (2026-12-24): admin_api 2.0.20, frontend 2.0.28, pipelines 2.0.32 y auth_callout 2.0.3, con el grafo de
assets etapas G2a y G2b (dispositivos, topics y sensores en el grafo; los dispositivos se conectan como
`dev_<deviceUid>` solo a sus topics); fem_runner y fem_runner_cfd siguen en 2.0.34. La CLI las despliega.

Imágenes (2026-12-24): admin_api 2.0.21, frontend 2.0.29 y pipelines 2.0.33, con el grafo de assets etapa G2c (sin
dashboards de Grafana por sensor: admin_api borra los de versiones anteriores al arrancar); auth_callout sigue en
2.0.3 y fem_runner y fem_runner_cfd en 2.0.34. La CLI las despliega.

Imágenes (2026-12-24): admin_api 2.0.22, frontend 2.0.30 y pipelines 2.0.34, con el grafo de assets etapa G2d (salud
por dispositivo, measures a mano, impact, rutas, under y folder-statistics en el agente); auth_callout sigue en
2.0.3 y fem_runner y fem_runner_cfd en 2.0.34. La CLI las despliega.

Imágenes (2026-12-24): admin_api 2.0.23 y frontend 2.0.31, con las plantillas G3a (los tipos de asset y de sensor
pasan a ser plantillas que se copian en cada asset y sensor; borrar una plantilla ya no borra nada); pipelines sigue
en 2.0.34, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34. La CLI las despliega.

Imágenes (2026-12-24): admin_api 2.0.24 y frontend 2.0.32, con las plantillas G3b (estructura de topics, sensores y
dispositivos en la plantilla de asset; Save as template) y la corrección de la edición de plantillas de G3a (2.0.23 no
podía editarlas); pipelines sigue en 2.0.34, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34.

Imágenes (2026-12-24): admin_api 2.0.25 y frontend 2.0.33, con las plantillas G3c (el gemelo digital en la plantilla
de asset: sus datos del visor copiados en el bucket, y Create asset hace el gemelo con ellos); pipelines sigue en
2.0.34, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34.

Imágenes (2026-12-24): admin_api 2.0.26 y frontend 2.0.34, con las plantillas G3c2 (descargar y cargar el .zip de una
plantilla de asset para llevarla a otra organización o plataforma, y el progreso de la copia del gemelo en Create
asset); pipelines sigue en 2.0.34, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34.

Imágenes (2026-12-24): admin_api 2.0.27 y frontend 2.0.35, con las plantillas G3d (plantillas de la plataforma, para
todas las organizaciones con sus ficheros una sola vez en el bucket, y las plantillas de los ejemplos hechas con
digital_twin_examples/build_templates.py); pipelines sigue en 2.0.34, auth_callout en 2.0.3 y fem_runner y
fem_runner_cfd en 2.0.34.

Imágenes (2026-12-24): admin_api 2.0.28 y frontend 2.0.36, con las plantillas G3e (subárbol de carpetas y subassets,
progreso de la copia del gemelo) y el grafo de assets G4a–G4e (todo se crea y edita desde el grafo, un gemelo por
cada asset raíz, topics y sensores en el panel, el panel System metrics del gemelo de System monitoring, sin
dashboards de Grafana y sin las páginas Assets, Sensors, Topics, Measurements, Digital twins y Dashboards);
pipelines sigue en 2.0.34, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34.

Imágenes (2026-12-24): admin_api 2.0.29, que arregla la inicialización de una plataforma nueva (el esquema que usan
los tipos de asset, el asset System monitoring, el móvil y sus gemelos se completa antes de crearlos); frontend sigue
en 2.0.36, pipelines en 2.0.34, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34.

Imágenes (2026-12-24): admin_api 2.0.30 y frontend 2.0.37, con el panel System metrics arreglado (cada gráfico
dentro de su tarjeta, logs por varios niveles y sin códigos de color, contenedores sin la fila del nodo, volúmenes
en bytes); pipelines sigue en 2.0.34, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34.

Imágenes (2026-12-25): frontend 2.0.38, con el aviso de precisión del viento alrededor de edificios en la ayuda del
nodo FEM Runner (entre edificios las velocidades son orientativas; docs/cfd_viento.md §14); admin_api sigue en
2.0.30, pipelines en 2.0.34, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34.

Imágenes (2026-12-25): admin_api 2.0.32, frontend 2.0.41 y pipelines 2.0.35, con los lugares y espacios
(`docs/lugares_y_espacios.md`, L1–L6); auth_callout sigue en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34. La CLI
2.0.73 las despliega.

Imágenes (2026-12-25): admin_api 2.0.33, que corrige el primer arranque de una plataforma nueva (en 2.0.32 fallaba al
crear el grupo principal); frontend sigue en 2.0.41, pipelines en 2.0.35, auth_callout en 2.0.3 y fem_runner y
fem_runner_cfd en 2.0.34. La CLI 2.0.74 las despliega.

Imágenes (2026-12-25): pipelines 2.0.36 (el pipeline de un asset sin topics arranca y sigue los que se le añaden) y frontend
2.0.42 (*Geolocate asset* en un mapa grande y el árbol de assets contraído); admin_api sigue en 2.0.33, auth_callout en
2.0.3 y fem_runner y fem_runner_cfd en 2.0.34. La CLI 2.0.75 las despliega.

Imágenes (2026-12-25): admin_api 2.0.34, pipelines 2.0.37 y frontend 2.0.43 (el pipeline por defecto guarda también las
medidas de los subassets, con la referencia `all_dev2pdb_subassets`); auth_callout sigue en 2.0.3 y fem_runner y
fem_runner_cfd en 2.0.34. La CLI 2.0.76 las despliega.

Imágenes (2026-12-25): frontend 2.0.44 (el panel Map dibuja cada subasset con su icono, del color de su carpeta);
admin_api sigue en 2.0.34, pipelines en 2.0.37, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34. La CLI
2.0.77 las despliega.

Imágenes (2026-12-25): frontend 2.0.45 (el icono de un asset en Geolocation abre su Viewer, los botones del simulador se
marcan al pulsarlos y las gráficas de System metrics van a todo el ancho); admin_api sigue en 2.0.34, pipelines en 2.0.37,
auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34. La CLI 2.0.78 las despliega.

Imágenes (2026-12-25): frontend 2.0.46 (los lugares de un grupo se eligen a la derecha del plano, Geolocation ya no dibuja
el gemelo y los sensores alrededor del asset y System monitoring se abre en el Viewer); admin_api sigue en 2.0.34,
pipelines en 2.0.37, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34. La CLI 2.0.79 las despliega.

Imágenes (2026-12-25): frontend 2.0.47 (el panel Map avisa cuando no tiene mapa base); admin_api sigue en 2.0.34,
pipelines en 2.0.37, auth_callout en 2.0.3 y fem_runner y fem_runner_cfd en 2.0.34. La CLI 2.0.80 las despliega.

Imágenes (2026-12-26): admin_api 2.0.35, auth_callout 2.0.4, pipelines 2.0.38 y frontend 2.0.48 (el control de acceso pasa
a llamarse NATS access control, con sus columnas; las páginas antiguas del grupo, borradas; el cambio de hash de un topic
llega a pipelines; una rama del grafo se abre o se cierra entera, y las salas de control son assets conceptuales);
fem_runner y fem_runner_cfd siguen en 2.0.34. La CLI 2.0.81 las despliega. En una plataforma que ya
existe, auth_callout se actualiza antes que admin_api.

Imágenes (2026-12-26): frontend 2.0.49 (la tabla Groups, sin la columna Org overview); admin_api sigue en 2.0.35,
auth_callout en 2.0.4, pipelines en 2.0.38 y fem_runner y fem_runner_cfd en 2.0.34. La CLI 2.0.82 las despliega.

Imágenes (2026-12-26): frontend 2.0.50 (la página Sites en color); admin_api sigue en 2.0.35, auth_callout en 2.0.4,
pipelines en 2.0.38 y fem_runner y fem_runner_cfd en 2.0.34. La CLI 2.0.83 las despliega.

Imágenes (2026-12-26): frontend 2.0.51 (tarjetas en lugar de tablas); admin_api sigue en 2.0.35, auth_callout en 2.0.4,
pipelines en 2.0.38 y fem_runner y fem_runner_cfd en 2.0.34. La CLI 2.0.84 las despliega.

Imágenes (2026-12-26): frontend 2.0.52 (iconos de varios colores; los valores de los gráficos de System monitoring, en
columnas); admin_api sigue en 2.0.35, auth_callout en 2.0.4, pipelines en 2.0.38 y fem_runner y fem_runner_cfd en 2.0.34.
La CLI 2.0.85 las despliega.

Imágenes (2026-12-27): admin_api 2.0.36 (un asset raíz siempre tiene gemelo) y frontend 2.0.53 (Home → Assets graph,
Assets management y los lugares en el grafo); auth_callout sigue en 2.0.4, pipelines en 2.0.38 y fem_runner y
fem_runner_cfd en 2.0.34. La CLI 2.0.86 las despliega.

Imágenes (2026-12-27): frontend 2.0.54 (Site, Floor y Space con su color en los grafos de assets); admin_api sigue en
2.0.36, auth_callout en 2.0.4, pipelines en 2.0.38 y fem_runner y fem_runner_cfd en 2.0.34. La CLI 2.0.87 las despliega.

Imágenes (2026-12-27): admin_api 2.0.37, auth_callout 2.0.5, pipelines 2.0.39 y frontend 2.0.55 (cuentas, desde cero y sin
Grafana; docs/arquitectura_cuentas.md §14); las bases de datos, con las tablas de las cuentas: patroni_admin
18.4-alpine3.24-2, patroni_metrics 2.29.1-pg18-2, postgres 14.6-alpine-2 y timescaledb 2.27.0-pg18-2; vector
0.46.1-alpine-2 (sin el volumen de Grafana); fem_runner y fem_runner_cfd siguen en 2.0.34. La CLI 2.0.88 las despliega. No
sirven para una plataforma de una versión anterior: se crea de nuevo.

CLI 2.0.89 (2026-12-27): las mismas imágenes que la 2.0.88. `osi4iot create` pasa a ser un asistente por pasos, y se vuelve
a guardar el token del bot de Telegram, que la 2.0.88 perdía: una plataforma creada con ella no lo tiene.

CLI 2.0.90 (2026-12-27): admin_api 2.0.38 y frontend 2.0.56: las cuentas se crean en Platform admin → Accounts, y la principal
se llama "Main Account". Las demás imágenes son las de la 2.0.88.

CLI 2.0.91 (2026-12-27): admin_api 2.0.39 y frontend 2.0.57, que van juntas: la cuenta se pregunta siempre al crear una
organización, y las organizaciones ya no tienen el rol "Provider" (versión 2 del esquema `platform`).

CLI 2.0.92 (2026-12-28): admin_api 2.0.40 y frontend 2.0.58, que van juntas: una organización se puede crear sin sites, que
se le asignan luego; sin ellos sus grupos no traen el asset Mobile.

CLI 2.0.93 (2026-12-28): admin_api 2.0.41, frontend 2.0.59 y pipelines 2.0.40, que van juntas: los mapas base son de cada
cuenta (Account admin → Maps) y los hace pipelines; la CLI ya no tiene `osi4iot maps`. El esquema `platform` vuelve a su
versión 1: hay que instalar la plataforma de cero.

CLI 2.0.94 (2026-12-28): admin_api 2.0.42 y frontend 2.0.60: al geolocalizar un asset vuelven a salir las plantas y los
espacios de su grupo. Las demás imágenes son las de la 2.0.93.

CLI 2.0.95 (2026-12-28): admin_api 2.0.43 y frontend 2.0.61, que van juntas: cuenta y organización de la sesión, «Select
group» en Home y la caja del mapa (`docs/arquitectura_cuentas.md` §14.4). Las demás imágenes son las de la 2.0.94 y no hay
que reinstalar la plataforma.

CLI 2.0.96 (2026-12-28): límites de CPU por encima de las reservas (`osi4iot service resources --apply` los pone en una
plataforma en marcha) y `osi4iot node resources`. Las imágenes son las de la 2.0.95.

CLI 2.0.97 (2026-12-28): las reservas por defecto son el uso real de cada servicio y las bases de datos reservan su tamaño,
sin límites (`osi4iot service resources --apply` lo pone en una plataforma en marcha). Las imágenes son las de la 2.0.95.

CLI 2.0.98 (2026-12-28): admin_api 2.0.44 y frontend 2.0.62, con el archivo .zip de un asset entero en lugar de las
plantillas de assets y sensores (`docs/grafo_assets.md` §26). Las demás imágenes son las de la 2.0.95. Las tablas de las
plantillas no se borran en una plataforma ya instalada; no están en una nueva.

CLI 2.0.99 (2026-12-28): admin_api 2.0.45, con tiempo máximo en las lecturas (60 s) y en las transacciones abiertas sin
uso (5 min), y `osi4iot service inspect` con las reservas además de los límites. Las demás imágenes son las de la 2.0.98.

CLI 2.0.101 (2026-12-28; la 2.0.100 es igual): ids uuid v7 en todas las tablas (`docs/arquitectura_cuentas.md` §14.2). admin_api 2.0.46,
auth_callout 2.0.6, pipelines 2.0.41, frontend 2.0.63, patroni_metrics 2.29.1-pg18-3, timescaledb 2.27.0-pg18-3 y postgres
18.4-alpine-1, que se publican juntas; las demás imágenes son las de la 2.0.99. La plataforma se instala de cero.

CLI 2.0.102 (2026-12-28): admin_api 2.0.47 y frontend 2.0.64 (un asset dinámico puede empezar fuera de los lugares del grupo;
borrar un sensor desde el grafo) y pipelines 2.0.42 (los tramos del histograma de Rainflow en los nodos Function). Las demás
imágenes son las de la 2.0.101.

CLI 2.0.103 (2026-12-28): pipelines 2.0.43, que vuelve a hacer los mapas base de las cuentas (sus ids son uuid). Las demás
imágenes son las de la 2.0.102.

CLI 2.0.104 (2026-12-28): frontend 2.0.65 (el marcador de un sensor lo sigue cuando `customAnimation` lo mueve). Las demás
imágenes son las de la 2.0.103.

CLI 2.0.105 (2026-12-28): frontend 2.0.66 (un objeto girado con `customAnimation` conserva su giro al volver a su
diapositiva). Las demás imágenes son las de la 2.0.104.

CLI 2.0.106 (2026-12-29): fem_runner 2.0.35 (MUMPS con OpenMP, fem_go_lib v0.39.0). Las demás imágenes son las de la 2.0.105.

CLI 2.0.107 (2026-12-29): frontend 2.0.67 (los cambios de una capa se ven en las demás; Assets management se abre en el grafo;
la cadena completa de un topic, para copiarla). Las demás imágenes son las de la 2.0.106.

CLI 2.0.108 (2026-12-29): frontend 2.0.68 («Geolocation type» de un asset, con los fijos fuera de un site; solo los botones de
copiar en los detalles de un topic). Las demás imágenes son las de la 2.0.107.

CLI 2.0.109 (2026-12-29): frontend 2.0.69 («Geolocate asset» solo en los assets fijos en un site). Las demás imágenes son las de
la 2.0.108.

CLI 2.0.110 (2026-12-29): frontend 2.0.70 y admin_api 2.0.48 (panel Map: partículas coloreadas por su intensidad; el campo se
pinta también cuando sus valores llegan antes que el mapa). Las demás imágenes son las de la 2.0.109.

CLI 2.0.111 (2026-12-29): frontend 2.0.71 y admin_api 2.0.49 (Geolocation: marcador de los assets fijos fuera de los sites, y el
mapa ya no sale vacío al volver de un gemelo; el .zip de un asset ocupa menos). Las demás imágenes son las de la 2.0.110.

CLI 2.0.112 (2026-12-29): pipelines 2.0.44 y frontend 2.0.72 (los nodos Function piden a Open-Meteo con la clave de la
organización, `http.GetWithProviderKey`). Las demás imágenes son las de la 2.0.111.

CLI 2.0.113 (2026-12-29): admin_api 2.0.50, pipelines 2.0.45 y frontend 2.0.73 (los proveedores de LLM y las claves de datos
son de la cuenta, que concede a cada organización sus modelos, su límite de tokens y sus claves; `docs/arquitectura_cuentas.md`
§15). Cambian las tablas: la plataforma se instala de cero. Las demás imágenes son las de la 2.0.112.

CLI 2.0.114 (2026-12-29): pipelines 2.0.46 (el modelo de las bases de conocimiento se carga una sola vez, con menos memoria).
Una plataforma nueva da a pipelines 1500 MB, o 2500 MB con GPU; en las instaladas, `osi4iot service resources
pipelines=0.25CPU-2500Mb`. Las demás imágenes son las de la 2.0.113.

CLI 2.0.115 (2026-12-29): admin_api 2.0.51 y frontend 2.0.74 (los botones "Open the digital twin" e "Its settings" de Assets
management y la página AI usage de Group admin, que aún convertían los ids en números). Las demás imágenes son las de la
2.0.114.

CLI 2.0.116 (2026-12-30): fem_runner 2.0.36 (una sola imagen, también para el viento con OpenFOAM, y fem_go_lib v0.40.0),
admin_api 2.0.52, pipelines 2.0.47 (fem_go_lib v0.40.0) y frontend 2.0.75: el método transitorio (LES) y el permiso del viento
por grupo (`docs/cfd_viento.md` §18 y §19). La imagen fem_runner_cfd ya no se usa. Necesita una plataforma instalada desde
cero. Las demás imágenes son las de la 2.0.115.
