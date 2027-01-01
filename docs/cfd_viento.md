# CFD de viento con edificios (entrega M7 de `docs/mapas.md`)

Diseño de la entrega M7a, del 2026-12-23. Desarrolla `docs/mapas.md` §9.3.

## 1. Decisiones

| # | Decisión |
|---|---|
| 1 | OpenFOAM de OpenCFD (openfoam.com), la versión más reciente con imagen oficial: **v2606**, `opencfd/openfoam-run:2606` (Ubuntu 26.04, amd64 y arm64, 778 MB). Se ejecuta como procesos aparte, sin enlazarlo (GPL). |
| 2 | Una imagen propia, **`fem_runner_cfd`**: la de OpenFOAM con el `fem_runner` y el `femgo` de siempre. Un servicio aparte que se activa con la CLI y que solo toma los trabajos `cfd_wind`. **Revisada el 2026-12-30: una sola imagen y un solo servicio, `fem_runner` (§18).** |
| 3 | Edificios de tres fuentes: **huellas GeoJSON** con altura (escritas en el nodo o llegadas en un mensaje), **OpenStreetMap** (Overpass, alrededor de un punto) y la **escena glb** de la diapositiva (colocada con un origen y un rumbo). |
| 4 | **Suelo llano** en M7a; el relieve del MDT, en M7b. |
| 5 | RANS estacionario, `simpleFoam` con **k-ω SST**, perfil de capa límite atmosférica neutra en la entrada (`atmBoundaryLayerInlet*`), ley de pared rugosa en el suelo (`atmNutkWallFunction`). |
| 6 | **Un caso por dirección** (12 por defecto), con la malla girada para que el viento entre siempre por −x. Los casos se calculan con 1 m/s a 10 m; como RANS escala con la velocidad, cada instante de la previsión es la mezcla de las dos direcciones vecinas por su velocidad, **sin volver a calcular**. |
| 7 | Los casos de una geometría se **guardan en el cubo** (su clave es el hash de lo que los determina): con la previsión siguiente el trabajo solo los combina, en segundos. |
| 8 | M7a: imagen, reparto, trabajo `cfd_wind`, cortes horizontales como conjunto geo, nodo FEM Runner, ejemplo. **M7b**: confort de peatones con la rosa de vientos (ERA5), Cp en fachadas y cubiertas como cargas FEM, ensayos del AIJ, relieve. |

## 2. Prototipo (2026-12-23)

Un cubo de 20 m, dominio 300 × 200 × 100 m, celdas de 5 m refinadas a 0,6 m en el edificio, 133 000 celdas, un
núcleo: malla en 9 s, `simpleFoam` converge en 239 iteraciones y 60 s. A 1,75 m: 4,5–5,3 m/s aguas arriba (5,4 del
perfil logarítmico con 10 m/s a 10 m y z₀ = 0,3 m), 7,1–8,4 m/s en las esquinas (×1,6), 2,0 m/s en la estela a 15 m,
2,2 m/s delante (estancamiento) y nada dentro del edificio.

## 3. El trabajo `cfd_wind`

Paquete **`cfd`** de fem_go_lib y `femgo job` de tipo `cfd_wind`.

```json
{
  "kind": "cfd_wind",
  "cfd": {
    "cases": {
      "buildings": [{"name": "Nave 3", "footprint": [[x, y], ...], "height": 12}],
      "surfaces": [{"name": "Tank", "points": [[x, y, z], ...], "triangles": [[0, 1, 2], ...]}],
      "directions": 12,
      "roughness": 0.3,
      "heights": [1.75, 10],
      "cellSize": 1,
      "maxCells": 10000000,
      "iterations": 1500
    },
    "times": [{"t": 0, "speed": 8.2, "direction": 285}, ...]
  },
  "geo": {"name": "cfd_wind", "grid": {...}, "start": "2026-12-23T10:00:00Z"}
}
```

- Coordenadas en metros en la rejilla UTM del conjunto (`geo.grid`), z hacia arriba desde el suelo.
- `cases` es todo lo que determina los casos por dirección: su hash (SHA-256 del JSON con las claves ordenadas,
  16 caracteres) es la clave de la caché.
- `times`: la velocidad a 10 m y la dirección de la que viene, de cada instante (de un nodo Weather).
- Para cada dirección θ el paquete:
  - gira la geometría y los puntos de la rejilla para que el viento vaya según +x;
  - el dominio: los edificios con 5 H delante y a los lados, 15 H detrás y 6 H de alto (Franke et al., COST 732),
    y al menos la rejilla de salida;
  - `blockMesh` con la celda de fondo mayor que quepa en `maxCells`, una caja refinada alrededor de los edificios y
    `snappyHexMesh` hasta `cellSize` en sus caras y aristas (`surfaceFeatureExtract`);
  - `simpleFoam` hasta `iterations` o los residuos;
  - muestrea U en los centros de las celdas de la rejilla a cada altura (función `sets` de tipo `cloud`), y lo gira de
    vuelta: el caso es u, v (este, norte) por celda y altura con 1 m/s a 10 m; dentro de un edificio, NaN.
- Las direcciones corren a la vez, cada una en un proceso de un núcleo (sin MPI), tantas como CPU tenga el trabajo.
- La combinación: en cada instante, las dos direcciones vecinas a la del viento, interpoladas linealmente en el ángulo
  y multiplicadas por su velocidad.
- Salida: el conjunto geo `<name>` con un vector `wind_<h>m` por altura y un instante por cada uno de `times`;
  `result.json` con los casos (dirección, celdas, iteraciones, residuos, si convergió) y el viento en las sondas.
- Límites: 36 direcciones, 8 alturas, 500 instantes, 10 M celdas por caso, 2000 edificios, 1 M triángulos.

## 4. fem_runner y su imagen (sustituido en parte por §18)

- `images/fem_runner_cfd/Dockerfile`: `FROM opencfd/openfoam-run:2606`, con el `fem_runner` y el `femgo` (sin MUMPS:
  `cfd_wind` no los necesita) de las imágenes de siempre.
- `FEM_RUNNER_KINDS=cfd_wind`: el runner solo toma esos trabajos (consume `femjobs.cfd.>`).
- La caché: antes de lanzar `femgo`, el runner baja los casos de `…/digitalTwin_<dt>/cfd_cache/<hash>/` a la carpeta del
  trabajo; al terminar sube los nuevos. Un trabajo con todos los casos en la caché solo combina.
- Progreso: un caso terminado es una parte (como los puntos de un estudio).

## 5. admin_api (sustituido en parte por §18)

- `cfd_wind` es un tipo de trabajo geo (como `flood` y `wind`).
- El repartidor lo publica en `femjobs.cfd.org_<org>`, con los límites del pool compartido. Sin servicio CFD, el
  trabajo se rechaza al enviarlo: «la plataforma no tiene el servicio fem_runner_cfd».

## 6. CLI (sustituido por §18)

`osi4iot service fem_cfd on|off`: el servicio `fem_runner_cfd` en los workers FEM (8 CPU y 16 GB por defecto, 4 h por
trabajo), con la imagen `DefaultFemCfdImage`.

## 7. pipelines: el nodo FEM Runner de tipo `cfd_wind`

- Ajustes:
  - los edificios: `geojson` (en el nodo), `osm` (alrededor del centro, en un radio), `scene` (la escena de la
    diapositiva, con el origen lon/lat de su (0, 0) y el rumbo de su eje y); un mensaje puede traer
    `payload.cfd.buildings` (GeoJSON);
  - el área de salida: un centro y un radio, y la resolución;
  - las direcciones, las alturas, la rugosidad, la celda más fina y el conjunto (`cfd_wind`).
- Los vientos: el mensaje de un nodo Weather (como el tipo `wind`) o `payload.cfd.times`.
- OSM: `way["building"]` de Overpass; la altura de `height`, de `building:levels` × 3 m o 9 m; se guarda en memoria
  por centro y radio.

## 8. frontend

Los ajustes del tipo `cfd_wind` en el nodo FEM Runner, su ayuda y sus comprobaciones. Las capas Field y Vectors ya
muestran `wind_1_75m` y `wind_10m`.

## 9. Ejemplo

`riverside_estate`: una diapositiva con la nave y los edificios de OSM de alrededor, el viento a 1,75 m con la previsión.

## 10. M7b

- El relieve del MDT como suelo (una superficie STL y `snappyHexMesh` sobre ella).
- El confort de peatones (Lawson, NEN 8100) con la rosa de vientos de ERA5.
- Los Cp en fachadas y cubiertas (función `surfaces` sobre los patches de los edificios) como cargas de un modelo FEM.
- Los ensayos del AIJ (caso A, edificio aislado 1:1:2; caso C, grupo de edificios) y CEDVAL.

## 11. Estado de M7a (2026-12-23, sin probar en una plataforma)

