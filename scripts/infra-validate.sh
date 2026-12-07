#!/usr/bin/env sh
# Offline validation of the deployment code (S29, ADR 0037). Never touches Azure or any host:
#   Terraform: fmt check, init without a backend, validate (no plan, no apply).
#   Ansible:   syntax check against the example inventory.
#   Firewall:  management-ingress and egress policy (scripts/check-firewall-policy.ts, #77).
#   Compose:   production invariants (scripts/check-production-compose.ts).
set -eu
cd "$(dirname "$0")/.."
TF_IMAGE=hashicorp/terraform:1.17.3
ANSIBLE_IMAGE=alpine/ansible:2.21.0
tf() { docker run --rm --label io.conspectus.managed=true -v "$PWD/infrastructure/terraform:/tf" -w /tf "$TF_IMAGE" "$@"; }

echo "== terraform fmt / init / validate"
tf fmt -check -diff
tf init -backend=false -input=false > /dev/null
tf validate

echo "== ansible-playbook --syntax-check"
docker run --rm --label io.conspectus.managed=true -v "$PWD/infrastructure/ansible:/ansible:ro" -w /ansible \
  -e ANSIBLE_LOCAL_TEMP=/tmp -e ANSIBLE_REMOTE_TEMP=/tmp "$ANSIBLE_IMAGE" \
  ansible-playbook -i inventory.example.ini --syntax-check site.yml

echo "== firewall policy"
docker compose run --rm -T tools node scripts/check-firewall-policy.ts

echo "== production compose"
docker compose -f compose.production.yaml --env-file .env.production.example --profile monitoring --profile backup \
  config --format json | docker compose run --rm -T tools node scripts/check-production-compose.ts
echo "Deployment code validated (offline; nothing was planned or applied)."
