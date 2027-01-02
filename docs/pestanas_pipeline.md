# Pestañas del pipeline, roles y agente de IA

> **Estado: aprobado, 2026-12-31.** Programadas las entregas P1 (las pestañas, los nodos Link y el despliegue por pestaña) y P2 (las reglas de
> cada clase y la simulación de cada persona) (§12). Las pestañas son de clase **View** u **Operate** y puede haber varias de cada clase. Las
> decisiones del usuario están en §13.

## 1. El problema

El pipeline de un gemelo es hoy una sola hoja con todos sus flujos:

- Conviven flujos que solo dibujan (un simulador que evalúa un estudio paramétrico) con otros que escriben en la base de datos, en S3 o en el
  estado de los assets, y con otros caros (FEM Runner, OpenFOAM, un agente). A la vista no se distinguen.
- Al desplegar se rehace **todo** el pipeline (`remakePipelineInDigitalTwin` para todos los nodos y los crea de nuevo): cambiar un color de una
  visualización reinicia la adquisición de datos.
- El permiso es uno: un Editor puede cambiarlo todo. Un Viewer no puede publicar en ningún topic del grupo (`auth_callout/user.go`), así que
  tampoco puede mover un simulador, aunque solo dibuje.
- El agente no tiene de dónde saber qué puede ejecutar sin riesgo.

## 2. Decisiones

| # | Decisión |
|---|---|
| 1 | Un pipeline tiene **una o varias pestañas**. Cada una es de clase **View** u **Operate**; puede haber **varias de cada clase**, con nombre propio y en cualquier orden. |
| 2 | La clase es una **regla que se comprueba**: al guardar (nodos) y al ejecutar (scripts). No es una etiqueta. |
| 3 | **View** lee, transforma y envía al Viewer. **Operate** puede además cambiar el estado, gastar o avisar fuera. |
| 4 | Cada pestaña se guarda, se despliega, se arranca y se para **por separado**. |
| 5 | Las pestañas se unen con nodos **Link**, con nombre. De View a Operate no hay enlaces: se pasa por una **acción** (§6). |
| 6 | Lo que una persona o el agente pueden lanzar se declara con un nodo **Action**, igual para un botón, el agente y el pipeline. |
| 7 | Los permisos futuros se dan sobre **pestañas** y **diapositivas** (§9). El agente nunca puede más que quien le pregunta (§10). |
| 8 | En View **no se calcula**: `fem.Solve` no está permitido. Se evalúan resultados ya calculados (estudio paramétrico, ROM, instantes guardados). |
| 9 | Cada persona tiene **su propia simulación**: varias mueven a la vez los simuladores de las pestañas View y cada una ve su resultado (§6.1). |
| 10 | Sin migración de plataformas existentes. Un archivo de pipeline antiguo se importa como una sola pestaña Operate. |

## 3. Las pestañas

```
[ 👁 Motions ] [ 👁 Structure ] [ 👁 Fatigue maps ] │ [ ⚙ Forecast ] [ ⚙ Acquisition ] [ ⚙ Fatigue every 6 h ]  [ + ]
```

- Una barra de pestañas sobre el lienzo. El icono y el color dicen la clase; un punto dice el estado (en marcha, parada, con error, con
  cambios sin desplegar).
- **+** pide nombre y clase (**View** por defecto). Menú de cada una: *Rename*, *Duplicate*, *Move left / right*, *Change class*,
  *Start*, *Stop*, *Disable*, *Download*, *Delete*.
- Hasta 30 pestañas por gemelo. El nombre es único en el gemelo.
- El orden es libre. Un filtro muestra todas, solo las View o solo las Operate.
- La paleta de una pestaña View enseña los nodos no permitidos en gris, con el motivo. Copiar y pegar entre pestañas funciona como hoy;
  pegar un nodo no permitido se rechaza y dice cuál.
- **Cambiar la clase:** de View a Operate, siempre que se tenga permiso. De Operate a View, solo si la pestaña pasa la comprobación; si no,
  se listan los nodos que lo impiden, con un botón para **pasarlos a otra pestaña**, que deja los Link puestos.

Varias pestañas de la misma clase sirven para separar por tema, desplegar una sin tocar las demás y, más adelante, dar permisos distintos.

## 4. Qué puede hacer cada clase

### 4.1 Nodos

La clase depende del tipo y, en algunos, de su acción:

| Nodo | View | Operate |
|---|---|---|
| Listen, Inject, Trigger, Delay, Splitter, Batch, Switch, Join, Window, Deadband, Comment | ✓ | ✓ |
| Function | ✓ con límites (§4.2) | ✓ |
| Weather | solo proveedores sin clave: los otros gastan la cuota de la cuenta | ✓ |
| Raster, Sensor field | ✓ | ✓ |
| Publish | solo a `dtm2sim`, o *Reply* de un AI Tool | ✓ |
| IoT DB, S3 Storage | solo *Read* | ✓ |
| Asset state | solo *Get…* | ✓ |
| Nodos de señal que guardan historia o estado: Watchdog, Machine state, Rainflow, Vibration, Anomaly, Totalizer, OEE, Degradation | – | ✓ |
| Alarm, Approval, Email, Telegram | – | ✓ |
| ML Model, Pose estimation | ✓, salvo en GPU | ✓ |
| FEM Runner (también CFD e inundación) | – | ✓ |
| AI Agent, Transcriptor, Translator, Text2Speech | – | ✓ |
| AI Tool | ✓: el flujo de la herramienta solo puede leer | ✓ |
| Link (§5) | ✓ | ✓ |
| Action (§6) | – | ✓ |

