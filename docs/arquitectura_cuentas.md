# Arquitectura multi-cuenta: cuentas, recursos, orquestación y datos

Documento de diseño, redactado el 2026-12-10. No hay nada de esto implementado salvo lo que se indica en «Lo que ya
existe». Recoge los planes, los datos en que se apoyan, las decisiones tomadas, las que faltan y un orden de trabajo,
para retomarlo cuando se decida implementarlo.

El trabajo va en la rama `multi_account`. Las imágenes propias de la plataforma (admin_api, frontend, auth_callout,
pipelines, Blender y system_manager) pasan a la versión **2.0.0**, por tratarse de un cambio grande.

## 1. Objetivos

1. **Una capa nueva, la cuenta (*account*), encima de las organizaciones.** Una cuenta tiene varias organizaciones y una
   organización varios grupos. La cuenta es quien paga los recursos. Todas las tablas de la plataforma llevan
   `accountId`.
2. **Recursos definidos por cuenta.** Cada cuenta pide una cantidad de CPU y de RAM y elige si son:
   - **compartidos:** comparte réplicas de pipelines y de Blender con otras cuentas, y la plataforma le asegura un tiempo
     de CPU y una RAM proporcionales a lo que paga;
   - **exclusivos:** contenedores de pipelines y de Blender propios.
3. **Picos puntuales con instancias spot de AWS,** que se crean y se destruyen para atenderlos.
4. **Sin dependencia de Grafana.** Hoy toda la plataforma gira alrededor de Grafana (sección 3). Pasa a ser, como mucho,
   un recurso heredado opcional.
5. **Dos orquestadores:** Docker Swarm para despliegues on-premise y cloud pequeños (recursos fijos, normalmente una sola
   cuenta) y Kubernetes para cloud grande multi-cuenta, ambos desplegados desde la CLI en Go.
6. **Sharding de las bases de datos** apoyado en la cuenta.

## 2. Lo que ya existe y sirve

- **pipelines no guarda estado** (todo va a NATS KV, a las bases de datos o al bucket) y ya tiene **shards**
  (`ShardIndex`, `ShardCount`, un stream de administración por shard: `main.go`, `nats/`). Un pipelines dedicado de una
  cuenta puede ser un shard propio.
- **Cómo reparte hoy el trabajo pipelines** (verificado en el código):
  - Cada réplica de un shard arranca los pipelines de todos los gemelos digitales del shard.
  - Los mensajes de entrada llegan por suscripciones NATS en *queue group* (`handleNatsSubscription`, cola
    `node_<uid>`): cada mensaje lo procesa una sola réplica, sin mirar su carga.
  - La elección de líder por gemelo (NATS KV, `leader_election/`) decide quién ejecuta los Inject periódicos, los
    triggers y los logs. Todo lo que arranca un Inject periódico corre en la réplica líder.
  - Cada nodo tiene una goroutine por cable de entrada y procesa sus mensajes uno tras otro. Un cable guarda 10
    mensajes; los siguientes se descartan con aviso en los logs del pipeline.
  - Un nodo Function tiene 10 máquinas virtuales goja, usadas por turnos; el script tiene un timeout de reloj.
- **Medida de CPU por gemelo (fase 1, commit 26f81b26):**
  - CPU del hilo del sistema operativo por mensaje (`nodes/cpuUsage.go`, `CLOCK_THREAD_CPUTIME_ID`); no cuenta las
    esperas.
  - Una línea por minuto, por réplica y por gemelo (`event: "pipeline_cpu"`, `observability.log_entries`, 7 días) con
    `cpuSeconds`, `percent`, `cores`, `messages` y los tres nodos más pesados.
  - Aviso en los logs del pipeline si un gemelo pasa de la mitad de los núcleos de la réplica.
  - *Organization overview*: CPU por grupo y los 10 gemelos que más usan.
  - Agregar por cuenta será sumar por `accountId`. Es la base para facturar y para fijar los pesos del reparto.
- **NATS tiene su propio concepto de *account*,** que aísla subjects y permite límites de conexiones, datos y JetStream
  por cuenta. `auth_callout` ya calcula los permisos de cada cliente.
- **Presupuesto de memoria de FEM** (`fem/budget.go`): una cuarta parte de la memoria libre del contenedor, compartida
  por todos los cálculos de la réplica. Hoy falla si no cabe (ver anexo A).

