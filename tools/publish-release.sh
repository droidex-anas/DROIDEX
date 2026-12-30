#!/usr/bin/env bash
# Publishes the verified files in release/ as an immutable GitHub release.
# Safe to run again: a release that is already public is only verified.
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: bash tools/publish-release.sh <owner/repository>" >&2
  exit 1
fi
repository="$1"
tag="v$(node -p "require('./package.json').version")"

# A release can have no deltas.
shopt -s nullglob
assets=(
  release/droidex-arm64.dmg
  release/droidex-arm64.zip
  release/droidex-x64.dmg
  release/droidex-x64.zip
  release/appcast-arm64.xml
  release/appcast-x64.xml
  release/*.delta
  release/SHA256SUMS
)

release_field() {
  gh release view "$tag" --repo "$repository" --json "$1" --jq "$2"
}

draft_created=false
remove_own_draft() {
  if [[ "$draft_created" == true && "$(release_field isDraft .isDraft)" == true ]]; then
    # Never --cleanup-tag: in the main repository the tag is the source tag.
    gh release delete "$tag" --repo "$repository" --yes
  fi
}
trap remove_own_draft EXIT

gh release verify-asset --help >/dev/null
existing="$(gh release list --repo "$repository" --limit 100 --json tagName,isDraft \
  --jq '.[] | select(.tagName == "'"$tag"'") | if .isDraft then "draft" else "public" end')"

if [[ "$existing" == *draft* ]]; then
  echo "::error::$repository has a leftover draft of $tag. Delete the draft, then run this again."
  exit 1
fi

if [[ -z "$existing" ]]; then
  gh release create "$tag" --draft --repo "$repository" \
    --title "DROIDEX $tag" --notes-file "docs/releases/$tag.md"
  draft_created=true
  gh release upload "$tag" "${assets[@]}" --repo "$repository"

  for asset in "${assets[@]}"; do
    local_digest="$(shasum -a 256 "$asset" | awk '{print $1}')"
    remote_digest="$(release_field assets '.assets[] | select(.name == "'"${asset##*/}"'") | .digest')"
    if [[ "sha256:$local_digest" != "$remote_digest" ]]; then
      echo "::error::${asset##*/} in $repository does not match the local file."
      exit 1
    fi
  done

  gh release edit "$tag" --repo "$repository" --draft=false
fi

# GitHub attests an immutable release shortly after it is published.
for attempt in {1..13}; do
  if gh release verify "$tag" --repo "$repository"; then
    break
  fi
  if [[ "$attempt" -eq 13 ]]; then
    if [[ "$draft_created" == true && "$(release_field isImmutable .isImmutable)" == false ]]; then
      gh release edit "$tag" --repo "$repository" --draft
      echo "::error::Withdrew $tag from $repository: immutable releases are off there. Turn them on in the repository's settings, then run this again."
    else
      echo "::error::GitHub did not attest $tag in $repository within 60 seconds. Run this again."
    fi
    exit 1
  fi
  sleep 5
done
for asset in "${assets[@]}"; do
  gh release verify-asset "$tag" "$asset" --repo "$repository"
done
