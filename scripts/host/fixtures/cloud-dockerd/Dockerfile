FROM docker.io/library/docker:dind@sha256:637dfe00c0d4978768f4037864ecf8cb35f7a7ca6125f588fda21846f324141f
RUN apk add --no-cache openssh busybox-static && rm -f /etc/ssh/ssh_host_* && adduser -D -s /bin/sh -G docker ci && echo 'ci:*' | chpasswd -e
COPY serve.sh /usr/local/bin/ci-sshd
ENTRYPOINT []
CMD ["sh", "/usr/local/bin/ci-sshd"]
