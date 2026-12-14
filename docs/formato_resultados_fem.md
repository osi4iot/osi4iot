# Formato de los resultados FEM: estados, historias, secuencias y combinaciones

Especificación, revisada el 2026-12-13. Las decisiones tomadas están en la sección 13 y el orden de trabajo en la
12. **Estado:** las entregas 1 a 6 están implementadas: el visor lee los Parquet con hyparquet y usa el JSON si no los hay.

## 1. Objetivo

Un solo formato para todos los análisis que enseña el visor y consultan los agentes: casos de carga lineales, cargas
móviles, dinámica lineal y no lineal, espectro de respuesta, combinaciones de todos ellos y modelos reducidos (ROM).
Debe servir para modelos grandes: los Parquet están en el bucket S3 (AWS o Garage) y cada lector descarga solo lo que
necesita.

## 2. Lo que ya existe

- El **JSON de resultados**: el que se sube a mano en el panel «3D Solids», y el que guardaba `fem.SaveToSlide` en versiones
  anteriores. Pipelines lo carga entero en memoria para convertirlo.
- Los **Parquet del formato 2**, que pipelines escribe a partir del JSON, con todo en filas con una columna `step`.
- El **servidor MCP `fem_results`**, que los lee de S3, y las **URLs firmadas** de admin_api para el navegador.

Esta especificación es el **formato 3**. Los conjuntos del formato 2 se convierten de nuevo al arrancar pipelines. Su
índice, que se llamaba `metadata.json`, pasa a ser `manifest.json`.

### Dos formas de entregar los resultados

| | **JSON** | **`.zip`** |
|---|---|---|
| Contenido | Un archivo, como hasta ahora (sección 7) | `manifest.json` y los Parquet (sección 10) |
| Para | Modelos pequeños, GiD, los gemelos que ya existen | Modelos grandes y programas que escriben Parquet |
| Qué hace pipelines | Lo convierte | Lo comprueba y completa lo que falte |

Las dos se cargan en el mismo sitio del panel «3D Solids» y terminan en el mismo conjunto de archivos del bucket. Los
lectores no saben de cuál viene.

## 3. Conceptos

| Concepto | Qué es | Ejemplos |
|---|---|---|
| **Estado** | Un campo completo que se multiplica por un coeficiente y se suma | Peso propio, nieve, un modo de vibración, una posición de la carga |
| **Historia** | Los coeficientes de varios estados a lo largo de un eje (normalmente el tiempo) | La respuesta modal a un sismo |
| **Secuencia** | Campos completos, uno por *step* | Un transitorio no lineal, las combinaciones de un cálculo con contacto |
| **Espectro** | Una regla cuadrática sobre estados, que da un máximo sin signo | CQC, SRSS, viento turbulento |
| **Combinación** | Factores sobre todo lo anterior, con un nombre | ELU 1 = 1,35·G + 1,5·Q |

Reglas:

1. **Hay una única lista de estados por modelo**, común a todas las mallas y a todos los resultados. El estado 3 es el
   mismo en `Disp_X` y en `Stress_Sx`, y tiene un solo coeficiente.
2. **Si un resultado no tiene la columna de un estado, ese estado le aporta cero** (la nieve a la temperatura).
3. Un conjunto puede tener estados, secuencias o ambos.
4. Estados, historias, secuencias, espectros y combinaciones comparten un único espacio de nombres, sin repetir. Un
   nombre tiene de 1 a 60 letras, cifras, `_` y `-`. El texto que ve el usuario va aparte, en `label`.
5. Donde se pide una combinación vale también el nombre de un estado, una historia o una secuencia: es ella sola, con
   factor 1.
6. **El nombre de un estado no dice de qué tipo es.** `Mode_1` puede ser una carga o una posición: así se han tenido que
   llamar en muchos archivos. El tipo sale de `kind` o, si falta, queda sin indicar; nunca se deduce del nombre.

## 4. Cómo se calcula un valor

En un punto *x* y un instante *t*, para una combinación:

```
lineal(x,t) = Σ γ_e · estado_e(x)                      estados
            + Σ γ_h · Σ_e q_he(t) · estado_e(x)        historias
            + Σ γ_s · secuencia_s(x,t)                 secuencias

con un espectro E:   r_max = lineal + |γ_E| · E(x)     r_min = lineal − |γ_E| · E(x)
```

- El orden es siempre: **primero se combinan las componentes y después se calculan los derivados** (von Mises, tensiones
  principales, módulo del desplazamiento). Nunca se suman valores derivados.
- Entre dos instantes se interpola linealmente, si el eje lo permite. Antes del primero y después del último se usa el
  del extremo.
- Dos historias o secuencias de la misma combinación comparten reloj: las dos deben ir a lo largo del tiempo.
- Si no se dice el instante, es el último, o el que indique `frame` en la combinación (desde 0).
- Los coeficientes son **los de la columna tal como está guardada**. Si los modos se normalizaron al escribirlos,
  `scale` guarda el divisor, solo como información.
- En los nodos de las mallas de símbolos (cargas y apoyos) solo se combinan los desplazamientos.

