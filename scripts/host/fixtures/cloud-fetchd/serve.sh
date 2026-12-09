set -eu
install -d -m 700 -o ci -g ci /home/ci/.ssh
install -m 600 -o ci -g ci /proof.pub /home/ci/.ssh/authorized_keys
ssh-keygen -A >/dev/null
exec /usr/sbin/sshd -D -e -o PermitRootLogin=no -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no
