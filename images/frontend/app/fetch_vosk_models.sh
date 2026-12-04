#!/bin/sh
# The models of Vosk for the background mode of the chat (ChatAssitant/wakeWord.ts, VOSK_MODELS), in
# public/vosk/models as the browser loads them (a .tar.gz with the model's folder). The Dockerfile runs it before the
# build; in development run it once (pnpm start serves them). Each archive is checked against its SHA-256.
set -eu
cd "$(dirname "$0")"
DEST=public/vosk/models
BASE=https://alphacephei.com/vosk/models
mkdir -p "$DEST"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

fetch() {
    name=$1
    sha=$2
    if [ -f "$DEST/$name.tar.gz" ]; then
        echo "$name: already in $DEST"
        return
    fi
    echo "$name: downloading"
    curl -fsSL -o "$TMP/$name.zip" "$BASE/$name.zip"
    echo "$sha  $TMP/$name.zip" | sha256sum -c -
    (cd "$TMP" && unzip -q "$name.zip" && tar -czf "$name.tar.gz" "$name")
    mv "$TMP/$name.tar.gz" "$DEST/$name.tar.gz"
}

fetch vosk-model-small-es-0.42 09b239888f633ef2f0b4e09736e3d9936acfd810bc65d53fad45261762c6511f
fetch vosk-model-small-en-us-0.15 30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498