## 3. Dependencia actual de Grafana

| Qué | Cómo depende hoy |
|---|---|
| **Esquema** | Todas las tablas de admin_api están en `grafanadb`, el esquema de Grafana. Las propias de la plataforma (`group`, `digital_twin`, `asset`, `sensor`, `topic`, `building`, `floor`, `ml_model`, `viewer_layout`, `refresh_token`, `org_token`, `s3_folder`, `nats_service`, `knowledge_document`…) las crea `admin_api/src/initialization/migration.ts`. |
| **Usuarios** | `grafanadb.user` es la tabla de Grafana. Las contraseñas usan su formato (`password`, `salt`); admin_api las verifica (`verifiyPassword`) pero las cambia a través de la API de Grafana (`changeUserPassword`). |
| **Organizaciones** | `grafanadb.org` y `org_user` son de Grafana. Se crean, renombran y borran por su API (`GrafanaApi/grafanaApi.ts`). |
| **Grupos** | Un grupo es un team de Grafana (`team`, `team_member`); los roles son permisos del team. Cada grupo tiene una carpeta, un datasource TimescaleDB y dashboards en Grafana (`folderPermission`, `createDataSourceTimescaledb`, `dashboard`, `dashboard_acl`). |
| **Sensores** | Cada sensor tiene un dashboard de Grafana (campos `dashboardRefreshString`, `dashboardTimeWindow` del tipo de sensor). |
| **Otros** | API keys de organización (`api_key`), alertas (`alert`, `alert_notification`), `preferences`. |
| **auth_callout** | Lee directamente `grafanadb.org`, `org_user`, `team_member`, `user`, `group`, `topic` y `nats_service`. |
| **pipelines** | `rag/store.go` e `iotdb/assetState.go` hacen referencia a `grafanadb`. |
| **frontend** | El botón de dashboards abre `/grafana/` (`HomePage.tsx`); el resto ya usa paneles propios. |
| **Operación** | Los dashboards de métricas de contenedores (CPU, memoria por servicio) están en Grafana. |

### 3.1 Plan para eliminarla

1. **Esquema propio.** Un esquema `platform` (decidido) con todas las tablas de la plataforma, `account` incluida.
   Las tablas propias que hoy están en `grafanadb` se mueven con una migración `migrate…` idempotente
   (`ALTER TABLE … SET SCHEMA`).
2. **Identidad propia.**
   - Tablas `user`, `org`, `org_member`, `group_member` (con rol) en `platform`, pobladas desde las de Grafana una sola
     vez.
   - Las contraseñas se copian con su hash. El formato de Grafana es PBKDF2-SHA256 con sal, que admin_api
     (`verifiyPassword`) y auth_callout (`password.go`) ya saben verificar, así que nadie tiene que cambiarla.
   - **Contraseñas nuevas: argon2id** (recomendado; pendiente de confirmar), el primero que recomienda OWASP:
     - Parámetros iniciales: 19 MiB de memoria, 2 iteraciones y paralelismo 1 (el mínimo de OWASP).
     - Se guarda en formato PHC (`$argon2id$v=19$m=19456,t=2,p=1$<sal>$<hash>`), que lleva sus parámetros: se pueden
       subir más adelante sin romper los hashes antiguos.
     - Las de Grafana se marcan como `grafana_pbkdf2`. Al entrar con éxito, se vuelven a calcular con argon2id, así que
       migran solas, sin que nadie tenga que hacer nada.
     - Lo verifican dos servicios: admin_api (Node: `@node-rs/argon2`, sin compilar en la imagen) y auth_callout (Go:
       `golang.org/x/crypto/argon2`; ya usa `x/crypto` para PBKDF2).
     - Cuidado en auth_callout: cada verificación usa 19 MiB y decenas de ms. Si muchos clientes NATS se reconectan a la
       vez con usuario y contraseña, hay que limitar cuántas verificaciones van en paralelo.
   - admin_api deja de llamar a la API de Grafana para usuarios, organizaciones y teams.
3. **auth_callout y pipelines** leen el esquema nuevo. Se hace en el mismo despliegue que la migración, o con vistas de
   compatibilidad en `grafanadb` durante la transición.
4. **Dashboards.**
   - Los de sensores se sustituyen por paneles del visor (la plataforma ya tiene gráficas, tablas y paneles de
     histórico propios).
   - Los de operación se sustituyen por paneles propios en el *Organization overview* o en una vista de administración
     de la plataforma, sobre `observability.*`.