- La lista es **de lo permitido**: un tipo de nodo nuevo es de Operate hasta que se diga otra cosa.
- La consulta de un nodo *Read* debe ser de solo lectura. Se ejecuta en una transacción de solo lectura, no se confía en leer el SQL.
- Con un modo que lee la acción del mensaje, el nodo es de Operate.

### 4.2 Functions en una pestaña View

Lo que hace un script no se puede saber leyéndolo, así que se comprueba **al ejecutar**: la librería conoce la clase de la pestaña y la función
no permitida lanza un error que nombra la función y la pestaña. El editor, además, la subraya al escribir.

| Función | En View |
|---|---|
| `fem.Points`, `ReducedCoefficients`, `ViewerCoordinates`, `Validate`, `Estimate` y las mallas (`Beam`, `Frame`, `Truss`, `Rect`, `Brick`, `Box`); `geo` sin guardar; `dsp`, `color`, `image`, `time` | ✓ |
| `fem.Solve`, `ViewerUpdate`, `ToViewer`, `ParametricModel`, `ReducedModel`, `SectionStresses`, `Check`; `FromScene`, `FromSopy` | – (calculan o leen un modelo) |
| `fem.SdofDuhamel`, `SdofNewmark`, `Amplification`: fórmulas de un grado de libertad | ✓ |
| `fem.SaveToSlide`, `geo.SaveToSlide`, `RemoveFromSlide` | – (escriben en S3) |
| `geo.ReadFromSlide`, lecturas de `kvStore` | ✓ |
| Escrituras de `kvStore` (`SetValue`, `DeleteEntry`, `DeleteAllEntries`, `DeleteScriptEntries`) | – |
| `http.Get` | ✓ |
| `http.Post`, `Patch`, `Delete` y las `…WithJwt`; `GetWithProviderKey` (gasta la cuota de la cuenta) | – |

La primera versión de esta tabla permitía `ViewerUpdate`, `ParametricModel` y `ReducedModel`. Al programarla se vio que las tres resuelven el modelo por
dentro, así que con ellas la regla de §13.1 no valdría nada: son de Operate. En View se **evalúa** un estudio o un reducido ya calculado
(`femResultsParameters`, `ReducedCoefficients`). La lista exacta de funciones está en `docs/pipeline_node_classes.json`.

**`tabStore`, la memoria de la pestaña.** Un flujo de visualización a veces necesita recordar algo entre mensajes (el último valor de un slider,
una ventana de muestras). Si se prohíbe sin más, muchos simuladores acabarían en Operate por un detalle. Se añade `tabStore`, con las mismas
funciones que `kvStore`:

- Es propia de la pestaña: ninguna otra la lee, así que no cambia el estado del gemelo.
- **Es de cada persona** cuando el mensaje viene de un simulador (§6.1): el valor que recuerda para una no lo ve otra.
- Límites: 1 MB por pestaña y persona; caduca a los 7 días sin uso.
- Está en las dos clases. Pasar un script de `kvStore` a `tabStore` es cambiar el nombre.

### 4.3 Dónde se comprueba

| Dónde | Qué |
|---|---|
| Frontend | Paleta, pegado, editor de scripts. Es ayuda, no seguridad |
| admin_api | Al guardar una pestaña: tipos y acciones de sus nodos, y sus enlaces. Responde con la lista de lo que no cabe |
| pipelines | Al crear los nodos (vuelve a comprobar, por si el dato llegó por otro camino) y al ejecutar cada función de la librería |

La tabla de §4.1 se escribe una vez en cada lenguaje. Una prueba compara las tres con el mismo archivo JSON (`docs/pipeline_node_classes.json`),
para que no se separen.

## 5. Enlaces entre pestañas

Un cable no sale de su pestaña. Para pasar un mensaje a otra hay dos nodos:

- **Link out**: un nombre y la pestaña de destino. **Link in**: un nombre, que es único en el gemelo.
- Se muestran con el nombre de la otra pestaña; al pulsarlos se va a ella. Un enlace sin pareja se marca y no impide desplegar.
- Dentro de pipelines es un cable normal: sin NATS por medio, sin copia y en la misma réplica.

| De | A | |
|---|---|---|
| View | View | ✓ |
| Operate | Operate | ✓ |
| Operate | View | ✓: el caso normal, un resultado que se dibuja |
| View | Operate | **No**: un slider acabaría cambiando el estado sin que nadie lo haya decidido. Se usa una acción (§6) |

La comprobación de ciclos que ya hace admin_api (`pipeline_cycles_detection.ts`) sigue siendo sobre el pipeline entero, con los enlaces como cables.

## 6. Acciones: lo que se puede lanzar

Antes, un cálculo se lanzaba con un botón del simulador, que enviaba un `sim2dtm` a todo el pipeline: no decía quién lo pulsó ni qué iba a costar.

El nodo **Action** (solo en Operate) es la entrada de un flujo que alguien puede lanzar:

| Ajuste | Ejemplo |
|---|---|
| *Name* y *Description* | `calculate_wind`, «Wind around the buildings with OpenFOAM, one direction» |
| *Parameters* | `direction` (0–360°), `speed` (0–60 m/s): tipo, unidad, límites y valor por defecto, como en AI Tool |
| *Effect* | *Costly*, *Changes data*, *Sends outside*: uno o varios |
| *Estimated time* | texto o el último tiempo medido |
| *Who* | rol mínimo (Editor por defecto) |
| *Confirm* | nunca, solo si la pide el agente (por defecto), siempre |
| *If it is running* | *Skip* (por defecto) o *Queue one* |

Una acción se lanza desde tres sitios, con las mismas reglas:

1. **Un botón en una diapositiva**: el simulador y los paneles de texto eligen la acción por su nombre y le dan sus parámetros.
2. **El agente del chat** (§10).
3. **El pipeline**: un Inject conectado a la misma entrada, para lo periódico.