### Lo que no se puede superponer

- Un estado con `"fixed": true` es de referencia (un pretensado): su factor solo puede ser 1.
- Una secuencia con `"superposable": false` viene de un cálculo no lineal: solo puede ir sola y con factor 1.
- Un resultado con `"linear": false` que venga dado en los estados (el `Von_Mises` de un JSON externo) solo se muestra
  cuando actúa un único estado, multiplicado por el valor absoluto de su coeficiente, o en los steps de una secuencia.

En los demás casos el lector no da un número: dice por qué no puede.

## 5. Archivos del conjunto

```
femResParquet/
  manifest.json                              índice del conjunto; se escribe el último
  set_<hash>/
    mesh.parquet                             triángulos
    points.parquet                           datos de los puntos que solo necesita el dibujo (si hay)
    nodal_states_0001-0017.parquet           estados, resultados en nodos
    elem_states_0001-0017.parquet            estados, resultados en elementos
    nodal_results_0000-0011.parquet          secuencias, por rangos de steps (como en el formato 2)
    elem_results_0000-0011.parquet
    steps.parquet                            el eje de los steps y los extremos de cada uno (si hay secuencias)
    histories_0000-1999.parquet              coeficientes de las historias, por rangos de filas
```

Todos en zstd; los campos en `float32`. Las mallas y los steps empiezan en 0; los nodos, elementos, puntos de elemento y
estados, en 1.

### Estados: una columna por resultado y estado

| mesh | node | Disp_X__1 | Disp_X__2 | … | Disp_Y__1 | … |
|---|---|---|---|---|---|---|

- `elem_states` tiene `mesh, elem, point` en vez de `mesh, node`.
- Las columnas van agrupadas por resultado, con los desplazamientos primero: leer todos los estados de un resultado es
  leer un tramo seguido del archivo.
- Normalmente hay un solo archivo de cada tipo. Si pasa de unos 50 MB se reparte por rangos de estados, que es lo que
  indica el nombre.
- Máximo: 1.000 estados. Un archivo tiene como mucho 2.000 columnas de resultados, para que su índice interno, que todo
  lector descarga, siga siendo pequeño; con más, se reparte también por rangos de estados.

Con los resultados de `Portico_biempotrado_Yolo` (10 posiciones de la carga), estos archivos ocupan unos 0,5 MB frente a
los 9 MB del JSON. Combinar dos estados en un modelo sintético 100 veces mayor cuesta 9,5 ms con esta disposición y
129 ms con la columna `step`.

### Secuencias: una columna por resultado y una fila por step

Sin cambios respecto al formato 2. Todas las secuencias del conjunto comparten la numeración de los steps, y un bloque
interno (*row group*) nunca mezcla dos secuencias.

**No hay límite de steps.** Lo que se limita es el tamaño de cada archivo (unos 50 MB): a más steps, más archivos.

`steps.parquet` tiene una fila por step: `step, value` (el tiempo u otro eje), `label` y el mínimo y el máximo de cada
resultado, `Disp_X__min` y `Disp_X__max`, para la escala de colores. Así el índice no crece con el número de steps.

### Historias

Una historia **no son campos**: son solo los coeficientes de los estados en cada instante. Los campos completos, uno por
step, son las secuencias.

`histories_0000-….parquet`: `history, frame, value` (el tiempo u otro eje) y `c__1 … c__n` en `float64`, una por estado.
Nulo: la historia no actúa sobre ese estado. Con 12 modos y 2.000 instantes son 24.000 números. **Tampoco hay límite de
instantes**: se guardan todos, y a partir de unos 50 MB se reparten en varios archivos, numerados por filas.

### Datos para dibujar

Son los que hoy solo están en el JSON. Con ellos el visor deja de necesitarlo:

| Dato del JSON | Dónde va |
|---|---|
| `localX` | `mesh.parquet`: `local_x, local_y, local_z` de cada triángulo |
| `edges` | `mesh.parquet`: columna entera `edges` de cada triángulo, solo si hace falta: qué lados suyos son aristas de un elemento (1, del primer vértice al segundo, + 2, del segundo al tercero, + 4, del tercero al primero). Sin ella, los tres |
| `rings`, `labelOf`, `lifts`, `axisShift`, `diagram.offsets` | `points.parquet`: `mesh, node` y una columna por dato o componente |
| `labels`, `barAxes`, `symbols`, `diagram.field`, `.scale` y `.fixed` | `manifest.json`, en su malla |

**Numeración.** Los nodos y los elementos se numeran desde 1 en el Parquet (`node`, `elem`) y en el visor. En el modelo
JSON de `go.fem` son índices, desde 0: el nodo 0 del modelo es el nodo 1 del visor.

**Giro.** `metadata.spin` (`{at, axis, speed}`, en los ejes del glTF y en rad/s) es el de un cuerpo de revolución con la
carga `spin`: el visor lo dibuja girando, despacio.

## 6. `manifest.json`

Ejemplo abreviado, con la estática, un sismo en el tiempo y otro por espectro:

