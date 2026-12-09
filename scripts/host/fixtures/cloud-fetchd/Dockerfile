FROM docker.io/library/debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git openssh-server procps curl wget ca-certificates openssl && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_* && useradd --create-home --shell /bin/bash ci && mkdir -p /run/sshd
COPY serve.sh /usr/local/bin/ci-sshd
CMD ["sh", "/usr/local/bin/ci-sshd"]
