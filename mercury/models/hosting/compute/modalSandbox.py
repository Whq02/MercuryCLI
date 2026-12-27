import json,sys,modal
op,*args=sys.argv[1:]
if op == 'open':
    name,image,key,seconds,idle,volume,cores,memory=args
    setup='''set -eu
umask 077
install -d -m 700 /root/.ssh
printf '%s\n' "$1" > /root/.ssh/authorized_keys
mkdir -p /run/sshd
ssh-keygen -q -t ed25519 -N '' -f /run/mercury_host
exec /usr/sbin/sshd -D -e -f /dev/null -h /run/mercury_host -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o PermitUserEnvironment=no -o GatewayPorts=no -o StreamLocalBindUnlink=yes -o StreamLocalBindMask=0177 -o ClientAliveInterval=15 -o ClientAliveCountMax=4'''
    box=modal.Sandbox.create('sh','-ec',setup,'sh',key,app=modal.App.lookup('mercury-cloud-runners',create_if_missing=True),name=name,image=modal.Image.from_id(image),cpu=(int(cores),int(cores)),memory=(int(memory),int(memory)),timeout=int(seconds),idle_timeout=int(idle),unencrypted_ports=[22],readiness_probe=modal.Probe.with_tcp(22),include_oidc_identity_token=False,volumes={'/mercury-cache':modal.Volume.from_name(volume,create_if_missing=False)} if volume else {})
    try:
        box.wait_until_ready(timeout=min(int(seconds),90))
        host,port=box.tunnels()[22].tcp_socket
        keyread=box.exec('cat','/run/mercury_host.pub')
        pub=keyread.stdout.read().strip(); keyread.wait()
        if keyread.returncode != 0: raise RuntimeError('Could not verify the sandbox SSH host key')
        print(json.dumps(dict(id=box.object_id,host=host,port=port,pub=pub)))
    except BaseException:
        box.terminate(wait=True)
        raise
elif op == 'end':
    key,=args
    box=modal.Sandbox.from_id(key) if key.startswith('sb-') else modal.Sandbox.from_name('mercury-cloud-runners',key,include_terminated=True)
    if box.poll() is None: box.terminate(wait=True)
    if box.poll() is None: raise RuntimeError('Modal did not confirm sandbox termination')
elif op == 'ensure-image':
    app=modal.App.lookup('mercury-cloud-runners',create_if_missing=True)
    if args:
        registry,=args
        image=modal.Image.from_registry(registry,setup_dockerfile_commands=['USER root','ENTRYPOINT []']).run_commands('''set -eu
if command -v apt-get >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends git openssh-server ca-certificates procps libatomic1 curl coreutils util-linux findutils sed grep tar
elif command -v apk >/dev/null; then
    apk add --no-cache git openssh-server ca-certificates procps libatomic curl coreutils util-linux findutils sed grep tar
elif command -v dnf >/dev/null; then
    dnf install -y git openssh-server ca-certificates procps-ng libatomic coreutils util-linux findutils sed grep tar
fi
test -x /usr/sbin/sshd
command -v git >/dev/null''')
    else:
        image=modal.Image.debian_slim(python_version='3.12').apt_install('git','openssh-server','ca-certificates','procps','libatomic1','curl')
    built=image.build(app)
    image_id=getattr(built,'object_id',None) or getattr(image,'object_id',None)
    if not image_id: raise RuntimeError('Modal did not return an image id')
    print(json.dumps(dict(id=image_id)))
else:
    raise ValueError('Unknown sandbox operation')
