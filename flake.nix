{
  inputs = {
    nixpkgs.url = github:nixos/nixpkgs/nixpkgs-unstable;
    rust-overlay = {
      url = github:oxalica/rust-overlay;
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };
  outputs = { self, nixpkgs, rust-overlay }:
    let
      forAllSystems = with nixpkgs.lib; f: foldAttrs mergeAttrs { }
        (map (s: { ${s} = f s; }) systems.flakeExposed);
    in
    {
      devShell = forAllSystems
        (system:
          let
            pkgs = import nixpkgs { inherit system; overlays = [ rust-overlay.overlays.default ]; };
            # The engine crate's toolchain, from the same pin CI builds the releases with.
            rust = pkgs.rust-bin.fromRustupToolchainFile ./engine/rust-toolchain.toml;
          in
          pkgs.mkShell rec {
            packages = with pkgs; [
	      bun
	      # engine/ (st-engine): development builds only; installs fetch the prebuilt file.
	      rust
            ];
            # Playwright's downloaded browsers can't run on NixOS. tests/package.json pins @playwright/test
            # to this nixpkgs' playwright-driver version so the browser revisions match.
            PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
            # Prebuilt addons (e.g. tokenizers) link libstdc++, which Bun, unlike Node, doesn't load for them.
            LD_LIBRARY_PATH = pkgs.lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib ];
          });
    };
}
