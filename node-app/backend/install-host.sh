#!/bin/sh
# Separate service, state and release pointers. The join code comes from stdin.
set -eu
umask 077
src=$(cd "$(dirname "$0")" && pwd)
root=${CODERFLEET_HOST_HOME:-$HOME/.coderfleet-host}
case "$root" in *[!A-Za-z0-9_./-]*|'') echo '执行机目录格式无效' >&2; exit 1;; esac
case "$root" in /*) ;; *) exit 1;; esac
fail() { echo "$*" >&2; exit 1; }
[ "$(uname -s)" = Linux ] || fail '执行机只支持 Linux'
docker version --format '{{.Server.Version}}' >/dev/null || fail '无法使用 Docker'
[ ! -f "${CODERFLEET_BACKEND_HOME:-$HOME/.coderfleet-backend}/config.json" ] && [ ! -f "$HOME/.coderfleet/projects.conf" ] || fail '已找到完整后端或原工作区，拒绝接管'
mkdir -p "$root"
chmod 700 "$root"
mkdir "$root/.installing" || fail '另一次安装还没有结束'
trap 'rm -f "$root/.installing/unit"; rmdir "$root/.installing"' EXIT
service=coderfleet-host
current=$(readlink "$root/current" || true)
switch_to() {
  ln -s "$1" "$root/next.$$"
  mv -Tf "$root/next.$$" "$root/current"
}
mode=manual
if [ "${CODERFLEET_HOST_MANUAL:-0}" != 1 ] && [ -d /run/systemd/system ] && command -v systemctl >/dev/null; then
  if [ "$(id -u)" = 0 ]; then
    mode=systemd; unit=/etc/systemd/system; target=multi-user.target
  elif systemctl --user show-environment >/dev/null 2>&1; then
    mode=systemd-user; unit="$HOME/.config/systemd/user"; target=default.target
  fi
fi
if [ "$mode" != manual ]; then
  ctl() { if [ "$mode" = systemd-user ]; then systemctl --user "$@"; else systemctl "$@"; fi; }
  command -v systemd-notify >/dev/null || fail '缺少 systemd-notify，无法确认服务启动'
  unit_file="$unit/$service.service"
  [ ! -L "$unit_file" ] || fail '执行机服务文件不能是链接'
  if [ -f "$unit_file" ]; then
    [ "$1" != host ] && grep -Fxq "ExecStart=$root/current/bin/coderfleet-backend host serve" "$unit_file" || fail '执行机服务已存在且归属不同'
  elif [ "$(ctl show "$service.service" -p LoadState --value)" != not-found ]; then
    fail '已有同名系统服务，拒绝覆盖'
  fi
fi
previous=$(readlink "$root/previous" || true)
case "$1" in
  host)
    [ ! -e "$root/host.json" ] && [ ! -e "$root/config.conf" ] || fail '已有执行机工作区，升级请用 host-upgrade'
    containers=$(docker ps -a --format '{{.Names}}')
    networks=$(docker network ls --format '{{.Name}}')
    if printf '%s\n' "$containers" "$networks" | grep -Eq '^(coderfleet[-_]|(codex|claude|dsh|agy|gemini|grok|droid)-)'; then
      fail '找到现有容器或网络，拒绝接管'
    fi
    ;;
  host-upgrade|host-rollback)
    [ -n "$current" ] && [ -f "$root/host.json" ] || fail '执行机尚未安装'
    "$root/current/bin/coderfleet-backend" host check-idle
    ;;
  *) fail '用法 install.sh host URL | host-upgrade | host-rollback';;
esac
if [ "$1" = host-rollback ]; then
  release=$(readlink "$root/previous")
  [ -x "$root/$release/bin/coderfleet-backend" ] || fail '没有可用的上一版'
else
  mkdir -p "$root/releases"
  dest=$(mktemp -d "$root/releases/build-XXXXXXXX")
  release=releases/$(basename "$dest")
  cp -R "$src/." "$dest/"
  "$dest/bin/coderfleet-backend" version >/dev/null
  if [ "$1" = host ]; then
    CODERFLEET_HOST_HOME="$root" "$dest/bin/coderfleet-backend" host join "${2:?缺少控制面地址}"
  fi
fi
if [ -n "$current" ]; then
  ln -sfn "$current" "$root/previous"
fi
switch_to "$release"
if [ "$mode" = manual ]; then
  echo "请手动启动或重启 $root/current/bin/coderfleet-backend host serve"
else
  mkdir -p "$unit"
  if [ -f "$unit_file" ]; then cp -p "$unit_file" "$root/.installing/unit"; fi
  cat > "$unit_file" <<UNIT
[Unit]
Description=CoderFleet execution host
After=network-online.target docker.service

[Service]
Type=notify
NotifyAccess=all
TimeoutStartSec=60
Environment=CODERFLEET_HOST_HOME=$root
Environment=PATH=$PATH
${DOCKER_HOST:+Environment=DOCKER_HOST=$DOCKER_HOST}
ExecStart=$root/current/bin/coderfleet-backend host serve
Restart=on-failure
RestartSec=5

[Install]
WantedBy=$target
UNIT
  if ! (ctl daemon-reload && ctl enable "$service" && ctl restart "$service" && ctl is-active --quiet "$service"); then
    ctl stop "$service" || true
    if [ -n "$current" ]; then
      switch_to "$current"
      if [ -n "$previous" ]; then ln -sfn "$previous" "$root/previous"; else rm -f "$root/previous"; fi
    fi
    if [ -f "$root/.installing/unit" ]; then
      cp -p "$root/.installing/unit" "$unit_file"
      ctl daemon-reload
      ctl reset-failed "$service" || true
      ctl restart "$service"
    else
      ctl disable "$service" || true
      rm -f "$unit_file"
      ctl daemon-reload
    fi
    fail '执行机服务启动失败，请核对日志'
  fi
fi
echo "CODERFLEET_HOST_RESULT $mode"
