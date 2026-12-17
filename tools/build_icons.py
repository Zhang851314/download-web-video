"""Build download-web-videos PNG/ICO assets from a square master image.

Usage: python build_icons.py SOURCE.png OUTPUT_DIR
The master artwork is center-cropped to 62.5% so the circular mark stays readable at 16px.
"""
import os
import sys
from PIL import Image, ImageDraw

if len(sys.argv) != 3:
    raise SystemExit("usage: build_icons.py SOURCE.png OUTPUT_DIR")
source, outdir = sys.argv[1], sys.argv[2]
os.makedirs(outdir, exist_ok=True)
im = Image.open(source).convert("RGBA")
w, h = im.size
side = int(min(w, h) * 0.625)
left = (w - side) // 2
top = (h - side) // 2
cropped = im.crop((left, top, left + side, top + side))
master_size = 512
master = cropped.resize((master_size, master_size), Image.Resampling.LANCZOS)
mask = Image.new("L", (master_size, master_size), 0)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, master_size - 1, master_size - 1), radius=112, fill=255)
rounded = Image.new("RGBA", (master_size, master_size), (0, 0, 0, 0))
rounded.paste(master, (0, 0), mask)
png_path = os.path.join(outdir, "icon.png")
ico_path = os.path.join(outdir, "icon.ico")
rounded.save(png_path, format="PNG", optimize=True)
rounded.save(ico_path, format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("source", im.size, "crop", cropped.size, "master", rounded.size)
print("png", png_path, os.path.getsize(png_path), "ico", ico_path, os.path.getsize(ico_path))
