# El grafo de los assets: carpetas, subassets, dispositivos, topics y sensores (diseño, 2026-12-24)

Un grafo por grupo que ordena lo que hoy son listas sueltas: los assets y sus subassets (una flota de camiones, de
taxis o de aviones bajo el asset de su parking, su empresa o su aeropuerto), carpetas que solo clasifican, los
dispositivos conectados que publican los datos, sus topics y los sensores de cada topic. Los tipos de asset y de
sensor dejan de ser tablas con comportamiento y pasan a ser una biblioteca de plantillas.

Estado: G1 escrita (§17); G1b, los assets físicos y conceptuales y las carpetas del grupo, escrita (§18, estado en
§19). Se hace por etapas (§15), cada una desplegable por sí sola.

## 1. Decisiones tomadas (2026-12-24)

| Tema | Decisión |
|---|---|
| Estructura | Un **grafo** desde ya, no una columna padre en `asset`: nodos de varios tipos y aristas con relación, guardados en PostgreSQL (`patroni_admin`, esquema `grafanadb`), sin base de datos de grafos |
| Tipos de nodo | `folder` (solo clasifica u ordena), `asset`, `device`, `topic`, `sensor` |
| Forma de hoy | Un **árbol** de relaciones `contains` (un solo padre por nodo) más aristas `measures` de sensor a asset; un solo nivel de subassets. Las reglas que lo limitan están en admin_api y se relajan sin cambiar el esquema (§4.4) |
| Gemelo digital | **Uno por asset raíz**, con su pipeline. Los subassets no tienen gemelo: el pipeline del padre escucha y escribe por ellos |
| Grupo | Todo el árbol, el padre y sus subassets, en el **mismo grupo** |
| Página Geolocation | Muestra **solo los assets raíz** (sin asset por encima). Los subassets se ven en el panel Map del gemelo del padre |
| Posición y recorrido | Sin almacenamiento nuevo: la posición en `iot_data.assetState` (sección `geolocation`), el recorrido en `iot_data.asset_state_history` con la causa `geolocation` (§10) |
| Activar el recorrido | **En el asset raíz, para toda la flota**: una casilla que vale para todos sus subassets, los de ahora y los que se añadan (§10) |
| Posición fija del subasset | Un subasset **conserva su posición fija** (su base, su aparcamiento, su hangar) además de la viva (§10) |
| Recuentos | Las salas de control, la salud, la disponibilidad y los contadores del grupo **cuentan los subassets** como assets (§4.1) |
| Dashboards de Grafana por sensor | **Desaparecen** en G2 (§15) |
| Topics | Debajo de su **dispositivo**; los que escribe el pipeline del gemelo (sin dispositivo físico) debajo del **asset** del gemelo |
| Sensores | Debajo del **topic** que leen; una arista `measures` dice qué asset miden, aunque esté en otra rama (la pasarela de una línea que lee varias máquinas) |
| Dispositivo | El extremo conectado (PLC, pasarela de borde, PC industrial, sensor con red propia, un móvil) y **la identidad con la que se conecta a NATS/MQTT**: sus credenciales y sus permisos en `auth_callout` (§11) |
| Tipos | `asset_type` y `sensor_type` pasan a ser una **biblioteca de plantillas** (icono y valores por defecto, que se copian al crear el nodo) |
| Visor y editor | Una página del **grupo** con el grafo entero, para verlo y editarlo (§7) |
| Físicos y conceptuales | Desde G1b, un asset es **físico** (una cosa que está en un sitio, con posición: lo de hasta ahora) o **conceptual** (el marco de un contenido, como un tema de una asignatura: sin posición, con su grafo de carpetas y subassets). Los subassets, del mismo tipo que su raíz (§18) |
| Carpetas del grupo | Desde G1b, **carpetas en el nivel superior** del grupo, que solo clasifican assets raíz: la asignatura y sus bloques encima de los temas, cada tema un asset raíz con su gemelo (§18) |
| Agente de IA | **Conoce el grafo**: un servidor MCP nuevo `asset_graph` para recorrerlo, un resumen en su contexto y las herramientas de datos que ya tiene resolviendo por el grafo (§9) |

## 2. Lo que existe hoy

- `platform.asset`: `group_id`, `asset_uid`, `asset_type_id`, `description` (única en el grupo), `geolocation POINT`
  (su posición fija), `icon_radio`, `icon_size_factor` y `context` (`asset`, o el asset virtual de una sala de control:
  `group`, `organization`; `components/asset/controlRoom.ts`). No hay relación entre assets.
- `platform.asset_type`: icono, marcador, `geolocation_mode` (`static` / `dynamic`), `asset_state_format` (el formato
  del estado del asset), `is_predefined`; por organización. Los tipos de las salas de control son predefinidos y no se
  editan.
- `platform.sensor_type`: icono, `default_measurements` (los campos que mide), refresco y ventana de su dashboard de
  Grafana; por organización.
- `platform.topic`: del grupo, con `topic_type` (`dev2pdb`, `dtm2pdb`, `sim2dtm`…), su esquema de mensaje y su
  control de acceso NATS. `platform.asset_topic` los ata a un asset con una referencia (`topic_ref`).
- `platform.sensor`: de un asset (`asset_id`, el que mide) y de un topic (`topic_id`, el que lee), con su tipo, sus
  `measurements` y su dashboard.
- `platform.digital_twin` (uno por asset, `asset_id`), con los topics y sensores que usa (`digital_twin_topic`,
  `digital_twin_sensor`).
- No hay dispositivos: un equipo publica con las credenciales de un usuario de la plataforma (`auth_callout`,
  `user.go`), o como servicio NATS (`svc_<hash>`, `svc.go`). Las partes antiguas del `README.md` (§ MQTT, el formato
  `.../Device_<hash>/...` y los certificados de cliente) describen una generación anterior de la plataforma que sí tenía
  dispositivos.
- La posición de los assets que se mueven: la escribe el nodo AssetState (*Update geolocation of current asset*,
  `pipelines/nodes/assetGeolocation.go`: como mucho cada 5 s, si se movió 2 m, y un refresco por minuto) en
  `assetState.geolocation`, pasando por `execWithHistory` (`pipelines/iotdb/assetState.go`). La página Geolocation la
  lee de admin_api (`measurement_last_of_assets_geolocation`) con los subjects NATS de los sensores de geolocalización
  del asset y la mueve en vivo (`Geolocation/liveAssetPositions.ts`). El panel Map usa solo la posición fija.

## 3. El modelo

Un ejemplo con todos los tipos de nodo:

```
Taxis Valencia (asset raíz, con gemelo)
├─ dtm2pdb_1 (topic del gemelo)
│  └─ Taxis en servicio (sensor calculado)
├─ Zona norte (folder)
│  ├─ Eléctricos (folder)
│  │  └─ Taxi 0123 (asset)
│  │     └─ Móvil del taxi 0123 (device)
│  │        └─ dev2pdb_1 (topic)
│  │           └─ GPS (sensor) ──measures──▶ Taxi 0123
│  └─ Taxi 0789 (asset)
└─ Zona sur (folder)
   └─ Taxi 0999 (asset)

Línea 1 (asset raíz, con gemelo)
├─ Pasarela L1 (device)
│  └─ dev2pdb_1 (topic)
│     ├─ Temp. motor M3 (sensor) ──measures──▶ Máquina 3
│     └─ Vibración M5 (sensor)  ──measures──▶ Máquina 5
├─ Máquina 3 (asset)
└─ Máquina 5 (asset)
```

### 3.1 Los nodos

El grafo es la **estructura**; los datos de cada cosa siguen en su tabla (`asset`, `device`, `topic`, `sensor`), a
la que el nodo apunta. Así el resto de la plataforma (pipelines, la ingesta, los históricos, las alarmas) sigue
leyendo las mismas tablas, y el grafo se añade sin reescribirla.

| Tipo | Apunta a | Lo propio del nodo |
|---|---|---|
| `folder` | nada | su nombre; color, icono y orden (`props`) |
| `asset` | `platform.asset` | icono, color y orden en el árbol (`props`) |
| `device` | `platform.device` (nueva, §11) | íd. |
| `topic` | `platform.topic` | íd. |
| `sensor` | `platform.sensor` | íd. |

### 3.2 Las aristas

| Relación | De → a | Qué dice | Hoy |
|---|---|---|---|
| `contains` | padre → hijo | dónde está cada cosa: el árbol | un solo padre por nodo |
| `measures` | sensor → asset | qué asset mide el sensor | uno por sensor; el asset, del mismo árbol |

Las aristas tienen un `position` (el orden entre hermanos, para el editor y la leyenda del mapa).

### 3.3 Qué puede contener qué (`contains`)

| Padre | Hijos |
|---|---|
| `folder` | `folder`, `asset` |
| `asset` | `folder`, `asset` (subasset), `device`, `topic` (solo los del gemelo, §3.4) |
| `device` | `topic` (solo los de dispositivo, §3.4) |
| `topic` | `sensor` |
| `sensor` | — |

La matriz está en un solo sitio de admin_api (`components/assetGraph/graphRules.ts`): una regla nueva es una línea.

### 3.4 Los topics según su tipo

- **De dispositivo**, debajo de su `device`: los que el equipo publica o recibe (`dev2pdb`, `dev2pdb_wt`,
  `dev2pdb_ma`, `dev2dtm`, `dev2sim`, `dtm2dev`).
- **Del gemelo**, debajo del `asset` del gemelo: los que escribe o lee su pipeline y su visor (`dtm2pdb`, `sim2dtm`,
  `dtm2sim`, `sim2llm`, `llm2sim`, `dtmlog`, `sim2state`, `state2sim`, `inject`, `approval`). Los valores calculados de
  las salas de control son de este grupo.

## 4. Reglas

### 4.1 Las de hoy

1. **Árbol**: cada nodo tiene como mucho un padre `contains` (un índice único parcial lo garantiza); así no hay
   ciclos.
2. **Raíz**: un nodo sin padre es un `asset` (un asset raíz) o, desde G1b, una carpeta del grupo (§18). Un
   dispositivo, un topic o un sensor siempre tienen padre. Un asset raíz es el que no tiene ningún asset por encima,
   aunque esté dentro de carpetas del grupo.
3. **Un nivel de subassets**: un asset que es hijo (directo o a través de carpetas) de otro asset es un **subasset**;
   un subasset no contiene assets ni carpetas con assets. Sí contiene sus dispositivos, topics y sensores.
4. **Mismo grupo**: todos los nodos de un árbol, y los dos extremos de cada arista, del mismo grupo.
5. **`measures`**: de un sensor a un asset de su mismo árbol (la raíz o uno de sus subassets), uno por sensor.
6. **Gemelo**: solo un asset raíz tiene gemelo. Hacer subasset un asset con gemelo se rechaza (que se borre o se pase
   su gemelo antes); crear el gemelo de un subasset, también.
7. **Salas de control**: sus assets virtuales (`context` `group` / `organization`) son siempre raíz y no tienen
   subassets ni carpetas.
8. **Recuentos**: un subasset es un asset a todos los efectos de las salas de control del grupo y de la organización
   (estado, alarmas, aprobaciones, disponibilidad, MTBF/MTTR, salud, «assets sin datos») y de los contadores del
   grupo. Solo la página Geolocation y el alcance `group` del panel Map los dejan fuera (§10).

### 4.2 Los nodos de cada asset, siempre

Todo asset tiene su nodo: admin_api lo crea con el asset (en la misma transacción) y lo borra con él. Un asset recién
creado es raíz; hacerlo subasset es moverlo debajo de otro asset o de una de sus carpetas.

### 4.3 Borrar

| Se borra | Pasa |
|---|---|
| un asset raíz | sus dispositivos, topics y sensores se borran con él, como hoy; sus subassets **no**: pasan a ser raíz (con sus dispositivos), como las carpetas vacías que quedan, que se borran |
| un subasset | igual que un asset: con sus dispositivos, topics y sensores |
| una carpeta | se rechaza si tiene hijos, salvo que se pida *subir los hijos* (pasan al padre de la carpeta) |
| un dispositivo | con sus topics y sus sensores (lo que hoy hace borrar los topics de un asset) |
| un topic, un sensor | como hoy |

`utils/permissions/deletePolicy.ts` decide como hoy quién puede borrar qué y cuándo hay que confirmar la pérdida de
datos medidos; el grafo solo añade los nodos que caen con cada cosa.

### 4.4 Lo que se relajará después (sin cambiar el esquema)

