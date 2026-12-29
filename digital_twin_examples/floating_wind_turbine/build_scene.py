"""Builds scenes/turbine.glb, the 3D scene of the slide turbine, from the model of the turbine made in Blender for OSI4IOT
(eolic_tower_yellow.glb, not in the repository):

    python3 build_scene.py <eolic_tower_yellow.glb>

It is needed only to change the scene: the result is in the repository. In metres, y up, x to the east and z to the
south; the origin of every object is the centre of the platform at the still water level, so that one position and one
quaternion move them all (customAnimation in a message of the pipeline):

    Main_column, Tower, Column_1..3, Braces   assets, assetPartIndex 1 to 6
    Mooring                                   the first metres of the three lines
    Nacelle                                   turned to the wind too; the rotor turns by itself, 12 rpm at factor 1
    Gauge_1..4, Motion_unit, Anemometer         sensors
    Sea                                       a swell of 10 s and 1 m of amplitude: two shapes in quadrature, so its height
                                              is its scale y, its direction its quaternion and its period its speed
"""

import io
import json
import math
import os
import struct
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SCALE = 4.218  # the model has 6.84 between the axis and those of the columns: 28.87 m in the OC4 semisubmersible
ROTOR_SCALE = 63 / 14.17  # the blades, to the 126 m of rotor of the NREL 5 MW
DECK, HUB = 10.0, 90.0
SEA_RADIUS, SEA_LENGTH, SEA_PERIOD = 190.0, 95.0, 10.0
COMPONENTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz)


def rotate(q, v):
    n = math.sqrt(sum(c * c for c in q))
    q = [c / n for c in q]
    x, y, z, _ = qmul(qmul(q, (*v, 0)), (-q[0], -q[1], -q[2], q[3]))
    return (x, y, z)


class Source:
    def __init__(self, path):
        with open(path, "rb") as fh:
            data = fh.read()
        size = struct.unpack("<I", data[12:16])[0]
        self.g = json.loads(data[20:20 + size])
        self.bin = data[28 + size:]
        self.nodes = {n["name"]: n for n in self.g["nodes"]}

    def read(self, index):
        a = self.g["accessors"][index]
        v = self.g["bufferViews"][a["bufferView"]]
        k = COMPONENTS[a["type"]]
        fmt = {5126: "f", 5123: "H", 5125: "I"}[a["componentType"]]
        values = struct.unpack_from(f"<{a['count'] * k}{fmt}", self.bin, v.get("byteOffset", 0) + a.get("byteOffset", 0))
        return [values[i:i + k] for i in range(0, len(values), k)]

    def image(self, name):
        for i in self.g["images"]:
            if i["name"] == name:
                v = self.g["bufferViews"][i["bufferView"]]
                return Image.open(io.BytesIO(self.bin[v.get("byteOffset", 0):][:v["byteLength"]]))
        raise KeyError(name)

    def mesh(self, name):
        """(positions, normals, uvs, triangles) of a node, in its own axes."""
        p = self.g["meshes"][self.nodes[name]["mesh"]]["primitives"][0]
        a = p["attributes"]
        return (self.read(a["POSITION"]), self.read(a["NORMAL"]), self.read(a["TEXCOORD_0"]),
                [i[0] for i in self.read(p["indices"])])


