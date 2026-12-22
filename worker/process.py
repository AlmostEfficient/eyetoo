"""Endgame's stdin/stdout worker. Keep image bytes in memory, one request at a time."""
import base64
import contextlib
import fcntl
import io
import json
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageDraw, ImageFilter, ImageOps
from pillow_heif import register_heif_opener

register_heif_opener()
torch.set_num_threads(4)


def decode(data):
    with Image.open(io.BytesIO(base64.b64decode(data))) as im:
        return ImageOps.exif_transpose(im).convert("RGBA")


def png(im):
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode()


@lru_cache(1)
def session(name):
    from rembg import new_session
    if "custom" in name:
        raise ValueError("Custom model paths are unsupported on Endgame")
    s = new_session(name, providers=["CUDAExecutionProvider", "CPUExecutionProvider"])
    if "CUDAExecutionProvider" not in s.inner_session.get_providers():
        raise RuntimeError("Endgame could not activate CUDA for background removal")
    return s


@lru_cache(1)
def upscaler():
    from spandrel import ModelLoader
    return ModelLoader().load_from_file("realesrgan-x4plus.pth").cuda().eval()


def upscale(im, scale, engine, model):
    size = (im.width * scale, im.height * scale)
    if engine == "pillow":
        return im.resize(size, Image.Resampling.LANCZOS).filter(ImageFilter.UnsharpMask(1.2, 110, 3))
    if model != "realesrgan-x4plus":
        raise ValueError("Endgame supports realesrgan-x4plus. Use --local for other upscalers.")
    net = upscaler()
    rgb = im.convert("RGB")
    result = Image.new("RGB", (im.width * 4, im.height * 4))
    # Overlap tiles for context, discarding the outer pixels at each internal seam.
    for y in range(0, im.height, 256):
        for x in range(0, im.width, 256):
            left, top = max(0, x-24), max(0, y-24)
            tile = rgb.crop((left, top, min(x+280, im.width), min(y+280, im.height)))
            tensor = torch.from_numpy(np.array(tile)).permute(2, 0, 1).cuda().float() / 255
            pixels = net(tensor[None])[0].permute(1, 2, 0).clamp(0, 1).mul(255).round().byte().cpu().numpy()
            a, b = 4*(x-left), 4*(y-top)
            result.paste(Image.fromarray(pixels).crop((a, b, a+1024, b+1024)), (4*x, 4*y))
    result = result.resize(size, Image.Resampling.LANCZOS)
    result.putalpha(im.getchannel("A").resize(size, Image.Resampling.LANCZOS))
    return result


@lru_cache(1)
def reviewer():
    import easyocr
    from torchvision.models import resnet50, ResNet50_Weights
    weights = ResNet50_Weights.IMAGENET1K_V2
    model = resnet50(weights=weights).cuda().eval()
    return (torch.nn.Sequential(*list(model.children())[:-1]), model.fc,
            weights.transforms(), weights.meta["categories"], easyocr.Reader(["en"], gpu="cuda", verbose=False))


def scan(im, accurate):
    features, classify, transform, labels, ocr = reviewer()
    vector = features(transform(im)[None].cuda()).flatten(1)
    scores, indices = classify(vector)[0].softmax(0).topk(25)
    text = ocr.readtext(np.array(im), canvas_size=3200 if accurate else 1600,
                        decoder="beamsearch" if accurate else "greedy")
    return dict(width=im.width, height=im.height, featureRevision="resnet50-v2",
                feature=torch.nn.functional.normalize(vector)[0].cpu().tolist(),
                labels=[dict(label=labels[i], confidence=c) for i,c in zip(indices.tolist(), scores.tolist())],
                text=[dict(text=t, confidence=float(c)) for _,t,c in text])


sheet = None


@torch.inference_mode()
def process(q):
    global sheet
    op = q["op"]
    if op == "doctor":
        import onnxruntime as ort
        import rembg, spandrel, easyocr
        if "CUDAExecutionProvider" not in ort.get_available_providers() or not Path("realesrgan-x4plus.pth").is_file():
            raise RuntimeError("Missing CUDA provider or Real-ESRGAN weights")
        return dict(device=torch.cuda.get_device_name(), rembg=True, realesrgan=True)
    if op == "compare":
        ids = q["ids"]
        if not ids:
            return dict(pairs=[])
        vectors = torch.tensor(q["vectors"], device="cuda")
        distances = torch.cdist(vectors, vectors)
        pairs = torch.triu(distances <= q["threshold"], diagonal=1).nonzero()
        rows = [dict(a=ids[i], b=ids[j], distance=d) for (i,j),d in
                zip(pairs.tolist(), distances[pairs[:,0], pairs[:,1]].tolist())]
        return dict(pairs=sorted(rows, key=lambda p:p["distance"]))
    if op == "sheets":
        i = q["index"] % 64
        if not i:
            sheet = Image.new("RGB", (8*216, 8*240), "#222222")
        x, y = i%8*216, i//8*240
        draw = ImageDraw.Draw(sheet)
        try:
            im = decode(q["data"])
            im.thumbnail((210,210))
            sheet.paste(im, (x+(210-im.width)//2, y+(210-im.height)//2), im)
        except (OSError, ValueError):
            draw.text((x+5,y+90), "Decode failed", fill="red")
        draw.text((x+5,y+214), f"{q['index']} · {q['id'][:18]}", fill="white", font_size=14)
        return dict(data=png(sheet)) if i == 63 or q["last"] else {}
    im = decode(q["data"])
    if op == "scan":
        return scan(im.convert("RGB"), q["accurate"])
    result = {}
    if op in ("bg", "pipe"):
        from rembg import remove
        im = remove(im, session=session("birefnet-general-lite" if q["fast"] else q["model"])).convert("RGBA")
        if q.get("keep"):
            result["cutout"] = png(im)
    if op == "pipe" and not q["fast"] and q["engine"] != "pillow":
        # Free the full-size segmentation model before allocating upscaling tiles.
        session.cache_clear()
    if op in ("up", "pipe"):
        im = upscale(im, q["scale"], q["engine"], q["upscale_model"])
        if op == "pipe" and not q["fast"]:
            upscaler.cache_clear()
            torch.cuda.empty_cache()
    result["data"] = png(im)
    return result


# Serialize GPU batches across the UI and CLI. The OS releases the lock on exit.
lock = open(".gpu.lock", "a")
fcntl.flock(lock, fcntl.LOCK_EX)
for line in sys.stdin.buffer:
    try:
        with contextlib.redirect_stdout(sys.stderr):
            answer = process(json.loads(line))
        print(json.dumps(answer, allow_nan=False), flush=True)
    except Exception as exc:
        print(json.dumps(dict(error=f"{type(exc).__name__}: {exc}")), flush=True)
    finally:
        del line
