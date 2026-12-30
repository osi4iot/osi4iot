# Mapas y resultados sobre mapas: viento, lluvia, temperatura, inundaciones (diseño, 2026-12-22)

Un panel **Map** del visor que muestra un emplazamiento de unos km sobre un mapa base propio, con los assets y sensores
del gemelo, y encima campos que cambian en el tiempo: los de previsiones y observaciones meteorológicas de servicios
externos, los interpolados de los sensores de la plataforma, y los de inundaciones, importadas o calculadas por la
plataforma.

Estado: entrega M1 escrita (2026-12-22, sin probar en una plataforma; §15). El resto, diseño.

## 1. Decisiones tomadas (2026-12-22)

| Tema | Decisión |
|---|---|
| Escala | Un emplazamiento local de unos km (una planta, un puerto, un polígono, un cauce urbano), con su entorno regional como contexto |
| Mapa base | **PMTiles en el bucket** de la plataforma: un único fichero de teselas vectoriales, leído por rangos con URLs prefirmadas, sin servidores ni claves de terceros |
| Motor del mapa | **MapLibre GL JS** (BSD, WebGL, sin token) para el panel nuevo, con las capas de campos escritas por nosotros en WebGL; Leaflet sigue en las páginas de geolocalización actuales |
| Fuentes | **Todas**: abiertas sin clave y con clave (la de cada organización, cifrada en admin_api, nunca en el navegador) |
| Inundaciones | **Importadas** de servicios externos **y simuladas** por la plataforma (un solver 2D en fem_go_lib, calculado en `fem_runner`) |
| Viento simulado | Dos niveles (§9): **masa consistente** propio en fem_go_lib sobre el relieve, y **CFD con OpenFOAM** como solver externo de `fem_runner` para los edificios, con sus presiones como cargas de los modelos FEM |

## 2. Lo que ya existe

- `frontend/src/components/PlatformAssistant/Geolocation/`: Leaflet (`react-leaflet`) con teselas de openstreetmap.org
  para situar grupos, assets y sensores (`Map.tsx`, `GeoDigitalTwin.tsx`…). Las teselas de openstreetmap.org no admiten
  un uso intensivo en producción: el panel nuevo no las usa, y esas páginas pueden pasar después al mapa base propio.
- La posición de assets y sensores (`geolocation` del estado del asset, que mantiene el nodo AssetState con *Update
  geolocation of current asset*).
- La lectura de conjuntos Parquet desde el navegador con URLs prefirmadas por ventanas de tiempo
  (`admin_api/src/components/digitalTwin/femResultsAccess.ts`, `frontend/.../Objects/femParquet.ts`): el patrón que siguen
  el mapa base y los campos.
- Las claves cifradas por organización (la del proveedor de LLM en `organizationDAL.ts`, con
  `utils/encryptAndDecrypt`): el patrón de las claves de los proveedores.
- `fem_runner` para cálculos largos (`docs/fem_runner.md`): la simulación de inundaciones es un tipo de trabajo más.

## 3. Lo que da cada escala: una advertencia

Los modelos meteorológicos tienen celdas de **1 a 10 km** (AROME 1,3 km, ICON-D2 2,2 km, HARMONIE de AEMET 2,5 km, ECMWF
IFS 9 km, GFS 25 km). En un emplazamiento de unos km caen **una o pocas celdas**: dan una serie temporal fiable del
lugar, y su campo solo tiene forma a escala regional. El detalle dentro del emplazamiento sale de:

- el **radar** de lluvia (1 km, cada 5–10 min);
- los **sensores propios** (estaciones, pluviómetros, anemómetros, niveles), interpolados;
- el **terreno** (MDT de 2–30 m), que manda en las inundaciones y en el viento local;
- las **simulaciones** de la plataforma: inundación 2D sobre el MDT (§8) y viento ajustado al relieve y a los edificios (§9).

Por eso el panel combina dos escalas: el campo del modelo con el zoom regional (decenas de km, para ver llegar el
frente o la borrasca) y los campos locales finos al acercarse.

## 4. El mapa base: PMTiles en el bucket

- **Fichero**: un extracto de los builds diarios de Protomaps (OpenStreetMap, esquema de Protomaps) con
  `pmtiles extract <planeta> <salida> --bbox=…`: España entera ocupa del orden de 1–2 GB hasta zoom 15; la región de un
  emplazamiento, decenas de MB. Más uno de alta resolución del emplazamiento si se quiere (zoom 16–17).
- **Dónde** (desde el 2026-12-28, por cuentas): `org_data/maps/account_<id>/<nombre>.pmtiles` del bucket, con
  `<nombre>.json` que lo describe y `<nombre>.job` mientras está pedido y sin hacer.
  `org_data/` es la parte del bucket que los navegadores leen con URLs prefirmadas (la ruta pública de Garage), así que
  no hace falta otra; los mapas entran también en las copias (`backup snapshot`). Son de cada
  cuenta: si dos cuentas quieren la misma zona, cada una tiene su copia. El estilo sale de `@protomaps/basemaps` en el frontend, y las fuentes y los iconos los sirve el frontend
  (`public/map`, `fetch_map_assets.sh`).
- **Lectura**: MapLibre con el protocolo `pmtiles://` (librería `pmtiles`), que pide rangos HTTP del fichero. admin_api
  da una URL prefirmada por ventanas, como `femResultsAccess.ts` (la misma URL dentro de una ventana: el navegador
  reutiliza su caché). El bucket ya acepta `Range` y CORS para los Parquet FEM; hay que comprobarlo con Garage y AWS.
- **Alta**: el administrador de la cuenta, en **Account admin → Maps**: nombre, zona (alrededor de un sitio con un margen,
  o una caja) y último zoom. admin_api deja el pedido en el bucket (`baseMapJobs.ts`) y avisa por NATS (`base_map_job`);
  una réplica de pipelines (`basemaps/service.go`) lo recorta del build diario de Protomaps, de uno en uno, va diciendo
  en el pedido cómo va (o por qué falló) y al acabar lo borra. Si la réplica se para, otra lo retoma. Ya no hay
  `osi4iot maps` en la CLI.
- **Ortofoto** (opcional, capa ráster en vez de mapa base vectorial): PNOA del IGN por WMTS (libre con atribución) o
  Sentinel-2 cloudless de EOX; se trata como una capa WMS/WMTS (§6) y depende de internet.
- **Atribución**: el panel muestra la de cada capa (© OpenStreetMap contributors, Protomaps, © AEMET, Copernicus,
  Open-Meteo CC BY 4.0…), como exigen sus licencias.

## 5. Fuentes de datos

Las de clave usan la de la organización (§10.3). Las descargas las hace pipelines (con sus réplicas y su leader), que
recorta, convierte y guarda en el bucket (§7): el navegador nunca llama a un proveedor con clave.

### 5.1 Meteorología: previsiones y reanálisis

| Fuente | Clave | Qué da | Formato | Uso |
|---|---|---|---|---|
| **Open-Meteo** | No (comercial: sí) | Previsión de muchos modelos (ECMWF, ICON, ICON-D2, AROME, HARMONIE, GFS…), histórico (ERA5), conjuntos, marina, calidad del aire | JSON por puntos (varios a la vez) | **La primera**: decodifica por nosotros los GRIB de los modelos; una rejilla de puntos sobre la región basta para el contexto |
| **AEMET OpenData** | Sí (gratis) | Predicción por municipio, observación de estaciones, avisos, imágenes de radar | JSON, imágenes | España: observación oficial y avisos |
| **ECMWF Open Data** | No | IFS y AIFS a 0,25°, cada 6 h | GRIB2 | Campos globales sin intermediario |
| **DWD Open Data** | No | ICON-D2 2,2 km (centro de Europa), ICON-EU 7 km | GRIB2 | Campos de alta resolución |
| **Météo-France** | Sí (gratis) | AROME 1,3 km (Francia y entorno) | GRIB2 | Pirineos y sur de Francia |
| **NOAA GFS / HRRR** | No | GFS 0,25° global; HRRR 3 km en EE. UU. | GRIB2 | Fuera de Europa |
| **Copernicus CDS** | Sí (gratis) | ERA5, ERA5-Land 9 km: reanálisis horario desde 1940 | NetCDF, GRIB | Estadística del lugar, periodos de retorno, calibración |

### 5.2 Observación

| Fuente | Clave | Qué da |
|---|---|---|
| **Sensores de la plataforma** | — | Estaciones, pluviómetros, anemómetros, niveles y caudales (dev2pdb con posición): valores en vivo e interpolados (§7.3) |
| **Radar** | Según fuente | Lluvia cada 5–10 min a 1 km: AEMET (España), RainViewer (teselas; comprobar las condiciones actuales de su API, que han cambiado), OPERA de EUMETNET |
| **Estaciones externas** | Según fuente | AEMET, redes autonómicas (Meteocat, Euskalmet…), Netatmo (con clave) |

### 5.3 Inundaciones importadas