```json
{
  "type": "osi4iot-fem-results",
  "format": 3,
  "path": "set_41b4da5fd92b",
  "fileName": "portico_res.json",
  "date": "2026-12-13T16:21:00.000Z",
  "resultFields": [
    { "resultName": "Disp_X", "units": "m", "location": "nodes" },
    { "resultName": "Stress_Sx", "units": "Pa", "location": "elements" },
    { "resultName": "Von_Mises", "units": "Pa", "location": "elements",
      "derived": { "rule": "vonMises", "of": { "xx": "Stress_Sx", "yy": "Stress_Sy", "xy": "Stress_Txy" } } }
  ],
  "deformationFields": ["Disp_X", "Disp_Y", "Disp_Z"],
  "states": [
    { "id": 1, "name": "G", "label": "Peso propio", "kind": "load" },
    { "id": 2, "name": "Q", "label": "Sobrecarga", "kind": "load" },
    { "id": 3, "name": "S", "label": "Nieve", "kind": "load" },
    { "id": 4, "name": "T", "label": "Temperatura", "kind": "load" },
    { "id": 5, "name": "mode_1", "label": "Modo 1", "kind": "vibration", "frequency": 2.31, "scale": 1.0 },
    { "id": 6, "name": "mode_2", "label": "Modo 2", "kind": "vibration", "frequency": 7.84, "scale": 1.0 },
    { "id": 7, "name": "residual_x", "label": "Corrección estática X", "kind": "correction" }
  ],
  "histories": [
    { "name": "El_Centro", "label": "El Centro 1940", "axis": "time", "units": "s", "states": [5, 6, 7],
      "firstRow": 0, "frames": 2000, "interpolate": true, "duration": 20, "loop": false }
  ],
  "spectra": [
    { "name": "EC8_x", "label": "Espectro EC8, X", "states": [5, 6], "rule": "CQC", "damping": 0.05,
      "directions": [{ "name": "x", "factor": 1, "peaks": [0.0312, -0.0021] }] }
  ],
  "sequences": [],
  "combinations": [
    { "name": "ELU_1", "label": "1,35·G + 1,5·Q + 0,75·S", "factors": { "G": 1.35, "Q": 1.5, "S": 0.75 } },
    { "name": "sismica_t", "label": "G + 0,3·Q + El Centro", "factors": { "G": 1, "Q": 0.3, "El_Centro": 1 } },
    { "name": "sismica_E", "label": "G + 0,3·Q ± E", "factors": { "G": 1, "Q": 0.3, "EC8_x": 1 } }
  ],
  "defaultCombination": "ELU_1",
  "ranges": { "ELU_1": { "Disp_X": [-0.0021, 0.0034] } },
  "meshes": [],
  "files": {
    "mesh": { "name": "mesh.parquet", "bytes": 16072 },
    "states": [{ "first": 1, "last": 7, "nodal": { "name": "nodal_states_0001-0007.parquet", "bytes": 184815 } }],
    "steps": [],
    "histories": [{ "first": 0, "last": 1999, "name": "histories_0000-1999.parquet", "bytes": 130000 }]
  },
  "warnings": []
}
```

- **`type`** distingue este índice del `manifest.json` de los `.zip` de datos del visor (`osi4iot-viewer-data`).
- **`states[].kind`**: `load`, `position`, `vibration`, `correction`, `buckling`, `pod` u `other`. Sirve para agruparlos
  en el visor y explicarlos al agente; no cambia el cálculo. Los de pandeo no se combinan por defecto con los demás,
  porque su amplitud es arbitraria.
- **`position`** lleva además `at`: un número (la posición a lo largo de un recorrido) o `[x, y]`. Con un recorrido, el
  lector puede obtener una posición intermedia interpolando entre los dos estados vecinos.
- **`ranges`**: mínimo y máximo de cada resultado en cada combinación, para la escala de colores. No se pueden deducir de
  los de cada estado. Los calcula pipelines; con una historia, sobre un máximo de 200 instantes.
  Si llevaría demasiado tiempo calcularlos, faltan, y el lector los calcula.
- **`resultFields[].states`**: los estados que tienen columna de ese resultado, cuando no son todos. En los demás es cero.
- **`histories[].firstRow`** es la fila en que empieza en los archivos de historias.
- **`files`**: los archivos con sus rangos y tamaños. Los de steps llevan además `groups`, los steps de cada bloque.
- **`warnings`**: lo que pipelines no entendió o tuvo que suponer, para enseñarlo en el visor.
- Los demás metadatos del JSON (`axes`, `deformationSigns`, `model`, `legend`…) se conservan tal cual.
- Un lector ignora los campos que no conoce: los opcionales se podrán añadir sin cambiar `format`.

### Secuencias

```json
{ "name": "impacto", "label": "Impacto", "axis": "time", "units": "s", "first": 0, "last": 39,
  "interpolate": true, "superposable": false, "duration": 8, "loop": true }
```

`first` y `last` son steps. Los valores del eje y los nombres de los casos están en `steps.parquet`.

