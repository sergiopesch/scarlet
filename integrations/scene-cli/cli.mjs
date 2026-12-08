#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { link, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod/v3";
import { zodToJsonSchema } from "zod-to-json-schema";
import { FileSceneInsert } from "./dist/schema.mjs";
import { createScenePainter } from "./dist/painter.mjs";

const Recipe = z
  .object({
    schemaVersion: z.literal(1),
    width: z.number().int().min(2).max(8192),
    height: z.number().int().min(2).max(8192),
    fps: z.number().finite().positive().max(120),
    duration: z.number().finite().positive().max(600),
    footage: z
      .object({ path: z.string().trim().min(1), start: z.number().finite().nonnegative().default(0) })
      .strict()
      .optional(),
    scene: FileSceneInsert,
  })
  .strict();
const help = `scarlet-scene <command>
  doctor                                  Report installed render and tracking dependencies
  schema                                  Print the versioned recipe's JSON Schema
  init DIR                                Create a runnable example with its own picture
  validate RECIPE                         Check the recipe and decode its pictures
  frame RECIPE --at SECONDS --out PNG      Inspect a frame (with the recipe footage, when supplied)
  render RECIPE --out MOV                 Render a transparent ProRes 4444 overlay
  render RECIPE --out MP4                 Composite onto recipe footage, or supply --footage VIDEO [--start SECONDS]
  track VIDEO --point X Y --duration SEC  Measure camera landmarks; see track --help
  --version                               Print the installed version
Results are JSON on stdout; failures exit nonzero. Paths in a recipe resolve beside that recipe.`;

function print(value) {
  writeFileSync(1, JSON.stringify(value) + "\n");
}
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const ffprobe = process.env.FFPROBE_PATH || "ffprobe";
const python = process.env.PYTHON || "python3";

function run(program, args, timeout = 15000) {
  const r = spawnSync(program, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout,
    maxBuffer: 2 ** 20,
  });
  if (r.error || r.status !== 0) throw new Error(r.error?.message || program + " exited " + r.status);
  return r.stdout.trim();
}
async function doctor() {
  const checks = {};
  for (const [name, bin, args] of [
    ["ffmpeg", ffmpeg, ["-version"]],
    ["ffprobe", ffprobe, ["-version"]],
    ["tracker", python, ["-c", "import numpy; print(numpy.__version__)"]],
  ]) {
    try {
      checks[name] = { ok: true, version: run(bin, args).split("\n")[0] };
    } catch (e) {
      checks[name] = { ok: false, error: e.message };
    }
  }
  try {
    const { createCanvas } = await import("@napi-rs/canvas");
    createCanvas(2, 2);
    checks.canvas = { ok: true };
  } catch (e) {
    checks.canvas = { ok: false, error: e.message };
  }
  try {
    const encoders = run(ffmpeg, ["-hide_banner", "-encoders"]);
    const missing = ["libx264", "prores_ks", "aac"].filter(
      (name) => !encoders.split("\n").some((line) => line.trim().split(/\s+/)[1] === name),
    );
    checks.encoders = { ok: !missing.length, missing };
  } catch (e) {
    checks.encoders = { ok: false, error: e.message };
  }
  const canRender = checks.encoders.ok && checks.ffmpeg.ok && checks.ffprobe.ok && checks.canvas.ok;
  print({ canRender, canTrack: checks.ffmpeg.ok && checks.tracker.ok, checks });
  if (!canRender) process.exitCode = 1;
}

async function initialise(dir) {
  const { createCanvas } = await import("@napi-rs/canvas");
  const picture = createCanvas(128, 128),
    c = picture.getContext("2d");
  c.beginPath();
  c.arc(64, 64, 58, 0, 2 * Math.PI);
  const light = c.createRadialGradient(42, 38, 2, 66, 66, 62);
  light.addColorStop(0, "#fff7df");
  light.addColorStop(1, "#8c9b9a");
  c.fillStyle = light;
  c.fill();
  c.clip();
  for (const [x, y, r] of [
    [60, 62, 20],
    [10, 39, 14],
    [100, 18, 16],
    [110, 92, 18],
    [35, 113, 17],
  ]) {
    c.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = ((2 * i) / 5 - 0.5) * Math.PI;
      const px = x + r * Math.cos(a),
        py = y + r * Math.sin(a);
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.closePath();
    c.fillStyle = "#26373a";
    c.fill();
  }
  const recipe = {
    schemaVersion: 1,
    width: 640,
    height: 360,
    fps: 30,
    duration: 2,
    scene: {
      shutterSeconds: 1 / 60,
      props: [
        {
          picture: { path: "ball.png" },
          width: 0.14,
          keys: [
            { t: 0, x: 0.12, y: 0.65 },
            { t: 0.9, x: 0.5, y: 0.24, angle: 150 },
            { t: 2, x: 0.9, y: 0.72, angle: 340 },
          ],
        },
      ],
    },
  };
  await mkdir(dir);
  await writeFile(join(dir, "ball.png"), picture.toBuffer("image/png"), { flag: "wx" });
  const path = join(dir, "scene.json");
  await writeFile(path, JSON.stringify(recipe, null, 2) + "\n", { flag: "wx" });
  await writeFile(
    join(dir, "AGENTS.md"),
    `# Editing this scene

Edit scene.json and its local assets. Run scarlet-scene schema for the contract and scarlet-scene validate scene.json after changes. Save the source clip or a reproducible reference to it with the project. To remember a shot, set footage.path relative to scene.json and footage.start in source seconds.

Use scarlet-scene frame scene.json --at 0.9 --out check.png to inspect a crossing. Use new output names for revisions. Render a transparent .mov for another editor or a composited .mp4 with the shot's sound. Keep the recipe, assets and camera keys together so the next editor can reproduce the shot.
`,
    { flag: "wx" },
  );
  print({ recipe: path });
}

