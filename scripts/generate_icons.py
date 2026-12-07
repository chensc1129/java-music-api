#!/usr/bin/env python3
"""
Generate PWA & Media Session PNG icons for Java Music API into demo/icons/.
Uses only Python standard library (zlib, struct, math).
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path


def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_rgba_png(width: int, height: int, pixels: bytearray) -> bytes:
    # Each scanline starts with filter type 0
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        start = y * stride
        raw.extend(pixels[start : start + stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    return (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", idat)
        + png_chunk(b"IEND", b"")
    )


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else (hi if v > hi else v)


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    t = clamp((x - edge0) / (edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def blend(dst: tuple[float, float, float], src: tuple[float, float, float], alpha: float) -> tuple[float, float, float]:
    a = clamp(alpha)
    return (
        dst[0] * (1.0 - a) + src[0] * a,
        dst[1] * (1.0 - a) + src[1] * a,
        dst[2] * (1.0 - a) + src[2] * a,
    )


def rounded_box_sdf(px: float, py: float, cx: float, cy: float, hw: float, hh: float, r: float) -> float:
    dx = abs(px - cx) - (hw - r)
    dy = abs(py - cy) - (hh - r)
    outside = math.hypot(max(dx, 0.0), max(dy, 0.0))
    inside = min(max(dx, dy), 0.0)
    return outside + inside - r


def render_icon(size: int, maskable: bool = False) -> bytes:
    pixels = bytearray(size * size * 4)
    aa = 1.5 / size  # Normalized anti-aliasing width

    # Scale inner piano motif to 72% safe zone for maskable icon
    scale = 0.72 if maskable else 1.0

    # Background colors (#0b101b -> #1b2b52)
    c_bg_top = (11.0, 16.0, 27.0)
    c_bg_bot = (27.0, 43.0, 82.0)
    c_accent_blue = (91.0, 140.0, 255.0)
    c_accent_teal = (56.0, 217.0, 169.0)

    # White keys: 5 keys centered inside motif
    # Motif bounding box in normalized [-1, 1] coords (before scale):
    # Width: [-0.58, 0.58], Height: [-0.46, 0.50]
    key_count = 5
    kb_w = 1.12 * scale
    kb_h = 0.86 * scale
    kb_cx = 0.0
    kb_cy = 0.04 * scale
    key_gap = 0.025 * scale
    single_w = (kb_w - key_gap * (key_count - 1)) / key_count
    key_hw = single_w * 0.5
    key_hh = kb_h * 0.5
    key_r = 0.045 * scale

    # Black keys sit between keys (0-1, 1-2, 3-4) like C-D-E / F-G or standard 2+1 group
    black_slots = [0.5, 1.5, 3.5]
    bk_hw = single_w * 0.34
    bk_hh = kb_h * 0.31
    bk_cy = kb_cy - (kb_h * 0.5) + bk_hh - 0.005 * scale
    bk_r = 0.03 * scale

    # Outer glow ring radius in normalized coords
    ring_r = 0.80 * scale
    ring_thick = 0.042 * scale

    for py in range(size):
        ny = (py + 0.5) / size * 2.0 - 1.0  # [-1, 1]
        grad_t = clamp((py + 0.5) / size)
        base_r = lerp(c_bg_top[0], c_bg_bot[0], grad_t)
        base_g = lerp(c_bg_top[1], c_bg_bot[1], grad_t)
        base_b = lerp(c_bg_top[2], c_bg_bot[2], grad_t)

        row_off = py * size * 4
        for px in range(size):
            nx = (px + 0.5) / size * 2.0 - 1.0  # [-1, 1]

            # Radial subtle spotlight
            dist_center = math.hypot(nx, ny)
            spot = math.exp(-dist_center * dist_center * 2.2)
            col = (
                base_r + 12.0 * spot,
                base_g + 22.0 * spot,
                base_b + 42.0 * spot,
            )

            # For non-maskable icons, round outer icon corners nicely while keeping opaque or soft edge?
            # Actually standard PWA / Apple touch icons expect full-bleed opaque squares (iOS rejects transparency in apple-touch-icon).
            # Let's keep full-bleed opaque gradient background and draw a glowing rounded badge / ring inside!

            # Glowing rounded-rect frame (halo + crisp ring)
            frame_sdf = rounded_box_sdf(nx, ny, 0.0, 0.0, ring_r, ring_r, 0.24 * scale)
            ring_grad = clamp((nx + ny + 1.6) / 3.2)
            ring_col = (
                lerp(c_accent_blue[0], c_accent_teal[0], ring_grad),
                lerp(c_accent_blue[1], c_accent_teal[1], ring_grad),
                lerp(c_accent_blue[2], c_accent_teal[2], ring_grad),
            )

            # Soft outer glow around the frame
            glow = math.exp(-(frame_sdf * frame_sdf) / (0.004 * scale * scale)) * 0.35
            col = blend(col, ring_col, glow)

            # Crisp ring stroke
            ring_dist = abs(frame_sdf) - ring_thick * 0.5
            ring_alpha = 1.0 - smoothstep(-aa, aa, ring_dist)
            if ring_alpha > 0.0:
                col = blend(col, ring_col, ring_alpha * 0.92)

            # Subtle piano deck backing
            deck_sdf = rounded_box_sdf(nx, ny, kb_cx, kb_cy, kb_w * 0.54, kb_h * 0.56, 0.08 * scale)
            deck_alpha = 1.0 - smoothstep(-aa, aa, deck_sdf)
            if deck_alpha > 0.0:
                col = blend(col, (12.0, 18.0, 34.0), deck_alpha * 0.85)

            # White piano keys
            for k in range(key_count):
                kx = kb_cx - kb_w * 0.5 + key_hw + k * (single_w + key_gap)
                ksdf = rounded_box_sdf(nx, ny, kx, kb_cy, key_hw, key_hh, key_r)
                ka = 1.0 - smoothstep(-aa, aa, ksdf)
                if ka > 0.0:
                    # Slight vertical shading on white keys
                    ky_t = clamp((ny - (kb_cy - key_hh)) / kb_h)
                    key_col = (
                        lerp(245.0, 214.0, ky_t),
                        lerp(248.0, 226.0, ky_t),
                        lerp(255.0, 248.0, ky_t),
                    )
                    # Highlight middle key slightly with soft accent reflection at bottom
                    if k == 2:
                        key_col = blend(key_col, c_accent_teal, ky_t * 0.16)
                    col = blend(col, key_col, ka)

            # Black piano keys
            for slot in black_slots:
                bx = kb_cx - kb_w * 0.5 + key_hw + slot * (single_w + key_gap)
                # Subtle shadow below black key
                sh_sdf = rounded_box_sdf(nx, ny, bx, bk_cy + 0.025 * scale, bk_hw * 1.06, bk_hh * 1.03, bk_r)
                sh_a = (1.0 - smoothstep(-aa * 2.0, aa * 2.0, sh_sdf)) * 0.32
                if sh_a > 0.0:
                    col = blend(col, (8.0, 12.0, 22.0), sh_a)

                bsdf = rounded_box_sdf(nx, ny, bx, bk_cy, bk_hw, bk_hh, bk_r)
                ba = 1.0 - smoothstep(-aa, aa, bsdf)
                if ba > 0.0:
                    by_t = clamp((ny - (bk_cy - bk_hh)) / (bk_hh * 2.0))
                    bcol = (
                        lerp(36.0, 15.0, by_t),
                        lerp(46.0, 21.0, by_t),
                        lerp(74.0, 38.0, by_t),
                    )
                    col = blend(col, bcol, ba)

            idx = row_off + px * 4
            pixels[idx] = int(clamp(col[0], 0.0, 255.0))
            pixels[idx + 1] = int(clamp(col[1], 0.0, 255.0))
            pixels[idx + 2] = int(clamp(col[2], 0.0, 255.0))
            pixels[idx + 3] = 255

    return encode_rgba_png(size, size, pixels)


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    icons_dir = repo_root / "demo" / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)

    targets = [
        ("icon-180.png", 180, False),
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
    ]
    for name, size, maskable in targets:
        data = render_icon(size, maskable=maskable)
        out_path = icons_dir / name
        out_path.write_bytes(data)
        print(f"Generated {out_path} ({size}x{size}, maskable={maskable}, {len(data)} bytes)")


if __name__ == "__main__":
    main()
