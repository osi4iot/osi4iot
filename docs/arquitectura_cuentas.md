# Arquitectura multi-cuenta: cuentas, recursos, orquestación y datos

Documento de diseño, redactado el 2026-12-10. No hay nada de esto implementado salvo lo que se indica en «Lo que ya
existe». Recoge los planes, los datos en que se apoyan, las decisiones tomadas, las que faltan y un orden de trabajo,
para retomarlo cuando se decida implementarlo. **Revisado el 2026-12-27**, al empezar la etapa 1: lo que ha cambiado
desde entonces está corregido en su sitio y el detalle de la etapa está en la sección 14.

El trabajo va en la rama `multi_account_2`, creada desde ff501d78 (CLI 2.0.87). `multi_account` queda como copia del
código anterior; los datos de una plataforma migrada solo vuelven atrás como dice la sección 14.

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
| **Esquema** | Todas las tablas de admin_api están en `grafanadb`, el esquema de Grafana. Las propias de la plataforma (`group`, `digital_twin`, `asset`, `sensor`, `topic`, `building`, `floor`, `ml_model`, `viewer_layout`, `refresh_token`, `org_token`, `s3_folder`, `nats_service`, `knowledge_document`…) las crea `admin_api/src/initialization/migration.ts`, y las más nuevas (grafo de assets, lugares, trabajos FEM, claves de mapas, `viewer_layout`…), funciones `ensure…` de cada componente. |
| **Usuarios** | `grafanadb.user` es la tabla de Grafana. Las contraseñas usan su formato (`password`, `salt`); admin_api las verifica (`verifiyPassword`) pero las cambia a través de la API de Grafana (`changeUserPassword`). |
| **Organizaciones** | `grafanadb.org` y `org_user` son de Grafana. Se crean, renombran y borran por su API (`GrafanaApi/grafanaApi.ts`). |
| **Grupos** | Un grupo es un team de Grafana (`team`, `team_member`); los roles son permisos del team. Cada grupo tiene una carpeta, un datasource TimescaleDB y dashboards en Grafana (`folderPermission`, `createDataSourceTimescaledb`, `dashboard`, `dashboard_acl`). |
| **Sensores** | ~~Cada sensor tenía un dashboard.~~ La plataforma ya no crea ninguno (grafo de assets, G2c y G4d) y borró los suyos; quedan los que haya hecho alguien a mano. |
| **Otros** | Clave de API por organización (`api_key`, `org_token`), canales de aviso de cada grupo (`alert_notification`), `preferences`. |
| **Arranque** | admin_api no arranca si `grafana:5000/api/health` no responde, y una plataforma nueva espera a que Grafana cree `org` y `user`. |
| **auth_callout** | Lee directamente `grafanadb.org`, `org_user`, `team_member`, `user`, `group`, `building`, `topic`, `device` y `nats_service`. |
| **pipelines** | `rag/store.go` lee `knowledge_document` y `digital_twin_knowledge_document`. Las vistas `iot_datasource.*` de TimescaleDB, hechas para Grafana, **las lee también pipelines** (`nodes/iotDbNode.go`, `degradationHistory.go`, `agentdata/queries.go`). |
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
   - **Contraseñas nuevas: argon2id** (decidido el 2026-12-10), el primero que recomienda OWASP:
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
4. **Dashboards: hecho.** Los de sensores los sustituyen los paneles del visor, y los de operación, el gemelo *System
   monitoring* sobre `observability.*`.
5. **Grafana, fuera del todo** (decidido el 2026-12-27): la CLI deja de desplegarlo.
6. **Orden.** Esquema, identidad, fuera Grafana y, al final, la cuenta, en pasos separados (sección 14). El plan del
   2026-12-10 ponía la cuenta en la misma migración que el esquema; se separan porque así cada paso es pequeño, se puede
   deshacer solo y, si falla, se sabe cuál.

## 4. Modelo de tenencia

```
Account (paga; tiene un plan de recursos)
 └─ Organization (1..n)
     └─ Group (1..n)
         └─ Asset, Digital twin, Sensor, Topic…
```

- **`accountId` en todas las tablas** (con las excepciones de la sección 14.4), también en las que ya cuelgan de una
  organización. Es redundante, pero hace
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
2. ~~Nombre del esquema nuevo~~ **Decidido: `platform`.** ~~Algoritmo de las contraseñas nuevas~~ **Decidido: argon2id**
   (sección 3.1).