5. **Grafana heredado (opcional).** Si alguien lo quiere, se despliega aparte con un datasource de solo lectura a
   TimescaleDB, sin que la plataforma lo cree ni lo sincronice. La CLI deja de desplegarlo por defecto.
6. **Orden.** Primero la identidad y el esquema (todo lo demás cuelga de ellos), después los dashboards. La cuenta
   (sección 4) se añade en la misma migración del esquema, para no tocar dos veces todas las tablas.

## 4. Modelo de tenencia

```
Account (paga; tiene un plan de recursos)
 └─ Organization (1..n)
     └─ Group (1..n)
         └─ Asset, Digital twin, Sensor, Topic…
```

- **`accountId` en todas las tablas,** también en las que ya cuelgan de una organización. Es redundante, pero hace
  posibles:
  - mover una cuenta de una celda a otra;
  - filtrar sin `JOIN` en las consultas calientes;
  - aplicar *row-level security*.
- **Rol nuevo:** administrador de cuenta (planes, facturación, alta de organizaciones), por encima del administrador de
  organización. Afecta a los cuatro sitios donde se aplican los permisos: admin_api, auth_callout, pipelines y frontend.
- **Usuarios: pueden pertenecer a varias cuentas** (decidido), aunque no será lo habitual (por ejemplo, un consultor).
  Un usuario es único por correo electrónico y tiene una pertenencia por cuenta, organización y grupo, cada una con su
  rol.
- **NATS:** cada cuenta de la plataforma es una cuenta de NATS, asignada por `auth_callout`. Los subjects
  (`<topicType>.Group_<uid>.Topic_<uid>`) no cambian; el aislamiento lo da la cuenta de NATS. pipelines, al ser
  compartido, se conecta con un usuario de sistema que importa los subjects de las cuentas que atiende, o bien una
  conexión por cuenta (a decidir).

## 5. Recursos y planes

Un **plan de recursos** por cuenta:

| Campo | Significado |
|---|---|
| `cpu` | Núcleos pagados (por ejemplo, 2). |
| `memory` | RAM pagada (por ejemplo, 4 GiB). |
| `mode` | `shared` o `dedicated`. |
| `blenderCpu`, `blenderMemory`, `blenderMode` | Lo mismo para Blender. |
| `burst` | Si puede usar instancias spot en picos, y con qué techo de gasto. |
| `gpu` | Si tiene acceso a GPU (hoy por grupo: `gpu_usage_enabled`). |

Además de la CPU y la RAM, la cuenta consume almacenamiento (TimescaleDB, S3), JetStream y tokens de IA (ya limitados
por organización y grupo).

### 5.1 Modelo híbrido

- **Dedicado.** Shard de pipelines propio y contenedor o contenedores de Blender propios, con límites del orquestador
  (cgroups). Es la única forma de garantizar de verdad la RAM. Una cuenta que crece pasa de compartido a dedicado
  moviéndola de shard.
- **Compartido.** Varias cuentas en el mismo proceso pipelines. Un pipelines vacío ya ocupa cientos de MB (ONNX
  Runtime, DuckDB, tokenizers), así que un contenedor por cuenta pequeña no compensa. En compartido:
  - **CPU proporcional garantizada** por turnos ponderados (sección 6);
  - **RAM proporcional aproximada**, con el mejor esfuerzo (sección 6.4). Se ofrece así: lo compartido es proporcional y
    con el mejor esfuerzo; lo dedicado es lo garantizado.

### 5.2 Blender

- Su carga son trabajos (renders, scripts, conversiones), lo que encaja con una **cola de trabajos con reparto
  ponderado por cuenta**.
- **Compartido:** un pool de contenedores Blender, cada trabajo con su cuenta, y el planificador elige el siguiente
  trabajo por cuenta según su peso y lo que ya ha consumido.
- **Dedicado:** contenedores propios de la cuenta.
- La memoria de un trabajo de Blender sí se puede limitar estrictamente si cada trabajo es un proceso con su cgroup.

## 6. Reparto justo dentro de un pipelines compartido

### 6.1 Lo que dicen las pruebas del 2026-12-10 (anexo A)

- El planificador de Go ya protege a los gemelos ligeros: con la réplica al 200 %, la sonda de latencia no tuvo ningún
  retraso mayor de 100 ms.
