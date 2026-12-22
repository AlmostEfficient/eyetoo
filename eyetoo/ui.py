"""Local web UI: `eyetoo ui` serves a drag-and-drop page on localhost and keeps models warm between runs."""
from __future__ import annotations
import hashlib, json, os, shutil, subprocess, sys, threading, time, urllib.request, uuid, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, quote, unquote, urlparse
from PIL import Image

from . import cli

PAGE = Path(__file__).resolve().parent / "ui.html"
MAX_UPLOAD = 200 * 1024 * 1024
MIME_EXT = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/tiff": ".tiff", "image/bmp": ".bmp"}


def fetch_image(url: str) -> tuple[bytes, str]:
    """Download a pasted or dropped image link. Done here because the page can't read cross-origin bytes."""
    u = urlparse(url)
    if u.scheme not in ("http", "https") or u.username or u.password:
        raise ValueError("only plain http(s) image links work")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 eyetoo"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            ctype = r.headers.get_content_type()
            data = r.read(MAX_UPLOAD + 1)
    except Exception:
        raise ValueError("couldn't load that image. paste the image itself instead")
    if ctype not in MIME_EXT or len(data) > MAX_UPLOAD:
        raise ValueError(f"that link isn't an image eyetoo can read ({ctype}). paste the image itself instead")
    stem = Path(unquote(u.path)).stem or "image"
    return data, stem + MIME_EXT[ctype]



class Worker:
    """One image at a time: rembg sessions and Real-ESRGAN both want the whole machine."""

    def __init__(self, out: Path):
        self.out = out
        self.inputs = out / ".ui-inputs"
        self.log = out / ".ui-history.jsonl"
        self.sessions: dict[tuple[str, bool], object] = {}
        self.lock = threading.Lock()
        self.log_lock = threading.Lock()

    def session(self, model: str, fast: bool):
        key = ("lift", True) if fast else (model, False)
        if key not in self.sessions:
            self.sessions[key] = cli.bg_session(model, fast)
        return self.sessions[key]

    def upscale(self, inp: Path, out: Path, rel: Path, engine: str, scale: int, model: str) -> tuple[Path, str]:
        if engine in ("auto", "realesrgan"):
            try:
                return cli.upscale_with_realesrgan(inp, out, scale, model, rel), "realesrgan"
            except Exception:
                if engine == "realesrgan":
                    raise
        return cli.upscale_with_pillow(inp, out, scale, rel), "pillow"

    def run(self, data: bytes, name: str, opts: dict) -> dict:
        name = Path(name).name or "image.png"
        if Path(name).suffix.lower() not in cli.IMAGE_EXTS:
            raise ValueError(f"unsupported image type: {Path(name).suffix or '(none)'}")
        # Same bytes with the same settings: hand back the earlier result instead of making a duplicate.
        settings = {k: opts[k] for k in ("op", "fast", "model")} if opts["op"] == "bg" else opts
        settings = {**settings, "device": opts["device"]}
        key = hashlib.sha256(data + json.dumps(settings, sort_keys=True).encode()).hexdigest()[:16]
        done = next((e for e in self.history(limit=0) if e.get("key") == key), None)
        if done:
            return {**done, "reused": True}
        src = self.inputs / uuid.uuid4().hex[:8] / name
        src.parent.mkdir(parents=True, exist_ok=True)
        src.write_bytes(data)
        rel = Path(name)
        op, fast = opts["op"], opts["fast"]
        scale, engine = opts["scale"], opts["engine"]
        # Each job renders into its own folder, then moves out under a name nothing else has,
        # so a second run on photo.jpg doesn't overwrite the first one's result.
        job = self.out / ".ui-jobs" / src.parent.name
        quality = None if op == "up" else "fast" if fast else "commercial" if opts["model"] == "birefnet-general" else "best"
        with self.lock:
            started = time.monotonic()
            engine_used = None
            try:
                if opts["device"] == "endgame":
                    from . import remote
                    made, = remote.process([(src, rel)], job, op, fast=fast, model=opts["model"],
                                           scale=scale, engine=engine)
                    if op != "bg":
                        engine_used = "pillow" if engine == "pillow" else "realesrgan"
                elif op == "bg":
                    made = cli.bg_remove_one(src, job, self.session(opts["model"], fast), rel)
                elif op == "up":
                    made, engine_used = self.upscale(src, job, rel, engine, scale, "realesrgan-x4plus")
                else:
                    bg_out = cli.bg_remove_one(src, job / "bg", self.session(opts["model"], fast), rel)
                    made, engine_used = self.upscale(bg_out, job, rel.parent / bg_out.name, engine, scale, "realesrgan-x4plus")
                # Put the cutout quality in the name so fast and best versions sit side by side in Finder.
                final = made.name.replace("-bgremoved", f"-bgremoved-{quality}", 1) if quality else made.name
                output = unused(self.out / final)
                made.rename(output)
            finally:
                shutil.rmtree(job, ignore_errors=True)
            seconds = time.monotonic() - started
        with Image.open(src) as a, Image.open(output) as b:
            before, after = a.size, b.size
        entry = {
            "device": opts["device"], "name": name, "op": op, "scale": scale, "quality": quality, "at": time.time(), "key": key,
            "input": self.url(src), "output": self.url(output), "path": str(output),
            "seconds": round(seconds, 2), "engine": engine_used,
            "before": before, "after": after, "bytes": output.stat().st_size,
        }
        with self.log_lock, self.log.open("a") as f:
            f.write(json.dumps(entry) + "\n")
        return entry

    def history(self, limit: int = 60) -> list[dict]:
        """Newest first, skipping anything whose files were deleted or moved since."""
        if not self.log.exists():
            return []
        entries = []
        for line in reversed(self.log.read_text().splitlines()):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if Path(e["path"]).is_file() and (self.out / unquote(e["input"][len("/files/"):])).is_file():
                entries.append(e)
                if len(entries) == limit:  # 0 means no limit
                    break
        return entries

    def forget(self, path: str):
        """Drop a result from the history. The files stay on disk."""
        if self.log.exists():
            keep = [l for l in self.log.read_text().splitlines() if l.strip() and json.loads(l).get("path") != path]
            self.log.write_text("".join(k + "\n" for k in keep))

    def url(self, p: Path) -> str:
        return "/files/" + quote(str(p.relative_to(self.out)))