- Varios padres por nodo en relaciones de clasificación (una relación `classified_in`: un taxi en *Zona norte* y en
  *Eléctricos*), comprobando que no se forman ciclos con una consulta recursiva antes de insertar.
- Varios niveles de assets (una aerolínea → sus aeropuertos → sus aviones) y gemelos en niveles intermedios.
- Más relaciones (`depends_on`, `feeds`, `powers`…), para el análisis de causas y de impacto.
- ~~Carpetas a nivel de grupo~~: se hacen en G1b (§18).
- Una relación **`uses`**, de un asset a otro asset raíz del mismo grupo: el gemelo del primero lee los datos y el
  estado del segundo, que conserva su gemelo y puede ser usado por varios. Para los casos que parecen mezclar tipos
  y son uso, no contención (§18.2): un tema que usa la máquina del laboratorio, un caso de estudio sobre un puente
  monitorizado, una línea de autobús que cubren autobuses de la empresa. Mejor después de G2, cuando el agente y las
  herramientas de datos resuelvan por el grafo.
- Subassets conceptuales bajo un asset raíz físico, si aparece la necesidad (§18.2): la regla 9 se relajaría solo en
  ese sentido.

## 5. El esquema

```sql
CREATE TABLE IF NOT EXISTS platform.asset_graph_node (
    id          bigserial    PRIMARY KEY,
    group_id    bigint       NOT NULL REFERENCES platform.group(id) ON DELETE CASCADE,
    node_uid    varchar(40)  NOT NULL UNIQUE,
    kind        varchar(16)  NOT NULL CHECK (kind IN ('folder', 'asset', 'device', 'topic', 'sensor')),
    asset_id    bigint       REFERENCES platform.asset(id)  ON DELETE CASCADE,
    device_id   bigint       REFERENCES platform.device(id) ON DELETE CASCADE,
    topic_id    bigint       REFERENCES platform.topic(id)  ON DELETE CASCADE,
    sensor_id   bigint       REFERENCES platform.sensor(id) ON DELETE CASCADE,
    name        varchar(190),                 -- solo folder
    props       jsonb        NOT NULL DEFAULT '{}'::jsonb,
    created     timestamptz  NOT NULL DEFAULT now(),
    updated     timestamptz  NOT NULL DEFAULT now(),
    -- exactamente la referencia de su tipo
    CONSTRAINT chk_graph_node_ref CHECK (
        (kind = 'folder' AND name IS NOT NULL AND num_nonnulls(asset_id, device_id, topic_id, sensor_id) = 0) OR
        (kind = 'asset'  AND asset_id  IS NOT NULL AND num_nonnulls(device_id, topic_id, sensor_id) = 0) OR
        (kind = 'device' AND device_id IS NOT NULL AND num_nonnulls(asset_id, topic_id, sensor_id) = 0) OR
        (kind = 'topic'  AND topic_id  IS NOT NULL AND num_nonnulls(asset_id, device_id, sensor_id) = 0) OR
        (kind = 'sensor' AND sensor_id IS NOT NULL AND num_nonnulls(asset_id, device_id, topic_id) = 0))
);
-- un nodo por cosa
CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_node_asset  ON platform.asset_graph_node (asset_id)  WHERE asset_id  IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_node_device ON platform.asset_graph_node (device_id) WHERE device_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_node_topic  ON platform.asset_graph_node (topic_id)  WHERE topic_id  IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_node_sensor ON platform.asset_graph_node (sensor_id) WHERE sensor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_graph_node_group ON platform.asset_graph_node (group_id, kind);

CREATE TABLE IF NOT EXISTS platform.asset_graph_edge (
    id          bigserial    PRIMARY KEY,
    group_id    bigint       NOT NULL REFERENCES platform.group(id) ON DELETE CASCADE,
    parent_id   bigint       NOT NULL REFERENCES platform.asset_graph_node(id) ON DELETE CASCADE,
    child_id    bigint       NOT NULL REFERENCES platform.asset_graph_node(id) ON DELETE CASCADE,
    relation    varchar(32)  NOT NULL DEFAULT 'contains',
    position    integer      NOT NULL DEFAULT 0,
    created     timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT chk_graph_edge_not_self CHECK (parent_id <> child_id),
    UNIQUE (parent_id, child_id, relation)
);
-- hoy: un solo padre contains (el árbol) y un solo measures por sensor; quitar estos índices relaja la regla
CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_edge_one_parent   ON platform.asset_graph_edge (child_id)  WHERE relation = 'contains';
CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_edge_one_measures ON platform.asset_graph_edge (parent_id) WHERE relation = 'measures';
CREATE INDEX IF NOT EXISTS idx_graph_edge_child ON platform.asset_graph_edge (child_id, relation);
```

- En `measures` el origen (`parent_id`) es el sensor y el destino (`child_id`) el asset: el índice único dice un
  asset medido por sensor.
- Los subárboles se leen con `WITH RECURSIVE` por `contains`; con unos miles de nodos por grupo es inmediato. Si un
  día hace falta, una tabla de cierre (ancestro, descendiente, profundidad) se añade sin tocar estas.
- Las tablas se crean en `migration.ts` (plataformas nuevas) y en un `ensureAssetGraph()` idempotente llamado desde
  `index.ts` (las existentes); el relleno de los nodos de lo que ya hay (§14) solo en `REPLICA === "1"`.

## 6. admin_api

`components/assetGraph/`: el controlador, el DAL y las reglas (`graphRules.ts`, la matriz de §3.3 y las reglas de
§4.1). Cada escritura comprueba las reglas dentro de la transacción (con el bloqueo del árbol: `SELECT … FOR UPDATE`
sobre los nodos afectados) y publica el mensaje de administración (`component: "assetGraph"`, `action`, el
`node_uid` de la raíz) para que pipelines y los visores lo vean.

| Ruta | Rol | Qué |
|---|---|---|
| `GET /asset_graph/:groupId?root=<assetId>&kinds=` | Viewer | El grafo del grupo (o el árbol de un asset raíz, o solo unos tipos de nodo): nodos con su tipo, nombre, icono, referencia y `props`; aristas |
| `GET /asset_graph/:groupId/search?q=` | Viewer | Los nodos cuyo nombre o descripción contiene el texto, con su ruta (el buscador del visor y el agente) |
| `POST /asset_graph/:groupId/folder` | Admin | `{ parentNodeUid, name, props }` crea una carpeta |
| `PATCH /asset_graph/:groupId/node/:nodeUid` | Admin | Renombra la carpeta o cambia `props` |
| `POST /asset_graph/:groupId/move` | Admin | `{ nodeUid, parentNodeUid, position }` mueve un nodo (hacer subasset, clasificar, reordenar) |
| `PUT /asset_graph/:groupId/measures/:sensorNodeUid` | Admin | `{ assetNodeUid }` el asset que mide un sensor |
| `DELETE /asset_graph/:groupId/node/:nodeUid?liftChildren=` | Admin | Borra una carpeta (§4.3); los demás nodos se borran con su cosa |
| `GET /asset_graph/:groupId/subassets/:assetId` | Viewer | Los subassets de un asset raíz con su ruta de carpetas, su posición guardada y los subjects de sus sensores de geolocalización (el panel Map, §10) |

Todas con `groupExists` y la comprobación de que los nodos y assets de la ruta son del grupo
(`middleware/groupOwnership.ts`). Las rutas actuales de assets, topics y sensores siguen como están y mantienen el
grafo al crear y borrar.

## 7. El visor y editor del grafo del grupo

Una página nueva del grupo, **Group → Asset graph** (en el menú del grupo, junto a assets, topics y sensores), con
el grafo entero del grupo: todos sus árboles, uno por asset raíz.

- **Vistas**: árbol plegable (la principal: carpetas, assets, dispositivos, topics y sensores con su icono, y un
  contador de hijos en lo plegado) y grafo dibujado (nodos y aristas, con las `measures` como flechas discontinuas,
  disposición automática por niveles). Un filtro por tipo de nodo (p. ej. solo assets y carpetas) y un buscador que
  abre la rama del nodo encontrado.
- **Detalle del nodo** a un lado: lo que es (el asset con su tipo y su posición, el dispositivo con su estado de
  conexión, el topic con su tipo y su subject, el sensor con sus medidas y el asset que mide), su ruta, su estado vivo
  (el estado del asset, el último mensaje del topic) y enlaces a su edición en las páginas de siempre y a su gemelo.
- **Editor** (Admin del grupo; el Editor solo icono, color y orden): crear, renombrar y borrar carpetas; arrastrar
  un nodo a otro padre (hacer subasset, clasificar, mover un dispositivo, pasar un sensor a otro topic); reordenar
  hermanos; asignar el asset que mide un sensor arrastrando la flecha; crear en un nodo sus hijos (un asset, un
  dispositivo, un topic, un sensor) con los formularios de siempre. Lo que las reglas (§4) no permiten no se puede
  soltar, y el motivo sale al pasar por encima; admin_api lo comprueba igualmente.
- **Varias personas a la vez**: cada cambio publica el mensaje `assetGraph` y la página lo recibe por NATS y se
  recarga; un movimiento sobre un nodo que otro acaba de cambiar se rechaza con el árbol nuevo.
- La misma vista, filtrada al árbol de un asset raíz, sale en la edición de ese asset y en el gemelo (el panel Map,
  la leyenda de subassets).
- Hecho con React Flow, que el editor de pipelines ya usa (`Pipeline/Flow.tsx`), para la vista de grafo, y la lista
  de árbol de la tabla de assets para la principal.

## 8. El gemelo digital y su pipeline

- El gemelo de un asset raíz ve **su subárbol**: los topics y sensores de sus subassets y dispositivos se ofrecen en
  sus nodos como hoy los del asset (`Topic reference`, los sensores del gemelo). `digital_twin_topic` y
  `digital_twin_sensor` siguen siendo la selección del gemelo; dejan de poder apuntar fuera de su subárbol.
- **Listen**, opción nueva *Geolocation of subassets*: se suscribe a los topics de los sensores de geolocalización de
  todos los subassets del gemelo y entrega cada mensaje con `assetUid` (el subasset) y `path` (sus carpetas, p. ej.
  `["Zona norte", "Eléctricos"]`). Rehace las suscripciones con el mensaje de administración `assetGraph`
  (`flows_manager/listen.go`).
- **AssetState**, acción nueva *Update geolocation of subassets*: escribe la posición del `assetUid` del mensaje con el
  mismo filtro que hoy (uno por subasset) y rechaza un asset que no sea subasset de su gemelo.
- Los demás nodos (alarmas, agentes, consultas DuckDB) reciben los mensajes con `assetUid` y `path`, y pueden
  agrupar por carpeta (alarmas por zona, por modelo de avión…). Las herramientas de datos de los agentes
  (`agentdata`) ganan el filtro por subárbol.

## 9. El agente de IA

El agente de un gemelo tiene que entender qué hay y cómo se relaciona («¿qué taxis de la zona norte llevan una hora
parados?», «¿qué sensor mide la temperatura del motor de la máquina 3 y por qué topic llega?», «si cae la pasarela de
la línea 1, ¿qué máquinas se quedan sin datos?»). Todo el texto que ve el agente (descripciones de herramientas,
resultados), en inglés.

- **Servidor MCP `asset_graph`** (en `pipelines/mcp_servers/asset_graph`, como `asset_state`: lee por el endpoint de
  datos de agentes, `agentdata`, con el token del gemelo; solo lectura). Herramientas:
  - `graph-overview`: el resumen del alcance (raíces, carpetas, cuántos assets, dispositivos, topics y sensores por
    carpeta);
  - `list-nodes`: nodos filtrados por tipo, carpeta o ruta, nombre o texto, con su ruta;
  - `get-node`: un nodo por su uid, nombre o ruta: su ruta, sus hijos, sus `measures` (en los dos sentidos), y lo
    vivo de lo que es (el estado y la posición de un asset, el último mensaje de un topic, las medidas de un sensor);
  - `impact`: lo que cuelga de un nodo o depende de él (los sensores y assets medidos que se quedan sin datos si cae
    un dispositivo o un topic).
- **Alcance**: el gemelo de un asset raíz ve su árbol; el de la sala de control del grupo, el grafo entero del grupo;
  el de la vista de la organización, los de sus grupos. El límite lo pone `agentdata` con el token, como hoy el grupo.
- **Contexto**: el prompt de sistema del agente recibe un resumen corto del grafo de su alcance (la raíz, las
  carpetas de primer nivel con sus cuentas, los dispositivos), acotado (unos 1500 caracteres) y regenerado cuando
  llega el mensaje `assetGraph`; el detalle, con las herramientas.