- **fem_go_lib**: paquete `cfd` (`model.go`, `geometry.go`, `case.go`, `run.go`, `compose.go`) y `femgo job` de tipo
  `cfd_wind` (`cmd/femgo/job_cfd.go`); `fem.ReadSceneMeshes` lee las mallas de una escena glb (nombre, material,
  extras, puntos y triángulos en el sistema de la escena). Hace falta la etiqueta **v0.32.0**.
  - Los valores por defecto: 12 direcciones, z₀ = 0,3 m, alturas 1,75 y 10 m, celda de 1 m en los edificios,
    3 M celdas por caso, 1500 iteraciones.
  - El dominio: 5 H delante y a los lados, 15 H detrás, alto max(6 H, 2 H + 20 m). La celda de fondo se elige para
    que la malla quepa en un cuarto de `maxCells`; hasta 7 niveles de refinado, una caja cercana a los edificios y una
    capa sobre la rejilla de salida, para que el muestreo no caiga en celdas gruesas.
  - Las huellas se extruyen desde 1 m bajo el suelo; las tapas se triangulan por orejas. Las superficies de la escena
    se giran como los edificios.
  - El muestreo: una función `sets` de tipo `cloud` en `controlDict`, que escribe
    `postProcessing/gridSample/<t>/grid_U.xy`; los puntos que caen dentro de un edificio faltan y se leen como NaN
    (en `result.json`, `null`).
  - Un caso guardado es `case_<dirección>.bin` ("OSI4CFD1", una cabecera JSON y u, v en float32 por altura).
  - Cada caso usa un núcleo; corren a la vez `min(CPU, memoria / (maxCells · 2 kB + 200 MB))`. Un error cancela el
    resto.
  - `femgo job -key <dir>` dice la clave de la caché (el hash de `cases`) sin calcular; cada caso nuevo se anuncia
    con el evento `{"event": "case", "file": "cache/case_…bin", "done", "total"}`.
  - `result.json`: `hash`, `start`, `times` (segundos desde `start`), `heights`, `cases` (dirección, celdas,
    iteraciones, si convergió, residuo, `averaged`, `cpChange` y `cpSwing`, segundos, si venía de la caché, puntos que faltan), `probes`
    (`speed[instante][altura]`, `direction`), `maxSpeed` por altura, `warnings` y `sets`.
  - **La media de las iteraciones** (2026-12-31): entre edificios el residuo no baja del umbral, porque las estelas no se
    quedan quietas y la solución da vueltas alrededor de su media (§14, paso 1). Un caso estacionario que no converge da
    la **media de la segunda mitad** de sus iteraciones (`fieldAverage` de U, k y p; `averaged` dice cuántas), no la
    última; uno que converge da la última. No son instantes de tiempo: la oscilación es numérica. Con presiones,
    `cpChange` es cuánto se mueve todavía la media del Cp (la diferencia entre las dos mitades del promedio) y `cpSwing`
    cuánto oscila una iteración suelta, los dos en el percentil 95 de los puntos; hasta 0,05 la media se da por estable.
    Los avisos juntan las direcciones que no convergieron por grupos (la media aún se mueve, es estable, sin presiones, o
    calculadas antes de este cambio) y salen también cuando vienen de la caché. La clave de la caché no cambia: un caso
    guardado antes sigue dando su última iteración hasta que cambie algo de `cases` (por ejemplo, las iteraciones).
  - **El avance**: `{"event": "progress", "percent"}` cada 1 % de las direcciones por calcular (la malla cuenta un 10 % de
    cada una y el resto va por iteraciones), y en el log cada 10 % de una dirección con el tiempo que le queda.
- **Validación** (`TestOpenFOAM`, con `CFD_DOCKER=1`, en la imagen `opencfd/openfoam-run:2606`): un cubo de 20 m,
  4 direcciones de unas 103 000 celdas, convergen en 127–179 iteraciones, 97 s en total. Aguas arriba, 9,98 m/s a 10 m
  con 10 m/s; a 1,75 m, entre 3,5 y 6; en la esquina, más de 1,5 veces el de aguas arriba; en la estela, flujo de
  vuelta (u < 0), con el vórtice en herradura y la reinserción a unos 2,3 H; dentro del cubo, nada.
- **fem_runner**: `FEM_RUNNER_KINDS=cfd_wind` hace de la réplica una de CFD (asunto `femjobs.cfd.>`, consumidor
  `fem_runner_cfd`, pool `cfd`, 4 h por defecto); no puede tener pool propio. El mensaje del trabajo trae `cache`
  (`…/digitalTwin_<dt>/cfd_cache/`, de la misma organización); el runner pregunta la clave a `femgo`, baja
  `<clave>/case_*.bin` y sube cada caso nuevo en cuanto `femgo` lo anuncia, así que un trabajo cortado conserva los
  casos hechos. Una réplica de siempre rechaza `cfd_wind`, y una de CFD los demás tipos.
- **Imagen `fem_runner_cfd`** (`images/fem_runner_cfd/`): `femgo` sin CGO (`go install …/cmd/femgo@FEM_GO_LIB_VERSION`)
  y el `fem_runner` de `images/fem_runner`, sobre `opencfd/openfoam-run:2606`, usuario 10001. Probada en local (amd64)
  con un trabajo de dos edificios: 4 casos en 18 s y el canal entre ellos.
- **admin_api**: `cfd_wind` es un tipo geo; va al pool `cfd` (`FEM_CFD_POOL`) con los límites del compartido;
  `femPool` de una organización no puede ser `cfd`; sin una clave `cfd.*` en `FEM_RUNNERS` (mirado cada 60 s) el
  trabajo se rechaza con 503 `NO_CFD`.
- **CLI**: `osi4iot service fem_cfd on|off [--max-seconds N]`; el servicio `fem_runner_cfd` (secreto
  `fem_cfd_config`, `FEM_CFD_ENABLED` y `FEM_CFD_MAX_SECONDS` en el estado) necesita `fem_runner` encendido, va donde
  el pool `cfd` (`node add --fem-pool cfd`) o, si no hay workers de ese pool, donde el compartido.
- **pipelines** (`nodes/femRunnerCfd.go`, `femRunnerCfdNode.go`): los ajustes `cfdSource` (`osm` por defecto,
  `geojson`, `scene`), `cfdGeojson`, `cfdOsmRadius` (300 m), `cfdSceneSlide`, `cfdSceneLon`, `cfdSceneLat`,
  `cfdSceneBearing`, `cfdLon`, `cfdLat` (0 y 0: el centro del mensaje del Weather), `cfdRadius` (200 m),
  `cfdResolution` (5 m), `cfdDirections`, `cfdHeights` (`"1.75, 10"`), `cfdRoughness`, `cfdCellSize`, `cfdMaxCells`,
  `cfdIterations`, `cfdSet` (`cfd_wind`) y `cfdHours` (48).
  - La rejilla: UTM, centrada, origen redondeado al centímetro; los edificios a menos de `radio + 3 H` del centro, los
    2000 más cercanos.
  - OSM: Overpass (POST) en cuatro servidores públicos por turno (`overpass-api.de`, `overpass.private.coffee`,
    `overpass.kumi.systems`, `maps.mail.ru`): uno ocupado (429, 5xx, una página que no es JSON) pasa al siguiente, y
    tras recorrerlos se espera 5 s y 20 s antes de otra vuelta; una consulta rechazada (4xx) es un error. Los edificios
    se guardan 24 h por centro y radio en la memoria del nodo y en el KV del gemelo (cualquier réplica, y tras un
    reinicio); si Overpass no responde, sirve una copia más vieja con un aviso. La atribución de OSM va al conjunto.
  - La escena: `E = ox + x·cos β + y·sin β`, `N = oy − x·sin β + y·cos β`; se dejan fuera los objetos de menos de
    0,3 m de alto (el suelo) y los que tienen `fem_role` o `cfd` = `ignore` en sus extras.
  - `payload.cfd`: `times`, `probes`, `buildings` (GeoJSON), `hours`, `directions`, `heights`, `roughness`,
    `cellSize`, `set`. «Solo si cambian» compara un hash de los edificios, los vientos y los ajustes.
- **frontend**: el tipo `cfd_wind` en el editor del nodo FEM Runner, sus comprobaciones (las de pipelines), su ayuda y
  sus pruebas; `cfd` no se puede escoger como pool exclusivo en *FEM usage*.
- **Ejemplo**: `riverside_estate` tiene la diapositiva *buildings*: los edificios de OSM a 250 m de la nave, un cuadro
  de 300 m en celdas de 3 m, el viento a 1,75 m (colores y partículas) y a 10 m, un informe y una alarma del viento en
  la puerta de la nave.
- **Lo que difiere del diseño**: la caché está en `cfd_cache/<clave>/` del gemelo (no en la del trabajo); el progreso
  son los casos (`done`, `total`); el ajuste del centro y el radio del área es un cuadrado, no un círculo.
- **Sin probar**: en una plataforma (Overpass real, el cubo, el reparto), en arm64 y en un caso grande (3 M celdas).
- **Tras probarla (2026-12-23)**: `overpass-api.de` respondía 502 (todos sus procesos ocupados) y el nodo rechazaba el
  trabajo. Ahora prueba los otros servidores públicos, reintenta y guarda los edificios en el KV del gemelo (arriba).
- Con 2 M de celdas (1,2 M tras `snappyHexMesh`) cada dirección iteraba a unos 4 s y no llegaba a los residuos de
  `residualControl` (1e-5 en U): 1500 iteraciones, cerca de 100 min. Y cada botón o previsión cancelaba el trabajo
  antes de que acabara una dirección, así que la caché seguía vacía. El ejemplo usa ahora 600 000 celdas, 500
  iteraciones y `onNew: queue`: un trabajo de `cfd_wind` no debe cancelarse mientras calcula sus direcciones.

## 12. M7b: el confort de peatones (2026-12-23)

El primero de M7b, antes que los Cp, porque solo combina los casos que ya hay: no hace falta otro cálculo de
OpenFOAM.

- **El clima** (pipelines, `nodes/femRunnerCfdComfort.go`): el viento horario a 10 m de ERA5 en el centro de los
  últimos años completos (10 por defecto, `cfdComfortYears`), del archivo de Open-Meteo
  (`archive-api.open-meteo.com/v1/archive`, `models=era5`; con la clave de Open-Meteo de la organización,
  `customer-archive-api`). Diez años son 87 672 horas, 1,7 MB, menos de un segundo. Se cuentan en 36 sectores de 10°
  (centrados en 0°, 10°…) y clases de 0,5 m/s hasta 30 m/s (la última se queda con las más rápidas). Se guarda en la
  memoria del nodo y en el KV del gemelo (`…_climate.<hash>`) por centro y años: no cambia.
- **La petición**: `payload.cfd.comfort` = `true` o `{criteria, years, roughness, set}`, sin `times`. Los ajustes son
  `cfdComfortCriteria` (`lawson` o `nen8100`), `cfdComfortYears`, `cfdComfortRoughness` (0,03 m) y `cfdComfortSet`
  (`cfd_comfort`). Los casos son los mismos que los de la previsión, con la misma clave en la caché: las direcciones ya
  calculadas sirven, y las que faltan se calculan antes.
