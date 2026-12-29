# Arquitectura multi-cuenta: cuentas, recursos, orquestación y datos

Documento de diseño, redactado el 2026-12-10. Está hecha la **etapa 1** (sección 14); del resto, solo lo que se indica
en «Lo que ya existe». Recoge los planes, los datos en que se apoyan, las decisiones tomadas, las que faltan y un orden de trabajo,
para retomarlo cuando se decida implementarlo. **Revisado el 2026-12-27**, al hacer la etapa 1.

El trabajo va en la rama `multi_account_2`, creada desde ff501d78 (CLI 2.0.87). `multi_account` queda como copia del
código anterior. Las plataformas de antes **no se migran**: se empieza de cero.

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

## 3. Grafana, fuera

Hasta la CLI 2.0.87 las tablas, los usuarios, las organizaciones y los equipos eran los de Grafana. Desde la etapa 1 la
plataforma no la usa: las tablas están en el esquema `platform`, la identidad es propia y los paneles son los del visor
(los de operación, en el gemelo *System monitoring*). Quedan las vistas `iot_datasource.table_<grupo>` de TimescaleDB, que
se hicieron para Grafana y las lee pipelines.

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
   (sección 14.2).
3. Facturación: ¿por recursos reservados (el plan), por consumo medido o ambos (plan más excedente)?
4. En compartido, ¿solo reparto proporcional cuando hay competencia o también un techo fijo por cuenta?
5. NATS: ¿un usuario de sistema que importa los subjects de las cuentas, o una conexión de pipelines por cuenta?
6. Kubernetes: ¿Patroni en el clúster, operador o bases gestionadas? ¿TimescaleDB autogestionado o Timescale Cloud?
7. ~~Grafana heredado~~ **Decidido: fuera del todo** (sección 3).
8. Enrutado de celdas: ¿subdominio por cuenta o pasarela global?
9. Afinidad de líderes por carga en pipelines (sección 8): ¿hace falta?

Las decisiones de la etapa 1 están en la sección 14.

## 12. Hoja de ruta

Cada etapa se puede desplegar sola y deja la plataforma funcionando.

| # | Etapa | Depende de | Notas |
|---|---|---|---|
| 0 | Medida de CPU por gemelo | — | **Hecha** (fase 1, 26f81b26). |
| 1 | Esquema propio, identidad sin Grafana y cuenta con `accountId` en todas las tablas | — | **Hecha** el 2026-12-27, por probar en una plataforma. Sección 14. |
| 2 | Dashboards sin Grafana; Grafana opcional o fuera | — | **Hecho**: fuera, con la etapa 1. |
| 3 | Medida por cuenta: CPU, memoria aproximada, Blender, almacenamiento, JetStream | 1 | Base para facturar y para los pesos. |
| 4 | Modelo neutral de despliegue y backend Kubernetes en la CLI | — | Puede ir en paralelo a 1–3. |
| 5 | Planes de recursos; shards dedicados de pipelines y Blender | 1, 3 | Se apoya en el sharding de pipelines. |
| 6 | Reparto justo en compartido: turnos ponderados, FEM, memoria aproximada, cola de Blender | 3 | Sección 6. |
| 7 | Picos con spot | 4 o 5 | Karpenter en Kubernetes; grupo de autoescalado en Swarm. |
| 8 | Celdas y plano de control global | 1, 4 | Cuando el volumen lo pida; diseñar las etapas 1 y 3 pensando en ellas. |

## 13. Riesgos

- **El tamaño de la etapa 1:** toca todos los servicios y todas las tablas. Mitigación: `utils/test_platform/run.sh`, que
  arranca una plataforma desde cero y comprueba que una cuenta no lee ni cambia nada de otra.
- **Memoria en compartido:** nunca estará garantizada. Hay que decirlo en la oferta.
- **Dos orquestadores:** coste de mantenimiento (sección 9.4).
- **Soltar la plaza al esperar (6.2):** si se olvida una espera, se desperdicia capacidad; si se hace mal, puede haber
  bloqueos. Requiere auditoría y tests específicos.

## 14. Etapa 1: cuentas (2026-12-27)

Se hizo **desde cero**: sin migraciones, sin vistas de compatibilidad y sin poder restaurar backups de versiones
anteriores.

### 14.1 Decisiones

1. **Grafana, fuera del todo.**
2. **Un sitio es de una sola cuenta** y lo comparten sus organizaciones; dos cuentas en el mismo edificio tienen cada una
   el suyo.
