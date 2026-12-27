{ lib, stdenvNoCC, fetchurl, writeShellScript, writeShellScriptBin, buildFHSEnv, git, release, system }:
let
  inherit (release) version;
  pin = release.systems.${system};
  archive = fetchurl { inherit (pin) url sha256; };
  tools = lib.optionalString (pin ? tools) ''
    tar -xf ${fetchurl { inherit (pin.tools) url sha256; }} -C "$dest" --strip-components=1
  '';
  checks = builtins.toFile "mercury-pack-sha256"
    (lib.concatMapStrings (asset: "${asset.sha256}  ${asset.archive}\n") pin.packs);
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
  launcher = writeShellScriptBin "mercury" ''
    case "$0" in
      /*) invoked="$0" ;;
      */*) invoked="$PWD/$0" ;;
      *) invoked="$(command -v -- "$0")" ;;
    esac
    bindir="''${invoked%/*}"
    prefix="''${bindir%/bin}"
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
  pname = "mercury";
  inherit version;
  dontUnpack = true;
  dontBuild = true;
  dontFixup = true;
  installPhase = ''
    dest="$out/libexec/quicksilver"
    mkdir -p "$out/bin" "$out/nix-support" "$dest"
    tar -xzf ${archive} -C "$dest" --strip-components=1
    ${tools}
    mv "$dest/mercury" "$dest/quicksilver"
    chmod 0555 "$dest/quicksilver"
    (cd "$dest/packs" && sha256sum -c ${checks})
    printf 'libexec/quicksilver\n' > "$out/nix-support/mercury"
    ${lib.optionalString linux ''
      tar -xOzf "$dest/packs/"${lib.escapeShellArg node.archive} --wildcards '*/bin/node' > "$out/nix-support/node"
      chmod 0555 "$out/nix-support/node"
    ''}
    substitute ${launcher}/bin/mercury "$out/bin/mercury" --subst-var out
    chmod 0555 "$out/bin/mercury"
    ln -s mercury "$out/bin/quicksilver"
  '';
  meta = {
    description = "Mercury terminal development harness";
    mainProgram = "mercury";
    platforms = builtins.attrNames release.systems;
  };
}
