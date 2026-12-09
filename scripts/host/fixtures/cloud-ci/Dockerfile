FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git openssh-server procps && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_* && useradd --create-home --shell /bin/bash ci && mkdir -p /run/sshd
COPY serve.sh /usr/local/bin/ci-sshd
CMD ["sh", "/usr/local/bin/ci-sshd"]
