"""One authenticated SSH stream per job. Only send the requested image bytes."""
import base64
import json
import subprocess
from pathlib import Path

SSH = ["ssh", "-T", "-oBatchMode=yes", "-oConnectTimeout=7", "-oServerAliveInterval=15",
       "endgame", "cd worker/projects/eyetoo && exec .venv/bin/python process.py"]


def requests(items):
    with subprocess.Popen(SSH, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
        for item in items:
            try:
                child.stdin.write(json.dumps(item).encode() + b"\n")
                child.stdin.flush()
                line = child.stdout.readline()
            except BrokenPipeError:
                line = b""
            if not line:
                raise RuntimeError("Endgame disconnected. Retry or choose Mac (--local).")
            answer = json.loads(line)
            if "error" in answer:
                raise RuntimeError("Endgame: " + answer["error"])
            yield answer


def process(images, out: Path, op, *, fast=False, model="bria-rmbg", scale=4,
            engine="auto", upscale_model="realesrgan-x4plus", keep=False):
    def jobs():
        for path, _ in images:
            yield dict(op=op, data=base64.b64encode(path.read_bytes()).decode(),
                       fast=fast, model=model, scale=scale, engine=engine,
                       upscale_model=upscale_model, keep=keep)
    suffix = "-bgremoved" if op != "up" else ""
    if op != "bg":
        suffix += f"-x{scale}" + ("-lanczos" if engine == "pillow" else "")
    for result, (_, rel) in zip(requests(jobs()), images, strict=True):
        if "cutout" in result:
            tmp = out / ".tmp-bg" / rel.parent / (rel.stem + "-bgremoved.png")
            tmp.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_bytes(base64.b64decode(result["cutout"]))
        target = out / rel.parent / (rel.stem + suffix + ".png")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(base64.b64decode(result["data"], validate=True))
        yield target
