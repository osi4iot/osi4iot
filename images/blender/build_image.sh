# amd64 only: Blender of blender.org (the image runs on the amd64 nodes, see the CLI's services/blender.go)
docker buildx build --platform linux/amd64 -t ghcr.io/osi4iot/blender:2.0.0 --push .
docker buildx build --platform linux/amd64 -t ghcr.io/osi4iot/blender:latest --push .
