"""Renders the Store tile images from brand/icon-a-master-1024.png into msix/appx/.

Run by hand when the icon changes (needs Pillow); the PNGs are source-controlled.
    python scripts/render-msix-assets.py
"""
from pathlib import Path

from PIL import Image

desktop = Path(__file__).resolve().parent.parent
master = Image.open(desktop / "brand" / "icon-a-master-1024.png").convert("RGB")
out = desktop / "msix" / "appx"
out.mkdir(parents=True, exist_ok=True)

# Windows App Certification Kit: each image file must be smaller than this.
MAX_BYTES = 204_800


def save(image: Image.Image, name: str) -> None:
    image.save(out / name, optimize=True)
    if (out / name).stat().st_size >= MAX_BYTES:
        image.quantize(256, dither=Image.Dither.FLOYDSTEINBERG).save(out / name, optimize=True)
    if (out / name).stat().st_size >= MAX_BYTES:
        raise SystemExit(f"{name} is still {MAX_BYTES} bytes or more")


def square(name: str, size: int) -> None:
    save(master.resize((size, size), Image.LANCZOS), name)


def wide(name: str, width: int, height: int) -> None:
    # The master's ground is white and its figure bleeds off the bottom edge, so it
    # sits full height in the middle of a white canvas.
    canvas = Image.new("RGB", (width, height), master.getpixel((0, 0)))
    canvas.paste(master.resize((height, height), Image.LANCZOS), ((width - height) // 2, 0))
    save(canvas, name)


for base, size in (("StoreLogo", 50), ("Square44x44Logo", 44), ("Square150x150Logo", 150)):
    square(f"{base}.png", size)
    square(f"{base}.scale-200.png", size * 2)
    square(f"{base}.scale-400.png", size * 4)

# Taskbar and Start list icons, with and without the system plate.
for size in (16, 24, 32, 48, 256):
    square(f"Square44x44Logo.targetsize-{size}.png", size)
    square(f"Square44x44Logo.targetsize-{size}_altform-unplated.png", size)

wide("Wide310x150Logo.png", 310, 150)
wide("Wide310x150Logo.scale-200.png", 620, 300)

print(f"wrote {len(list(out.glob('*.png')))} images to {out}")