- El problema apareció en un recurso secundario, la memoria de FEM: los cálculos esperando CPU retienen memoria y el
  último gemelo en llegar se queda sin poder calcular.
- Pero entre cuentas no basta con el planificador de Go, que reparte por goroutines: una cuenta con muchos nodos
  pesados se lleva más CPU, pague lo que pague. Hace falta un reparto **ponderado por lo que paga cada cuenta y que cubra
  todos los nodos**, no solo go.fem: un nodo puede gastar mucha CPU sin usar go.fem.

### 6.2 Turnos de CPU ponderados y jerárquicos

- **Plazas:** una réplica tiene tantas plazas de CPU como núcleos (`GOMAXPROCS`). Para procesar un mensaje, un nodo
  pide una plaza (en `measured()`, donde ya se mide la CPU) y la suelta al terminar.
- **Quién recibe la plaza libre:** se usa *weighted fair queuing* jerárquico, en tres niveles: cuenta → organización →
  gemelo.
  - Cada nivel lleva un tiempo virtual que sube con la CPU consumida dividida por su peso. El peso de la cuenta sale de
    su plan; dentro de la cuenta, los pesos son iguales salvo que se configuren.
  - La plaza va al que lleva el valor más bajo.
  - Quien vuelve de estar inactivo parte del mínimo actual, para que no acumule crédito.
- **Sin competencia no se limita nada:** una cuenta puede usar los núcleos libres. Si además se quiere un techo
  (lo pagado más un margen), es una opción del plan.
- **Caminos que hay que cubrir:** `handleInputWires`, `handleNatsSubscription`, `QueryResponse` de los nodos Function y
  el bucle de entradas del agente (`aiAgentNode.go`).
- **Soltar la plaza al esperar.** Imprescindible para no desperdiciar capacidad y evitar bloqueos totales (un nodo que
  espera a otro que necesita plaza). Las llamadas de `function_library` que esperan sueltan la plaza y la vuelven a
  pedir: HTTP, peticiones NATS, herramientas, S3, KV y esperas. FEM, DuckDB y los cálculos se quedan con la plaza.
  - Hay que auditar toda la librería.
  - Un test fuerza todas las plazas ocupadas con un nodo que espera a otro.
- **Timeout del script:** la espera inicial por la plaza no cuenta en él (va antes del temporizador). Volver a pedir la
  plaza tras una espera sí cuenta.
- **Lo que no cubre:** las goroutines que lance un nodo por su cuenta, los hilos de ONNX Runtime y el recolector de
  basura. Para ONNX se puede tratar la inferencia como un trabajo que ocupa tantas plazas como hilos usa.
- **Medida:** `pipeline_cpu` añade `accountId`, `waitSeconds` y `waitedMessages`.

### 6.3 Memoria de FEM

- **Turnos:** el cálculo reserva la memoria al obtener plaza, no al llegar. Así solo hay en curso tantos cálculos como
  plazas.
- **Esperar en vez de fallar:** si cabría en un presupuesto vacío, espera; solo falla si no cabe nunca o si se agota el
  timeout del script.
- **Límite estable:** una fracción fija del límite del contenedor, en lugar de una cuarta parte de lo libre en cada
  momento. El límite actual se encoge con la carga, porque cuenta como ocupada la memoria de los propios cálculos.
- **Por cuenta:** en compartido, el presupuesto de FEM se reparte por cuenta en proporción a su plan.

### 6.4 Memoria por cuenta en compartido

Go no sabe cuánta memoria usa cada goroutine, así que no hay garantía estricta. Lo posible:

- **Presupuestos por cuenta en lo que asignamos nosotros:**
  - FEM (6.3);
  - `memory_limit` de cada consulta de DuckDB;
  - número de máquinas goja por nodo;
  - tamaño de los modelos ONNX cargados;
  - tamaño de los mensajes.
- **Medida aproximada:** sumar lo anterior por cuenta, más un reparto de la memoria base.
- **Bajo presión** (`GOMEMLIMIT` cerca): frenar primero a la cuenta que más se pasa de su parte (menos plazas de CPU);
  si sigue, parar sus pipelines con aviso.
- Si una cuenta necesita garantía de RAM, pasa a dedicado.

## 7. Recursos dedicados

