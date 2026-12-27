---
name: image-understanding
description: Inspect, describe, OCR, compare, and analyze local image files or image URLs via a configurable multimodal vision model. Supports specialized modes (general, ui, ocr, diff, chart), multi-image comparison, context injection, and two-pass crop zoom-in inspection for fine details. Use when external vision is needed for PNG, JPEG, GIF, WebP, or BMP images; when built-in image reading is unavailable or insufficient; or when the user asks to inspect UI screenshots, OCR documents/code/logs, compare before/after images, or analyze charts and visual details.
---

# Image Understanding

## Workflow

1. **Identify image source(s)**: One or more local image paths or HTTP(S) URLs.
2. **Choose the right `--mode`** to match the user's goal:
   - `general` (default): Adaptive structured overview + detail extraction.
   - `ui`: Software/web screenshots — decomposes layout hierarchy, navigation, foreground modals/overlays, control states (on/off, selected, disabled), subtitles, version numbers, and visual defects.
   - `ocr`: Verbatim text, tables, code, and terminal logs with high fidelity.
   - `diff`: Multi-image comparison (e.g., before/after UI changes or visual regression).
   - `chart`: Graphs, metrics charts, flowcharts, and architecture diagrams.
3. **Pass task context with `--context`** whenever relevant (e.g., app name, repository context, bug being investigated) so domain terms and identifiers are recognized accurately.
4. **Invoke the script by its absolute Skill path**:

```bash
# Single local image (UI screenshot)
node "<skill-directory>/scripts/vision.js" --mode ui "<image-path>" "<question>"

# With task context & verbose diagnostics
node "<skill-directory>/scripts/vision.js" --mode ui --context "<project or bug context>" -v "<image-path>" "<question>"

# High-fidelity OCR
node "<skill-directory>/scripts/vision.js" --mode ocr "<image-path>" "<question>"

# Multi-image comparison
node "<skill-directory>/scripts/vision.js" --mode diff "<before.png>" "<after.png>" "<question>"

# Network image
node "<skill-directory>/scripts/vision.js" --url "<image-url>" "<question>"
```

5. **Two-pass zoom-in for fine details (Overview → Crop)**:
   - If the first pass flags `[模糊]`, `[?]`, tiny fonts, dense tables, error stacks, or critical UI regions, run a **second pass** with `--crop x,y,w,h` (supports pixel coordinates or `0~1` fractions / `%` percentages, e.g., `--crop 0.18,0.08,0.55,0.35`):

```bash
node "<skill-directory>/scripts/vision.js" --mode ocr --crop 0.18,0.08,0.55,0.35 "<image-path>" "逐字核对裁切区域中的全部文字和数字"
```

6. **Verify and synthesize**:
   - Treat model output as structured visual evidence, not absolute certainty.
   - Cross-check extracted identifiers, versions, or numbers against codebase files or arithmetic sums when applicable, and clearly qualify any uncertain or occluded details.
7. **Security rules**:
   - Never print, commit, or embed an API key.
   - Do not create a `.env` file unless the user explicitly asks.
