{ pkgs }:
{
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
}
