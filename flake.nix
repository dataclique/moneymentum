{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";

    git-hooks.url = "github:cachix/git-hooks.nix";
    git-hooks.inputs.nixpkgs.follows = "nixpkgs";

    devenv.url = "github:cachix/devenv";
    devenv.inputs = {
      nixpkgs.follows = "nixpkgs";
      git-hooks.follows = "git-hooks";
    };

    rust-overlay.url = "github:oxalica/rust-overlay";
    rust-overlay.inputs.nixpkgs.follows = "nixpkgs";

    crane.url = "github:ipetkov/crane";

    deploy-rs.url = "github:serokell/deploy-rs";
    deploy-rs.inputs.nixpkgs.follows = "nixpkgs";

    bun2nix.url = "github:nix-community/bun2nix/2.1.2";
    bun2nix.inputs.nixpkgs.follows = "nixpkgs";

    # The fund Solana program. Its toolchain pins versions this monorepo
    # cannot use, so it stays in its own repository; all we consume is its
    # `packages.idl` output (the Anchor IDL json client bindings are
    # generated from). Pinned to the feat/idl-flake-output head until
    # dataclique/fund#22 merges, then this can track the default branch.
    fund.url = "github:dataclique/fund/d6e791b4e527da86f8a7da62039aafa2ca98d2f3";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
      git-hooks,
      devenv,
      rust-overlay,
      crane,
      deploy-rs,
      bun2nix,
      fund,
      ...
    }@inputs:
    {
      nixosModules.application = ./application.nix;

      deploy = import ./deploy.nix { inherit deploy-rs self; };
    }
    // flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs {
          inherit system;
          overlays = [ rust-overlay.overlays.default ];
          config.allowUnfreePredicate = pkg: builtins.elem (pkgs.lib.getName pkg) [ "gitbutler-cli" ];
        };

        rustToolchain = pkgs.rust-bin.stable.latest.default;
        craneLib = (crane.mkLib pkgs).overrideToolchain rustToolchain;
        rustPkgs = pkgs.callPackage ./rust.nix { inherit craneLib; };

        gitbutler-cli = import ./pkgs/gitbutler {
          inherit pkgs;
          inherit (pkgs) lib;
        };

        frontendPkgs = pkgs.callPackage ./frontend {
          bun2nix = bun2nix.packages.${system}.default;
        };

        cargoClippyHook = pkgs.writeShellScript "moneymentum-cargo-clippy" ''
          set -euo pipefail
          export RUSTFLAGS="-D warnings"
          export SSL_CERT_FILE="${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
          export NIX_SSL_CERT_FILE="${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
          export FUND_IDL="${fund.packages.${system}.idl}/idl/fund.json"
          exec ${rustToolchain}/bin/cargo clippy --all-targets --locked -- \
            -D clippy::all
        '';

        # Keep the frontend formatter identical across CI and operator nixpkgs revisions.
        prettier = pkgs.stdenvNoCC.mkDerivation {
          pname = "prettier";
          version = "3.8.3";
          src = pkgs.fetchurl {
            url = "https://registry.npmjs.org/prettier/-/prettier-3.8.3.tgz";
            hash = "sha512-7igPTM53cGHMW8xWuVTydi2KO233VFiTNyF5hLJqpilHfmn8C8gPf+PS7dUT64YcXFbiMGZxS9pCSxL/Dxm/Jw==";
          };
          nativeBuildInputs = [ pkgs.makeWrapper ];
          installPhase = ''
            mkdir -p "$out/lib/prettier"
            cp -r . "$out/lib/prettier/"
            makeWrapper ${pkgs.nodejs}/bin/node "$out/bin/prettier" \
              --add-flags "$out/lib/prettier/bin/prettier.cjs"
          '';
        };

        hooks = {
          # Nix
          nil.enable = true;
          nixfmt.enable = true;

          # TypeScript
          prettier.enable = true;
          prettier.package = prettier;
          prettier.excludes = [ "\\.md$" ];
          eslint = {
            enable = true;
            files = "^frontend/.*\\.(ts|tsx|js|jsx)$";
            pass_filenames = true;
            entry = ''
              ${pkgs.bash}/bin/bash -c '
                cd frontend
                paths=()
                for file in "$@"; do
                  paths+=("''${file#frontend/}")
                done
                exec ${pkgs.bun}/bin/bun run lint:staged -- "''${paths[@]}"
              ' _
            '';
          };

          # Markdown
          denofmt = {
            enable = true;
            name = "denofmt";
            entry = "${pkgs.deno}/bin/deno fmt";
            files = "\\.md$";
            pass_filenames = true;
          };

          # TOML
          taplo.enable = true;
          # Rust - custom entry to avoid git-hooks.nix/nixpkgs version mismatch
          rustfmt = {
            enable = true;
            entry = "${rustToolchain}/bin/cargo fmt --";
            files = "\\.rs$";
            pass_filenames = true;
          };
          clippy = {
            enable = false; # clippy is way too fucking slow to be a pre-commit hook
            entry = "${cargoClippyHook}";
            files = "\\.(rs|toml)$|^Cargo\\.lock$";
            pass_filenames = false;
          };
        };

        hooksForChecks = hooks // {
          eslint = hooks.eslint // {
            # The CI frontend job runs eslint inside the frontend shell with Bun
            # dependencies installed. Keeping eslint in this pure Nix hook check
            # forces a cold bun2nix dependency build and duplicates that gate.
            enable = false;
          };
          clippy = hooks.clippy // {
            # Same gate as moneymentum-clippy in the backend CI job; the pure
            # hook check cannot compile the crate graph in its sandbox.
            enable = false;
          };
        };

        deps = with pkgs; [
          cacert
          openssl.dev
          pkg-config
          postgresql_17
        ];

        frontendShell = devenv.lib.mkShell {
          inherit inputs pkgs;
          modules = [
            {
              languages.javascript = {
                enable = true;
                directory = "frontend";
                bun = {
                  enable = true;
                  install.enable = true;
                };
              };

              git-hooks = { inherit hooks; };
            }
          ];
        };

        devShell = devenv.lib.mkShell {
          inherit inputs pkgs;
          modules = [
            ({ config, ... }: {
              # https://devenv.sh/reference/options/
              packages =
                with pkgs;
                deps
                ++ [
                  git
                  gitbutler-cli
                  ragenix
                  sqlx-cli
                ];

              languages = {
                nix.enable = true;
                javascript = {
                  enable = true;
                  directory = "frontend";
                  bun = {
                    enable = true;
                    install.enable = true;
                  };
                };

                rust = {
                  enable = true;
                  toolchain.rustc = rustToolchain;
                  toolchain.cargo = rustToolchain;
                  toolchain.rustfmt = rustToolchain;
                  toolchain.clippy = rustToolchain;
                };
              };

              services.postgres = {
                enable = true;
                package = pkgs.postgresql_17;
                listen_addresses = "";
                initdbArgs = [
                  "--locale=C"
                  "--encoding=UTF8"
                  "--auth-local=trust"
                  "--auth-host=reject"
                ];
                settings = {
                  unix_socket_permissions = "0700";
                  log_destination = "stderr";
                  log_statement = "mod";
                  log_min_duration_statement = 250;
                  log_parameter_max_length = 0;
                  log_parameter_max_length_on_error = 0;
                  log_line_prefix = "%m [%p] %d ";
                };
                initialDatabases = [
                  {
                    name = "moneymentum";
                    user = "moneymentum";
                  }
                  {
                    name = "moneymentum_test";
                    user = "moneymentum";
                  }
                ];
              };

              env = {
                DATABASE_URL = "postgresql:///moneymentum?user=moneymentum&host=${config.env.PGHOST}";
                TEST_DATABASE_URL = "postgresql:///moneymentum_test?user=moneymentum&host=${config.env.PGHOST}";
                PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
                # The fund program's Anchor IDL, for generating client
                # bindings (anchor-lang declare_program! reads it at
                # compile time).
                FUND_IDL = "${fund.packages.${system}.idl}/idl/fund.json";
              };

              # Use pre-commit instead of git-hooks
              git-hooks = { inherit hooks; };
              difftastic.enable = true;
              cachix.enable = true;
            })
          ];
        };

      in
      {
        devShells.default = devShell;
        devShells.frontend = frontendShell;

        checks = {
          application = pkgs.writeText "application-contract" (
            import ./application-test.nix { inherit self nixpkgs; }
          );
          git-hooks = git-hooks.lib.${system}.run {
            hooks = hooksForChecks;
            src = self;
          };
        };

        packages = {
          deploy-rs = deploy-rs.packages.${system}.deploy-rs;
          inherit gitbutler-cli;

          rekey = pkgs.writeShellApplication {
            name = "rekey";
            runtimeInputs = [
              pkgs.rage
              pkgs.ragenix
            ];
            text = ''
              identity=~/.ssh/id_ed25519
              if [ "''${1:-}" = "-i" ]; then
                identity="$2"
                shift 2
              fi
              ragenix --rules ./config/secrets.nix -i "$identity" -r
            '';
          };

          default = rustPkgs.package;
          application =
            let
              mountedFrontend = frontendPkgs.package.overrideAttrs {
                buildPhase = ''
                  bun run build --base=/moneymentum/
                '';
              };
            in
            pkgs.runCommand "moneymentum-release" { } ''
              mkdir -p "$out/bin"
              ln -s ${rustPkgs.package}/bin/moneymentum "$out/bin/moneymentum"
              ln -s ${mountedFrontend} "$out/frontend"
              cp ${./config/moneymentum.toml} "$out/moneymentum.toml"
              test -x "$out/bin/moneymentum"
              test -s "$out/frontend/index.html"
              grep -Fq 'src="/moneymentum/assets/' "$out/frontend/index.html"
            '';
          moneymentum = rustPkgs.package;
          moneymentum-test = rustPkgs.test;
          moneymentum-clippy = rustPkgs.clippy;
          frontend = frontendPkgs.package;
          frontend-lint = frontendPkgs.lint;
          frontend-test = frontendPkgs.test;

        };
      }
    );

  nixConfig = {
    extra-substituters = [
      "https://devenv.cachix.org"
      "https://nix-community.cachix.org"
    ];
    extra-trusted-public-keys = [
      "devenv.cachix.org-1:w1cLUi8dv3hnoSPGAuibQv+f9TZLr6cv/Hm9XgU50cw="
      "nix-community.cachix.org-1:mB9FSh9qf2dCimDSUo8Zy7bkq5CX+/rkCWyvRCYg3Fs="
    ];
    allow-unfree = true;
  };
}
