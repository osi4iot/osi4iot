# Taxi fleet

A taxi company in Valencia and its six taxis: the first example of the asset graph (`docs/grafo_assets.md`, stage G1).
The asset of the twin is the company, at its depot; the taxis are **subassets** under it, in two folders, and the Map
panel follows them live with the trail of their route. The positions are simulated by a Function node, and real
phones can take their place.

## Loading it

With its asset template (`python3 ../build_templates.py`, loaded in Organization admin › Asset templates), **Create
asset** with the template *Taxi company* makes the company, its twin with this viewer data, the folders and the six
taxis, with their icon: go to step 4. By hand:

1. In the group, create the asset of the company (its position, the depot: about 39.4640, −0.3610) and its digital
   twin, and load `viewer_data.zip` in its viewer (**Viewer data › Load files…**).
2. Create six more assets in the same group, described exactly **Taxi 01** … **Taxi 06** (the Function node names
   them so), with their base at the depot and the icon of a taxi, which the map draws (**Custom asset** with *Local taxi*
   of the icon library, or the file `icons/taxi.svg`).
3. In **Group admin → Asset graph**, choose the company, create the folders **Electric** and **Hybrid** (*New
   folder*), and drag Taxi 01, 02 and 05 onto Electric and Taxi 03, 04 and 06 onto Hybrid. They become subassets of
   the company (*subasset* in the tree).
4. For the trail: **Edit asset** of the company → **State history** → *Keep the route of this asset and of its
   subassets*.
5. The streets under the taxis are a base map of the account, which the example does not bring. Its administrator adds
   one, once per account, in **Account admin → Maps**: a new map *valencia*, the area *A box, by its coordinates*,
   `-0.50, 39.43, -0.30, 39.51`; then choose it in the settings of the panel *The taxis* (**Base map**) and save. Without it the taxis move over a plain background.
6. Open the viewer and press **Start the taxis**. Every 5 s the taxis move; **Stop the taxis** parks them. Nothing
   moves by itself.

## What it has

- **Slide fleet**: the Map panel with the depot (layer *Depot*, scope twin) and the taxis (layer *Taxis*, scope
  *The subassets of the digital twin's asset*, trail of the last hour), each with its icon in the colour of its folder, with the legend
  *Subassets* to show and hide each folder; the simulator; the table of the taxis now; and the text of the twin.
- **Pipeline**: Inject *Every 5 s* and the simulator → Function *Taxis (simulated)* (`nodes/fleet.js`, an output a
  taxi) → AssetState *Update geolocation of subassets*, which takes each taxi by its description
  (`payload.assetDescription`) and writes its position into its state (the route, when the company keeps it). The
  Listen node *Listen the taxis' phones* (*Geolocation of subassets*) brings the positions of real phones (a Mobile
  geolocation sensor in each taxi) to the same node.
- **Chat**: an AI agent with the MCP servers `asset_graph`, `asset_state` and `sensor_history` and the skill
  `asset-graph`; the summary of the graph goes into its system prompt. Ask "which taxis are hybrid?" or "where is
  Taxi 03?".

## Rebuilding

    python3 build.py

It runs `nodes/fleet.js` with Node.js through a session (Start, a tick, Stop) and writes `viewer_config.json`,
`pipeline.yml` and `viewer_data.zip`.
