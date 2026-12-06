#!/usr/bin/env bash
set -euo pipefail
umask 022

die() { printf '%s\n' "$*" >&2; exit 1; }

if [[ ${1:-} == --help ]]; then
  printf '%s\n' 'Usage: bash install.sh RUNTIME_DIRECTORY [--activate INSTALLED_VERSION]'
  exit 0
fi
if [[ $# != 1 && !( $# == 3 && $2 == --activate ) ]]; then
  die 'Usage: bash install.sh RUNTIME_DIRECTORY [--activate INSTALLED_VERSION]'
fi

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
install_root=$(realpath -e -- "$1")
[[ -d $install_root && $install_root != / && $install_root == "$1" ]] ||
  die 'Use the absolute path of an existing private runtime directory without symlinks.'

owner_only_writes() {
  local mode
  mode=$(stat -c %a -- "$1")
  [[ ! -L $1 && $(stat -c %u -- "$1") == "$EUID" ]] && (( (8#$mode & 8#022) == 0 ))
}
owner_only_writes "$install_root" ||
  die 'The runtime directory must be writable only by its owner. Run as that owner.'

lock=$install_root/.install.lock
[[ ! -L $lock && ( ! -e $lock || -f $lock ) ]] || die 'The installation lock must be a regular file.'
exec 9>>"$lock"
flock -x 9

releases=$install_root/releases
mkdir -p -- "$releases"
owner_only_writes "$releases" || die 'The releases directory needs the same ownership and permissions as the runtime directory.'
[[ $(stat -c %d -- "$releases") == "$(stat -c %d -- "$install_root")" ]] ||
  die 'The releases and runtime directories must be on the same filesystem.'

valid_version() {
  [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+(-(alpha|beta|rc)\.[0-9]+)?$ ]]
}

files=(
  local-photo-storage/server.cjs
  local-photo-storage/google-drive.cjs
  local-photo-storage/install-site.cjs
  photo-sharing-preview/local-uploads.cjs
  photo-sharing-preview/installed.js
  photo-sharing-preview/state.js
)

if [[ $# == 3 ]]; then
  version=$3
else
  version=$(cat -- "$source_dir/../../VERSION")
fi
valid_version "$version" || die 'Expected a semantic release version.'

current=$install_root/current
if [[ -L $current ]]; then
  previous=$(readlink -- "$current")
  [[ $previous == releases/* ]] && valid_version "${previous#releases/}" ||
    die 'The current runtime link already points outside the versioned releases.'
elif [[ -e $current ]]; then
  die 'The current runtime path must be a version link.'
fi

staged=$(mktemp -d -- "$releases/.stage.XXXXXX")
trap 'rm -r -- "$staged"' EXIT
target=$releases/$version
if [[ $# == 1 && ! -e $target && ! -L $target ]]; then
  mkdir -m 0755 -- "$staged/release" "$staged/release/local-photo-storage" "$staged/release/photo-sharing-preview"
  for file in "${files[@]}"; do
    [[ -f $source_dir/$file && $(realpath -e -- "$source_dir/$file") == "$source_dir/$file" ]] ||
      die "Missing or unsafe release file $file."
    install -m 0644 -- "$source_dir/$file" "$staged/release/$file"
  done
  mv -T -- "$staged/release" "$target"
fi

[[ -d $target ]] && owner_only_writes "$target" ||
  die 'The selected runtime is missing or its permissions are unsafe.'
for dir in local-photo-storage photo-sharing-preview; do
  [[ -d $target/$dir ]] && owner_only_writes "$target/$dir" || die "Invalid runtime directory $dir."
done
for file in "${files[@]}"; do
  [[ -f $target/$file ]] && owner_only_writes "$target/$file" || die "Missing or unsafe runtime file $file."
  if [[ $# == 1 ]]; then
    cmp -s -- "$source_dir/$file" "$target/$file" || die "The installed $version runtime differs at $file."
  fi
done

ln -s -- "releases/$version" "$staged/current"
mv -Tf -- "$staged/current" "$current"
printf 'Selected Photo Sharing runtime %s.\n' "$version"