- **El trabajo** (fem_go_lib, `cfd/comfort.go`): `cfd.comfort` = `{criteria, roughness, bin, hours[sector][clase],
  source}` con `times` vacío.
  - Los vientos de ERA5 están sobre un suelo abierto (z0c = 0,03 m). Se llevan al suelo de los casos (z0) con el perfil
    logarítmico hasta 60 m, donde el viento ya no nota el suelo:
    `f = ln(60/z0c)/ln(10/z0c) · ln(10/z0)/ln(60/z0)`, que da 0,87 para z0 = 0,3.
  - En cada celda y sector, el viento de las dos direcciones vecinas se mezcla como en una previsión. La celda pasa la
    velocidad V cuando el viento de ERA5 pasa `V / (f · e)`, con `e` la velocidad de la celda para 1 m/s. Con la cola
    del histograma de cada sector (uniforme dentro de cada clase) se obtiene la parte del tiempo por encima de V.
  - **Lawson (LDDC)**: e es el mayor de la media y del GEM = (U + 3σ)/1,85, con σ = √(2k/3) a partir de la k del caso.
    La velocidad que se pasa el 5 % del tiempo da la clase:
    1 sentado (≤ 4 m/s), 2 de pie (≤ 6), 3 paseo (≤ 8), 4 caminar (≤ 10), 5 incómodo.
    La seguridad es 1 si se pasan 15 m/s más del 0,025 % del tiempo (personas frágiles y ciclistas) y 2 si se pasan
    20 m/s (todos).
  - **NEN 8100**: la parte del tiempo en que la media pasa 5 m/s da la clase:
    A (1) < 2,5 %, B < 5 %, C < 10 %, D < 20 %, E (5).
    El peligro es 1 si se pasan 15 m/s el 0,05 % del tiempo y 2 si se pasan el 0,3 %.
  - Salida: el conjunto `<cfdComfortSet>`, de un instante (el del envío), con cuatro variables escalares por altura:
    - `comfort_<h>m`: la clase;
    - `safety_<h>m`: la seguridad;
    - `speed5_<h>m`: la velocidad que se pasa el 5 % del tiempo (m/s);
    - `over5_<h>m`: el % del tiempo por encima de 5 m/s.

    `result.json` añade `comfort`: el criterio, el factor, si hubo ráfagas, la parte del área en cada clase y paso de
    seguridad por altura (`areas`, `safetyAreas`) y las sondas.
- **k en los casos**: la función `sets` muestrea `(U k)`, que OpenFOAM escribe en `grid_k_U.xy` (x y z k Ux Uy Uz).
  - El fichero de un caso pasa a "OSI4CFD2" (u, v y k por altura).
  - Los "OSI4CFD1" se siguen leyendo, sin k: con ellos Lawson usa la media y lo avisa.
  - Comprobado en docker con el cubo de `TestOpenFOAM`: k ≈ 0,042 a 1,75 m con 1 m/s, una intensidad de turbulencia
    de un 30 %.
- **frontend**: los ajustes del confort en el nodo FEM Runner y su ayuda; la escala de colores `comfort` (cinco
  clases: azul, verde, amarillo, naranja, rojo) para una capa Field con mín. 1 y máx. 5. admin_api la admite.
- **riverside_estate**: el botón *Calculate the comfort* del simulador, la capa *Comfort at 1.75 m* (oculta) y el
  informe con la parte del área en cada clase y la clase en la puerta.
- Necesita fem_go_lib **v0.33.0** (fem_runner y fem_runner_cfd) y pipelines con ella en `go.mod` (sus pruebas leen el
  modelo con `cfd.Model`).

## 13. M7b: los Cp en muros y cubiertas como cargas FEM (2026-12-23)

Decidido con Daniel: los edificios **nombrados** (`cfdLoadBuildings`; vacío, el que contiene el centro o el más
cercano) y las cargas **automáticas sobre un modelo** (el nodo FEM Runner), con la función de script además.

- **Los puntos** (fem_go_lib, `cfd/pressure.go`): `cases.pressures = {buildings, spacing?, crs}`.
  - En cada lado de la huella (en sentido antihorario, normal hacia fuera) y en la cubierta plana, puntos a unos
    `spacing` (2 · CellSize por defecto; más separados si pasan de 50 000), cada uno con su normal, su área, el edificio y
    la cara (`facet`: los lados en orden y la cubierta al final).
  - Se muestrean a 0,75 · CellSize fuera de la superficie, en la primera celda que snappyHexMesh deja fuera del edificio.
  - Una función `sets` más, `facetSample`, de tipo `cloud` con `fields (p)` y los puntos en `system/facetPoints`; el
    último es la referencia, aguas arriba (2 · h0 dentro del dominio, a media anchura, a 10 m).
  - `Cp = 2 (p − p_ref)` (p cinemática, 1 m/s a 10 m). Los puntos que caen en una celda que no hay quedan NaN.
- **El fichero de un caso** pasa a "OSI4CFD3": tras u, v y k, cuando hay presiones, su cabecera (JSON en `caseData`),
  el Cp de cada punto y el bloque de puntos (x, y, z, normal, área, edificio, cara). Se siguen leyendo "OSI4CFD1" y
  "OSI4CFD2". La clave de la caché incluye `pressures`: otros edificios, otros casos.
- **Comprobado en docker** con el cubo de 20 m de `TestOpenFOAM` (`CFD_DOCKER=1`, 320 puntos, ninguno perdido), viento
  del oeste: barlovento +0,76, sotavento −0,46, laterales −0,73 y −0,74, cubierta −0,80. Del orden de los ensayos de un
  cubo (barlovento +0,7 a +0,8, cubierta −0,7 a −1,0, sotavento −0,2 a −0,5). OpenFOAM escribe
  `postProcessing/facetSample/<t>/facets_p.xy`.
- **Las cargas** (fem_go_lib, `cfd/loads.go`, y `fem/pressure_faces.go`): `cfd.PressureLoads(model, set, wind,
  placement, elements)`.
  - `fem.PressureFaces` da las caras cargables de un modelo 3D: los SHELL3D y membranas (sus tres primeros nodos) y
    las caras libres de los sólidos vistas desde fuera, con centro, normal y área.
  - El modelo se sitúa con `E = X + x cos β + y sin β`, `N = Y − x sin β + y cos β`, z + Z.
  - Cada cara toma la media de los Cp de los puntos cercanos (a menos de max(1,5 · spacing, 0,6 · √área), con normales
    que difieren menos de unos 45°, pesados por área / (d + 0,1 · spacing)); el Cp de una dirección es la mezcla de las
    dos vecinas, como el viento.
  - `q = ½ ρ (G · U10)²`. Láminas: `{"elements": [k], "p"}` con `p = ±q (Cp − Cpi)`, el signo según mire su normal
    (+z local) hacia fuera o hacia dentro del edificio. Caras de sólidos: `{"boundary": nodos, "p": q · Cp}` (positiva
    hacia el elemento); las que miran hacia dentro no se cargan.
  - El resultado da las cargas, cuántas caras se cargaron, q, la presión mínima y máxima, la fuerza total y avisos. Si
    no se carga ninguna, error ("place the model on the building").
- **pipelines**:
  - `cfdLoadBuildings` del nodo `cfd_wind` → `cases.pressures` (los nombres deben estar en el área).
  - El GeoJSON del nodo se **añade** a los edificios de OSM o de la escena cuando la fuente no es `geojson`, y quita
    los de OSM que solapa: un edificio tal como será, con nombre para sus cargas. Los polígonos sin nombre se llaman
    `building_<n>`.
  - `geo.CfdPressureLoads(model, {speed, direction, gust?, internal?, rho?, origin: {lon, lat, bearing?, z?},
    elements?, key?})` (`function_library/geo_cfd.go`): lee los `case_*.bin` de `cfd_cache/<key>/` del gemelo (por
    defecto la clave del caso más reciente; si no tiene presiones, la primera que las tenga).
  - El nodo FEM Runner de tipo viewer o solve con `cfdLoads` (*Loads of the wind of OpenFOAM*; `cfdLoadLon`, `Lat`,
    `Bearing`, `Z`, `Gust`, `Internal`, `Elements`, `Key`) añade las cargas a `payload.model` con el viento de
    `payload.windLoad = {speed, direction, gust?, internal?}` (o `windLoad` dentro del FEM JSON del nodo, con sus
    valores `{{…}}`). El mensaje de aceptado lleva `windLoad`: el resumen de las cargas.
  - El rumbo del modelo (y el de la escena de `cfd_wind`) es desde el **norte verdadero**: se corrige la convergencia
    de meridianos de la zona UTM (`geo.GridBearing`; 1,6° en Paiporta).
- **frontend**: los ajustes `cfdLoadBuildings` y `cfdLoad*`, su ayuda y comprobaciones; el GeoJSON del nodo se ve con
  cualquier fuente; `geo.CfdPressureLoads` declarado en el editor.
- **riverside_estate**: la nave de 20 × 42 × 9 m en el GeoJSON del nodo `cfd_wind` (con `cfdLoadBuildings` =
  Warehouse) y la diapositiva *loads*: un simulador (viento, dirección, factor de ráfaga) envía una caja de láminas de
  la nave al nodo *FEM Runner: the warehouse under OpenFOAM* (viewer, Cpi = +0,2), que la carga y la dibuja; el informe
  da q, el rango de presiones y la fuerza.
- Necesita fem_go_lib **v0.34.0** (fem_runner_cfd escribe las presiones; pipelines lee los casos y carga los modelos).
- **Sin hacer**: las cubiertas inclinadas (la huella se extruye: cubierta plana), los edificios de la escena glb (sus
  superficies no tienen nombre; se cargan los del GeoJSON) y el resultado de `femgo` con un resumen de los Cp.

## 14. M7b: los ensayos del AIJ y la rugosidad del suelo del sitio (2026-12-24)

Para saber cuánto se acerca el cálculo a la realidad, fem_go_lib compara sus casos con ensayos de túnel de viento
del Instituto de Arquitectura de Japón (AIJ), publicados en Zenodo con licencia CC BY 4.0
(`cfd/testdata/aij/README.md` con la atribución y los DOI). Las maquetas a escala 1:100 se reproducen a escala real
con el perfil de llegada ajustado a las medidas (ley logarítmica), y se compara punto a punto con las métricas de la
VDI 3783: acierto (|P − O| ≤ 0,25 |O| o ≤ 0,05), FAC2 (entre la mitad y el doble) y la correlación r.

- **La prueba**: `cfd/aij_test.go`, con docker y bajo el límite de RAM, un caso a la vez:
  `CFD_DOCKER=1 CFD_AIJ=H,C CFD_MEMORY=3g CFD_WORK=<carpeta> go test ./cfd -run AIJ -timeout 8h`.
  `CFD_AIJ_C=1D:0,2D:45` limita los casos C; `CFD_AIJ_Z0` cambia la rugosidad del suelo (0,01 m por defecto).
