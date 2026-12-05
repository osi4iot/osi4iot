# The Blender service of the AI agents: Blender without a screen, with the add-on of the official Blender MCP
# (Blender Lab, GPL-3.0-or-later). pipelines runs the MCP server (blender-mcp, stdio) and points it here through its
# proxy; supervisor.py gives each turn of a conversation a new Blender and removes everything the turn left when it
# ends. The code that the AI agent sends runs inside this container, so it holds no credentials and reaches nothing
# of the platform (in the swarm: blender_net only, root file system read only, /tmp a tmpfs). amd64 only (the Linux
# builds of blender.org).

########################################
# 0) Blender and the add-on, unpacked
########################################
FROM debian:bookworm-slim AS fetch

ARG BLENDER_VERSION=5.2.5
ARG BLENDER_SHA256=6a93f1316ea794dec3027129fbc05f48b368184be25a8f993dd0301a6020a204
# the commit of https://projects.blender.org/lab/blender_mcp whose add-on is installed (that of blender-mcp in pipelines)
ARG BLENDER_MCP_COMMIT=dbbf836

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils git \
    && rm -rf /var/lib/apt/lists/*

RUN series="${BLENDER_VERSION%.*}" \
    && curl -fsSL -o /tmp/blender.tar.xz "https://download.blender.org/release/Blender${series}/blender-${BLENDER_VERSION}-linux-x64.tar.xz" \
    && echo "${BLENDER_SHA256}  /tmp/blender.tar.xz" | sha256sum -c - \
    && mkdir /opt/blender \
    && tar -xJf /tmp/blender.tar.xz -C /opt/blender --strip-components=1 \
    && rm /tmp/blender.tar.xz

RUN git clone --quiet https://projects.blender.org/lab/blender_mcp.git /src/blender_mcp \
    && git -C /src/blender_mcp checkout --quiet "${BLENDER_MCP_COMMIT}"

########################################
# 1) Runtime
########################################
FROM debian:bookworm-slim

# what Blender loads without a screen (X11/GL libraries it links, EGL and Mesa for the renders of Workbench/EEVEE)
RUN apt-get update && apt-get install -y --no-install-recommends \
        libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxext6 libxkbcommon0 libsm6 libice6 \
        libgl1 libegl1 libgl1-mesa-dri libglu1-mesa libwayland-client0 libwayland-cursor0 libwayland-egl1 libdecor-0-0 \
        libgomp1 ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*

COPY --from=fetch /opt/blender /opt/blender
# blender, and blender-python: the Python of Blender, which runs the supervisor
RUN ln -s /opt/blender/blender /usr/local/bin/blender \
    && ln -s "$(ls /opt/blender/*/python/bin/python3.* | head -n1)" /usr/local/bin/blender-python

# the add-on, built as an extension and enabled in preferences that belong to root: the supervisor copies them for
# the Blender of each turn, so that what a turn changes in them does not reach the next one
COPY --from=fetch /src/blender_mcp/addon/blender_mcp_addon /tmp/blender_mcp_addon
RUN mkdir -p /tmp/ext /opt/blender-home \
    && HOME=/opt/blender-home blender --background --factory-startup --command extension build \
        --source-dir /tmp/blender_mcp_addon --output-dir /tmp/ext \
    && HOME=/opt/blender-home blender --background --online-mode --command extension install-file -r user_default \
        --enable /tmp/ext/*.zip \
    && rm -rf /tmp/blender_mcp_addon /tmp/ext /opt/blender-home/.cache \
    && chmod -R a+rX,go-w /opt/blender-home

COPY supervisor.py /opt/supervisor/supervisor.py

# no home of its own to write in: each turn gets one in /tmp (a tmpfs in the swarm, with the root file system
# read only)
RUN useradd --no-create-home --home-dir /nonexistent --uid 1000 blender
USER blender
WORKDIR /tmp

ENV BLENDER_MCP_PORT=9876
EXPOSE 9876

# The supervisor listens on BLENDER_MCP_PORT and starts a new Blender for each turn (supervisor.py); each Blender runs
# the add-on with --online-mode, without which it does not open its socket.
ENTRYPOINT ["tini", "--"]
CMD ["blender-python", "-u", "/opt/supervisor/supervisor.py"]