- **Las herramientas que ya tiene** resuelven por el grafo: `list-sensors` y `list-asset-states` devuelven la ruta de
  cada sensor y asset (y si es subasset y de quién); `sensor-history`, `sensor-statistics`, `latest-values`,
  `get-asset-state` y las de gráficos aceptan un sensor o un asset por su ruta (`Zona norte/Eléctricos/Taxi 0123`) y
  una carpeta para pedir todos los de dentro («la velocidad media de los taxis de la zona norte»).
- **Una skill integrada** (`builtinSkills.ts`) que explica el modelo (tipos de nodo, `contains` y `measures`,
  subassets, topics de dispositivo y del gemelo) y cuándo usar cada herramienta.
- **Escribir en el grafo**: no en estas etapas. Más adelante, el agente del grupo podrá proponer cambios (mover a una
  carpeta, crear un dispositivo) como aprobaciones que un Admin acepta.

## 10. Posición y recorrido (y el panel Map)

- **Posición**: la de cada subasset en su fila de `iot_data.assetState`, sección `geolocation`, como hoy la del asset
  del gemelo.
- **Posición fija**: la de `platform.asset.geolocation`, que tiene todo asset, también un subasset: su base (el
  aparcamiento de cada camión, el hangar de cada avión). Se edita como hoy en *Edit asset*. El panel Map la usa
  mientras el subasset no tiene posición viva (aún no ha enviado ninguna) y puede mostrarla como una marca de base,
  más discreta, unida a la posición viva; el agente la ve en `get-node` («¿qué camiones están fuera de su base?»).
- **Recorrido**: `asset_state_history` con la causa nueva `geolocation` y `state` = solo la sección `geolocation`,
  escrita en la misma transacción que la posición. **Se activa en el asset raíz para toda la flota**: una columna más
  junto a las de historial, `history_geolocation BOOLEAN NOT NULL DEFAULT false`, en la fila de `iot_data.assetState`
  del asset raíz (*Edit asset* del raíz: «Keep the route of its subassets»). Vale para todos sus subassets, los de
  ahora y los que se añadan, y para el propio raíz si se mueve. El nodo AssetState *Update geolocation of subassets*
  lee la casilla de su raíz (guardada en memoria y releída con el mensaje de administración del asset) y escribe la
  fila de cada posición que pasa el filtro; los refrescos sin movimiento no dejan fila. Retención: la de la tabla (2
  años). Una excepción por subasset («como la flota», sí, no) se podrá añadir después sin cambiar lo guardado.
- **Página Geolocation**: solo los assets raíz; `measurement_last_of_assets_geolocation` deja fuera los subassets.
- **Panel Map** (`docs/mapas.md`, M8): la capa `assets` gana el alcance `subassets` (el padre en su posición fija, sus
  subassets en vivo, la leyenda en árbol con una casilla por carpeta, colores por carpeta, agrupación de marcadores,
  estela opcional, atenuados los que llevan un rato sin posición). El alcance `group` muestra solo los assets raíz.

## 11. El dispositivo como identidad

`platform.device`:

```sql
CREATE TABLE IF NOT EXISTS platform.device (
    id            bigserial    PRIMARY KEY,
    group_id      bigint       NOT NULL REFERENCES platform.group(id) ON DELETE CASCADE,
    device_uid    varchar(40)  NOT NULL UNIQUE,
    name          varchar(190) NOT NULL,
    description   text         NOT NULL DEFAULT '',
    secret_hash   text,                       -- la contraseña, como la de los usuarios (password.go)
    secret_salt   text,
    is_disabled   boolean      NOT NULL DEFAULT false,
    props         jsonb        NOT NULL DEFAULT '{}'::jsonb,  -- fabricante, modelo, firmware, IP… (libre)
    created       timestamptz  NOT NULL DEFAULT now(),
    updated       timestamptz  NOT NULL DEFAULT now(),
    UNIQUE (group_id, name)
);
```

- **Conexión**: usuario `dev_<deviceUid>` y su contraseña, por NATS o MQTT. `auth_callout` lo reconoce por el prefijo
  (como `svc_`), comprueba la contraseña y que no esté desactivado, y le da permisos **solo sobre los subjects de los
  topics que cuelgan de él**: publicar en los de tipo `dev2*`, suscribirse a los `dtm2dev`. Nada más del grupo.
- La contraseña se genera al crear el dispositivo y se enseña **una vez**; se puede regenerar (la anterior deja de
  valer) y desactivar el dispositivo.
- Los usuarios siguen pudiendo publicar con sus credenciales como hoy (la página de móvil, las pruebas): el dispositivo
  es la forma recomendada para los equipos, no la única.
- Última conexión: `auth_callout` no escribe en la base de datos; la salud del gemelo ya cuenta los dispositivos que
  enviaron datos en la hora, ahora por dispositivo y no por topic.

## 12. Plantillas en lugar de tipos

> **Decisión del 2026-12-24 (G3a):** no se crea `node_template`. `asset_type` y `sensor_type` **son** las plantillas:
> se copian en el asset y el sensor y dejan de leerse en cada consulta; borrarlas no borra nada (`ON DELETE SET
> NULL`). Lo que sigue en esta sección describe el diseño original; el estado real está en §21.

`grafanadb.node_template` sustituye a `asset_type` y `sensor_type`:

```sql
CREATE TABLE IF NOT EXISTS grafanadb.node_template (
    id            bigserial    PRIMARY KEY,
    org_id        bigint       REFERENCES grafanadb.org(id) ON DELETE CASCADE,  -- null: predefinida
    template_uid  varchar(40)  NOT NULL UNIQUE,
    kind          varchar(16)  NOT NULL CHECK (kind IN ('folder', 'asset', 'device', 'sensor')),
    name          varchar(60)  NOT NULL,
    icon_svg      text,
    marker_svg    text,
    defaults      jsonb        NOT NULL DEFAULT '{}'::jsonb,
    is_locked     boolean      NOT NULL DEFAULT false,  -- las de las salas de control
    created       timestamptz  NOT NULL DEFAULT now(),
    updated       timestamptz  NOT NULL DEFAULT now(),
    UNIQUE (org_id, kind, name)
);
```

- Al crear un nodo desde una plantilla se **copian** su icono, su marcador y sus valores por defecto; a partir de ahí
  el nodo es independiente y cambiar la plantilla no cambia lo creado (como hoy no lo hacen los sensores ya creados al
  cambiar `default_measurements`). También se puede crear un nodo sin plantilla, eligiendo solo el icono.
- Lo que era de los tipos pasa a la cosa:
  - asset: `icon_svg`, `marker_svg`, `geolocation_mode`, `state_format` (columnas nuevas de `platform.asset`);
  - sensor: `icon_svg` y sus `measurements` (que ya tiene); el refresco y la ventana del dashboard **no pasan**: los
    dashboards de Grafana por sensor desaparecen en G2 (§15), como pide la arquitectura de cuentas
    (`docs/arquitectura_cuentas.md`);
  - carpeta y dispositivo: su icono en `props`.
- Las plantillas predefinidas son las de los tipos predefinidos de hoy; las de las salas de control, bloqueadas.
- `asset_type_id` y `sensor_type_id` se quedan, vacíos para lo nuevo, hasta que nada los lea; entonces se borran las
  columnas y las tablas.

## 13. Permisos

- Ver el grafo (la página del grupo, la vista del gemelo): Viewer del grupo.
- Crear y mover carpetas, hacer subassets, asignar `measures`, crear dispositivos y regenerar sus credenciales: Admin
  del grupo (quien hoy crea assets, topics y sensores). Cambiar el icono, el color o el orden: Editor.
- Plantillas: el administrador de la organización (quien hoy crea tipos); las predefinidas, el de la plataforma.
- `auth_callout`: los permisos del dispositivo (§11). Los de usuarios y servicios no cambian.
- Se actualiza la sección *Permissions* del `README.md` en las mismas entregas.

## 14. Migración de las plataformas existentes

Idempotente, en `REPLICA === "1"`, una etapa cada vez:

- **G1**: un nodo `asset` por cada asset (todos raíz). Nada más cambia.
- **G2**: por cada asset con topics de dispositivo, un dispositivo **sin credenciales** (`<descripción del asset> ·
  device`) que cuelga del asset y del que cuelgan esos topics; los topics del gemelo, del asset; cada sensor, de su
  topic, con `measures` a su `asset_id`. Los equipos siguen publicando como hasta ahora (con usuario) hasta que se les
  den credenciales de dispositivo. `sensor.asset_id` y `asset_topic` se mantienen al día desde el grafo mientras haya
  código que los lea.
- **G3**: una plantilla por cada tipo; los valores de cada tipo copiados a sus assets y sensores.

## 15. Etapas

### G1. El grafo con assets y carpetas (la flota)

- Las tablas `asset_graph_node` y `asset_graph_edge`, el relleno, las rutas de §6 sin `measures`, y el nodo de cada
  asset nuevo.
- Frontend: el visor y editor del grafo del grupo (§7) con carpetas y assets; su vista filtrada en la edición del
  asset raíz. En la tabla de assets, su asset padre.
- Página Geolocation: solo los assets raíz.
- Pipelines: Listen *Geolocation of subassets* y AssetState *Update geolocation of subassets*; el mensaje
  `assetGraph`.
- El recorrido: `history_geolocation` en el asset raíz y la causa `geolocation` (§10).
- El panel Map: el alcance `subassets` con la leyenda en árbol (M8 de `docs/mapas.md`).
- El agente: el servidor MCP `asset_graph` con assets y carpetas, el resumen en el contexto, las rutas en
  `list-sensors` y `list-asset-states`, la skill integrada.
- Un gemelo de ejemplo: una flota con su parking, sus carpetas y unos vehículos simulados.

### G1b. Assets físicos y conceptuales, carpetas del grupo (§18)

- admin_api: la columna `asset.nature`, las reglas nuevas de `graphRules.ts`, la posición vacía de los conceptuales, el
  cambio de tipo, los filtros de los lectores de posiciones; la corrección de las salas de control en el frontend y
  en `graphtext` (§18.9).
- Frontend: Físico o Conceptual al crear y editar un asset; la vista **Contenidos**; las carpetas del grupo en el
  editor del grafo; el icono de los conceptuales.
- El agente: el tipo de cada asset y las carpetas del grupo en `asset_graph`, el resumen y la skill.
- Los gemelos de clase de `digital_twin_examples` sobre assets conceptuales, en la carpeta de su asignatura.

### G2. Dispositivos, topics y sensores en el grafo

- `platform.device`, los nodos `device`, `topic` y `sensor`, las aristas `measures`, la migración.
- `auth_callout`: `dev_<uid>`, sus permisos por los topics de su subárbol; la regeneración y la desactivación.
- Frontend: los dispositivos en el editor del árbol (crear, ver sus credenciales una vez, regenerarlas), los topics y
  sensores bajo ellos; la creación de un asset con sus topics pasa a crear su dispositivo.
- La salud del gemelo por dispositivo.
- **Sin dashboards de Grafana por sensor**: los sensores nuevos ya no crean el suyo; la migración borra los que hay
  (en Grafana y en `grafanadb.dashboard`) y las columnas `sensor.dashboard_id` y `sensor.dashboard_url`; el enlace
  al dashboard sale de las tablas y de la página Geolocation. Los datos se ven en el visor del gemelo y en el
  detalle del nodo (§7).
- El visor y editor con dispositivos, topics, sensores y las flechas `measures`.
- El agente: dispositivos, topics y sensores en `asset_graph`, la herramienta `impact`, y las herramientas de datos
  aceptando rutas y carpetas.

### G3. Plantillas

- `node_template`, las columnas nuevas de `asset` y `sensor`, la copia de los tipos.
- Frontend: los formularios de asset y sensor eligen plantilla o icono; las páginas de tipos pasan a ser la biblioteca
  de plantillas (unos 45 ficheros del frontend y 20 de admin_api tocan los tipos hoy).
- Al final, sin lectores, se borran `asset_type`, `sensor_type` y sus columnas.

## 16. Preguntas respondidas (2026-12-24)

1. ¿Dónde se activa el recorrido? En el asset raíz, para toda la flota (§10).
2. ¿Siguen los dashboards de Grafana por sensor? No: desaparecen en G2 (§15).
3. ¿Cuentan los subassets en las salas de control y los contadores del grupo? Sí (§4.1, regla 8).
5. ¿La asignatura es un asset con los temas como subassets? No: una carpeta del grupo, y cada tema un asset raíz con
   su gemelo (§18.3).
