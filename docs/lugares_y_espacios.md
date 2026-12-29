# Lugares y espacios: edificios, terrenos, plantas y espacios

Diseño del 2026-12-25, aprobado ese día con los cambios que pidió el usuario (nombres sobre el mapa, §4; un solo fichero
para todo el lugar, §4.1). Desarrolla las decisiones de
`docs/grafo_assets.md` §23 y encaja con `docs/arquitectura_cuentas.md`.

## 1. Cómo es hoy

- Un **edificio** (`building`) tiene su contorno en GeoJSON y sus **plantas** (`floor`), cada una con otro GeoJSON: la
  primera *feature* es el contorno de la planta y las demás, sus divisiones, sin nombre.
- Una organización tiene **un** edificio (`org.building_id`).
- Un grupo es **una** división de **una** planta (`group.floor_number` y `group.feature_index`), elegida por su posición
  en el fichero. Si el fichero se sube otra vez con otro orden, el grupo pasa a otro sitio sin aviso.
- Un asset solo tiene latitud y longitud: no se sabe en qué planta ni en qué sala está.
- En Geolocation se elige organización, planta y grupo; el grupo se dibuja como su división, con el color de su estado.
- Los edificios los crea el administrador de la plataforma.

## 2. El modelo

```
Lugar (edificio o terreno)          lo crea el administrador de la cuenta (hoy, el de la plataforma)
 └─ Planta                          un terreno tiene una sola, el suelo
     └─ Espacio (con nombre)        sala, nave, parcela, aparcamiento…

Organización ── accede a ──> lugares               lo decide el administrador de la cuenta
Grupo        ── accede a ──> todo lo de su organización, o lugares, plantas y espacios concretos
                                                   lo decide el administrador de la organización
Asset        ── está en  ──> una planta y, si lo hay, un espacio de los de su grupo
                                                   lo elige el administrador del grupo
```

- **Lugar.** Sigue en la tabla `building`, con un campo `kind`: `building` o `land`. En la interfaz, *Site*.
- **Terreno.** Un lugar con un contorno y una sola planta, el suelo, creada con él. Sus espacios son parcelas o zonas y
  no se pregunta por la planta. Así todo lo demás (permisos, assets, mapa) es igual que en un edificio.
- **Espacio.** Pasa a tener identidad propia (`space_uid`) y nombre. Ya no se busca por su posición en el fichero.
- **El acceso a un lugar no es un permiso sobre los datos.** Dice dónde puede poner sus assets un grupo. Quién ve un
  asset lo sigue diciendo la pertenencia a su grupo. Varios grupos pueden compartir un espacio.

## 3. Las tablas

| Tabla | Cambio |
|---|---|
| `building` | + `kind` (`building` por defecto). En la arquitectura multi-cuenta, + `account_id`. |
| `floor` | + `name` opcional ("Planta baja", "Sótano 1"); sin él se muestra su número. |
| `space` (nueva) | `id`, `space_uid`, `floor_id`, `name` (único en la planta), `geodata` (su polígono), `outer_bounds`. |
| `org_building` (nueva) | `org_id`, `building_id`: los lugares de una organización. |
| `org` | `building_id` queda como el lugar **principal**: de él salen la ciudad y el país que ya usa `auth_callout`. |
| `group` | + `places_mode`: `all` (por defecto) o `restricted`. |
| `group_place` (nueva) | `group_id` y uno de `building_id`, `floor_id` o `space_id`. |
| `asset` | + `floor_id` y `space_id`, opcionales. Conserva latitud y longitud. |

- `places_mode` hace falta aunque parezca redundante. Si "sin filas en `group_place`" significara "todo", borrar el
  último espacio de un grupo restringido le abriría la organización entera.
- `group.floor_number` y `group.feature_index` se conservan mientras los lean `auth_callout` y `pipelines`. Se quitan en
  una versión posterior.

## 4. Los espacios y el GeoJSON de la planta

- Un espacio **es** una *feature* del GeoJSON de su planta, como hoy: la primera es el contorno y cada una de las demás,
  un espacio. Lo nuevo es que tiene un **nombre (rótulo) que se ve en el mapa**, dentro de su polígono.
- El nombre es la propiedad `name` de la *feature* o, si no la tiene, "Space 1", "Space 2"… Se cambia en la página.
- Si el contorno no viene el primero (pasa en algún fichero real), al subirlo se pone delante: es el mayor.
- Un espacio puede rodear a otros (un vestíbulo alrededor de unas salas). Un punto es del **más pequeño** que lo contiene.
- **Al volver a subir la planta** se empareja cada *feature* con un espacio existente: primero por su `uid` (si el
  fichero se descargó de la plataforma), después por el nombre que traiga y, por último, por su forma: misma zona y
  superficie parecida.
