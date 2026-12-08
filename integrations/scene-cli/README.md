# Scarlet Scene for Linux

A local command for animating props over footage. Any process with shell access can edit a versioned JSON recipe, inspect a frame and render the result. The standalone command and Scarlet's MCP graphic tool share the scene schema and drawing code. The command runs on the CPU without a display, account or running Scarlet server.

## Install from this branch

Use Node.js 22.18 or newer and npm. Install FFmpeg and ffprobe with the H.264, AAC and ProRes encoders. Camera tracking also uses Python 3 and NumPy. From the root of this checkout:

```sh
npm pack ./integrations/scene-cli
npm install --global --prefix "$HOME/.local" ./scarlet-scene-0.1.0.tgz
export PATH="$HOME/.local/bin:$PATH"
scarlet-scene doctor
```

Alternatively install the tarball with `npm install --save-exact ./scarlet-scene-0.1.0.tgz` in an editing project's directory and invoke `./node_modules/.bin/scarlet-scene`. Keep that tarball or its immutable source revision with the project and commit the lockfile. The native Canvas dependency is selected for the installation host. Set `FFMPEG_PATH`, `FFPROBE_PATH` or `PYTHON` to choose specific executables.

## Use it from an editor or an agent

```sh
scarlet-scene init match-day
scarlet-scene schema > match-day/recipe-schema.json
scarlet-scene validate match-day/scene.json
scarlet-scene frame match-day/scene.json --at 0.9 --out match-day/peak.png
scarlet-scene render match-day/scene.json --out match-day/overlay.mov
scarlet-scene render match-day/scene.json --footage take.mp4 --start 3 --out match-day/shot.mp4
```

The example creates its own ball image and an AGENTS.md handoff. Edit the keyframes or replace the image. Save the source selection in the recipe with `"footage": {"path": "take.mp4", "start": 3}` to reproduce the composite with just `--out shot.mp4`. Relative asset and saved footage paths start beside the recipe. A command-line footage path starts in the current directory. It overrides the saved selection and starts at zero unless given `--start`.

A PNG preview samples the output frame containing the requested time. With footage it includes the plate. MOV output carries a transparent ProRes 4444 layer. MP4 output fits the primary video inside the canvas and carries the first audio stream when present, encoded as AAC. A short shot fails the render. Outputs appear at their final path only after completion, and existing outputs are protected.

The `scene` object uses the same props, keys, holdouts, shadows, shutter and camera tracks as `graphic_render`. Standalone props use local `picture.path` assets. Use transparent PNG for a cutout. To hand a scene back to Scarlet, provide its `scene`, `width`, `height`, `fps` and `duration` to `graphic_render` with the pictures available in the task folder, or import the rendered overlay.

`scarlet-scene track take.mp4 --start 3 --duration 2 --point .3 .55 --second-point .7 .48` prints a JSON object with a `track` array. Save that array as `scene.track`. The points identify landmarks in the first frame of the selected source interval. Inspect positions at crossings and cuts. Use matching source and canvas aspect ratios when transferring measured coordinates, or convert them into the padded canvas coordinates first.

Commands write a JSON result to stdout on success and exit nonzero on failure. The schema lists field types and ranges. Validation also checks key ordering, mask vertex counts, sprite sheets and source images. The CLI accepts recipe version 1. Use `--version` to record the tool version used for an export.