| `axis` | `value` | `interpolate` por defecto |
|---|---|---|
| `time` | tiempos | sí |
| `loadFactor` | factores de carga | sí |
| `parameter` | el valor de un parámetro (posición, espesor) | sí |
| `frequency` | frecuencias | no |
| `case` | no hay; cada step tiene su nombre en `label` | no, nunca |
| `envelope` | no hay; dos steps, `min` y `max` | no, nunca |

Con `loadFactor` la animación avanza **por step**, no por el valor: en un pandeo con salto o en una curva de capacidad el
factor sube y baja. Buscar un factor da el primer step en que se alcanza.

`case` es para los cálculos no lineales, en los que cada combinación se resuelve entera. `superposable` es `false` si no
se indica.

### Espectros

Con *pᵢ* el máximo del coeficiente del modo *i* (`peaks`) y φᵢ su campo:

```
E_d(x) = √( Σᵢ Σⱼ ρᵢⱼ · pᵢ · pⱼ · φᵢ(x) · φⱼ(x) )
```

- `rule`: `CQC` (ρ se calcula con `damping` y las frecuencias de los estados, que son obligatorios), `SRSS` (ρ es la identidad) o `matrix` (ρ se da en
  `matrix`; sirve para las covarianzas del viento turbulento).
- `directionRule`: `SRSS` (por defecto) o `30%`, cuando hay varias direcciones.
- `factor` de cada dirección multiplica su respuesta. Con `SRSS`, E = √(Σ E_d²); con `30%`, la mayor de E_d + 0,3·Σ de las otras.
- `E` no tiene signo. Los derivados no se calculan con espectros: los máximos de las componentes no ocurren a la vez.
  Tampoco con una secuencia de eje `envelope`, por lo mismo.
- Una combinación tiene un espectro como mucho. Puede llevar también estados e historias.
- El signo del factor elige el extremo que se muestra: `"EC8_x": 1` es lineal + E, y `"EC8_x": -1`, lineal − E.

### Resultados derivados

`derived.rule` es una de una lista cerrada, sin fórmulas libres: `vonMises`, `principalMax`, `principalMid`, `principalMin`,
`magnitude`, y `planeMax` y `planeMin`, los valores principales en un plano (`xx`, `yy`, `xy`): N1 y N2 de una lámina, S1 y S2 de un sólido 2D.
`principalMax`, `principalMid` y `principalMin` son S1 ≥ S2 ≥ S3 de un sólido 3D o de revolución. Las componentes que falten en `of` valen cero. El valor sale de las componentes guardadas. Si estas están
suavizadas en los nodos, puede diferir algo del von Mises calculado en los puntos de Gauss.

Dos propiedades opcionales más de un resultado:

- `hidden: true`: solo sirve de componente de otros. Ni el visor ni el servidor MCP lo ofrecen.
- `vector: { "kind", "of" }`: el visor lo dibuja además con flechas. `force` y `moment` (`x`, `y`, `z` en los ejes del
  modelo) ponen una flecha en cada nodo con valor; el momento lleva dos puntas. `principalMax` y `principalMin` (`xx`,
  `yy`, `xy` en los ejes locales de cada elemento, que la malla debe tener) ponen una flecha doble en cada elemento, en su
  dirección principal: hacia fuera en tracción y hacia dentro en compresión.

### Nombres de los resultados

El mismo resultado se llama igual venga de `go.fem` o de GiD. La comilla indica los ejes locales de cada elemento.

| Resultado | Qué es |
|---|---|
| `Disp_X`, `Disp_Y`, `Disp_Z`, `Disp_Magnitude` | Desplazamientos y su módulo |
| `Shell_Nx'`, `Shell_Ny'`, `Shell_Nxy'`, `Shell_Qx'`, `Shell_Qy'` | Esfuerzos de membrana y cortantes |
| `Shell_Mx'`, `Shell_My'`, `Shell_Mxy'` | Momentos |
| `Shell_N1` ≥ `Shell_N2`, `Shell_M1` ≥ `Shell_M2` | Valores principales, calculados, con su dirección |
| `Shell_Top_Von_Mises`, `Shell_Bottom_Von_Mises` | von Mises en cada cara |
| `Stress_Sx`, `Stress_Sy`, `Stress_Sz`, `Stress_Txy`, `Stress_Tyz`, `Stress_Tzx` | Tensiones de los sólidos |
| `Stress_S1` ≥ `Stress_S2` ≥ `Stress_S3`, `Von_Mises` | Tensiones principales y von Mises de los sólidos, calculados |
| `Axial_Force`, `Shear_Y`, `Shear_Z`, `Torsion`, `Bending_Moment_Y`, `Bending_Moment_Z` | Esfuerzos de las barras, con su diagrama |
| `Beam_Max_Sx`, `Beam_Max_Txy`, `Beam_Max_Txz`, `Beam_Max_Von_Mises` | Solo de GiD: tensiones máximas en cada sección de las barras |
| `Reactions`, `M_Reactions` | Solo de GiD: fuerzas y momentos de reacción, con flechas |

