# PDFs of the classes

`build_pdf.py` makes the students' PDF of a class: one Canvas frame per page (16:9), light for printing, with each
panel drawn as a static picture at the default values of its simulator (charts with the data the pipeline would
publish, the 3D models seen from the front, the simulators as a table of their parameters).

```bash
python3 build_pdf.py            # both classes
python3 build_pdf.py energy     # or thermo
```

It reads the class's `viewer_data.zip` (scene, layout and pipeline: the Function nodes are taken from it) and writes
the PDF into the class folder. It needs google-chrome, node, Go and PyYAML; the go.fem nodes run with the class's
`fem_viewer`. `fonts/` holds Nunito, the font of the Canvas. With `KEEP_HTML=1` it also leaves the HTML page here.