class Glb:
    def __init__(self):
        self.doc = {"asset": {"version": "2.0", "generator": "floating_wind_turbine/build_scene.py"}, "scene": 0, "extensionsUsed": ["KHR_materials_specular"],
                    "scenes": [{"nodes": []}], "nodes": [], "meshes": [], "materials": [], "textures": [], "images": [],
                    "samplers": [{"magFilter": 9729, "minFilter": 9987}], "animations": [], "accessors": [],
                    "bufferViews": [], "buffers": []}
        self.data = bytearray()
        self.materials = {}

    def view(self, raw, target=None):
        self.data += b"\0" * (-len(self.data) % 4)
        v = {"buffer": 0, "byteOffset": len(self.data), "byteLength": len(raw)}
        if target:
            v["target"] = target
        self.data += raw
        self.doc["bufferViews"].append(v)
        return len(self.doc["bufferViews"]) - 1

    def accessor(self, rows, type_, fmt="f", target=34962, limits=False):
        flat = [c for r in rows for c in r]
        a = {"bufferView": self.view(struct.pack(f"<{len(flat)}{fmt}", *flat), target), "count": len(rows), "type": type_,
             "componentType": {"f": 5126, "I": 5125, "H": 5123}[fmt]}
        if limits:
            # as they are written, in single precision
            single = [struct.unpack("<f", struct.pack("<f", c))[0] for c in flat]
            k = len(rows[0])
            a["min"] = [min(single[i::k]) for i in range(k)]
            a["max"] = [max(single[i::k]) for i in range(k)]
        self.doc["accessors"].append(a)
        return len(self.doc["accessors"]) - 1

    def texture(self, image, fmt, **options):
        raw = io.BytesIO()
        image.save(raw, fmt, **options)
        self.doc["images"].append({"bufferView": self.view(raw.getvalue()), "mimeType": f"image/{fmt.lower()}"})
        self.doc["textures"].append({"sampler": 0, "source": len(self.doc["images"]) - 1})
        return {"index": len(self.doc["textures"]) - 1}

    def material(self, name, **settings):
        self.doc["materials"].append({"name": name, "doubleSided": True, **settings})
        self.materials[name] = len(self.doc["materials"]) - 1

    def mesh(self, name, points, normals, triangles, material, uvs=None, targets=None, colours=None):
        attributes = {"POSITION": self.accessor(points, "VEC3", limits=True), "NORMAL": self.accessor(normals, "VEC3")}
        if uvs:
            attributes["TEXCOORD_0"] = self.accessor(uvs, "VEC2")
        if colours:
            attributes["COLOR_0"] = self.accessor(colours, "VEC4")  # (three.js r186 does not draw shapes with colours of three numbers)
        p = {"attributes": attributes, "material": self.materials[material],
             "indices": self.accessor([(i,) for i in triangles], "SCALAR", "I", 34963)}
        m = {"name": name, "primitives": [p]}
        if targets:
            p["targets"] = [{"POSITION": self.accessor(d, "VEC3", limits=True), "NORMAL": self.accessor(n, "VEC3"),
                             "COLOR_0": self.accessor(c, "VEC4")} for d, n, c in targets]
            m["weights"] = [1.0] + [0.0] * (len(targets) - 1)
        self.doc["meshes"].append(m)
        return len(self.doc["meshes"]) - 1

    def node(self, name, mesh=None, extras=None, top=True, **transform):
        n = {"name": name, **transform}
        if mesh is not None:
            n["mesh"] = mesh
        if extras:
            n["extras"] = extras
        self.doc["nodes"].append(n)
        index = len(self.doc["nodes"]) - 1
        if top:
            self.doc["scenes"][0]["nodes"].append(index)
        return index

    def clip(self, name, node, path, times, values, type_):
        sampler = {"input": self.accessor([(t,) for t in times], "SCALAR", target=None, limits=True),
                   "output": self.accessor(values, type_, target=None), "interpolation": "LINEAR"}
        self.doc["animations"].append({"name": name, "samplers": [sampler],
                                       "channels": [{"sampler": 0, "target": {"node": node, "path": path}}]})

    def write(self, path):
        self.doc["buffers"] = [{"byteLength": len(self.data)}]
        text = json.dumps(self.doc, separators=(",", ":")).encode()
        text += b" " * (-len(text) % 4)
        self.data += b"\0" * (-len(self.data) % 4)
        with open(path, "wb") as fh:
            fh.write(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(self.data)) +
                     struct.pack("<II", len(text), 0x4E4F534A) + text +
                     struct.pack("<II", len(self.data), 0x004E4942) + bytes(self.data))


def joined(meshes):
    points, normals, uvs, triangles = [], [], [], []
    for p, n, t, i in meshes:
        triangles += [k + len(points) for k in i]
        points += p
        normals += n
        uvs += t
    return points, normals, uvs, triangles


def tube(path, radius, sides=8):
    """A tube along a line of points."""
    points, normals, triangles = [], [], []
    for k, c in enumerate(path):
        a, b = path[max(k - 1, 0)], path[min(k + 1, len(path) - 1)]
        d = [b[i] - a[i] for i in range(3)]
        n = math.sqrt(sum(x * x for x in d))
        d = [x / n for x in d]
        u = (-d[2], 0, d[0])
        m = math.hypot(u[0], u[2])
        u = (u[0] / m, 0, u[2] / m)
        w = (d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0])
        for s in range(sides):
            t = 2 * math.pi * s / sides
            v = tuple(math.cos(t) * u[i] + math.sin(t) * w[i] for i in range(3))
            normals.append(v)
            points.append(tuple(c[i] + radius * v[i] for i in range(3)))
        if k:
            for s in range(sides):
                p, q = (k - 1) * sides + s, (k - 1) * sides + (s + 1) % sides
                triangles += [p, q, q + sides, p, q + sides, p + sides]
    return points, normals, [(0, 0)] * len(points), triangles


