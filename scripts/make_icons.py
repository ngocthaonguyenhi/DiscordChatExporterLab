#!/usr/bin/env python3
"""Generate the extension icons (icons/icon{16,32,48,128}.png).

Pure standard library (no Pillow needed): the icon is rasterized with
4x4 supersampling and written as an RGBA PNG.

Design: rounded square with a teal -> sky diagonal gradient and a white
"download" arrow (the project's own palette, see src/ui/theme.css).
"""
import pathlib
import struct
import zlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "icons"
SIZES = (16, 32, 48, 128)
SUPERSAMPLE = 4

BG_FROM = (20, 184, 166)  # #14B8A6 (top-left)
BG_TO = (14, 165, 233)  # #0EA5E9 (bottom-right)
FG = (255, 255, 255)


def in_round_rect(x, y, x0, y0, x1, y1, r):
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_triangle(x, y, a, b, c):
    def sign(p, q, r):
        return (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1])

    p = (x, y)
    d1, d2, d3 = sign(p, a, b), sign(p, b, c), sign(p, c, a)
    has_neg = d1 < 0 or d2 < 0 or d3 < 0
    has_pos = d1 > 0 or d2 > 0 or d3 > 0
    return not (has_neg and has_pos)


def in_rect(x, y, x0, y0, x1, y1):
    return x0 <= x <= x1 and y0 <= y <= y1


def in_background(x, y):
    return in_round_rect(x, y, 0.0, 0.0, 1.0, 1.0, 0.22)


def in_glyph(x, y):
    shaft = in_rect(x, y, 0.42, 0.16, 0.58, 0.50)
    head = in_triangle(x, y, (0.22, 0.44), (0.78, 0.44), (0.50, 0.72))
    tray = in_rect(x, y, 0.22, 0.77, 0.78, 0.87)
    return shaft or head or tray


def render(size):
    rows = []
    n = SUPERSAMPLE
    total = n * n
    for py in range(size):
        row = bytearray([0])  # PNG filter type 0 (None)
        for px in range(size):
            bg_hits = fg_hits = 0
            for sy in range(n):
                for sx in range(n):
                    x = (px + (sx + 0.5) / n) / size
                    y = (py + (sy + 0.5) / n) / size
                    if in_background(x, y):
                        bg_hits += 1
                        if in_glyph(x, y):
                            fg_hits += 1
            alpha = bg_hits / total
            if bg_hits:
                t = fg_hits / bg_hits
                g = ((px + 0.5) / size + (py + 0.5) / size) / 2
                bg = [BG_FROM[i] * (1 - g) + BG_TO[i] * g for i in range(3)]
                color = [round(bg[i] * (1 - t) + FG[i] * t) for i in range(3)]
            else:
                color = [0, 0, 0]
            row += bytes(color + [round(alpha * 255)])
        rows.append(bytes(row))
    return b"".join(rows)


def png_chunk(kind, data):
    return (
        struct.pack(">I", len(data))
        + kind
        + data
        + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    )


def write_png(path, size, raw):
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    data = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", zlib.compress(raw, 9))
        + png_chunk(b"IEND", b"")
    )
    path.write_bytes(data)


def main():
    OUT_DIR.mkdir(exist_ok=True)
    for size in SIZES:
        path = OUT_DIR / f"icon{size}.png"
        write_png(path, size, render(size))
        print(f"wrote {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
