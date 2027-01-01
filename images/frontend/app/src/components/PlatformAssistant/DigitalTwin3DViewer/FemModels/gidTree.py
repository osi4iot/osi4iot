"""Makes gidTree.json, what treeOptions.test.ts compares the tree of the data with: the options of the problemtype femgo of GiD.

    python3 gidTree.py ../../../../../../../../../fem_go_lib/gid/femgo.gid/femgo.spd
"""
import json
import pathlib
import sys
import xml.etree.ElementTree as ElementTree

CONTAINERS = ["properties", "constraints", "added", "loads"]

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
text = json.dumps(tree, ensure_ascii=False, indent=1)
pathlib.Path(__file__).with_name("gidTree.json").write_text(text + "\n", encoding="utf-8")