- Antes de guardar se enseña el resultado: espacios que siguen, nuevos y que desaparecen, con los grupos y assets de
  estos últimos.

### 4.1 Un solo fichero para todo el lugar

El GeoJSON de un edificio puede llevar también sus plantas y sus espacios:

```json
{ "type": "FeatureCollection", "features": [
  { "type": "Feature", "properties": { "kind": "building", "name": "Edificio C" }, "geometry": { } },
  { "type": "Feature", "properties": { "kind": "floor", "floor": 0, "name": "Planta baja" }, "geometry": { } },
  { "type": "Feature", "properties": { "kind": "space", "floor": 0, "name": "Aula 0.14" }, "geometry": { } },
  { "type": "Feature", "properties": { "kind": "floor", "floor": -1, "name": "Sótano 1" }, "geometry": { } } ] }
```

- La jerarquía va en las propiedades (`kind` y `floor`), no metiendo unas *features* dentro de otras: el estándar
  (RFC 7946) no lo contempla, y QGIS o geojson.io perderían las plantas al abrir y guardar el fichero.
- Se sube donde hoy se sube el edificio. Crea o cambia las plantas que trae; **las que no trae no se tocan**.
- Los ficheros de hoy, uno por edificio y uno por planta, siguen valiendo.
- La plataforma descarga un lugar en este formato, con el `uid` de cada espacio: se pueden poner los nombres en QGIS o
  en un editor de texto y volver a subirlo sin que nada cambie de sitio.
- Un terreno es igual, con `kind: "land"`. Con un GeoJSON sin `kind`, la primera *feature* es su contorno y las demás,
  sus espacios.

## 5. Las páginas

**Platform admin → Sites** (hoy *Buildings* y *Floors*)
- Lista de edificios y terrenos, con sus plantas.
- En cada planta, un mapa con sus espacios y sus nombres, que se cambian ahí mismo.
- En cada organización, los lugares a los que accede y cuál es el principal.

**Organization admin → Groups**
- En el formulario del grupo, *Places*: **All the organization's places** (por defecto) o **Only these**.
- *Only these* es un árbol lugar → planta → espacio con casillas, junto al mapa de la planta. Marcar un lugar o una planta
  entera incluye lo que se añada después; marcar sus espacios uno a uno, no.

**Group admin → Assets management** (el formulario del asset)
- Encima del mapa, *Place*: lugar, planta y espacio, solo entre los del grupo. Lo que tenga una única opción no se pregunta.
- Elegir un espacio lleva el asset a su centro. Arrastrarlo a otro espacio cambia el espacio elegido.
- Fuera de lo que tiene el grupo no se puede soltar.
- Un subasset empieza en el sitio de su asset raíz y puede tener el suyo.

**Geolocation** (desde el 2026-12-28 la organización se elige al entrar y el grupo en *Home → Select group*; en el mapa, una
caja plegable va de *Site* a *Floor*, *Space* y *Asset*: `Geolocation/PlaceBox.tsx`)
- Una organización con varios lugares muestra un marcador en cada uno. Se elige lugar y después planta; en un terreno
  se entra directamente.
- La planta dibuja sus espacios con su nombre, cuando cabe con el zoom que haya.
- El color de un espacio es el peor estado de los assets que contiene y que el usuario puede ver.
- El grupo pasa de ser un polígono a un **filtro**: al elegirlo se resaltan sus espacios y quedan solo sus assets.
- Los assets sin planta ni espacio se ven en su posición, en todas las plantas de su lugar.
- Un asset fuera de todos los lugares (*Fixed outside site*, o *Dynamic* mientras esté fuera) tiene su marcador en el mapa,
  que se encuadra para que se vea. El fijo no cuenta en el estado de ningún lugar, y en el buscador (Ctrl K) está en
  *Outside the sites*.

## 6. Reglas

- **Assets dinámicos.** Su planta y su espacio son los de partida, opcionales. Su posición real viene del sensor y puede
  estar fuera de cualquier lugar.
- **Assets conceptuales.** No tienen lugar.
- **Fuera de los espacios** (un pasillo, un patio): el asset se queda en la planta sin espacio. Solo lo permite un grupo
  que tenga la planta o el lugar completos.
