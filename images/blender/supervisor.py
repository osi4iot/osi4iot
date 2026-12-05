# The supervisor of the Blender service: one turn at a time, each in a new Blender.
#
# pipelines does not reach Blender directly: it talks to this process, on BLENDER_MCP_PORT, with the add-on's
# protocol (JSON ending in a zero byte) and four requests:
#
#   begin    {"type": "begin", "blend": "<base64 or empty>"} -> {"status": "ok", "token": ...} or "busy"
#            takes the Blender kept ready for the next turn and opens the scene of the conversation in it (or an empty
#            scene). One turn at a time: the others get "busy" and try another replica, or wait.
#   execute  the add-on's request with "token": passed to that Blender as it is, its answer back.
#   ping     {"type": "ping", "token": ...}: the turn goes on (the LLM may think for a while between two tools).
#   end      {"type": "end", "token": ..., "save": true} -> {"status": "ok", "blend": "<base64>"}: the scene saved,
#            and that Blender ends.
#
# A Blender serves one turn only: at its end (or after BLENDER_TURN_IDLE_SECONDS without requests, if pipelines went
# away) every other process of the container is killed and its files are removed, so the code that an LLM ran for a
# conversation leaves nothing (handlers, modules, timers, files, processes) to the next one, of whoever it is. A new
# Blender is started at once, while no turn needs it: about 2 s, which the next turn does not wait for.
#
# Runs with the Python of Blender (standard library only), as the user blender; the Blender of each turn listens on
# 127.0.0.1 only, with its own HOME (a copy of the add-on's preferences) and TMPDIR under TURNS_DIR.

import base64
import json
import os
import secrets
import shutil
import signal
import socket
import socketserver
import subprocess
import sys
import threading
import time

PORT = int(os.environ.get("BLENDER_MCP_PORT", "9876"))
CHILD_PORT = int(os.environ.get("BLENDER_CHILD_PORT", "9877"))
IDLE_SECONDS = float(os.environ.get("BLENDER_TURN_IDLE_SECONDS", "120"))
START_SECONDS = 60.0
MAX_BLEND = int(os.environ.get("BLENDER_MAX_BLEND_MB", "64")) * 1024 * 1024
MAX_REQUEST = MAX_BLEND * 2  # a .blend in base64, with room
TURNS_DIR = os.environ.get("BLENDER_TURNS_DIR", "/tmp/blender_turns")
CONFIG_DIR = os.environ.get("BLENDER_PRISTINE_CONFIG", "/opt/blender-home/.config")
WIPED = ("/tmp", "/dev/shm")


def log(msg):
    print("[blender supervisor] " + msg, flush=True)


def read_message(sock, limit):
    buf = bytearray()
    while True:
        chunk = sock.recv(65536)
        if not chunk:
            return None if not buf else bytes(buf)
        buf.extend(chunk)
        if b"\0" in chunk:
            return bytes(buf.partition(b"\0")[0])
        if len(buf) > limit:
            raise ValueError("request too large")


def send_message(sock, obj):
    sock.sendall((json.dumps(obj) + "\0").encode("utf-8"))


def call_child(request, timeout=300.0):
    """One request to the Blender of the turn; its answer as bytes (without the zero byte)."""
    with socket.create_connection(("127.0.0.1", CHILD_PORT), timeout=timeout) as s:
        s.sendall(json.dumps(request).encode("utf-8") + b"\0")
        out = read_message(s, 1 << 31)
    if out is None:
        raise ConnectionError("Blender closed the connection")
    return out


def run_child(code, timeout=300.0):
    answer = json.loads(call_child({"type": "execute", "code": code, "strict_json": True}, timeout))
    if answer.get("status") != "ok":
        raise RuntimeError(answer.get("message") or "Blender failed")
    return answer.get("result") or {}