def box(centre, size):
    points, normals, triangles = [], [], []
    for axis in range(3):
        for side in (-1, 1):
            n = [0, 0, 0]
            n[axis] = side
            i, j = (axis + 1) % 3, (axis + 2) % 3
            o = len(points)
            for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                p = [0, 0, 0]
                p[axis], p[i], p[j] = side, a, b
                points.append(tuple(centre[k] + p[k] * size[k] / 2 for k in range(3)))
                normals.append(tuple(n))
            triangles += [o, o + 1, o + 2, o, o + 2, o + 3] if side > 0 else [o, o + 2, o + 1, o, o + 3, o + 2]
    return points, normals, [(0, 0)] * len(points), triangles


def ripples(size=256):
    """A normal map of small waves that repeats itself."""
    waves = [(3, 1, 0.5, 0.3), (1, 4, 0.45, 1.9), (5, -3, 0.35, 4.0), (-6, 5, 0.3, 2.2), (9, 4, 0.22, 0.9), (4, 11, 0.2, 5.1)]
    image = Image.new("RGB", (size, size))
    pixels = image.load()
    for j in range(size):
        for i in range(size):
            gx = gy = 0
            for kx, ky, amplitude, phase in waves:
                c = amplitude * math.cos(2 * math.pi * (kx * i + ky * j) / size + phase)
                m = math.hypot(kx, ky)
                gx += c * kx / m
                gy += c * ky / m
            n = math.sqrt(gx * gx + gy * gy + 9)
            pixels[i, j] = (round(127.5 - 127.5 * gx / n), round(127.5 - 127.5 * gy / n), round(127.5 + 127.5 * 3 / n))
    return image


def sea(glb):
    """A disc with a swell that comes from the south (it goes to −z) and shorter waves across it. Each one is two shapes, its
    cosine and its sine, that also make its crests lighter and its troughs darker: that is what is seen to move."""
    waves = [(1.0, SEA_LENGTH, 0.0, 1, 0.17), (0.28, 31.0, 0.6, 2, 0.12)]  # amplitude, length, angle, turns in the clip, colour
    step, points = SEA_RADIUS / 38, []
    index = {}
    for j in range(-44, 45):
        for i in range(-40, 41):
            x, z = (i + 0.5 * (j % 2)) * step, j * step * math.sqrt(3) / 2
            distance = math.hypot(x, z)
            if distance < SEA_RADIUS + step:
                index[i, j] = len(points)
                inside = min(1, SEA_RADIUS / max(distance, 1))  # those beyond the edge, on it
                points.append((x * inside, 0.0, z * inside))
    triangles = []
    for i, j in index:
        o = j % 2
        for corners in (((i, j), (i + o, j + 1), (i + 1, j)), ((i, j), (i + o - 1, j + 1), (i + o, j + 1))):
            if all(c in index for c in corners):
                triangles += [index[c] for c in corners]
    fade = [1 - max(0, math.hypot(x, z) / SEA_RADIUS - 0.85) / 0.15 for x, _, z in points]
    # y = a cos(p + w t) = a cos(p) cos(wt) − a sin(p) sin(wt), p = k·(x, z); the normal of y is (−dy/dx, 1, −dy/dz)
    shapes = []
    for a, length, angle, _, shade in waves:
        kx, kz = 2 * math.pi / length * math.sin(angle), 2 * math.pi / length * math.cos(angle)
        for value, slope in ((math.cos, lambda p: -math.sin(p)), (lambda p: -math.sin(p), lambda p: -math.cos(p))):
            at = [(f, kx * x + kz * z) for (x, _, z), f in zip(points, fade)]
            shapes.append(([(0.0, f * a * value(p), 0.0) for f, p in at],
                           [(-f * a * kx * slope(p), 0.0, -f * a * kz * slope(p)) for f, p in at],
                           [(f * shade * value(p),) * 3 + (0.0,) for f, p in at]))
    uvs = [(x / 45, z / 45) for x, _, z in points]
    mesh = glb.mesh("Sea", points, [(0.0, 1.0, 0.0)] * len(points), triangles, "Sea", uvs, shapes, [(0.55, 0.55, 0.55, 1.0)] * len(points))
    node = glb.node("Sea", mesh, {"type": "generic", "collectionName": "Sea", "animationType": "blenderEndless",
                                  "clipName": "Swell", "recursiveTransparency": "false"})
    steps = 40
    weights = []
    for n in range(steps + 1):
        for _, _, _, turns, _ in waves:
            a = 2 * math.pi * turns * n / steps
            weights += [(math.cos(a),), (math.sin(a),)]
    glb.clip("Swell", node, "weights", [SEA_PERIOD * n / steps for n in range(steps + 1)], weights, "SCALAR")


