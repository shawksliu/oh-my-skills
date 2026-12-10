"""
Reusable Live2D RGBA sprite-sheet toolkit (run via `uv`).

Usage:
  uv run --no-project --isolated --with pillow --with numpy python rgba_sheet_toolkit.py inspect <image.png>
  uv run --no-project --isolated --with pillow --with numpy python rgba_sheet_toolkit.py map <sheet.png> <out_map.png> [--row-band 360] [--min-pixels 15]
  uv run --no-project --isolated --with pillow --with numpy python rgba_sheet_toolkit.py slice <sheet.png> <mapping.json> <out_parts_dir> [--pad 8] [--dilate 5]
  uv run --no-project --isolated --with pillow --with numpy python rgba_sheet_toolkit.py grid <part.png> <out_grid.png>
  uv run --no-project --isolated --with pillow --with numpy python rgba_sheet_toolkit.py bundle <parts_dir> <out_bundle.js> [--var-name LIVE2D_PARTS_BUNDLE]
  uv run --no-project --isolated --with pillow --with numpy python rgba_sheet_toolkit.py crop <screenshot.png> <out_crop.png> <x0> <y0> <x1> <y1>
"""
from __future__ import annotations

import argparse
import base64
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def make_checkerboard(w: int, h: int, cell: int = 16) -> Image.Image:
    yy, xx = np.indices((h, w))
    board = ((xx // cell) + (yy // cell)) % 2
    rgb = np.where(board[..., None] == 0, 232, 204).astype(np.uint8)
    rgb = np.repeat(rgb, 3, axis=2)
    return Image.fromarray(rgb, mode="RGB").convert("RGBA")


def detect_components(
    rgba: Image.Image,
    alpha_thresh: int = 12,
    min_pixels: int = 15,
    row_band: int = 360,
) -> list[dict]:
    """2x-downsampled fast 4-connected component detection for high-res RGBA sheets."""
    arr = np.asarray(rgba)
    small = arr[::2, ::2, 3] > alpha_thresh
    sh, sw = small.shape
    vis = np.zeros((sh, sw), dtype=bool)
    comps: list[dict] = []

    for y in range(sh):
        for x in range(sw):
            if small[y, x] and not vis[y, x]:
                stack = [(y, x)]
                vis[y, x] = True
                pts: list[tuple[int, int]] = []
                x0 = x1 = x
                y0 = y1 = y
                while stack:
                    cy, cx = stack.pop()
                    pts.append((cy, cx))
                    if cx < x0:
                        x0 = cx
                    if cx > x1:
                        x1 = cx
                    if cy < y0:
                        y0 = cy
                    if cy > y1:
                        y1 = cy
                    for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                        if 0 <= ny < sh and 0 <= nx < sw and small[ny, nx] and not vis[ny, nx]:
                            vis[ny, nx] = True
                            stack.append((ny, nx))
                if len(pts) >= min_pixels:
                    comps.append(
                        {
                            "bbox": [x0 * 2, y0 * 2, x1 * 2 + 2, y1 * 2 + 2],
                            "area_small": len(pts),
                            "pts": pts,
                        }
                    )

    comps.sort(key=lambda c: (int((c["bbox"][1] + c["bbox"][3]) / 2 // row_band), c["bbox"][0]))
    return comps


def cmd_inspect(args: argparse.Namespace) -> None:
    im = Image.open(args.image)
    print(f"File: {args.image}")
    print(f"Size: {im.size[0]}x{im.size[1]}, Mode: {im.mode}")
    if im.mode != "RGBA":
        print("WARNING: Image is NOT RGBA! Likely RGB JPG or opaque screenshot without native alpha.")
        return
    arr = np.asarray(im)
    a = arr[..., 3]
    transparent_ratio = float((a < 10).mean())
    semi_ratio = float(((a >= 10) & (a <= 245)).mean())
    opaque_ratio = float((a > 245).mean())
    print(
        f"Alpha stats: transparent(<10)={transparent_ratio:.1%}, "
        f"anti-aliased(10..245)={semi_ratio:.2%}, opaque(>245)={opaque_ratio:.1%}"
    )
    if transparent_ratio < 0.30:
        print("WARNING: Transparent pixel ratio < 30%. Verify it is not a fake checkerboard or solid backdrop!")
    else:
        print("OK: Verified true native 32-bit RGBA transparent asset.")


def cmd_map(args: argparse.Namespace) -> None:
    im = Image.open(args.sheet).convert("RGBA")
    comps = detect_components(
        im,
        alpha_thresh=args.alpha_thresh,
        min_pixels=args.min_pixels,
        row_band=args.row_band,
    )
    canvas = make_checkerboard(*im.size)
    canvas.alpha_composite(im)
    draw = ImageDraw.Draw(canvas)

    summary = []
    for idx, c in enumerate(comps):
        x0, y0, x1, y1 = c["bbox"]
        draw.rectangle([x0, y0, x1, y1], outline=(220, 38, 38, 255), width=3)
        draw.rectangle([x0, max(0, y0 - 24), x0 + 52, y0], fill=(220, 38, 38, 220))
        draw.text((x0 + 6, max(2, y0 - 20)), str(idx), fill=(255, 255, 255, 255))
        summary.append({"index": idx, "bbox": c["bbox"], "w": x1 - x0, "h": y1 - y0})

    out = Path(args.out_map)
    out.parent.mkdir(parents=True, exist_ok=True)
    canvas.convert("RGB").save(out)
    print(f"Detected {len(comps)} components -> saved annotated map to {out}")
    print(json.dumps(summary, indent=2))


def cmd_slice(args: argparse.Namespace) -> None:
    """
    mapping.json format:
      {
        "head_base": [0],
        "eye_highlight": [4, 5],
        ...
      }
    """
    im = Image.open(args.sheet).convert("RGBA")
    full_arr = np.asarray(im)
    h, w = full_arr.shape[:2]
    comps = detect_components(
        im,
        alpha_thresh=args.alpha_thresh,
        min_pixels=args.min_pixels,
        row_band=args.row_band,
    )
    mapping: dict[str, list[int]] = json.loads(Path(args.mapping).read_text(encoding="utf-8"))
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    pad = args.pad
    dilate = args.dilate
    for name, indices in mapping.items():
        x0 = min(comps[i]["bbox"][0] for i in indices)
        y0 = min(comps[i]["bbox"][1] for i in indices)
        x1 = max(comps[i]["bbox"][2] for i in indices)
        y1 = max(comps[i]["bbox"][3] for i in indices)

        bx0, by0 = max(0, x0 - pad), max(0, y0 - pad)
        bx1, by1 = min(w, x1 + pad), min(h, y1 + pad)
        bw, bh = bx1 - bx0, by1 - by0

        mask_small = np.zeros(((bh + 1) // 2 + 4, (bw + 1) // 2 + 4), dtype=np.uint8)
        for i in indices:
            for cy, cx in comps[i]["pts"]:
                ry = cy - (by0 // 2)
                rx = cx - (bx0 // 2)
                if 0 <= ry < mask_small.shape[0] and 0 <= rx < mask_small.shape[1]:
                    mask_small[ry, rx] = 255

        m_img = Image.fromarray(mask_small, mode="L").filter(ImageFilter.MaxFilter(dilate))
        m_full = m_img.resize(
            (mask_small.shape[1] * 2, mask_small.shape[0] * 2),
            Image.Resampling.NEAREST,
        )
        m_crop = np.asarray(m_full)[:bh, :bw] > 0

        sub = full_arr[by0:by1, bx0:bx1].copy()
        sub[~m_crop, 3] = 0

        ys, xs = np.where(sub[..., 3] > 6)
        if len(xs) > 0:
            tx0, ty0 = max(0, int(xs.min()) - pad), max(0, int(ys.min()) - pad)
            tx1, ty1 = min(sub.shape[1], int(xs.max()) + 1 + pad), min(sub.shape[0], int(ys.max()) + 1 + pad)
            sub = sub[ty0:ty1, tx0:tx1]

        out_path = out_dir / f"{name}.png"
        Image.fromarray(sub, mode="RGBA").save(out_path)
        print(f"Saved {out_path.name}: {sub.shape[1]}x{sub.shape[0]}")


def cmd_grid(args: argparse.Namespace) -> None:
    im = Image.open(args.part).convert("RGBA")
    w, h = im.size
    scale = max(1, int(min(900 / max(w, 1), 900 / max(h, 1))))
    gw, gh = w * scale, h * scale
    bg = make_checkerboard(gw, gh, cell=max(8, 12 * scale // 2))
    fg = im.resize((gw, gh), Image.Resampling.NEAREST if scale > 2 else Image.Resampling.LANCZOS)
    bg.alpha_composite(fg)
    draw = ImageDraw.Draw(bg)

    for step in range(1, 10):
        frac = step / 10.0
        gx = int(round(frac * gw))
        gy = int(round(frac * gh))
        col = (220, 38, 38, 220) if step == 5 else (37, 99, 235, 160)
        draw.line([(gx, 0), (gx, gh)], fill=col, width=2 if step == 5 else 1)
        draw.line([(0, gy), (gw, gy)], fill=col, width=2 if step == 5 else 1)
        draw.text((gx + 3, 4), f"u={frac:.1f}", fill=(185, 28, 28, 255))
        draw.text((4, gy + 3), f"v={frac:.1f}", fill=(185, 28, 28, 255))

    out = Path(args.out_grid)
    out.parent.mkdir(parents=True, exist_ok=True)
    bg.convert("RGB").save(out)
    print(f"Saved calibration grid ({w}x{h} -> {gw}x{gh}): {out}")


def cmd_bundle(args: argparse.Namespace) -> None:
    parts_dir = Path(args.parts_dir)
    bundle: dict[str, str] = {}
    for p in sorted(parts_dir.glob("*.png")):
        b64 = base64.b64encode(p.read_bytes()).decode("ascii")
        bundle[p.stem] = f"data:image/png;base64,{b64}"
    out = Path(args.out_bundle)
    out.parent.mkdir(parents=True, exist_ok=True)
    js = f"window.{args.var_name} = {json.dumps(bundle, separators=(',', ':'))};\n"
    out.write_text(js, encoding="utf-8")
    print(f"Bundled {len(bundle)} RGBA PNGs -> {out} ({out.stat().st_size / 1024:.1f} KB)")


def cmd_crop(args: argparse.Namespace) -> None:
    im = Image.open(args.screenshot)
    w, h = im.size
    box = (int(w * args.x0), int(h * args.y0), int(w * args.x1), int(h * args.y1))
    out = Path(args.out_crop)
    out.parent.mkdir(parents=True, exist_ok=True)
    im.crop(box).save(out)
    print(f"Cropped {box} from {w}x{h} -> {out}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Live2D RGBA Sprite-Sheet Toolkit")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_ins = sub.add_parser("inspect", help="Verify native 32-bit RGBA alpha channel")
    p_ins.add_argument("image")
    p_ins.set_defaults(func=cmd_inspect)

    p_map = sub.add_parser("map", help="Detect connected components and save numbered map")
    p_map.add_argument("sheet")
    p_map.add_argument("out_map")
    p_map.add_argument("--alpha-thresh", type=int, default=12)
    p_map.add_argument("--min-pixels", type=int, default=15)
    p_map.add_argument("--row-band", type=int, default=360)
    p_map.set_defaults(func=cmd_map)

    p_sl = sub.add_parser("slice", help="Losslessly slice parts using dilated component masks")
    p_sl.add_argument("sheet")
    p_sl.add_argument("mapping")
    p_sl.add_argument("out_dir")
    p_sl.add_argument("--alpha-thresh", type=int, default=12)
    p_sl.add_argument("--min-pixels", type=int, default=15)
    p_sl.add_argument("--row-band", type=int, default=360)
    p_sl.add_argument("--pad", type=int, default=8)
    p_sl.add_argument("--dilate", type=int, default=5)
    p_sl.set_defaults(func=cmd_slice)

    p_gr = sub.add_parser("grid", help="Generate 0.1-step u/v calibration grid for a part PNG")
    p_gr.add_argument("part")
    p_gr.add_argument("out_grid")
    p_gr.set_defaults(func=cmd_grid)

    p_bd = sub.add_parser("bundle", help="Pack PNG directory into zero-CORS Base64 JS bundle")
    p_bd.add_argument("parts_dir")
    p_bd.add_argument("out_bundle")
    p_bd.add_argument("--var-name", default="LIVE2D_PARTS_BUNDLE")
    p_bd.set_defaults(func=cmd_bundle)

    p_cr = sub.add_parser("crop", help="Crop fractional region from browser screenshot for visual QA")
    p_cr.add_argument("screenshot")
    p_cr.add_argument("out_crop")
    p_cr.add_argument("x0", type=float)
    p_cr.add_argument("y0", type=float)
    p_cr.add_argument("x1", type=float)
    p_cr.add_argument("y1", type=float)
    p_cr.set_defaults(func=cmd_crop)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