3. Facturación: ¿por recursos reservados (el plan), por consumo medido o ambos (plan más excedente)?
4. En compartido, ¿solo reparto proporcional cuando hay competencia o también un techo fijo por cuenta?
5. NATS: ¿un usuario de sistema que importa los subjects de las cuentas, o una conexión de pipelines por cuenta?
6. Kubernetes: ¿Patroni en el clúster, operador o bases gestionadas? ¿TimescaleDB autogestionado o Timescale Cloud?
7. ~~Grafana heredado~~ **Decidido: fuera del todo** (14.7).
8. Enrutado de celdas: ¿subdominio por cuenta o pasarela global?
9. Afinidad de líderes por carga en pipelines (sección 8): ¿hace falta?

Ninguna de las que quedan bloquea la etapa 1. Las propias de esa etapa están en la sección 14.7.

## 12. Hoja de ruta

Cada etapa se puede desplegar sola y deja la plataforma funcionando.

| # | Etapa | Depende de | Notas |
|---|---|---|---|
| 0 | Medida de CPU por gemelo | — | **Hecha** (fase 1, 26f81b26). |
| 1 | Esquema propio, identidad sin Grafana y cuenta con `accountId` en todas las tablas | — | La más grande y la base de todo. Toca admin_api, auth_callout, pipelines, frontend y la CLI. Pasos 1a–1e en la sección 14. |
| 2 | Dashboards sin Grafana; Grafana opcional o fuera | — | Paneles **hechos** (G2c, G4d, *System monitoring*); quitar Grafana pasa a ser el paso 1c. |
| 3 | Medida por cuenta: CPU, memoria aproximada, Blender, almacenamiento, JetStream | 1 | Base para facturar y para los pesos. |
| 4 | Modelo neutral de despliegue y backend Kubernetes en la CLI | — | Puede ir en paralelo a 1–3. |
| 5 | Planes de recursos; shards dedicados de pipelines y Blender | 1, 3 | Se apoya en el sharding de pipelines. |
| 6 | Reparto justo en compartido: turnos ponderados, FEM, memoria aproximada, cola de Blender | 3 | Sección 6. |
| 7 | Picos con spot | 4 o 5 | Karpenter en Kubernetes; grupo de autoescalado en Swarm. |
| 8 | Celdas y plano de control global | 1, 4 | Cuando el volumen lo pida; diseñar las etapas 1 y 3 pensando en ellas. |

## 13. Riesgos

- **El tamaño de la etapa 1:** toca todos los servicios y todas las tablas. Mitigación: migraciones idempotentes, vistas
  de compatibilidad en `grafanadb` durante la transición y pruebas sobre una copia real de la base (sección 14).
- **Memoria en compartido:** nunca estará garantizada. Hay que decirlo en la oferta.
- **Dos orquestadores:** coste de mantenimiento (sección 9.4).
- **Soltar la plaza al esperar (6.2):** si se olvida una espera, se desperdicia capacidad; si se hace mal, puede haber
  bloqueos. Requiere auditoría y tests específicos.

## 14. Etapa 1 en detalle (2026-12-27)

Cinco pasos. Cada uno se programa, se prueba sobre una copia de la base, se despliega y se usa unos días antes del
siguiente.

| Paso | Qué hace | Servicios | Parada | Vuelta atrás |
|---|---|---|---|---|
| **1a** | Las tablas de la plataforma, al esquema `platform` | admin_api (auth_callout y pipelines después, sin prisa) | No | Las imágenes anteriores siguen funcionando con las vistas |
| **1b** | Usuarios, organizaciones, grupos y miembros propios | admin_api, auth_callout, frontend | Unos minutos sin admin_api | Imágenes anteriores; se pierden los cambios de usuarios, organizaciones y grupos hechos desde el paso |
| **1c** | Grafana, fuera | CLI, admin_api, frontend | No | Desplegar otra vez el servicio (sus datos no se borran) |
| **1d** | Tabla `account` y `account_id` en las demás | admin_api | No | Las columnas nuevas no estorban a la versión anterior |
| **1e** | Administrador de cuenta y uso de varias cuentas | admin_api, auth_callout, pipelines, frontend | No | Imágenes anteriores mientras haya una sola cuenta |

Hoy `grafanadb` aparece en 72 ficheros de admin_api, 6 de auth_callout y 2 de pipelines.

