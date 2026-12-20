#!/bin/sh
# Pushes the image to ghcr.io/osi4iot (also latest). The version the platform deploys is in the CLI
# (utils/osi4iot_go_cli/internals/utils/services.go): keep them in step.
VERSION=2.0.12

docker buildx build --platform linux/amd64,linux/arm64 \
  -t ghcr.io/osi4iot/fem_runner:${VERSION} \
  -t ghcr.io/osi4iot/fem_runner:latest \
  --push .
