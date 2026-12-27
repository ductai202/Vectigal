#!/bin/sh
# Downloads kind, helm, and kubectl for Linux into a folder, and checks them.
# Usage: sh deploy/kind/tools.sh <folder>
set -eu
mkdir -p "$1" && cd "$1"
curl -sSfLo kind https://kind.sigs.k8s.io/dl/v0.33.0/kind-linux-amd64
curl -sSfLo helm.tar.gz https://get.helm.sh/helm-v4.3.3-linux-amd64.tar.gz
curl -sSfLo kubectl https://dl.k8s.io/release/v1.37.4/bin/linux/amd64/kubectl
sha256sum --check --strict <<'SUMS'
aee6151561422756b764a4ae28e7f44cda5af5a9eead3cc9985112b1de8d8e0d  kind
6cdf79e68da335e67f615c89c9ff090ff4733dbfef5ee8fd5f93ffbdd7460656  helm.tar.gz
dbb78632a3ce9f64c5dbe98bf4200d3063ef67f806745cdf95caf0e1497f4ca8  kubectl
SUMS
tar -xzf helm.tar.gz --strip-components=1 linux-amd64/helm
rm helm.tar.gz
chmod +x kind helm kubectl
