FROM docker.io/oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS builder
RUN apt-get update && apt-get install -y --no-install-recommends unzip && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/mercury-source
COPY package.json bun.lock bunfig.toml ./
COPY scripts/vendor/patches ./scripts/vendor/patches
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile
COPY . .
RUN --mount=type=cache,target=/srv/mercury-source/vendor/node \
    --mount=type=cache,target=/srv/mercury-source/vendor/python \
    --mount=type=cache,target=/srv/mercury-source/vendor/brush \
    --mount=type=cache,target=/srv/mercury-source/vendor/pyright \
    --mount=type=cache,target=/srv/mercury-source/vendor/debugpy \
    --mount=type=cache,target=/srv/mercury-source/vendor/js-debug \
    --mount=type=cache,target=/srv/mercury-source/vendor/grammars \
    --mount=type=cache,target=/srv/mercury-source/vendor/pdfjs \
    --mount=type=cache,target=/srv/mercury-source/vendor/json-query \
    bun run scripts/vendor/fetch-node.ts --platform linux-x64 \
 && bun run scripts/vendor/fetch-python.ts --platform linux-x64 \
 && bun run scripts/vendor/fetch-brush.ts --platform linux-x64 \
 && bun run scripts/vendor/fetch-pyright.ts \
 && bun run scripts/vendor/fetch-debugpy.ts \
 && bun run scripts/vendor/fetch-js-debug.ts \
 && bun run scripts/vendor/fetch-grammars.ts \
 && bun run scripts/vendor/fetch-pdfjs.ts \
 && bun run scripts/vendor/fetch-json-query.ts \
 && bun run build.ts --target linux-x64 \
 && rm dist/splash.mjs dist/splash-core.mjs

FROM docker.io/library/debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git libatomic1 procps && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --uid 1000 --shell /bin/bash mercury \
 && mkdir -p /work \
 && chown mercury:mercury /work \
 && git config --system --add safe.directory /work
COPY --from=builder --chown=mercury:mercury /srv/mercury-source/dist /opt/mercury
RUN printf '#!/bin/sh\nexec /opt/mercury/vendor/node/bin/node /opt/mercury/mercury.mjs "$@"\n' > /usr/local/bin/mercury \
 && chmod 755 /usr/local/bin/mercury
ENV MERCURY_CONFIG_DIR=/home/mercury/.mercury \
    PATH=/opt/mercury/vendor/node/bin:${PATH}
USER mercury
WORKDIR /work
ENTRYPOINT ["mercury"]
CMD ["run"]