async function loadRecipe(path) {
  const recipe = Recipe.parse(JSON.parse(await readFile(path, "utf8")));
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const images = [];
  const byPath = new Map();
  for (const prop of recipe.scene.props) {
    const file = resolve(dirname(path), prop.picture.path);
    if (!byPath.has(file)) {
      try {
        byPath.set(file, await loadImage(await readFile(file)));
      } catch (e) {
        throw new Error("Could not decode " + file + ": " + e.message);
      }
    }
    const image = byPath.get(file);
    if (prop.sheet && (image.width % prop.sheet.columns || image.height % prop.sheet.rows))
      throw new Error("Sprite cells must divide the picture evenly: " + file);
    images.push(image);
  }
  const canvas = createCanvas(recipe.width, recipe.height);
  const paint = createScenePainter(
    recipe.scene,
    images,
    canvas,
    createCanvas(recipe.width, recipe.height),
  );
  return { recipe, canvas, frame: (t) => paint(t, recipe.width, recipe.height) };
}

function seconds(value, label) {
  if (!value?.trim() || !Number.isFinite(Number(value)) || Number(value) < 0)
    throw new Error(label + " must be a nonnegative number");
  return Number(value);
}
function probe(path) {
  return JSON.parse(
    run(ffprobe, [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,nb_frames,pix_fmt,codec_name",
      "-of",
      "json",
      path,
    ]),
  ).streams;
}

function plateFilter(width, height, fps, frameIndex) {
  const pick =
    frameIndex === undefined
      ? ""
      : ",trim=start_frame=" + frameIndex + ":end_frame=" + (frameIndex + 1) + ",setpts=PTS-STARTPTS";
  return `[1:v:0]fps=${fps}${pick},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1[plate];[plate][0:v]overlay=shortest=1:format=auto`;
}
async function encode({ recipe, canvas, frame }, output, footage, start) {
  const { width, height, fps, duration } = recipe;
  const frames = Math.ceil(fps * duration - 1e-9) || 1;
  const args = [
    "-nostdin",
    "-hide_banner",
    "-v",
    "error",
    "-f",
    "rawvideo",
    "-pixel_format",
    "rgba",
    "-video_size",
    width + "x" + height,
    "-framerate",
    String(fps),
    "-i",
    "pipe:0",
  ];
  if (footage) {
    if (width % 2 || height % 2) throw new Error("Choose even canvas dimensions for H.264.");
    args.push(
      "-ss",
      String(start),
      "-i",
      resolve(footage),
      "-filter_complex",
      plateFilter(width, height, fps) + ",format=yuv420p[v]",
      "-map",
      "[v]",
      "-map",
      "1:a:0?",
      "-c:v",
      "libx264",
      "-crf",
      "18",
      "-c:a",
      "aac",
      "-af",
      "apad",
      "-movflags",
      "+faststart",
    );
  } else {
    args.push(
      "-map",
      "0:v",
      "-an",
      "-vf",
      "scale=out_color_matrix=bt709:out_range=tv",
      "-colorspace",
      "bt709",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-c:v",
      "prores_ks",
      "-profile:v",
      "4444",
      "-pix_fmt",
      "yuva444p10le",
      "-alpha_bits",
      "16",
    );
  }
  args.push("-t", String(frames / fps), output);
  const child = spawn(ffmpeg, args, { stdio: ["pipe", "ignore", "inherit"] });
  const finished = new Promise((ok, fail) => {
    child.once("error", fail);
    child.once("close", (code, signal) =>
      code === 0 ? ok() : fail(new Error("FFmpeg stopped: " + (signal || code))),
    );
  });
  async function* pixels() {
    for (let n = 0; n < frames; n++) {
      frame(n / fps);
      yield Buffer.from(canvas.getContext("2d").getImageData(0, 0, width, height).data.buffer);
    }
  }
  try {
    await Promise.all([finished, pipeline(Readable.from(pixels()), child.stdin)]);
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await finished.catch(() => {});
  }
  const streams = probe(output);
  const video = streams.find((s) => s.codec_type === "video");
  if (Number(video?.nb_frames) !== frames)
    throw new Error("Incomplete video; check the source shot length and start time.");
  return {
    frames,
    fps,
    duration: frames / fps,
    codec: video.codec_name,
    pixelFormat: video.pix_fmt,
    audio: streams.some((s) => s.codec_type === "audio"),
  };
}

