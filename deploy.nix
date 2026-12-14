{ deploy-rs, self }:
let
  system = "x86_64-linux";
  inherit (deploy-rs.lib.${system}) activate;
in
{
  nodes.application = {
    hostname = "application-target-required.invalid";
    sshUser = "root";
    user = "root";
    sshOpts = [
      "-o"
      "StrictHostKeyChecking=yes"
      "-o"
      "ForwardAgent=no"
    ];
    autoRollback = true;
    magicRollback = true;
    profiles.release = {
      profilePath = "/nix/var/nix/profiles/moneymentum";
      path = activate.custom self.packages.${system}.application ''
        test "$(systemctl show moneymentum.service -p LoadState --value)" = loaded
        mountpoint -q /mnt/data
        systemctl restart moneymentum.service
        curl --fail --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 \
          --max-time 3 http://127.0.0.1:8080/api/health | grep -q '"status":"ok"'
        curl --fail --silent --show-error --max-time 3 http://127.0.0.1:8080/index.html >/dev/null
      '';
    };
  };
}