- **La rugosidad del suelo del sitio** (`cases.groundRoughness`, nuevo): z0 de la función de pared del suelo
  **entre los edificios dibujados**. La entrada mantiene `roughness`, la del terreno de alrededor que forma el perfil
  que llega. Los edificios dibujados ya son la rugosidad del sitio: el suelo entre ellos es más liso (calles y
  patios, 0,01 a 0,05 m), como el suelo del túnel. Con el suelo tan rugoso como el de alrededor la velocidad a la
  altura de los peatones salía la mitad de la medida. 0 (por defecto) toma `roughness`: los casos ya calculados no
  cambian. El nodo FEM Runner lo expone como *Roughness z0 between the buildings* (`cfdGroundRoughness`, y
  `payload.cfd.groundRoughness`).
- **Caso H** (edificio aislado 1:1:2, 10 × 10 × 20 m; velocidad y k a z/H = 1/16, 1/4 y 1/2; 380 000 celdas de
  0,5 m en el edificio): con el suelo liso (0,01 m) la velocidad tiene acierto 0,67, FAC2 0,84 y r 0,90 (con el suelo
  rugoso: 0,48, 0,84, 0,90); la media sale un 15–20 % baja. La turbulencia k sale la mitad de la medida (limitación
  conocida de k-ω SST estacionario): se muestra pero no se exige. simpleFoam no baja del umbral de convergencia (la
  estela oscila), pero el campo no cambia desde la iteración 600. Umbral de la prueba: acierto ≥ 0,6 y FAC2 ≥ 0,8.
- **Caso C** (3 × 3 cubos de 20 m, el central de 0, 1 o 2 D; viento a 0°, 22,5° y 45°; la velocidad a 2 m; celdas de
  1 m): el ángulo del ensayo gira hacia −y (dirección meteorológica 270 + WD). A 22,5° y 45° el acierto es 0,45–0,78 y
  r 0,63–0,84; a 0° r es 0,72–0,79 pero el acierto 0,28–0,42, y con el cubo central de 2 D la velocidad media sale
  0,28 frente a 0,48. Los nueve casos juntos: acierto 0,31, FAC2 0,72, r 0,22.
- **Caso C a 0° con celdas de 0,5 m** (2026-12-25, `CFD_AIJ_C=0D:0,1D:0,2D:0 CFD_AIJ_CELL=0.5 CFD_AIJ_CELLS=4000000
  CFD_MEMORY=10g`, 8,9 h en total):

  | Caso a 0° | Celdas | Tiempo | Acierto | FAC2 | r | Media (medida) |
  |---|---|---|---|---|---|---|
  | 0 D, celdas de 1 m | 0,44 M | 29 min | 0,32 | 0,80 | 0,72 | 0,42 (0,44) |
  | 0 D, celdas de 0,5 m | 1,21 M | 1 h 37 min | 0,29 | 0,82 | 0,75 | 0,45 (0,44) |
  | 1 D, celdas de 1 m | 0,44 M | 30 min | 0,39 | 0,84 | 0,79 | 0,41 (0,44) |
  | 1 D, celdas de 0,5 m | 1,23 M | 1 h 48 min | 0,33 | 0,87 | 0,83 | 0,48 (0,44) |
  | 2 D, celdas de 1 m | 0,65 M | 50 min | 0,28 | 0,61 | 0,72 | 0,28 (0,48) |
  | 2 D, celdas de 0,5 m | 3,27 M | 5 h 29 min | 0,44 | 0,70 | 0,67 | 0,34 (0,48) |

  La malla solo explicaba parte del error del cubo de 2 D (calles más anchas): con 0,5 m su acierto sube de 0,28 a
  0,44 y la media de 0,28 a 0,34, pero sigue baja; en 0 D y 1 D apenas cambia. Ninguno converge en 2000 iteraciones
  (residuo 1e-2 a 2e-2). Las celdas de 0,5 m cuestan de 3 a 7 veces más: el caso C sigue con 1 m por defecto.
- **Lo que dicen los resultados** (2026-12-25): la VDI 3783-9 pide un acierto de al menos 0,66 para validar un modelo
  de flujo urbano. El caso H lo cumple justo (0,67); **el caso C no** (0,31 con celdas de 1 m; 0,35 los tres a 0° con
  0,5 m). En un grupo de edificios el cálculo acierta el patrón (r ≈ 0,7) y el orden de magnitud (FAC2 0,72–0,80),
  pero no el valor: las velocidades entre edificios son **orientativas**. El error tiene un sentido: en las calles en
  la dirección del viento la velocidad sale por debajo de la medida (hasta un tercio en el caso de 2 D), así que el
  confort de los peatones allí sale mejor de lo que es, que es el sentido peligroso. El README y la ayuda del nodo
  FEM Runner lo avisan.
- **Umbrales de la prueba = control de regresión, no validación**: el caso H pide acierto ≥ 0,6 y FAC2 ≥ 0,8; el
  caso C, acierto ≥ 0,3 y FAC2 ≥ 0,7 (antes 0,4 y 0,8, puestos sin resultados), sobre todos los puntos de los casos
  calculados, justo por debajo de lo que da hoy (los nueve casos con 1 m: 0,31 y 0,72; los tres a 0° con 0,5 m:
  0,35 y 0,80). Sirven para que un cambio que empeore el cálculo haga fallar la prueba, no para decir que el cálculo
  es bueno.
- **Paso 1, la convergencia** (2026-12-26): diez cálculos del caso C a 0° con celdas de 1 m, de 3000 a 6000
  iteraciones, promediando la segunda mitad. Acierto con el módulo de la velocidad media (como `aij_test.go`) y con la
  velocidad escalar estimada:

  | Variante | 2 D | 0 D | 1 D |
  |---|---|---|---|
  | Base | 0,26 / 0,47 | 0,32 / 0,42 | 0,39 / 0,49 |
  | Resolución más estricta y más relajación | 0,29 / 0,37 | 0,36 / 0,53 | 0,44 / 0,48 |
  | k y ω en segundo orden | 0,40 / 0,53 | 0,37 / 0,60 | 0,42 / 0,46 |
  | U en primer orden | 0,48 / 0,67 | — | — |

  - **No es falta de iteraciones**: la solución oscila (el residuo de p no baja de 1e-3 a 1e-2), pero su media deja de
    cambiar. Una iteración suelta sí cambia: el acierto del caso 2 D base va de 0,29 a 0,46 según cuál se tome. Hay
    que promediar, y la prueba toma solo la última.
  - **La velocidad comparada no es la medida**: el túnel mide la velocidad escalar (la media de |u|, con la
    turbulencia) y la prueba usa el módulo de la velocidad media, siempre menor. La escalar se estima con la k del
    modelo y la de la oscilación, suponiéndolas gaussianas e isótropas, con 7 a 13 muestras (unas ±0,05 de acierto).
    Con ella 0 D y 1 D quedan sin sesgo (media 0,45–0,46 frente a 0,44) y FAC2 de 0,97 a 1,00; en 2 D sigue baja
    (0,33–0,38 frente a 0,48).
  - **Los esquemas influyen**: k y ω en segundo orden mejoran 2 D y 0 D, no 1 D. U en primer orden acierta más en
    2 D, pero por una difusión artificial que puede compensar otro error: no se toma como solución.
  - **Entra poca turbulencia**: k en la entrada es 0,018 U_D²; la del túnel, 0,024 contando solo la componente medida
    y 0,048 con k = u_rms². Se prueba en el paso 2.
- **Paso 2, el modelo de turbulencia y la turbulencia de entrada** (2026-12-27): 4000 iteraciones con celdas de 1 m,
  la turbulencia en segundo orden y la velocidad escalar (acierto / FAC2 / r / media). *Entrada del túnel*: k 2,6 veces
  mayor (0,048 U_D²). La primera fila es del paso 1, estimada con 9 muestras.

  | Modelo y entrada | 0 D (medida 0,44) | 1 D (0,44) | 2 D (0,48) | Acierto medio |
  |---|---|---|---|---|
  | SST, la actual | 0,60 / 1,00 / 0,85 / 0,46 | 0,46 / 0,97 / 0,85 / 0,45 | 0,53 / 0,81 / 0,80 / 0,37 | 0,53 |
  | SST, la del túnel | 0,47 / 0,97 / 0,77 / 0,45 | 0,50 / 0,94 / 0,82 / 0,41 | 0,61 / 0,90 / 0,88 / 0,39 | 0,53 |
  | RNG, la del túnel | 0,62 / 0,95 / 0,76 / 0,38 | 0,53 / 0,86 / 0,73 / 0,35 | 0,67 / 0,94 / 0,88 / 0,39 | 0,61 |
  | Realizable, la actual | — | — | 0,46 / 0,90 / 0,89 / 0,36 | — |
  | Realizable, la del túnel | — | — | 0,62 / 0,94 / 0,88 / 0,39 | — |

  - **Con el SST, la turbulencia de entrada del túnel no mejora el conjunto**: gana en 2 D lo que pierde en 0 D.
  - **El RNG acierta más que el SST en los tres casos** y en 0 D y 1 D converge mejor (residuo de 2e-4), pero no llega
    a 0,66 en el conjunto, su correlación en 0 D y 1 D es menor que la del SST con la entrada actual y deja las
    velocidades un 13–20 % bajas: el sentido peligroso para el confort. **No se cambia el modelo de la plataforma.**
  - **El perfil de entrada es lento cerca del suelo**: a 2 m da 0,59 U_D y el túnel 0,67; con z0 = 0,02 m daría 0,67
    (a 5 m, 0,80, como el túnel). Podía explicar parte de esas velocidades bajas: se prueba a continuación.
- **Paso 2, el perfil de entrada del túnel** (2026-12-28): z0 = 0,02 m en la entrada en lugar de 0,08, con la misma k
  (0,048 U_D²); lo demás, igual que arriba (acierto / FAC2 / r / media).

  | Modelo | 0 D (medida 0,44) | 1 D (0,44) | 2 D (0,48) | Acierto medio (con z0 0,08) |
  |---|---|---|---|---|
  | RNG | 0,62 / 0,94 / 0,76 / 0,39 | 0,53 / 0,88 / 0,74 / 0,36 | 0,69 / 0,95 / 0,89 / 0,40 | 0,61 (0,61) |
  | SST | 0,43 / 0,98 / 0,76 / 0,46 | 0,38 / 0,92 / 0,80 / 0,42 | 0,54 / 0,91 / 0,87 / 0,39 | 0,45 (0,53) |

  **No era la causa**: el RNG no cambia (la media sube 0,01) y el SST empeora. La velocidad entre los edificios depende
  poco del viento de entrada cerca del suelo. Ningún modelo estacionario probado llega a 0,66 en el conjunto: se pasa a
  un cálculo no estacionario.
