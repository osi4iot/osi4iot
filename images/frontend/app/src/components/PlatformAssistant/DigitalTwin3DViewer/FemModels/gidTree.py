"""Makes gidTree.json, what treeOptions.test.ts compares the tree of the data with: the options of the problemtype femgo of GiD.

    python3 gidTree.py ../../../../../../../../../fem_go_lib/gid/femgo.gid/femgo.spd
"""
import json
import pathlib
import sys
import xml.etree.ElementTree as ElementTree

CONTAINERS = ["properties", "constraints", "added", "loads", "contact", "cases", "combinations", "functions"]
# those whose values are of all of the model
SETTINGS = ["general", "combinations", "analysis", "output"]



def inside(container):
    """The values of its conditions and its tables, which are not of all of the model."""
    return [v for o in container.iter() if o.tag in ("condition", "blockdata") for v in o.iter("value")]


root = ElementTree.parse(sys.argv[1]).getroot()
tree = {}
for container in root.iter("container"):
    if container.get("n") not in CONTAINERS:
        continue
    options = {}
    for o in container.iter():
        if o.tag in ("condition", "blockdata") or (o.tag == "container" and o.get("n") == "gravity"):
            options.setdefault(o.get("n"), {
                "title": o.get("pn") or o.get("n"),
                "on": o.get("ov", "").split(",") if o.get("ov") else [],
                "fields": {v.get("n"): v.get("pn") for v in o.findall("value")},
            })
    tree[container.get("pn")] = options
settings = {
    container.get("pn"): {v.get("n"): v.get("pn") for v in container.iter("value") if v not in inside(container)}
    for container in root.iter("container")
    if container.get("n") in SETTINGS
}
text = json.dumps({"options": tree, "settings": settings}, ensure_ascii=False, indent=1)
pathlib.Path(__file__).with_name("gidTree.json").write_text(text + "\n", encoding="utf-8")
