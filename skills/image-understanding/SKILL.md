---
name: image-understanding
description: Inspect, describe, OCR, compare, and analyze local image files or image URLs via any OpenAI-compatible multimodal vision model. Supports adaptive general visual analysis (photos, physical scenes, designs, mixed images) as well as specialized modes (ui, ocr, diff, chart), multi-image comparison, context injection, and two-pass crop zoom-in inspection for fine details. Use for PNG, JPEG, GIF, WebP, or BMP images whenever external vision is needed, built-in image reading is unavailable or insufficient, or structured visual analysis is required.
---

# Image Understanding

Agent-agnostic multimodal image inspection skill powered by `scripts/vision.js` (Node.js, zero npm dependencies).

## Workflow

1. **Identify image source(s)**: One or more local image paths (`PNG`, `JPEG`, `GIF`, `WebP`, `BMP`) or HTTP(S) URLs.
2. **Choose the right `--mode`** to match the image and goal:
   - `general` (default): Adaptive, high-density analysis for **any** image type (photos, physical scenes, design mocks, or mixed content) — focuses only on actually visible elements without empty template filler.
   - `ui`: Software/web/mobile screenshots — layout hierarchy, navigation, overlays/modals, control states (on/off, selected, disabled, values), visible copy, and real visual/error defects.
   - `ocr`: Verbatim text, tables, code, and terminal logs with high fidelity.
   - `diff`: Multi-image comparison (before/after, visual regression, A/B comparison).
   - `chart`: Graphs, metrics charts, flowcharts, and architecture diagrams.
3. **Write a focused `<question>` and pass `--context` when helpful**:
   - Prefer passing a specific `<question>` aligned with the user's actual intent rather than omitting it; focused questions yield higher information density and lower hallucination.
   - Pass `--context "<domain / repo / bug background>"` whenever domain terms, product names, or technical identifiers matter.
4. **Invoke the script by its absolute Skill path**:

```bash
# General / photo / scene inspection (default mode)
node "<skill-directory>/scripts/vision.js" -v "<image-path>" "<focused question>"

# Software / web UI screenshot with task context
node "<skill-directory>/scripts/vision.js" --mode ui --context "<project or bug context>" -v "<image-path>" "<focused question>"

# High-fidelity OCR
node "<skill-directory>/scripts/vision.js" --mode ocr "<image-path>" "<focused question>"

# Multi-image comparison
node "<skill-directory>/scripts/vision.js" --mode diff "<before.png>" "<after.png>" "<focused question>"

# Chart / diagram analysis
node "<skill-directory>/scripts/vision.js" --mode chart "<diagram.png>" "<focused question>"

# Network image
node "<skill-directory>/scripts/vision.js" --url "<image-url>" "<focused question>"
```

5. **Two-pass zoom-in & large-image control (`Overview -> Crop`)**:
   - If the first pass flags `[模糊]`, `[被遮挡]`, `[?]`, or needs higher precision on fine details (tiny text, dense tables, stack traces, small UI states, crossing flowchart arrows, multi-column vertical text, or fine physical details), run a **second pass** with `--crop x,y,w,h` (pixels, `0~1` fractions, or `%` percentages; supported on both local files and `--url` images):
   - For ultra-tall or extreme-resolution screenshots (e.g., > 4000px long edge) where latency or prompt tokens matter, pass `--max-edge 2048` for the overview pass, then `--crop` at full native resolution for tiny regions.

```bash
node "<skill-directory>/scripts/vision.js" --mode ocr --crop 0.18,0.08,0.55,0.35 "<image-path>" "逐字核对裁切区域中的全部文字和数字"
```

6. **Verify and synthesize**:
   - Treat model output as structured visual evidence, not absolute certainty.
   - Cross-check extracted identifiers, versions, arithmetic sums, and left/right spatial claims when critical.
   - Preserve uncertainty qualifiers (`[模糊]`, `[被遮挡]`, `[推测]`) and avoid over-extrapolating low-resolution images.

## Configuration & Security

- **Required config**: `VISION_API_KEY`, `VISION_BASE_URL`, `VISION_MODEL` (see `.env.example` for optional tuning and fallback models).
- **Precedence**: `CLI flags > process environment variables > <skill-directory>/.env`.
- Placing credentials in `<skill-directory>/.env` works consistently across terminals and sandboxed agent CLIs that filter `*KEY*` / `*TOKEN*` shell variables by default.
- **Security rules**:
  - Never print, commit, or embed an API key.
  - Do not create or modify a `.env` file unless the user explicitly asks.