- **Quitar un acceso con assets dentro** (un lugar a una organización, un espacio a un grupo, borrar un espacio): se
  rechaza y se dice qué assets son. Confirmando, esos assets se quedan sin lugar, pero con su posición.
- **Las plantillas** no guardan el lugar: es de cada asset.

| | Administrador de la cuenta* | Organización | Grupo | Editor, Viewer |
|---|---|---|---|---|
| Crear lugares, plantas y espacios | ✓ | – | – | – |
| Dar lugares a una organización | ✓ | – | – | – |
| Dar lugares, plantas y espacios a un grupo | – | ✓ | – | – |
| Elegir el espacio de un asset | – | – | ✓ | – |
| Verlos en Geolocation | los de sus grupos | los de sus grupos | los de sus grupos | los de sus grupos |

\* Hasta que existan las cuentas, el administrador de la plataforma.

admin_api comprueba todo esto en el servidor: el espacio de un asset debe ser de su grupo; el de un grupo, de su
organización.

## 7. Las plataformas que ya existen

Una migración, una sola vez y sin pérdidas:

1. De cada *feature* de una planta, salvo el contorno, sale un espacio ("Space 1"…, o su `name`).
2. El edificio de cada organización pasa a `org_building` y queda como principal.
3. Cada grupo queda **restringido** al espacio que tiene hoy; si es el contorno (`feature_index` 0), a su planta completa.
   Los grupos nuevos nacen con todo.
4. Cada asset físico recibe la planta de su grupo y el espacio en el que cae su posición, si cae en alguno.

Una planta sin GeoJSON o con un índice que no existe no detiene la migración: ese grupo queda en `all` y se anota en
los logs.

## 8. Por etapas

Cada una se puede desplegar sola.

| | Qué | Servicios |
|---|---|---|
| L1 | Tablas, migración y API. Nada cambia a la vista. | admin_api |
| L2 | Sites: terrenos, nombres de los espacios, volver a subir una planta, varios lugares por organización | admin_api, frontend |
| L3 | Los lugares de cada grupo | admin_api, frontend |
| L4 | El lugar en el formulario del asset | admin_api, frontend |
| L5 | Geolocation por lugares, plantas y espacios | frontend |
| L6 | Los agentes conocen el lugar de cada asset ("¿qué hay en la sala 2.14?") | admin_api, pipelines |

L5 debe desplegarse con L3 o antes: la página de hoy no sabe dibujar un grupo con varios espacios.

**Estado.** L1 (76217e81), L2 (7fb67ea4), L3 (b67bb996), L4 (a05af457), L5 (9eb320e3) y L6 escritas el 2026-12-25, sin desplegar. *Sites* sustituye a *Buildings* y *Floors*
(`PlatformAdminOptions/SitesContainer.tsx`); los lugares de cada organización se eligen en su formulario. El plano con
los nombres (`Utils/FloorPlan.tsx`) sirve también para L3, L4 y L5. Los
de cada grupo, en el suyo (`GroupPlacesField.tsx`); `GET /places_of_groups/user_viewable/` da los de todos los grupos del
usuario, para L4 y L5. El de un asset, en el formulario del grafo (`AssetLocator.tsx`, `assetPlace.ts`: *Geolocate asset* abre el plano sobre el árbol, con los assets que ya hay en la planta (`assetsOnPlan`), y nada cambia hasta *Accept*; un asset *Dynamic* puede empezar fuera de los lugares del grupo, escrito o en el plano); un subasset
sin posición propia toma el lugar de su asset raíz. Geolocation, en `Geolocation/mapPlaces.ts` (qué lugares ve el usuario y
dónde está cada asset) y `GeoFloor.tsx`; el estado de un espacio cuenta también sus subassets, que no se dibujan. Los agentes reciben los lugares del grupo con su grafo
(`placesOfGraph`; `places` en `GET /asset_graph/:groupId`) y los leen con la herramienta `list-places`
(`agentdata/graphtext/places.go`).

Fuera de este diseño: trazar o retocar polígonos a mano en la plataforma (vienen del GeoJSON), los planos en imagen o BIM, y los
espacios en el panel Map del visor.

## 9. Decidido (2026-12-25)

1. Los grupos que ya existen se quedan en el espacio que tienen hoy. Los nuevos nacen con toda la organización.
2. Un asset puede estar en una planta fuera de sus espacios si su grupo tiene la planta completa.
3. Los espacios son las *features* del GeoJSON de la planta, con un nombre que se ve en el mapa. El GeoJSON del edificio
   puede llevarlo todo (§4.1).
4. En la interfaz, un edificio o terreno es un *Site*.