6. ¿Pueden mezclarse los tipos (un subasset físico dentro de un tema conceptual)? No en la contención: casi siempre es
   uso, y se resolverá con la relación `uses`; la raíz física con subassets conceptuales, si hace falta (§18.2,
   §4.4).
7. ¿Por dónde se abren los gemelos conceptuales? Por la vista **Contenidos**, junto al mapa (§18.6).
4. ¿Puede un subasset tener su propia posición fija? Sí, su base, además de la viva (§10).

## 17. Estado de G1 (2026-12-24)

G1 está escrito, sin probar en una plataforma:

- admin_api: las tablas, la vista `asset_graph_parent`, el relleno al arrancar (réplica 1), el nodo de cada asset nuevo
  y la limpieza de carpetas huérfanas; las rutas de §6 y además `GET /asset_graph/:groupId/routes/:assetId?hours=`
  (el recorrido de los subassets, como mucho 1000 puntos cada uno); las rutas de un asset comprueban que es del grupo.
  `parentAssetId` en las listas de assets; un subasset no puede tener gemelo; `history_geolocation` en el asset raíz.
  La capa `assets` acepta el alcance `subassets` y `trailHours` (1–168).
- auth_callout: `assetgraph.Group_<uid>`, suscripción para los miembros del grupo.
- pipelines: Listen *Geolocation of subassets*; AssetState *Update geolocation of subassets*, que toma el subasset por
  `assetUid` o, sin él, por `assetDescription` (la descripción, única en el grupo: un nodo Function que simula una
  flota nombra sus vehículos); el recorrido con causa `geolocation`. El servidor MCP `asset_graph` (`graph-overview`,
  `list-nodes`, `get-node`; paquete `agentdata/graphtext`), el resumen en el system prompt y las rutas de cada asset
  en `list-sensors` y `list-asset-states`.
- admin_api: la skill integrada `asset-graph` y `asset_graph` en la lista de servidores MCP del nodo AI Agent.
- frontend: Group admin → *Asset graph* (árbol y grafo, búsqueda, filtro por tipo, detalle; carpetas, arrastrar,
  ordenar, color); la columna *Parent* de la tabla de assets; la página Geolocation y el alcance `group` del panel Map
  solo con los assets raíz; el alcance `subassets` del panel Map (la posición guardada en el estado de cada subasset y
  en vivo por NATS desde sus sensores, o leída otra vez, como mucho cada 3 s, cuando cambia su estado; la leyenda de
  carpetas; atenuados tras 10 min; el anillo de su base; la estela); la casilla del recorrido en State history.
- El gemelo de ejemplo `digital_twin_examples/taxi_fleet`.

Queda para después: la agrupación de marcadores del panel Map, y la vista del grafo filtrada en la edición del asset
raíz (§7).

## 18. Assets físicos y conceptuales (G1b, diseño 2026-12-24)

Hasta ahora todo asset es una cosa que está en un sitio: una nave, un camión, una bomba. Para la docencia hace falta
otra clase de asset: el **marco de un contenido**, como el tema *Análisis dinámico* de una asignatura, con su gemelo
(sus diapositivas, su pipeline, su chat), que no está en ningún sitio pero sí se organiza: sus partes (el carro de un
grado de libertad, la barra) son sus subassets, en carpetas.

### 18.1 El tipo del asset

| Tipo | Qué es | Posición |
|---|---|---|
| `physical` | una cosa en un sitio: lo de hasta ahora (y el valor por defecto) | fija, y viva si se mueve |
| `conceptual` | el marco de un contenido: un tema, una práctica, un caso de estudio | ninguna |

- Una columna nueva `platform.asset.nature` (`text NOT NULL DEFAULT 'physical'`, `CHECK (nature IN ('physical',
  'conceptual'))`), con su `ensure…` idempotente en todas las réplicas; los assets que hay quedan físicos.
- Separada de `context`, que dice qué cubre una sala de control (`asset`, `group`, `organization`): una sala de
  control es una vista sobre otros assets, ni física ni conceptual, y sigue como hoy (§4.1, regla 7). Sus assets
  virtuales se quedan con `nature = 'physical'` y el `context` que tienen; las reglas los distinguen por `context`.
- Las plantillas de G3 llevarán su tipo por defecto.

### 18.2 Qué cambia en un asset conceptual

- **Sin posición**: `geolocation` queda vacía (NULL) y no se busca su edificio o planta del grupo
  (`findGroupGeojsonData`). El formulario de crear se salta el paso del mapa.
- **No sale en los mapas**: ni en la página Geolocation ni en las capas `assets` del panel Map (ningún alcance); no
  tiene la casilla del recorrido.
- **Sin sensores de geolocalización** (*Mobile geolocation*, *Geolocation*): admin_api los rechaza en un asset
  conceptual y en sus subassets. Los demás sensores sí: el acelerómetro del móvil de los alumnos en la clase de
  dinámica, los valores de un simulador.
- **Su grafo**, con las mismas reglas que el de un físico: carpetas y un nivel de subassets, un gemelo y un pipeline
  por asset raíz.
- **Su gemelo** puede tener paneles Map con capas geo (una lección sobre inundaciones): lo que no tiene es marcador.
- **Los subassets, del mismo tipo que su raíz** (regla 9, abajo). Casi todo lo que parece mezclar tipos es **uso**,
  no contención, y se resolverá con la relación `uses` (§4.4):
  - un tema que usa la máquina universal del laboratorio: como subasset perdería su gemelo (mantenimiento, alarmas)
    y solo podría estar en un tema, cuando la usan *Ensayo de tracción*, *Fatiga* y las prácticas de otra
    asignatura;
  - un caso de estudio sobre un puente monitorizado, que tiene su propio gemelo;
  - una línea de autobús (un concepto con estado: retrasos, frecuencia) y los autobuses que la cubren, que cambian de
    línea y siguen siendo subassets de la empresa.

  Los kits de sensores de los alumnos, que existen solo para un tema, son dispositivos en G2 (`device`), no assets:
  un asset conceptual ya puede contenerlos.

  La única contención mixta con sentido es una **raíz física con subassets conceptuales** que necesitan estado o
  alarmas propios, que una carpeta no tiene: el *Proceso de pintura* de una planta con su OEE, una *Orden de
  fabricación*, el *Plan de mantenimiento anual*. Si aparece la necesidad, la regla 9 se relaja solo en ese sentido.

### 18.3 Las carpetas del grupo

Para poner la asignatura por encima de sus temas, las carpetas pueden estar en el **nivel superior del grupo**, sin
asset por encima. Solo clasifican: contienen carpetas y assets raíz.

```
Resistencia de Materiales          (carpeta del grupo)
├── Bloque I                       (carpeta del grupo)
│   ├── Análisis dinámico          (asset conceptual raíz, con su gemelo)
│   │   ├── Modelos                (carpeta)
│   │   │   ├── Carro de 1 GDL     (subasset conceptual)
│   │   │   └── Barra              (subasset conceptual)
│   └── Energía potencial          (asset conceptual raíz, con su gemelo)
└── Bloque II
    └── Problemas termomecánicos   (asset conceptual raíz, con su gemelo)
Valencia                           (carpeta del grupo)
└── Planta norte                   (asset físico raíz)
```

- Si la asignatura fuera un asset y los temas sus subassets, los temas se quedarían sin gemelo (uno por asset raíz) y
  todas las clases irían en un pipeline. Con la carpeta del grupo cada tema conserva el suyo.
- Encaja sin cambiar el esquema: un asset dentro de carpetas del grupo sigue siendo raíz, porque no tiene ningún
  asset por encima; la vista `asset_graph_parent` ya sube a través de las carpetas y da `parent_asset_id` NULL.
- Valen para los dos tipos: *Valencia / Planta norte* ordena los físicos igual.
- Una carpeta del grupo puede mezclar físicos y conceptuales: solo clasifica.

### 18.4 Reglas nuevas (`graphRules.ts`)

Se añaden a las de §4.1, que siguen:

9. **Mismo tipo**: un subasset es del tipo de su asset raíz. Mover un asset debajo de otro de distinto tipo se
   rechaza, con el motivo.
10. **Carpetas del grupo**: una carpeta puede ser raíz. Lo que hay debajo de ella hasta el primer asset (carpetas y
    assets raíz) es del nivel del grupo; debajo de un asset todo sigue como hoy. Una carpeta del grupo no contiene
    dispositivos, topics ni sensores (la matriz de §3.3 ya lo dice: `folder` → `folder`, `asset`).
11. **Salas de control**: pueden estar dentro de carpetas del grupo (se ordenan como cualquier asset raíz), pero
    siguen sin carpetas ni subassets propios.
12. **Borrar una carpeta del grupo**: como cualquier carpeta (§4.3), vacía o subiendo sus hijos; los que suben a la
    raíz siguen siendo raíz.

### 18.5 Cambiar el tipo

En Edit asset, un Editor (como el resto de la edición del asset):

- **De físico a conceptual**: solo si ni el asset ni sus subassets tienen sensores de geolocalización ni el
  recorrido activado; su posición fija se borra (se avisa). Sus subassets cambian con él.
- **De conceptual a físico**: pide la posición (el paso del mapa), y la de sus subassets, que empiezan en la de su
  raíz.

### 18.6 La vista Contenidos

Los gemelos se abren hoy desde el mapa, donde un conceptual no aparece. La página de inicio tiene, junto al mapa,
una vista **Contenidos**:

- el árbol de los assets conceptuales de los grupos del usuario: grupo → carpetas del grupo → assets raíz, con su
  descripción, su icono y el botón que abre su gemelo (los subassets se ven al desplegar un asset, sin botón: no
  tienen gemelo);
- buscar por nombre; recordar lo desplegado (estado persistente, como las otras vistas);
- un grupo sin conceptuales no sale; si el usuario no tiene ninguno, la pestaña no se muestra.

Los físicos siguen en el mapa; las carpetas del grupo también ordenan su lista en la página Geolocation (después).

### 18.7 El resto de la plataforma

- **Editor del grafo** (Group admin → Asset graph): el icono de libro para los conceptuales, *subasset conceptual*
  en la etiqueta, *New folder* también en el nivel superior (sin nada elegido), y arrastrar a la raíz o a una
  carpeta del grupo; el filtro por tipo añade *Physical* y *Conceptual*.
- **Tabla de assets y formularios**: la columna *Nature*; Físico o Conceptual al crear (un conceptual sin el paso del
  mapa) y al editar (§18.5).
- **Contadores**: los del grupo y las salas de control cuentan los físicos y los conceptuales por separado; la
  disponibilidad, el MTBF/MTTR y «assets sin datos» solo los físicos (un tema no se avería), el estado y las alarmas
  de los dos.
- **Agente de IA**: `asset_graph` dice el tipo de cada asset y muestra las carpetas del grupo; `graph-overview` y el
  resumen del system prompt agrupan por ellas (un asistente de una clase lista los temas de su asignatura); la skill
  `asset-graph` explica los dos tipos. `geo_data` y `point-values` no aceptan un asset conceptual como punto (no tiene
  posición), con el motivo.
- **Pipelines**: nada cambia en sus nodos; *Geolocation of subassets* y *Update geolocation of subassets* no tienen
  nada que hacer en un asset conceptual (sin sensores de geolocalización), y el AssetState lo rechaza con el motivo.
- **Permisos**: los de los assets (§13): el Editor crea, edita y cambia el tipo; el Admin crea, mueve y borra las
  carpetas, también las del grupo.

### 18.8 Los ejemplos

Los gemelos de clase (`class_dynamic_analysis`, `class_potential_energy`, `class_thermomechanical_problems`) pasan a
crearse sobre assets conceptuales, dentro de una carpeta de su asignatura; sus README lo explican. Sus `viewer_data.zip`
no cambian (el tipo es del asset, no de los datos del visor).

### 18.9 Una corrección de G1

La página del grafo del frontend (`assetGraphModel.ts`, `AssetGraphContainer.tsx`) y `agentdata/graphtext` reconocen
las salas de control por `context === "virtual"`, un valor que no existe: son `group` y `organization`. admin_api lo
hace bien (`context !== "asset"`), así que las reglas se cumplen; fallan el aviso inmediato al arrastrar y la etiqueta
*control room*. Se corrige en G1b: un asset es sala de control si su `context` no es `asset`.

## 19. Estado de G1b (2026-12-24)

Escrita entera, sin probar todavía en una plataforma.

