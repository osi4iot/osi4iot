# The preview of the Blender scene of a conversation (nodes/aiAgentBlenderPreview.go): a Workbench picture with a
# camera, a light background and a ground made for it and removed after it, so that the scene is saved as it was; and
# the check that the agent reads, since it does not see the picture: the overall size, the objects below the ground,
# those that float (on nothing), and the boxes that overlap. VIEW is put in by pipelines.
import bpy, base64, math, os, tempfile
from mathutils import Vector

VIEW = __VIEW__
scene = bpy.context.scene
objs = [o for o in scene.objects if o.type in {"MESH", "CURVE", "SURFACE", "META", "FONT"} and o.visible_get()]
result = {"objects": len(objs)}
if objs:
    deps = bpy.context.evaluated_depsgraph_get()
    boxes = {}
    for o in objs:
        pts = [o.matrix_world @ Vector(c) for c in o.evaluated_get(deps).bound_box]
        boxes[o.name] = ([min(p[i] for p in pts) for i in range(3)], [max(p[i] for p in pts) for i in range(3)])
    lo = [min(b[0][i] for b in boxes.values()) for i in range(3)]
    hi = [max(b[1][i] for b in boxes.values()) for i in range(3)]
    center = Vector([(lo[i] + hi[i]) / 2 for i in range(3)])
    radius = max(0.05, (Vector(hi) - Vector(lo)).length / 2)

    # the check that the agent reads (it does not see the picture)
    r3 = lambda v: [round(x, 3) for x in v]
    check = {"size": r3([hi[i] - lo[i] for i in range(3)]), "min": r3(lo), "max": r3(hi)}
    tol = 1e-3
    check["below_ground"] = [n for n, (a, b) in boxes.items() if a[2] < -tol]
    overlaps = []
    names = sorted(boxes)
    for i, n1 in enumerate(names):
        a1, b1 = boxes[n1]
        v1 = math.prod(max(b1[k] - a1[k], tol) for k in range(3))
        for n2 in names[i + 1:]:
            a2, b2 = boxes[n2]
            d = [min(b1[k], b2[k]) - max(a1[k], a2[k]) for k in range(3)]
            if all(x > tol for x in d):
                v2 = math.prod(max(b2[k] - a2[k], tol) for k in range(3))
                share = math.prod(d) / min(v1, v2)
                if share > 0.05:
                    overlaps.append({"objects": [n1, n2], "share_of_smaller": round(share, 2)})
    check["box_overlaps"] = overlaps[:20]
    # on the ground, or touching another object (on it, under it or joined to its side)
    gap = 0.01 * radius + tol
    resting = lambda n: boxes[n][0][2] <= gap or any(
        m != n and all(boxes[m][0][k] - gap <= boxes[n][1][k] and boxes[n][0][k] - gap <= boxes[m][1][k] for k in range(3))
        for m in boxes)
    check["floating"] = [n for n in names if not resting(n)][:20]
    result["check"] = check

    # a camera for the picture, removed after it: the scene is saved as it was
    cam_data = bpy.data.cameras.new("_preview_cam")
    cam_data.angle = math.radians(40)
    cam = bpy.data.objects.new("_preview_cam", cam_data)
    scene.collection.objects.link(cam)
    dirs = {"iso": (1, -1, 0.8), "front": (0, -1, 0.05), "back": (0, 1, 0.05), "left": (-1, 0, 0.05),
            "right": (1, 0, 0.05), "top": (0, -0.001, 1)}
    d = Vector(dirs.get(VIEW, dirs["iso"])).normalized()
    # the sphere around the objects fits in the smaller (vertical) angle of the picture
    vfov = 2 * math.atan(math.tan(cam_data.angle / 2) * 560 / 800)
    dist = radius / math.sin(vfov / 2) * 1.05
    cam.location = center + d * dist
    cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    cam_data.clip_start, cam_data.clip_end = dist / 1000, dist + 4 * radius
    saved = (scene.camera, scene.render.engine, scene.render.resolution_x, scene.render.resolution_y,
             scene.render.resolution_percentage, scene.render.filepath, scene.render.image_settings.file_format,
             scene.render.image_settings.color_mode, scene.render.image_settings.quality, scene.render.film_transparent)
    shading = scene.display.shading
    shading_saved = (shading.light, shading.color_type, shading.show_cavity, shading.show_shadows)
    # a light background and a ground under the objects, removed after it
    world_saved = scene.world
    world = bpy.data.worlds.new("_preview_world")
    world.color = (0.82, 0.85, 0.89)
    ground_mesh = bpy.data.meshes.new("_preview_ground")
    g = 1.5 * radius + max(hi[0] - lo[0], hi[1] - lo[1]) / 2
    cx, cy = center[0], center[1]
    ground_mesh.from_pydata([(cx - g, cy - g, 0), (cx + g, cy - g, 0), (cx + g, cy + g, 0), (cx - g, cy + g, 0)], [], [(0, 1, 2, 3)])
    ground_mat = bpy.data.materials.new("_preview_ground")
    ground_mat.diffuse_color = (0.93, 0.93, 0.92, 1)
    ground_mesh.materials.append(ground_mat)
    ground = bpy.data.objects.new("_preview_ground", ground_mesh)
    scene.collection.objects.link(ground)
    try:
        scene.world = world
        scene.camera = cam
        scene.render.engine = "BLENDER_WORKBENCH"
        scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = 800, 560, 100
        scene.render.film_transparent = False
        shading.light, shading.color_type, shading.show_cavity, shading.show_shadows = "STUDIO", "MATERIAL", True, True
        path = os.path.join(tempfile.mkdtemp(), "preview.jpg")
        scene.render.filepath = path
        scene.render.image_settings.file_format = "JPEG"
        scene.render.image_settings.quality = 88
        scene.render.image_settings.color_mode = "RGB"
        bpy.ops.render.render(write_still=True)
        with open(path, "rb") as f:
            result["jpeg"] = base64.b64encode(f.read()).decode("ascii")
    finally:
        (scene.camera, scene.render.engine, scene.render.resolution_x, scene.render.resolution_y,
         scene.render.resolution_percentage, scene.render.filepath, scene.render.image_settings.file_format,
         scene.render.image_settings.color_mode, scene.render.image_settings.quality, scene.render.film_transparent) = saved
        (shading.light, shading.color_type, shading.show_cavity, shading.show_shadows) = shading_saved
        scene.world = world_saved
        bpy.data.objects.remove(cam)
        bpy.data.cameras.remove(cam_data)
        bpy.data.objects.remove(ground)
        bpy.data.meshes.remove(ground_mesh)
        bpy.data.materials.remove(ground_mat)
        bpy.data.worlds.remove(world)
