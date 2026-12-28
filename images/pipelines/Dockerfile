########################################
# How this file keeps the build short (both architectures, CPU and GPU images):
#
#  - Nothing is compiled or installed under QEMU emulation: the stages that work run on the machine's own
#    architecture (--platform=$BUILDPLATFORM) and produce the files of the target one (Go with a cross C compiler,
#    uv with --python-platform, plain downloads). Only the small "apt-get install" of the runtime is emulated.
#  - The Go build cache is a cache mount: a change compiles the packages it touches, not everything.
#  - In the runtime the layers go from what changes least to what changes most, the pipelines binary last: a change
#    in the code uploads (and the nodes download) that binary, not the models nor the CUDA libraries.
########################################

########################################
# 0) Python builder: the venvs, made with uv
########################################
# A fixed version: with "latest" each release of uv (several a week) built the venvs again. A stage of its own:
# "COPY --from=<image>" would take the uv of the target architecture.
FROM --platform=$BUILDPLATFORM ghcr.io/astral-sh/uv:0.13.15 AS uv

FROM --platform=$BUILDPLATFORM python:3.12-slim AS python-builder

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/*

COPY --from=uv /uv /usr/local/bin/uv
ENV UV_LINK_MODE=copy

ARG TARGETARCH
WORKDIR /mcp_servers_python

# The platform of the wheels, for uv: a glibc not newer than that of the runtime (Debian 13: 2.41).
RUN case "$TARGETARCH" in \
      amd64) echo x86_64-manylinux_2_34 ;; \
      arm64) echo aarch64-manylinux_2_34 ;; \
      *) echo "Architecture not supported: $TARGETARCH" >&2; exit 1 ;; \
    esac > /tmp/python_platform

# blender-mcp, the MCP server of Blender (Blender Lab, GPL-3.0-or-later; run as a separate process), in its own venv:
# it sends the agent's code to the platform's Blender service (images/blender, the same commit of its add-on). Its
# dependencies are those of mcp_servers/blender_mcp/requirements.txt (with their hashes).
# The dependencies of both venvs are wheels only (--only-binary): one without a wheel for the target is an error here,
# it would be compiled for the wrong architecture.
ARG BLENDER_MCP_COMMIT=dbbf836
COPY mcp_servers/blender_mcp/requirements.txt /tmp/blender_mcp_requirements.txt
RUN P=$(cat /tmp/python_platform) \
    && git clone --quiet https://projects.blender.org/lab/blender_mcp.git /tmp/blender_mcp \
    && git -C /tmp/blender_mcp checkout --quiet "${BLENDER_MCP_COMMIT}" \
    && uv venv /opt/blender-mcp \
    && export VIRTUAL_ENV=/opt/blender-mcp \
    && uv pip install --no-cache --python-platform "$P" --only-binary :all: --require-hashes -r /tmp/blender_mcp_requirements.txt \
    && uv pip install --no-cache --python-platform "$P" --no-deps /tmp/blender_mcp/mcp \
    && rm -rf /tmp/blender_mcp /tmp/blender_mcp_requirements.txt

# mcp_calculate_server (not editable: it stays inside the venv).
# The dependencies are the exact versions of uv.lock (with their hashes),
# not whatever is newest on PyPI when the image is built: an unpinned
# resolve once brought in mcp 2.x, which dropped mcp.server.fastmcp, and
# the server no longer started. To upgrade them: `uv lock --upgrade` in
# mcp_servers/mcp_calculate_server, and commit uv.lock.
COPY mcp_servers/mcp_calculate_server/ ./mcp_calculate_server/
RUN P=$(cat /tmp/python_platform) \
    && uv venv /opt/venv \
    && export VIRTUAL_ENV=/opt/venv \
    && cd mcp_calculate_server \
    && uv export --frozen --no-dev --no-emit-project --quiet -o /tmp/requirements.txt \
    && uv pip install --no-cache --python-platform "$P" --only-binary :all: --require-hashes -r /tmp/requirements.txt \
    && uv pip install --no-cache --python-platform "$P" --no-deps . \
    && rm /tmp/requirements.txt

########################################
# 1) Go builders: the binaries (DuckDB and the tokenizers linked statically)
########################################
# The modules, once for both architectures. go.sum is checked as they are downloaded.
# Go 1.26: required by agent-sdk-go (the AiAgent nodes' agents).
FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS go-modules
WORKDIR /src
COPY go.mod go.sum ./
COPY mcp_servers/current_date/go.mod mcp_servers/current_date/go.sum ./mcp_servers/current_date/
COPY mcp_servers/fem_results/go.mod mcp_servers/fem_results/go.sum ./mcp_servers/fem_results/
COPY mcp_servers/chat_data/go.mod mcp_servers/chat_data/go.sum ./mcp_servers/chat_data/
RUN go mod download \
    && for d in current_date fem_results chat_data; do (cd mcp_servers/$d && go mod download) || exit 1; done

# The C and C++ compilers of the target (CGO): those of the image when it is the machine's own architecture,
# otherwise Debian's cross compilers, of the same version. CC and CXX go in "go env", for every step below.
FROM go-modules AS go-toolchain
ARG BUILDARCH
ARG TARGETARCH
RUN if [ "$BUILDARCH" != "$TARGETARCH" ]; then \
      case "$TARGETARCH" in \
        amd64) T=x86_64-linux-gnu; P=x86-64-linux-gnu ;; \
        arm64) T=aarch64-linux-gnu; P=aarch64-linux-gnu ;; \
        *) echo "Architecture not supported: $TARGETARCH"; exit 1 ;; \
      esac \
      && apt-get update \
      && apt-get install -y --no-install-recommends "gcc-$P" "g++-$P" "libc6-dev-${TARGETARCH}-cross" \
      && rm -rf /var/lib/apt/lists/* \
      && go env -w CC="$T-gcc" CXX="$T-g++"; \
    fi \
    && go env -w GOOS=linux GOARCH="$TARGETARCH"

# The MCP servers that are modules of their own: a change in pipelines does not build them again.
FROM go-toolchain AS mcp-builder
COPY mcp_servers/current_date/main.go ./mcp_servers/current_date/
COPY mcp_servers/fem_results/main.go mcp_servers/fem_results/handlers.go mcp_servers/fem_results/values.go ./mcp_servers/fem_results/
COPY mcp_servers/chat_data/main.go mcp_servers/chat_data/xlsx.go ./mcp_servers/chat_data/
# fem_results and chat_data (the CSV/Excel tables attached to the chat): DuckDB, CGO linked statically (no .so to copy)
RUN --mount=type=cache,id=pipelines-go-build,target=/root/.cache/go-build \
    mkdir -p /out \
    && (cd mcp_servers/current_date && CGO_ENABLED=0 go build -ldflags="-s -w" -o /out/current_date .) \
    && (cd mcp_servers/fem_results && CGO_ENABLED=1 go build -ldflags="-s -w" -o /out/fem_results .) \
    && (cd mcp_servers/chat_data && CGO_ENABLED=1 go build -ldflags="-s -w" -o /out/chat_data .)

FROM go-toolchain AS builder
ARG TARGETARCH

# libtokenizers.a (Hugging Face tokenizers, Rust) for the knowledge bases'
# embedding model: the prebuilt static library of the version in go.mod.
# Taken from assets/tokenizers_linux_<arch>/ (libtokenizers.a and a VERSION
# file with that version; fetch_build_libs.sh leaves them there) when it is
# there, like the ONNX Runtime libraries; otherwise downloaded from GitHub,
# with retries (it answers 502/504 now and then).
# --build-arg OFFLINE=1: fail instead of downloading.
ARG OFFLINE=0
RUN --mount=type=bind,source=assets,target=/tmp/assets \
    TOKENIZERS_VERSION=$(awk '$1 == "github.com/daulet/tokenizers" {print $2}' go.mod) \
    && test -n "$TOKENIZERS_VERSION" \
    && L="/tmp/assets/tokenizers_linux_${TARGETARCH}" \
    && mkdir -p /usr/local/lib/tokenizers \
    && if [ -f "$L/libtokenizers.a" ] && [ "$(cat "$L/VERSION" 2>/dev/null)" = "$TOKENIZERS_VERSION" ]; then \
         echo "tokenizers ${TOKENIZERS_VERSION}: assets/tokenizers_linux_${TARGETARCH}" \
         && cp "$L/libtokenizers.a" /usr/local/lib/tokenizers/; \
       elif [ "$OFFLINE" = "1" ]; then \
         echo "OFFLINE=1 and assets/tokenizers_linux_${TARGETARCH} has no libtokenizers.a ${TOKENIZERS_VERSION}" \
              "(VERSION: $(cat "$L/VERSION" 2>/dev/null || echo none)): run fetch_build_libs.sh" && exit 1; \
       else \
         if [ -f "$L/libtokenizers.a" ]; then \
           echo "assets/tokenizers_linux_${TARGETARCH} is not ${TOKENIZERS_VERSION} (VERSION file): downloading it"; \
         fi \
         && curl -fsSL --retry 6 --retry-delay 5 --retry-all-errors \
              "https://github.com/daulet/tokenizers/releases/download/${TOKENIZERS_VERSION}/libtokenizers.linux-${TARGETARCH}.tar.gz" \
              -o /tmp/libtokenizers.tar.gz \
         && tar -xzf /tmp/libtokenizers.tar.gz -C /usr/local/lib/tokenizers \
         && rm /tmp/libtokenizers.tar.gz; \
       fi \
    && test -f /usr/local/lib/tokenizers/libtokenizers.a

COPY main.go ./
COPY admin/ ./admin/
COPY agentdata/ ./agentdata/
COPY basemaps/ ./basemaps/
COPY common/ ./common/
COPY config/ ./config/
COPY dsp/ ./dsp/
COPY duckdb/ ./duckdb/
COPY flows_manager/ ./flows_manager/
COPY function_library/ ./function_library/
COPY geo/ ./geo/
COPY grib/ ./grib/
COPY geotiff/ ./geotiff/
COPY geometry/ ./geometry/
COPY leader_election/ ./leader_election/
COPY llmagent/ ./llmagent/
COPY llmusage/ ./llmusage/
COPY iotdb/ ./iotdb/
COPY logger/ ./logger/
COPY message/ ./message/
COPY nats/ ./nats/
COPY nodes/ ./nodes/
COPY pipelinelog/ ./pipelinelog/
COPY s3folder/ ./s3folder/
COPY safehttp/ ./safehttp/
COPY telegram/ ./telegram/
COPY timeparser/ ./timeparser/
COPY utils/ ./utils/
COPY rag/ ./rag/
# doc_info (MCP server: the agents' documents, read from the bucket).
# Part of the pipelines module, so it shares its go.mod: only main.go is
# copied, so a go.mod left in its folder (which would make it a separate
# module, outside pipelines) cannot break the build.
# sensor_history and asset_state (MCP servers: the sensors' history and the
# assets' states of the digital twin's group, read through pipelines' agent
# data endpoint, package agentdata). Part of the pipelines module, like
# doc_info; they use only agentdata/client (standard library) and mcp-go.
# sensor_history has several files (main.go, charts.go): all its .go.
# geo_data (the geo sets of the slides, read by the same endpoint) and
# asset_graph (the group's asset graph, which the endpoint asks admin_api) too.
COPY mcp_servers/doc_info/main.go ./mcp_servers/doc_info/
COPY mcp_servers/sensor_history/*.go ./mcp_servers/sensor_history/
COPY mcp_servers/asset_state/main.go ./mcp_servers/asset_state/
COPY mcp_servers/asset_graph/main.go ./mcp_servers/asset_graph/
COPY mcp_servers/geo_data/main.go ./mcp_servers/geo_data/
RUN --mount=type=cache,id=pipelines-go-build,target=/root/.cache/go-build \
    mkdir -p /out \
    && CGO_ENABLED=1 CGO_LDFLAGS="-L/usr/local/lib/tokenizers" go build -ldflags="-s -w" -o /out/pipelines . \
    && CGO_ENABLED=0 go build -ldflags="-s -w" -o /out/ ./mcp_servers/doc_info ./mcp_servers/sensor_history ./mcp_servers/asset_state ./mcp_servers/asset_graph ./mcp_servers/geo_data

########################################
# 1b) GPU libraries (only with ORT_FLAVOR=gpu)
#
#  - ONNX Runtime GPU build: libonnxruntime + its CUDA provider libraries,
#    which ORT loads from the directory of libonnxruntime.
#  - CUDA + cuDNN user-space libraries, from NVIDIA's pip wheels. The
#    driver (libcuda.so) is NOT here: the NVIDIA container runtime
#    injects the host's one when the container starts on a GPU node.
#
#  amd64: ORT 1.25.1, official GPU tarball, CUDA 12.8 + cuDNN 9.
#  arm64: ORT 1.31.0, CUDA 13 + cuDNN 9 (e.g. AWS g5g, Graviton2 + T4G).
#         Microsoft publishes no Linux ARM64 GPU tarball; the libraries
#         come from the official onnxruntime-gpu wheel, which ships the
#         C API library (libonnxruntime.so) next to the CUDA provider.
#         onnxruntime_go (C API 23) works with it: newer ORT versions keep
#         serving older API versions. Needs an NVIDIA driver >= 580 (CUDA
#         13) on the host.
#
# Runs on the BUILD platform and fetches the TARGET's wheels with
# "pip --platform", so the arm64 image needs no QEMU emulation.
# With ORT_FLAVOR=cpu /opt/nvidia stays empty and the ONNX Runtime is the CPU
# one of assets/.
#
# /out/ort is the content of /pipelines/assets: the library at the path the
# Go code loads (amd64: onnxruntime.so, arm64: onnxruntime_arm64.so), with
# its provider libraries next to it in the GPU build.
########################################
FROM --platform=$BUILDPLATFORM python:3.12-slim AS gpu-libs
ARG TARGETARCH
ARG ORT_FLAVOR=cpu
ARG ORT_VERSION_AMD64=1.25.1
ARG ORT_VERSION_ARM64=1.31.0

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates unzip \
    && rm -rf /var/lib/apt/lists/*

# ONNX Runtime GPU for amd64: from assets/onnx_runtime_linux_amd64_gpu/
# (libonnxruntime.so.<version> and its libonnxruntime_providers_*.so) when it
# has the version of ORT_VERSION_AMD64, otherwise from GitHub (with retries),
# like libtokenizers.
ARG OFFLINE=0
RUN --mount=type=bind,source=assets,target=/tmp/assets \
    O="/out/ort/onnx_runtime_linux_${TARGETARCH}" \
    && mkdir -p "$O" /opt/nvidia \
    && if [ "$ORT_FLAVOR" = "gpu" ] && [ "$TARGETARCH" = "amd64" ]; then \
         V=${ORT_VERSION_AMD64} \
         && L=/tmp/assets/onnx_runtime_linux_amd64_gpu \
         && if [ -f "$L/libonnxruntime.so.${V}" ]; then \
              echo "onnxruntime ${V}: assets/onnx_runtime_linux_amd64_gpu" \
              && cp "$L/libonnxruntime.so.${V}" "$O"/onnxruntime.so \
              && cp "$L"/libonnxruntime_providers_*.so "$O"/; \
            elif [ "$OFFLINE" = "1" ]; then \
              echo "OFFLINE=1 and assets/onnx_runtime_linux_amd64_gpu has no libonnxruntime.so.${V}: run fetch_build_libs.sh gpu" && exit 1; \
            else \
              curl -fsSL --retry 6 --retry-delay 5 --retry-all-errors \
                "https://github.com/microsoft/onnxruntime/releases/download/v${V}/onnxruntime-linux-x64-gpu-${V}.tgz" \
                -o /tmp/onnxruntime.tgz \
              && tar xzf /tmp/onnxruntime.tgz -C /tmp \
              && cp "/tmp/onnxruntime-linux-x64-gpu-${V}/lib/libonnxruntime.so.${V}" "$O"/onnxruntime.so \
              && cp /tmp/onnxruntime-linux-x64-gpu-${V}/lib/libonnxruntime_providers_*.so "$O"/ \
              && rm -rf /tmp/onnxruntime-linux-x64-gpu-* /tmp/onnxruntime.tgz; \
            fi \
         && pip install --no-cache-dir --no-deps --target /opt/nvidia \
              --only-binary=:all: --python-version 3.12 --implementation cp \
              --platform manylinux2014_x86_64 --platform manylinux_2_17_x86_64 \
              --platform manylinux_2_27_x86_64 --platform manylinux_2_28_x86_64 \
              "nvidia-cuda-runtime-cu12==12.8.90" \
              "nvidia-cublas-cu12==12.8.4.1" \
              "nvidia-cufft-cu12==11.3.3.83" \
              "nvidia-curand-cu12==10.3.9.90" \
              "nvidia-cudnn-cu12==9.10.2.21"; \
       elif [ "$ORT_FLAVOR" = "gpu" ] && [ "$TARGETARCH" = "arm64" ]; then \
         V=${ORT_VERSION_ARM64} \
         && pip download --no-cache-dir --no-deps -d /tmp/ortwhl \
              --only-binary=:all: --python-version 3.12 --implementation cp \
              --platform manylinux_2_34_aarch64 \
              "onnxruntime-gpu==${V}" \
         && unzip -q -j /tmp/ortwhl/onnxruntime_gpu-*.whl \
              "onnxruntime/capi/libonnxruntime.so.${V}" \
              "onnxruntime/capi/libonnxruntime_providers_shared.so" \
              "onnxruntime/capi/libonnxruntime_providers_cuda.so" \
              -d /tmp/ortlib \
         && cp "/tmp/ortlib/libonnxruntime.so.${V}" "$O"/onnxruntime_arm64.so \
         && cp /tmp/ortlib/libonnxruntime_providers_*.so "$O"/ \
         && pip install --no-cache-dir --no-deps --target /opt/nvidia \
              --only-binary=:all: --python-version 3.12 --implementation cp \
              --platform manylinux2014_aarch64 --platform manylinux_2_17_aarch64 \
              --platform manylinux_2_27_aarch64 --platform manylinux_2_28_aarch64 \
              "nvidia-cuda-runtime==13.4.92" \
              "nvidia-cublas==13.8.1.7" \
              "nvidia-curand==10.4.4.72" \
              "nvidia-cuda-nvrtc==13.4.92" \
              "nvidia-cudnn-cu13==9.27.0.42" \
         && rm -rf /tmp/ortwhl /tmp/ortlib; \
       else \
         case "$TARGETARCH" in \
           amd64) f=onnxruntime.so ;; \
           arm64) f=onnxruntime_arm64.so ;; \
           *) echo "Architecture not supported: $TARGETARCH" && exit 1 ;; \
         esac \
         && cp "/tmp/assets/onnx_runtime_linux_${TARGETARCH}/$f" "$O"/; \
       fi \
    && chmod 755 "$O"/*.so

########################################
# 1c) Downloads that are the same whatever the code
########################################
FROM --platform=$BUILDPLATFORM python:3.12-slim AS downloads
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Embedding model of the knowledge bases (RAG): multilingual-e5-small,
# int8 quantized ONNX (118 MB, for CPU), with its tokenizer. The GPU
# image also has the float32 model (470 MB), for the groups whose
# embeddings run on CUDA: the quantized operators have no CUDA kernels.
# config: rag.modelDir.
FROM downloads AS e5-model
ARG E5_MODEL_REPO=https://huggingface.co/Xenova/multilingual-e5-small/resolve/main
RUN mkdir -p /out/common /out/gpu \
    && curl -fsSL --retry 6 --retry-delay 5 --retry-all-errors "${E5_MODEL_REPO}/onnx/model_quantized.onnx" \
         -o /out/common/model_quantized.onnx \
    && curl -fsSL --retry 6 --retry-delay 5 --retry-all-errors "${E5_MODEL_REPO}/tokenizer.json" \
         -o /out/common/tokenizer.json
ARG ORT_FLAVOR=cpu
RUN if [ "$ORT_FLAVOR" = "gpu" ]; then \
         curl -fsSL --retry 6 --retry-delay 5 --retry-all-errors "${E5_MODEL_REPO}/onnx/model.onnx" \
           -o /out/gpu/model.onnx; \
       fi

# DuckDB extensions, of the version of DuckDB in go.mod
FROM downloads AS duckdb-extensions
ARG TARGETARCH
ARG DUCKDB_VERSION=v1.5.2
RUN mkdir -p /out \
    && case "$TARGETARCH" in \
         amd64|arm64) ;; \
         *) echo "Architecture not supported: ${TARGETARCH}" && exit 1 ;; \
       esac \
    && for x in httpfs postgres_scanner; do \
         curl -fsSL --retry 6 --retry-delay 5 --retry-all-errors \
              "https://extensions.duckdb.org/${DUCKDB_VERSION}/linux_${TARGETARCH}/$x.duckdb_extension.gz" \
              -o "/out/$x.duckdb_extension.gz" \
         && gunzip "/out/$x.duckdb_extension.gz" || exit 1; \
       done

########################################
# 2) Runtime: from what changes least to what changes most
########################################
FROM python:3.12-slim AS runtime

# libeccodes0: ecCodes of ECMWF (with its definitions, libeccodes-data), which the package grib opens with dlopen to
# read the GRIB files of the weather models (docs/mapas.md §5.1).
RUN apt-get update && apt-get install -y --no-install-recommends \
    tzdata curl ca-certificates poppler-utils libeccodes0 \
    && update-ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && addgroup --system pipelines_group \
    && adduser --system --ingroup pipelines_group --home /home/pipelines pipelines \
    && mkdir -p /home/pipelines /tmp/duckdb \
    && chown pipelines:pipelines_group /home/pipelines /tmp/duckdb

ENV PATH="/opt/venv/bin:${PATH}"
ENV DUCKDB_VERSION=v1.5.2
ENV DUCKDB_EXT_DIR=/tmp/duckdb/extensions
# The pipelines user writes in /tmp/duckdb
ENV HOME=/tmp/duckdb
# amd64 (CUDA 12 wheels): one folder per library. arm64 (CUDA 13 wheels):
# nvidia/cu13/lib. cuDNN: nvidia/cudnn/lib on both. Folders that do not
# exist are ignored by the loader.
ENV LD_LIBRARY_PATH="/opt/nvidia/nvidia/cu13/lib:/opt/nvidia/nvidia/cuda_runtime/lib:/opt/nvidia/nvidia/cublas/lib:/opt/nvidia/nvidia/cufft/lib:/opt/nvidia/nvidia/curand/lib:/opt/nvidia/nvidia/cudnn/lib"
# Read by the NVIDIA container runtime (only on GPU nodes, ignored elsewhere).
ENV NVIDIA_DRIVER_CAPABILITIES="compute,utility"

# The large files. --link: their layers do not depend on those before, so a new base image or a change in another
# one does not make nor upload them again. (Not for what goes under /tmp: --link would make that folder anew, without
# its permissions.)
COPY --link --from=e5-model /out/common/ /pipelines/assets/embeddings/multilingual-e5-small/
COPY --link --from=e5-model /out/gpu/ /pipelines/assets/embeddings/multilingual-e5-small/
COPY --link --from=gpu-libs /opt/nvidia/ /opt/nvidia/
COPY --link --from=gpu-libs /out/ort/ /pipelines/assets/
COPY --from=duckdb-extensions --chown=pipelines:pipelines_group /out/ ${DUCKDB_EXT_DIR}/

# Python venvs. blender-mcp is not in PATH: the AI Agent nodes run /opt/blender-mcp/bin/blender-mcp
COPY --from=python-builder --chown=pipelines:pipelines_group /opt/blender-mcp /opt/blender-mcp
COPY --from=python-builder --chown=pipelines:pipelines_group /opt/venv /opt/venv

WORKDIR /pipelines
# Only /pipelines and its data folder belong to the pipelines user: the
# assets (libraries and models, more than 1 GB in the -gpu image) are only
# read. A "chown -R /pipelines" would store all of them again in its layer.
RUN mkdir -p data && chown pipelines:pipelines_group /pipelines /pipelines/data

COPY --chown=pipelines:pipelines_group --chmod=755 entrypoint.sh /usr/local/bin/entrypoint.sh

# Go binaries, the one of pipelines last
COPY --link --from=mcp-builder /out/ /usr/local/bin/
COPY --link --from=builder /out/doc_info /out/sensor_history /out/asset_state /out/asset_graph /out/geo_data /usr/local/bin/
COPY --link --from=builder /out/pipelines /usr/local/bin/pipelines

USER pipelines

EXPOSE 3300
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:3300/health || exit 1

ENTRYPOINT ["entrypoint.sh"]
