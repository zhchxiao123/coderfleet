"""One private X display and headed Chromium, connected only to docker exec's stdio."""
import ctypes
import os
import secrets
import select
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright


def run(directory, children):
    env = dict(os.environ, XAUTHORITY=str(directory / 'Xauthority'))
    cookie = secrets.token_hex(16)

    def authorize(display):
        subprocess.run(['xauth', 'add', display, '.', cookie], env=env, check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)

    def start(*args, pass_fds=()):
        child = subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 pass_fds=pass_fds)
        children.append(child)
        return child

    with sync_playwright() as driver:
        chrome = driver.chromium.executable_path
    proxy = []
    if sys.argv[1] == 'relay':
        proxy = ['--proxy-server=' + os.environ['HTTP_PROXY'], '--proxy-bypass-list=localhost;127.0.0.1;[::1]']

    # X reads the cookie on startup. Add its dynamically allocated display for X clients afterwards.
    authorize(':0')
    path = str(directory / 'rfb')
    reader, writer = os.pipe()
    start('Xtigervnc', '-displayfd', str(writer), '-auth', env['XAUTHORITY'], '-nolisten', 'tcp',
          '-rfbport', '-1', '-rfbunixpath', path, '-SecurityTypes', 'None', '-geometry', '1280x800',
          '-SendPrimary=0', '-SetPrimary=0', '-MaxCutText', '1048576', '-FrameRate', '30',
          '-desktop', 'Chromium', pass_fds=(writer,))
    os.close(writer)
    with os.fdopen(reader) as ready:
        if not select.select([ready], [], [], 6)[0]:
            raise TimeoutError('X display')
        number = ready.readline().strip()
        if not number.isdigit():
            raise RuntimeError('X display')
    env['DISPLAY'] = ':' + number
    authorize(env['DISPLAY'])
    start('openbox', '--sm-disable')
    # Docker's default profile generally disallows user namespaces. Use Chromium's sandbox when possible.
    namespaces = subprocess.run(['unshare', '-Urn', 'true'], stderr=subprocess.DEVNULL)
    sandbox = [] if namespaces.returncode == 0 else ['--no-sandbox']
    start(chrome, '--user-data-dir=' + str(directory / 'profile'), '--no-first-run', '--no-default-browser-check',
          '--disable-dev-shm-usage', '--disable-background-networking', *sandbox, '--start-maximized',
          '--password-store=basic', *proxy, 'about:blank')

    with socket.socket(socket.AF_UNIX) as rfb:
        rfb.connect(path)
        done = threading.Event()

        def input_loop():
            try:
                while data := os.read(0, 65536):
                    rfb.sendall(data)
            finally:
                done.set()

        def output_loop():
            try:
                while data := rfb.recv(65536):
                    sys.stdout.buffer.write(data)
                    sys.stdout.buffer.flush()
            finally:
                done.set()

        threading.Thread(target=input_loop, daemon=True).start()
        threading.Thread(target=output_loop, daemon=True).start()
        while not done.wait(0.25) and all(child.poll() is None for child in children):
            pass


# Older project containers have sleep as PID 1. Collect orphaned Chromium children here too.
ctypes.CDLL(None).prctl(36, 1, 0, 0, 0)  # PR_SET_CHILD_SUBREAPER
with tempfile.TemporaryDirectory(prefix='cf-browser-') as temp:
    processes = []
    try:
        run(Path(temp), processes)
    finally:
        for process in reversed(processes):
            process.terminate()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        deadline = time.monotonic() + 1
        while time.monotonic() < deadline:
            try:
                if not os.waitpid(-1, os.WNOHANG)[0]:
                    time.sleep(0.02)
            except ChildProcessError:
                break