La petición va por el topic propio del usuario (`user.<login>.action.Group_…`), como hoy las aprobaciones: pipelines sabe quién la pide por el
subject, no por un campo del mensaje, y comprueba su permiso. El mensaje lleva `payload.action` con quién, desde dónde y con qué valores.
`action` es un topic type nuevo: hay que añadirlo a `auth_callout/auth_model.go`.

**A quién va el resultado.** Con la misma regla de §6.1: lo que el flujo publica en `dtm2sim` va a quien la lanzó. Si debe verlo todo el grupo, se guarda en la
diapositiva (`SaveToSlide`, FEM Runner) o el Publish se ajusta con *To: Everyone*.

**Registro.** Cada petición se guarda: quién, por dónde (botón, agente, pipeline), parámetros, si se aprobó y por quién, resultado y duración. Se ve
en una lista del panel Pipeline y se conserva 90 días.

**Diferencia con AI Tool:** AI Tool es una consulta que responde en segundos a un agente y no aparece en ningún botón. Action es una operación con
nombre, permisos, confirmación y registro. **Approval** sigue igual: pide permiso a mitad de un flujo; *Confirm* lo pide antes de empezar.

**Cómo quedó programado** (P3):

- **Ajustes.** Nombre de hasta 48 caracteres (letras, cifras y `_`), único en el pipeline. *Estimated time* es un texto. *Who* es Viewer, Editor o Admin.
- **Petición.** JSON `{name, values, slide, confirmed}` en `user.<login>.action.Group_g.Topic_t`, con la ventana en `Sim-Window`. Con `do: "status"`
  responde qué es la acción, si quien pregunta puede lanzarla y si está en marcha. Un valor que no es un parámetro se ignora; uno fuera de sus límites se rechaza y se dice cuál.
- **Mensaje que sale.** Los valores en `payload`, más `payload.action` (con `name`), `userName` y `$slide`, la diapositiva o el marco del botón. Un
  Function con varias acciones las distingue por `payload.action.name`.
- **Botones.** En el formato del simulador, `{type: "button", label, action}`; funciona sin *Start simulation*. En el panel de texto, una lista de botones
  con sus valores. Un botón que el rol no puede pulsar sale desactivado y dice por qué.
- **Registro.** Va a `iot_data.action_run` (TimescaleDB, 90 días), y no a una tabla de `platform`: son históricos que escribe pipelines. Se ve con
  *History* en el nodo.
- **La lista de funciones de View se comprueba también al llamarlas** (`function_library/view_tab.go`). `fem.Check` sale de la lista: con cargas, calcula.
- **El agente** las lanza desde P4 (§10.1).

### 6.1 Un simulador, varias personas a la vez

**Qué se quiere.** Varias personas (Viewers, o cualquier rol habilitado) abren la misma diapositiva, cada una en su ordenador. Cada una mueve sus
sliders y ve **su** resultado, sin afectar a las demás.

**Qué pasa hoy.** Un `sim2dtm` no dice quién lo envía y su respuesta (`dtm2sim`) llega a todos los que miran la diapositiva: dos Editores que mueven el
mismo slider se pisan. Un Viewer no puede enviarlo.

**Cómo.** Con el mecanismo del chat, donde cada usuario ya recibe solo sus respuestas:

```
navegador de Ana  ── user.ana.sim2dtm.Group_g.Topic_t ──►  Listen (pestaña View)
                                                              │  el mensaje lleva su remitente: Ana, ventana 7f3a
                                                              ▼
                                                           Function: evalúa el estudio o el ROM
                                                              ▼
navegador de Ana  ◄── _INBOX_U_ana.dtm2sim.Group_g.Topic_t ── Publish
```

- **El usuario se toma del subject, no de un campo del mensaje.** Un nombre escrito en el mensaje lo puede falsear cualquiera; en ese subject NATS solo
  deja publicar a su usuario, y el buzón de respuesta solo lo puede leer él. El script recibe el nombre en `msg.payload.userName`, puesto por pipelines.
- **La ventana.** Quien tiene la diapositiva abierta en dos ordenadores con el mismo usuario quiere dos simulaciones. El navegador añade un
  identificador de ventana al azar, que vuelve en la respuesta. No da permisos: solo distingue ventanas de la misma persona.
- **El remitente se conserva** por todo el flujo, también al pasar por una Function o un Link, como ya se hace con `"$slide"`. Un mensaje **con**
  remitente se responde solo a él; uno **sin** remitente (un sensor, un Inject, un resultado de Operate) va a todos, como hoy.
- **La memoria, por persona.** La `tabStore` y los nodos que recuerdan mensajes (Delay, Batch, Join, Window, Deadband, Trigger) llevan en View un estado por
  persona y ventana; si no, se mezclarían los valores de dos. Se borra a los 10 minutos sin mensajes.
- **Quien simula no ve los sensores**, como hoy al pulsar *Start simulation*. Al parar, vuelve a lo que ven todos.
- **Simulación compartida.** En una clase o una reunión se quiere lo contrario: uno mueve y todos ven. Un interruptor del simulador, *Only me* (por
  defecto) o *Everyone*, lo permite a un Editor. Con *Everyone* se envía como hoy; quien tenga su propia simulación en marcha no la pierde.

**A qué pestañas llega.** El `sim2dtm` de un Viewer, solo a las View. Las Operate lo reciben de un Editor, y desde P3 sus cálculos se lanzan con una
acción. La comprobación está en pipelines, que conoce el rol del usuario.

**Cuánto cuesta.** Es viable porque en View no se calcula:

- El modelo 3D y sus campos los baja cada navegador del bucket una vez. Por NATS solo va la respuesta: unos valores, o los coeficientes del modelo
  reducido o paramétrico.
