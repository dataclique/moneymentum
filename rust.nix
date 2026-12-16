{ pkgs, craneLib }:

let
  # Include fixtures, spreadsheet regression data, and migrations alongside
  # standard Cargo sources for tests.
  src = pkgs.lib.cleanSourceWith {
    src = ./.;
    filter =
      path: type:
      let
        base = builtins.baseNameOf path;
      in
      (craneLib.filterCargoSources path type)
      || base == "fixtures"
      || base == "migrations"
      || base == "data_test"
      || (pkgs.lib.hasPrefix (toString ./fixtures) path)
      || (pkgs.lib.hasPrefix (toString ./migrations) path)
      || (pkgs.lib.hasPrefix (toString ./data_test) path);
  };

  # Cargo manifests only -- deps derivation hash changes only when dependencies change
  depsSrc = pkgs.lib.cleanSourceWith {
    src = ./.;
    filter =
      path: type:
      let
        base = builtins.baseNameOf path;
      in
      type == "directory" || base == "Cargo.toml" || base == "Cargo.lock";
  };

  # Use depsSrc (Cargo manifests only) so the vendor hash is stable across
  # source-only changes -- vendoring only needs Cargo.toml + Cargo.lock.
  cargoVendorDir = craneLib.vendorCargoDeps {
    src = depsSrc;
    cargoLock = ./Cargo.lock;
  };

  commonArgs = {
    pname = "moneymentum";
    version = "0.1.0";
    inherit src cargoVendorDir;

    nativeBuildInputs = [ pkgs.pkg-config ];

    buildInputs = [
      pkgs.openssl
    ]
    ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isDarwin [ pkgs.apple-sdk_15 ];

    RUSTFLAGS = "-D warnings";

    SQLX_OFFLINE = "true";
    SSL_CERT_FILE = "${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt";
    NIX_SSL_CERT_FILE = "${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt";
  };

  postgresTests = {
    nativeCheckInputs = [ pkgs.postgresql_17 ];
    preCheck = ''
      export PGDATA="$TMPDIR/pgdata"
      export PGHOST="$(mktemp -d /tmp/mm-pg-XXXXXXXX)"
      export PGUSER=moneymentum
      initdb --username="$PGUSER" --locale=C --encoding=UTF8 --auth-local=trust --auth-host=reject
      pg_ctl -l "$TMPDIR/postgres.log" -o "-k $PGHOST -c listen_addresses=" -w start
      createdb moneymentum_test
      export TEST_DATABASE_URL="postgresql:///moneymentum_test?user=$PGUSER&host=$PGHOST"
    '';
    postCheck = ''
      pg_ctl -m fast -w stop
      rmdir "$PGHOST"
    '';
  };

  cargoArtifacts = craneLib.buildDepsOnly (commonArgs // { src = depsSrc; });

in
{
  package = craneLib.buildPackage (
    commonArgs
    // postgresTests
    // {
      inherit cargoArtifacts;
      doCheck = true;
    }
  );

  # CI check derivations -- lighter than buildPackage (no final link step)
  test = craneLib.cargoTest (commonArgs // postgresTests // { inherit cargoArtifacts; });

  clippy = craneLib.cargoClippy (
    commonArgs
    // {
      inherit cargoArtifacts;
      cargoClippyExtraArgs = "--all-targets -- -D clippy::all";
    }
  );
}