| Fuente | Clave | Qué da | Formato |
|---|---|---|---|
| **GloFAS** (Copernicus) por la Flood API de Open-Meteo | No | Caudal diario previsto y retrospectivo de los ríos (5 km), con su conjunto | JSON por punto |
| **EFAS** (Copernicus, Europa) | Acceso solicitado | Caudales y avisos de inundación de Europa | NetCDF, WMS |
| **SNCZI** (MITECO, España) | No | Zonas inundables de periodo de retorno 10, 100 y 500 años, calados | WMS, descargas |
| **Mapas de peligrosidad del JRC** | No | Extensión y calado por periodo de retorno, Europa (100 m) y mundo | GeoTIFF |
| **Copernicus EMS Rapid Mapping** | No | Extensión de una inundación ocurrida (activaciones) | GeoJSON, shapefile |
| **GFM** (Global Flood Monitoring, CEMS) | No | Extensión de agua observada por Sentinel-1, casi diaria | GeoTIFF, WMS |

### 5.4 Terreno

| Fuente | Resolución | Formato |
|---|---|---|
| **IGN MDT02 / MDT05** (España) | 2 m / 5 m | GeoTIFF por hojas |
| **Copernicus DEM GLO-30** | 30 m, mundo | COG (AWS Open Data) |
| LiDAR propio del emplazamiento | < 1 m | GeoTIFF, LAZ (rasterizado) |

El MDT sirve para el relieve 3D del panel, para la simulación de inundaciones y para muestrear la cota en un punto.

## 6. El panel Map

Un tipo de panel `map` (`Workspace/workspaceLayout.ts` y, en admin_api, `viewerLayoutValidation.ts`: hay que añadirlo en
los dos). Varios por diapositiva.

```ts
interface MapPanel {
    type: "map";
    view: { center: [number, number]; zoom: number; bearing?: number; pitch?: number }; // lon, lat
    basemap: string;          // un PMTiles de platform_data/maps ("" = sin mapa base)
    theme?: "light" | "dark";
    terrain?: string;         // un MDT de la diapositiva (§7): relieve 3D
    layers: MapLayer[];       // de abajo arriba
    time?: { follow: "live" | "bar" }; // los campos siguen la hora actual o la barra de tiempo del panel
}
```

### 6.1 Capas

| Tipo | Qué dibuja | De dónde |
|---|---|---|
| `assets` | Assets y sensores del gemelo con su valor en vivo (un campo de la medida), su estado y sus alarmas | Estado de los assets y NATS, como el mapa actual |
| `points` | Puntos con valores: `{lon, lat, value…}` | Un campo de dtm2sim (`{{dtm2sim.<slide>.<campo>}}`) o un topic |
| `field` | Un campo escalar como ráster coloreado (escala, rango, opacidad) con isolíneas opcionales | Un conjunto geo de la diapositiva (§7) |
| `vectors` | Un campo vectorial (u, v): partículas animadas, flechas o barbas | Un conjunto geo |
| `flood` | Calado (y velocidad) con su escala de azules, la extensión, la llegada del agua | Un conjunto geo (importado o simulado) |
| `geojson` | Polígonos, líneas y puntos con estilo por propiedad | Un fichero de la diapositiva (zonas inundables, cauces, perímetros) o un campo de dtm2sim |
| `wms` / `xyz` | Teselas ráster de un servicio | URL (SNCZI, PNOA, radar, GFM) |

- **Campos en WebGL**: una capa personalizada de MapLibre (`CustomLayerInterface`) que sube la rejilla a una textura
  float y aplica la escala de color en el shader; con interpolación bilineal y máscara de valores nulos. Las isolíneas,
  por marching squares en un worker, como GeoJSON. Las partículas de viento, con el método habitual de texturas de
  estado en WebGL (el de las librerías de tipo *webgl-wind*), escrito por nosotros.
- **Escala local**: para unos km la proyección de una rejilla en lon/lat o en UTM sobre Web Mercator se resuelve con sus
  cuatro esquinas; el error es despreciable a esa escala. Las rejillas regionales en lon/lat se reproyectan por filas.
- **Barra de tiempo**: los instantes de los conjuntos de las capas (previsión, radar, simulación), con reproducción,
  como la animación FEM; *live* sigue la hora actual. Un mensaje dtm2sim puede moverla (`mapTime`), como `femAnimation`.
- **Consulta**: al pasar el puntero, el valor de cada campo en ese punto e instante; al hacer clic, la serie temporal
  del punto en un gráfico.
- **Permisos**: Viewer mira; Editor configura las capas (como los demás paneles); las claves de los proveedores son del
  Admin de la organización (§10.3).

## 7. Los conjuntos geo

### 7.1 Formato

Como el formato 3 de los resultados FEM (`docs/formato_resultados_fem.md`): un `manifest.json` y ficheros Parquet,
leídos por partes desde el navegador con URLs prefirmadas.

```json
{
  "format": "osi4iot-geo", "version": 1,
  "name": "wind_forecast", "source": "open-meteo:icon_d2", "issued": "2026-12-22T06:00:00Z",
  "grid": { "crs": "EPSG:4326", "origin": [-0.52, 39.31], "dx": 0.02, "dy": 0.02, "nx": 60, "ny": 40 },
  "times": ["2026-12-22T07:00:00Z", "…"],
  "variables": [
    { "name": "temperature_2m", "units": "°C", "kind": "scalar" },
    { "name": "wind_10m", "units": "m/s", "kind": "vector", "components": ["u", "v"] },
    { "name": "precipitation", "units": "mm/h", "kind": "scalar" }
  ],
  "files": [{ "times": [0, 23], "file": "steps_000.parquet" }],
  "attribution": "Open-Meteo (CC BY 4.0), DWD ICON-D2"
}
```

- `crs`: `EPSG:4326` (rejillas regulares en lon/lat, las de los modelos) o una UTM ETRS89 (`EPSG:25830`…, las del MDT y
  las simulaciones). La conversión UTM ↔ lon/lat se escribe en Go y en TypeScript (fórmulas de Krüger; sin PROJ).
- Un fichero por grupo de instantes, una columna float32 por variable y componente, una fila por celda (fila mayor),
  con zstd. Una rejilla local de 300 × 300 con 4 variables y 72 instantes ocupa decenas de MB comprimida: por eso se lee
  por instantes, como los steps FEM.
- Las series de puntos (estaciones, GloFAS) van en un Parquet aparte: `points.parquet` con `id, lon, lat, time, …`.

### 7.2 Dónde

En la diapositiva, como los modelos FEM: `…/slides/<slide>/geo/<nombre>/` del bucket. admin_api firma los ficheros que
nombra el `manifest.json` (como `femResultsAccess.ts`) y avisa a los visores abiertos al cambiar. Un conjunto se
reemplaza entero (la previsión nueva) o crece por instantes (el radar, una simulación que avanza).

### 7.3 Desde pipelines

- **Nodo Weather** (uno nuevo; `weatherNode.go` y `weatherLogic.go`, y en el frontend su paleta, ajustes y ayuda):
  proveedor, modelo, variables, región (el asset y un radio en km, o un bbox), resolución de la rejilla, horizonte y
  cada cuánto. El leader descarga con su reloj (`runLeaderClock`), guarda el conjunto en la diapositiva y emite un
  mensaje con la serie del punto del asset (para alarmas, gráficos y el agente). Lo descargado se guarda en el bucket y
  en el KV; nada en disco local.
- **Librería `geo` de los Function**: `geo.Grid(spec, values)`, `geo.Sample(set, lon, lat, time)`,
  `geo.Interpolate(points, {method: "idw" | "kriging", grid})` (los sensores propios en un campo),
  `geo.Contours(field, levels)`, `geo.ToUTM` / `geo.FromUTM`, y `geo.SaveToSlide(set, {slide, name})` como
  `fem.SaveToSlide`. Con sus tipos en `osi4iot.d.ts` para el editor.
- **GRIB2 y NetCDF**: Open-Meteo los evita al principio. Para leerlos directamente (ECMWF, DWD, Météo-France, CDS) hay
  dos opciones: ecCodes por CGO en la imagen de pipelines (completo, unos 30 MB más) o un decodificador en Go de los
  empaquetados habituales (simple y JPEG2000/CCSDS: este último pide librerías C). Por decidir (§14); se recomienda
  ecCodes, ya que pipelines ya usa CGO.
- **GeoTIFF / COG** (MDT, JRC, GFM): lectura por rangos en Go (cabecera TIFF y teselas deflate/LZW), recortando la
  región del emplazamiento.

## 8. Inundaciones

### 8.1 Importadas

- **Caudal previsto** de GloFAS (Flood API de Open-Meteo) en el punto del río más cercano, con su conjunto: un gráfico,
  y alarmas cuando supera el umbral del periodo de retorno.
- **Zonas inundables** (SNCZI, JRC): capa `wms`, o el GeoTIFF de calados recortado como conjunto geo para consultar el
  calado en un punto y ponerlo en el estado del asset.
- **Extensión observada** (Copernicus EMS, GFM): GeoJSON o ráster con su fecha.