3. **Las cuentas las crea solo el administrador de la plataforma**, por ahora.
4. **`account_id` también en las tablas de medidas** de patroni_metrics, pensando en el sharding.
5. **La cuenta principal** es la de la propia plataforma. Solo tiene la organización principal con su grupo por defecto, y
   ningún sitio: admin_api rechaza crear en ella sitios, organizaciones u otros grupos. *System monitoring* es un asset
   **conceptual** de ese grupo. La CLI ya no pide la dirección, el edificio ni la planta de la organización principal.
6. **Los sitios, plantas y espacios los hace el administrador de cada cuenta** (y el de la plataforma, en cualquiera menos
   la principal).

### 14.2 Datos

- **Esquema:** `admin_api/src/initialization/schema/`. admin_api lo crea al arrancar, en una transacción; los cambios
  posteriores van numerados en `platform.schema_version`.
- **`account_id NOT NULL`** en las tablas de `platform`. Lo pone un trigger a partir del padre (organización, grupo,
  asset…), que también rechaza relacionar cosas de dos cuentas: ninguna consulta puede equivocarse de cuenta.
- **Sin `account_id`:** `user`, `refresh_token` y `telegram_link_code`, porque un usuario puede estar en varias cuentas;
  la pertenencia, con su rol, está en `account_member`.
- **TimescaleDB:** todas las tablas de `iot_data`, y `rag.documents` y `rag.chunks`. La escriben pipelines y admin_api. Las
  de `observability` son de máquinas y servicios, que comparten todas las cuentas, y no la llevan.
- **Nombres únicos por cuenta,** no en toda la plataforma: grupos, organizaciones, sitios y modelos.
- **Ids: uuid v7** (2026-12-28). El `id` de cada tabla, y las columnas que apuntan a él, son `uuid` que da la base de
  datos (`uuidv7()`, de PostgreSQL 18, también en el servicio único `postgres`): no se repiten entre plataformas ni entre
  celdas (sección 10) y siguen el orden de creación. En TypeScript son `Id`, en Go `string`. Una ruta con un id mal
  escrito responde 400. Conservan su contador las líneas del registro de un cálculo (`fem_job_log.id`).
- **Uids aparte** (`group_uid`, `asset_uid`, `topic_uid`, `digital_twin_uid`…): los que van en los nombres de NATS y del
  bucket. Son 32 cifras hexadecimales al azar, 128 bits (`utils/uid.ts`, `tools/newUid.ts`), y no uuid v7, que diría
  cuándo se creó cada cosa.
- **Contraseñas: argon2id** en formato PHC, que lleva sus parámetros y permite subirlos sin romper los hashes anteriores.
  Las verifican admin_api y auth_callout.

### 14.3 Quién hace qué

- **Plataforma:** crea cuentas y nombra a sus administradores; administra todas. Solo ella da GPU y límites de FEM.
- **Cuenta:** usuarios, sitios y organizaciones de la suya, y Admin de todos sus grupos. No ve las demás. Si añade un correo
  que ya existe en la plataforma, la respuesta es la misma que si fuera nuevo, y no puede cambiar los datos ni la
  contraseña de ese usuario.
- **Organización y grupo:** como antes.
- Las cuentas de NATS (sección 4) quedan para más adelante: hoy el aislamiento lo dan los permisos de cada grupo.

### 14.4 Cuenta y organización de la sesión (2026-12-28)

Al entrar se elige **cuenta y organización**, y *Home* y *Group admin* solo descargan y muestran lo de esa organización. Con
una sola no se pregunta; la última elegida se propone de nuevo; se cambia desde la barra superior.

- **admin_api:** `components/group/userScope.ts` reúne qué grupos u organizaciones ve quien pide, y las listas
  `*/user_managed` aceptan `?orgId=`. No es un permiso, solo un filtro: sin él la lista es la de siempre (así la pide
  pipelines), y una organización ajena no da nada. `GET /auth/session_organizations` da las que se pueden elegir.
- **frontend:** `state/sessionOrg.ts`; las tablas con `ofOrg` en `tableResources.ts` llevan la organización en su clave.
  Al cambiar de organización se olvida lo que había abierto en *Home* y *Group admin*.
- **De todas las organizaciones del usuario, a propósito:** alarmas y aprobaciones (no se pierde ningún aviso y los enlaces
  de Telegram funcionan), los contadores de la portada y los sensores del móvil.

### 14.5 Cómo se prueba

