########################################
# fem_runner (docs/fem_runner.md): the replica, in Go without CGO, and femgo of fem_go_lib built with MUMPS
# and AMGCL (the iterative solver), which
# calculates each job in a process of its own.
#
#  - The replica is compiled on the machine's own architecture for the target one (CGO_ENABLED=0).
#  - femgo links MUMPS and OpenBLAS of Debian and compiles AMGCL, whose headers fem_go_lib brings (CGO), so it is compiled on the target architecture (emulated for arm64),
#    with the go.mod of fem_go_lib (go install …@version, checked by sum.golang.org): in the module of the replica its
#    dependencies would take other versions (those of NATS raise golang.org/x/net beyond what its grpc builds with).
#    A new version of fem_go_lib reaches the image by FEM_GO_LIB_VERSION.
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
ARG FEM_GO_LIB_VERSION=v0.18.1
RUN apt-get update && apt-get install -y --no-install-recommends libmumps-seq-dev libopenblas-dev \
    && rm -rf /var/lib/apt/lists/*
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=1 GOBIN=/out go install -tags "mumps amgcl" -ldflags="-s -w" \
       github.com/osi4iot/fem_go_lib/cmd/femgo@${FEM_GO_LIB_VERSION} \
    && /out/femgo version

FROM debian:bookworm-slim AS runtime
# the libraries that femgo links: MUMPS sequential and OpenBLAS (with its threads: those of the replica), OpenMP for AMGCL
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libmumps-seq-5.5 libopenblas0-pthread \
       libgomp1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin femrunner
COPY --from=femgo-builder /out/femgo /usr/local/bin/femgo
COPY --from=runner-builder /out/fem_runner /usr/local/bin/fem_runner
RUN femgo version
USER femrunner
ENV FEM_RUNNER_CONFIG=/run/secrets/fem_runner_config.yml
# healthy while connected to NATS (health.go): the CLI waits for every container to be healthy
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 CMD ["/usr/local/bin/fem_runner", "health"]
ENTRYPOINT ["/usr/local/bin/fem_runner"]