### 8.2 Simuladas: un solver 2D en fem_go_lib

- **Modelo**: aguas someras en 2D con la formulación **inercial local** sobre la rejilla del MDT (Bates, Horritt y
  Fewtrell 2010; de Almeida et al. 2012, la de LISFLOOD-FP): explícita, robusta con mojado y secado, y rápida; Manning
  por celda (de los usos del suelo o un valor), paso de tiempo por la condición de Courant.
- **Entradas**: el MDT del emplazamiento, la rugosidad, las condiciones de contorno (hidrograma de entrada de GloFAS o
  de un sensor de caudal, nivel en un contorno, lluvia de la previsión o del radar sobre las celdas) y obstáculos
  (edificios como celdas altas, o su huella en GeoJSON).
- **Salidas**: calado y velocidad en cada instante guardado, calado máximo, hora de llegada; un conjunto geo (§7).
- **Dónde**: un paquete nuevo de fem_go_lib (`hydro`) y un tipo de trabajo `flood` de `fem_runner`, con su nodo FEM
  Runner, su `payload.fem_runner_type: "flood"`, su progreso y su punto de control (el estado de la rejilla cada cierto
  tiempo simulado, para reanudar). Un dominio de 2 × 2 km a 5 m son 160 000 celdas: minutos de CPU para un evento de
  horas.
- **Validación**: los ensayos de referencia de la Environment Agency del Reino Unido (Néelz y Pender 2013, tests 1–8:
  remanso, llenado de depresiones, rotura de presa…), como los ejemplos de go.fem.
- **Con FEM**: el calado y la velocidad en una fachada o un muro dan sus cargas hidrostáticas e hidrodinámicas para un
  modelo FEM del mismo gemelo.

## 9. Simulaciones de viento

### 9.1 Los modelos posibles

| Modelo | Qué resuelve | Coste | Para qué |
|---|---|---|---|
| **Masa consistente** (como WindNinja) | Ajusta el viento del modelo meteorológico al relieve conservando la masa: un problema de Poisson | Segundos o minutos | Aceleración en crestas y canalización en valles, en todo el emplazamiento y con cada previsión |
| Linealizado (Jackson-Hunt, tipo WAsP) | Perturbación del flujo sobre relieve suave | Segundos | Recurso eólico; falla en relieve abrupto y no ve edificios |
| **CFD RANS** (k-ε / k-ω SST, OpenFOAM `simpleFoam`) | Flujo turbulento medio con edificios y relieve | Minutos a horas por dirección | Confort de peatones, aceleraciones entre naves, estelas, presiones en fachadas y cubiertas |
| LES / Lattice Boltzmann en GPU | Flujo transitorio: ráfagas, desprendimiento de vórtices | Horas (GPU) | Cargas dinámicas y picos de presión; más adelante |
| Mesoescala (WRF) | Meteorología completa a 0,3–1 km | HPC | Fuera del alcance de la plataforma |

Se eligen dos: masa consistente (§9.2) y CFD RANS con OpenFOAM (§9.3).

### 9.2 Masa consistente: paquete `wind` de fem_go_lib

- **Entradas**:
  - el MDT del emplazamiento (§5.4);
  - el viento de referencia: el del nodo Weather (el modelo meteorológico en el punto o la región) o el de los
    anemómetros propios (uno o varios, interpolados);
  - el perfil vertical (logarítmico, con la rugosidad del terreno) y la estabilidad atmosférica (neutra para empezar).
- **Método**:
  - una malla hexaédrica que sigue al terreno (capas que se estiran con la altura hasta unos cientos de metros);
  - el campo inicial interpolado se corrige con el gradiente de un multiplicador de Lagrange, solución de una ecuación
    de Poisson con pesos distintos en horizontal y en vertical (Sherman 1978);
  - el sistema se resuelve con los solvers iterativos de fem_go_lib (AMGCL): un dominio de 4 × 4 km con celdas de 25 m
    y 20 capas tiene unas 500 000 incógnitas y se resuelve en segundos.
- **Salidas**: velocidad y dirección a 10 m y en otras alturas, por cada instante de la previsión; un conjunto geo con
  niveles (§9.4).
- **En la plataforma**: un tipo de trabajo `wind` de `fem_runner`, lanzado por el nodo FEM Runner cuando llega una
  previsión nueva del nodo Weather (con su intervalo mínimo y «solo si cambia»), o por la serie del punto de un asset
  para las alarmas: «racha local prevista en la nave 3 > 20 m/s».
- **Validación**: las campañas de Askervein (Taylor y Teunissen 1987) y Bolund (Bechmann et al. 2011), como los
  ejemplos de go.fem.
- **Límites**: no ve estelas ni recirculaciones (no tiene ecuación de cantidad de movimiento); los edificios, solo como
  obstáculos que desvían el flujo. Para ellos, §9.3.

### 9.3 CFD con OpenFOAM: edificios y cargas de viento

- **Solver**: OpenFOAM (`simpleFoam`, RANS k-ω SST o k-ε realizable) ejecutado como proceso aparte (GPL: sin
  enlazarlo) en la imagen de `fem_runner` (al principio en una propia, `fem_runner_cfd`; `docs/cfd_viento.md` §18); un tipo de trabajo `cfd_wind`.
  Un solver RANS propio sería mucho trabajo para lo que añade.
- **Geometría**:
  - la del emplazamiento, de tres fuentes: el glb de la escena del gemelo (el mismo que idealiza `fem.FromScene`), las
    huellas GeoJSON con altura, o los edificios de OSM;
  - el relieve, del MDT;
  - la malla, con `blockMesh` y `snappyHexMesh`, refinada cerca de los edificios.
- **Casos**: uno por dirección (8–16 sectores), con el perfil de capa límite de entrada (logarítmico, con la rugosidad
  del entorno). En RANS el flujo escala con la velocidad de referencia: cada dirección sirve para cualquier velocidad, y
  la previsión se convierte en un campo local sin recalcular (interpolando entre direcciones).
- **Salidas**:
  - el campo de velocidad en cortes horizontales (a la altura de peatón, 1,75 m, y otras) y vertical;
  - el **confort de peatones** con su probabilidad anual, de la rosa de vientos del lugar (ERA5, §5.1) y los criterios
    de Lawson o NEN 8100;
  - los **coeficientes de presión** en fachadas y cubiertas, sobre las caras de la geometría.
- **Cargas FEM**: los Cp de cada dirección, con la velocidad prevista o la de cálculo, dan las presiones sobre las caras
  de un modelo FEM del gemelo (por ejemplo, la nave hinchable), en vez de los Cp de la norma; un estudio parametrizado
  por dirección y velocidad, como los de `fem_runner`.
- **Validación**: los casos de referencia del AIJ (edificio aislado, grupo de edificios) y de CEDVAL.
- **Recursos**: minutos a una hora por dirección para unos millones de celdas; los trabajos van a los workers FEM con
  sus cuotas y su consumo (`docs/fem_runner.md` §6).

### 9.4 Lo que añade al resto del diseño

- **Campos en 3D**: el `manifest.json` de un conjunto geo admite niveles (`"levels": [2, 10, 50, 100]`, metros sobre el
  terreno) y caras de una geometría (los Cp); el panel muestra un nivel a elegir, y con el relieve 3D, líneas de
  corriente.
- **Dispersión**: sobre el campo de viento resuelto, una pluma gaussiana o un modelo lagrangiano de partículas para una
  fuga o un humo de una planta (más adelante).
- **Agentes**: `geo_data` da el viento local de un punto y una hora, y el confort de una zona.

## 10. Lo que cambia en cada servicio

### 10.1 frontend
- Dependencias `maplibre-gl` y `pmtiles`.
- `Workspace/MapPanel.tsx` con sus capas (`Workspace/map/…`), sus ajustes, la barra de tiempo y la consulta.
- `workspaceLayout.ts` (tipo, tamaños, validación) y la ayuda.
- Los tipos de `geo` en `osi4iot.d.ts`; la paleta, los ajustes y la ayuda del nodo Weather.

### 10.2 pipelines
- El nodo Weather, la librería `geo`, los lectores (JSON de los proveedores, GeoTIFF, GRIB2/NetCDF según §14) y
  `geo.SaveToSlide`.
- El tipo `flood` en el nodo FEM Runner.

### 10.3 admin_api
- **Validación**: el panel `map` en `viewerLayoutValidation.ts`.
- **URLs prefirmadas**: las del mapa base (`GET /maps`, `GET /map_url/:name`) y las de los conjuntos geo de una
  diapositiva, como `femResultsAccess.ts`.
- **Claves de proveedores**: `platform.geo_provider_key (org_id, provider, encrypted_key)`, cifradas como la del LLM.
  `PUT/DELETE /geo_provider_key/:orgId/:provider` (Admin de la organización); pipelines las pide con su cuenta de
  servicio.
- **Migración**: la tabla, con su `ensure…` en `index.ts`.

### 10.4 fem_go_lib y fem_runner
- Los paquetes `hydro` y `wind`, sus ejemplos y su documentación.
- Los tipos de trabajo `flood`, `wind` y `cfd_wind`; OpenFOAM en la imagen de `fem_runner`.

