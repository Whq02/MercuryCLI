{ lib, stdenvNoCC, fetchurl, writeShellScript, writeShellScriptBin, buildFHSEnv, git, release, system }:
let
  inherit (release) version;
  pin = release.systems.${system};
  binary = fetchurl { inherit (pin) url sha256; };
  archive = asset: fetchurl {
    url = "${builtins.dirOf pin.url}/packs/${asset.archive}";
    inherit (asset) sha256;
  };
  packs = lib.concatMapStringsSep "\n" (asset: ''
    ln -s ${archive asset} "$dest/packs/"${lib.escapeShellArg asset.archive}
  '') pin.packs;
  linux = stdenvNoCC.hostPlatform.isLinux;
  node = lib.findFirst (a: a.key == "node" && lib.hasSuffix ".tar.gz" a.archive)
    (throw "No Linux Node archive for ${system}") pin.packs;
  fhs = buildFHSEnv {
    name = "quicksilver-fhs";
    targetPkgs = pkgs: with pkgs; [
      git glibc stdenv.cc.cc.lib zlib openssl libxcrypt-legacy libffi bzip2 xz zstd
      ncurses readline sqlite util-linux alsa-lib libpulseaudio libGL glib nss nspr
      expat libxkbcommon libx11 libxtst libxrandr libxcursor libxi
    ];
    runScript = writeShellScript "quicksilver-in-fhs" ''exec "$@"'';
  };
  launcher = writeShellScriptBin "quicksilver" ''
    case "$0" in
      /*) invoked="$0" ;;
      */*) invoked="$PWD/$0" ;;
      *) invoked="$(command -v -- "$0")" ;;
    esac
    prefix="''${invoked%/bin/quicksilver}"
    entry="$prefix/libexec/quicksilver/quicksilver"
    if [ ! -x "$entry" ] || [ ! "$entry" -ef "@out@/libexec/quicksilver/quicksilver" ]; then
      entry="@out@/libexec/quicksilver/quicksilver"
    fi
    export QUICKSILVER_NIX_ENTRY="$entry"
    export PATH="''${PATH:+$PATH:}${lib.makeBinPath [ git ]}"
    ${lib.optionalString linux ''
      if ! "@out@/nix-support/node" --version >/dev/null 2>&1; then
        exec ${fhs}/bin/quicksilver-fhs "$entry" "$@"
      fi
    ''}
    exec "$entry" "$@"
  '';
in stdenvNoCC.mkDerivation {
  pname = "quicksilver";
  inherit version;
  dontUnpack = true;
  dontBuild = true;
  dontFixup = true;
  installPhase = ''
    dest="$out/libexec/quicksilver"
    mkdir -p "$out/bin" "$out/nix-support" "$dest/packs"
    install -m 0555 ${binary} "$dest/quicksilver"
    printf 'libexec/quicksilver\n' > "$out/nix-support/mercury"
    ${packs}
    ${lib.optionalString linux ''
      tar -xOzf ${archive node} --wildcards '*/bin/node' > "$out/nix-support/node"
      chmod 0555 "$out/nix-support/node"
    ''}
    substitute ${launcher}/bin/quicksilver "$out/bin/quicksilver" --subst-var out
    chmod 0555 "$out/bin/quicksilver"
  '';
  meta = {
    description = "Mercury terminal development harness";
    mainProgram = "quicksilver";
    platforms = builtins.attrNames release.systems;
  };
}