El visor entiende los nombres anteriores (`Shell_Mx`, `Mx'`, `Displacements`, `Shell_Von_Mises`) en las diapositivas
guardadas y en lo que pide un agente.

## 7. Cambios en el JSON de entrada

Todos son **opcionales**, dentro de `metadata`. Un JSON actual sigue valiendo sin tocarlo. Las claves
`<Resultado>__1 … __N` de `modalValues` no cambian: lo que se añade es qué es cada número.

```json
{
  "metadata": {
    "version": 2,
    "states": [
      { "id": 1, "name": "G", "label": "Peso propio", "kind": "load" },
      { "id": 2, "name": "mode_1", "kind": "vibration", "frequency": 2.31 }
    ],
    "histories": [
      { "name": "El_Centro", "axis": "time", "units": "s", "states": [2],
        "values": [0, 0.02, 0.04], "coefficients": [[0], [0.0012], [0.0047]] }
    ],
    "sequences": [
      { "name": "impacto", "axis": "time", "units": "s", "entries": [3, 42], "values": [0, 0.001] }
    ],
    "combinations": [
      { "name": "sismica_t", "factors": { "G": 1, "El_Centro": 1 } }
    ],
    "defaultCombination": "sismica_t"
  }
}
```

- `states[].id` es el número *k* de `__k`.
- `sequences[].values` son los valores del eje y `sequences[].labels`, en los casos sueltos, sus nombres: uno por step.
- `sequences[].entries` son el primer y el último *k* de la secuencia.
- Un *k* no puede ser a la vez estado y step.
- `spectra` y `resultFields[].derived` se escriben igual que en `manifest.json`.

### Si faltan

Para los JSON actuales, los de GiD y los 83 ejemplos, pipelines lo deduce en este orden:

1. Hay `animation`, no es de tipo `mode`, y cada fotograma es exactamente una entrada, en orden: **una secuencia**, con
   los tiempos o factores de carga de la animación. Esto cubre los transitorios directos y las trayectorias de carga.
2. Hay `animation` de otro tipo (un modo que vibra, un transitorio modal): **estados y una historia**, `animation`.
3. No hay `animation`: **estados** `state_1 … state_N`.

Además:

- `defaultModalValues` pasa a ser la combinación `default`. Si difiere entre resultados se toma el de los desplazamientos
  y se deja un aviso.
- Si lo que se declara no se puede usar (un nombre repetido, un *k* sin explicar), no se usa nada de ello: se deduce todo
  como aquí y se deja un aviso. Los resultados no se pierden.
- Un resultado llamado `Von_Mises`, o que contenga `mises` (`VonMises_top`), se marca `"linear": false` cuando hay más de un estado, salvo que el JSON traiga `"linear": true` (los modelos reducidos).

`Portico_biempotrado_Yolo_res.json` entra en el caso 3: diez estados, sin tocar el archivo. Añadiendo `kind: "position"`
y `at`, el visor podría mover la carga por sí solo.

### Archivos de GiD

Se eligen juntos `<proyecto>.post.msh` y `<proyecto>.post.res`. El navegador los sube en un `.zip`, para que lleguen a
la vez y sean una sola versión, y pipelines los convierte directamente a Parquet. También vale un `.zip` ya hecho.

- Van siempre a un **modelo FEM** de la diapositiva. Si no tiene archivo 3D, o el que tiene salió de GiD, pipelines pone
  el de los resultados (`gid_<hash>.glb`). El que haya puesto el usuario no se cambia.
- Si no se pueden convertir, `femResParquet/error.json` dice por qué y el visor lo enseña. Se conservan los anteriores en
  el bucket, pero no se muestran.

- **Cada análisis con un solo step es un estado de carga independiente.** GiD los escribe como combinaciones porque el
  programa pide definir una por caso de carga, pero aquí son los ingredientes que el pipeline combina después.
- El nombre del análisis (`Mode_1`, `LoadA`) es el del estado.
- Un análisis con varios steps es una secuencia.
- El **tipo** del estado no se deduce del nombre.
- **Elementos:** barras (2 o 3 nodos), triángulos (3, 6), cuadriláteros (4, 8, 9), tetraedros (4, 10), hexaedros (8, 20,
  27), prismas (6, 15, 18) y pirámides (5, 13), también mezclados en un modelo: cada malla de GiD es una del visor, con
  solo sus resultados. Los resultados están en los nodos o en los puntos de Gauss de GiD (o en otros cuyas coordenadas
  estén en el archivo), que se llevan a los nodos del elemento. Si no se sabe dónde están, se toma la media del elemento, con
  un aviso. Los elementos de un punto (cargas y apoyos) no se dibujan. Los archivos binarios (`.post.bin`, `.post.h5`) se
  rechazan: hay que exportar en texto.
- **Sólidos:** se dibujan sus caras exteriores.
- **Barras:** se dibujan como en `go.fem`: un prisma fino (el archivo no dice la sección), una malla `_<esfuerzo>-<malla>` con
  el diagrama de cada esfuerzo y los ejes de `Beams//Local_Axes`. Tienen tantas secciones como puntos de Gauss con los
  extremos incluidos (hasta 21). Los signos son los del archivo, y los momentos se dibujan en el lado traccionado.