- El simulador envía como mucho 5 mensajes por segundo. Con 20 personas moviendo a la vez son 100 por segundo.
- Si llegan más de los que da tiempo a tratar, se trata **el último de cada persona** y se descartan los suyos intermedios, nunca los de otra.
  Hoy, con el buffer lleno, se descartaría el de cualquiera.
- Medido en P2 con 50 personas a la vez y 25 mensajes cada una, en un ordenador y sin la red ni el navegador. Con un script ligero (como `ReducedCoefficients`):
  todos contestados, mediana 0,4 ms y peor caso 4 ms. Con uno de 10 ms por mensaje: se saltan valores intermedios, mediana 0,22 s, peor caso 0,5 s. En
  ninguno se pierde el último valor de nadie. El objetivo (menos de 200 ms) se cumple con scripts ligeros, no con 50 personas y 10 ms de script.

**Cómo quedó programado** (P2):

- Las cabeceras `Sim-Window` y `Sim-Seq` llevan la ventana y el número de orden. El navegador descarta una respuesta más vieja que la última mostrada, solo
  si es de la misma diapositiva y con los mismos campos: así el resultado de un cálculo largo no se pierde por haber movido después un slider.
- Batch, Join, Window, Deadband y Trigger recuerdan por persona solo en las pestañas View. La `tabStore` es de cada persona en las dos clases.
- *Reinitialize* borra la `tabStore` y el estado de esos nodos, no las historias acumuladas (Totalizer, Rainflow, Degradation, OEE, Machine state,
  Anomaly, Alarm).
- Con *Only me*, el Editor que pulsa un botón de una pestaña Operate recibe él solo la respuesta directa. Los avisos de `SaveToSlide` y los mensajes de un
  FEM Runner siguen llegando a todos.
- *Change class* a View se lleva a otra pestaña los nodos que no caben **y todos los que llevan a ellos**, porque un enlace de View a Operate no se permite.
- Un Viewer solo puede pulsar *Start* si alguna pestaña View en marcha escucha `sim2dtm`.

## 7. Despliegue por pestaña

- **Deploy** despliega las pestañas con cambios. **Deploy this tab**, solo la actual. *Start*, *Stop* y *Restart* valen para una pestaña o para todas.
- En pipelines sigue habiendo **un** `Pipeline` por gemelo, con su elección de líder, su chat y sus suscripciones. Cada nodo sabe su pestaña;
  desplegar una para sus nodos, los crea de nuevo y rehace sus cables y los Link que la tocan. Las demás no se enteran.
- Todas las pestañas van en las mismas réplicas. Repartirlas entre réplicas o entre CPU y GPU queda fuera (§14).
- Un trabajo de FEM Runner que está en marcha **sigue** al desplegar su pestaña: corre en otro servicio y su resultado busca el nodo por su uid.
  Si el nodo ya no existe, el resultado se guarda y se avisa en los logs.
- Un error al crear una pestaña deja esa pestaña en error; las demás siguen. El estado del pipeline es el peor de los de sus pestañas.
- *Disable* deja una pestaña guardada y sin arrancar, también tras reiniciar el servicio.
- Los logs y el uso de CPU dicen la pestaña y se filtran por ella.
- *Reinitialize* borra solo la `tabStore` y el estado de los nodos de la pestaña que se despliega.

## 8. Datos y API

Una tabla nueva sustituye a la columna `pipeline_file_data`, que es un texto con todos los nodos:

```sql
CREATE TABLE platform.pipeline_tab (
	digital_twin_id uuid         NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
	tab_uid         varchar(40)  NOT NULL,          -- el mismo en el archivo: los permisos y la tabStore lo usan
	account_id      uuid         NOT NULL REFERENCES platform.account(id),
	name            varchar(60)  NOT NULL,
	class           varchar(8)   NOT NULL CHECK (class IN ('View', 'Operate')),
	position        smallint     NOT NULL,
	enabled         boolean      NOT NULL DEFAULT true,
	nodes           json         NOT NULL DEFAULT '[]'::json,   -- json y no jsonb: conserva el texto como se escribió
	revision        integer      NOT NULL DEFAULT 1,
	updated_by      varchar(255) NOT NULL DEFAULT '',
	updated         timestamptz  NOT NULL DEFAULT now(),
	PRIMARY KEY (digital_twin_id, tab_uid)
);
```

Está en `ACCOUNT_PARENTS` y en `SCHEMA_CHANGES` (versión 4: el pipeline que hubiera pasa a ser una pestaña Operate *Main*). La función
`platform.pipeline_data(digital_twin_id)` da el pipeline entero como un texto, vacío si no tiene nodos: es el `pipelineFileData` que ya leían pipelines, el
frontend y el archivo del asset. El registro de §6 está en `iot_data.action_run`, con los demás históricos.

Se guarda con **una sola petición**, y no con una ruta por pestaña como decía la primera versión de este diseño: mover un nodo de una pestaña a otra, o
crear los dos extremos de un enlace, cambia dos pestañas a la vez, y lo que se comprueba (uids, enlaces, ciclos) es del pipeline entero.

| Ruta (`/digital_twin_pipeline…/:groupId/:digitalTwinId`) | Quién | |
|---|---|---|
| `GET` | Editor | las pestañas como están ahora, con `revision`, quién guardó y cuándo |
| `PATCH` (o `POST`) | Editor | `{tabs, deletedTabs?, tabOrder?, reinitialize?}`: solo las pestañas que cambian; las demás se conservan. Cada una lleva la `revision` de la que parte: si otro guardó antes, 409 con quién y cuándo. `replace: true`: las enviadas son todo el pipeline (un archivo). `nodes`: una lista de nodos, como antes, es un pipeline de una pestaña |
| `DELETE` | Editor | el pipeline entero |
| `POST _action` | Editor | `{action, reinitialize, tabs?}`: start, stop o restart |

