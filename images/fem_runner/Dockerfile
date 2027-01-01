########################################
# fem_runner (docs/fem_runner.md): the replica, in Go without CGO, and femgo of fem_go_lib built with MUMPS
# and AMGCL (the iterative solver), which calculates each job in a process of its own.
#
#  - It runs on the image of OpenFOAM of OpenCFD, for the jobs cfd_wind, the wind around buildings (docs/cfd_viento.md):
#    OpenFOAM is GPL and runs as processes of its own, femgo does not link it. So is Gmsh, which meshes the CAD files
#    of the FEM models (jobs prepare, docs/modelos_fem.md).
#  - Everything is compiled on the machine's own architecture for the target one: the replica with CGO_ENABLED=0, and
#    femgo, with OpenBLAS, MUMPS and the libraries of the compilers inside, by a cross compiler.
#  - femgo is compiled in the module fem_go_lib (go mod download, checked by sum.golang.org), with its go.mod: in the
#    module of the replica its dependencies would take other versions (those of NATS raise golang.org/x/net beyond what
#    its grpc builds with). A new version of fem_go_lib reaches the image by FEM_GO_LIB_VERSION; one not published is
#    tried with --build-context library=<folder>, a folder with that repository in fem_go_lib.
########################################

FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS runner-builder
ARG TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY *.go ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go build -ldflags="-s -w" -o /out/fem_runner .

# the source of fem_go_lib, in /fem_go_lib
FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS library
ARG FEM_GO_LIB_VERSION=v0.58.0
RUN set -e; go mod download github.com/osi4iot/fem_go_lib@$FEM_GO_LIB_VERSION; \
    cp -r /go/pkg/mod/github.com/osi4iot/fem_go_lib@$FEM_GO_LIB_VERSION /fem_go_lib; chmod -R u+w /fem_go_lib