- **admin_api**: la columna `nature` (`varchar(16)`, con el `CHECK` `chk_asset_nature`) en `ensureAssetGraphTables`,
  en todas las réplicas. Los `SELECT` de los assets dan `nature`, y la posición con `COALESCE(…, 0)`; un asset
  conceptual se guarda con `geolocation` vacía y no pasa por `findGroupGeojsonData`; `updateGroupAssetsLocation` lo
  salta. Crear un asset conceptual con sensores de geolocalización, crear o editar uno de esos sensores en él
  (`conceptualAssetSensorProblem`) y encender su ruta dan 400/409 con el motivo. El cambio de tipo (§18.5) en el `PATCH`
  del asset: solo en un asset raíz que no sea sala de control, sus subassets con él (`setNatureOfSubassets`). Las
  reglas: carpetas en la raíz (`moveProblem` con `parentId` null, `newFolderProblem` con padre null), regla 9 con
  `nature` en `RuleNode`, salas de control en carpetas del grupo. `removeOrphanFolders` desaparece: al borrar un asset
  se borran solo sus carpetas que quedan vacías (`foldersOfAsset` + `removeEmptyFolders`), y las que guardan assets se
  quedan como carpetas del grupo. El nodo del grafo y los assets de la sala de control llevan `nature`; el resumen de la
  organización cuenta `conceptualAssets` aparte, sin disponibilidad ni MTBF. Skill `asset-graph` 1.1.
- **pipelines**: `common.Asset.Nature`; el AssetState rechaza las acciones de geolocalización en un asset conceptual;
  `graphtext` dice el tipo, cuenta los conceptuales, pone las carpetas del grupo en las rutas y reconoce las salas de
  control por `context` (§18.9); `geo_data` no acepta un asset conceptual como punto.
- **frontend**: el tipo en Create asset y Edit asset (sin posición ni *Select location* si es conceptual; el aviso del
  cambio; un subasset muestra el de su raíz), la columna *Nature*, la ruta oculta en State history. La página del grafo:
  filtro Physical/Conceptual, el libro, *New group folder*, soltar carpetas arriba, `dropProblem` con las reglas nuevas
  y §18.9. La vista **Contenidos** (`Contents/ContentsPanel.tsx`, `contentsModel.ts`): un botón *Contents* arriba a la
  derecha del mapa, que abre el panel; lee el grafo de cada grupo con assets conceptuales; expansión recordada en la
  sesión. El mapa de inicio y la capa de assets del panel Map dejan fuera los conceptuales; el switcher los encuentra.
  La sala de control no los marca sin datos; el resumen de la organización dice cuántos hay.
- Se corrigió de paso un fallo de G1: la columna *Parent* de la tabla de assets movió las celdas que leía el botón de
  editar (radio del icono, posición); ahora lee la fila (`row.original`).
- **Pendiente**: reordenar lo que está en la raíz (los assets raíz y las carpetas del grupo no tienen arista, así que
  no tienen posición: se ordenan por nombre); un aviso en Create sensor antes de enviar un sensor de geolocalización a
  un asset conceptual (hoy lo dice el 400 del servidor).

## 20. G2 por partes y estado de G2a (2026-12-24)

G2 se entrega en cuatro partes, cada una desplegable por sí sola:

- **G2a** (escrita, sin probar en una plataforma): `platform.device` (sin credenciales) y los nodos `device`, `topic`
  y `sensor` con sus aristas `measures`, hechos por admin_api de lo que tiene cada asset (§14): al arrancar
  (`REPLICA === "1"`), al leer el grafo, al escribir en él y al crear un asset o un sensor (`createMissingGraphNodes`,
  `syncGroupNodes`, con el bloqueo del grupo). Un dispositivo por asset con topics de dispositivo, "<asset> · device";
  los topics del gemelo (de `digital_twin_topic`) bajo el asset; un topic con varios assets, bajo el primero que lo
  tiene en `asset_topic`. Lo que pierde su padre (se borró su asset) se borra y se vuelve a hacer si sigue; el
  dispositivo sin nodo se borra. `measures` se guarda sensor → asset (el índice único: un asset por sensor) y la API lo
  da asset → sensor, como lo leen la página y `graphtext`. Los dispositivos, topics y sensores no se mueven en el grafo
  (siguen a su asset). La página del grafo los muestra con sus uids, tipos y referencias; el agente los encuentra por
  sus uids (skill `asset-graph` 1.2).
- **G2b** (escrita, sin probar en una plataforma): las credenciales `dev_<deviceUid>` en `auth_callout` (`device.go`,
  §11): contraseña como la de los usuarios (pbkdf2), permisos solo sobre los topics que cuelgan del dispositivo en el
  grafo (publicar en `dev2*`, suscribirse a `dtm2dev`), con el control de acceso NATS de la organización, el grupo y
  cada topic. A diferencia de §11, los dispositivos hechos solos no tienen contraseña hasta que un administrador la da
  (*Give a password*); se enseña una vez y una nueva anula la anterior. Rutas de admin_api (un Admin):
  `POST /asset_graph/:groupId/device`, `PATCH …/device/:nodeUid` (nombre, descripción, `isDisabled`),
  `POST …/device/:nodeUid/password`, `DELETE …/device/:nodeUid` (sin topics). Un topic de dispositivo se mueve con
  `/move` solo a otro dispositivo de su asset; los del gemelo se quedan bajo el asset; `asset_topic` no cambia (el topic
  sigue siendo del mismo asset). Los permisos se calculan al conectar: desactivar o cambiar la contraseña no corta una
  conexión abierta (queda para más adelante, con `$SYS.REQ.SERVER.PING.CONNZ` o `kick`).
- **G2c** (escrita, confirmada por el usuario, sin probar en una plataforma): sin dashboards de Grafana por sensor. Un
  sensor nuevo no crea el suyo; `removeSensorDashboards` (`sensor/sensorDashboardsMigration.ts`, réplica 1, una vez:
  no hace nada sin la columna) toma los dashboards de los sensores, borra las columnas `sensor.dashboard_id` y
  `dashboard_url` **antes** de borrarlos (su clave ajena era `ON DELETE CASCADE`: borraría el sensor) y luego los borra
  de `grafanadb.dashboard` con sus filas de `dashboard_tag`, `dashboard_version`, `dashboard_acl`, `star`, `alert` y
  `annotation`, en una transacción. Se conservan los de los gemelos y los de monitorización de la plataforma (los
  sensores de tipo `Service logs`, `Host metrics`, `Container metrics`, `Volume metrics`, `WAL archiver metrics`),
  que siguen creándose en la carpeta del grupo principal, pero sin enlace con su sensor. El estado de los sensores
  (que salía de las alertas de Grafana de su dashboard) pasa a ser nulo; la página Geolocation los da por buenos. En
  el frontend: sin columnas de dashboard en la tabla de sensores; pulsar un sensor en Geolocation avisa de que sus
  datos se ven en el gemelo, y en el modelo 3D el marcador abre o cierra su tarjeta. Un admin_api anterior
  falla con los sensores de una base así migrada (volver a él pide recrear las columnas).
- **G2d** (escrita, sin probar en una plataforma):
  - Salud: el panel Health cuenta los dispositivos del grafo de cada asset (`controlRoomData.ts`: cada uno con sus
    topics; vivo si alguno de los que envía, `dev2*`, guardó un mensaje en la hora; los desactivados no cuentan).
  - `measures` a mano: `PUT /asset_graph/:groupId/measures/:sensorNodeUid` `{ assetNodeUid }` (un Admin), un asset
    del árbol del asset del sensor (su raíz y los subassets de la raíz), nunca una sala de control
    (`measuresProblem`); el sensor sigue siendo de su asset (`sensor.asset_id`), solo cambia la arista. En la página
    del grafo, un desplegable en el detalle del sensor.
  - El agente: `asset_graph__impact` (`graphtext/impact.go`); los nodos y los assets de las herramientas de datos por
    su ruta (`North/Electric/Taxi 0123`, bastan los últimos niveles); `under` en `list-sensors` y
    `list-asset-states` (un sensor entra si su asset o el que mide está debajo); `sensor_history__folder-statistics`
    (`POST /v1/agentdata/folder_statistics`: un campo en todos los sensores de una carpeta, cada uno y el total, como
    mucho 100 sensores). Skill `asset-graph` 1.4.
  - Queda para más adelante: las herramientas de gráficos con carpetas (una serie por sensor de la carpeta) y los
    nodos de los pipelines con `path`.

## 21. G3: plantillas (2026-12-24; retiradas, §26)

Decisiones del usuario:

- Los tipos evolucionan a plantillas: no hay tabla `node_template` (§12).
- Una plantilla de asset tendrá su subárbol (dispositivos, topics, sensores con sus referencias) y, opcionalmente, su
  gemelo: el formulario del gemelo y su `viewer_data.zip` en el bucket; solo los datos del visor, no los datos S3 ni
  los resultados FEM guardados.
- El zip se aplica en el servidor (admin_api lo lee del bucket entrada a entrada).
- Plantillas por organización; para llevarlas a otra, subir y bajar su `.zip`.

Etapas:

- **G3a** (escrita, sin probar en una plataforma):
  - `ensureTemplateColumns` (`components/template/templateColumns.ts`, todas las réplicas antes de servir, con un
    bloqueo consultivo): columnas `type_name`, `icon_svg_file_name`, `icon_svg_string`, `geolocation_mode`,
    `marker_svg_file_name`, `marker_svg_string`, `asset_state_format` en `asset`; `type_name`, `icon_svg_file_name`,
    `icon_svg_string` en `sensor`; `nature` en `asset_type`. Los rellena una vez desde los tipos (los sensores sin
    medidas propias toman las del tipo) y cambia las claves ajenas a `ON DELETE SET NULL`.
  - Triggers `trg_copy_asset_template` y `trg_copy_sensor_template`: copian la plantilla al insertar y al cambiar de
    plantilla, en cualquier camino que cree assets o sensores (formularios, organizaciones, salas de control, sensores
    móviles).
  - Las consultas leen de la cosa (`asset.type_name AS "assetType"`, `sensor.type_name AS "sensorType"`, el icono, el
    marcador y el modo de geolocalización); las listas de assets y sensores llevan su icono.
  - Editar una plantilla con `applyToExisting: true` la copia otra vez a lo hecho con ella (`applyAssetTemplate`,
    `applySensorTemplate`); un asset nuevo sin tipo propio toma la naturaleza de su plantilla; un asset solo puede
    usar plantillas de la organización de su grupo.
  - Frontend: *Asset templates* y *Sensor templates*; la naturaleza en la plantilla de asset (columna y formularios);
    *Copy the changes…* al editar; `typeLookup.ts` dibuja con la copia de la cosa; los formularios de edición
    conservan la copia si la plantilla se borró.
- **G3b** (escrita, sin probar en una plataforma):
  - `asset_type.structure` (jsonb): `{ topicsRef, sensorsRef, devices: [{ name, topicsRef }] }`
    (`template/templateStructure.ts`: `parseStructure`, `structureProblems` —referencias, tipos de topic, medidas,
    plantillas de sensor de la organización, dispositivos con topics de dispositivo, sin repetir—). Se valida al crear
    y editar la plantilla.
  - *Create asset* rellena sus ficheros de topics y sensores con los de la plantilla (editables) y manda `devices`;
    admin_api los comprueba antes de crear nada y, tras crear el asset, hace cada dispositivo "<asset> · <nombre>" con
    sus topics (`applyTemplateDevices`; el dispositivo por defecto se borra si queda vacío, o se usa si se llama igual).
  - *Save as template*: `POST /asset_type_from_asset/:groupId/:assetId` `{ type }` (un Admin del grupo):
    `templateFromAsset` copia el aspecto, la naturaleza y `structureOfAsset` (topics sin la marca del asset que los
    creó, el esquema de los que escribe el usuario, sensores con sus medidas, dispositivos del grafo sin el nombre del
    asset delante). En la página del grafo, en el detalle de un asset.
  - Las plantillas de sensor ya no piden el refresco ni la ventana del dashboard (opcionales en admin_api).
  - Corrige G3a: los DTO de las plantillas aceptan `applyToExisting` (la validación rechazaba la edición).