- **Paso 3, un cálculo transitorio (LES)** (2026-12-28): pimpleFoam con el modelo WALE, celdas de 1 m entre los edificios
  y de 2 m desde la entrada, 3600 s con pasos de 0,4 s (se descartan los primeros 600 s). Entra el viento medido en el
  túnel (velocidad y turbulencia a 16 alturas) con turbulencia sintética; la turbulencia lateral y vertical y el
  tamaño de los remolinos no están medidos: son supuestos. Entre 0,66 y 0,83 millones de celdas y unas 1–1,2 h por caso con
  8 núcleos. Acierto / FAC2 / r / media, con las dos velocidades:

  | Caso a 0° | Módulo de la velocidad media (como la prueba) | Velocidad escalar (la media de \|u\|) |
  |---|---|---|
  | 0 D (medida 0,44) | 0,78 / 0,90 / 0,92 / 0,40 | 0,62 / 0,99 / 0,95 / 0,53 |
  | 1 D (0,44) | 0,74 / 0,89 / 0,87 / 0,39 | 0,46 / 1,00 / 0,94 / 0,55 |
  | 2 D (0,48) | 0,75 / 0,93 / 0,89 / 0,42 | 0,52 / 1,00 / 0,94 / 0,59 |
  | 1 D con 0,5 m junto al suelo | 0,70 / 0,95 / 0,86 / 0,44 | 0,22 / 1,00 / 0,92 / 0,58 |

  - **Acierta mucho mejor el reparto del viento** que cualquier cálculo estacionario: r 0,92–0,95 con la velocidad
    escalar (antes 0,72–0,89) y casi todos los puntos dentro del doble y la mitad.
  - **Con el módulo de la velocidad media pasa de 0,66 en los tres casos**; el cálculo actual da ahí de 0,26 a 0,39.
  - **Con la velocidad escalar, que es la que los datos dicen medir, no llega**: sale un 21–25 % alta, casi un desfase
    fijo de +0,1 U_D, y con celdas más finas junto al suelo el exceso sube al 33 %. No es, por tanto, un error de malla.
    La medida queda entre las dos velocidades en 251 de los 360 puntos.
  - **Causas posibles, sin comprobar**: la rugosidad del suelo entre los cubos (0,01 m, elegida por nosotros), la
    turbulencia lateral y vertical supuesta, y cómo responde el sensor del túnel a las rachas.
  - **Conclusión**: es el mejor cálculo que tenemos y el que menos subestima el viento, pero **no está validado** mientras
    no se explique ese exceso. Tampoco es independiente de la malla: la media en 1 D sube de 0,39 a 0,44 con la fina.
- **La opción en fem_go_lib** (2026-12-28): `cases.method: "les"` (`cfd/les.go`), sin ella todo sigue igual y los casos
  ya calculados valen. Entrada con el perfil de `roughness` y la turbulencia típica de una capa límite neutra; el viento
  que devuelve es la velocidad media, y su k, la de las rachas calculadas. Las direcciones van una a una, con todos los
  procesos en cada una. No admite terreno ni presiones. **No está en la plataforma**: ni el nodo FEM Runner ni el
  fem_runner la ofrecen, y mpirun se probó en la imagen `fem_runner_cfd` el 2026-12-30 (§18). Con 12 direcciones y un grupo como el del
  ensayo serían unas 8–10 h de 8 núcleos.
  **Comprobada con el caso 1 D a 0°** (`CFD_AIJ=C CFD_AIJ_C=1D:0 CFD_AIJ_METHOD=les CFD_CPUS=8 CFD_MEMORY=8g`; 0,53 M de
  celdas, 42 min con 8 núcleos): acierto 0,69, FAC2 0,88, r 0,86, media 0,37 (medida 0,44), con el módulo de la
  velocidad media. Algo por debajo del 0,74 del estudio, que entraba con el viento medido.
- **El LES en el caso H, con vientos oblicuos y con otros supuestos** (noche del 2026-12-28, `~/aij_convergencia/queue5.sh`
  y `post5.py`). El caso H y los oblicuos, con la opción de fem_go_lib; los otros dos, con el montaje del paso 3.
  Acierto / FAC2 / r / media (medida):

  | Caso | Módulo de la velocidad media | Velocidad escalar (la media de \|u\|) |
  |---|---|---|
  | H, edificio aislado (0,95 M de celdas, 3 h 17 min) | 0,86 / 0,97 / 0,98 / 0,58 (0,58) | — |
  | 1 D a 45° (61 min) | 0,74 / 0,91 / 0,93 / 0,49 (0,54) | 0,82 / 1,00 / 0,97 / 0,62 (0,54) |
  | 1 D a 22,5° (55 min) | 0,65 / 0,87 / 0,85 / 0,39 (0,47) | 0,71 / 0,99 / 0,93 / 0,54 (0,47) |
  | 1 D a 0°, el del paso 3 | 0,74 / 0,89 / 0,87 / 0,39 (0,44) | 0,46 / 1,00 / 0,94 / 0,55 (0,44) |
  | 1 D a 0°, suelo con z0 0,05 m en vez de 0,01 | 0,79 / 0,88 / 0,85 / 0,40 (0,44) | 0,49 / 1,00 / 0,92 / 0,53 (0,44) |
  | 1 D a 0°, v y w de entrada mayores (1,0 y 0,7 de u) | 0,72 / 0,90 / 0,86 / 0,40 (0,44) | 0,42 / 1,00 / 0,93 / 0,56 (0,44) |

  - **En el caso H la velocidad media acierta y sin sesgo**: 0,86 frente al 0,67 del cálculo estacionario. Allí el túnel midió
    las componentes de la velocidad media, así que no hay duda de qué se compara.
  - **La turbulencia del caso H sale alta** (k un 40–50 % mayor que la medida) porque entra alta: con la rugosidad de ese
    ensayo (z0 1,07 m) la opción pone u_rms 0,34 U_H, y el túnel tiene 0,21. No es un error para un terreno real: 2,5 veces la
    velocidad de fricción es lo que tiene una capa límite neutra sobre esa rugosidad, y se deja por defecto. Es el flujo
    de ese túnel el que trae menos turbulencia de la que correspondería a su z0. Repetido con la suya, más abajo.
  - **Con vientos oblicuos el acierto queda en el umbral o por encima** (0,65 a 0,82) con las dos velocidades. La escalar
    de estos dos casos no se muestreó: se estima con la media y las tensiones de Reynolds, suponiendo rachas gaussianas.
  - **El exceso de la velocidad escalar no viene del suelo ni de la turbulencia lateral supuesta**: cambia 0,01, menos que
    la variación entre medias parciales (0,01–0,02). Con vientos oblicuos es del 15 %; a 0°, del 19–25 %.
    Queda sin explicar. Puede ser la respuesta del sensor del túnel a las rachas o un exceso de rachas entre los cubos;
    con estos datos, que solo dan la velocidad escalar, no se distinguen.
  - **Conclusión**: para la velocidad **media**, el LES cumple el 0,66 de la VDI 3783-9 en el caso H y en el grupo de cubos
    a 0° (los tres casos) y 45°, y lo roza a 22,5° (0,65), si en el caso C la medida se toma como módulo de la velocidad
    media, que no es lo que los datos dicen medir. Las **rachas** no están validadas. Sin probar: 0 D y 2 D oblicuos.
- **El caso H con la turbulencia del túnel en la entrada** (noche del 2026-12-29, `~/aij_convergencia/queue6.sh` y
  `post6.py`; 0,95 M de celdas, 3 h 14 min con 8 núcleos). `cases.inletTurbulence` (fem_go_lib, solo con el LES) da las rms
  de u, v y w en la entrada, divididas por la velocidad a 10 m. La prueba pone las medidas: 0,214, 0,153 y 0,126 U_H.
  Todo lo demás es igual que en la noche anterior:

  | Caso H | Turbulencia por defecto | La del túnel | Medida |
  |---|---|---|---|
  | Velocidad media: acierto / FAC2 / r | 0,86 / 0,97 / 0,98 | 0,88 / 0,97 / 0,97 | — |
  | Velocidad media / U_H | 0,58 | 0,55 | 0,58 |
  | k: acierto a z/H 1/16, 1/4 y 1/2 | 0,13 / 0,24 / 0,26 | 0,42 / 0,65 / 0,72 | — |
  | k: FAC2 a las tres alturas | 0,89 / 0,73 / 0,72 | 1,00 / 1,00 / 1,00 | — |
  | k media, calculada entre medida | 1,52 | 1,19 | 1 |
  | rms de u, v, w / U_H | 0,316 / 0,257 / 0,196 | 0,280 / 0,230 / 0,171 | 0,261 / 0,205 / 0,155 |

  - **La mayor parte del exceso de turbulencia venía de la entrada**: el de k baja del 52 % al 19 %, y el de las rms, al 7–12 %.
    Delante del edificio queda un 11 %; a los lados y en la estela, un 18–22 %.
  - **La velocidad media acierta igual, pero pierde el ajuste sin sesgo**: sale un 5 % baja, sobre todo a los lados del
    edificio (0,73 frente a 0,78). Que antes la media coincidiera se debía en parte a la turbulencia de más.
  - **La zona de aire que retrocede tras el edificio sale corta** en los dos cálculos: junto al suelo acaba a unos 11 m
    de la fachada, y en el túnel a unos 13,5 m. Más cerca del edificio el retroceso también es algo más débil que el medido.
  - **Conclusión**: con la turbulencia de entrada conocida, la k del LES se acerca a la medida (pasa de 0,66 a media altura, se queda
    en 0,65 a un cuarto y no llega junto al suelo, 0,42, donde está el peatón). Las rachas a esa altura siguen **sin validar**;
    en este ensayo salen altas, o sea, del lado de la seguridad.
- **Pendiente: mejorar el cálculo del caso C** (cálculos largos, de noche, uno a la vez), por este orden:
  1. Hecho (arriba). Falta llevar a la prueba la velocidad escalar y el promedio de las iteraciones.
  2. Hecho (arriba): ninguno mejora los tres casos.
  3. Hecho (arriba), también con vientos oblicuos y el caso H. El exceso de k del caso H venía en su mayor parte de la
     entrada. Falta explicar el exceso de la velocidad escalar en el caso C.
  Objetivo: el acierto de la VDI 3783-9 (0,66), sin garantía de llegar.