- `utils/test_platform/run.sh`: una plataforma en contenedores, desde cero, y todas las rutas de admin_api con usuarios de
  una cuenta sobre los datos de otra. En NATS se entra con contraseña y con el token de la sesión, como el navegador.
- `pnpm test:schema` (admin_api): las reglas del esquema, en un PostgreSQL desechable.
- **Falta** una plataforma real: pipelines con cuentas, los ficheros del bucket y el despliegue con la CLI.

## 15. Proveedores de la cuenta: LLM y datos (2026-12-29)

El administrador de la cuenta paga lo que gastan sus organizaciones. Por eso las claves de los proveedores de LLM y de
datos son **de la cuenta**, y él decide qué puede usar cada organización. Antes cada organización tenía un solo proveedor
de LLM con su clave, y su administrador ponía las de los proveedores de datos.

### 15.1 Decisiones

1. **Varios proveedores de LLM por cuenta**, cada uno con nombre, tipo, URL y clave. La transcripción y las voces solo
   funcionan con OpenAI: con un único proveedor de Bedrock se perderían.
2. **Una organización solo usa los modelos que se le conceden.** Sin ninguno marcado no puede usar ninguno (antes, lista
   vacía = todos). Los de transcripción y voz de OpenAI se conceden igual, marcándolos.
3. **El límite mensual de tokens de la organización lo pone el administrador de la cuenta y corta** al alcanzarse, como el
   de los grupos. 0 = sin límite.
4. **El servicio gratuito de Open-Meteo sigue abierto a todas.** El permiso solo decide quién usa la clave de pago.
5. **Los gemelos no cambian:** un nodo guarda solo el id del modelo, y la plataforma busca qué proveedor concedido lo
   ofrece. Si lo ofrecen varios, el más antiguo de la cuenta.
6. Sin migraciones: la plataforma se instala de cero.

### 15.2 Datos

| Tabla | Contenido |
|---|---|
| `llm_provider` | Los de una cuenta: `name` (único en ella), `type`, `url`, `encrypted_key`, `key_end`. |
| `org_llm_model` | Lo concedido: organización, proveedor y modelo, con su orden (`position`). El primero es el modelo por defecto. El trigger de `account_id` impide conceder un proveedor de otra cuenta. |
| `geo_provider_key` | Pasa a ser de la cuenta: una clave por `(account_id, provider)`. |
| `org.geo_providers` | Los proveedores de datos cuya clave puede usar la organización. |

Desaparecen de `org` el tipo, la URL, la clave y los modelos permitidos.

Las claves se cifran con un contexto que dice de quién son (`account:<id>:llm:<proveedor>` y `account:<id>:geo:<proveedor>`),
así que una copiada a otra fila no se descifra. Al navegador solo llegan sus 4 últimos caracteres. Cambiar el tipo o la URL
de un proveedor exige escribir otra vez su clave: si no, bastaría con cambiar la dirección para que la plataforma la
enviara a otro sitio.

### 15.3 Quién hace qué

- **Administrador de la cuenta:** los proveedores, en *Account admin → Providers*; lo que se concede a cada organización y
  su límite de tokens, al crearla o editarla.
- **Administrador de la organización:** ve qué modelos y datos tiene, sin claves (*Organization admin → Models and data*),
  y decide qué grupos usan LLM y con qué límite.
- **Editor:** en los nodos elige entre los modelos concedidos.

### 15.4 Dónde se comprueba

1. **admin_api, al guardar un pipeline:** rechaza un modelo no concedido y dice en qué nodo está. Al importar un asset, el
   gemelo se crea con el pipeline por defecto y se avisa, como ya pasaba sin LLM.
2. **pipelines, al crear el nodo:** recibe de admin_api solo los proveedores con algo concedido. Un modelo que no está no
   se llama, y el error del nodo lo explica.
3. **Al cambiar lo concedido o una clave,** admin_api avisa a pipelines, que rehace los pipelines con nodos de LLM de esa
   organización: lo retirado deja de usarse sin esperar a un reinicio.
4. **El límite de tokens** se mira antes de cada operación. pipelines sabe qué organizaciones y grupos lo han alcanzado por
   la respuesta a cada envío de consumo (30 s) y preguntando cada minuto: se puede pasar algo del límite, no mucho.
5. **Las claves de datos** se piden a admin_api, que solo da las concedidas. pipelines las guarda 5 minutos: lo que tarda
   como mucho en notarse un cambio.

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
