"""The pipeline of an example as a file with tabs (docs/pestanas_pipeline.md): what each build.py writes in pipeline.yml.

A View tab shows and changes nothing: its simulators are of each person, Viewers too. An Operate tab does the rest. The
platform refuses, when a pipeline is loaded, what a View tab may not have (docs/pipeline_node_classes.json).
"""


def tab(uid, name, tab_class, nodes):
    """A tab with its nodes, moved to its corner; it stops on a wire that leaves it."""
    known = {n["nodeUid"] for n in nodes}
    for n in nodes:
        for out in n["wires"]:
            for wire in out:
                assert wire["nodeEndUid"] in known, f"tab {name}: a wire of {n['name']} leaves the tab"
    left, top = min(n["x"] for n in nodes), min(n["y"] for n in nodes)
    return {"tabUid": uid, "name": name, "class": tab_class, "enabled": True,
            "nodes": [{**n, "x": n["x"] - left + 40, "y": n["y"] - top + 60} for n in nodes]}


def pipeline_file(tabs):
    names, uids = [t["name"] for t in tabs], [n["nodeUid"] for t in tabs for n in t["nodes"]]
    assert len(set(names)) == len(names) and len(set(uids)) == len(uids), "a name of a tab or a node twice"
    return {"version": 2, "tabs": tabs}
