{ self, nixpkgs }:
let
  host = nixpkgs.lib.nixosSystem {
    system = "x86_64-linux";
    modules = [
      (self.nixosModules.application or { })
      { system.stateVersion = "26.05"; }
    ];
  };
  cfg = host.config;
  node = self.deploy.nodes.application or { };
  service = cfg.systemd.services.moneymentum;
in
assert cfg.systemd.services ? moneymentum;
assert service.serviceConfig.User == "moneymentum";
assert cfg.services.postgresql.enable;
assert builtins.elem "moneymentum" cfg.services.postgresql.ensureDatabases;
assert builtins.elem "postgresql.service" service.requires;
assert service.unitConfig.AssertPathIsMountPoint == "/mnt/data";
assert
  service.unitConfig.ConditionPathExists == "/nix/var/nix/profiles/moneymentum/bin/moneymentum";
assert !(cfg.systemd.services ? staging);
assert !(cfg.fileSystems ? "/mnt/data");
assert !cfg.services.openssh.enable;
assert cfg.networking.firewall.allowedTCPPorts == [ ];
assert
  cfg.services.nginx.virtualHosts.moneymentum.root == "/nix/var/nix/profiles/moneymentum/frontend";
assert builtins.attrNames node.profiles == [ "release" ];
assert node.profiles.release.profilePath == "/nix/var/nix/profiles/moneymentum";
assert builtins.elem "StrictHostKeyChecking=yes" node.sshOpts;
"application-only profile and host contract"
