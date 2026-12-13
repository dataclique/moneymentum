# Legacy application deployment

[Infra](https://github.com/dataclique/infra) owns cloud provisioning. The
existing server and frontend release commands require `LEGACY_DEPLOY_HOST` from
the operator environment or the corresponding GitHub Actions secret. Keep that
destination separate from the new shared host. Pass `-i` to select a non-default
SSH identity.

`nix run .#rekey` updates application secret recipients.
