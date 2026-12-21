{
  description = "Quicksilver releases for Nix";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  inputs.nixpkgs-darwin.url = "github:NixOS/nixpkgs/nixpkgs-26.05-darwin";

  outputs = { self, nixpkgs, nixpkgs-darwin }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      eachSystem = nixpkgs.lib.genAttrs systems;
      pkgsFor = system: import (if system == "x86_64-darwin" then nixpkgs-darwin else nixpkgs) { inherit system; };
      release = if builtins.pathExists ./nix/release.json
        then builtins.fromJSON (builtins.readFile ./nix/release.json)
        else throw "No signed release pins. Run quicksilver install --refresh-nix-release-pins FOLDER --release-base URL.";
    in {
      packages = eachSystem (system:
        let mercury = (pkgsFor system).callPackage ./nix/package.nix { inherit release system; };
        in { inherit mercury; default = mercury; });
      apps = eachSystem (system:
        let mercury = { type = "app"; program = "${self.packages.${system}.mercury}/bin/quicksilver"; };
        in { inherit mercury; default = mercury; });
      overlays.default = final: _: { mercury = self.packages.${final.stdenv.hostPlatform.system}.mercury; };
      homeManagerModules = rec { mercury = import ./nix/home-manager.nix self.packages; default = mercury; };
      nixosModules = rec { mercury = import ./nix/nixos-module.nix self.packages; default = mercury; };
      devShells = eachSystem (system:
        let pkgs = pkgsFor system;
        in { default = pkgs.mkShell { packages = with pkgs; [ git bash coreutils curl gnutar gzip ]; }; });
    };
}
