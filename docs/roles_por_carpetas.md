# Roles por carpetas del grafo de assets (P5d)

Diseño, 2027-01-02, **aprobado el mismo día** con las propuestas de §10. D0 y D1 programadas ese día (§11), sin probar en una plataforma del usuario. Amplía los roles de un grupo (`pestanas_pipeline.md` §9) con las carpetas de
su grafo de assets (`grafo_assets.md`).

## 1. Qué se consigue

Un rol dice hoy *qué* puede hacer alguien, igual en todo el grupo. Con las carpetas dice también *dónde*: un grupo con las carpetas *Building A* y
*Building B* puede tener un rol *Maintenance A* que trabaja en la primera, solo mira la segunda, o no sabe que existe.

## 2. Las reglas

1. Un rol puede tener **acceso por carpetas** (una casilla; sin ella, todo el grupo como hoy).
2. Cada carpeta **del grupo** (las que están por encima de los assets raíz) puede llevar un nivel. Las de dentro de un asset no: el asset raíz, sus subassets, dispositivos, topics,
   sensores, medidas, gemelo, modelos FEM y cálculos van juntos, porque comparten un gemelo.

   | Nivel | En los assets que contiene |
   |---|---|
   | *Hidden* | no existen: ni en listas, ni por su id (404), ni por NATS |
   | *See* | como un **Viewer**, con lo que el rol permite de chat, simuladores, acciones y FEM (solo leer). No ve el pipeline |
   | *Edit* | como un **Editor**, con los niveles de pestañas, FEM y acciones del rol. Solo en roles basados en Editor |

3. Se **hereda** hacia abajo y manda la carpeta con nivel **más cercana**. Una carpeta visible dentro de una oculta se enseña con el camino de
   nombres hasta ella, sin nada más de las de arriba.
4. **El resto del grupo** (assets sin carpeta y carpetas sin nivel en la raíz) tiene su propio nivel, *Hidden* si no se cambia. Permite decir «todo menos
   *Confidential*».
5. Un rol solo **restringe**. Los administradores no están limitados. Crear, mover y borrar en el grafo sigue siendo del Admin.
6. **Mover un asset cambia quién lo ve**; borrar una carpeta con nivel hace que su contenido herede de la de arriba. En los dos casos, si algún rol cambia de nivel, el
   grafo lo dice antes de confirmar, con los nombres de los roles.
7. Copiar un rol a otro grupo copia todo menos las carpetas, que allí son otras: llega con todo *Hidden*, y el formulario lo avisa.

## 3. Lo que es de todo el grupo

| Qué | Quién lo tiene con un rol por carpetas |
|---|---|
| Listas de assets, gemelos, topics, sensores, estados, alarmas, aprobaciones, trabajos FEM; mapa; grafo de Home; *Geolocation* | filtradas, **y sus recuentos** |
| Salas de control del grupo y de la organización | solo quien ve todo el grupo: resumen y pipeline suman todos los assets |
| Modelos ML, documentos del RAG, skills, mapas base | como hoy, por grupo |
| Agente del chat | sus herramientas solo encuentran lo que ve quien pregunta |
| Telegram | el chat del grupo es uno: **quien está en él recibe los avisos de todo el grupo**. El formulario lo avisa. Las decisiones desde Telegram comprueban la carpeta |

## 4. NATS: la medida

Hoy el permiso es `<tipo>.Group_<uid>.*`. Con carpetas es una lista de topics, que NATS recibe de `auth_callout` en **un solo mensaje**. Medido el 2027-01-02 con NATS 2.15.2
en un contenedor (cada topic en *publish* y en *subscribe*, subjects de la longitud real, 20 conexiones):

| Topics | Respuesta | Conectar | Publicar, topics alternados |
|---:|---:|---:|---:|
| 100 | 29 KB | 1,3 ms | 3,4 M/s |
| 500 | 140 KB | 3,4 ms | 1,8 M/s |
| 1000 | 278 KB | 6,2 ms | 1,8 M/s |
| 2000 | 556 KB | 11,8 ms | 1,1 M/s |
| 3000 | 833 KB | 16,9 ms | 1,1 M/s |
| 5000 | 1388 KB | **rechazada** | – |

- La velocidad no es el problema. **El límite es el tamaño**: pasado 1 MB (`max_payload`), unos 3600 topics con los dos permisos, la conexión se rechaza
  **entera**, y la persona se queda sin datos en directo de ningún grupo. La memoria del servidor no se distinguió del ruido (menos de 1 MB por conexión).
- Un gemelo lleva unos 14 topics propios, más los de sus dispositivos. Dar solo los que cada uno usa (un *See* no publica en los de dispositivo ni se suscribe a
  los que solo escribe el visor) deja unas 16 entradas por gemelo entre los dos permisos. Con 143 bytes por entrada salen unos 400 gemelos por
  persona: es un **cálculo, no una medida**, y se medirá con la lista de verdad.