- **Shard propio de pipelines por cuenta.** Hoy cada réplica carga todos los gemelos de su shard. Hay que hacer que un
  shard cargue solo los gemelos de las cuentas que tiene asignadas (un mapa cuenta → shard en admin_api, y el filtro en
  `flows_manager`). Las suscripciones de un gemelo solo existen en su shard, así que los mensajes van solos a él.
- **Tamaño:** réplicas y límites del contenedor según el plan (CPU y RAM del plan repartidas en réplicas).
- **Blender:** contenedores propios con su cola.
- **Mover una cuenta de compartido a dedicado:** se cambia su shard en el mapa, el shard nuevo arranca sus pipelines y
  el viejo los para. No hay estado local que mover.

## 8. Picos con instancias spot

- **Por qué encaja:** pipelines y los trabajos de Blender no guardan estado, así que una instancia spot que AWS retira
  con 2 minutos de aviso no pierde nada. El líder de cada gemelo se reelige solo, al vencer su lock en NATS KV.
- **Kubernetes:**
  - Karpenter crea nodos spot cuando hay pods pendientes y los quita cuando sobran.
  - El escalado de réplicas de un shard lo hace un HPA o KEDA, con métricas propias: CPU por cuenta de `pipeline_cpu`,
    mensajes pendientes en NATS o `waitSeconds`.
- **Swarm:**
  - Un grupo de autoescalado de AWS con instancias spot que se unen al swarm como workers (token de unión en el arranque).
  - `system_manager` decide cuándo pedir más instancias y coloca las réplicas extra con etiquetas de nodo.
  - Hay que construir la lógica que Kubernetes trae hecha.
- **Limitación:** una instancia tarda de 1 a 3 minutos en estar lista. Sirve para picos de minutos (una clase, una
  campaña de ensayos), no para ráfagas de segundos, que absorben los turnos y las colas.
- **Coste:** el plan de la cuenta fija si puede usar spot y con qué techo. La medida por cuenta permite facturarlo.
- **Réplicas extra:** se reciben mensajes por *queue group* sin cambios. Los Inject periódicos siguen en el líder, así
  que un gemelo cuyo trabajo nace de Inject no se reparte entre réplicas; conviene que el líder de los gemelos pesados
  se reparta entre réplicas (afinidad de líderes por carga, a diseñar).

## 9. Dos orquestadores: Swarm y Kubernetes

### 9.1 Decisión

- **Swarm** para on-premise y cloud pequeño (recursos fijos, normalmente una cuenta).
- **Kubernetes** para cloud grande multi-cuenta.
- La CLI despliega ambos desde Go: el SDK de Docker para Swarm, como ahora, y **client-go** (con *server-side apply*)
  para Kubernetes.

### 9.2 Situación actual de la CLI

- Los servicios se definen directamente con tipos de Swarm (`swarm.ServiceSpec`, `swarm.SecretReference`… en
  `internals/services/*.go`). Hay detalles propios de Swarm, por ejemplo `REPLICA={{.Task.Slot}}` en pipelines.
- `internals/docker` tiene unas 70 operaciones sobre el swarm: nodos, etiquetas, backups, Patroni, Garage, certificados,
  GPU, NATS…
- `system_manager` (`internal/dockersvc`, `pipelinesplacement`, `prune`) usa la API de Docker para colocar pipelines,
  hacer backups y renovar certificados.

### 9.3 Propuesta

1. **Modelo neutral** en la CLI (`internals/deploy`, nombre a decidir): servicio, réplicas, imagen, recursos, variables,
   secretos, configs, volúmenes, colocación, puertos, rutas HTTP, healthchecks y GPU. Cada `internals/services/*.go`
   construye este modelo en vez de un `swarm.ServiceSpec`.
2. **Dos backends** con la misma interfaz (crear o actualizar, escalar, borrar, estado, logs, ejecutar en contenedor):
   - `swarm`: traduce a `swarm.ServiceSpec`, con el código actual;
   - `k8s`: traduce a objetos de Kubernetes y los aplica con client-go.