- **Sin validar**: los Cp (los ensayos miden velocidades, no presiones; solo se han contrastado con los valores típicos
  del cubo) y el confort.

## 15. M7b: el relieve y las escenas geolocalizadas (2026-12-24)

Decisiones del 2026-12-24: el relieve de un conjunto geo de elevación combinado con sólidos de escenas glb
geolocalizadas; cada objeto se apoya en el terreno bajo él, o la escena va a una cota dada; una **lista** de escenas,
cada una con su lon, lat y rumbo (una nave proyectada en un sitio y unos depósitos en otro).

- **fem_go_lib** (`cfd/terrain.go`):
  - `cases.terrain = {x0, y0, dx, nx, ny, z}`: la elevación en celdas cuadradas, en los metros de los edificios.
    Fuera de sus celdas, la del borde más cercano. `buildings[k].base`: la cota de la base de un edificio (solo con
    terreno). Con terreno, la z de las superficies es una cota, como la del terreno.
  - En cada caso: el **datum** es la media del terreno en el borde de la rejilla (el mismo para todas las
    direcciones). El suelo es el terreno dentro del núcleo (la rejilla y los edificios con un margen de H) y baja suave
    (smoothstep) hasta el datum en una banda de max(2 H, 6 × relieve), con una franja llana de 2 H en los bordes del
    dominio: la entrada, los lados y la salida quedan llanos y el perfil de la capa límite vale allí.
  - snappyHexMesh corta la malla de fondo con `terrain.stl` (el parche `terrain`, pared rugosa como `ground`) y refina
    por distancia a `gridGround.stl` (el terreno bajo la rejilla) hasta la capa de las alturas. El fondo empieza una
    celda bajo el punto más bajo; el parche `ground` del blockMesh queda vacío.
  - Las alturas de los resultados son sobre el suelo de cada celda; las presiones, desde la base de su edificio.
  - Sin terreno los casos no cambian (ni sus ficheros ni su hash).
  - Comprobado en docker (`TestOpenFOAMTerrain`): una colina de 25 m con un cubo, 77 000 celdas, converge en 98
    iteraciones; a 10 m sobre el suelo el viento pasa de 8,95 m/s a la entrada a 14,97 en la cima (×1,67).
- **pipelines** (`nodes/femRunnerCfdTerrain.go`):
  - `cfdTerrainSet` (vacío: llano) y `cfdTerrainVariable` (`elevation`): el conjunto geo de la diapositiva del nodo,
    remuestreado a la zona UTM del trabajo sobre el área más max(150 m, 15 × el más alto), con las celdas del conjunto
    (250 000 como mucho); los huecos se rellenan con los vecinos.
  - `cfdScenes`: `[{slide, lon, lat, bearing?, z?}]`, 20 como mucho. Con la fuente `scene` son los edificios (vacía:
    la escena única de `cfdSceneSlide`…, como antes); con `osm` o `geojson` se **añaden**, y quitan los edificios de
    OSM cuyo centro cubren. `payload.cfd.buildings` sigue sustituyendo los edificios (y las escenas con la fuente
    `scene`).
  - En altura: los edificios de OSM y GeoJSON, su base en el terreno más bajo bajo su huella. Los objetos de una
    escena con `z`: a esa cota del origen; sin `z`: cada objeto sobre el terreno más bajo bajo él, tan alto sobre él
    como sobre el suelo de su escena.
  - Los objetos con `cfd = ground` en sus extras son suelo: se colocan a la cota de su origen (`z`, o la del terreno
    allí) y se tienden sobre el terreno (cada celda bajo uno toma su punto más alto); sin conjunto, sobre un llano a 0.
- **frontend**: los campos *Scenes* (JSON, en cualquier fuente), *Terrain* y *Variable of the terrain*; sus
  comprobaciones y su ayuda (*Terrain and scenes*).
- Necesita una versión nueva de fem_go_lib en fem_runner_cfd: las imágenes actuales ignoran `terrain` y `base` (el
  suelo sale llano).
- **Sin hacer**: las cubiertas inclinadas, las cargas sobre los objetos de las escenas, y escenas como ficheros glb
  sueltos (ahora son las escenas de diapositivas del gemelo).

## 16. M7b: las cubiertas inclinadas y curvas, y las presiones en los objetos de las escenas (2026-12-24)

- **fem_go_lib** (`cfd/roof.go`): `buildings[k].roof = {shape, height, direction?, across?}`; la altura de la
  cubierta es parte de la del edificio (los muros miden `height − roof.height`). Formas de OSM:
  - `skillion`: un plano que baja hacia `direction` (grados desde el norte de los metros);
  - `gabled`, `gambrel` (dos pendientes) y `round` (bóveda de cañón): la cumbrera a lo largo del lado largo de la
    caja mínima de la huella (`across`: a través), los hastiales en los muros cortos;
  - `hipped` y `mansard` (dos pendientes): la altura crece con la distancia a los muros (el esqueleto recto de una
    huella convexa);
  - `pyramidal` y `dome`: de los muros a un vértice sobre el centroide, plano o redondo.
  - Malla: los triángulos de la huella cortados en n² piezas (n par, unas 2 celdas de largo, 32 como mucho), cada
    punto subido a los aleros más la cubierta; los muros en las mismas n piezas hasta la cubierta (hastiales). Un
    edificio de cubierta plana deja sus ficheros como estaban.
  - Presiones: los puntos de la cubierta siguen su pendiente, con su normal y su área sobre ella; los de los muros,
    hasta la cubierta sobre cada columna. Las cargas (`PressureLoads`) ya casan por cercanía y normal: siguen la
    pendiente sin más.
- **Superficies de las escenas**: `pressures.buildings` puede nombrar superficies (objetos de una escena glb, curvos
  o no; las del mismo nombre van juntas). Cada triángulo se corta en piezas de unos `spacing` y cada pieza da un punto
  con la normal del triángulo hacia fuera (se dan la vuelta si encierran un volumen negativo); Z desde el punto más
  bajo del objeto (su base para colocar los modelos FEM).
- **pipelines** (`nodes/femRunnerCfdRoof.go`): las etiquetas de OSM y las propiedades del GeoJSON `roof:shape` (con
  sus parientes: half-hipped → hipped, saltbox → gabled, onion → dome, cone → pyramidal), `roof:height` (o
  `roof:levels` × 3 m, o `roof:angle`; 30° por defecto, media circunferencia en `dome` y `round`),
  `roof:direction` (grados o rumbos N, NE…, corregido a la cuadrícula UTM) y `roof:orientation = across`. `height`
  es la altura total; sin ella, la cubierta va sobre los muros de `building:levels` o 9 m. `cfdLoadBuildings` admite
  nombres de objetos de las escenas.
- **frontend**: las ayudas *Roofs* y de *Buildings of the pressures* y del GeoJSON.
- Comprobado en docker (`TestOpenFOAMRoofs`, viento del sur, celdas de 0,75 m, unas 125 000 por caso): una nave de
  20 × 10 m con cubierta a dos aguas de 45° (10 m de alto) y un depósito cilíndrico de 6 m de radio y 10 m de alto.
  Cp medio: faldón a barlovento +0,31, a sotavento −0,57; depósito de frente +0,49, en los costados −0,69.

## 17. M7b: las cargas sobre los edificios de las escenas glb (2026-12-24)

- **El modelo en las coordenadas de una escena**: el ajuste *Scene of the model* (`cfdLoadScene`) del nodo FEM Runner
  viewer o solve, u `origin.scene` en `geo.CfdPressureLoads`, dice la diapositiva cuya escena es el modelo (como lo da
  `fem.FromScene`). El origen es el de esa escena en el nodo `cfd_wind` (su lon, lat y rumbo en `cfdScenes`). Los
  puntos de cada objeto, guardados desde su base (su punto más bajo), se suben a la z más baja de ese objeto en la
  escena (`Geo.inScene`): el modelo encuentra cada objeto a su altura, también si la escena se apoyó en el terreno.
- **`scene:<diapositiva>`** en *Buildings of the pressures* nombra todos los objetos de esa escena.
- **Láminas con aire por las dos caras** (fem_go_lib `PressureLoads`): una marquesina, un muro fino abierto. La carga
  es `q · (Cp de su cara trasera − Cp de la delantera)` a lo largo de su normal; una cara sin puntos toma Cpi. Con una
  sola cara, como antes.
- Comprobado en docker (`TestOpenFOAMCanopy`): una marquesina de 12 × 8 m a 5 m, celdas de 0,25 m: Cp en las dos
  caras (450 puntos cada una) y las 192 láminas de una placa en su sitio cargadas.
- **Límite**: snappyHexMesh necesita celdas de la mitad del grueso de un objeto o menos para verlo; un muro de 0,2 m
  con celdas de 1 m se pierde o sale mal. Para chapas sin grueso harían falta *baffles* (sin hacer).
- **Depósitos de Blender** (fem_go_lib, sin publicar): `fem.FromScene` tomaba un cuerpo cerrado dibujado por su piel (un
  cilindro con fondo y tapa, como lo da Blender y como lo necesita OpenFOAM) como bloque rígido. El rol `surface`
  (`roles` o `fem_role` en los extras) lo toma como lámina sobre su piel, con sus partes top, bottom y sides. Al mallarlo
  quedaban triángulos con los tres puntos alineados en el borde de la tapa y del fondo; `dropSlivers` los quita.
- **Ejemplo**: riverside_estate tiene la escena `yard` (dos depósitos de hormigón y una marquesina de acero sobre cuatro
  pilares) junto a la nave, sobre el relieve del IGN, con la nave a dos aguas, y la diapositiva **yard**, que carga la
  estructura de `fem.FromScene` con *Scene of the model*. Los pilares quedan fuera del viento (`cfd = ignore`) porque
  sus 0,3 m no caben en celdas de 1 m; la marquesina se dibuja con 1,5 m de canto para que OpenFOAM vea sus dos caras
  (comprobado en docker con celdas de 1 m: 128 puntos en cada cara, ninguno sin valor).

## 18. Una sola imagen y un solo servicio (2026-12-30, sin probar en una plataforma)

`fem_runner_cfd` desaparece: `fem_runner` calcula también los trabajos `cfd_wind`. Dos imágenes y dos servicios eran más
que mantener y publicar que lo que ahorraban: `fem_runner` tiene sus réplicas dedicadas, y descargar la imagen se hace
una vez. La librería que usa pipelines no cambia.