- **G3c** (escrita, sin probar en una plataforma):
  - `asset_type.twin` (jsonb, null sin gemelo; `template/templateTwin.ts`): lo que la base de datos guarda del gemelo
    —su formulario (tipo, ficheros FEM máximos, GPU, chat sin el chat de Telegram), `viewer_settings`, el formato del
    simulador, el pipeline, el layout del visor (`viewer_layout`) y las filas de `digital_twin_slide_model`—.
  - Sus ficheros se copian en el servidor, de bucket a bucket (`CopyObject`), a `org_data/org_<id>/templates/<uid>/twin/`
    con las mismas claves relativas: las carpetas `slides` (modelos 3D, modelos y resultados FEM de cada diapositiva y
    cuadro, escenas del lienzo) y `viewerImages`. Lo mismo que lleva el *Download all (.zip)* del visor; no `s3_data`,
    ni las carpetas de subida (`femIncoming`, `geoIncoming`), ni `cfd_cache`, ni los documentos de conocimiento.
    No se guarda un zip: copiar objeto a objeto evita leer y escribir 2 GB en admin_api.
  - *Save as template* lo hace si el asset tiene gemelo (si falla, la plantilla no se queda a medias).
  - *Create asset* con una plantilla con gemelo (opción *Digital twin*, por defecto sí; `withTwin` en el cuerpo):
    admin_api crea el gemelo con la descripción del asset, sus topics y su pipeline por defecto, guarda el layout, los
    ajustes y las filas de modelos, responde, y después copia los ficheros; el pipeline de la plantilla va al final
    (`updateDigitalTwinPipeline`, con sus comprobaciones) y `refreshTwinFromModels` avisa a pipelines. El usuario puede
    cerrar la página. Los sensores de los modelos que el asset no tiene son un aviso, no un error. Un asset sin
    `dev2pdb_1` hace un gemelo sin dashboard de Grafana (antes fallaba).
  - Editar la plantilla permite quitarle el gemelo (`removeTwin`); borrarla borra sus ficheros. La tabla tiene la columna
    *Digital twin*.
  - Lo que quedaba pasa a G3c2.
- **G3c2** (escrita, sin probar en una plataforma):
  - El `.zip` de una plantilla, para llevarla a otra organización o plataforma (`template/templatePackage.ts`,
    `templatePackage.controller.ts`; un administrador de la organización): `template.json` (formato
    `osi4iot-asset-template`, versión 1: la plantilla, las plantillas de sensor que nombra su estructura, la parte del
    gemelo que guarda la base de datos y la lista de sus ficheros) y `twin/<ruta>` con cada fichero del gemelo.
  - Lo escribe y lo lee el navegador (los `zipStream` del visor); admin_api da y toma cada parte:
    `GET asset_type_package/:orgId/:assetTypeId`, `GET asset_type_file/:orgId/:assetTypeId?path=`,
    `POST asset_type_import/:orgId` `{ package, type }`, `POST asset_type_upload_file/:orgId/:assetTypeId?path=`
    (multer-s3) y `POST asset_type_import_done/:orgId/:assetTypeId`. Los ficheros pasan por admin_api (sin URLs
    firmadas: funciona también en plataformas sin `AWS_PUBLIC_ENDPOINT`).
  - Al cargar se comprueba todo antes de crear nada: el SVG del icono y del marcador sin scripts, las medidas de las
    plantillas de sensor, la estructura, el layout del visor (`validateViewerLayout`), las filas de modelos, el pipeline
    (una lista JSON) y las rutas de los ficheros (`slides/…` o `viewerImages/…`, sin `..`). Se crean las plantillas de
    sensor que la organización no tiene (las que tiene se dejan como están). Un nombre que ya existe da 409 y la página
    pide otro.
  - El gemelo de una plantilla cargada queda incompleto (`twin.complete = false`) hasta `asset_type_import_done`, que
    cuenta sus ficheros; uno incompleto no se da a los assets nuevos (aviso) ni se descarga.
  - En la tabla de plantillas: un icono de descarga por fila y el botón *Load template (.zip)*.
  - El progreso de la copia al gemelo de un asset nuevo: tabla `digital_twin_template_copy` (total, copiados, estado
    `copying` → `pipeline` → `done` o `error`), `GET asset_twin_copy/:groupId/:assetId`. *Create asset* lo sigue en un
    aviso mientras la página está abierta.
  - Corrige de G3a `getSensorTypeByTypeAndOrgId` (filtraba por una columna de `sensor`) y la ruta
    `GET /asset}_type/...` (llave de más, anterior).
- **G3d** (escrita, sin probar en una plataforma):
  - **Plantillas de la plataforma** (decisión del usuario, 2026-12-24: las de los ejemplos, una sola vez en el bucket):
    una fila de `asset_type` con `org_id` NULL (`isPlatform`), sus ficheros en `platform_templates/<uid>/twin/`. Todas
    las organizaciones la ven en su lista y crean assets con ella (las consultas por organización incluyen
    `org_id IS NULL`); solo un administrador de la plataforma la carga (`platform: true` en `asset_type_import`), la
    edita o la borra. Nombra solo plantillas de sensor predefinidas (las tiene toda organización) y no crea ninguna;
    su nombre no puede ser el de una plantilla de ninguna organización. En la tabla, *OrgId* dice *Platform*.
  - `digital_twin_examples/build_templates.py` hace `templates/asset_template_<ejemplo>.zip` de cada ejemplo:
    `template.json` (nombre, naturaleza, icono, estructura de `assetTopicsRef.json`/`assetSensorsRef.json`, ajustes del
    formulario del gemelo) y su `viewer_data.zip` tal cual. Al cargarlo, el navegador hace el gemelo de la plantilla con
    las funciones del visor (`viewerDataTemplate.ts`: `readViewerDataFiles`, `parseViewerConfig`, `readModel` para los
    sensores de cada modelo, `sanitizeCanvasScene`, `pipelineNodesOf`) y pone cada parte donde la guarda un gemelo.
    Los layouts de los nueve ejemplos pasan `validateViewerLayout`.
  - Los resultados FEM que llegan solo en JSON (los de los ejemplos) se convierten a Parquet cuando un asset recibe el
    gemelo: admin_api publica `femResults create` de cada uno, como en una subida (`femResultsToConvert`).
  - Corrige: editar o borrar una plantilla por `type` o `asset_type_uid` cambiaba las de ese nombre de todas las
    organizaciones (el `UPDATE`/`DELETE` no filtraba por organización); ahora es por id.
  - No se renombran las tablas (`asset_type`, `sensor_type`): el nombre interno no se ve y cambiarlo tocaría pipelines
    y Grafana sin ganar nada.
- **G3e** (escrita, sin probar en una plataforma):
  - **El subárbol en la plantilla**: la estructura añade `folders` (por su ruta desde el asset, cada una después de su
    carpeta madre; hasta 50 y 5 niveles) y `subassets` (nombre, carpeta, plantilla de su aspecto por nombre, y sus
    topics, sensores y dispositivos, como los del asset; hasta 100). *Save as template* los lee del grafo (un subasset
    se guarda con su nombre sin el del asset delante). Create asset los crea (opción *Folders and subassets*, sí por
    defecto): las carpetas bajo el asset, y cada subasset donde está el asset y de su naturaleza, con la plantilla de
    su nombre en la organización (o de la plataforma) o la del asset si no hay ninguna, colocado en su carpeta. Se
    llama como en la plantilla, porque los pipelines del gemelo pueden nombrarlo así («Taxi 01»), o «<asset> · <nombre>»
    si el grupo ya tiene un asset con ese nombre. Lo que no se puede crear es un aviso, no un fallo. La plantilla de
    `taxi_fleet` lleva sus seis taxis en *Electric* e *Hybrid*.
  - **El progreso de la copia en el visor**: `GET /digital_twin_template_copy/:groupId/:digitalTwinId` (un Viewer); el
    menú *Viewer data* dice cuánto lleva mientras el servidor copia (y no deja cargar ni descargar), y un aviso dice
    cuándo acaba, para abrir el gemelo otra vez.

## 22. G4: todo desde el grafo (diseño aprobado, 2026-12-24)

Decisiones del usuario (2026-12-24):
- Los assets, carpetas, subassets, dispositivos, topics y sensores se crean y se editan desde el grafo.
- Desaparecen las páginas *Assets*, *Sensors*, *Topics*, *Measurements*, *Digital twins* y *Dashboards*.
- Cada asset raíz se crea con su gemelo digital (pipeline por defecto, visor vacío); borrar el asset borra su gemelo.
- Los dashboards de Grafana desaparecen: todos los gráficos se ven en el visor (paneles `chart` y `dataChart`).

### 22.1 La página

- Dos columnas: el árbol (o el grafo dibujado) a la izquierda y un **panel** a la derecha, más ancho que hoy, con el
  detalle del nodo elegido o el formulario que se está llenando. Desaparecen los `window.prompt` y `window.confirm`.
- **Crear donde se está**: cada fila tiene un botón **+** (y el menú del botón derecho) con lo que ese nodo puede
  contener según las reglas (§4): en una carpeta, *Folder* y *Asset*; en un asset raíz, *Folder*, *Subasset*,
  *Device* y *Topic* (del gemelo); en un subasset, lo mismo sin *Subasset*; en un dispositivo, *Topic*; en un topic,
  *Sensor*. Arriba, *Asset* y *Folder* del grupo. Lo que no cabe no se ofrece; el panel abre el formulario con el
  padre ya puesto.
- **Detalle editable**: el panel enseña lo de hoy (§7) y lo que se puede cambiar se cambia allí (nombre o
  descripción, icono y color, posición del asset, medidas del sensor, esquema y control de acceso del topic,
  contraseña y estado del dispositivo). *Delete* dice antes lo que se lleva (sus hijos, su gemelo, sus datos).
- **El gemelo** en el detalle del asset raíz: *Open* (el visor) y *Settings* (el formulario del gemelo de hoy).
- **Varios a la vez**: selección con Ctrl/Mayús para mover o borrar varios nodos.
- Las **medidas** (hoy la página *Measurements*) pasan a una pestaña del detalle del sensor y del topic: sus últimos
  mensajes, paginados, y su descarga.
- Un Viewer ve el grafo y los detalles sin los botones de cambiar y abre los gemelos; un Editor, lo de hoy (icono,
  color, orden). Se llega a un gemelo desde el grafo y desde la página Geolocation.

### 22.2 Los formularios

- Los de siempre (`CreateAsset`, `EditAsset`, `CreateTopic`, `EditTopic`, `CreateSensor`, `EditSensor`,
  `EditDigitalTwin`) se separan de las tablas: reciben el padre y devuelven el nodo hecho, sin el estado de la tabla
  (`backToTable`, contextos de opciones). Se ven dentro del panel.
- **Asset**: el de Create asset, con la plantilla, su estructura, su gemelo y su subárbol (G3). Un subasset toma la
  naturaleza de su raíz y, si es físico, su posición por defecto.
- **Topic**: en un dispositivo, de dispositivo (`dev2pdb`, `dev2dtm`…); en un asset, del gemelo. La referencia
  (`dev2pdb_3`) la propone el formulario.
- **Sensor**: en un topic: su asset es el del topic, que se puede cambiar por otro del mismo árbol (`measures`, G2d).

### 22.3 El gemelo de cada asset raíz

- Crear un asset raíz crea su gemelo: el de su plantilla si la tiene (G3c), y si no uno con el pipeline por defecto y
  el visor vacío. Un subasset no tiene gemelo (§1): el pipeline de su raíz escucha y escribe por él.
- **Hacer subasset un asset raíz** (arrastrarlo bajo otro): si su gemelo está sin tocar (pipeline por defecto, visor
  vacío, sin ficheros) se borra solo; si no, el panel pide confirmar que se borra. **Sacar un subasset a la raíz** le
  crea su gemelo por defecto.
- **Coste**: antes de hacerlo automático se mide lo que gasta en pipelines un gemelo con el pipeline por defecto; si
  gasta, ese pipeline no arranca hasta que se edite.
- **Lo que ya existe**: al arrancar (`REPLICA === "1"`), admin_api crea el gemelo por defecto de cada asset raíz sin
  gemelo (no de las salas de control, que ya tienen el suyo).
- Borrar el asset borra su gemelo, como hoy borra sus sensores.

### 22.4 Sin dashboards

- Se dejan de crear dashboards de Grafana: el del gemelo (`digital_twin.dashboard_id` queda vacío) y los de inicio de
  los grupos. Los que hay se borran con una migración idempotente. Grafana sigue (los grupos son sus equipos y sus
  datos están en `grafanadb`); quitarlo entero es parte de la arquitectura multi-cuenta, no de G4.
- Lo que se veía en un dashboard se ve en el visor: paneles de gráficos de los sensores del gemelo.

### 22.5 Lo que hoy no está en el grafo

- **Topics sin asset** (los hechos en la página *Topics* con *Create topic*, sin `asset_topic` ni gemelo): cuelgan de
  la sala de control del grupo, que ya es raíz. Desde G4 un topic se crea siempre en un dispositivo o en un asset.

### 22.6 Etapas