3. **Equivalencias:**

   | Concepto | Swarm | Kubernetes |
   |---|---|---|
   | Servicio sin estado | Service replicado | Deployment |
   | Réplica con índice (`REPLICA`) | `{{.Task.Slot}}` | StatefulSet (ordinal del pod) |
   | Servicio en cada nodo (Vector) | Modo global | DaemonSet |
   | Secretos / configs | Swarm secrets / configs | Secret / ConfigMap |
   | Colocación | Constraints y etiquetas de nodo | nodeSelector / affinity / taints |
   | Recursos | Reservations / limits | Requests / limits (las *requests* dan reparto proporcional de la CPU) |
   | Rutas HTTP (etiquetas de Traefik) | Etiquetas del servicio | Ingress o IngressRoute de Traefik |
   | Certificados | `system_manager` | cert-manager |
   | Red overlay | Overlay networks | Red del clúster + NetworkPolicy |
   | GPU | Recursos genéricos / etiquetas | Device plugin de NVIDIA (`nvidia.com/gpu`) |
   | Picos | Grupo de autoescalado propio | Karpenter |

4. **Servicios con estado en Kubernetes:**
   - **Patroni:** admite Kubernetes como almacén de configuración distribuida (DCS), o se usa un operador. Los backups
     con WAL-G se mantienen.
   - **NATS:** StatefulSet (chart oficial como referencia).
   - **Garage:** en AWS se sustituye por S3 directamente. La plataforma ya habla S3, así que basta con configuración.
   - Bases gestionadas (RDS) para patroni_admin, como opción. TimescaleDB no está en RDS: o autogestionado, o Timescale
     Cloud.
5. **`system_manager`:** la colocación de pipelines y los backups pasan por la misma interfaz. En Kubernetes, parte de su
   trabajo lo hace el propio clúster (reprogramar pods, cert-manager).
6. **Exportar manifiestos:** útil para GitOps (Argo CD, Flux). La CLI puede escribir los objetos en YAML en lugar de
   aplicarlos.

### 9.4 Riesgos

- **Dos caminos que mantener.** Mitigación: un único modelo neutral, tests de traducción por backend y un entorno
  Kubernetes de prueba (kind o k3d) en CI.
- **Las operaciones de recuperación** (restaurar Patroni, recuperar Garage, nodos inalcanzables) están muy ligadas a
  Swarm. En Kubernetes, varias desaparecen o cambian. Conviene tratarlas por separado, no traducirlas una a una.

## 10. Bases de datos: arquitectura de celdas

- **Problema:** repartir tabla a tabla por cuenta (Citus, un esquema por cuenta) es complejo, y mientras exista Grafana
  choca con su esquema compartido.
- **Propuesta: celdas.** Una celda es una pila completa: patroni_admin, TimescaleDB, NATS, pipelines, Blender y admin_api.
  Atiende a un conjunto de cuentas.
  - **Plano de control global, fino:** directorio de cuentas, a qué celda va cada una, planes, facturación y alta de
    cuentas.
  - **Enrutado:** por subdominio de cuenta (`<cuenta>.dominio`) o con una pasarela global que manda cada petición a su
    celda.
  - **Una cuenta grande** puede tener su propia celda. En Swarm on-premise, la plataforma entera es una celda.
- **Por qué con `accountId` en todas las tablas:** mover una cuenta de celda es exportar e importar sus filas por
  `accountId` (más sus objetos de S3 y sus streams de NATS).
- **Dentro de una celda,** `accountId` permite *row-level security* como segunda barrera.
- **Identidad en el plano global:** como un usuario puede pertenecer a varias cuentas, y estas pueden estar en celdas
  distintas, los usuarios, sus contraseñas y la lista de sus cuentas van en el plano global. Cada celda guarda solo las
  pertenencias y los roles de sus cuentas. Hasta que existan las celdas (etapa 8), todo vive en la misma base, pero
  separado: tablas de identidad por un lado y pertenencias por otro, para poder moverlas sin rehacer.

## 11. Decisiones abiertas

1. ~~¿Un usuario puede pertenecer a varias cuentas?~~ **Decidido: sí**, aunque no será lo habitual. La identidad va al
   plano global (sección 10).
2. ~~Nombre del esquema nuevo~~ **Decidido: `platform`.** Algoritmo de las contraseñas nuevas: **argon2id recomendado**
   (sección 3.1), pendiente de confirmar.