- **Imagen**: la de `fem_runner` parte de `opencfd/openfoam-run:2606` en vez de Debian. 845 MB (antes 150 y 830). El
  `femgo` es el de siempre, con MUMPS y AMGCL dentro; OpenFOAM sigue siendo un proceso aparte (GPL).
- **Réplicas**: toman cualquier trabajo de su pool, compartido o exclusivo. Ya no hay `FEM_RUNNER_KINDS`, `femjobs.cfd.>`
  ni pool `cfd`: los `cfd_wind` de una organización con pool exclusivo van a su pool.
- **Duración**: `maxSecondsCfd` en la configuración, 14 400 s en el pool compartido; en uno exclusivo, la del pool.
- **Reparto** (`femJobTurns.ts`): los `cfd_wind` se cuentan aparte de los demás en los límites de la organización y del
  grupo, para que horas de OpenFOAM no retengan la inundación o la viga del mismo grupo; y un pool con dos réplicas o más
  nunca les da la última. Con una sola réplica, los trabajos cortos esperan a que acabe.
- **Permiso**: `cfd_enabled` del grupo, apagado al crearlo (*Wind around buildings (OpenFOAM)* al crear o editar el grupo).
  Sin él, admin_api rechaza el trabajo con un 403 que dice quién lo activa.
- **CLI**: se quita `osi4iot service fem_cfd`; `osi4iot service fem_runner on --max-seconds-cfd N`. Por defecto la réplica
  sigue teniendo 4 CPU y 8 GB; para el viento conviene `osi4iot service resources fem_runner=8CPU-16384Mb`.
- **mpirun en la imagen** (para el método `les`, §14): funciona con 4 y 8 procesos, como el usuario `femrunner` y con los
  64 MB de `/dev/shm` por defecto, y cancelar no deja procesos. Para ofrecerlo (§19) se han cambiado dos cosas en
  fem_go_lib: `--bind-to none --oversubscribe` (sin ello dos réplicas de una máquina se atan a los mismos núcleos y van a la
  mitad, y falla con más procesos que núcleos físicos) y que `femgo` no cuente la memoria de un caso entero por proceso.

## 19. El método transitorio (LES) en el nodo (2026-12-30, sin probar en una plataforma)

El nodo FEM Runner de tipo `cfd_wind` tiene **Method**: *Steady (RANS)*, el de siempre y por defecto, o *Transient
(LES)*, el de los ensayos del §14. En los mensajes, `payload.cfd.method` (`steady` o `les`) manda sobre el nodo.

- **Turbulencia del viento que llega** (`cfdInletTurbulence`, `payload.cfd.inletTurbulence`): tres números, las rms a lo
  largo del viento, de lado y en vertical, entre la velocidad media a 10 m. Vacía, la de la rugosidad del terreno. Solo
  con `les`.
- **El relieve y las presiones**, desde el 2026-12-31 (abajo).
- **Duración**: 40–60 min por dirección con 8 CPU en los grupos pequeños del AIJ (0,7–0,8 M de celdas) y más de 3 h en
  el caso H (0,95 M). Las direcciones van de una en una, cada una con todas las CPU de la réplica. El registro del trabajo
  dice cada décima parte de los pasos y los minutos que quedan. Las direcciones acabadas se guardan: si se interrumpe,
  solo se repite la que estaba a medias.
- **Límite**: `maxSecondsLes`, 86 400 s en el pool compartido (`osi4iot service fem_runner on --max-seconds-les N`); en uno
  exclusivo, el del pool. admin_api guarda el método en `platform.fem_job.method` y lo manda en el mensaje del trabajo.
- **Memoria**: `femgo` limitaba los procesos por la memoria de un caso entero cada uno; con `les` el caso es uno solo y los
  procesos lo comparten, así que usa todas las CPU.
- **Confort**: se puede pedir, con un aviso en el resultado: toma las rachas, que no están validadas cerca del suelo.
- **Comprobado en la imagen** con un cubo de 26 000–36 000 celdas: dos trabajos a la vez con 6 CPU cada uno, 70 y 92 s. Sin
  probar: mallas grandes en la imagen, arm64 y el recorrido entero en una plataforma.

### 19.1 Presiones, paso de tiempo y direcciones elegidas (2026-12-31, sin probar en una plataforma)

- **Paso de tiempo**: fijo en todo el caso, para un número de Courant máximo de alrededor de 1. El primero es 0,4 celdas entre la
  velocidad a la altura de los edificios; 60 pasos de ensayo dicen su Courant y el paso se corrige (entre 0,4 y 1,25 veces), con los
  mismos tiempos de cálculo. En ocho casos del AIJ, el Courant máximo de los pasos 20 a 60 predice el medio de todo el cálculo
  con un 25 % de error. El resultado de cada dirección lleva `step`, `courant`, `courantPeak` y `averageTime`. No se usa
  `adjustTimeStep`: unas pocas celdas pequeñas frenarían todo el caso.
- **Arranque** (2027-01-01, fem_go_lib v0.60.3, `startLES`): antes del ensayo, 10 pasos de un cuarto del primero, de primer orden
  (Euler y upwind); el viento y el flujo que dejan son los iniciales. El perfil de partida atraviesa los edificios, y en las celdas
  pequeñas pegadas a sus paredes entra aire que no sale: con LUST la diagonal de la ecuación de U podía anularse, y pimpleFoam se
  paraba en su primer paso (SIGFPE, `exit status 136`). Pasó en riverside_estate a 270° con 3,9 M de celdas. El error dice ahora el
  paso en que se paró, y el registro, tras el ensayo, las horas que llevará.
- **Duración en riverside_estate** (una dirección, 8 CPU; estimada con los primeros pasos): con celdas de 1 m, 3,9 M de celdas y
  unas 24 h, el límite del pool; con 1,5 m, 1,5 M de celdas, 13 800 pasos de 1,25–1,6 s y 5 a 6 h. El botón *Transient (LES), this
  wind* pide 1,5 m (`payload.cfd.cellSize`); los casos estacionarios siguen con 1 m.
- **Presiones** (`cfd/lespressure.go`): las de cada punto cada 5 pasos del promedio (o más, para no pasar de 2000 muestras). Quedan
  su media, su rms y su mayor y menor valor; en el archivo del caso van detrás de los puntos (`pressure.peaks`).
- **Entrada de turbulencia nueva**. La de antes, `turbulentDigitalFilterInlet`, hace oscilar el caudal en cada paso, y como el aire es
  incompresible empuja todo el dominio a la vez: rms de 8 en Cp sobre un cubo, cuando debería rondar 0,1 a 0,5. Es lo que
  describen Kim, Castro y Xie (2013). En las velocidades apenas se notaba, por eso no se vio en los ensayos del §14, que solo miraban
  el viento. Ahora es `turbulentDFSEMInlet` (remolinos sin divergencia, caudal constante), con remolinos de 2,5 veces la altura de los
  edificios: los de 0,75 se disipaban antes de llegar. Su escala no es un número sin dimensiones: con `scale` fijo, la varianza salía
  proporcional al tamaño del remolino (de 2,9 a 14 veces la pedida con 6 a 30 m); con 0,72/√L queda un 10–20 % por debajo de la
  pedida con remolinos de 24 a 80 m.
- **Comprobada con el AIJ C, 1 D a 0°** (2026-12-31, `~/aij_convergencia/dfsem_1D0`; la misma malla de 0,53 M de celdas, 46 min con 8
  núcleos compartidos con otras pruebas): acierto 0,73, FAC2 0,88, r 0,83, media 0,38 (medida 0,44). Con la entrada de antes, 0,69 / 0,88 / 0,86 / 0,37:
  equivalentes. El caso H y los vientos oblicuos del §14 son con la de antes y no se han repetido.
- **Evolución de las presiones** (`cfd/evolution.go`): el caso guarda también el Cp de cada punto en cada muestra, detrás de los picos
  (`pressure.frames`, `frameTime`), con 4 M de valores como mucho (16 MB; si hay más, una muestra de cada varias). `windLoad.evolution` =
  `true` o `{seconds: 10, frames: 60, from}` carga el modelo con las presiones de esos instantes; por defecto, alrededor del que da la mayor
  fuerza sobre el modelo, que siempre es uno de ellos. El tiempo es el del caso dividido por la velocidad del viento. No lleva factor de
  ráfaga. Entre dos direcciones calculadas, la media es la mezcla de ambas y las oscilaciones, las de la más próxima: mezclar dos
  cálculos que no ocurren a la vez las reduciría. El nodo convierte el trabajo `viewer` en `parametric`, con el tiempo `t` como variable, y
  el visor lo reproduce; `Load_Pressure` es la de cada instante. Cada instante es un equilibrio estático, sin la inercia de la estructura.
  Los casos calculados antes no la tienen: hay que repetirlos.
- **Comparada con el estacionario en una colina** (2026-12-31; cubo de 15 m sobre una colina de 25 m, celdas de 2,5 m, 85 559, 6 min): viento
  a 10 m antes de la colina 0,93 (0,87 el estacionario) y a 30 m sobre la cima 1,38 (1,33); 100 m detrás, 0,18 (−0,42: su estela es más
  larga). Cp de la fachada expuesta 0,68 (0,66), cubierta −1,10 (−0,68), sotavento −0,86 (−0,53). Las medias del LES se movían aún 0,31
  entre sus dos mitades: es una comprobación de que funciona, no una validación.
- **Referencia de la presión**: la media de 24 puntos en un plano a medio camino entre la entrada y los edificios. Con uno solo junto a
  la entrada, las medias de todas las caras se movían juntas hasta 0,3 de un cálculo a otro. La rms de la referencia va al registro.
- **Los picos** son los del tiempo del promedio: 120 veces la altura del edificio más alto entre la velocidad. Con 20 m y 25 m/s,
  96 s, no los 10 minutos de las normas. **No están validados**: falta un ensayo de túnel con presiones de una nave baja.
- **Cargas**: `windLoad.peak` (y `geo.CfdPressureLoads`) = `pressure` o `suction` toma el mayor de cada cara, sin factor de ráfaga. No
  ocurren a la vez en todas las caras: valen para el cerramiento y sus fijaciones, no para la estructura entera.
