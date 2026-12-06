{ pkgs }: {
	deps = [
		pkgs.bun
    pkgs.nodePackages.typescript-language-server
    pkgs.yarn
	];
}