- **G4a**: el panel y el botón **+**: carpetas y dispositivos con formularios en el panel (sin prompts), menú del
  botón derecho, borrar diciendo lo que se lleva, selección múltiple.
- **G4b**: assets y subassets desde el grafo: Create asset y Edit asset en el panel con el padre, ruta
  `asset_graph/…/asset`, borrar un asset; el gemelo automático de cada asset raíz (con la medida de su coste), el
  gemelo al pasar de raíz a subasset y al revés, y los gemelos de los assets que no tienen; *Open* y *Settings* del
  gemelo en el panel.
- **G4c**: topics y sensores desde el grafo: crear, editar y borrar en el panel, rutas `…/topic` y `…/sensor`, las
  medidas en el detalle; los topics sin asset en la sala de control.
- **G4d**: sin dashboards (no se crean, se borran los que hay); se quitan del menú *Assets*, *Topics*, *Sensors*,
  *Measurements*, *Digital twins* y *Dashboards* (y su código cuando esté probado).
- **G4e**: el visor del asset *System monitoring* (§22.7), antes de borrar sus dashboards en G4d.

### 22.6b Estado

- **G4a** (escrita, sin probar en una plataforma): la página ocupa todo el ancho (el panel, entre 340 y 620 px); los
  formularios de carpeta, dispositivo, renombrar, *Save as template* y las confirmaciones (deshabilitar, nueva
  contraseña, borrar) en el panel (`AssetGraphPanels.tsx`), sin `prompt` ni `confirm`; el botón **…** de cada fila, el
  botón derecho y *New* arriba abren el menú de lo que cabe en el nodo (`addOptions` en `assetGraphModel.ts`, con sus
  tests): carpeta y dispositivo ya se hacen; asset, subasset, topic y sensor se enseñan deshabilitados hasta G4b y
  G4c; selección con Ctrl y Mayús: arrastrar uno mueve los elegidos que caben allí, y *Delete…* dice lo que se lleva
  cada uno (lo de una carpeta sube a su padre; un dispositivo con topics no se borra). Solo frontend.
- **G4b** (escrita, sin probar en una plataforma):
  - Decisión del usuario (2026-12-24): crear un asset ya no pide `assetTopicsRef.json` ni `assetSensorsRef.json`.
    Sus topics, sensores y dispositivos son los de su plantilla, que aplica el servidor cuando la petición no trae
    `topicsRef` ni `sensorsRef` (ahora opcionales); los demás se añaden en el grafo (G4c). Create asset de la página
    *Assets* sigue enviándolos hasta que se quite (G4d).
  - `POST /asset/:groupId` acepta `parentNodeUid` (una carpeta o un asset del grupo; sin él, arriba): admin_api lo
    comprueba antes de crear nada con las reglas del grafo (`newAssetPlace`: un asset nuevo como nodo `-1` en
    `moveProblem`) y coloca el asset al crearlo. Bajo un asset es un subasset: de la naturaleza de su raíz, sin gemelo
    ni subárbol de plantilla y, sin posición, en la de su raíz. Responde con su `nodeUid`.
  - **El gemelo de cada asset raíz** (`digitalTwin/defaultTwin.ts`): sin el gemelo de su plantilla, el de por defecto
    (`createDefaultTwin`: tipo sin modelo 3D, sin chat, el pipeline por defecto, que guarda los `dev2pdb` del asset, el
    visor vacío y sin dashboard de Grafana: `createDigitalTwin(…, withDashboard = false)`). Coste medido: el nodo
    Function del pipeline por defecto crea 10 máquinas de goja de unos 5 kB cada una mientras no llegan mensajes, más
    una suscripción NATS; arranca siempre.
  - **Topics añadidos después** (2026-12-25): el gemelo nace antes que los topics de su asset. El nodo IoTDb ya no exige
    que haya alguno, y pipelines rehace el pipeline cuando a su asset se le añade o borra un topic que usa algún nodo
    (`all_dev2pdb`, o su referencia en un ajuste; `flows_manager/asset_topics_change.go`). Uno parado sigue parado.
  - **Medidas de los subassets** (2026-12-25): un subasset no tiene gemelo, así que las guarda el de su asset raíz: el
    pipeline por defecto tiene un segundo nodo Listen con la referencia `all_dev2pdb_subassets`, que sigue el grafo
    (`nodes/listenSubassets.go`). No va dentro de `all_dev2pdb`: la posición de un subasset pisaría la de su raíz. Los
    pipelines por defecto de antes lo reciben al arrancar admin_api (`migrateDefaultPipelines`); los editados no cambian.
  - **Mover** (`POST /asset_graph/:groupId/move`): un asset raíz que pasa a subasset pierde su gemelo; si está sin
    tocar (`isUntouchedTwin`: el pipeline por defecto, sin layout guardado ni ficheros) se borra solo; si no, 409 con
    `twins` y el panel pide confirmar (`dropTwins: true`). Un subasset que pasa a raíz recibe el gemelo por defecto
    (`twinsOfMove` en `moveNode`, sobre la carpeta movida entera). La respuesta trae `warnings` si algo de eso falla.
  - **Borrar un asset** borra su gemelo entero (`removeTwin`: sus cálculos, topics, dashboard y la carpeta del
    bucket, que antes se quedaba) y sus subassets, que pasan a raíz, reciben su gemelo.
  - **Al arrancar** (`REPLICA === "1"`, después de completar el grafo): `createMissingRootTwins` da el gemelo por
    defecto a cada asset raíz sin gemelo (no a las salas de control).
  - El panel: *New asset* y *New subasset* del menú abren `GraphAssetForm.tsx` (plantilla con lo que da, nombre,
    naturaleza en un asset raíz, gemelo y subárbol de la plantilla, latitud y longitud, tamaño del icono); *Edit* del
    asset el mismo formulario con *Topics for computed sensors* y *State history*; *Delete…* dice lo que se lleva;
    *Open the digital twin* deja la petición en el store de la interfaz (`openTwinRequest.ts`) y va a la página
    principal, que lo abre como desde Contents; *Its settings* muestra en el panel, más ancho, el formulario del gemelo
    de siempre (`GraphTwinSettings.tsx`). La posición se escribe; el selector sobre el plano del edificio de Create
    asset no está en el panel.
- **G4c** (escrita, sin probar en una plataforma):
  - `POST /asset_graph/:groupId/topic` (Admin) con `parentNodeUid`, `topicType`, `description`, `natsAccessControl` y
    `messageSchema` (solo los tipos que escribe el usuario). En un dispositivo, los tipos de dispositivo
    (`DEVICE_TOPIC_TYPES`: `dev2pdb`, `dev2pdb_wt`, `dev2pdb_ma`, `dev2dtm`, `dev2sim`, `dtm2dev`); en un asset, los del
    gemelo (`TWIN_TOPIC_TYPES`: `dtm2pdb`, `dtm2sim`, `sim2dtm`, `sim2llm`, `llm2sim`, `test`). admin_api le da la
    referencia siguiente libre de su tipo en el asset (`nextTopicRef`: `dev2pdb_3`; los tipos sin prefijo propio usan
    su nombre, `sim2llm_1`), crea el topic y su `asset_topic` y pone su nodo bajo el padre pedido, todo con el cerrojo
    del grafo (si no, la sincronización lo pondría bajo el primer dispositivo del asset). Responde `nodeUid`,
    `topicRef` y `topicId`.
  - `PATCH /asset_graph/:groupId/topic/:nodeUid` (Editor): nombre, acceso NATS y esquema; el tipo y la referencia no
    cambian (los pipelines lo buscan por ellos) y el nombre de los topics de dispositivo y calculados conserva su
    traza (`· dev2dtm_2 for Asset_<uid>`). `DELETE /asset_graph/:groupId/topic/:nodeUid` (Admin) borra el topic con
    sus sensores; el panel dice antes lo que se lleva. `PATCH /topic/:groupId/:topicId` comprueba ahora que el topic es
    del grupo.
  - Los sensores usan sus rutas (`POST /sensor/:groupId/:assetId`, `PATCH` y `DELETE /sensor/:groupId/id/:id`), que
    avisan ahora del cambio del grafo. El formulario del panel propone la referencia (`sensor_n`, la siguiente libre del
    asset), toma las medidas de la plantilla y deja escribirlas; el sensor mide el asset del topic (otro de su árbol en
    su detalle, G2d) y no cambia de topic.
  - **Medidas**: *Measurements* en el detalle del sensor (y en su menú) abre en el panel, más ancho, la tabla de la
    página *Measurements* sobre ese sensor (`GraphSensorMeasurements.tsx`): paginada, con su intervalo, edición y
    descarga. Un topic no tiene tabla propia: sus medidas son las de sus sensores.
  - **Topics sin asset** (§22.5): la sincronización pone bajo la sala de control del grupo (`context = 'group'`) los
    topics sin `asset_topic` ni gemelo; los de tipo de dispositivo, en un dispositivo de la sala de control, como en
    cualquier asset.
  - Formularios: `GraphTopicSensorForms.tsx` (`GraphTopicForm`, `GraphSensorForm`); el menú … de un dispositivo o asset
    ofrece *New topic*, el de un topic *New sensor*, y todos los nodos *Delete…*.
- **G4d** (escrita, sin probar en una plataforma; después de G4e):
  - No se crean dashboards de Grafana: ni el del gemelo (`createDigitalTwin` guarda `dashboard_id` vacío; el
    parámetro `dashboardId` queda solo para las llamadas antiguas), ni el de las salas de control y la visión general,
    ni los de los sensores de monitorización de la plataforma, ni el de inicio de las organizaciones
    (`createHomeDashboard` ya no se llama al crear una organización ni en la inicialización).
  - `group/dashboardsRemoval.ts` (`REPLICA === "1"`, al arrancar): borra los dashboards que hizo admin_api
    (`insertDashboard` escribe `created_by = -1`) y los que nombra `digital_twin.dashboard_id`, con sus filas en las
    tablas de Grafana (`dashboard_tag`, `dashboard_version`, `dashboard_acl`, `star`, `alert`, `annotation`,
    `dashboard_provisioning`), deja a cero la preferencia de inicio que los nombraba y vacía `dashboard_id`. Los que
    hizo alguien en Grafana y las carpetas se quedan. Idempotente. Probado en Postgres con tablas mínimas.
  - `addDashboardUrls` ya no falla con un gemelo sin dashboard (los por defecto de G4b no tenían): `dashboardUrl`
    vacío; el visor solo enseña el botón del dashboard si lo hay.
  - El menú del grupo pierde *Assets*, *Sensors*, *Topics*, *Measurements*, *Digital twins* y *Dashboards*; su código
    se borró el 2026-12-26.

- **Correcciones tras la primera prueba en una plataforma** (2026-12-25, sin desplegar): el buscador y las casillas
  valen también en la vista *Graph* (`filteredGraph`: un tipo quitado desaparece y lo que tenía cuelga del nodo
  visible de encima); `measures` solo se dibuja cuando el sensor mide un asset distinto del suyo
  (`measuresAnother`, «Measures another asset» en su detalle); un color por tipo (`KIND_COLORS`, los subassets el
  suyo), marco blanco en lo elegido y leyenda.
- **El grafo, segunda tanda** (2026-12-25, sin desplegar): un selector con *All root assets and folders* y las raíces
  por orden alfabético (`rootsOf`, `treeOf`); se abre y se cierra cualquier nodo también en la vista *Graph*
  (`openGraph`; uno cerrado dice cuántos tiene); los topics propios del gemelo cuelgan de **Digital twin topics**,
  cerrado al principio (`withTwinTopics`: solo se dibuja, en la base de datos siguen bajo su asset); los assets y los
  sensores llevan su propio icono.
- **El árbol, contraído** (2026-12-25, sin desplegar): todos los nodos empiezan cerrados, en el árbol y en *Graph*
  (`opened` en `AssetGraphContainer.tsx`); se abren con su flecha o con doble clic, y todos con *Expand all*. Una
  búsqueda, un nodo recién hecho, el destino de un arrastre o una raíz elegida sola abren lo necesario. La posición de un
  asset se elige con *Geolocate asset*, en un mapa grande sobre el árbol (`AssetLocator.tsx`).

### 22.7 El visor de *System monitoring*

El asset *System monitoring* (del grupo por defecto de la organización principal, la plataforma) tiene hoy seis
dashboards de Grafana que leen las tablas `observability.*` de TimescaleDB, no medidas de sensores:

- *System monitoring*: nodos, contenedores y volúmenes del swarm (tres cifras).
- *Host metrics*: nodos de la plataforma, CPU, memoria y red por nodo (tablas y series).
- *Container metrics*: contenedores en marcha, tabla por servicio y réplica, CPU, memoria y red (series).
- *Volume metrics*: tabla de volúmenes y su uso (serie).
- *Log entries*: los logs de los servicios.
- *WAL archiver metrics* (si está activo): fallos, segmentos en espera, estado, tamaño de `pg_wal`, lo retenido por los
  slots y el tiempo desde el último segmento.

Propuesta:
- Un panel nuevo del visor, **System metrics**, con una vista por dashboard (*Overview*, *Hosts*, *Containers*,
  *Volumes*, *Logs*, *WAL archiver*): cifras, tablas y series con el selector de tiempo de los paneles de gráficos.
  Solo en el gemelo del asset *System monitoring* (como `health` y `pipelineLogs` solo en las salas de control).
- admin_api da los datos con rutas de solo lectura para un administrador de la plataforma
  (`/system_metrics/:view?from&to`), con las consultas de los dashboards de hoy (sin las macros de Grafana) y un
  límite de puntos por serie.
- El gemelo de *System monitoring* se crea con una diapositiva por vista; los paneles `health` y `pipelineLogs` de la
  sala de control se pueden añadir en la misma.
- En vivo: se vuelve a leer cada 30 s mientras la vista está abierta (los datos llegan a `observability.*` cada
  minuto o menos).

**G4e escrita** (2026-12-24, sin probar en una plataforma):
- admin_api `components/asset/systemMetrics.ts` y `GET /system_metrics/:groupId/:digitalTwinId?view&from&to&service&node&replica&level&text`
  (miembros del grupo de la plataforma, `isAdminGroup`; el gemelo debe ser el del asset *System monitoring*). Las
  consultas son las de los dashboards con `date_bin` en lugar de `$__timeFilter`: como mucho 300 puntos por serie
  (intervalos de 15 s o más; la media de cada uno; los contadores de bytes como tasa por segundo entre intervalos);
  hasta 31 días; los logs, las 500 entradas más recientes (el texto buscado se escapa para `ILIKE`). Una tabla que la
  plataforma no tiene (el archivador de WAL apagado) responde `missing`.
- El panel `systemMetrics` con `view` (`overview`, `hosts`, `containers`, `volumes`, `logs`, `wal`), validado también en
  `viewerLayoutValidation.ts`; no es único por diapositiva. Solo se ofrece en *Add panel* del gemelo de *System
  monitoring*; en otro gemelo muestra un aviso. Cada vista tiene su intervalo propio (15 min a 7 días), no el
  selector de tiempo de la página, y sus filtros.
- La disposición automática del gemelo de *System monitoring* (sin layout guardado, como el de hoy en las
  plataformas) tiene una diapositiva por vista (`systemMonitoringWorkspaceLayout`), así que no hace falta migrar nada;
  el visor se abre aunque no tenga modelo.
- Los paneles `health` y `pipelineLogs` siguen siendo de las salas de control: no se añaden en este gemelo.
- Probado contra Postgres 16 con las tablas `observability.*` de `init_metrics.sql.template`: todas las vistas, las
  tasas de red y los fallos del WAL.

## 23. Lo siguiente: formularios sin plantilla, y lugares y espacios (decisiones, 2026-12-25)

**Formularios** (siguiente paso): un campo *Asset settings* con *Custom asset* (icono de una biblioteca o un SVG
subido, estático o dinámico, posición arrastrando en un mapa) y *From template* (un clon para no definirlo de nuevo); lo mismo en el
sensor (*Custom sensor*: icono y JSON de *measurements*). Primero se define el asset con su grafo y su gemelo, y de él se
hace la plantilla. Los SVG subidos se limpian (pueden llevar código).

*Escrito el 2026-12-25, sin probar en una plataforma.*
- Un asset o sensor sin plantilla lleva `assetTypeId` / `sensorTypeId` `null`, el tipo `Custom` y su propio icono
  (`iconSvgString`, `iconSvgFileName`; el asset, también `geolocationMode`). Pasar de plantilla a *custom* conserva el
  aspecto que tenía; de *custom* a plantilla, copia el de la plantilla (los *triggers* de G3a).
- La biblioteca es Material Design (`react-icons/md`), no Lucide: la plataforma dibuja los iconos por su relleno, y los
  de Lucide, hechos de trazos, saldrían como manchas. También se ofrecen los iconos que ya usa la organización.
- Los iconos pueden tener varios colores (2026-12-26): el frontend distingue al dibujar (`tools/iconColors.ts`) los de un
  solo color, que toman el del estado o la carpeta, de los que tienen colores propios, que los conservan sobre un fondo
  claro con ese color alrededor. Vale también para los ya guardados.
- El marcador del mapa lo hace admin_api con el icono en un *pin*, siempre (también si es estático, por si se cambia).
- Un SVG se rechaza, no se arregla, si lleva algo que no sea dibujo (`utils/svgIcon.ts`).
- El gemelo de un asset dinámico nace guardando su posición aunque aún no tenga sensor de geolocalización.
- Ese sensor tiene que venir de la plantilla *Geolocation* (o *Mobile geolocation*): la plataforma lo reconoce por el
  nombre del tipo, así que uno *custom* no mueve el asset.
- *Save as template* guarda los sensores y subassets *custom* con su icono (`sensorType: "Custom"`, `iconSvgString`).

**Lugares y espacios** (el diseño, aprobado, en `docs/lugares_y_espacios.md`):
- Un nivel más, los **espacios** (*Spaces*): las subdivisiones (*features*) del GeoJSON de una planta, con un nombre que
  se ve en Geolocation. Hoy un grupo es una sola *feature* de una planta.
- El edificio se abstrae para que quepa un terreno sin construir donde localizar assets.
- Una organización puede tener varios edificios (hoy, uno: `org.building_id`). En la arquitectura multi-cuenta, el
  administrador de la cuenta crea los edificios y decide a cuáles accede cada organización.
- El administrador de la organización asigna a cada grupo sus espacios: por defecto, todos los de la organización; si se
  restringe, edificios completos, plantas completas o grupos de espacios de una planta.
- Un asset elige su espacio entre los de su grupo.

## 24. Salas de control conceptuales y plegado de una rama (2026-12-26)

- *Group control room* y *Organization overview* son assets **conceptuales** (§18): sin posición, fuera del mapa y de
  Geolocation; se abren desde *Contents*, el *switcher* y el grafo. `createControlRoom` los crea así, y
  `makeControlRoomsConceptual` (réplica 1, al arrancar) cambia los que ya había, con sus plantillas.
- **Shift + clic en la flecha** de un nodo lo abre o lo cierra con todo lo que tiene debajo, en Tree y en Graph; lo mismo
  con *Expand all below* y *Collapse all below* en su menú, que Editor y Viewer tienen solo con esas dos entradas.

## 25. Los lugares en el grafo y el grafo de Home (2026-12-27)

- **Los lugares, dentro de las carpetas** (`assetGraphPlaces.ts`, `withPlaces`): entre cada asset físico raíz y la
  carpeta que lo contiene (o la raíz) se dibuja dónde está, *Site → Floor → Space*; en un terreno, *Site → Space*. La
  carpeta dice de qué parte del grupo es el asset y el lugar, dónde está: un grupo grande se subdivide con carpetas sin
  perder los lugares. Solo salen los lugares con algún asset, en cada carpeta los de los suyos, así que un edificio puede
  salir en varias; buscar un lugar (o una carpeta) lo enseña en todas, con los assets que tiene.
  - No son nodos del grafo de admin_api: ni se editan ni aceptan nada (el lugar de un asset se cambia en su formulario).
    Arrastrar un lugar a una carpeta del grupo (o arriba del todo) mueve allí todos los assets raíz que se ven en él
    (2027-01-02, `assetsOfPlace`, `placeDropProblem`); no a un asset, que los haría subassets. Un asset arrastrado a otra carpeta se dibuja allí en su lugar.
  - El lugar es la planta y el espacio del asset; sin ellos y si no se mueve, los de su posición. En un pasillo cuelga de
    su planta. Los que no están en ningún lugar, en *Outside the sites*, solo en las carpetas donde otros sí lo tienen.
    Los subassets van con su asset raíz, y los conceptuales, directamente en su carpeta.
- **Group admin → Assets management**: la página de siempre (antes *Asset graph*), con los lugares, una casilla *Places*
  para quitarlos y el lugar en el detalle del asset.
- **Home → Assets graph** (`HomeAssetsGraph.tsx`, `homeAssetsModel.ts`), para encontrar un asset y abrir su gemelo: los
  grupos del usuario (si tiene más de uno), las carpetas con assets, los lugares, los assets y sus subassets; sin
  dispositivos, topics ni sensores. En grafo o en árbol, con buscador. Un clic en un asset abre su Viewer; en un subasset,
  el de su asset raíz; en lo demás, lo abre o lo cierra. Al cerrar el Viewer se vuelve al grafo como estaba. Cada asset
  lleva el color de su estado, y lo que lo contiene, el peor de lo que tiene si no está bien. Solo se mira.
  Empieza todo desplegado (2027-01-02): solo se recuerda lo que el usuario cierra. Un grafo que no cabe a un tamaño
  legible se ve desde sus primeros nodos (`fittedViewport`, también en Assets management).
- *Site*, *Floor* y *Space* tienen cada uno su color (`PLACE_COLORS`), también en la leyenda.
- Las dos páginas comparten el dibujo y el plegado (`assetGraphView.tsx`).
- **Un asset raíz siempre tiene gemelo**: además de al crearlo y al arrancar (§22.3), admin_api revisa cada 5 minutos
  (réplica 1, `scheduleRootTwinsCheck`) los assets de más de 10 minutos sin gemelo (su creación falló o se borró por la
  API) y les da el de por defecto.

## 26. El archivo de un asset, en lugar de las plantillas (2026-12-28)

- **Sin plantillas de assets ni de sensores** (§21 y la parte *From template* de §23 quedan retiradas): ni tablas
  (`asset_type`, `sensor_type`, `digital_twin_template_copy`), ni páginas, ni rutas. Un asset que sirve de modelo se
  descarga y se vuelve a cargar.
- **Un único .zip** con el asset raíz entero: `asset.json` (formato `osi4iot-asset`: el asset; su estructura de topics,
  sensores, dispositivos, carpetas y subassets, cada uno con su icono; lo que la base guarda de su gemelo; la lista de sus
  archivos) y `twin/<ruta>`. En lugar de los archivos del gemelo puede llevar un `viewer_data.zip`, que convierte el
  navegador: así son los de los ejemplos (`digital_twin_examples/<ejemplo>/asset_<ejemplo>.zip`, que escribe `build_assets.py`).
- *Download (.zip)* en el detalle de un asset raíz; *New asset → From file* (arriba del todo o en una carpeta), que
  rellena el formulario. admin_api (`components/assetFile`): `GET /asset_file`, `GET|POST /asset_file_part?path=`,
  `POST /asset_file_done`, y el campo `file` de `POST /asset/:groupId`. Se comprueba todo antes de crear nada.
- El gemelo del archivo recibe sus archivos uno a uno; la conversión de los resultados FEM y el arranque de la pipeline
  esperan a `asset_file_done`. Si la carga se corta, el asset se borra y se vuelve a cargar.
- **Tamaño del archivo**: es mayor que el de los ejemplos del repositorio, porque lleva además lo que el gemelo ha calculado
  o recibido (resultados FEM en Parquet, previsión de los mapas). Los modelos `.glb` se comprimen (los de hasta 50 MB; la
  geometría de un modelo FEM baja a la décima parte), también en el `viewer_data.zip` del visor, y de cada resultado solo
  va el conjunto actual, no el que sustituyó (`withoutReplacedSets`).
- **No va en el archivo**: medidas y datos guardados por la pipeline, documentos de conocimiento, chat de Telegram,
  contraseñas de los dispositivos y modelos de ML del grupo.
- `type_name` sigue en assets y sensores, solo como nombre: *Custom* lo hecho a mano (no se enseña), *Mobile*, *System
  monitoring* y las salas de control. Un sensor de un archivo que solo dice un nombre de la plataforma (*Temperature*)
  recibe su icono y sus medidas (`utils/sensorLook.ts`).
- **Un sensor da la posición de su asset si mide `longitude` y `latitude`**, no por el nombre de su tipo. Las cámaras y
  los sensores del móvil (página *Mobile sensors*) se siguen reconociendo por el nombre, que da el campo *Source* del
  formulario del sensor.
- **Una sola librería de iconos**: Material Design, los de la plataforma (`platformIcons.ts`) y los que trajo la
  organización, sin apartados.
