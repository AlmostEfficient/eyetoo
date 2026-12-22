# Eyetoo agent entry point

Use Endgame by default. Use the Mac for image processing only when the user explicitly chooses it. If Endgame fails, preserve completed outputs and report the failure. Never silently switch machines.

| Task | Read first | Command |
|---|---|---|
| Cutouts, upscaling, combined jobs | [Eyetoo skill](skills/eyetoo/SKILL.md) | `bin/eyetoo` |
| Image collections, screenshots, Photos, recognition, comparison, contact sheets | [Review rules](AGENTS.md) and [review workflow](scripts/image-review/README.md) | `bin/eyetoo-review` |
| Reviewed Spread imports and recovery | [Review workflow](scripts/image-review/README.md#reviewed-selections-and-spread) | `bun scripts/image-review/spread.ts` |

## Execution

Run from this checkout. Use absolute input and output paths because `bin/eyetoo` changes directories. The Mac runs the interface and manages files, inventories, filtering and Spread. Endgame processes images received over SSH in memory. Results return to the Mac. The UI retains local input history.

- Check Endgame with `bin/eyetoo doctor`. Expect the NVIDIA GeForce RTX 4060. Verify actual outputs separately.
- For explicit Mac processing append `--local` to each processing command, including review scan, sheets and compare. Use `bin/eyetoo doctor --local` for Mac diagnostics.
- Launch the interface only when requested. `bin/eyetoo ui --no-open` serves on localhost without opening a browser. The device selector resets to Endgame on reload. Choose Mac before submitting any Mac-only input.

## Maintenance

The Mac client uses uv with Python 3.11+ for editing and Bun for review. Mac-only Apple Vision operations require Swift command-line tools. `bin/eyetoo install-realesrgan` installs the Mac upscaler only.

Before working on Endgame, read `~/Projects/terminal/notes/endgame.md`. The SSH alias `endgame` targets Ubuntu. Deployment requires rsync, uv, Python 3.12, curl and NVIDIA GPU support.

Run `bin/deploy-endgame` for initial provisioning or after changes to `worker/process.py` or `worker/requirements.txt`. It syncs those files into `~/worker/projects/eyetoo`, installs pinned dependencies and Real-ESRGAN weights, and checks the GPU. Other weights download on demand. Each job starts its own worker over SSH. No persistent service is required.

After routing changes run the offline tests and verify the affected command with synthetic inputs on the intended device.

```sh
uv run python -m unittest discover -s tests
bun test scripts/image-review/review.test.ts
```
