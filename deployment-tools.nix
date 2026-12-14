{
  pkgs,
  ragenix,
  system,
}:

let
  buildInputs = [
    pkgs.rage
    ragenix.packages.${system}.default
  ];

  parseIdentity = ''
    set -eo pipefail

    identity=~/.ssh/id_ed25519
    if [ "''${1:-}" = "-i" ]; then
      identity="$2"
      shift 2
    fi
  '';

  resolveIp = ''
    ${parseIdentity}
    host_ip="''${LEGACY_DEPLOY_HOST:?Set LEGACY_DEPLOY_HOST for the legacy deployment}"
  '';

  mkTask =
    name: body:
    pkgs.writeShellApplication {
      inherit name;
      runtimeInputs = buildInputs;
      text = body;
    };

in
{
  inherit buildInputs parseIdentity resolveIp;

  rekey = mkTask "rekey" ''
    ${parseIdentity}
    ragenix --rules ./config/secrets.nix -i "$identity" -r
  '';
}
