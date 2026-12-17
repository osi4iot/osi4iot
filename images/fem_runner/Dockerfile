########################################
# fem_runner (docs/fem_runner.md): the replica, in Go without CGO, and femgo of fem_go_lib built with MUMPS, which
# calculates each job in a process of its own.
#
#  - The replica is compiled on the machine's own architecture for the target one (CGO_ENABLED=0).
#  - femgo links MUMPS and OpenBLAS of Debian (CGO), so it is compiled on the target architecture (emulated for arm64):
#    the version of fem_go_lib is the one that go.mod requires, as in pipelines.
########################################

FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS runner-builder
ARG TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY *.go ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go build -ldflags="-s -w" -o /out/fem_runner .

FROM golang:1.26-bookworm AS femgo-builder
RUN apt-get update && apt-get install -y --no-install-recommends libmumps-seq-dev libopenblas-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=1 go build -tags mumps -ldflags="-s -w" -o /out/femgo github.com/osi4iot/fem_go_lib/cmd/femgo \
    && /out/femgo version

FROM debian:bookworm-slim AS runtime
# the libraries that femgo links: MUMPS sequential and OpenBLAS (with its threads: those of the replica)
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libmumps-seq-5.5 libopenblas0-pthread \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin femrunner
COPY --from=femgo-builder /out/femgo /usr/local/bin/femgo
COPY --from=runner-builder /out/fem_runner /usr/local/bin/fem_runner
RUN femgo version
USER femrunner
ENV FEM_RUNNER_CONFIG=/run/secrets/fem_runner_config.yml
ENTRYPOINT ["/usr/local/bin/fem_runner"]
