"""Makes the demo's animated GIFs (the GIF picker offers these): python3 demo/make-gifs.py [font.ttf]

Needs Pillow. Any bold font works; the default is Noto Sans Black (SIL Open Font License).
"""
import math
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).parent / "media"
FONT = sys.argv[1] if len(sys.argv) > 1 else "/usr/share/fonts/noto/NotoSans-Black.ttf"
W, H, FRAMES = 320, 200, 16
random.seed(4)


def font(size):
    return ImageFont.truetype(FONT, size)


def centered(d, text, size, fill, dx=0, dy=0, outline=(20, 20, 30)):
    f = font(size)
    box = d.textbbox((0, 0), text, font=f)
    x = (W - (box[2] - box[0])) / 2 - box[0] + dx
    y = (H - (box[3] - box[1])) / 2 - box[1] + dy
    d.text((x, y), text, font=f, fill=fill, stroke_width=max(2, size // 18), stroke_fill=outline)


def hsv(h, s=0.65, v=0.95):
    i = int(h * 6) % 6
    f = h * 6 - int(h * 6)
    p, q, t = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
    r, g, b = [(v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q)][i]
    return int(r * 255), int(g * 255), int(b * 255)


def save(name, frames, ms=70):
    frames[0].save(OUT / f"gif-{name}.gif", save_all=True, append_images=frames[1:], duration=ms, loop=0, optimize=True)


def gg():
    out = []
    for i in range(FRAMES):
        t = i / FRAMES
        im = Image.new("RGB", (W, H), hsv(t, 0.5, 0.45))
        d = ImageDraw.Draw(im)
        centered(d, "GG", int(96 + 18 * math.sin(t * 2 * math.pi)), (255, 255, 255))
        out.append(im)
    save("gg", out)


def lol():
    out = []
    for i in range(FRAMES):
        t = i / FRAMES
        im = Image.new("RGB", (W, H), (255, 214, 92))
        d = ImageDraw.Draw(im)
        bounce = -abs(math.sin(t * 2 * math.pi)) * 34
        centered(d, "LOL", 88, (255, 255, 255), dy=bounce + 14, dx=6 * math.sin(t * 4 * math.pi))
        out.append(im)
    save("lol", out)


def hype():
    bits = [(random.uniform(0, W), random.uniform(-H, H), random.choice([(255, 90, 120), (90, 200, 255), (255, 220, 80), (130, 240, 140)]), random.uniform(0, 6)) for _ in range(46)]
    out = []
    for i in range(FRAMES):
        im = Image.new("RGB", (W, H), (60, 40, 110))
        d = ImageDraw.Draw(im)
        for x, y, c, ph in bits:
            yy = (y + i * (H * 2 / FRAMES)) % (H * 2) - H / 2
            xx = x + 8 * math.sin(ph + i / 3)
            d.rectangle([xx, yy, xx + 7, yy + 4], fill=c)
        centered(d, "HYPE", 80, (255, 255, 255), dy=2 * math.sin(i))
        out.append(im)
    save("hype", out, 60)


def nice():
    out = []
    stars = [(random.uniform(20, W - 20), random.uniform(15, H - 15), random.uniform(0, 1)) for _ in range(14)]
    for i in range(FRAMES):
        t = i / FRAMES
        im = Image.new("RGB", (W, H), (40, 150, 110))
        d = ImageDraw.Draw(im)
        for x, y, ph in stars:
            s = 2 + 5 * max(0, math.sin((t + ph) * 2 * math.pi))
            d.polygon([(x, y - s * 2), (x + s / 2, y - s / 2), (x + s * 2, y), (x + s / 2, y + s / 2), (x, y + s * 2), (x - s / 2, y + s / 2), (x - s * 2, y), (x - s / 2, y - s / 2)], fill=(255, 245, 190))
        centered(d, "NICE", 84, (255, 255, 255))
        out.append(im)
    save("nice", out)


def brb():
    out = []
    for i in range(FRAMES):
        t = i / FRAMES
        im = Image.new("RGB", (W, H), (35, 38, 52))
        d = ImageDraw.Draw(im)
        a = t * 360
        d.arc([W / 2 - 70, H / 2 - 70, W / 2 + 70, H / 2 + 70], a, a + 250, fill=(189, 182, 243), width=9)
        centered(d, "BRB", 58, (255, 255, 255))
        out.append(im)
    save("brb", out, 50)


def omg():
    out = []
    for i in range(FRAMES):
        im = Image.new("RGB", (W, H), (230, 80, 90) if i % 4 < 2 else (240, 110, 80))
        d = ImageDraw.Draw(im)
        centered(d, "OMG", 92, (255, 255, 255), dx=random.uniform(-7, 7), dy=random.uniform(-6, 6))
        out.append(im)
    save("omg", out, 60)


for make in (gg, lol, hype, nice, brb, omg):
    make()
print("GIFs written to", OUT)