### 14.1 Paso 1a: el esquema `platform`

**Programado el 2026-12-27** (`admin_api/src/initialization/platformSchema.ts`), por probar en una plataforma.

- **Se mueven** con `ALTER TABLE … SET SCHEMA platform`, que se lleva sus índices, restricciones, triggers y secuencias
  sin copiar datos:
  - estructura: `group`, `building`, `floor`, `space`, `org_building`, `group_place`;
  - assets: `asset`, `asset_type`, `asset_topic`, `asset_graph_node`, `asset_graph_edge`, `device`, `s3_folder`;
  - medidas: `sensor`, `sensor_type`, `topic`, `topic_message_schema`;
  - gemelos: `digital_twin`, `digital_twin_topic`, `digital_twin_sensor`, `digital_twin_slide_model`,
    `digital_twin_template_copy`, `digital_twin_knowledge_document`, `viewer_layout`, `ml_model`, `knowledge_document`;
  - otras: `fem_job`, `fem_job_log`, `geo_provider_key`, `nats_service`, `refresh_token`, `telegram_link_code`,
    `org_token` (se borra en 1c).
- **Se quedan** en `grafanadb`, hasta 1b, las de Grafana: `org`, `org_user`, `user`, `team`, `team_member`,
  `alert_notification`, `dashboard`, `dashboard_acl`, `api_key`, `data_source`, `preferences`. Las claves foráneas entre
  los dos esquemas funcionan.
- **Vistas de compatibilidad:** por cada tabla movida, `CREATE VIEW grafanadb.<tabla> AS SELECT * FROM
  platform.<tabla>`. Hacen falta aunque todo se despliegue a la vez: los servicios se actualizan en *start-first*, y la
  versión vieja y la nueva conviven un rato. Se borran en 1c.
- **Se rehacen en `platform`** la vista `asset_graph_parent` y las funciones de los triggers (`copy_asset_template`,
  `copy_sensor_template`, `scd2_s3_folder`, `update_s3_folder`, `topic_message_schema_version` y `…_history`), que llevan
  `grafanadb` escrito dentro.
- **Cuándo:** `migrateToPlatformSchema()`, lo primero del arranque, en todas las réplicas y antes de
  `dataBaseInitialization`. Una sola transacción con `pg_advisory_xact_lock`, como `renameNatsAccessControlColumns`, y con
  `lock_timeout` y reintentos, para no dejar bloqueada la plataforma detrás de una consulta larga. Si falla, admin_api no
  arranca y la base queda como estaba.
- **Código:** `grafanadb.<tabla>` pasa a `platform.<tabla>` solo en las tablas movidas. Es una sustitución mecánica con la
  lista de arriba, más un test que falla si queda en el código una tabla movida con el esquema viejo. El permiso de
  lectura de `pipelines_rag` se repite sobre `platform`.
- **auth_callout y pipelines** siguen leyendo las vistas; se pasan a `platform` en 1b.

- **Las vistas estorban a dos migraciones antiguas:** PostgreSQL no deja quitar ni cambiar de tipo una columna que enseña
  una vista. `withoutCompatibilityView` la quita y la rehace alrededor del cambio (`sensor`, `digital_twin_slide_model`).
- **Al final del arranque,** `completeCompatibilityViews` crea las vistas de una plataforma nueva y añade a las demás las
  columnas nuevas de su tabla.
- **Función con nombre:** `update_s3_folder` es la única que se llama por su nombre; en `grafanadb` queda una que llama a
  la de `platform`.
- **Backups de antes del cambio:** `osi4iot backup extract --table` da las tablas en `grafanadb`, donde ya hay vistas, y
  no se puede aplicar tal cual; hay que usar `--sql` (lo dice su ayuda). Restaurar el backup entero sí funciona: admin_api
  migra otra vez al arrancar.

Probado con el código, en un PostgreSQL 18 desechable con el esquema que crea la versión anterior y datos de ejemplo: las
33 tablas pasan con las mismas filas, restricciones, índices y triggers; dos réplicas a la vez migran una sola vez; con
una tabla ocupada espera y reintenta; una plataforma nueva nace bien; y la versión anterior arranca y trabaja sobre la
base migrada. Falta la prueba con una copia real (14.6).

