#!/bin/sh
# The fonts and icons of the base maps of the Map panel (Workspace/map/mapStyle.ts), in public/map as MapLibre asks for
# them: fonts/<fontstack>/<range>.pbf and sprites/v4/<flavor>[@2x].{json,png}. They come from protomaps/basemaps-assets at
# a fixed commit (fonts: Noto Sans, SIL Open Font License, OFL.txt), only the ranges of the Latin, Greek and Cyrillic
# scripts and the punctuation; the labels in other scripts are drawn without text. The Dockerfile runs it before the
# build; in development run it once (pnpm start serves them). Each file is checked against its SHA-256.
set -eu
cd "$(dirname "$0")"
DEST=public/map
COMMIT=028c18f713baecad011301ff7a69acc39bcc2ae7
BASE=https://raw.githubusercontent.com/protomaps/basemaps-assets/$COMMIT
SUMS=$(cat <<'SUMS'
43edfca91c285ba1226f09d5e74d68e1473a088c517f02a5212ff6ccb10037dc  fonts/Noto Sans Italic/0-255.pbf
9c3f67dce1f538ee635405a5562c364c95ba4db06a6b312a45c84ad6edf4c28a  fonts/Noto Sans Italic/1024-1279.pbf
a6f9f6574c86a4a28aba630ca1017857ceadd2370ed32a1293c35f819ab9bd60  fonts/Noto Sans Italic/256-511.pbf
5849298255f12639422a8b8ef32927b1ac49d59f725afaa6cbaf51550a5752fe  fonts/Noto Sans Italic/512-767.pbf
781d61c4e6c2634d704579906c71b064c4b62d7da7f06141a2babc0870c05ebb  fonts/Noto Sans Italic/7680-7935.pbf
52bfd64775b91f7847da983b7bbc277135e006423cec22a44499e03e182e614e  fonts/Noto Sans Italic/768-1023.pbf
5dc4e6680116fef01be024e272859d130262613c7e634409a590e5d50ad124ae  fonts/Noto Sans Italic/8192-8447.pbf
c5ac063bb324f783a20ad168587f5d3c6966df53114ca95ab7a3af3d61458a42  fonts/Noto Sans Italic/8448-8703.pbf
ba2f0118dd024e3041b158e5f9eb49bc0a658019f53f458e9f5c0b8efcd79b91  fonts/Noto Sans Medium/0-255.pbf
1fd3385560bae824ee48de8c920412ca3a75cabe5ada5ea67d8d188787018319  fonts/Noto Sans Medium/1024-1279.pbf
d5e801a1a5b1d409d3298c3a1e1ca76328e2314a751078833a618620e8e66e4d  fonts/Noto Sans Medium/256-511.pbf
985e56060887a8e774fdf62ec4619f26bd44d264fcb837d315023f87d768f8e2  fonts/Noto Sans Medium/512-767.pbf
21c35a285f8abc65e05bd55e80f8782d10a179831a83b31d983aa00a783a258b  fonts/Noto Sans Medium/7680-7935.pbf
4b92939b4d3779b2d0b6be5b69c105e8c88352c047170e474011e82511ac03e9  fonts/Noto Sans Medium/768-1023.pbf
cc38e4956207f0edba1aaf749b61e8f6f1678ef1ad443d32ee285b21d0eb67aa  fonts/Noto Sans Medium/8192-8447.pbf
9579816ed2c7765b605f76271f212b28fb82ba2019bef3156db270d3e9aa6790  fonts/Noto Sans Medium/8448-8703.pbf
62c6d49b15fa836eb6aa45e259c7ca6762f44b011b09e47776efbe4a6db1b397  fonts/Noto Sans Regular/0-255.pbf
302231023f7048d9694a7b3f3b737c8bc378f5af0175aed5bb4f2f3b6188919a  fonts/Noto Sans Regular/1024-1279.pbf
2eca7561f9f566bcacfda5dd04fb5880baec1328ec0f5484678289a13994de8a  fonts/Noto Sans Regular/256-511.pbf
6abc80badad0e823e228ab739515be257c8b33bc68bb077dd873030e9b2d143a  fonts/Noto Sans Regular/512-767.pbf
b9100ec886dff647198802c41d1ca6df9e6f82325179d8d71e3d377b5fe8682e  fonts/Noto Sans Regular/7680-7935.pbf
537ccbee79180f4f8b3f6d2bdd27df979260ce1a0358c40d7aa7db505d9b03aa  fonts/Noto Sans Regular/768-1023.pbf
8ea977a587352fe31b4159ffdbc9a40be79056f2472017c742ea1e4a931864b9  fonts/Noto Sans Regular/8192-8447.pbf
125b49cccfe95ac2f64b6bc2661871fba0081ff1b24f34c20bd29260b9351b57  fonts/Noto Sans Regular/8448-8703.pbf
7713cfc8e3c36d5ec4aa3d6cffe7500a1b3310f8a86d914b8ea09c2a9dee7c2d  OFL.txt
1fb5b123fbe35d2e1f6ac171513ce01df89e671273a417ee89c44886a4c132f0  sprites/v4/dark@2x.json
6e01b4e366d304f27bbd55390511a3d4e39aa1d03eb3e82f873f7ea32e74cbe4  sprites/v4/dark@2x.png
bfac76cf7ed5c2aa2992695904056a1c6b07785b7fd20e6c640cb44fd6244a2e  sprites/v4/dark.json
8920f68e8f9f7a4188da43e62a81bbc426532579fff7b5f27aad09e130f4246e  sprites/v4/dark.png
1fb5b123fbe35d2e1f6ac171513ce01df89e671273a417ee89c44886a4c132f0  sprites/v4/light@2x.json
23f6e9df27c2e9a14385763980a24e3608966bfc8192a106058bc2ca959ab563  sprites/v4/light@2x.png
bfac76cf7ed5c2aa2992695904056a1c6b07785b7fd20e6c640cb44fd6244a2e  sprites/v4/light.json
b6a34640917bdc57d0bd080836db33376371a3312ebe7b849045268015de3481  sprites/v4/light.png
SUMS
)
if [ -f "$DEST/.complete" ] && [ "$(cat "$DEST/.complete")" = "$COMMIT" ]; then
    echo "map assets: already in $DEST"
    exit 0
fi
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
echo "$SUMS" | while IFS= read -r line; do
    file=${line#*  }
    mkdir -p "$TMP/$(dirname "$file")"
    if [ "$file" = OFL.txt ]; then src=fonts/OFL.txt; else src=$file; fi
    curl -fsSL -o "$TMP/$file" "$BASE/$(echo "$src" | sed 's/ /%20/g')"
done
(cd "$TMP" && echo "$SUMS" | sha256sum -c - >/dev/null)
rm -rf "$DEST"
mkdir -p "$(dirname "$DEST")"
mv "$TMP" "$DEST"
trap - EXIT
echo "$COMMIT" > "$DEST/.complete"
echo "map assets: in $DEST"