- **Solo algunas direcciones** (`cfdOnly`, `payload.cfd.only`), con los dos métodos: no forman parte de la clave de los casos, así que
  las demás se calculan después sin repetir estas. Los vientos del trabajo y los de las cargas tienen que venir de una de ellas o de
  entre dos contiguas. Sin `key`, las cargas toman los casos más nuevos que tengan ese viento.
- **Relieve**: el del §15, con la misma malla. La altura de los edificios (el tamaño de los remolinos, el tiempo del promedio, la capa de
  celdas finas, que sigue al suelo) es la que tienen sobre su base, no su cota, y la referencia de la presión va sobre el suelo.
- **Lo que queda**: la evolución de las presiones en el visor (los casos de ahora no guardan la serie) y la validación.

## 20. Las alturas del Catastro y ver la geometría que se calcula (2026-12-30, sin probar en una plataforma)

En `riverside_estate` ninguno de los 157 edificios de OpenStreetMap a 250 m de la nave dice su altura: todos se calculaban a
9 m, sin que nada lo dijera.

- **Alturas del Catastro** (`cfdCatastro`, *Heights of the Catastro*; marcada en los nodos nuevos, apagada en los que ya
  existen; solo con los edificios de OpenStreetMap). El servicio INSPIRE de la Dirección General del Catastro
  (`wfsBU.aspx`, gratuito y sin clave) da las plantas sobre rasante de cada parte de un edificio. Orden: `height`, plantas de
  OSM, Catastro, 9 m. La huella sigue siendo la de OSM; su altura es la media de las partes que tiene debajo, por
  superficie y sin contar las de 0 plantas (patios, piscinas), a 3 m por planta y 8 m para las de una planta de uso
  industrial o agrario. Si cubren menos del 30 % de la huella, no se toma.
- **Cobertura**: España, con Canarias y Baleares; el País Vasco y Navarra tienen catastros propios y el servicio contesta que
  no hay registros. Fuera de España no se pregunta.
- **Teselas** de 200 m sobre el círculo que alcanza el cálculo, 49 como mucho (las más cercanas), 4 peticiones a la vez y 3
  intentos: 1 km de Madrid no contesta en 50 s. En Riverside, 9 teselas en 18 s y altura para 144 de 156 edificios.
- **Se guardan 30 días** en el KV del gemelo, porque las alturas forman parte de la clave de los casos. Si el servicio no
  contesta sirve la copia vieja, con un aviso; sin copia **no se manda el trabajo**: serían horas con alturas equivocadas.
- **Aviso** de cuántos edificios van a 9 m, y `payload.buildings` = {total, height, levels, catastro, added, assumed} en la salida 0.
- **La geometría** (`cfdModelSlide`, *Slide of the calculation model*): el modelo 3D de esa diapositiva se sustituye por lo que
  recibe `snappyHexMesh`, un objeto por edificio con su nombre y su altura y el color de dónde sale (azul en metros, verde
  azulado plantas de OSM, verde Catastro, amarillo edificio que solo está en el Catastro, naranja supuesta, violeta escenas), más el terreno.
  Cada origen es una colección del visor, y lo analizado (los edificios y objetos cuyas presiones se guardan) va en rojo, en la
  colección *Analysed* y con `ANALYSED` en el nombre. Lo da
  `cfd.Cases.Shapes` (fem_go_lib v0.41.0), con el mismo código que escribe `buildings.stl`; un test compara los triángulos.
  `payload.cfd.draw = true` lo deja sin calcular. No es la malla ajustada: lo menor que una celda se pierde después.
- **El dominio** (`cfd.Cases.Domain`, fem_go_lib v0.43.0): en la colección *Domain of the calculation* va la caja de aire
  que hace `blockMesh`, con la entrada en azul, la salida en naranja, los lados y el techo (deslizamiento) en gris, sus aristas y el
  terreno hasta sus bordes. Cada dirección tiene la suya, girada con el viento: se dibuja la más próxima al viento más
  fuerte del mensaje (con `draw`, la de `payload.cfd.times`; sin ellos, el norte). Un test la compara con la del caso. En Riverside,
  832 × 608 × 154 m con viento del oeste. Las caras llevan `extras.backdrop`: no dan sombra, los
  clics las atraviesan hacia los edificios y la opacidad de su colección atenúa también su malla. Sus medidas, en `payload.buildings.domain`.
- **La malla en el visor**: todas las colecciones (sensores, activos y genéricos, no solo los objetos FEM) tienen el botón de
  la malla, que dibuja los triángulos del modelo 3D (`Objects/meshLines.ts`). En esta diapositiva son los de la geometría,
  salvo en las caras del dominio: ahí son las celdas de partida de `blockMesh` (8 m en Riverside), como cuadrados
  (`extras.quads`), antes de que `snappyHexMesh` las divida cerca del suelo y de los edificios.
- **Edificios que OSM no tiene**: en Riverside faltaba el 22 % de la superficie construida a menos de 240 m, con un edificio
  de 5 plantas y 1 400 m² a 118 m de la nave. Las partes del Catastro con alguna planta que OSM cubre en menos de la mitad se
  añaden como edificios con su huella y su altura (55 en Riverside), sin las de menos de 10 m². Los patios interiores se
  rellenan, como en los de OSM (el 2,6 % de la superficie). Se vuelven a comparar con OSM en cada trabajo, por si alguien los
  ha dibujado después.
- **Ejemplo**: `riverside_estate` tiene la diapositiva *The geometry of the calculation*. Con 8 casos a la vez en un
  i7-12700K, las direcciones de 670 000 celdas tardan unos 42 min y las de 1 M unos 64: unas dos horas en total.

## 21. Ver la malla de OpenFOAM (2026-12-30)

Los triángulos de la geometría (§20) son la forma de las superficies, no celdas. `payload.cfd.mesh = true` dibuja las de
verdad en la misma diapositiva (`cfdModelSlide`):

- **Un trabajo que solo malla.** El nodo manda un `cfd_wind` con `cfd.mesh = {direction}` (la dirección calculada más próxima al
  viento más fuerte del mensaje) y sin diapositiva. `femgo` hace el caso de esa dirección con los mismos ficheros y las mismas
  herramientas que su cálculo (`cfd.MakeMesh`: `blockMesh`, `surfaceFeatureExtract`, `snappyHexMesh`, `checkMesh`) y no llama a
  `simpleFoam`. `TestOpenFOAMMesh` compara cara a cara la malla dibujada con la que deja un cálculo: es la misma.
- **Qué se dibuja**: las caras de las celdas (cuadriláteros y, donde cambia el tamaño, polígonos de más lados) sobre cada
  edificio, el terreno y la caja. `mesh.bin` trae además una
  sección vertical según el viento (`cfd.MeshSection`), que el nodo no dibuja desde el 2026-12-30: en medio de la caja parecía una pared.
  Cada cara del parche `buildings` se asigna al edificio más cercano; colecciones y colores, los de la geometría.
- **Edificios perdidos**: los que se quedan sin ninguna cara (menores que las celdas), en `payload.result.mesh.lost`; y
  `full` avisa de que se llegó a `maxCells`: `snappyHexMesh` deja de refinar sin decirlo.
- **Formato**: `mesh.bin` (gzip; `cfd.ReadMesh`) en la carpeta del trabajo. El nodo hace el glb: cada cara es un abanico de
  triángulos indexados con `extras.polygons`, del que el visor recupera los polígonos y dibuja solo sus aristas (`meshLines.ts`). La
  malla se ve encendida desde el principio.
- **Mensajes**: los de ese trabajo llevan `payload.mesh = true`; el del final, `drawn` o `drawError`. Con `onNew = cancel` una malla
  no cancela un viento ni al revés. No cuentan el intervalo mínimo ni *Only when the winds change*. Ocupa el turno de un `cfd_wind`: puede
  esperar a que acabe un cálculo.
- **Versiones**: necesita un `fem_runner` con fem_go_lib v0.44.0. Uno anterior no conoce `cfd.mesh`: rechaza el trabajo
  enseguida, porque su `geo` va sin rejilla, en vez de calcular durante horas.
- **Riverside** (viento del oeste, 211 edificios de OSM y el Catastro, con un relieve inventado y sin la escena *Yard* ni la nave a dos aguas):
  2,5 min con una CPU, 691 000 celdas (92 % hexaedros), 170 000 caras dibujadas, `mesh.bin` 3 MB y glb 6,3 MB. Dos construcciones
  se pierden, y la malla **llega a las 600 000 celdas pedidas**: en el centro de las cubiertas grandes quedan celdas de 2 m en vez de 1.

## 22. El máximo de celdas es solo un tope, y los avisos (2026-12-30, sin probar en una plataforma)

La malla la decide `cellSize`; `maxCells` no debe influir en ella. Riverside, con 1 m, necesita 1,58 M de celdas y el ejemplo
la cortaba a 600 000: el 9 % de las cubiertas quedaba con celdas de 2 m y casi todo el aire junto a los edificios, con 4 m o más.

- **Tope**: 10 M por defecto en fem_go_lib, el nodo y sus ajustes, y en el ejemplo. Las celdas lejanas salen de un caso de 3 M como
  mucho (`backgroundCells`): un tope mayor no las cambia; uno menor las hace más grandes, como antes.
- **Memoria**: ya no se reserva por el tope. Empieza una dirección y, con las celdas de su malla, `cfd.CaseMB` (2 kB por celda + 200 MB;
  medido con 1,58 M: 2,9 GB `simpleFoam` y 2,4 GB `snappyHexMesh`) dice cuántas caben a la vez en la memoria del trabajo
  (`Options.MemoryMB`, con un 10 % de margen).
- **Avisos** (suceso `warning` de `femgo job`, `payload.warnings` del nodo mientras calcula, y al final): la malla llegó al tope
  (`info.full` de cada caso: `snappyHexMesh` solo lo dice en su log, y luego descarta el interior de los edificios), y la memoria deja
  calcular menos direcciones a la vez que las CPU.
- **Se para, con su motivo**: una dirección que no cabe en la memoria, antes de calcularla; y una herramienta que mata el
  sistema por falta de memoria (137). Las direcciones acabadas se conservan.
- **Draw the mesh** dice la memoria de una dirección (`mesh.memoryMB`) y cuántas se calculan a la vez (`atATime`).
- **Duración**: con 1,58 M, 5,2 s por iteración una sola dirección: unos 50 min con 500 iteraciones, más con varias a la vez. Las 12
  pueden pasar de las 4 h del límite por defecto: `osi4iot service fem_runner on --max-seconds-cfd 86400`.