### 10.5 CLI
- Nada para el mapa base: lo pide el administrador de cada cuenta en la plataforma (§4).

### 10.6 Agentes
Un servidor MCP `geo_data` (como `fem_results`) con herramientas para:
- listar los conjuntos de la diapositiva;
- dar el valor o la serie de un punto ("¿qué viento habrá en el hangar mañana a las 15?", "¿qué calado máximo alcanza la
  nave 3?");
- resumir una previsión.

Y una skill de uso.

## 11. Alarmas y relación con el resto

- El mensaje del nodo Weather con la serie del punto entra en los nodos Alarm, Window y Switch como cualquier medida:
  "racha prevista > 20 m/s en las próximas 12 h", "caudal previsto > Q10".
- Las previsiones de viento y de calado pueden convertirse en las cargas de un modelo FEM del gemelo (la nave hinchable
  con el viento previsto, un muro con el calado simulado), y lanzar un trabajo de `fem_runner` cuando cambian.

## 12. Entregas

| Entrega | Contenido |
|---|---|
| **M1. El panel y el mapa base** | El mapa base en el bucket (al principio con `osi4iot maps`; desde el 2026-12-28, por cuentas, §4); las URLs del mapa base en admin_api; el panel `map` con MapLibre y PMTiles (temas claro y oscuro), las capas `assets`, `points`, `geojson` y `wms`/`xyz`, y la validación en admin_api |
| **M2. Campos meteorológicos** | El formato geo y su firma en admin_api; `geo.*` y `geo.SaveToSlide`; el nodo Weather con Open-Meteo; las capas `field` (escala de color, isolíneas) y `vectors` (partículas); la barra de tiempo y la consulta por punto |
| **M3. Más fuentes** | Las claves por organización; AEMET (observación, avisos, radar); radar en teselas; los GRIB2 de ECMWF, DWD y Météo-France (§14); Copernicus CDS (ERA5); la interpolación de los sensores propios |
| **M4. Inundaciones importadas y terreno** | GloFAS con alarmas por periodo de retorno; SNCZI, JRC, EMS y GFM; el lector de GeoTIFF/COG; el MDT (IGN, Copernicus DEM) como conjunto y el relieve 3D del panel |
| **M5. Inundaciones simuladas** | `hydro` en fem_go_lib con los ensayos de la Environment Agency; el trabajo `flood` de `fem_runner`; la capa `flood` con calado máximo y llegada |
| **M5b. Viento sobre el relieve** | `wind` en fem_go_lib (masa consistente) con Askervein y Bolund; el trabajo `wind`; los niveles en los conjuntos geo; el viento local tras cada previsión y sus alarmas |
| **M6. Agentes y acoplamientos** | El MCP `geo_data` y su skill; las cargas de viento y agua en modelos FEM; un gemelo de ejemplo (un emplazamiento con previsión, sensores, zonas inundables y una simulación) |
| **M7. CFD de viento con edificios** | OpenFOAM en la imagen de `fem_runner`; la geometría desde la escena, GeoJSON u OSM; casos por dirección con los ensayos del AIJ; confort de peatones; Cp en fachadas y cubiertas como cargas de modelos FEM |
| **M8. Flotas: subassets en vivo** | Con la etapa G1 de `docs/grafo_assets.md`: la capa `assets` con el alcance `subassets` (el asset raíz en su posición fija, sus subassets en vivo desde `assetState.geolocation` y NATS, la leyenda en árbol con una casilla y un color por carpeta, agrupación de marcadores, atenuados los que llevan un rato sin posición) y la estela del recorrido (`asset_state_history`, causa `geolocation`); el alcance `group`, solo los assets raíz. Escrita el 2026-12-24 sin la agrupación de marcadores (`docs/grafo_assets.md` §17). Desde el 2026-12-25 cada subasset lleva su icono, del color de su carpeta, sobre un círculo blanco (`fleetIcons.ts`) |

## 13. Más adelante

- **Viento transitorio**: LES o Lattice Boltzmann en GPU para ráfagas y cargas dinámicas.
- **Estabilidad atmosférica** en el modelo de masa consistente (pesos según la clase de Pasquill).
- **Las páginas de geolocalización** actuales sobre el mapa base propio.
- **Mapas base sin conexión** para plataformas sin internet: ya lo son con PMTiles; las capas externas, no.

## 14. Por decidir

- **GRIB2**: ecCodes por CGO en pipelines (recomendado) o un decodificador propio parcial.
- **Interpolación de sensores**: IDW basta para empezar; kriging con variograma ajustado, más adelante.
- **Caché y cuotas de los proveedores**: cada cuánto puede descargar una organización, y qué se comparte entre
  organizaciones (los datos abiertos de una misma región y hora podrían compartirse en `platform_data`).
- **Rugosidad**: un valor por tipo de uso del suelo (CORINE Land Cover, SIOSE) o editada por el usuario.
- **CFD**: k-ω SST o k-ε realizable por defecto; número de direcciones; tamaño máximo de malla por organización.
- **Tamaño máximo** de un conjunto geo por diapositiva (como los 2 GB de los modelos FEM).

## 15. Estado

### 15.1 Entrega M1: el panel y el mapa base (2026-12-22, sin probar en una plataforma)

Desde el 2026-12-28 los mapas son de cada cuenta y los hace pipelines (§4): lo que sigue de la CLI es lo que hubo, y el
extractor está ahora en `images/pipelines/basemaps`.

- **CLI** (`osi4iot maps`, `cmd/maps_commands.go`):
  - `add NAME --bbox W,S,E,N [--maxzoom 15] [--source S]` recorta la caja del build diario más reciente de Protomaps
    (`build-metadata.protomaps.dev/builds.json`) o de otro PMTiles v3, y lo sube a `org_data/maps/NAME.pmtiles` con
    `NAME.json` (caja, centro, zooms, teselas, atribución, bytes, origen, fecha);
  - `add NAME --file F` sube un PMTiles tal cual; `remove NAME` lo quita; sin argumentos, los lista;
  - límites: 30 millones de teselas por extracto y 5 GB por fichero (un PutObject de AWS).
- **Extractor PMTiles propio** (`internals/maps`): solo librería estándar (go-pmtiles traería los clientes de todas las
  nubes, decenas de MB más en la CLI). Lee la cabecera y baja por los directorios hasta las teselas de la caja, pide los
  datos por rangos agrupados (8 a la vez) y escribe un archivo agrupado (clustered) con sus directorios. Validado contra
  go-pmtiles con el build del 2026-12-20: la caja de Valencia hasta zoom 15 da las mismas 198 teselas, byte a byte, y el
  mismo tamaño (11,3 MB).
- **Bucket desde la CLI**: `Delete` en AWS y en Garage (rclone `deletefile`).
- **admin_api**: `GET /base_maps/:groupId` (Viewer del grupo) lista los mapas con la URL prefirmada de cada archivo
  (por ventanas, como los Parquet FEM; la lista se lee del bucket como mucho una vez por minuto); el panel `map` en
  `viewerLayoutValidation.ts` (`mapPanelValidation.ts`).
- **frontend** (`Workspace/map/`):
  - `MapView.tsx`: MapLibre GL 5, cargado la primera vez que se ve un mapa (un trozo aparte de 1 MB); el archivo se lee
    con el protocolo `pmtiles://` y una fuente por mapa cuya clave no cambia al renovarse la URL;
  - estilo de Protomaps (temas claro y oscuro) con las fuentes Noto Sans (latino, griego, cirílico) y los iconos
    servidos por el frontend;
  - capas: `assets` (el del gemelo o los del grupo, por su posición), `points` (de un mensaje, coloreados por su valor
    con una escala, con etiqueta y unidades), `geojson` (escrito en el panel o de un mensaje) y `raster` (XYZ o WMS por
    https); los datos de los mensajes se cambian en sus fuentes 4 veces por segundo como mucho;
  - `MapEditor.tsx`: mapa base y tema, capas (añadir, ordenar, ocultar, quitar) y la vista, que es la de la
    previsualización; un panel nuevo toma el primer mapa base y se encuadra en él.
  - Probado en Chrome sin interfaz con el extracto de Valencia: mapa base con etiquetas e iconos, assets, puntos
    coloreados por un mensaje y un polígono, en los dos temas.
- **Lo que difiere del diseño**:
  - los mapas van en `org_data/maps/` (no en `platform_data/maps/`);
  - la capa `assets` muestra la posición y el nombre de cada asset; su valor en vivo, su estado y sus alarmas quedan
    para más adelante;
  - la barra de tiempo (`time`) llega con los campos (M2).

### 15.2 Entrega M2: campos meteorológicos (2026-12-22, sin probar en una plataforma)

- **Formato `osi4iot-geo` 1** (§7.1, con lo que fijó la implementación):
  - `manifest.json`: `format`, `version`, `name`, `source`, `issued`, `attribution`, `grid` (`crs`, `origin` = centro
    de la celda SO, `dx`, `dy`, `nx`, `ny`), `bounds`, `corners` (NO, NE, SE, SO en lon/lat, el orden de una imagen de
    MapLibre), `times`, `variables`, `path` (`set_<16 hex>`, la versión: sha256 del contenido), `files`, `ranges`
    (mínimo y máximo de cada columna) y `saved` (lo pone admin_api);
  - Parquet: una columna float32 nullable por variable (`<var>`) o componente (`<var>.<comp>`); filas por tiempo y, en
    cada tiempo, fila a fila desde el sur; un row group por tiempo; unos 4 millones de valores por fichero, zstd;
  - límites: 1 millón de celdas, 4000 por lado, 2000 tiempos, 16 variables, 50 millones de valores, 1 GB por conjunto,
    20 conjuntos por diapositiva; CRS `EPSG:4326` o UTM `EPSG:326zz`, `327zz`, `258zz`;
  - los conjuntos son de la diapositiva, no de los marcos (frames).
- **pipelines**:
  - paquete `geo`: UTM (series de Krüger de 4.º orden; la Puerta del Sol a menos de 2 m del valor del IGN), rejillas,
    conjuntos y su escritura en Parquet, IDW e isolíneas (marching squares);
  - `go.geo` de los Function (`function_library/geo.go`, tipos en `osi4iot.d.ts`);
  - `SaveSlideGeoSet` / `RemoveSlideGeoSet` del flows manager, como el FEM: sube a `geoIncoming/`, admin_api lo pone en
    su sitio; límite de guardados en el KV `slideModelState` (`geoslide`), aviso por `dtm2sim`;
  - nodo **Weather** (`weatherNode.go`, `weatherLogic.go`): Open-Meteo (`/v1/forecast`, 100 puntos por petición, GMT,
    m/s); el viento (velocidad y dirección de procedencia) pasa a u, v; el leader pregunta cada periodo (15 min a una
    semana) y un mensaje pregunta ya (como mucho una vez por minuto); la salida lleva la serie del centro (los vectores
    como `_speed` y `_direction`).
- **admin_api** (`digitalTwin/geoSets.ts`, `geoSetValidation.ts`): `PUT`/`DELETE /digital_twin_slide_geo/…` (cuenta
  de servicio) y `GET /digital_twin_slide_geo_access/…` (Viewer); al duplicar una diapositiva se copian sus conjuntos y
  al quitarla del layout se borran; las capas `field` y `vectors` y `map.time` en `mapPanelValidation.ts`.
- **frontend** (`Workspace/map/`): `geoSets.ts` (acceso, renovación de URLs, avisos, lectura de un tiempo en el worker
  de los Parquet FEM con caché), `utm.ts`, `geoField.ts` (imagen coloreada con interpolación bilineal, isolíneas),
  `particles.ts` (partículas en un canvas sobre el mapa, coloreadas por su intensidad con `colormap` o de un color), `geoLayers.ts` y `GeoControls.tsx` (barra de tiempo,
  leyendas, valores bajo el puntero, serie de un punto); el editor elige conjunto, variable, escala, isolíneas, partículas
  y cómo abre el tiempo (`live` o `bar`); el nodo Weather en la paleta del editor de pipelines con su ayuda.
- **Comprobado**: tests de Go (`geo`, `function_library`, `nodes`) y de vitest; una petición real a Open-Meteo para fijar
  la forma de la respuesta. **Sin probar** en un navegador con un conjunto real (el campo y las partículas) ni en una
  plataforma.
- **Lo que difiere del diseño**:
  - Open-Meteo sin clave (uso no comercial); las claves por organización quedan para M3;
  - `geo.Interpolate` solo con IDW (kriging, §14);
  - los conjuntos se reemplazan enteros: crecer por instantes (el radar) queda para M3;
  - las series de puntos (`points.parquet`) no están aún.

### 15.3 Entrega M3, primera parte: claves por organización y AEMET (2026-12-22, sin probar en una plataforma)

Decisiones del usuario (2026-12-22): GRIB2 con ecCodes por CGO en pipelines (§14); el orden de la M3: primero las
claves y AEMET, luego la interpolación de los sensores propios, el radar en teselas, GRIB2 y ERA5.

- **Claves** (`admin_api/src/components/provider/geoProviderKey.ts`; desde el 2026-12-29 son **de la cuenta**, que las
  paga: `docs/arquitectura_cuentas.md` §15): tabla `platform.geo_provider_key (account_id, provider, encrypted_key,
  key_end, updated_by, updated_at)`; proveedores `aemet`, `openmeteo`, `meteofrance`, `cds`; cifradas con AES-256-GCM y
  el contexto `account:<id>:geo:<provider>`; `GET /account/:accountId/geo_provider_keys`, `PUT`/`DELETE
  /account/:accountId/geo_provider_key/:provider` (administrador de la cuenta) y `GET
  /geo_provider_key_secret/:orgId/:provider` (cuenta de servicio, el valor cifrado, solo si la organización puede usarla:
  `org.geo_providers`). Frontend: **Account admin › Providers** y el formulario de la organización; la organización lo ve
  en **Organization admin › Models and data**. pipelines: `GetGeoProviderKey` del manager, descifrada y guardada 5
  minutos en memoria.
- **Open-Meteo con clave**: con la clave `openmeteo` de la cuenta, si la organización puede usarla, el nodo usa `customer-api.open-meteo.com`. Los
  nodos Function piden con ella con `http.GetWithProviderKey("openmeteo", url)` (`function_library/provider_key.go`): el
  script no ve la clave, que solo va por https a los servidores `*.open-meteo.com`; sin clave, el servicio gratuito. Los
  errores de red se escriben sin la dirección, que lleva la clave.
- **Nodo Weather, `source`** (`nodes/weatherAemet.go`):
  - `aemet-observation`: `/observacion/convencional/todas` (las últimas 12 horas de todas las estaciones); las
    estaciones a menos del radio más 25 km, las 40 más cercanas; un campo por hora con IDW (potencia 2) cuando hay 3 o
    más; variables `ta`, `tpr`, `hr`, `prec`, `pres`, `pres_nmar`, `vv`/`dv` (vector), `vmax`, `nieve`;
  - `aemet-warnings`: `/avisos_cap/ultimoelaborado/area/{area}` (esp o 61–79): un tar (o tar.gz) de CAP 1.2; el texto
    en español; fuera los caducados, los cancelados y el nivel verde; el nivel de Meteoalerta (amarillo, naranja, rojo)
    o, sin él, la severidad de CAP; los polígonos (`lat,lon`) a GeoJSON con el color del nivel, y el nivel en el centro;
  - las dos peticiones de AEMET (el sobre con `datos` y los datos); los datos en ISO-8859-15 se pasan a UTF-8; `fint`
    se lee como UTC con o sin zona (las fuentes consultadas no documentan su formato: comprobar con una clave real).
- **Capa GeoJSON**: un elemento con `properties.color` se pinta con ese color (los avisos).
- **Lo que difiere del diseño**:
  - el radar de AEMET no se usa: la API da imágenes GIF sin georreferenciar; el radar irá en teselas (siguiente parte);
  - la estadística de periodos de retorno y los avisos por municipio, más adelante.
- **Comprobado**: tests de Go con datos inventados (sobre de AEMET, ISO-8859-15, estaciones, campo, tar.gz de CAP,
  niveles, polígonos) y de vitest (ajustes del nodo, sección Data providers). **Sin probar** contra AEMET con una clave.

### 15.4 Entrega M3, segunda parte: sensores propios, radar, GRIB2 y ERA5 (2026-12-22, sin probar en una plataforma)

- **Nodo Sensor field** (`nodes/sensorFieldLogic.go`, `sensorFieldNode.go`; frontend `SensorFieldSettingsEditor`): los
  sensores no tienen posición en la plataforma, así que el nodo la lee de sus mensajes: una lista de puntos (`listPath`,
  y en cada elemento `idPath`, `lonPath`, `latPath`) o un punto por mensaje (sin id: su tópico). Guarda el último valor de
  cada punto (como mucho 200, los más recientes) en el KV del gemelo. Cada periodo (mínimo 1 minuto, por defecto 10) el
  líder toma una instantánea de los puntos no más viejos que `maxAgeMinutes`. Guarda las últimas `keepTimes` (por
  defecto 48, como mucho 500, y menos de 700 kB en el KV) y hace el campo de cada variable con IDW (`power`, y un radio
  de influencia opcional) sobre una rejilla:
  - `points`: la caja de los puntos más una décima parte;
  - `asset` o `point`: alrededor, con `radiusKm`.
  
  Lo guarda como conjunto geo de la diapositiva (fuente `sensors`) y envía la instantánea. Las variables pueden ser
  vectores: un campo de dirección de donde viene, que se convierte en u y v.
- **Capa radar** (`Workspace/map/radar.ts`): RainViewer (`api.rainviewer.com/public/weather-maps.json`; la API antigua
  se cerró en 2025):
  - la lista de fotogramas (las 2 últimas horas, cada 10 minutos) se lee en el navegador como mucho cada 5 minutos y la
    comparten los paneles;
  - teselas de 256 px hasta zoom 7 (MapLibre las amplía), con el esquema de color 2, el único que queda, y su
    atribución obligatoria;
  - muestra el fotograma de la barra de tiempo cuando la barra cae en esas 2 horas, y si no el último; la leyenda indica
    su hora;
  - opciones de suavizado y de nieve con sus colores;
  - admin_api valida el tipo `radar` (`opacity`, `smooth`, `snow`).
- **GRIB con ecCodes** (paquete `grib`): ecCodes se abre con `dlopen` (`libeccodes.so.0`), sin enlazarlo. La imagen
  se compila para dos arquitecturas con un compilador cruzado, y enlazar pediría el ecCodes (y su Fortran) de cada una
  en el builder. El runtime instala `libeccodes0` (Debian 13, 2.41; unos 30 MB con sus definiciones). Sin la
  biblioteca, las fuentes GRIB dan un error y el resto funciona igual. Lo que hace:
  - `grib.Messages` separa los mensajes (ediciones 1 y 2, aunque vengan en una respuesta multipart);
  - `grib.Decode` lee solo rejillas `regular_ll`, con los valores ausentes como NaN;
  - `Field.At` interpola bilinealmente, también a través del antimeridiano en las rejillas globales.
- **Nodo Weather, `ecmwf-opendata`** (`nodes/weatherEcmwf.go`):
  - lee la última pasada de 00 o 12 UTC de IFS a 0,25° que tenga publicado su último paso, buscando hasta 2 días atrás;
  - pasos cada 3 h hasta 144 h y luego cada 6 h hasta 360 h;
  - de cada paso lee el índice (JSON por líneas) y pide por rangos de bytes solo los campos de superficie necesarios,
    4 pasos a la vez;
  - cada campo se muestrea en las celdas nada más decodificarlo (un campo global ocupa unos 8 MB);
  - las acumulaciones (`tp`, `sf`, `ssrd`) son las del paso anterior a cada hora; la racha (`10fg`) es el máximo del
    paso y no tiene valor en el paso 0;
  - la humedad relativa se calcula de `2t` y `2d` (Magnus);
  - las variables de Open-Meteo que no existen aquí (temperatura aparente, lluvia, probabilidad) dan un error.
- **Nodo Weather, `era5`** (`nodes/weatherEra5.go`): API nueva de CDS:
  - `POST /api/retrieve/v1/processes/reanalysis-era5-single-levels/execution` con `PRIVATE-TOKEN`;
  - el estado en `/jobs/{id}`, consultado con esperas crecientes de 3 a 30 s, hasta 10 minutos;
  - el fichero en `asset.value.href` de `/jobs/{id}/results`, como mucho 64 MB.
  
  El periodo:
  - `from`/`to` (días enteros, como mucho 31, desde 1940);
  - o, sin fechas, las últimas `pastHours` (por defecto 48) hasta hace 5 días;
  - cada `stepHours` (1, 2, 3, 6, 12 o 24).
  
  La caja de la rejilla se pide con un margen de una celda. Las acumulaciones de ERA5 son las de la hora anterior. Un
  403, o un error que habla de la licencia, explica que el usuario de la clave debe aceptarla una vez en la página del
  dataset. Los nombres de las variables de CDS están comprobados en el formulario del dataset.
- **Lo que difiere del diseño**: DWD ICON y Météo-France AROME en GRIB quedan para más adelante; Open-Meteo ya da esos
  modelos.
- **Comprobado**:
  - tests de Go: sensores; GRIB sin ecCodes (mensajes, interpolación); ECMWF (pasos, pasadas, índice, conjunto); ERA5
    (configuración, petición, conjunto, llamadas a CDS con un servidor de prueba);
  - en un contenedor golang:1.26-trixie con `libeccodes0`, contra datos reales: una muestra de ecCodes escrita y leída,
    `2t` y `10u` de un fichero real de ECMWF, y una previsión completa de 24 h en Valencia (`ECMWF_LIVE=1`);
  - vitest: el radar y los ajustes de los nodos.
- **Sin probar**: ERA5 contra CDS con una clave real, el radar en el navegador y todo en una plataforma.

### 15.5 Entrega M4: inundaciones importadas y terreno (2026-12-22, sin probar en una plataforma)

- **Paquete `geotiff`** (pipelines, Go puro, sin GDAL):
  - TIFF clásico y BigTIFF, en teselas o tiras;
  - sin compresión, LZW (`x/image/tiff/lzw`), Deflate, PackBits y ZSTD;
  - predictores 2 y 3;
  - enteros de 8 a 64 bits y flotantes;
  - el valor sin dato de GDAL (tag 42113);
  - posición por ModelPixelScale + ModelTiepoint o ModelTransformation, sin rotación, con PixelIsPoint;
  - CRS EPSG:4326, 4258 (como 4326), 3857, 326zz, 327zz, 258zz y 4083 (Canarias, zona 28).
  
  `Resample(grid)` elige la overview cuyos píxeles no son mayores que las celdas, lee solo la ventana bajo la rejilla e
  interpola bilinealmente. Donde falta un píxel usa el más cercano; fuera del fichero da NaN. `RangeReader` lee por
  rangos HTTP: bloques de 64 kB guardados para la cabecera y los IFD, y las teselas tal cual. Si el servidor no da
  rangos, descarga el fichero entero hasta el límite.
- **Nodo Raster** (`nodes/rasterLogic.go`, `rasterNode.go`): rejilla de celdas cuadradas en la zona UTM (WGS84) del
  centro, hasta 1000 por lado. Fuentes:
  - `copernicus-dem`: teselas COG de 1° de AWS Open Data, como mucho 4; el mar, sin teselas, vale 0;
  - `ign-mdt`: WCS `servicios.idee.es/wcs-inspire/mdt`, cobertura `Elevacion25830_{5,25,200,500}` o `Elevacion4083_*`
    en Canarias, con la caja en UTM 30 y como mucho 5000 píxeles por lado;
  - `url`: cualquier GeoTIFF o COG por https, hasta 256 MB leídos.
  
  Un solo instante. Lee al arrancar el líder (`atStart`), con cada mensaje y cada `everyHours`. El mensaje lleva
  mínimo, máximo, media, la parte sin dato y el valor en el centro.
- **Nodo Weather, `glofas`** (`nodes/weatherGlofas.go`): Flood API de Open-Meteo, con `ensemble=true` (control y 50
  miembros); `forecastDays` 1–210 y `pastDays` 0–92.
  - Umbrales: Gumbel por momentos sobre los máximos anuales de los años con al menos 300 días, del reanálisis desde
    1984 hasta el año anterior; se guardan 30 días en la réplica; con menos de 10 años, la serie sin umbrales.
  - Probabilidad: la parte de los miembros cuyo pico desde hoy supera cada umbral.
  - Nivel: el del pico de la mediana; 1 desde 2 años, 2 desde 5, 3 desde 20, como EFAS.
- **Relieve del panel Map** (`Workspace/map/terrain.ts`): `terrain: {set, variable, exaggeration, hillshade?}` en el
  panel, validado también en admin_api.
  - El protocolo `osi4iot-dem://` de MapLibre hace en el navegador teselas Terrarium de 256 px muestreando la rejilla
    (bilineal); fuera de la rejilla usa el valor del borde más cercano, y los huecos, el mínimo.
  - Zoom máximo de la fuente según el tamaño de celda.
  - Dos fuentes raster-dem, la del terreno y la del sombreado, como pide MapLibre.
- **Servicios de teselas predefinidos** en la capa de teselas (WMS en EPSG:3857 con CORS abierto, comprobados el
  2026-12-22): ortofoto PNOA y relieve del MDT del IGN; extensión inundada y de agua observada de GFM.
- **Lo que difiere del diseño**:
  - el WMS de zonas inundables del SNCZI (`wms.mapama.gob.es/sig/Agua/ZI_LaminasQ*/wms.aspx`) respondía con una
    excepción a todas las peticiones el 2026-12-22, así que no se ofrece; se puede añadir a mano como dirección;
  - los mapas de calados del JRC y las activaciones de EMS no tienen fuente propia: un GeoTIFF por `url` y un GeoJSON;
  - la capa `flood` queda para la M5.
- **Comprobado**:
  - tests de Go: TIFF escritos en el test en ambos órdenes de bytes, tiras y teselas, Deflate, predictores 2 y 3,
    int16 y float32, overview, sin dato, UTM y lon/lat, y rangos HTTP con y sin soporte; GloFAS con series inventadas;
  - contra datos reales:
    - un GeoTIFF del WCS del IGN;
    - una tesela COG de Copernicus por rangos (1–2 MB de 36);
    - el nodo Raster con las dos fuentes en Valencia (IGN 16 m en el centro y Copernicus 26 m, que incluye los
      edificios);
    - GloFAS en el Ebro en Zaragoza (29 años de reanálisis; la celda más cercana dio un Q2 de 141 m³/s, menor de lo
      esperable del Ebro: conviene revisar la celda);
  - vitest: Terrarium, estilo del relieve, saneado, servicios predefinidos y ajustes de los nodos.
- **Sin probar**: el relieve en el navegador (el protocolo con OffscreenCanvas) y todo en una plataforma.

### 15.6 Entrega M5: inundaciones simuladas (2026-12-22, sin probar en una plataforma)

- **Paquete `hydro` de fem_go_lib**: la formulación inercial local de Bates, Horritt y Fewtrell (2010) con el peso θ de
  de Almeida et al. (2012).
  - Calados en las celdas y caudales por metro en las caras.
  - Manning semiimplícito; paso de Courant `α·dx/√(g·h)` con el calado mayor.
  - Una cara solo pasa agua si su calado `max(η) − max(z)` supera `minDepth`; las salidas de una celda se escalan para
    que no dé más agua de la que tiene.
  - Celdas sin cota (NaN): muros.
  - Contornos cerrados, libres (la pendiente del terreno hacia el borde, o la dada) o de nivel (una serie, a media celda).
  - Lluvia sobre las celdas e hidrogramas de entrada en celdas; balance de volúmenes con aviso si el error pasa del 0.1 %.
  - En paralelo por bandas de filas: 126 M celdas·paso/s con 20 hilos (unos 6 min para 1000 × 1000 celdas de 5 m y 6 h).
  - **Valores por defecto: α = 0.6 y θ = 0.8**. En 2D, α = 0.7 con θ = 0.7 es inestable: un lago en reposo sobre un fondo
    rugoso empezó a moverse por el redondeo. Con θ ≥ 0.8, o con α ≤ 0.6, quedó quieto.
- **Validación**: con soluciones analíticas, no con los ensayos de la Environment Agency (pendiente: necesitan sus MDT
  y sus resultados de referencia).
  - Lago en reposo: el calado no cambia.
  - Llenado de una cubeta cerrada: el volumen se conserva y el agua queda horizontal.
  - Calado normal de Manning en una pendiente: coincide (0.2996 m).
  - Lluvia sobre una zona cerrada con muros.
  - Simetría en 2D, igual con y sin hilos.
  - Onda sobre un plano horizontal con fricción (Hunter et al. 2005, el ensayo de Bates y de Almeida):
    - con u = 0.2 m/s, 1.5 % de error y el frente a 2.5 celdas;
    - con u = 1 m/s el frente va un 7 % por detrás, porque la solución analítica es la de la onda difusiva, sin inercia,
      y el esquema la tiene (en proporción a Fr²).
- **`femgo job` de tipo `flood`**: `{kind: "flood", flood: <modelo>, geo: {name, grid, bounds, corners, start, source,
  attribution}}`.
  - Escribe `out/result.json` (instantes, balance, calado y velocidad máximos, área alcanzada, primera llegada).
  - Escribe dos conjuntos geo en el formato de pipelines (`hydro.WriteGeoSets`, el mismo Parquet que `geo/set.go`):
    `geo/<name>/`, con `depth` y el vector `velocity` (u, v) en cada estado guardado, y `geo/<name>_max/`, con
    `max_depth`, `max_speed` y `arrival` (horas desde el inicio) en un instante.
  - Comprueba antes de calcular que la rejilla de `geo` es la del modelo, que caben en un conjunto (50 M valores, 1 M
    celdas), que se guarda un estado cada minuto como poco y que cabe en la memoria del trabajo.
- **fem_runner** acepta el tipo `flood`; necesita fem_go_lib con `hydro` (`FEM_GO_LIB_VERSION` del Dockerfile).
- **admin_api**:
  - acepta `{kind: "flood", flood, geo, slide}`, con la diapositiva entera y sin `fem`; la diapositiva debe estar en el
    layout, como para `geo.SaveToSlide`;
  - al terminar copia cada `out/geo/<nombre>/` como conjunto geo de la diapositiva (`saveGeoSetFrom`, el mismo código
    que los conjuntos de pipelines) y avisa a los visores con `newGeoSet`;
  - en el panel Map, la capa `flood` validada.
- **Nodo FEM Runner, tipo `flood`** (`nodes/femRunnerFlood.go`).
  - Ajustes: el terreno (un conjunto geo de la diapositiva y su variable, por defecto `terrain` y `elevation`, lo que
    guarda el nodo Raster), el nombre de los conjuntos del resultado, Manning, la duración, cada cuánto un estado y los
    bordes (libres o cerrados).
  - El mensaje trae el agua en `payload.flood`: entradas `{lon, lat, name, discharge}`, lluvia, contornos, inicio y lo
    que cambie de los ajustes.
  - Un caudal, la lluvia y un nivel son un número, `[{t, v}]` o una serie `[{time, value}]`; la de GloFAS vale tal cual,
    con su mediana como valor.
  - El nodo lee el terreno del bucket (`geo.ReadManifest`, `ReadColumn`), sitúa cada entrada en su celda, construye el
    modelo y lo envía; el mensaje de fin lleva `result.json`.
- **Capa `flood` del panel Map**: `{set, show: depth | max_depth | arrival, opacity, minDepth, max?, contours?}`.
  - Se dibuja como un campo: el calado en azules con el instante de la barra, o el calado máximo o la llegada (magma, en
    horas) de `<set>_max`.
  - El agua más somera que `minDepth` (5 cm por defecto) no se dibuja.
  - La velocidad, con una capa de vectores sobre el mismo conjunto.
  - Sirve también para un mapa de calados importado (un conjunto con la variable `depth`).
- **Lo que difiere del diseño**:
  - sin punto de control: un trabajo interrumpido empieza de nuevo;
  - Manning uniforme desde el nodo (el modelo admite uno por celda; los usos del suelo quedan pendientes);
  - los edificios, como celdas sin cota o altas en el MDT, pero sin importar huellas GeoJSON.
- **Sin probar**: en una plataforma; el dibujo de la capa en el navegador.

### 15.7 Entrega M5b: viento sobre el relieve (2026-12-23, sin probar en una plataforma)

- **Paquete `wind` de fem_go_lib**: el modelo de masa consistente de Sherman (1978), como WindNinja.
  - El viento inicial: el de las estaciones a 10 m, repartido por el inverso del cuadrado de la distancia, con el perfil
    logarítmico de la rugosidad `z0` hasta 300 m (por encima, constante). Una estación a otra altura se lleva a 10 m con
    el mismo perfil.
  - La corrección `u = u₀ + A∇λ`, con `∇·(A∇λ) = −∇·u₀`, `A = diag(1, 1, 1/w²)`; `λ = 0` en los lados y la tapa, sin
    flujo por el suelo. `w` es el peso vertical (1 neutro; más, aire estable que rodea las colinas).
  - Elementos finitos: hexaedros trilineales sobre una malla que sigue el terreno, las columnas son las celdas del MDT y
    las capas crecen en progresión geométrica desde la primera (2 m) hasta una tapa a varias veces el relieve (300 m
    como poco).
  - **Sin AMGCL**: la matriz (27 diagonales) se resuelve con gradientes conjugados precondicionados por columnas (un
    tridiagonal por columna, lo que la malla tiene de anisótropo), en Go puro y en paralelo; la solución de un instante
    arranca de la del anterior. Así el paquete no necesita CGO ni la etiqueta `amgcl`.
  - Límites: 1 M celdas, 3 M nodos (celdas × (capas + 1)), 60 capas, 8 alturas, 500 instantes.
  - El resultado: u y v en cada altura pedida (la corrección interpolada entre capas, sobre el perfil exacto del viento
    inicial), el viento en las sondas, y la velocidad y la aceleración (respecto al viento inicial) mayores por altura.
- **Validación**: una colina gaussiana (H = 30 m, σ = 300 m) con viento uniforme y pesos iguales es el flujo potencial:
  aceleración en la cresta del 6.10 % frente al 6.27 % de la teoría lineal (`√(π/8)·H/σ`), 454 k nodos, 213 iteraciones,
  un segundo. Sobre terreno llano el viento no cambia. **Askervein y Bolund quedan pendientes**: hacen falta sus MDT y
  las medidas de los mástiles.
- **Paquete `geoset` de fem_go_lib**: el formato "osi4iot-geo" que escribía `hydro`, sacado a su propio paquete
  (`Geo`, `Grid`, `Set.Write`); `hydro` lo usa con los nombres de antes.
- **`femgo job` de tipo `wind`**: `{kind: "wind", wind: <modelo>, geo: {…}}`; escribe `out/result.json` y el conjunto
  `geo/<name>/`. Comprueba la rejilla, los valores de un conjunto, instantes separados por segundos enteros y la memoria.
- **Los niveles** no cambian el formato de los conjuntos: **cada altura es una variable vectorial**, `wind_10m`,
  `wind_50m`, `wind_2_5m`. Las capas Field (por su módulo) y Vectors ya eligen la variable, así que el panel no cambia y
  admin_api no valida un campo `levels`.
- **fem_runner** acepta `wind`; **admin_api** acepta `{kind: "wind", wind, geo, slide}` como un `flood` (diapositiva
  entera, sin `fem`) y guarda los conjuntos de `out/geo/` igual (`saveGeoSetsToSlide`).
- **Nodo FEM Runner, tipo `wind`** (`nodes/femRunnerWind.go`).
  - Ajustes: el terreno (como `flood`), el conjunto del resultado (`wind`), `z0`, las alturas (`"10, 50"`), las capas,
    el peso vertical y las horas de una previsión (48).
  - Los vientos: el mensaje de un nodo Weather con `wind_10m` (`payload.series` en `payload.lon`, `lat`), desde la hora
    anterior a ahora; o `payload.wind.times` con estaciones propias.
  - `payload.wind.probes = [{name, lon, lat}]`: el mensaje de fin lleva `result.probes[k].speed[instante][altura]` y la
    dirección, para las alarmas con un nodo Threshold o Function detrás.
  - El intervalo mínimo y «solo si cambian los vientos» (un hash de los vientos y del inicio, en memoria) evitan repetir
    el trabajo con la misma previsión.
- **Lo que difiere del diseño**:
  - sin AMGCL (ver arriba);
  - una sola rugosidad para todo el terreno (los usos del suelo, pendientes);
  - la rejilla UTM se toma alineada con el norte (la convergencia de meridianos, unos grados, no se corrige);
  - el viento en un punto de un activo para las alarmas va por sondas en el mensaje, no por la serie del panel.
- **Sin probar**: en una plataforma; Askervein y Bolund.

### 15.8 Entrega M6: agentes y acoplamientos (2026-12-23, sin probar en una plataforma)

- **MCP `geo_data`** (`images/pipelines/mcp_servers/geo_data`, en el módulo de pipelines, como `sensor_history`):
  - `list-geo-sets`: los conjuntos de las diapositivas del gemelo, con su fuente, emisión, variables, instantes, área
    y rangos;
  - `point-values`: los valores en un punto o en un activo (el del gemelo si no se da), en un instante (también
    `now+6h`), en un intervalo o en todos (hasta 240, aclarados); un vector da su módulo y de dónde viene;
  - `area-summary`: sobre el conjunto entero, una caja o un radio alrededor de un punto o activo, el mínimo, el máximo
    (dónde y cuándo) y la media, en un instante o el máximo/mínimo/media en el tiempo, y el área sobre un umbral.
  - Pregunta a `pipelines` (`/v1/agentdata/geo_sets|geo_point|geo_area`, con el token HMAC del gemelo), que lee el
    manifiesto y los Parquet del cubo con una caché LRU de 512 MB (las versiones de un conjunto no cambian).
  - En la lista de servidores del nodo AI Agent (pipelines y admin_api) y con la **skill `geo-data`** incorporada.
- **`geo.ReadFromSlide`** y **`geo.WindPressure`** en los nodos Function: un conjunto en un punto (el activo del gemelo
  por defecto) y la presión de pico de un viento (perfil logarítmico hasta la altura pedida, factor de ráfaga, ½ρv²).
  `fem_guide.md` tiene una sección *Loads from the map* con un mástil bajo la peor racha.
- **Sondas en las inundaciones**: `payload.flood.probes = [{name, lon, lat}]`; el mensaje de fin lleva en
  `result.probes` el calado y la velocidad de cada estado, los máximos y la llegada de cada sonda (`hydro.Probes` y
  `hydro.ProbeResults` de fem_go_lib: hace falta una etiqueta nueva y una imagen de `fem_runner` con ella; con la de
  antes las sondas se ignoran).
- **Corregido**: el nodo FEM Runner de tipo `flood` rechazaba los números enteros de un nodo Function (goja los da como
  int64): `payload.flood` pasa ahora por JSON.
- **Gemelo de ejemplo `digital_twin_examples/riverside_estate`**: una nave de un polígono de Paiporta junto al barranco
  del Poyo (extremo oeste del Polígon Industrial L'Estació). El MDT del IGN a 15 m, la previsión de Open-Meteo con alarmas de racha y lluvia, el
  viento local (FEM Runner `wind`, 10 y 30 m) y un pórtico de la nave resuelto con su hora más fuerte, un simulador de
  avenidas (hidrograma triangular por el borde oeste más lluvia, FEM Runner `flood`) con un informe y una alarma del
  agua en la nave, y un chat con `geo_data`. `runner/` ejecuta sus nodos Function con el go.fem y geo de pipelines
  antes de escribir el zip.
- **Lo que difiere del diseño**: no hay herramienta para «resumir una previsión» aparte (lo hacen `point-values` y
  `area-summary` con la skill); las cargas de agua en modelos FEM son las que ya había (`hydrostatic`), con el calado de
  `geo.ReadFromSlide`; los sensores del gemelo de ejemplo no están (no tiene dispositivos), solo previsiones y
  simulaciones.
- **Sin probar**: en una plataforma.
- **Tras probarla (2026-12-23)**: el menú *Layers* del panel muestra y oculta las capas al mirarlo (sin guardarlo; el
  editor guarda las ocultas), y la barra de tiempo tiene un botón de bucle (por defecto se para en el último instante;
  al pulsar ▶ en el último vuelve al primero). `riverside_estate` muestra el calado en el instante de la barra.
- Las partículas se movían en celdas por fotograma (0,05): sobre celdas de 15 m, unos 2 píxeles, apenas avanzaban.
  Ahora la más rápida avanza unos 1,5 píxeles por fotograma en la pantalla (como mucho una celda), sea cual sea la
  rejilla. Una capa cuyo conjunto no tiene valores en el instante de la barra (fuera de sus instantes más de un paso)
  ya no muestra el más cercano: no se dibuja y su leyenda lo dice. La barra muestra junto a la hora cuánto falta o
  cuánto hace («in 46 h»).

### 15.9 Entrega M7a: viento entre edificios con OpenFOAM (2026-12-23, sin probar en una plataforma)

El diseño y lo hecho están en `docs/cfd_viento.md` (§11). En resumen:

- **fem_go_lib v0.32.0**: paquete `cfd` (un caso de OpenFOAM por dirección con 1 m/s a 10 m, guardado en una caché por
  su hash; cada instante de la previsión mezcla las dos direcciones vecinas) y `femgo job` de tipo `cfd_wind`;
  `fem.ReadSceneMeshes`.
- **Imagen `fem_runner_cfd`** sobre `opencfd/openfoam-run:2606` y el servicio de la CLI `osi4iot service fem_cfd on`;
  admin_api lo reparte por el pool `cfd` (desde el 2026-12-30, dentro de `fem_runner`: `docs/cfd_viento.md` §18).
- **Nodo FEM Runner de tipo `cfd_wind`**: edificios de OpenStreetMap, de un GeoJSON o de la escena glb de una
  diapositiva; el conjunto `cfd_wind` con `wind_1_75m` y `wind_10m`, que muestran las capas Field y Vectors.
- **riverside_estate**: la diapositiva *buildings*, con el viento alrededor de la nave y una alarma en su puerta.
- **M7b, primera parte (confort)**: `payload.cfd.comfort` mezcla los mismos casos con el clima de ERA5 del lugar
  (Open-Meteo) y deja el conjunto `cfd_comfort` con las clases de Lawson o NEN 8100 (`docs/cfd_viento.md` §12).
- **M7b, segunda parte (Cp como cargas)**: los edificios de `cfdLoadBuildings` guardan con sus casos el Cp de sus
  muros y cubiertas; el nodo FEM Runner (viewer o solve, *Loads of the wind of OpenFOAM*) y `geo.CfdPressureLoads`
  cargan con ellos un modelo FEM situado por su origen y rumbo (`docs/cfd_viento.md` §13).
- **M7b, ensayos del AIJ** (`docs/cfd_viento.md` §14): los casos H (edificio aislado) y C (9 cubos) del AIJ en
  `cfd/aij_test.go`; la rugosidad del suelo entre los edificios (`groundRoughness`, *Roughness z0 between the
  buildings*) acerca la velocidad a la altura de los peatones a la medida. Pendiente: los casos C a 0° con malla más fina.
- **M7b, relieve y escenas** (`docs/cfd_viento.md` §15): el terreno de un conjunto geo (`cfdTerrainSet`) cortando la
  malla de cada caso, llano hacia sus bordes; una lista de escenas glb geolocalizadas (`cfdScenes`), cada objeto sobre
  el terreno o a la cota de su origen; los objetos `cfd = ground` como suelo.
- **M7b, cubiertas** (`docs/cfd_viento.md` §16): las cubiertas de OSM y del GeoJSON (a un agua, dos aguas, cuatro
  aguas, piramidal, gambrel, mansarda, cúpula y bóveda) y los Cp de los objetos de las escenas, curvos o no, como
  cargas FEM.
- **M7b, cargas sobre edificios glb** (`docs/cfd_viento.md` §17): el modelo en las coordenadas de una escena
  (`cfdLoadScene`, `origin.scene`), `scene:<diapositiva>` en los edificios de las presiones y las láminas con aire por
  las dos caras.
