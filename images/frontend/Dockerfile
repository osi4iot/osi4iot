# => Build container
# On the platform of the machine that builds ($BUILDPLATFORM), once: what it makes (dist: JS, CSS, the Vosk models)
# is the same for every architecture, and the arm64 build under QEMU took more than 10 minutes. Only the nginx stage
# below is built for each platform.
FROM --platform=$BUILDPLATFORM node:24-alpine AS builder
RUN npm install -g pnpm@12.11.2
WORKDIR /app
COPY ./app/package.json ./app/pnpm-lock.yaml ./app/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
# the models of Vosk (background mode of the chat), in their own layer: downloaded again only when the script changes
RUN apk add --no-cache curl
COPY ./app/fetch_vosk_models.sh ./
RUN sh fetch_vosk_models.sh
# the fonts and icons of the base maps of the Map panel, also in their own layer
COPY ./app/fetch_map_assets.sh ./
RUN sh fetch_map_assets.sh
COPY ./app/. .
RUN pnpm build

# => Run container
FROM nginx:1.25.3

# Nginx config
COPY ./nginx.conf /etc/nginx/nginx.conf

# Static build
COPY --from=builder /app/dist /static/

# Default port exposure
EXPOSE 80

# Copy entry_script.sh script to container
COPY entry_script.sh /src/scripts/entry_script.sh
RUN chmod +x /src/scripts/entry_script.sh

# Setting HEALTHCHECK
HEALTHCHECK --interval=10s --timeout=3s \
    CMD curl -f http://localhost/health || exit 1

# Start Nginx server
ENTRYPOINT ["/src/scripts/entry_script.sh"]