- **Mallas:** GiD repite en mallas aparte los elementos que tienen cargas o apoyos. Las que son copia se descartan, y también
  las que solo son caras o aristas de otros elementos y no tienen resultados propios.
- **Resultados `…_2`:** RamSeries escribe así los del segundo tipo de elemento: los cables después de las vigas, las
  membranas después de las láminas. Se unen en un solo resultado. Los que son cero en todo un tipo y no en el otro (los
  momentos de un cable) no se le ponen. Uno que repite a otro en los mismos sitios se descarta.
- **Energías:** el valor del modelo, que viene en un solo nodo, se pone en todos.
- **Sólidos, resultados:** las tensiones principales y el von Mises se calculan siempre de las seis componentes.
- **Qué se guarda de las láminas:** solo los resultados de la tabla de la sección 6. Se dejan fuera los giros, las
  tensiones sueltas, Tresca, Rankine, las energías y las demás reacciones. Un resultado que no es de las láminas de
  RamSeries (una temperatura) se guarda con el nombre de su componente.
- **N1, N2, M1 y M2** se calculan siempre de sus componentes: algunas versiones de RamSeries escriben 1 en `NI` y `MI`.
- **Ejes locales:** los de `Shells//Local_Axes` (ángulos de Euler z-x-z) van a `mesh.parquet`, para las direcciones
  principales.
- **von Mises:** con un solo estado, el del archivo. Con varios, si las tensiones traen sus 6 componentes, se calcula
  después de combinar (`derived`), con ellas ocultas. Si solo traen `Sx Sy Sz` (pasa en muchas exportaciones de
  RamSeries), no se puede: queda el del archivo, válido para un estado solo, y un aviso.
- Los conjuntos convertidos antes de estos nombres se convierten de nuevo al arrancar pipelines (`source.reader`).
- **Nodos sin valor:** quedan vacíos, salvo las reacciones, que son 0 donde no hay apoyo.
- **Modelo 3D:** sale de las mismas mallas, con los vértices en el orden que piden los resultados.

## 8. Las combinaciones, desde el pipeline

En un proyecto real las combinaciones las escribe el pipeline, en `femResultsModalValues` del mensaje de `dtm2sim`. El
campo admite tres formas:

```json
{ "femResultsModalValues": { "G": 1.35, "Q": 1.5, "S": 0.75 } }
```

1. **Por nombre** (nueva): el coeficiente de cada estado. Los que no se nombran valen 0.
   También vale el nombre de un espectro, con el signo como extremo, o el de una envolvente, sola: `{"envelope": 1}`
   es el máximo y `{"envelope": -1}`, el mínimo.
2. **Por orden** (nueva): una lista con los coeficientes de los estados, `[1.35, 1.5, 0.75]`.
3. **`[malla][resultado][estado]`**, la de los gemelos actuales, que sigue funcionando igual.

Una **historia entera** va en un solo mensaje cuando cabe (NATS admite 1 MB), y el visor la reproduce:

```json
{ "femResultsHistory": { "name": "El_Centro", "axis": "time", "units": "s", "states": ["mode_1", "mode_2"],
  "values": [0, 0.02], "coefficients": [[0, 0], [0.0012, 0.0003]], "base": { "G": 1, "Q": 0.3 } } }
```

`base` son los coeficientes constantes que la acompañan. Las historias más largas, o las que deben quedar guardadas, van
en los archivos del conjunto. Las combinaciones de `manifest.json` son opcionales: las usan los programas que ya las
traen, como `go.fem`, y el servidor MCP.

**ROM.** Los estados `pod` son campos extraídos de varios cálculos completos. Si se extraen con todos los resultados a la
vez, comparten coeficientes y cumplen la regla 1. Los coeficientes llegan con este mismo mensaje: el formato no
necesita nada más. En `go.fem`, `fem.ReducedModel` saca los campos de varios cálculos, también no lineales, y
`fem.ReducedCoefficients` interpola los coeficientes entre ellos (por nombre, forma 1). También puede darlos una red ONNX
del pipeline, entrenada con la tabla `rom.cases` (en orden, forma 2).

## 9. Lectores

### Servidor MCP `fem_results`

Las herramientas actuales siguen funcionando igual con `params`. Se añade:

- **`describe-results`**: qué estados, historias, secuencias y combinaciones hay, con sus nombres, y los resultados.
- En las herramientas de valores, parámetros opcionales: `combination` (un nombre) o `coefficients` (por nombre), y `at`
  (un valor del eje), `step` (desde 1) o `case` (el nombre de un caso).
- **`over`**: busca en todos los instantes (`time`) o en todas las combinaciones (`combinations`), y devuelve también
  **cuándo o en cuál** se produce. Responde a «¿cuándo es máxima la tensión?» y a «¿qué combinación es la peor?».