async function main([command, ...args]) {
  if (!command || command === "--help" || command === "-h") {
    writeFileSync(1, help + "\n");
    return;
  }
  if (command === "--version") {
    print({
      version: JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8")).version,
      schemaVersion: 1,
    });
    return;
  }
  if (command === "track") {
    const r = spawnSync(
      python,
      [fileURLToPath(new URL("./dist/track-point.py", import.meta.url)), ...args],
      { stdio: "inherit", env: { ...process.env, FFMPEG_PATH: ffmpeg } },
    );
    if (r.error) throw r.error;
    process.exitCode = r.status ?? 1;
    return;
  }
  const allowed = {
    doctor: [],
    schema: [],
    init: [],
    validate: [],
    frame: ["at", "out", "footage", "start"],
    render: ["footage", "start", "out"],
  };
  if (!Object.hasOwn(allowed, command)) throw new Error("Unknown command: " + command);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: Object.fromEntries(allowed[command].map((key) => [key, { type: "string" }])),
  });
  if (command === "doctor" || command === "schema") {
    if (positionals.length) throw new Error("Unexpected arguments");
    if (command === "doctor") return doctor();
    print(zodToJsonSchema(Recipe, { name: "ScarletSceneRecipe", effectStrategy: "input" }));
    return;
  }
  if (positionals.length !== 1)
    throw new Error("Expected one " + (command === "init" ? "new directory" : "recipe file"));
  const path = resolve(positionals[0]);
  if (command === "init") return initialise(path);
  const loaded = await loadRecipe(path);
  const savedPlate = loaded.recipe.footage;
  const footage = values.footage
    ? resolve(values.footage)
    : savedPlate && resolve(dirname(path), savedPlate.path);
  const start = seconds(
    values.start ?? String(values.footage ? 0 : (savedPlate?.start ?? 0)),
    "--start",
  );
  if (command === "validate") {
    if (footage && !probe(footage).some((s) => s.codec_type === "video"))
      throw new Error("No video stream in recipe footage");
    print({ valid: true, schemaVersion: 1, props: loaded.recipe.scene.props.length, recipe: path });
    return;
  }
  if (!values.out) throw new Error("Supply --out FILE");
  const output = resolve(values.out);
  const transparent = command === "render" && extname(output).toLowerCase() === ".mov";
  const extension = command === "frame" ? ".png" : transparent ? ".mov" : ".mp4";
  if (command === "render" && !transparent && !footage)
    throw new Error("An MP4 needs recipe footage or --footage VIDEO.");
  if (transparent && (values.footage || values.start !== undefined))
    throw new Error("Use an MP4 output to composite onto footage.");
  if (extname(output).toLowerCase() !== extension)
    throw new Error("Expected a " + extension + " output");
  if (values.start !== undefined && !footage) throw new Error("--start requires --footage");
  const existing = await lstat(output).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (existing) throw new Error("Output already exists: " + output);
  const temp = await mkdtemp(join(dirname(output), ".scarlet-scene-"));
  const partial = join(temp, "output" + extension);
  try {
    let result;
    if (command === "frame") {
      const at = seconds(values.at, "--at");
      if (at >= loaded.recipe.duration) throw new Error("--at must be inside the scene duration");
      const { width, height, fps } = loaded.recipe;
      const index = Math.floor(at * fps);
      loaded.frame(index / fps);
      const overlay = footage ? join(temp, "overlay.png") : partial;
      await writeFile(overlay, loaded.canvas.toBuffer("image/png"));
      if (footage) {
        run(
          ffmpeg,
          [
            "-nostdin",
            "-v",
            "error",
            "-i",
            overlay,
            "-ss",
            String(start),
            "-i",
            footage,
            "-filter_complex",
            plateFilter(width, height, fps, index) + "[v]",
            "-map",
            "[v]",
            "-frames:v",
            "1",
            "-update",
            "1",
            partial,
          ],
          0,
        );
        if (!(await lstat(partial).catch(() => undefined))?.size)
          throw new Error("No footage at this frame");
      }
      result = { at: index / fps, frame: index };
    } else {
      result = await encode(loaded, partial, transparent ? undefined : footage, start);
    }
    await link(partial, output);
    print({ output, ...result });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
main(process.argv.slice(2)).catch((e) => {
  console.error(JSON.stringify({ error: e.message }));
  process.exitCode = 1;
});
