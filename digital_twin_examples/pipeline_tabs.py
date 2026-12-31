"""The pipeline of an example as a file with tabs (docs/pestanas_pipeline.md): what each build.py writes in pipeline.yml.

A View tab shows and changes nothing: its simulators are of each person, Viewers too. An Operate tab does the rest. The
platform refuses, when a pipeline is loaded, what a View tab may not have (docs/pipeline_node_classes.json).
"""

import re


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


# ---------------------------------------------------------------------------------------------------------------
# Actions: what a button of a slide launches (docs/pestanas_pipeline.md, section 6)


def with_actions(fmt, calculate="", **others):
    """The format of a simulator whose buttons launch actions: Calculate (its action, "" none) and the buttons that it has,
    each one its own."""
    sliders = {k: f for k, f in fmt.items() if f.get("type") != "button"}
    buttons = {k: {**f, "action": others[k]} if k in others else f for k, f in fmt.items() if f.get("type") == "button" and k != "calculate"}
    first = {"calculate": {"type": "button", "label": "Calculate", **fmt.get("calculate", {}), "action": calculate}} if calculate else {}
    return {**sliders, **first, **buttons}


def action_parameters(fmt):
    """The parameters of an action: the sliders and the lists of a simulator, with their limits."""
    out = []
    for key, f in fmt.items():
        if f.get("type") == "button":
            continue
        p = {"name": key, "description": f["label"], "required": False}
        if f.get("type") == "list":
            assert not any("," in o for o in f["options"]), f"{key}: a comma in an option"
            p.update(type="string", enum=", ".join(f["options"]), default=f.get("defaultValue", f["options"][0]))
        else:
            units = f.get("units", "")
            p.update(type="number", unit="" if units == "-" else units, min=f["minValue"], max=f["maxValue"], default=f["defaultValue"])
        out.append(p)
    return out


def action_settings(name, description, fmt, **settings):
    """The settings of an Action node. As it comes, a short calculation that anybody of the group launches and only who
    launched it sees."""
    assert len(name) <= 48, name
    return {"actionName": name, "description": description, "parameters": action_parameters(fmt), "effects": [],
            "estimatedTime": "1 s", "minRole": "Viewer", "confirm": "never", "ifRunning": "queue", **settings}


def button_actions(node, fmt, target, x, y, buttons):
    """The Action nodes of the buttons of a simulator, that launch the Function target. buttons: for each button (its key in fmt)
    the name of its action, what it does and its settings. They are of who edits: costly, or they change what everyone sees."""
    out = []
    for i, (name, what, settings) in enumerate(buttons.values()):
        out.append(node(what.split(".")[0], "Action", x, y + 60 * i,
                        action_settings(name, what, fmt, **{"minRole": "Editor", "confirm": "agent", "ifRunning": "skip", **settings})))
        out[-1]["wires"] = [[{"nodeEndUid": target["nodeUid"]}]]
    return out


def names_of(buttons):
    return {key: name for key, (name, _, _) in buttons.items()}


# ---------------------------------------------------------------------------------------------------------------
# Scripts

def used(script):
    """The script without the functions and constants of its own that process does not get to."""
    blocks, lines, start = [], script.split("\n"), 0  # (name, text): each one with the comment above it
    for i, line in enumerate(lines):
        m = re.match(r"(?:function|const|let|var) (\w+)", line)
        if m:
            end = i + 1 if re.search(r";(\s*//.*)?$", line) else next(k for k in range(i, len(lines)) if re.match(r"[}\]]", lines[k])) + 1
            while re.match(r"\s*//", lines[end - 1]) and end > i + 1:
                end -= 1
            blocks.append((m.group(1), "\n".join(lines[start:end]).strip("\n"), "\n".join(lines[i:end])))
            start = end
    names, todo, keep = {b[0]: b[2] for b in blocks}, ["process"], set()
    while todo:
        name = todo.pop()
        if name not in keep:
            keep.add(name)
            body = re.sub(r"//[^\n]*", "", names[name])
            todo += [n for n in set(re.findall(r"(?<![\w.])[A-Za-z_]\w*", body)) if n in names]
    return "\n\n".join(b[1] for b in blocks if b[0] in keep) + "\n"