Las respuestas dicen siempre el instante o el caso al que corresponden. Con una historia muy larga sobre un modelo grande
mira primero algunos instantes y después los que rodean al mejor, y lo dice. Con un espectro se miran los
dos extremos, y el valor en un nodo o un elemento son dos: máximo y mínimo.

### Visor

- **Estados:** descarga todas las columnas del resultado que se muestra y de los desplazamientos, una vez. Cambiar de
  combinación o mover un control solo cambia coeficientes.
- **Historias:** la barra de animación recorre sus instantes, sin descargar nada más.
- **Espectros y envolventes:** la barra tiene dos posiciones, `min` y `max`. Un resultado derivado no se muestra, y se
  dice por qué. El espectro necesita los Parquet: con el JSON se muestra la parte lineal y se avisa.
- **Secuencias:** carga el rango del step actual y el siguiente.
- Lo que se muestra es la **combinación que escribe el pipeline** (sección 8). Hasta que llega el primer mensaje, la de
  `defaultCombination`. El visor no tiene un editor de combinaciones.
- Si no hay Parquet y los resultados llegaron como JSON, usa el JSON como hasta ahora.

Las cuentas de la sección 4 se hacen en tres sitios. pipelines y el servidor MCP usan **el mismo archivo**,
`fem_content.go`, y una prueba comprueba que no difieren. El visor, que está en TypeScript, pasará los mismos casos de
prueba.

### Símbolos de cargas y apoyos

Una malla de símbolos puede llevar `"of": ["S"]`: sus flechas solo se ven cuando ese estado actúa. Sin `of`, siempre. En
la primera entrega las flechas de las reacciones no se recalculan al cambiar de combinación: se ocultan si no
corresponden a la que se muestra.

## 10. El `.zip` de resultados

```
resultados.zip
  manifest.json
  mesh.parquet
  points.parquet                        si hay
  nodal_states_0001-0017.parquet
  elem_states_0001-0017.parquet
  nodal_results_0000-0011.parquet       si hay secuencias
  elem_results_0000-0011.parquet
  steps.parquet                         si hay secuencias
  histories_0000-1999.parquet           si hay historias
  model.glb                             opcional: el modelo 3D de las mallas
```

- Son los archivos de la sección 5, sin la carpeta `set_<hash>`, que la pone pipelines.
- En su `manifest.json` son obligatorios `type`, `format`, `resultFields`, `meshes`, `files` y los estados o secuencias
  que haya; `deformationFields`, si el modelo se mueve. `path`, `fileName`, `date`, `ranges`, los tamaños de los archivos
  y los `groups` de los steps los escribe pipelines. Los `warnings` del programa se conservan (20 como mucho).
- El índice de los steps va en `files.stepIndex`. Le bastan `step`, y `value` o `label` según el eje: los extremos de cada
  resultado los calcula pipelines.
- **Tipos:** `INT32` los identificadores, `FLOAT` los campos, `DOUBLE` los valores de los ejes y los coeficientes, y texto
  los nombres de los casos. Columnas simples, sin listas. Compresión zstd, snappy, gzip, brotli o ninguna.
- **Filas:** en el orden de step, malla y nodo (o elemento y punto), todas y sin saltos. Solo tienen filas las mallas con
  resultados de ese tipo. Los nombres de los archivos son libres: pipelines les pone los del conjunto.
- **`model.glb`:** un `femObject` por malla, con su nombre y en su orden, y los tres vértices de cada triángulo sin
  índices. Con él, los resultados van a un modelo FEM de la diapositiva, como los de GiD. Sin él, son de los objetos que
  ya tenga el modelo en que se cargan.
- pipelines comprueba, antes de sustituir los resultados anteriores: nombres de archivo, columnas y tipos, número y orden
  de las filas, y que todo lo que se nombra existe. Si algo falla, se conservan los anteriores y el panel dice qué es.
- No hace falta respetar los tamaños de archivo y de bloque recomendados, pero de ellos depende que el visor cargue con
  fluidez. Si se alejan mucho, pipelines deja un aviso.
- En las secuencias conviene que cada *row group* empiece en un step, y que los de nodos y los de elementos tengan los
  mismos. Si no, el visor descarga algunos dos veces, y también se avisa.
- El `.zip` original se guarda igual que hoy el JSON: se puede descargar, se copia al duplicar la diapositiva y cuenta
  entre los resultados que se conservan.
- **No hay JSON de respaldo.** Estos resultados solo se ven cuando el visor lea Parquet, y en plataformas con la ruta
  pública al bucket. Por eso llega después del visor.
- `fem.SaveToSlide` guarda **siempre** este mismo conjunto, sin JSON. Pipelines lo escribe y lo deja en el bucket, en
  `digitalTwin_<id>/femIncoming/<carpeta>/` (`model.glb`, `results.zip`, `manifest.json` y los Parquet), y admin_api lo
  comprueba y lo copia a su sitio: el modelo y sus resultados cambian juntos y se leen en cuanto se guardan, sin
  convertir nada después. El `.glb` y el `.zip` pueden ocupar hasta 2 GB entre los dos.

## 11. Lo que queda fuera