# OpenBLAS as in the zips of GiD (gid/solvers/Dockerfile of fem_go_lib): that of Debian 12 (0.3.21) takes its AVX-512
# kernels where the processor has them, and with those of 0.3.20, on the machines of GitHub, MUMPS found singular a model
# that it solves elsewhere. x64 takes the kernels up to Haswell and Zen, arm64 the ARMv8 ones. It has LAPACK inside, and
# its threads are those of OpenMP, as MUMPS calls it from several of them.
FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS openblas
ARG TARGETARCH
ARG OPENBLAS=0.3.28
ARG OPENBLAS_SHA256=f1003466ad074e9b0c8d421a204121100b0751c96fc6fcf3d1456bd12f8a00a1
RUN set -e; case "$TARGETARCH" in arm64) t=aarch64-linux-gnu;; *) t=x86_64-linux-gnu;; esac; echo $t >/target; \
    p=$(echo $t | tr _ -); cross="gcc-$p g++-$p gfortran-$p"; [ "$(dpkg --print-architecture)" = "$TARGETARCH" ] && cross=; \
    apt-get update -q; \
    apt-get install -y -q --no-install-recommends ca-certificates curl make perl gcc g++ gfortran libc6-dev $cross; \
    rm -rf /var/lib/apt/lists/*
RUN set -e; t=$(cat /target); mkdir -p /src /static/lib /static/licenses; cd /src; \
    curl -fsSL --retry 3 -o o.tar.gz https://github.com/OpenMathLib/OpenBLAS/releases/download/v$OPENBLAS/OpenBLAS-$OPENBLAS.tar.gz; \
    echo "$OPENBLAS_SHA256  o.tar.gz" | sha256sum -c; tar xzf o.tar.gz --strip-components 1; \
    if [ "$TARGETARCH" = arm64 ]; then set -- TARGET=ARMV8 DYNAMIC_ARCH=1; \
    else set -- TARGET=CORE2 DYNAMIC_ARCH=1 "DYNAMIC_LIST=CORE2 NEHALEM SANDYBRIDGE HASWELL ZEN"; fi; \
    make -j$(nproc) libs netlib HOSTCC=gcc CC=$t-gcc FC=$t-gfortran AR=$t-ar RANLIB=$t-ranlib BINARY=64 "$@" \
        USE_THREAD=1 USE_OPENMP=1 NUM_THREADS=128 NO_SHARED=1 NO_LAPACKE=1 NO_CBLAS=1 >log 2>&1 || { tail -n 40 log; exit 1; }; \
    cp -L libopenblas.a /static/lib/; cp LICENSE /static/licenses/OpenBLAS.txt; cd /; rm -rf /src

# MUMPS with OpenMP (that of Debian is without it, and in shells it took hardly any profit of more than two processors), and
# femgo with it, AMGCL and the libraries of the compilers inside
FROM openblas AS femgo-builder
COPY --from=library /fem_go_lib/gid/solvers/mumps.sh /mumps.sh
RUN set -e; t=$(cat /target); CC=$t-gcc FC=$t-gfortran AR=$t-ar RANLIB=$t-ranlib sh /mumps.sh /static; \
    for l in gfortran gomp quadmath; do f=$($t-gcc -print-file-name=lib$l.a); [ -f "$f" ] && cp "$f" /static/lib/; done; \
    cp /usr/share/doc/gcc-12-base/copyright /static/licenses/GCC-runtime.txt; ls /static/lib
COPY --from=runner-builder /usr/local/go /usr/local/go
COPY --from=library /fem_go_lib /fem_go_lib
WORKDIR /fem_go_lib
ARG FEM_GO_LIB_VERSION=v0.58.0
RUN --mount=type=cache,target=/root/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build set -e; \
    t=$(cat /target); q=; [ -f /static/lib/libquadmath.a ] && q=-lquadmath; \
    CGO_ENABLED=1 GOOS=linux GOARCH=$TARGETARCH CC=$t-gcc CXX=$t-g++ CGO_CFLAGS="-O2 -I/static/include" CGO_LDFLAGS="-L/static/lib" \
    GOFLAGS=-buildvcs=false /usr/local/go/bin/go build -trimpath -tags "mumps amgcl" -o /out/femgo \
      -ldflags "-s -w -X main.buildVersion=$FEM_GO_LIB_VERSION -extldflags '-static-libstdc++ -static-libgcc -L/static/lib \
      -Wl,--start-group -ldmumps_seq -lzmumps_seq -lmumps_common_seq -lpord_seq -lmpiseq_seq -lopenblas -lgfortran $q -lgomp \
      -Wl,--end-group -lm -lpthread -ldl'" ./cmd/femgo; \
    cp -r /static/licenses /out/; cp fem/amg/include/amgcl/LICENSE.md /out/licenses/AMGCL.txt; \
    mkdir /check; cp gid/solvers/check_*.json /check/; $t-objdump -p /out/femgo | grep NEEDED

FROM opencfd/openfoam-run:2606 AS runtime
# Gmsh (https://gmsh.info), for the CAD files of the jobs prepare: that of Ubuntu, GPL, which femgo runs as a process of its own
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends gmsh >/dev/null && rm -rf /var/lib/apt/lists/*
RUN test -s /etc/ssl/certs/ca-certificates.crt \
    && useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin femrunner
COPY --from=femgo-builder /out/femgo /usr/local/bin/femgo
COPY --from=femgo-builder /out/licenses /usr/share/doc/femgo
COPY --from=runner-builder /out/fem_runner /usr/local/bin/fem_runner
# it solves with both solvers (the first line of each tells the kernel of OpenBLAS), MUMPS with OpenMP
RUN --mount=type=bind,from=femgo-builder,source=/check,target=/check --mount=type=tmpfs,target=/tmp set -e; femgo version; \
    for s in mumps iterative; do OPENBLAS_VERBOSE=2 femgo run -force -o /tmp/$s /check/check_$s.json >/tmp/log 2>&1 || { cat /tmp/log; exit 1; }; \
        cat /tmp/log; [ $s = iterative ] || { grep -q 'with the matrices; .*threads' /tmp/log && ! grep -q 'only in the BLAS' /tmp/log; }; done; \
    openfoam simpleFoam -help >/dev/null; echo "OpenFOAM ready"; \
    mkdir /tmp/gmsh && cd /tmp/gmsh && printf 'SetFactory("OpenCASCADE");\nBox(1) = {0, 0, 0, 1, 1, 1};\n' >box.geo && gmsh box.geo -3 -format msh2 -o box.msh >/dev/null && test -s box.msh && echo "Gmsh ready"
USER femrunner
ENV FEM_RUNNER_CONFIG=/run/secrets/fem_runner_config.yml
# the threads of OpenMP (MUMPS and the iterative solver) sleep as soon as a loop ends: they spin some 3 ms first, and on a
# processor with hyper-threading and cores of two kinds the iterations took three times longer (10 s against 2.8 for 900 k
# equations). femgo sets it itself too
ENV OMP_WAIT_POLICY=PASSIVE
# healthy while connected to NATS (health.go): the CLI waits for every container to be healthy
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 CMD ["/usr/local/bin/fem_runner", "health"]
ENTRYPOINT ["/usr/local/bin/fem_runner"]