def main(path):
    src = Source(path)
    glb = Glb()
    paint = {"metallicFactor": 0, "roughnessFactor": 0.4}
    glb.material("Yellow paint", pbrMetallicRoughness={**paint, "baseColorTexture": glb.texture(
        src.image("PILLAR_AO_yellow_TEXTURE-logo").resize((1024, 1024)), "JPEG", quality=85)})
    glb.material("White paint", pbrMetallicRoughness={**paint, "baseColorTexture": glb.texture(
        src.image("logo_OSI4IOT_1024x1024_AO-map").resize((512, 512)), "JPEG", quality=85)})
    glb.material("Blades", pbrMetallicRoughness={**paint, "baseColorTexture": glb.texture(
        src.image("ROTOR_AO_TEXTURE").resize((512, 512)), "JPEG", quality=85)})
    colour = lambda name, rgb, **more: glb.material(name, pbrMetallicRoughness={**paint, "baseColorFactor": [*rgb, 1]}, **more)
    colour("Chain", (0.10, 0.11, 0.13))
    colour("Lamp", (0.8, 0.05, 0.02), emissiveFactor=[1, 0, 0])
    colour("Strain gauge", (0.0, 0.62, 0.57))
    colour("Motion unit", (0.8, 0.05, 0.05))
    colour("Anemometer", (0.05, 0.2, 0.8))
    # (almost without shine: the camera of the viewer is orthographic, so a flat sea that reflects sends the same light
    # to it from every point, and seen from some sides the whole disc was white)
    glb.material("Sea", alphaMode="BLEND", normalTexture={**glb.texture(ripples(), "PNG", optimize=True), "scale": 0.4},
                 pbrMetallicRoughness={"baseColorFactor": [0.03, 0.30, 0.48, 0.82], "metallicFactor": 0, "roughnessFactor": 0.75},
                 extensions={"KHR_materials_specular": {"specularFactor": 0.15}})

    # the platform and the tower. The columns of the model are where the OC4 ones are once it is turned: its node is
    # (almost) half a turn about y; that of the first column is put exactly to the north
    first = src.mesh("AEROGEN-PONTON_01")[0]
    turn = src.nodes["AEROGEN-PONTON_01"]["rotation"]
    middle = [(min(p[i] for p in first) + max(p[i] for p in first)) / 2 for i in range(3)]
    x, _, z = rotate(turn, middle)
    correction = math.pi - math.atan2(x, z)
    align = (0, math.sin(correction / 2), 0, math.cos(correction / 2))
    base = src.nodes["AEROGEN-PONTON_01"]["translation"][1]
    top_of_tower = (max(p[1] for p in src.mesh("AEROGEN-PILAR_T8")[0]) + base) * SCALE
    # the tower of the model ends 5 m lower than that of the NREL 5 MW: from the deck up it is stretched
    stretch = (HUB - 2.4 - DECK) / (top_of_tower - DECK)

    def hull(names):
        meshes = []
        for name in names:
            points, normals, uvs, triangles = src.mesh(name)
            q = qmul(align, src.nodes[name]["rotation"])
            moved = []
            for p in points:
                x, y, z = (c * SCALE for c in rotate(q, (p[0], p[1] + base, p[2])))
                moved.append((x, DECK + (y - DECK) * stretch if y > DECK and "PILAR" in name else y, z))
            meshes.append((moved, [rotate(q, n) for n in normals], uvs, triangles))
        return joined(meshes)

    parts = {"Main_column": ["AEROGEN-PILAR_T1", "AEROGEN-PILAR_T2"],
             "Tower": [f"AEROGEN-PILAR_T{i}" for i in range(3, 9)],
             **{f"Column_{i}": [f"AEROGEN-PONTON_0{i}"] for i in (1, 2, 3)},
             "Braces": sorted(n for n in src.nodes if n.startswith("AEROGEN-EST-"))}
    for k, (name, sources) in enumerate(parts.items()):
        points, normals, uvs, triangles = hull(sources)
        glb.node(name, glb.mesh(name, points, normals, triangles, "Yellow paint", uvs),
                 {"type": "asset", "collectionName": "Structure", "assetPartIndex": k + 1})
        print(name, [f"{min(p[i] for p in points):.2f}..{max(p[i] for p in points):.2f}" for i in range(3)])

    # the mooring lines, from their fairleads (14 m deep, 40.868 m from the axis) down
    lines = []
    for angle in (0, 120, 240):
        a = math.radians(angle)
        path_ = []
        for n in range(17):
            s = n / 16 * 130
            path_.append(((40.868 + s) * math.sin(a), -14 - 0.62 * s + 0.0006 * s * s, -(40.868 + s) * math.cos(a)))
        lines.append(tube(path_, 0.35))
    points, normals, _, triangles = joined(lines)
    glb.node("Mooring", glb.mesh("Mooring", points, normals, triangles, "Chain"), {"type": "generic", "collectionName": "Mooring"})

    # the nacelle and the rotor, at the hub
    def scaled(name):
        points, normals, uvs, triangles = src.mesh(name)
        return [tuple(c * ROTOR_SCALE for c in p) for p in points], normals, uvs, triangles
    motor, rotor, lamp = src.nodes["AEROGEN-MOTOR"], src.nodes["AEROGEN-ROTOR"], src.nodes["LLUMETA-VERMELLA"]
    points, normals, uvs, triangles = scaled("AEROGEN-ROTOR")
    rotor_node = glb.node("Rotor", glb.mesh("Rotor", points, normals, triangles, "Blades", uvs), top=False,
                          translation=[c * ROTOR_SCALE for c in rotor["translation"]])
    points, normals, uvs, triangles = scaled("LLUMETA-VERMELLA")
    lamp_node = glb.node("Lamp", glb.mesh("Lamp", points, normals, triangles, "Lamp"), top=False,
                         translation=[c * ROTOR_SCALE for c in lamp["translation"]])
    # (its shaft is tilted 5°, as that of the NREL 5 MW)
    points, normals, uvs, triangles = scaled("AEROGEN-MOTOR")
    body = glb.node("Nacelle_body", glb.mesh("Nacelle_body", points, normals, triangles, "White paint", uvs),
                    {"type": "generic", "collectionName": "Turbine", "animationType": "blenderEndless", "clipName": "Rotor_turn"},
                    top=False, translation=[0, HUB, 0], rotation=motor["rotation"], children=[rotor_node, lamp_node])
    glb.node("Nacelle", extras={"type": "generic", "collectionName": "Turbine", "animationType": "custom"}, children=[body])
    steps = 40
    glb.clip("Rotor_turn", rotor_node, "rotation", [5 * n / steps for n in range(steps + 1)],
             [(0.0, 0.0, math.sin(math.pi * n / steps), math.cos(math.pi * n / steps)) for n in range(steps + 1)], "VEC4")

    # the sensors, each with its origin in its middle, where its marker is drawn (nodes/motion.js has them too, SENSORS):
    # the strain gauges around the foot of the tower, north, east, south and west
    def sensor(name, collection, material, centre, size, ref, field):
        points, normals, _, triangles = box((0, 0, 0), size)
        glb.node(name, glb.mesh(name, points, normals, triangles, material),
                 {"type": "sensor", "collectionName": collection, "sensorRef": ref, "fieldName": field, "timeout": 60},
                 translation=list(centre))
    for i, (x, z) in enumerate(((0, -1), (1, 0), (0, 1), (-1, 0))):
        sensor(f"Gauge_{i + 1}", "Strain gauges", "Strain gauge", (3.3 * x, 14.0, 3.3 * z), (1.1, 1.1, 1.1), "sensor_6", f"Eps_{i + 1}")
    sensor("Motion_unit", "Motion", "Motion unit", (0, 84.5, 2.2), (1.2, 1.2, 1.0), "sensor_5", "acceleration")
    sensor("Anemometer", "Wind", "Anemometer", (0, 84.5, -2.2), (1.2, 1.2, 1.0), "sensor_1", "windSpeed")
    sea(glb)
    target = os.path.join(HERE, "scenes", "turbine.glb")
    glb.write(target)
    print("scenes/turbine.glb:", os.path.getsize(target), "bytes")


if __name__ == "__main__":
    main(sys.argv[1])
