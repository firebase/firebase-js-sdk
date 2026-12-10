#!/usr/bin/env bash
# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

set -euo pipefail
umask 077

readonly AR_PROJECT="oss-exit-gate-prod"
readonly AR_LOCATION="us"
readonly AR_REPO="firebase-js-sdk--npm"
readonly REGISTRY_HOST="us-npm.pkg.dev/${AR_PROJECT}/${AR_REPO}/"
readonly REGISTRY_URL="https://${REGISTRY_HOST}"
readonly MANIFEST_BUCKET="gs://oss-exit-gate-prod-projects-bucket/firebase-js-sdk/npm/manifests"

readonly PACK_DIR="${EXIT_GATE_PACK_DIR:-${RUNNER_TEMP:-/tmp}/npm-pack}"
readonly PLAN_FILE="${PACK_DIR}/publish-plan.json"

if [ ! -f "${PLAN_FILE}" ]; then
  echo "Error: publish plan not found at ${PLAN_FILE}" >&2
  exit 1
fi

readonly DRY_RUN="$(jq -r '.dryRun // false' "${PLAN_FILE}")"
readonly NPM_TAG="$(jq -r '.npmTag // "latest"' "${PLAN_FILE}")"
readonly PKG_COUNT="$(jq -r '.packages | length' "${PLAN_FILE}")"

if [ "${PKG_COUNT}" -eq 0 ]; then
  echo "No new packages to publish; skipping OSS Exit Gate staging."
  exit 0
fi

if ! [[ "${NPM_TAG}" =~ ^[0-9A-Za-z._-]+$ ]]; then
  echo "Error: invalid npm dist-tag '${NPM_TAG}'." >&2
  exit 1
fi

if [ "${DRY_RUN}" = "true" ]; then
  echo "Dry-run enabled; ${PKG_COUNT} pre-packed package(s) validated for tag '${NPM_TAG}'. Skipping upload."
  exit 0
fi

readonly TEMP_DIR="${RUNNER_TEMP:-/tmp}"
readonly RUN_ID="${GITHUB_RUN_ID:-manual}"
readonly RUN_ATTEMPT="${GITHUB_RUN_ATTEMPT:-1}"
readonly NPMRC_PATH="${TEMP_DIR}/exit-gate-${RUN_ID}-${RUN_ATTEMPT}.npmrc"
readonly MANIFEST_PATH="${TEMP_DIR}/manifest-${RUN_ID}-${RUN_ATTEMPT}.json"

cleanup() {
  rm -f "${NPMRC_PATH}" "${MANIFEST_PATH}"
  rm -rf "${PACK_DIR}"
}
trap cleanup EXIT

# Defense-in-depth: validate every pre-packed tarball before uploading.
while IFS=$'\t' read -r pkg_name pkg_version tarball_path; do
  if [ ! -f "${tarball_path}" ]; then
    echo "Error: pre-packed tarball not found for ${pkg_name}@${pkg_version}: ${tarball_path}" >&2
    exit 1
  fi
  tar_entries="$(tar -tzf "${tarball_path}")"
  if grep -Eq '(^|/)(gha-creds-[^/]+\.json|\.npmrc|manifest\.json)$' <<< "${tar_entries}"; then
    echo "Error: forbidden credential or staging file detected inside ${tarball_path}" >&2
    exit 1
  fi
done < <(jq -r '.packages[] | [.name, .version, .tarball] | @tsv' "${PLAN_FILE}")

# Fetch existing Artifact Registry package list once (do not swallow auth/API errors).
readonly AR_PACKAGES_JSON="$(gcloud artifacts packages list \
  --project="${AR_PROJECT}" \
  --location="${AR_LOCATION}" \
  --repository="${AR_REPO}" \
  --format=json)"

# Obtain OAuth access token for Artifact Registry and write temporary .npmrc.
ACCESS_TOKEN="$(gcloud auth print-access-token)"
if [ -z "${ACCESS_TOKEN}" ]; then
  echo "Error: failed to obtain OAuth access token from gcloud." >&2
  exit 1
fi
echo "::add-mask::${ACCESS_TOKEN}"

cat > "${NPMRC_PATH}" <<NPMRC
//${REGISTRY_HOST}:_authToken=${ACCESS_TOKEN}
//${REGISTRY_HOST}:always-auth=true
NPMRC