Comprobado antes, el mismo día, con tablas de ejemplo. A través de una vista funcionan `INSERT`
(con el id por defecto y `RETURNING`), `ON CONFLICT`, `UPDATE`, los `JOIN`, `FOR UPDATE`, los triggers y el borrado en
cascada desde una tabla de Grafana. **No** funcionan `ALTER TABLE`, `CREATE INDEX` ni una clave foránea hacia la vista. Eso
solo lo hacen las funciones `ensure…` al arrancar: si una réplica vieja se reinicia ya migrada, las registra como error y
sigue (sus columnas ya existen).

### 14.2 Paso 1b: identidad propia

| Tabla nueva | Sale de | Notas |
|---|---|---|
| `platform.org` | `grafanadb.org` | Mismos ids. |
| `platform.user` | `grafanadb.user` | Mismos ids. Sin las cuentas de servicio ni los usuarios `…api_admin`. `is_admin` pasa a `is_platform_admin`. |
| `platform.org_member` | `org_user` | `(org_id, user_id, role)`. |
| `platform.group_member` | `team_member` y `group.team_id` | `(group_id, user_id, role)`, con el rol escrito (`Viewer`, `Editor`, `Admin`) en vez de 1, 2, 4. |
| `platform.notification_channel` | `alert_notification` | Los canales de correo y Telegram de los grupos. |

- **Mismos ids:** los llevan las claves foráneas, los tokens, las rutas de S3 (`org_data/org_<id>`) y las tablas de
  TimescaleDB. Tras copiar se adelantan las secuencias y se repuntan las claves foráneas.
- **Contraseñas:** una columna `password_hash` con el algoritmo dentro. Las de Grafana se copian como
  `$grafana-pbkdf2$i=10000$<sal>$<hash>` y pasan a argon2id cuando su dueño entra. Lo verifican admin_api y auth_callout;
  solo admin_api lo reescribe.
- **Desaparece `folderPermission`** (*Folder permission* en los formularios de grupo): era el permiso sobre la carpeta de
  Grafana, y su único efecto en la plataforma era no admitir miembros Viewer en los grupos con *Edit*. También `team_id`,
  `folder_id` y `folder_uid` del grupo.
- **auth_callout** lee `platform`. Si arranca antes que la migración, espera a que existan las tablas.
- **Plataforma nueva:** admin_api crea el esquema, la organización principal y el administrador sin pasar por Grafana.
- **Parada corta:** la CLI para admin_api antes de lanzar la versión nueva, para que una réplica vieja no cree usuarios en
  las tablas de Grafana después de la copia. Los dispositivos siguen conectados y pipelines sigue funcionando.
- **Comprobación antes de copiar:** correos que solo se distinguen por mayúsculas y miembros sin usuario o sin grupo. Si
  hay alguno, no se migra y se dice cuáles son.
- **Comprobación después,** en la misma transacción: mismas filas por tabla y, por usuario, los mismos grupos y roles con
  la consulta vieja y con la nueva. Si algo no cuadra, se deshace.

### 14.3 Paso 1c: Grafana, fuera

- admin_api pierde `GrafanaApi/`, `dashboardDAL.ts`, `datasourceDAL.ts`, `org_token` y la espera a Grafana al arrancar; el
  frontend, el botón de dashboards de la página de inicio; la CLI, el servicio, su configuración y sus secretos.
- **Las vistas `iot_datasource.table_<grupo>` se quedan:** las lee pipelines. Lo que se va son los usuarios de base de
  datos por organización que se crearon para Grafana.
- Antes de quitarlo se guardan en el bucket, en JSON, los dashboards que alguien haya hecho a mano.
- Se borran las vistas de compatibilidad. Las tablas de Grafana se dejan una versión más y después se borran con una
  orden de la CLI, nunca solas.

### 14.4 Paso 1d: la cuenta

- **Tablas:** `platform.account` (`id`, `account_uid`, `name`, `acronym`, `status`, `created`, `updated`; los planes de la
  sección 5 llegan en la etapa 5) y `platform.account_member` (`account_id`, `user_id`, `role`).
- **Una cuenta por defecto** con el nombre de la organización principal, dueña de todo lo que ya existe.
- **`account_id NOT NULL`** en las tablas de `platform`, con índice y clave foránea. Lo rellena un trigger al insertar, a
  partir del padre (organización, grupo, asset, gemelo…): no hay que tocar cada `INSERT` ni puede quedar distinto del de
  su padre.
