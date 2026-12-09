set -eu
install -d -m 700 -o ci -g docker /home/ci/.ssh
install -m 600 -o ci -g docker /proof.pub /home/ci/.ssh/authorized_keys
ssh-keygen -A >/dev/null
DOCKER_TLS_CERTDIR= dockerd-entrypoint.sh dockerd --host=unix:///var/run/docker.sock >/var/log/dockerd.log 2>&1 &
exec /usr/sbin/sshd -D -e -o PermitRootLogin=no -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no
