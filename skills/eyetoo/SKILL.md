---
name: "eyetoo"
description: "Remove backgrounds, upscale images, review photos and screenshots, recognise text, classify images, compare similarity, make contact sheets and arrange reviewed selections in Spread. Endgame is primary and Mac processing is optional."
---

# eyetoo

Use Endgame by default. Inputs travel over SSH to the user’s worker and results return to the Mac. If unavailable, report the failure. Use `--local` on each command only when the user chooses Mac processing. The UI defaults to Endgame and has a Mac selector.

## Resolve the checkout and task

Use the current Eyetoo checkout or `~/Projects/eyetoo`. The installed skill may be a symlink. Its resolved project path is two directories above the skill folder. Verify the checkout contains `bin/eyetoo` and `bin/eyetoo-review`. Use absolute input and output paths because the editing wrapper changes directories.

For image understanding, screenshot or Photos review, grouping, comparison, contact sheets or Spread, read [AGENTS.md](../../AGENTS.md) and the [review workflow](../../scripts/image-review/README.md) before processing. Use `bin/eyetoo-review` from the checkout. Endgame text recognition is English. Keep the same device for scan and compare. Preserve originals and keep private records outside Git.

## Editing commands

Run the matching device check and only the requested operation. Set `input` to the absolute image or folder path and `out` to the intended output directory. Append `--local` to both the check and the operation for an explicit Mac job.

```sh
bin/eyetoo doctor
bin/eyetoo bg-remove "$input" -o "$out"
bin/eyetoo upscale "$input" -s 4 -o "$out"
bin/eyetoo pipeline "$input" -s 4 -o "$out"
```

Use `pipeline` when the user wants both background removal and upscaling. Use `bg-remove` or `upscale` for single-step work.

## Background Removal

Default model is `bria-rmbg` (RMBG-2.0): best edges in testing, ~1GB download on first use. Use it unless the user wants speed over quality.

Use `--fast` for quick previews or big batches where edges don't matter: BiRefNet Lite on Endgame or Apple Vision on Mac.

If `bria-rmbg` gets an image wrong, retry with `--model birefnet-general` (also the pick for commercial work, since RMBG-2.0 weights are non-commercial).

## Upscale Engines

Prefer `--engine auto` unless the user asks for a specific engine. Auto uses Real-ESRGAN x4plus on Endgame. Only Mac auto mode falls back to Pillow/Lanczos.

Use `--engine realesrgan` when the user specifically needs AI super-resolution and you want failures to be explicit. Use `--engine pillow` only for deterministic resizing when AI upscale quality is not required.

## Inputs and Outputs

Editing supports PNG, JPG, JPEG, WebP, TIF, TIFF and BMP. Inputs can be a single image or a folder. Folder inputs are processed recursively for supported image extensions, and nested folders are preserved under the output directory.

Default output is `~/eyetoo-output`. Check for existing files before writing. For a 4× job expect `name-x4.png` for Real-ESRGAN or `name-x4-lanczos.png` for Pillow. Cutouts use `name-bgremoved.png`. Combined jobs include both suffixes.

## Validation

Expect Endgame and the RTX 4060 from the default check. Check the exit status, verify the returned files and dimensions with `file`, and report paths and any failures. Inspect cutout edges visually when quality matters. For setup or worker changes see [maintenance](../../README.md#maintenance).