`POST _check` (Editor), con el mismo cuerpo que `PATCH`, responde `{problem}`: por qué no se podría guardar, o `null`. No guarda nada. Las acciones tienen su ruta: `GET /pipeline_action_run/:groupId/:digitalTwinId` da el registro y
`POST …/:name` lanza una sin NATS.

- **Dos Editores** pueden trabajar a la vez en pestañas distintas. Hoy, el último que guarda pisa al otro.
- El mensaje a pipelines (`pipeline_action`) añade `tabs` en su contexto; sin ella son todas.
- **Archivo.** El `.yml` pasa a ser `{version: 2, tabs: [{tabUid, name, class, enabled, nodes}]}`. Se descarga entero o por pestañas. Uno antiguo (una
  lista de nodos) se importa como una pestaña Operate llamada *Main*. *Viewer data* y el archivo del asset llevan el formato nuevo.
- `deletePolicy.ts`, `llmPolicy.go`, la vista de la organización, el gemelo por defecto y las skills leen hoy `pipeline_file_data`: pasan a leer las pestañas.
- **Si el pipeline cambia de réplicas** (una pestaña añade o quita lo que necesita GPU), se rehace entero.

## 9. Roles

**Decidido el 2027-01-01.** Los roles son **de cada grupo**, con un botón para copiarlos a otro; cada persona tiene **uno** en cada grupo; un rol basado en
Viewer puede lanzar acciones de Editor de una lista, nunca las de Admin. Cambia lo que se dice abajo en dos puntos:

- **Sin nivel *Use* por diapositiva**: el servidor no puede comprobar desde cuál se mueve un simulador. Los simuladores y el chat se permiten o no en todo el
  gemelo.
- **Un rol basado en Editor ve todas las diapositivas**: la presentación se guarda entera, y al guardarla podría borrar las que no ve.

Entregas: **P5a**, el pipeline deja de llegar al Viewer (programada); **P5b**, roles basados en Viewer y *View as…*; **P5c**, roles basados en Editor (programadas). Después, **P5d**: acceso por
carpetas del grafo de assets (diseño en `roles_por_carpetas.md`, aprobado).

*P5a.* Hasta ahora admin_api enviaba a un Viewer el pipeline entero, con sus scripts y claves, aunque la pantalla no lo enseñara. Ahora, por las tres rutas que
lo dan, solo recibe los nombres de las pestañas y, de las activas, los nodos *Listen*, *Alarm* y *Approval* con los ajustes que usan sus páginas
(`pipelineForViewer`, en `pipelineTabs.ts`). Quien solo pueda *ver* una pestaña (P5c) la recibirá sin sus claves.

*P5b, cómo quedó programado.*

- **Datos**: la tabla `platform.group_role` (nombre, `base`, `permissions` en JSON) y `group_member.role_id`, con una clave ajena por grupo **y** rol, así que nadie
  puede tener el rol de otro grupo. Es el cambio 8 del esquema, que una plataforma ya instalada aplica sola. Lo que un rol guardado no diga, no está permitido.
- **Permisos**: `slideTags` y `actions` (lista, o `null` = todas las diapositivas y las acciones de un Viewer), `simulators`, `chat` y `femModels`.
- **admin_api** (`components/groupRole/`) entrega la presentación solo con las diapositivas del rol, y sin sus modelos, mapas ni dibujos de canvas. Si no ve ninguna,
  responde `noSlides`, y tampoco se enseña la presentación automática. Las rutas de los modelos FEM responden 403.
- **auth_callout** quita `sim2llm` a quien no tiene chat y `sim2dtm` a quien no tiene simuladores. Como NATS da los permisos al conectar, **pipelines** lo
  comprueba otra vez, con el rol en memoria un minuto, y decide las acciones. El agente solo cuenta y lanza lo de ese rol; Telegram, igual.
- **frontend**: *Group admin → Roles* y el rol de cada miembro; en el visor, *View as…*. Al mirar como un rol no se puede editar: la presentación recibida está
  incompleta, y guardarla borraría las demás diapositivas.

*P5c, cómo quedó programado (2027-01-02).* Sin excepciones por pestaña: un rol vale para todos los gemelos del grupo, así que tiene **un nivel para todas las
pestañas View y otro para todas las Operate**.

- **Niveles** (`viewTabs`, `operateTabs`): *hidden* (no sabe que existen) · *see* (nodos y cables, sin las claves) · *run* (además, arrancarlas y pararlas) ·
  *edit* (como un Editor). Con `femModelsEdit`, además de ver los modelos FEM los cambia y los calcula. `slideTags` es siempre `null`, y `actions: null` son las
  acciones de un Editor. El rol no cambia de base mientras lo tenga alguien.
- **admin_api** (`digitalTwin/pipelineForRole.ts`) entrega cada pestaña según su nivel, por todas las rutas que dan el pipeline, y rechaza guardar, borrar,
  renombrar o cambiar de clase las que no edita (cuentan la clase que la pestaña tiene y la que se le da). Las claves de los ajustes (los que se llaman *token*, *password*,
  *apiKey*…, también en listas de cabeceras) llegan como `(hidden)`; los **scripts se ven**, y una clave escrita dentro de uno también: el formulario lo avisa. De las
  pestañas ocultas solo llega, sin su nombre, lo que usan las páginas de alarmas y los simuladores.
- **El pipeline entero** es de quien edita las dos clases: el archivo YAML, el archivo del asset (exportar, importar y crear uno con él), borrar el pipeline, el
  gemelo o su asset, y el orden de las pestañas. *Stop* y *Restart* sin pestaña actúan solo sobre las que puede arrancar.
