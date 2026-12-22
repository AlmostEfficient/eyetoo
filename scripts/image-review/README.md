# Image review

Bun manages inventories, filters, review records and Spread on the Mac. Scan and sheets send the selected images over SSH to Endgame in memory. Compare sends numerical features and ids. Photos databases stay on the Mac. Running scan on a full Photos manifest transfers every available pending image in it.

Endgame uses ResNet-50 for classification and similarity, and EasyOCR for English text. Add `--local` after each of scan, sheets and compare to use the original Apple Vision workflow. Use the same machine for scan and compare. Labels, language coverage and distances differ. Endgame scans run sequentially on the GPU and `--jobs` controls Mac concurrency only.

Run from the Eyetoo checkout. `bin/eyetoo-review` also works by absolute path. Requirements include Bun and either the configured Endgame worker or macOS with Swift for local processing.

## Start a durable run

Keep each run's private records outside the Git repository. Reuse the same run folder to resume and process only new or changed images.

```sh
bin/eyetoo-review inventory ~/Pictures/References --out ~/eyetoo-output/review/references

# Alternatively, inventory Screenshots in your actual Photos library:
bin/eyetoo-review photos '/path/to/Photos Library.photoslibrary' --out ~/eyetoo-output/review/screenshots

bin/eyetoo-review scan --out ~/eyetoo-output/review/screenshots
# Re-run with --accurate for more careful text recognition (this changes the cache configuration).
```

`manifest.json` has stable image ids, absolute local paths and source metadata. The Photos adapter uses the macOS Photos SQLite schema observed in October 2026: ordinary screenshots plus detected screenshot images, excluding hidden/trashed assets and videos. It reports unavailable local originals and never downloads iCloud assets. A future Photos schema change may require updating this adapter.

`analysis.jsonl` checkpoints each image, including its top 25 classification labels, recognised text and image dimensions. Cache keys include source size/modification time, worker source version, device and recognition mode. Failed or unfinished images are retried. Visual feature prints are in `features-endgame-resnet50-v2/` or `features/` (Mac); their revision is recorded. Scan errors are reported separately from successful analyses.

## Screen and review

Filtering is optional and topic-specific. For example:

```sh
bin/eyetoo-review filter --out ~/eyetoo-output/review/screenshots \
  --labels 'furniture|lamp|chair|cabinet|curtain|housewares|vase|carpet' \
  --text 'interior|apartment|mid.?century|home.?decor|shelf' --min-score .06

bin/eyetoo-review sheets --out ~/eyetoo-output/review/screenshots \
  --manifest ~/eyetoo-output/review/screenshots/candidates.json
```

Inspect `sheets/sheet-*.png`; `sheets/index.json` maps tile numbers to stable ids. Use the stable id for selections, because a new inventory can change tile numbers. The native decoder supports HEIC and applies image orientation. GIFs are reviewed as a still, not a frame-by-frame animation.

Review ambiguous originals and generate a separate sheet set from `remainder.json` when missing relevant images matters. Broaden the filter or visually review all images when needed. Do not describe automatic screening as a visual review of every image. The original screenshot run used three broad screening passes and human/model review; a keyword filter alone does not recreate those judgements.

```sh
bin/eyetoo-review sheets --out ~/eyetoo-output/review/screenshots \
  --manifest ~/eyetoo-output/review/screenshots/remainder.json \
  --sheets ~/eyetoo-output/review/screenshots/remainder-sheets

bin/eyetoo-review compare --out ~/eyetoo-output/review/screenshots \
  --manifest ~/eyetoo-output/review/screenshots/candidates.json --threshold .5
```

`similar.json` contains candidate pairs and distances between image features; smaller distances mean more similar appearance. The example threshold is a review starting point, not a validated duplicate threshold. Compare a subset of at most 1,000 images. Do not mix feature-print revisions or use similarity alone to infer that rooms are identical.

## Reviewed selections and Spread

Write a selection array using stable ids from the manifest. Board/group names express the reviewed organisation, not an automatic room-identity claim:

```json
[
  {"id":"PHOTO-UUID", "board":"Room references", "group":"The timber apartment", "label":"Dining corner", "source":"https://www.instagram.com/example/"}
]
```

```sh
bun scripts/image-review/spread.ts plan \
  --manifest ~/eyetoo-output/review/screenshots/manifest.json \
  --selection ~/eyetoo-output/review/screenshots/selection.json

# Writes to Spread only when this command is explicitly run:
bun scripts/image-review/spread.ts import \
  --manifest ~/eyetoo-output/review/screenshots/manifest.json \
  --selection ~/eyetoo-output/review/screenshots/selection.json \
  --out ~/eyetoo-output/review/screenshots
```

Use the same arguments with `verify` to check the saved cards, or `arrange` to place reviewed groups across both canvas dimensions. Arrange moves only selected cards and places them beside existing unselected content. To integrate an existing home group, explicitly include its images in the reviewed manifest/selection; this adapter does not infer room ownership. Arrangement requires Spread's `move_cards` MCP tool. Older installations without it need a Spread update or manual arrangement; the adapter never writes board JSON directly. If arrangement is interrupted, rerun it to reconcile the selected positions.

Imports scan existing asset markers across boards and skip images already imported. If an id is already on a different board, the script stops rather than copying it again. Imports copy originals into Spread, keep provenance in notes, clear automatic image labels and save receipts. A partial/uncertain import must be reconciled against the saved cards; retries inspect the asset markers first.

`SPREAD_BIN` can override the installed Spread executable. To reconstruct the selection records from the earlier screenshot session or another Eyetoo import:

```sh
bun scripts/image-review/spread.ts recover --out ~/eyetoo-output/review/recovered
```

Recovery reads image copies already in Spread and their provenance notes. It cannot reconstruct deleted analysis caches, rejected images or the reasoning behind manual selections.

## Check the scripts

```sh
bun test scripts/image-review/review.test.ts
bin/eyetoo-review --help
bun scripts/image-review/spread.ts --help
```

In Mac mode the Swift helper compiles on first use into ignored `tools/image-review/`. Do not commit private run data or compiled binaries. Background removal and upscaling remain available through the existing `bin/eyetoo` commands.