# Version-scoped cleanup and tarball upload for each package in the release plan.
while IFS=$'\t' read -r pkg_name pkg_version tarball_path; do
  ar_pkg_id="$(jq -r --arg pkg "${pkg_name}" \
    '.[] | select(.name == $pkg or (.name | endswith("/packages/" + $pkg)) or (.name | endswith("/packages/" + ($pkg | @uri)))) | .name' \
    <<< "${AR_PACKAGES_JSON}" | head -n 1)"

  if [ -n "${ar_pkg_id}" ]; then
    ar_pkg_short="${ar_pkg_id##*/packages/}"
    existing_ver="$(gcloud artifacts versions list \
      --project="${AR_PROJECT}" \
      --location="${AR_LOCATION}" \
      --repository="${AR_REPO}" \
      --package="${ar_pkg_short}" \
      --format=json | jq -r --arg ver "${pkg_version}" \
        '.[] | select(.name == $ver or (.name | endswith("/versions/" + $ver)) or (.name | endswith("/versions/" + ($ver | @uri)))) | .name')"
    if [ -n "${existing_ver}" ]; then
      echo "Removing colliding staged version ${pkg_name}@${pkg_version} from ${AR_REPO}..."
      gcloud artifacts versions delete "${pkg_version}" \
        --project="${AR_PROJECT}" \
        --location="${AR_LOCATION}" \
        --repository="${AR_REPO}" \
        --package="${ar_pkg_short}" \
        --delete-tags \
        --quiet
    fi
  fi

  echo "Staging ${pkg_name}@${pkg_version} (tag: ${NPM_TAG})..."
  NPM_CONFIG_USERCONFIG="${NPMRC_PATH}" npm publish "${tarball_path}" \
    --access public \
    --tag "${NPM_TAG}" \
    --registry="${REGISTRY_URL}"
done < <(jq -r '.packages[] | [.name, .version, .tarball] | @tsv' "${PLAN_FILE}")

# Build explicit publish_all: false manifest grouped by npm namespace while
# preserving topological package order from publish-plan.json (unscoped last).
jq --arg tag "${NPM_TAG}" '
  def split_pkg:
    if (.name | startswith("@")) then
      (.name | split("/")) as $parts |
      { ns: $parts[0], name: $parts[1], version: .version }
    else
      { ns: "", name: .name, version: .version }
    end;
  [.packages[] | split_pkg] as $pkgs |
  (
    (reduce ($pkgs[] | select(.ns != "")) as $p ({}; .[$p.ns] += [{ name: $p.name, version: $p.version }])
      | to_entries | map({ namespace: .key, packages: .value }))
    +
    ([$pkgs[] | select(.ns == "") | { name: .name, version: .version }]
      | if length > 0 then [{ packages: . }] else [] end)
  ) as $groups |
  {
    publish_all: false,
    publishing_groups: $groups,
    registry_config: {
      npm: {
        tags: [$tag]
      }
    }
  }
' "${PLAN_FILE}" > "${MANIFEST_PATH}"

readonly MANIFEST_DEST="${MANIFEST_BUCKET}/manifest-${RUN_ID}-${RUN_ATTEMPT}.json"
gcloud storage cp --if-generation-match=0 "${MANIFEST_PATH}" "${MANIFEST_DEST}"

# Remove temporary AR credentials and manifest immediately before polling public npm.
rm -f "${NPMRC_PATH}" "${MANIFEST_PATH}"

echo "Release manifest uploaded (${PKG_COUNT} package(s), tag '${NPM_TAG}') to ${MANIFEST_DEST}."
echo "Waiting for OSS Exit Gate to publish ${PKG_COUNT} package(s) to npm..."

mapfile -t pending_pkgs < <(jq -r '.packages[] | "\(.name)\t\(.version)"' "${PLAN_FILE}")
for attempt in $(seq 1 15); do
  remaining=()
  for entry in "${pending_pkgs[@]}"; do
    IFS=$'\t' read -r pkg_name pkg_version <<< "${entry}"
    published="$(NPM_CONFIG_USERCONFIG=/dev/null npm view "${pkg_name}@${pkg_version}" version --registry=https://registry.npmjs.org 2>/dev/null || true)"
    if [ "${published}" != "${pkg_version}" ]; then
      remaining+=("${entry}")
    fi
  done
  if [ "${#remaining[@]}" -eq 0 ]; then
    echo "Verified all ${PKG_COUNT} package(s) on npm."
    exit 0
  fi
  pending_pkgs=("${remaining[@]}")
  echo "Waiting on ${#pending_pkgs[@]} package(s) on npm (attempt ${attempt}/15)..."
  if [ "${attempt}" -lt 15 ]; then
    sleep 60
  fi
done

echo "Error: timed out waiting for npm publication of:" >&2
printf '  %s\n' "${pending_pkgs[@]//$'\t'/@}" >&2
exit 1