- **Los logs** son de quien ve las dos clases: auth_callout le niega `dtmlog` a los demás, y admin_api los de la sala de control.
- **Los botones de los nodos *Inject*** comparten un topic en cada gemelo, y NATS no puede distinguir de qué pestaña son: auth_callout solo lo da a quien puede
  arrancar las Operate. Quien solo arranca las View no los pulsa.
- **pipelines**: el agente cuenta, lee y propone solo lo que el rol permite, y lo vuelve a comprobar al confirmar un cálculo.
- ***View as…*** con un rol basado en Editor deja editar lo que ese rol edita; lo que se guarda lo guarda el administrador.
- Un límite: el nombre de una pestaña oculta puede salir en el error al guardar otra con el mismo nombre, o con un enlace que ya existe.

*El diseño de partida, antes de estas decisiones:*

- Los tres roles de hoy (Viewer, Editor, Admin) **siguen existiendo** y son el punto de partida. Un grupo puede definir roles propios
  (*Operator*, *Structural engineer*, *Visitor*), cada uno **basado** en uno de los tres y que solo puede **restringirlo**, salvo el permiso de lanzar
  acciones concretas, que se puede añadir a un rol de Viewer.
- Permisos de un rol, con un valor por clase y excepciones por pestaña o diapositiva:

| Sobre | Niveles |
|---|---|
| Diapositivas (por su **tag**, que ya existe) | *Hidden* · *See* · *Use* (simuladores y botones) · *Edit* |
| Pestañas (por clase; excepciones por pestaña) | *Hidden* · *See* (sus nodos) · *Run* (arrancar, parar) · *Edit* |
| Acciones | la lista de las que puede lanzar |

- Ejemplo. *Operator*: basado en Viewer; ve y usa las diapositivas con tag *Operation*, no ve el pipeline y puede lanzar `calculate_wind`.
  *Analyst*: basado en Editor; edita las pestañas View y solo ve las Operate.
- Quién lo hace cumplir: admin_api (qué diapositivas y pestañas entrega y acepta), auth_callout (qué subjects), pipelines (acciones y
  simuladores) y el frontend (qué enseña).

**Un límite que conviene saber.** Ocultar una diapositiva no protege sus datos: los topics y las medidas se autorizan hoy por **grupo**, y quien
pertenece a él puede leerlos por otros medios. Para datos confidenciales la separación sigue siendo otro grupo. Permisos por topic serían un diseño aparte.

## 10. El agente de IA

**Principio: el agente actúa por cuenta de quien le pregunta.** En cada llamada, pipelines comprueba el permiso de esa persona, no el del agente ni
el del Editor que lo configuró. Un mensaje sin usuario comprobado (Telegram sin vincular, un Inject) solo puede leer.

| Qué | Herramientas (en inglés, como las demás) | Condición |
|---|---|---|
| **Saber** qué hay | `twin__overview` (diapositivas, pestañas, modelos FEM, acciones), `pipeline__read_tab`, `fem_models__read`, `actions__runs` | Lo que esa persona puede ver |
| **Consultar** | AI Tool de cualquier pestaña, resultados FEM, historia de sensores | Igual |
| **Enseñar** | Ir a una diapositiva, poner valores en un simulador | *Use* |
| **Lanzar** | `actions__run` | Permiso para la acción **y confirmación de la persona** |
| **Construir** | `pipeline__propose_tab`, `fem_models__propose_change` | *Edit*. Nunca despliega ni publica: deja un **borrador** |

- **Confirmar.** El chat muestra una tarjeta que escribe la plataforma, no el modelo: acción, valores, efecto, tiempo estimado y dos botones. Decir «sí»
  por texto o por voz no basta para una acción costosa o que cambia datos. La confirmación vale una vez, para esos valores, y caduca a los 10 minutos.
- **Borradores.** Una propuesta de pestaña pasa por el mismo `_check` y se abre comparada con la actual: nodos nuevos, cambiados y quitados. Desplegar lo
  hace un Editor.
- **Lo que lee no manda.** El texto de documentos, topics, páginas o comentarios es dato, no órdenes. La protección no depende de que el modelo
  lo respete: sin confirmación de la persona no se lanza nada.
- **Límites.** Un máximo de acciones por conversación y hora, y el límite de tokens del grupo de hoy. Todo queda en el registro de §6, con la pregunta que
  lo originó.
- El agente está en una pestaña Operate, porque gasta tokens. Lo que puede tocar lo dan los permisos, no la pestaña donde está.

### 10.1 Cómo quedó programado (P4a: saber y lanzar)

- **Servidor `digital_twin`**, que el nodo AiAgent tiene que elegir (`nodes/aiAgentTwin.go`). Sus nombres siguen la norma `<servidor>__<herramienta>`, en
  lugar de los de la tabla: `overview`, `read-tab`, `read-fem-model`, `list-action-runs`, `run-action` y `calculate-fem-model`.
- **La tarjeta** la escribe pipelines y llega con la respuesta (`payload.confirmations`). El botón envía `{confirm, accept}` en `user.<login>.sim2llm…`, el
  mismo canal que *Stop*: el usuario lo da el subject. El modelo no conoce el identificador de la tarjeta.
- **Cuándo la pide.** Siempre que la acción tiene un efecto, aunque su *Confirm* sea *never*; y cualquier cálculo FEM que vaya al servidor, también
  `fem_solver__submit`, que antes lo enviaba sin preguntar. Solo se lanza sin tarjeta una acción sin efectos y con *never*.