- **Sin `account_id`:** `user`, `refresh_token` y `telegram_link_code`, porque un usuario puede estar en varias cuentas.
- **TimescaleDB, también** (decidido el 2026-12-27): todas las tablas de `iot_data` (`thingData`, `assetState`,
  `asset_state_history`, `alarm`, `approval`, `llm_usage`, `fem_runner_usage`) y `rag.documents` y `rag.chunks`. El grupo
  ya dice la cuenta, pero para repartir una tabla por cuenta la clave tiene que estar en la fila; también sirve para la
  retención, la medida de almacenamiento y *row-level security* por cuenta, y para mover una cuenta sin listas de grupos.
  - **Es barato ahora:** mientras solo hay una cuenta, la columna se añade con su id como valor por defecto constante, que
    PostgreSQL guarda sin reescribir las filas. Con varias cuentas habría que rellenarla fila a fila. Antes de crear la
    segunda cuenta se quita ese valor por defecto, para que una escritura sin cuenta falle en vez de ir a la primera.
  - **La escriben** pipelines y admin_api, que conocen la cuenta por el grupo: el trigger de `platform` no llega a la otra
    base. Cuesta 8 bytes por medida sin comprimir.
  - **Índices:** el único de `thingData` (`timestamp, group_uid, topic`) no cambia; los que hagan falta por cuenta se
    deciden midiendo. Hay que comprobar la columna en hypertables con datos y en las vistas `iot_datasource`.
  - **`observability.*`** mide máquinas y servicios, que comparten todas las cuentas: no la lleva como columna. Las líneas
    por gemelo (`pipeline_cpu`) la llevarán en su contenido en la etapa 3.
- **Nombres únicos por cuenta, no en toda la plataforma:** hoy `group.name`, `group.acronym`, `org.name`, `org.acronym`,
  `building.name` y `ml_model.description` son únicos en toda la base. Con varios clientes, uno no podría llamar «Taller»
  a un grupo porque ya lo usa otro, y el error le diría que existe.

### 14.5 Paso 1e: el administrador de cuenta

- **Quién es quién:** el administrador de la **plataforma** crea cuentas y nombra a sus administradores; el de **cuenta**
  crea organizaciones y usuarios en la suya y no ve las demás; el de **organización** sigue como hoy.
- **admin_api:** `accountAdminAuth`, y un repaso de cada ruta de administrador de plataforma para decidir si pasa a ser de
  cuenta. Las listas (organizaciones, usuarios, sitios) se filtran por cuenta.
- **Usuarios:** un administrador de cuenta solo ve a los de la suya. Al añadir un correo que ya existe en otra, se le
  invita sin mostrar sus datos.
- **frontend:** páginas de la cuenta y, solo si el usuario está en más de una, un selector de cuenta.
- **auth_callout y pipelines:** el rol nuevo cuenta como administrador en los grupos de su cuenta (permisos de NATS,
  botones de alarmas y aprobaciones). Las cuentas de NATS (sección 4) quedan para más adelante.
- **Prueba principal:** con dos cuentas de ejemplo, recorrer todas las rutas de admin_api con un usuario de cada una y
  comprobar que ninguna devuelve ni cambia nada de la otra.

### 14.6 Cómo se prueba y se despliega cada paso

1. **Copia real:** se restaura un backup de la base de administración en un PostgreSQL desechable, sin tocar la
   plataforma, y se lanza la migración dos veces: la segunda no debe cambiar nada.
2. **Comparación:** las mismas consultas (grupos, assets, gemelos, permisos por usuario) antes y después deben dar lo
   mismo.
3. **Vuelta atrás:** con la base ya migrada, se arranca la versión anterior y se comprueba que funciona, según la tabla.
4. **Plataforma nueva** desde cero, además de la migrada.
5. **Backup** de la base justo antes de desplegar.

### 14.7 Decisiones de la etapa 1 (tomadas el 2026-12-27)

1. **Grafana, fuera del todo**, guardando antes en el bucket los dashboards hechos a mano.
2. **Un sitio es de una sola cuenta** y lo comparten sus organizaciones; dos cuentas en el mismo edificio tienen cada una
   el suyo.
3. **Las cuentas las crea solo el administrador de la plataforma**, por ahora.
4. **`account_id` también en las tablas de medidas** de patroni_metrics (14.4), pensando en el sharding.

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
