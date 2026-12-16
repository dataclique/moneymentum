{ pkgs, ... }:
let
  profile = "/nix/var/nix/profiles/moneymentum";
  binary = "${profile}/bin/moneymentum";
  upstream = host: {
    proxyPass = "https://${host}/";
    extraConfig = ''
      proxy_ssl_server_name on;
      proxy_ssl_verify on;
      proxy_ssl_trusted_certificate ${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt;
      proxy_set_header Host ${host};
    '';
  };
in
{
  users.groups.moneymentum = { };
  users.users.moneymentum = {
    isSystemUser = true;
    group = "moneymentum";
  };

  services.postgresql = {
    enable = true;
    package = pkgs.postgresql_17;
    enableTCPIP = false;
    ensureDatabases = [ "moneymentum" ];
    ensureUsers = [
      {
        name = "moneymentum";
        ensureDBOwnership = true;
      }
    ];
  };

  systemd.services.moneymentum = {
    description = "Moneymentum API";
    wantedBy = [ "multi-user.target" ];
    requires = [ "postgresql.service" ];
    after = [
      "network-online.target"
      "postgresql.service"
    ];
    wants = [ "network-online.target" ];
    unitConfig = {
      RequiresMountsFor = "/mnt/data";
      AssertPathIsMountPoint = "/mnt/data";
      ConditionPathExists = binary;
    };
    serviceConfig = {
      User = "moneymentum";
      Group = "moneymentum";
      ExecStartPre = "+${pkgs.coreutils}/bin/install -d -m 0750 -o moneymentum -g moneymentum /mnt/data/prod";
      ExecStart = "${binary} --config ${profile}/moneymentum.toml";
      Restart = "on-failure";
      RestartSec = 5;
      NoNewPrivileges = true;
      PrivateTmp = true;
      ProtectHome = true;
      UMask = "0027";
    };
  };

  services.nginx = {
    enable = true;
    virtualHosts.moneymentum = {
      listen = [
        {
          addr = "127.0.0.1";
          port = 8080;
        }
      ];
      root = "${profile}/frontend";
      locations = {
        "/".tryFiles = "$uri $uri/ /index.html";
        "/api/".proxyPass = "http://127.0.0.1:8000/";
        "/hl/" = upstream "api.hyperliquid.xyz";
        "/hl-testnet/" = upstream "api.hyperliquid-testnet.xyz";
      };
    };
  };
}