- **Vale** para ese usuario, esos valores, una vez y 10 minutos. El rol se comprueba al proponerla y otra vez al pulsar.
- **Límites.** 3 tarjetas por respuesta y 20 peticiones por usuario y hora.
- **Un usuario sin comprobar** solo lee. Tampoco se lanza nada desde Telegram, tampoco vinculado: no hay dónde mostrar la tarjeta.
- **Registro.** Origen *agent*, quién lo aprobó y la pregunta, que se ve en *History*. Los cálculos FEM están además en sus listas de siempre.
- **`read-tab`** es solo para un Editor y oculta los ajustes que parecen secretos (claves, contraseñas, tokens).
- Enseñar (ir a una diapositiva, mover un simulador) ya lo hacía el agente con `uiOpts`.
- La tarjeta no se guarda en la conversación: al recargar la página hay que volver a pedirla.

### 10.2 Cómo quedó programado (P4b: proponer)

- **El agente no escribe nada.** `propose-tab` y `propose-fem-change` (`nodes/aiAgentDraft.go`) comprueban el cambio y lo mandan en una tarjeta del chat. Lo
  abre como borrador **el navegador del usuario, con sus permisos**; desplegar la pestaña o guardar la versión lo hace después un Editor. Solo un Editor recibe
  propuestas.
- **La tarjeta lleva solo lo que cambia**, y sobre qué revisión se hizo: si la pestaña o el modelo cambiaron después, no se abre. Los ajustes de un nodo que
  existe son un *merge patch* sobre los suyos, así que los secretos no salen de la plataforma ni se pierden.
- **Una pestaña** pasa dos comprobaciones: pipelines crea cada nodo nuevo o cambiado con sus ajustes y compila sus scripts (no lo hace con los que llaman
  fuera: modelos de lenguaje, voz, correo, Telegram, ML); admin_api dice, con `_check`, lo mismo que diría al guardarla. Lo que falla vuelve al modelo, que lo
  corrige.
- **Comparada con la actual.** La tarjeta lista los nodos nuevos, cambiados y quitados, con cada ajuste antes y después y los scripts por líneas. La misma
  comparación está en el menú de cada pestaña, ***Changes…***, para cualquier cambio sin desplegar.
- **No pisa lo que el usuario tenía a medias**: con cambios suyos sin desplegar en esa pestaña, hay que desplegarlos o descartarlos antes.
- **Un modelo FEM** se cambia con un JSON Patch de sus datos, nunca de su malla, sobre el borrador que haya o la última versión. pipelines lo prepara sin
  guardarlo (hasta 200 000 elementos; uno mayor se comprueba al abrirlo). Uno que mantiene el pipeline no se cambia ahí. `read-fem-model` lee ahora sus datos
  por partes.
- **La skill `pipeline-building`** explica cómo hacerlo. Las fichas de los nodos y de la librería salen de la ayuda del editor: una prueba del frontend falla
  si se separan (`Pipeline/pipelineBuildingSkill.test.ts`).
- Cuentan para los mismos límites de 3 tarjetas por respuesta y 20 peticiones por hora. Una propuesta nueva parte de lo desplegado, no del borrador abierto.

**Regla para lo que venga:** cada función nueva de la plataforma dice, en su diseño, qué puede leer de ella el agente, qué puede proponer, qué puede
lanzar y con qué confirmación. En `docs/modelos_fem.md`: leer modelos y ejecuciones, libre; cambiar datos, en un borrador; calcular, con confirmación.

## 11. Los ejemplos, con pestañas

| Gemelo | View | Operate |
|---|---|---|
| `floating_wind_turbine` | *Motions* (la escena en vivo y los simuladores del tiempo y de las olas) | *Weather*, *Structure* (guarda el modelo), *Acquisition* (sensores virtuales, base de datos), *Fatigue and alarms*, *Assistant* |
| `riverside_estate` | *Wind scenario*, *Flood scenario* (lo que dicen los sliders; los botones que calculan son de Operate) | *Forecast*, *Wind (CFD)*, *Flood*, *Warehouse and yard*, *Assistant* |
| `fem_solvers` | *Hall (parametric)*, *Strip (reduced)* | *Solver benchmark*, *FEM Runner* (cada botón, una acción) |
| `examples_fem` | Una pestaña por tema con los sliders que se mueven al momento (§11.1) | *Calculate: …*, una por tema, *Server* y *Assistant* |
| `fem_lab` | – | *Calculate* (un *Calculate* y un *Save in 3D* por diapositiva), *Assistant* |
| `class_potential_energy` | *Bars* (una fórmula) | *Cantilever* |
| `class_thermomechanical_problems` | – | *Calculate* |
| `class_dynamic_analysis` | *Lessons* (un grado de libertad, carga armónica, Newmark) | *Calculate* (las lecciones con `fem.Solve`), *Experiment* (el móvil) |

Es también la prueba del diseño. En `fem_lab`, 8 de sus 9 Functions guardan el modelo en la diapositiva (`SaveToSlide`), así que va casi entero a
Operate: lo correcto con estas reglas, y un buen candidato a usar modelos de la pestaña FEM Models.

### 11.1 `examples_fem`, reconstruido

De sus 92 Functions, **91 llamaban a `fem.Solve`**: cada movimiento de un slider calculaba. Sin `fem.Solve` en View, cada ejemplo toma uno de estos caminos:

| Camino | Cuándo | En la diapositiva |
|---|---|---|
| **Paramétrico** (View) | Los sliders cambian cargas, temperaturas o presiones y la respuesta varía de forma suave | Se mueve al momento, cada persona lo suyo |
| **Reducido, ROM** (View) | No lineales de respuesta suave (el 86 ya lo es) | Igual |
| **Precalculado** (View) | Transitorios y procesos: un slider elige el instante (los que ya usan `PRECOMPUTED`) | Igual |
| **Calcular** (Operate) | Cambia la geometría, la malla, el tipo de análisis o hay listas de opciones: la interpolación daría errores | Los sliders preparan los datos y un botón **Calculate** calcula; el resultado lo ve quien lo pulsó |