class Supervisor:
    def __init__(self):
        self.lock = threading.Condition()
        self.child = None  # the Blender ready for the next turn, or of the current turn
        self.child_dir = None
        self.ready = False
        self.token = None  # of the current turn
        self.last = 0.0
        self.serial = 0  # of the Blenders started: a late recycle does not end a newer one

    # ---- the Blenders

    def start_child(self):
        """Starts the Blender of the next turn (in the background); called with the lock held."""
        self.serial += 1
        serial = self.serial
        d = os.path.join(TURNS_DIR, "turn_%d_%s" % (serial, secrets.token_hex(4)))
        home = os.path.join(d, "home")
        os.makedirs(os.path.join(d, "tmp"), mode=0o700)
        os.makedirs(home, mode=0o700, exist_ok=True)
        shutil.copytree(CONFIG_DIR, os.path.join(home, ".config"))
        env = {k: v for k, v in os.environ.items() if not k.startswith("BLENDER_")}
        env.update(HOME=home, TMPDIR=os.path.join(d, "tmp"), XDG_CACHE_HOME=os.path.join(home, ".cache"))
        self.child = subprocess.Popen(
            ["blender", "--background", "--online-mode", "--command", "blender_mcp",
             "--host", "127.0.0.1", "--port", str(CHILD_PORT)],
            env=env, cwd=d, stdin=subprocess.DEVNULL, start_new_session=True,
        )
        self.child_dir = d
        self.ready = False
        threading.Thread(target=self.wait_ready, args=(serial,), daemon=True).start()

    def wait_ready(self, serial):
        deadline = time.monotonic() + START_SECONDS
        while time.monotonic() < deadline:
            with self.lock:
                if serial != self.serial or self.child is None or self.child.poll() is not None:
                    break
            try:
                run_child("result = {}", timeout=5)
                with self.lock:
                    if serial == self.serial:
                        self.ready = True
                        self.lock.notify_all()
                return
            except Exception:  # pylint: disable=broad-exception-caught
                time.sleep(0.2)
        log("a Blender did not start; starting another")
        with self.lock:
            if serial == self.serial and self.token is None:
                self.recycle_locked()

    def recycle_locked(self):
        """Ends the Blender and every other process of the container, removes their files and starts another."""
        self.token = None
        self.ready = False
        me, parent = os.getpid(), os.getppid()
        uid = os.getuid()
        for name in os.listdir("/proc"):
            if not name.isdigit():
                continue
            pid = int(name)
            if pid in (me, parent, 1):
                continue
            try:
                if os.stat("/proc/%d" % pid).st_uid == uid:
                    os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
        if self.child is not None:
            try:
                self.child.wait(timeout=10)
            except Exception:  # pylint: disable=broad-exception-caught
                pass
        for top in WIPED:
            try:
                entries = os.listdir(top)
            except OSError:
                continue
            for e in entries:
                p = os.path.join(top, e)
                try:
                    if os.lstat(p).st_uid != uid:
                        continue
                    if os.path.isdir(p) and not os.path.islink(p):
                        shutil.rmtree(p, ignore_errors=True)
                    else:
                        os.remove(p)
                except OSError:
                    pass
        self.start_child()

    # ---- the requests

    def begin(self, req):
        blend = base64.b64decode(req.get("blend") or "")
        if len(blend) > MAX_BLEND:
            return {"status": "error", "message": "the scene is larger than %d MB" % (MAX_BLEND >> 20)}
        with self.lock:
            if self.token is not None:
                return {"status": "busy"}
            deadline = time.monotonic() + START_SECONDS
            while not self.ready:
                left = deadline - time.monotonic()
                if left <= 0 or self.token is not None:
                    return {"status": "busy"}
                self.lock.wait(left)
            token = secrets.token_hex(16)
            self.token, self.last = token, time.monotonic()
            d = self.child_dir
        try:
            if blend:
                path = os.path.join(d, "scene.blend")
                with open(path, "wb") as f:
                    f.write(blend)
                run_child("import bpy\nbpy.ops.wm.open_mainfile(filepath=%r, load_ui=False)\nresult = {}" % path)
                os.remove(path)
            else:
                run_child("import bpy\nbpy.ops.wm.read_homefile(use_empty=True, use_factory_startup=True)\nresult = {}")
        except Exception as e:  # pylint: disable=broad-exception-caught
            with self.lock:
                if self.token == token:
                    self.recycle_locked()
            return {"status": "error", "message": "the scene could not be opened: %s" % e}
        return {"status": "ok", "token": token}

    def check(self, token):
        with self.lock:
            if not token or token != self.token:
                return False
            self.last = time.monotonic()
            return True

    def end(self, req):
        token = req.get("token")
        if not self.check(token):
            return {"status": "error", "message": "no such turn (it ended or expired)"}
        out = {"status": "ok"}
        try:
            if req.get("save"):
                path = os.path.join(self.child_dir, "out.blend")
                run_child("import bpy\nbpy.ops.wm.save_as_mainfile(filepath=%r, compress=True, copy=True)\n"
                          "result = {}" % path)
                size = os.path.getsize(path)
                if size > MAX_BLEND:
                    out = {"status": "error",
                           "message": "the scene (%d MB) is larger than %d MB: not kept" % (size >> 20, MAX_BLEND >> 20)}
                else:
                    with open(path, "rb") as f:
                        out["blend"] = base64.b64encode(f.read()).decode("ascii")
        except Exception as e:  # pylint: disable=broad-exception-caught
            out = {"status": "error", "message": "the scene could not be saved: %s" % e}
        with self.lock:
            if self.token == token:
                self.recycle_locked()
        return out

    def watch(self):
        """Ends the turns that pipelines left (no request for IDLE_SECONDS) and replaces a Blender that died."""
        while True:
            time.sleep(2)
            with self.lock:
                if self.token is not None and time.monotonic() - self.last > IDLE_SECONDS:
                    log("a turn without requests for %.0f s ended; its scene is not kept" % IDLE_SECONDS)
                    self.recycle_locked()
                elif self.child is not None and self.child.poll() is not None:
                    log("Blender exited (%s); starting another" % self.child.returncode)
                    self.recycle_locked()