- Mallas que cambian durante el cálculo (remallado). Las fases constructivas sí caben: valores nulos en lo que todavía no
  existe.
- Velocidades y aceleraciones como resultados. Tienen la forma de los modos, pero con las derivadas de los coeficientes.
- Combinar dos espectros en una misma combinación.
- Fatiga, recuento de ciclos y otros resultados que dependen de toda la historia.

## 12. Entregas

| | Contenido | Servicios |
|---|---|---|
| **1** (hecha) | Formato 3 con estados, secuencias, historias y combinaciones lineales; derivados; datos de dibujo | pipelines, MCP y las comprobaciones de admin_api |
| **1b** (hecha) | Lector de los archivos de texto de GiD | pipelines |
| **2** (hecha) | El visor lee el formato 3 y las combinaciones por nombre e historias de los mensajes; subida de los archivos de GiD | frontend, admin_api, pipelines |
| **3** (hecha) | Subida del `.zip` y escritura directa desde `go.fem` | admin_api, frontend, pipelines |
| **4** (hecha) | `go.fem` exporta juntos los casos de carga, los modos y sus historias; ejemplo nuevo | pipelines, ejemplos, y ajustes en frontend y admin_api |
| **5** (hecha) | Espectro y envolventes; ejemplo nuevo | pipelines, MCP, frontend, ejemplos |
| **6** (hecha) | ROM desde `go.fem`; ejemplo nuevo | pipelines, ejemplos, y los tipos y la ayuda en frontend |

**Entrega 5.** En `go.fem`, un análisis `spectrum` en `superposition.dynamics` da los modos y su espectro, y
`superposition.envelope` añade la envolvente de las combinaciones: las dos últimas entradas del archivo, calculadas con
todos los instantes guardados y los dos extremos de los espectros. El ejemplo es la diapositiva 85. Comprobado: el espectro
que sale de los estados es el del análisis `spectrum` de `go.fem` (CQC y SRSS; direcciones por SRSS y 30 %), la
envolvente es la de las combinaciones una a una, y pipelines y el visor dan los mismos números.

**Entrega 6.** `fem.ReducedModel(casos, opciones)` calcula la misma malla con varios valores de sus parámetros y escribe
los campos `pod_1`, `pod_2`… que dan todos esos resultados; cada caso es una combinación del archivo.
`fem.ReducedCoefficients(rom, parámetros)` da los coeficientes de un mensaje (`images/pipelines/fem/FORMAT.md`, §11.0b).
Los parámetros no pueden cambiar la malla ni salirse de los de los casos. El ejemplo es la diapositiva 86: una lámina que
se dobla y se torsiona, con 25 cálculos no lineales. Comprobado con dos cálculos que no están entre los casos: el
desplazamiento vertical difiere como mucho un 0,11 % y el von Mises, un 0,45 %.

**Ejemplo de la entrega 4:** un pórtico con peso propio, sobrecarga, nieve, temperatura, viento y un sismo en el tiempo.
Es la diapositiva 84 de `digital_twin_examples/examples_fem`: sus controles son los factores, y el nodo solo envía
`femResultsModalValues` o `femResultsHistory`, por nombre.

En `go.fem` se pide con `options.superposition` de `fem.ToViewer` (`images/pipelines/fem/FORMAT.md`, §11.0):

- Los desplazamientos impuestos no son de ningún caso: van en un estado propio, `imposed`, con factor 1.
- Antes de escribir los estados se compara su suma con el cálculo de todas las cargas juntas. Lo que no es lineal se rechaza.
- `Von_Mises` (sólidos) y `Disp_Magnitude` van como derivados y sin valores en el JSON. Si el JSON no se llega a
  convertir, el visor no los ofrece. El von Mises de las láminas no se da, porque haría falta guardar las tensiones de
  sus caras.

**Comprobaciones:**

- Una combinación estática da lo mismo que calcular el pórtico con esas cargas juntas, con una diferencia relativa menor
  que 10⁻⁵.
- La gravedad más el sismo coinciden con el transitorio directo, dentro del error de los modos omitidos, que se mide con
  y sin la corrección estática. Medido con 2 modos en un pórtico: con sismo horizontal, el error en los momentos es del
  0,26 % con corrección y del 0,46 % sin ella; con sismo vertical, del 0,24 % y del 0,61 %.
- Un mismo modelo entregado como JSON y como `.zip` da los mismos valores.
- Los 83 ejemplos y `Portico_biempotrado_Yolo` dan los mismos valores que con el formato 2.

## 13. Decisiones tomadas (2026-12-13)

1. **Un solo coeficiente por estado**, común a todos los resultados. Se sigue aceptando el mensaje antiguo, que permite
   que difieran.
2. **Hasta 1.000 estados.**
3. **Sin límite de steps ni de instantes.** Se limita el tamaño de cada Parquet, no su número.
4. **«Estado»** es lo que antes se llamaba «modo». «Modo» queda solo para los de vibración y pandeo.
5. Los resultados se entregan como **JSON o como `.zip`** con `manifest.json` y los Parquet.