- **Un estudio no se inventa para lo que no es suave.** Los ejemplos se comparan con una solución teórica, muchos con tolerancia 1e-6. Interpolar entre
  geometrías no llega a eso, así que los que cambian luces, cantos o mallas van a *Calculate*.
- **Las cargas en un modelo lineal son exactas**: una combinación de casos calculados una vez da lo mismo que calcular. Es la primera opción a probar en
  vigas, pórticos, placas y sólidos lineales con sliders de carga.
- Un ejemplo con los dos tipos de slider puede tener los dos caminos: *Calculate* al cambiar la geometría y movimiento inmediato en las cargas.
- El camino de cada uno se declara en su archivo de `examples/` y `build.py` genera los estudios, las pestañas y los botones. Ninguna pestaña se escribe a mano.
- El comprobador de hoy (cada ejemplo contra su tolerancia, cada slider en sus extremos) se amplía: el paramétrico se compara además con el cálculo directo
  en puntos que no están en el estudio.
- Los estudios se guardan en *Viewer data*. Límite: 100 MB más en total que hoy; si no caben, el ejemplo va a *Calculate*.

**Cómo quedó.** Cada ejemplo declara en su cabecera qué sliders se mueven al momento y cómo:

| `live` | Qué se guarda en la diapositiva | Exacto |
|---|---|---|
| `load` | Un estado con esa carga sola; el slider es su factor (`superposition`) | Sí, en un modelo lineal |
| `speed` | Igual, con el cuadrado del slider (cargas centrífugas) | Sí |
| `ends` | Un estudio paramétrico con los dos extremos del slider | Solo si el resultado es lineal en él |
| `all` | Un estudio paramétrico con todos sus valores (no lineales) | En esos valores |

- 35 ejemplos tienen sliders al momento. Los demás sliders, y las listas, van con **Calculate**, que puede pulsar un Viewer: es corto y solo lo ve él. Si
  otro slider no está en su valor inicial, la pestaña View no responde con un resultado que no sería el suyo: pide pulsar *Calculate*.
- `build.py` compara la respuesta al momento con `fem.Solve` en valores que no están entre los guardados: el informe, con la tolerancia del ejemplo, y
  cada campo del modelo 3D. Los que no pasaban (28 y 29, plasticidad) se quedaron en *Calculate*.
- El informe también se obtiene de los estados guardados, no solo el modelo 3D. Los momentos máximos de una barra no se suman: se buscan en la curva sumada.
- *Viewer data* pasa de 33 a 36 MB. Son 25 pestañas y 85 acciones.
- Al hacerlo salió un error de `fem_go_lib`: una combinación o superposición perdía la carga centrífuga y daba cero. Corregido en v0.54.0.

`fem_lab` y las clases calculan también con *Calculate*, y los botones de `fem_solvers`, `riverside_estate` y `floating_wind_turbine` lanzan acciones.

## 12. Entregas

| # | Contenido | Comprobaciones |
|---|---|---|
| **P1. Pestañas** (hecha) | Tabla, API, archivo v2, barra de pestañas, Link, despliegue por pestaña, `revision` | Desplegar una pestaña no pierde ningún mensaje de otra. Los pipelines de ejemplo antiguos se importan y funcionan igual. `utils/test_platform/run.sh` |
| **P2. Clases y simulación por persona** (hecha) | Reglas de nodos y de funciones, `tabStore`, *Change class* y mover nodos; simuladores privados para cualquier rol (§6.1), *Only me / Everyone*; los ejemplos repartidos en pestañas, con los que calculan en Operate tal como están | Un nodo y cada función prohibidos se rechazan en las tres partes; la prueba común de §4.3. Dos Viewers en la misma diapositiva ven cada uno lo suyo; un Viewer no llega a una pestaña Operate, tampoco publicando a mano. Prueba con 50 personas |
| **P3. Acciones** (hecha) | Nodo Action, botones, topic `action`, registro; `examples_fem` reconstruido (§11.1) | Un Viewer no lanza una acción de Editor, tampoco publicando a mano. Cada ejemplo cumple su tolerancia por su camino nuevo |
| **P4. Agente** (hecha: P4a, leer y lanzar; P4b, proponer) | Herramientas de leer, lanzar con tarjeta de confirmación y proponer pestañas | Con un Viewer, ninguna herramienta cambia nada. Un documento con órdenes escondidas no lanza ninguna acción |
| **P5. Roles** (hechas P5a, P5b y P5c) | Roles del grupo, permisos por tag, pestaña y acción | Cada nivel, en las cuatro partes que lo hacen cumplir |

Orden con los modelos FEM (`docs/modelos_fem.md`): **P1 y P2, entrega 2 de modelos (editar y calcular), P3, entrega 3 de modelos (pipeline)**, P4 y P5. Así
el FEM Runner con un modelo del gemelo nace ya en una pestaña Operate y con su acción, y el agente llega cuando hay algo que lanzar con seguridad.

## 13. Decidido por el usuario (2026-12-31)

1. **`fem.Solve` no se permite en View.** `examples_fem` se reconstruye (§11.1).
2. **`kvStore` en View:** lectura sí, escritura no; `tabStore` para la memoria propia.
3. **Weather en View:** solo proveedores sin clave.
4. **Simuladores para Viewers y cualquier rol habilitado, varios a la vez y cada uno con su resultado** (§6.1).
5. **El agente pide siempre confirmación** para una acción costosa o que cambia datos, sin poder desactivarla.
6. **Orden de las entregas**, el de §12.

## 14. Fuera de esta propuesta

- Repartir las pestañas entre réplicas, o unas en CPU y otras en GPU.
- Permisos por topic o por sensor (§9).
- Pestañas compartidas entre gemelos (una biblioteca de flujos).
- Historial de versiones de una pestaña, más allá de `revision`.