- **Propuesta**: quien ve todo el grupo sigue con `.*`, sin coste. Con carpetas, un tope de **800 KB**: admin_api avisa al guardar el rol y al darlo; si aun así se pasa,
  auth_callout deja fuera los grupos que no caben y lo dice en el log, en lugar de perder la conexión. Subir `max_payload` queda como salida si hiciera falta.
- **Nunca con `Deny`** sobre `.*`: un topic nuevo quedaría visible hasta que alguien lo negara.
- `assetstate` y `femjob` pasan a darse por asset y por gemelo. El navegador se suscribe hoy a `assetstate.Group_x.*`, y NATS rechaza ese comodín entero si solo se permite una parte
  (comprobado): con carpetas se suscribirá asset por asset. Los mensajes de `femjob` llevan el id del trabajo, no el gemelo: su subject cambia a `femjob.Group_x.Twin_y.Job_z`.
- Los permisos se dan **al conectar**. Si cambia el grafo o el rol, el navegador se vuelve a conectar al recibir el aviso. Una sesión que no lo haga conserva los
  anteriores hasta que se recargue, como hoy; las peticiones a admin_api y las decisiones de pipelines se comprueban siempre.

## 5. Los pipelines

Un pipeline se ejecuta con el acceso de la plataforma, no con el de quien lo escribió. Es la parte delicada: quien edita *Building A* podría escribir un
pipeline que lea *Building B*.

### 5.1 Un problema que ya existe, sin carpetas

Los nodos *Listen* y *Publish* con *Generic nats* o *Generic mqtt* aceptan **cualquier subject**, y ni admin_api ni pipelines comprueban de quién es. Leído en el código
(`listenNode.go`, `publishNode.go`), sin probar en una plataforma: un Editor podría escuchar topics de otro grupo **o de otra cuenta**, o publicar en `user.<login>…` en
nombre de otra persona.

**D0, programada el 2027-01-02.** Los subjects genéricos solo pueden ser del propio grupo (`<tipo>.Group_<uid>.<topic>`; comodines, solo para escuchar y solo
al final) o de un espacio libre del grupo, `test.Group_<uid>` y lo que le siga. Se rechaza al guardar (`pipelineSubjects.ts`) y **otra vez al arrancar el nodo**
(`utils/groupSubject.go`), que es lo que vale para los pipelines ya guardados. Las dos reglas se comparan con `docs/pipeline_subjects.json`. El grupo de administración de la plataforma conserva
`system.…`. Un *Publish* con *Reply* solo contesta a un buzón (`_INBOX…`) o a un subject del grupo, porque quien pregunta escribe adónde.

Al programarla aparecieron otros dos caminos, comprobados con pruebas y cerrados también:

- **S3 Storage**: la consulta podía llamar en el `FROM` a `read_text('/…')` o `read_parquet('s3://…')`: cualquier fichero del servidor o del bucket.
- **IoT DB**: con un `UNION`, o una subconsulta en una columna, podía leer la tabla de otro grupo; y llamar a funciones que ejecutan otra consulta o leen ficheros.

Ahora `utils/sqlcheck` recorre la consulta entera en los dos nodos: solo su tabla, solo unas funciones en el `FROM`, y ninguna de las que leen fuera.

### 5.2 Con carpetas

Una pestaña guardada por alguien con acceso por carpetas queda **limitada a su asset** (`limited` en la pestaña, lo pone admin_api):

- los subjects genéricos, los estados de otros assets y las herramientas del agente solo alcanzan el asset raíz del gemelo y lo que contiene;
- lo comprueba pipelines al ejecutar, así que también vale para lo que calcula un script;
- deja de estarlo cuando la guarda alguien con acceso a todo el grupo.

Para no romper sin querer una pestaña que usa otros assets, a quien tiene carpetas se le avisa antes de guardar una que no estaba limitada.

## 6. Datos

Cambio **9** del esquema, que una plataforma instalada aplica sola:

```sql
CREATE TABLE platform.group_role_folder (
	role_id    uuid NOT NULL REFERENCES platform.group_role(id) ON DELETE CASCADE,
	node_id    uuid NOT NULL REFERENCES platform.asset_graph_node(id) ON DELETE CASCADE,
	account_id uuid NOT NULL REFERENCES platform.account(id),
	level      varchar(8) NOT NULL CHECK (level IN ('hidden', 'see', 'edit')),
	PRIMARY KEY (role_id, node_id)
);
```

- En `permissions`: `byFolders` y `restOfGroup`. Una tabla, y no JSON, para que una carpeta borrada se lleve su nivel. Un trigger comprueba que la
  carpeta y el rol son del mismo grupo.
- Una función, `platform.role_assets(role_id)`, da el nivel de cada asset, subassets incluidos. **admin_api y auth_callout usan la misma**, para que no puedan discrepar.

## 7. Dónde se hace cumplir

- **admin_api**: `groupExists` ya comprueba que lo que nombra una ruta es de su grupo (`groupOwnership.ts`): ahí se añade el nivel, así que oculto es 404 en todas, y las de
  editar piden *Edit*. Las de editor (`groupEditorAuth`) usan el rol **en ese asset**. Las listas y los cuerpos que nombran ids (series, medidas, S3) se revisan una a una.
