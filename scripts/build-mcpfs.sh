#!/usr/bin/env bash
# Cross-build OpenAI MCPFS for Unkernel's ARM64 Debian guest on Debian 13 amd64.
set -euo pipefail
dest="${1:-$PWD/.tonk-tools/mcpfs-fusefs}"
build_root="${TONK_BUILD_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/tonk-build}"
mkdir -p "$build_root"
cd "$build_root"
build_root=$PWD
export CARGO_HOME="$PWD/cargo" RUSTUP_HOME="$PWD/rustup"
export PATH="$CARGO_HOME/bin:$PATH"

if ! test -x "$CARGO_HOME/bin/rustup"; then
  url=https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init
  curl -fsSL "$url" -o rustup-init
  curl -fsSL "$url.sha256" -o rustup-init.sha256
  sha256sum -c rustup-init.sha256
  chmod +x rustup-init
  ./rustup-init -y --no-modify-path --profile minimal --default-toolchain none
fi
export RUSTUP_TOOLCHAIN=1.100.1
rustup toolchain install "$RUSTUP_TOOLCHAIN" --profile minimal --target aarch64-unknown-linux-gnu --no-self-update

# Use signed Debian indexes without installing packages into the host.
mkdir -p apt/empty apt/lists/partial apt/archives/partial sysroot
echo 'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian trixie main' > apt/sources.list
touch apt/status
printf 'Dir::Etc::Parts "%s/apt/empty"; Dir::Etc::main "/dev/null";\n' "$build_root" > apt/config
apt_local() {
  APT_CONFIG="$build_root/apt/config" apt-get -o Dir::Etc::sourcelist="$build_root/apt/sources.list" -o Dir::Etc::sourceparts="$build_root/apt/empty" -o Dir::State="$build_root/apt" -o Dir::State::status="$build_root/apt/status" -o Dir::Cache="$build_root/apt" -o APT::Architectures::=arm64 -o APT::Architectures::=amd64 -o Acquire::Languages=none "$@"
}
apt_local update
(cd apt/archives && apt_local download zlib1g:arm64 libzstd1:arm64 cpp-14-aarch64-linux-gnu gcc-aarch64-linux-gnu gcc-14-aarch64-linux-gnu binutils-aarch64-linux-gnu libc6-dev-arm64-cross libc6-arm64-cross libgcc-14-dev-arm64-cross libgcc-s1-arm64-cross libssl-dev:arm64 libssl3t64:arm64 linux-libc-dev-arm64-cross)
for deb in apt/archives/*.deb; do dpkg-deb -x "$deb" sysroot; done

revision=48b359f59fb58b7d679594d42dadaa205fd2e62c
curl -fsSL "https://codeload.github.com/openai/mcpfs/tar.gz/$revision" -o mcpfs.tar.gz
echo 'd608c86cc90cfd5f4b78f75583472a716a6407ea1511d2354d3e3a7621905fff  mcpfs.tar.gz' | sha256sum -c -
tar -xzf mcpfs.tar.gz
root=$PWD/sysroot
export PATH="$root/usr/bin:$PATH" LD_LIBRARY_PATH="$root/usr/lib/x86_64-linux-gnu"
export OPENSSL_LIB_DIR="$root/usr/lib/aarch64-linux-gnu" OPENSSL_INCLUDE_DIR="$root/usr/include"
export CFLAGS_aarch64_unknown_linux_gnu="--sysroot=$root -I$root/usr/include/aarch64-linux-gnu"
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_RUSTFLAGS="-C link-arg=--sysroot=$root"
export CARGO_PROFILE_RELEASE_OPT_LEVEL=1 CARGO_PROFILE_RELEASE_STRIP=symbols
cargo build --locked --release -j4 --target aarch64-unknown-linux-gnu -p mcpfs-fusefs --manifest-path "mcpfs-$revision/Cargo.toml"
install -D "mcpfs-$revision/target/aarch64-unknown-linux-gnu/release/mcpfs-fusefs" "$dest"
