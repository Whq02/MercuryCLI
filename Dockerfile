# syntax=docker/dockerfile:1
FROM --platform=linux/amd64 debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates git openssh-client procps ripgrep imagemagick ffmpeg \
    poppler-utils tesseract-ocr libstdc++6 libicu72 libgomp1 zlib1g libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /bin/bash mercury \
    && install -d -o mercury -g mercury /work
ENV HOME=/home/mercury
WORKDIR /work

FROM runtime AS builder
RUN apt-get update && apt-get install -y --no-install-recommends build-essential pkg-config xz-utils
WORKDIR /src
COPY build ./
COPY seed/ seed/
COPY compiler/ compiler/
COPY library/ library/
COPY secure/ secure/
COPY mercury/ mercury/
COPY vendor/ vendor/
COPY engines/ engines/
COPY editor/ editor/
COPY quicksilver/ quicksilver/
RUN ./build
USER mercury
RUN .mercury/bin/quicksilver install --packs @origin

FROM runtime
COPY --from=builder /src/.mercury/bin/quicksilver /usr/local/bin/mercury
COPY --from=builder /src/.mercury/bin/quickls /usr/local/bin/quickls
COPY --from=builder --chown=mercury:mercury /home/mercury/.quicksilver/ /home/mercury/.quicksilver/
USER mercury
ENTRYPOINT ["mercury"]
CMD ["run"]