- **auth_callout**: la lista de §4. **pipelines**: el rol se pide por grupo **y gemelo**, y §5. **frontend**: el formulario con el árbol, *View as…* y la reconexión.
- **La prueba que lo cierra**: `testAccounts.ts` recorre ya todas las rutas con dos cuentas; se añade un recorrido con una persona de una carpeta contra todo lo de otra.
  Una ruta nueva que se olvide del nivel hace fallar la prueba.

## 8. Lo que no protege

- Los avisos del chat de Telegram del grupo, los modelos ML, los documentos y las skills (§3).
- Lo que alguien con acceso a todo el grupo enseñe en un gemelo visible: una pestaña sin limitar puede traer datos de otra carpeta.
- Una pestaña limitada llega, por nodos *Link* o por los topics de su propio asset, a una sin limitar del mismo gemelo. Si esa pestaña, que hizo un administrador, toma
  consultas o valores de los mensajes y los usa sin comprobarlos, quien tiene carpetas puede aprovecharla.
- Un nodo *Listen* comprueba su subject al arrancar: si después se mueve un asset, sigue como estaba hasta que se reinicia.
- *View as…* enseña lo que el rol permite, pero con la conexión y los datos del administrador: no es una prueba de que lo demás esté cerrado.
- Para separar clientes sigue siendo mejor otro grupo u otra cuenta: las carpetas ordenan el trabajo **dentro** de un equipo.

## 9. Entregas

| | Qué | Se puede usar sola |
|---|---|---|
| **D0** | Los subjects genéricos, solo del grupo (§5.1) | sí; conviene cuanto antes |
| **D1** | Esquema, reglas, rutas y listas de admin_api, auth_callout, pipelines, formulario y *View as…* | sí |

D1 va entera: con una parte sin hacer, una carpeta oculta se vería por otro camino.

## 10. Decidido por el usuario (2027-01-02)

1. **Assets sin carpeta**: *Hidden* por defecto, con su propio nivel (§2.4).
2. ***See* es como un Viewer**, también en un rol basado en Editor: en esas carpetas no ve el pipeline.
3. **Salas de control** solo para quien ve todo el grupo (§3).
4. **Pestañas limitadas a su asset** cuando las guarda alguien con carpetas (§5.2).
5. **D0 primero**, con su propia versión.

## 11. D1, cómo quedó programada (2027-01-02)

- **Esquema**: cambio 9, `group_role_folder` y `pipeline_tab.limited`. Las funciones `role_nodes`, `role_assets` y `role_topics` dan los niveles; las usan admin_api y auth_callout.
- **admin_api**: `groupRole/folderAccess.ts` (reglas) y `userFolders.ts` (de quién pregunta). `groupOwnership.ts` comprueba el nivel de lo que nombra la ruta. `GET group_access` añade
  `reach` a quien tiene carpetas, y `GET group_role_reach/:groupId/:roleId` lo da de un rol, para *View as…*. Mover o borrar una carpeta contesta 409 con `roles` cuando cambia el nivel de algún
  asset; con `changeRoles` se hace. `natsSize.ts` calcula el tamaño de los permisos y avisa al guardar el rol o al darlo.
- **auth_callout**: `folders.go` hace la lista. Los topics de cada nivel están en `docs/role_folder_subjects.json`, que se compara con las dos partes.
  Faltaba suscribirse a `action` (por donde se dice cómo van las acciones): el visor avisaba de un topic sin permiso (corregido el 2027-01-02).
- **fem_runner**: los eventos van a `femjob.Group_x.Twin_y.Job_z`. Su versión, la de pipelines y la de auth_callout tienen que subir juntas.
- **pipelines**: `flows_manager/reach.go` y `nodes/limitedTab.go` para las pestañas limitadas, con su espacio libre `test.Group_<uid>.Asset_<asset>`; `nodes/aiAgentReach.go` para el agente,
  que solo encuentra lo que ve quien pregunta. *IoT DB* lee en ellas una tabla que solo tiene los topics del asset.
- **frontend**: *Where* en el formulario de roles (`RolesContainer.tsx`, `roleFolders.ts`), con cuántos assets edita, ve o ignora. En el visor, un gemelo que solo se ve se abre como a un Viewer
  (`viewerRole.ts`). Una pestaña limitada lleva un candado, y antes de limitar una se avisa (`LimitTabsDialog.tsx`). Cuando cambian el grafo o los roles, el visor pregunta otra vez qué
  puede hacer el usuario y, si es otra cosa, se vuelve a conectar a NATS. Las demás páginas lo hacen al recargarse.
- **Comprobado**: `testAccounts.ts` recorre todas las rutas con una persona de una carpeta y un asset de otra; los permisos de NATS, con la base de datos de verdad; y las pruebas de cada parte.
  Sin ver en un navegador.
