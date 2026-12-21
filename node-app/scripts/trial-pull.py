"""Sent on stdin by try-fleet.mjs. Only the original Linux trial launcher is supported."""
import base64
import json
import os
from pathlib import Path
import re
import signal
import sys
import time

root = Path.cwd()
site = root / "site"
backend = root / "coderfleet-backend"
params = json.loads(base64.b64decode(sys.argv[1]))
host = json.loads((site / "host.json").read_text())["id"]
if not params:
    print(host)
    sys.exit(0)

if host != params["host"] or not all(re.fullmatch("[0-9a-f-]{36}", params[key]) for key in ("request", "id")):
    sys.exit("试用机或回执身份不匹配")
if "cancellable" in (backend / "dist/lifecycle.js").read_text():
    sys.exit("执行端已更新，请在后台任务中核对")
records = site / "operations"
request = json.loads((records / ("request-" + params["request"] + ".json")).read_text())
result = records / ("result-" + params["id"] + ".json")
if request.get("operation") != params["id"] or request.get("status") != "running" or result.exists():
    sys.exit("执行机回执不匹配或操作已结束")


def args(proc):
    return os.fsdecode((proc / "cmdline").read_bytes()).rstrip("\0").split("\0")


def agent(proc):
    return ((proc / "exe").samefile(backend / "node/node") and
            args(proc)[1:] == [str(backend / "dist/cli.js"), "host", "serve"] and
            (proc / "cwd").samefile(root))


def matches(proc, image):
    cmd = args(proc)
    return (cmd and Path(cmd[0]).name == "docker" and
            cmd[1:] == ["pull", "--platform", params["platform"], image] and
            (proc / "exe").resolve(strict=True).name == "docker" and (proc / "cwd").samefile(site))


def children(parent):
    # Linux records children per thread. Only inspect this trial agent's direct children.
    return [Path("/proc") / pid for file in parent.glob("task/*/children") for pid in file.read_text().split()]


agents = []
for proc in Path("/proc").glob("[0-9]*"):
    try:
        if agent(proc):
            agents.append(proc)
    except OSError:
        continue
if len(agents) != 1:
    sys.exit("找不到唯一的试用执行端，未停止任何进程")
parent = agents[0]


def find(image):
    found = []
    for proc in children(parent):
        try:
            if matches(proc, image):
                found.append(proc)
        except FileNotFoundError:
            continue
    if len(found) > 1:
        sys.exit("有多条匹配下载，拒绝停止")
    return found[0] if found else None


def stop(proc, image):
    # Pin the process before the last identity check. Never signal a reused numeric PID.
    fd = os.pidfd_open(int(proc.name))
    try:
        if not agent(parent) or proc not in children(parent) or not matches(proc, image) or result.exists():
            sys.exit("任务已变更，拒绝停止")
        signal.pidfd_send_signal(fd, signal.SIGTERM)
    finally:
        os.close(fd)


image = params["image"]
child = find(image)
if not child:
    sys.exit("未找到匹配的 Docker 下载，未执行停止")
if not hasattr(os, "pidfd_open") or not hasattr(signal, "pidfd_send_signal"):
    sys.exit("需要支持 pidfd 的 Linux 和 Python 3.9+，未执行停止")
print(child.name)
if not params["stop"]:
    os.close(os.pidfd_open(int(child.name)))
    sys.exit(0)
stop(child, image)
# The old runner falls back to :latest once on any error, including SIGTERM.
fallback = image.rsplit(":", 1)[0] + ":latest"
for _ in range(60):
    time.sleep(0.1)
    if result.exists():
        break
    retry = find(fallback)
    if retry and retry != child:
        stop(retry, fallback)
        break
