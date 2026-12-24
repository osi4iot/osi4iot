########################################
# fem_runner_cfd (docs/cfd_viento.md): the replica of fem_runner that calculates the jobs cfd_wind, the wind around
# buildings with OpenFOAM, on the image of OpenCFD (GPL: OpenFOAM runs as processes of its own, femgo does not link it).
#
#  - The build context is images/fem_runner (build_image.sh): the same replica, which with FEM_RUNNER_KINDS=cfd_wind
#    takes only those jobs, from femjobs.cfd.>.
#  - femgo without MUMPS nor AMGCL (CGO_ENABLED=0): cfd_wind needs neither. A new version of fem_go_lib reaches the image
#    by FEM_GO_LIB_VERSION, as in fem_runner.
########################################

FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS builder
ARG TARGETARCH
ARG FEM_GO_LIB_VERSION=v0.36.0
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY *.go ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go build -ldflags="-s -w" -o /out/fem_runner .
# femgo with the go.mod of fem_go_lib (go install …@version, checked by sum.golang.org). go install does not take
# GOBIN when it cross-compiles: the binary goes to /go/bin, or /go/bin/linux_<arch> for another architecture
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go install -ldflags="-s -w" \
       github.com/osi4iot/fem_go_lib/cmd/femgo@${FEM_GO_LIB_VERSION} \
    && f=$(find /go/bin -name femgo -type f | head -1) && test -n "$f" && cp "$f" /out/femgo

FROM opencfd/openfoam-run:2606 AS runtime
RUN useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin femrunner
COPY --from=builder /out/femgo /usr/local/bin/femgo
COPY --from=builder /out/fem_runner /usr/local/bin/fem_runner
RUN femgo version && openfoam simpleFoam -help >/dev/null && echo "OpenFOAM and femgo ready"
USER femrunner
ENV FEM_RUNNER_CONFIG=/run/secrets/fem_runner_config.yml
ENV FEM_RUNNER_KINDS=cfd_wind
# healthy while connected to NATS (health.go): the CLI waits for every container to be healthy
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 CMD ["/usr/local/bin/fem_runner", "health"]
ENTRYPOINT ["/usr/local/bin/fem_runner"]
