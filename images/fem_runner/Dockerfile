########################################
# fem_runner (docs/fem_runner.md): the replica, in Go without CGO, and femgo of fem_go_lib built with MUMPS
# and AMGCL (the iterative solver), which
# calculates each job in a process of its own.
#
#  - The replica is compiled on the machine's own architecture for the target one (CGO_ENABLED=0).
#  - OpenBLAS is compiled from its source, crossed for arm64 (stage openblas), without the AVX-512 kernels.
#  - femgo links MUMPS of Debian and compiles AMGCL, whose headers fem_go_lib brings (CGO), so it is compiled on the target architecture (emulated for arm64),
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

# OpenBLAS as in the zips of GiD (gid/solvers/Dockerfile of fem_go_lib): that of Debian 12 (0.3.21) takes its AVX-512
# kernels where the processor has them, and with those of 0.3.20, on the machines of GitHub, MUMPS found singular a model
# that it solves elsewhere. x64 takes the kernels up to Haswell and Zen, arm64 the ARMv8 ones. It has LAPACK inside.
FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS openblas
ARG TARGETARCH
ARG OPENBLAS=0.3.28
ARG OPENBLAS_SHA256=f1003466ad074e9b0c8d421a204121100b0751c96fc6fcf3d1456bd12f8a00a1
RUN set -e; case "$TARGETARCH" in arm64) t=aarch64-linux-gnu;; *) t=x86_64-linux-gnu;; esac; echo $t >/target; \
    p=$(echo $t | tr _ -); cross="gcc-$p gfortran-$p"; [ "$(dpkg --print-architecture)" = "$TARGETARCH" ] && cross=; \
    apt-get update -q; \
    apt-get install -y -q --no-install-recommends ca-certificates curl make perl gcc gfortran libc6-dev $cross; \
    rm -rf /var/lib/apt/lists/*
RUN set -e; t=$(cat /target); mkdir /src /out; cd /src; \
    curl -fsSL --retry 3 -o o.tar.gz https://github.com/OpenMathLib/OpenBLAS/releases/download/v$OPENBLAS/OpenBLAS-$OPENBLAS.tar.gz; \
    echo "$OPENBLAS_SHA256  o.tar.gz" | sha256sum -c; tar xzf o.tar.gz --strip-components 1; \
    if [ "$TARGETARCH" = arm64 ]; then set -- TARGET=ARMV8 DYNAMIC_ARCH=1; \
    else set -- TARGET=CORE2 DYNAMIC_ARCH=1 "DYNAMIC_LIST=CORE2 NEHALEM SANDYBRIDGE HASWELL ZEN"; fi; \
    make -j$(nproc) libs netlib shared HOSTCC=gcc CC=$t-gcc FC=$t-gfortran AR=$t-ar RANLIB=$t-ranlib BINARY=64 "$@" \
        USE_THREAD=1 USE_OPENMP=0 NUM_THREADS=128 NO_LAPACKE=1 NO_CBLAS=1 >log 2>&1 || { tail -n 40 log; exit 1; }; \
    cp -L libopenblas.so.0 /out/; $t-strip --strip-unneeded /out/libopenblas.so.0; cp LICENSE /out/OpenBLAS.txt; cd /; rm -rf /src

FROM golang:1.26-bookworm AS femgo-builder
ARG FEM_GO_LIB_VERSION=v0.36.0
RUN apt-get update && apt-get install -y --no-install-recommends libmumps-seq-dev libopenblas-dev \
    && rm -rf /var/lib/apt/lists/*
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=1 GOBIN=/out go install -tags "mumps amgcl" -ldflags="-s -w" \
       github.com/osi4iot/fem_go_lib/cmd/femgo@${FEM_GO_LIB_VERSION} \
    && /out/femgo version \
    && cp /go/pkg/mod/github.com/osi4iot/fem_go_lib@${FEM_GO_LIB_VERSION}/gid/solvers/check_*.json /out/

FROM debian:bookworm-slim AS runtime
# the libraries that femgo links: MUMPS sequential, OpenMP for AMGCL, and the BLAS and LAPACK under MUMPS, for which the
# alternatives of Debian take the OpenBLAS compiled above
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libmumps-seq-5.5 libblas3 liblapack3 \
       libgomp1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin femrunner
COPY --from=openblas /out/libopenblas.so.0 /usr/local/lib/libopenblas.so.0
COPY --from=openblas /out/OpenBLAS.txt /usr/share/doc/openblas/copyright
RUN set -e; t=$(basename /usr/lib/*-linux-gnu); \
    for l in blas lapack; do \
        update-alternatives --install /usr/lib/$t/lib$l.so.3 lib$l.so.3-$t /usr/local/lib/libopenblas.so.0 200; done; ldconfig
COPY --from=femgo-builder /out/femgo /usr/local/bin/femgo
COPY --from=runner-builder /out/fem_runner /usr/local/bin/fem_runner
# it solves with both solvers, with the libraries of this image; the first line of each tells the kernel of OpenBLAS
RUN --mount=type=bind,from=femgo-builder,source=/out,target=/check --mount=type=tmpfs,target=/tmp set -e; femgo version; \
    for s in mumps iterative; do OPENBLAS_VERBOSE=2 femgo run -force -o /tmp/$s /check/check_$s.json; done
USER femrunner
ENV FEM_RUNNER_CONFIG=/run/secrets/fem_runner_config.yml
# the threads of the iterative solver (OpenMP) sleep as soon as a loop ends: the libgomp of Debian 12 makes them spin some
# 3 ms first, and on a processor with hyper-threading and cores of two kinds the iterations took three times longer
# (10 s against 2.8 for 900 k equations). femgo sets it itself only where libgomp is linked in it (fem_go_lib from v0.26.1)
ENV OMP_WAIT_POLICY=PASSIVE
# healthy while connected to NATS (health.go): the CLI waits for every container to be healthy
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 CMD ["/usr/local/bin/fem_runner", "health"]
ENTRYPOINT ["/usr/local/bin/fem_runner"]
