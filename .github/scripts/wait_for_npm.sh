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

# OSS Exit Gate publishes asynchronously and npmjs.org processes large tarballs
# asynchronously with no completion webhook back to GitHub Actions, so we wait
# briefly for Exit Gate to finish and then poll public npm.
readonly INITIAL_DELAY_SECONDS="${EXIT_GATE_POLL_INITIAL_DELAY_SECONDS:-180}"
readonly POLL_INTERVAL_SECONDS="${EXIT_GATE_POLL_INTERVAL_SECONDS:-120}"
readonly MAX_ATTEMPTS="${EXIT_GATE_POLL_MAX_ATTEMPTS:-21}"

readonly EXPECTED_PACKAGES="${EXPECTED_PACKAGES:-}"

if [ -z "${EXPECTED_PACKAGES}" ]; then
  echo "No packages to verify on npm; skipping polling."
  exit 0
fi

parsed_pkgs="$(jq -r '.[] | "\(.name)\t\(.version)"' <<< "${EXPECTED_PACKAGES}")"
if [ -z "${parsed_pkgs}" ]; then
  echo "No packages to verify on npm; skipping polling."
  exit 0
fi

mapfile -t pending_pkgs <<< "${parsed_pkgs}"
readonly PKG_COUNT="${#pending_pkgs[@]}"

if [ "${INITIAL_DELAY_SECONDS}" -gt 0 ]; then
  echo "Waiting ${INITIAL_DELAY_SECONDS}s before polling npm for ${PKG_COUNT} package(s)..."
  sleep "${INITIAL_DELAY_SECONDS}"
fi

echo "Polling npm for ${PKG_COUNT} package(s) (up to ${MAX_ATTEMPTS} attempts, every ${POLL_INTERVAL_SECONDS}s)..."
for ((attempt=1; attempt<=MAX_ATTEMPTS; attempt++)); do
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
  echo "Waiting on ${#pending_pkgs[@]} package(s) on npm (attempt ${attempt}/${MAX_ATTEMPTS}): ${pending_pkgs[*]//$'\t'/@}"
  if [ "${attempt}" -lt "${MAX_ATTEMPTS}" ]; then
    sleep "${POLL_INTERVAL_SECONDS}"
  fi
done

echo "Error: timed out waiting for npm publication of:" >&2
printf '  %s\n' "${pending_pkgs[@]//$'\t'/@}" >&2
exit 1