def unused(p: Path) -> Path:
    n = 2
    candidate = p
    while candidate.exists():
        candidate = p.with_stem(f"{p.stem}-{n}")
        n += 1
    return candidate


def status() -> dict:
    return {"out": str(cli.DEFAULT_OUT), "model": cli.DEFAULT_BG_MODEL}


def make_handler(worker: Worker):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def send(self, code: int, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def json(self, code: int, obj):
            self.send(code, json.dumps(obj).encode(), "application/json")

        def do_GET(self):
            url = urlparse(self.path)
            if url.path == "/":
                return self.send(200, PAGE.read_bytes(), "text/html; charset=utf-8")
            if url.path == "/api/status":
                return self.json(200, status())
            if url.path == "/api/history":
                return self.json(200, worker.history())
            if url.path.startswith("/files/"):
                target = (worker.out / unquote(url.path[len("/files/"):])).resolve()
                if not target.is_relative_to(worker.out.resolve()) or not target.is_file():
                    return self.send(404, b"not found", "text/plain")
                ctype = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(target.suffix.lower(), "application/octet-stream")
                return self.send(200, target.read_bytes(), ctype)
            self.send(404, b"not found", "text/plain")

        def do_POST(self):
            url = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(url.query).items()}
            origin = self.headers.get("Origin")
            if origin and urlparse(origin).netloc != self.headers.get("Host"):
                return self.json(403, {"error": "cross-site request"})
            if url.path == "/api/run":
                length = int(self.headers.get("Content-Length") or 0)
                if length > MAX_UPLOAD or (not length and not q.get("url")):
                    return self.json(400, {"error": "empty or oversized upload"})
                data = self.rfile.read(length)
                opts = {
                    "device": "mac" if q.get("device") == "mac" else "endgame",
                    "op": q.get("op") if q.get("op") in ("bg", "up", "pipe") else "bg",
                    "fast": q.get("fast") == "1",
                    "scale": int(q["scale"]) if q.get("scale") in ("2", "3", "4") else 4,
                    "engine": q.get("engine") if q.get("engine") in ("auto", "realesrgan", "pillow") else "auto",
                    "model": q.get("model") if q.get("model") in ("bria-rmbg", "birefnet-general") else cli.DEFAULT_BG_MODEL,
                }
                try:
                    name = q.get("name", "image.png")
                    if q.get("url"):
                        data, name = fetch_image(q["url"])
                    return self.json(200, worker.run(data, name, opts))
                except Exception as e:
                    print(f"eyetoo ui: {e}", file=sys.stderr)
                    return self.json(500, {"error": str(e)})
            if url.path == "/api/forget":
                with worker.log_lock:
                    worker.forget(q.get("path", ""))
                return self.json(200, {"ok": True})
            if url.path == "/api/reveal":
                target = Path(q.get("path") or worker.out).resolve()
                if target == worker.out.resolve():
                    subprocess.run(["open", str(target)])
                    return self.json(200, {"ok": True})
                if target.is_relative_to(worker.out.resolve()) and target.exists():
                    subprocess.run(["open", "-R", str(target)])
                    return self.json(200, {"ok": True})
                return self.json(404, {"error": "not in output folder"})
            self.send(404, b"not found", "text/plain")

    return Handler


def ui_cmd(args):
    out = cli.ensure_out(args.output).resolve()
    # Run from the repo so port lists (valet, lsof) name this server eyetoo, not whatever folder launched it.
    os.chdir(cli.ROOT)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(Worker(out)))
    url = f"http://127.0.0.1:{server.server_port}"
    print(f"eyetoo ui: {url}  (outputs in {out}, ctrl+c to stop)")
    if not args.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0
