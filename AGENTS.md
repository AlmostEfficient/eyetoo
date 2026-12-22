# Working in Eyetoo

Eyetoo owns reusable image tools for agents: image understanding as well as background removal and upscaling. Use Bun for the review scripts; never npm. Preserve unrelated work in this repository.

Use Endgame by default for processing, scans, sheets and comparisons. Use `--local` only when the user chooses Mac processing. Never silently retry on the Mac.
For cutouts and upscaling read [the Eyetoo skill](skills/eyetoo/SKILL.md). For worker changes follow [deployment and verification](README.md#maintenance).

## Image understanding and large image collections

Read [scripts/image-review/README.md](scripts/image-review/README.md) before screening, identifying, grouping, comparing or organising images, screenshots or Apple Photos collections. These commands work independently of any moodboard or selling project:

- `bin/eyetoo-review inventory` inventories an arbitrary image file or folder.
- `bin/eyetoo-review photos` reads the Screenshots inventory from a supplied Photos library, read-only.
- `bin/eyetoo-review scan` runs image classification, text recognition and visual feature extraction on Endgame by default. Feature prints are numerical image descriptions used to compare appearance.
- `bin/eyetoo-review filter` suggests candidates using classification labels and recognised text.
- `bin/eyetoo-review sheets` makes numbered contact sheets for visual review, including HEIC inputs.
- `bin/eyetoo-review compare` finds similar pairs in a reviewed subset.
- `bun scripts/image-review/spread.ts` plans, imports, verifies and arranges reviewed selections through Spread MCP, and recovers manifests from previous imports.

Review uses Bun and SSH to Endgame. Mac mode requires Apple’s Swift command-line tools. Compiled helpers live in ignored `tools/image-review/`.

## Review and privacy rules

- Keep source photos and Photos databases read-only. Output must be outside the source Photos library.
- Store durable manifests, checkpoints, feature prints, selections and receipts in an explicit run folder outside this repository, normally `~/eyetoo-output/review/<run-name>/`. These are useful records, not disposable scratch. Keep personal images, text recognition results and library inventories out of Git.
- Temporary task files go in one `/tmp/codex-<task>/` folder and are removed after completion. Preserve reusable scripts here and durable run records in the selected output folder.
- Automated labels and text filtering suggest candidates; they do not establish complete coverage or make final selections. Review contact sheets, inspect ambiguous originals, and audit lower-confidence/remainder images where recall matters. Record automatic versus visual review coverage accurately.
- Review actual rooms/spaces and source series together. A creator may show multiple homes, products or compilations. Similarity is a review aid, not proof of duplicate content or common room identity; never drop images automatically on that basis.
- Keep layouts broad and spatial, with related shots adjacent. Avoid long vertical strips, repetitive near-identical shots, source-code headings and duplicate image labels. Preserve provenance in notes.
- Spread imports require an explicit reviewed selection manifest. Stable asset ids prevent repeat imports, including the `Photos screenshot asset:` ids written by the October 2026 session. Never reimport an uncertain write without reconciling saved cards first.
- Preserve existing cards, user edits, saved choices and unrelated boards. Use Spread's MCP capabilities for placement; do not edit a running app's saved board JSON. An older installed Spread may lack `move_cards`; report that capability limitation rather than silently bypassing the app.

The October 2026 screenshot scripts were reconstructed from the completed workflow after its temporary folder was deleted. The classification/OCR/sheet/comparison automation is reusable; the original manual judgements and home identities were not an automatic classifier. Existing imported selections can be recovered through `spread.ts recover`.
