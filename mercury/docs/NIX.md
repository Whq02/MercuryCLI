# Mercury with Nix

The flake installs the signed Quicksilver release files for your system: the `quicksilver` program and the packs that the release lists. Nix owns the installed files. Your configuration and your sessions stay in your normal writable Quicksilver home.

## Run or install

In the commands below, `FLAKE` is the flake reference that the release names.

```sh
nix run FLAKE
nix profile add FLAKE
quicksilver --version
```

On Nix before 2.30, use `nix profile install` instead of `nix profile add`. If your Nix does not enable `nix-command` and `flakes`, add them to its `experimental-features` setting.

The four package systems are `x86_64-linux`, `aarch64-linux`, `x86_64-darwin` and `aarch64-darwin`. Intel macOS uses `nixpkgs-26.05-darwin`. Each system has `packages.<system>.mercury`, `packages.<system>.default` and the same two `apps`. The flake reads the release pins from `nix/release.json`. Without that file, evaluation stops and names the command that writes it (see Release pins). The flake contacts no release API during evaluation.

## Updates and removal

Update the flake input in the configuration that installs Quicksilver, then apply that configuration. For a profile install, `nix profile list` shows the name of the entry. `nix profile upgrade <name>` updates it and `nix profile remove <name>` removes it. Rollback belongs to the generations of the profile or of the configuration.

The update commands do not change a Nix install: `quicksilver update` says that Nix installed this Quicksilver, and tells you to update the flake input or the profile that provides it.

## Flake integrations

In a NixOS flake that has a `nixpkgs` input:

```nix
{
  inputs.mercury.url = "FLAKE";

  outputs = { self, nixpkgs, mercury, ... }: {
    nixosConfigurations.workstation = nixpkgs.lib.nixosSystem {
      modules = [
        mercury.nixosModules.default
        { programs.mercury.enable = true; }
      ];
    };
  };
}
```

For Home Manager, add `mercury.homeManagerModules.default` to its modules and set the same `programs.mercury.enable` option. The two modules only install the package. `programs.mercury.package` replaces the package. The modules make no settings, copy no credentials and do not change a Quicksilver home.

As an alternative, add `mercury.overlays.default` to the overlays of your package set and use `pkgs.mercury`. The overlay gives the release package of the flake for the host system.

## Linux execution

On a Linux distribution, the launcher first starts the Node runtime that the release carries. If that runtime starts, Quicksilver runs directly. If the host cannot start it, as on a usual NixOS install, the launcher runs Quicksilver in an FHS environment that the package owns. The launcher does not change the signed files. Nix adds `git` at the end of `PATH`, so a `git` that your `PATH` already has comes first.

The FHS environment needs user namespaces. It does not support setuid commands such as `sudo` in the shell of Quicksilver: run those commands in a terminal outside that environment.

## Development shell

`nix develop` gives `git`, `bash`, `coreutils`, `curl`, `tar` and `gzip`. It runs no setup hook. It is not a Nix source build of Quicksilver: to build from source, run `./build` in the source tree (LANGUAGE.md).

## Release pins

When the release files are final, signed and published, run:

```sh
quicksilver install --refresh-nix-release-pins FOLDER --release-base URL
```

`FOLDER` holds the finalized release files and `URL` is the address they download from. The command verifies the release in `FOLDER` and replaces the Nix release pins in `nix/release.json`.