3. Facturación: ¿por recursos reservados (el plan), por consumo medido o ambos (plan más excedente)?
4. En compartido, ¿solo reparto proporcional cuando hay competencia o también un techo fijo por cuenta?
5. NATS: ¿un usuario de sistema que importa los subjects de las cuentas, o una conexión de pipelines por cuenta?
6. Kubernetes: ¿Patroni en el clúster, operador o bases gestionadas? ¿TimescaleDB autogestionado o Timescale Cloud?
7. Grafana heredado: ¿se ofrece como opción en la CLI o se deja fuera del todo?
8. Enrutado de celdas: ¿subdominio por cuenta o pasarela global?
9. Afinidad de líderes por carga en pipelines (sección 8): ¿hace falta?

## 12. Hoja de ruta

Cada etapa se puede desplegar sola y deja la plataforma funcionando.

| # | Etapa | Depende de | Notas |
|---|---|---|---|
| 0 | Medida de CPU por gemelo | — | **Hecha** (fase 1, 26f81b26). |
| 1 | Esquema propio, identidad sin Grafana y cuenta con `accountId` en todas las tablas | — | La más grande y la base de todo. Toca admin_api, auth_callout, pipelines y frontend. Migraciones idempotentes. |
| 2 | Dashboards sin Grafana; Grafana opcional o fuera | 1 | Paneles de sensores y de operación propios. |
| 3 | Medida por cuenta: CPU, memoria aproximada, Blender, almacenamiento, JetStream | 1 | Base para facturar y para los pesos. |
| 4 | Modelo neutral de despliegue y backend Kubernetes en la CLI | — | Puede ir en paralelo a 1–3. |
| 5 | Planes de recursos; shards dedicados de pipelines y Blender | 1, 3 | Se apoya en el sharding de pipelines. |
| 6 | Reparto justo en compartido: turnos ponderados, FEM, memoria aproximada, cola de Blender | 3 | Sección 6. |
| 7 | Picos con spot | 4 o 5 | Karpenter en Kubernetes; grupo de autoescalado en Swarm. |
| 8 | Celdas y plano de control global | 1, 4 | Cuando el volumen lo pida; diseñar las etapas 1 y 3 pensando en ellas. |

## 13. Riesgos

- **El tamaño de la etapa 1:** toca todos los servicios y todas las tablas. Mitigación: migraciones idempotentes, vistas
  de compatibilidad en `grafanadb` durante la transición y pruebas sobre una copia real de la base.
- **Memoria en compartido:** nunca estará garantizada. Hay que decirlo en la oferta.
- **Dos orquestadores:** coste de mantenimiento (sección 9.4).
- **Soltar la plaza al esperar (6.2):** si se olvida una espera, se desperdicia capacidad; si se hace mal, puede haber
  bloqueos. Requiere auditoría y tests específicos.

## Anexo A. Pruebas de carga del 2026-12-10

Gemelos de `Digital_twin_examples/Prueba_carga_CPU` (fuera de git):

- **Pesados:** un Inject cada segundo y 4 nodos Function, cada uno una placa SHELL3D de 40 × 40 (unos 0,2 s de CPU).
  Casi un núcleo por gemelo.
- **Sonda ligera:** un Inject cada segundo y unos 3 ms de cálculo; avisa si su mensaje espera o tarda más de 100 ms.

Plataforma: una réplica de pipelines (nodo ASUS), 2 núcleos, 4,19 GB de límite de memoria.

| Momento | Carga | Resultado |
|---|---|---|
| 07:39 | 1 pesado | ~90 % de CPU. |
| 07:42 | 2 pesados | ~175 %. Cada uno ~0,85 núcleos (pico 43 % y 42 % de la réplica): reparto justo entre ellos. |
| 07:46 | 3 pesados | ~200 %. El tercero recibe solo 49 s de CPU en 10 min, porque sus cálculos fallan: `FemError: there is not enough free memory: the model needs about 35 MB, and 389 of 385 MB are in use by other calculations`. |
| 07:54 | 3 pesados y la sonda | La sonda, **0 avisos** con la réplica al 200 %. |
| 08:00 | Igual | La memoria del contenedor pasa del 40 % al 65 %; el presupuesto de FEM baja a 298 MB y empiezan a fallar también los cálculos del primer pesado. |

Conclusiones:

- El planificador de Go protege a los gemelos ligeros dentro de una cuenta.
- El presupuesto de FEM falla con contención de CPU: con 12 cálculos y 2 núcleos, unos 11 tienen memoria reservada sin
  calcular, y castiga al último gemelo que llega.
- El presupuesto se encoge con la carga.
- Entre cuentas hace falta un reparto ponderado de toda la CPU (sección 6.2), no solo de go.fem.