SUP = Supervisor()


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        sock = self.request
        try:
            raw = read_message(sock, MAX_REQUEST)
            if raw is None:
                return
            req = json.loads(raw)
            kind = req.get("type")
            if kind == "begin":
                send_message(sock, SUP.begin(req))
            elif kind == "end":
                send_message(sock, SUP.end(req))
            elif kind == "ping":
                ok = SUP.check(req.get("token"))
                send_message(sock, {"status": "ok"} if ok else {"status": "error", "message": "no such turn"})
            elif kind == "execute":
                token = req.pop("token", None)
                if not SUP.check(token):
                    send_message(sock, {"status": "error", "message": "no Blender turn is open (it ended or expired)"})
                    return
                try:
                    answer = call_child(req)
                except Exception as e:  # pylint: disable=broad-exception-caught
                    send_message(sock, {"status": "error", "message": "Blender did not answer: %s" % e})
                    return
                SUP.check(token)
                sock.sendall(answer + b"\0")
            else:
                send_message(sock, {"status": "error", "message": "unknown request %r" % kind})
        except Exception as e:  # pylint: disable=broad-exception-caught
            try:
                send_message(sock, {"status": "error", "message": str(e)})
            except OSError:
                pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    os.makedirs(TURNS_DIR, mode=0o700, exist_ok=True)
    with SUP.lock:
        SUP.start_child()
    threading.Thread(target=SUP.watch, daemon=True).start()
    with Server(("0.0.0.0", PORT), Handler) as server:
        log("listening on %d" % PORT)
        server.serve_forever()


if __name__ == "__main__":
    sys.exit(main())
