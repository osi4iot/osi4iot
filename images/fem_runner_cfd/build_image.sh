#!/bin/sh
# Pushes the image to ghcr.io/osi4iot (also latest). The version the platform deploys is in the CLI
# (utils/osi4iot_go_cli/internals/utils/fem_runner.go, DefaultFemCfdImage): keep them in step. The build context is
# images/fem_runner: the same replica.
VERSION=2.0.28

docker buildx build --platform linux/amd64,linux/arm64 \
  -f Dockerfile \
  -t ghcr.io/osi4iot/fem_runner_cfd:${VERSION} \
  -t ghcr.io/osi4iot/fem_runner_cfd:latest \
  --push ../fem_runner
