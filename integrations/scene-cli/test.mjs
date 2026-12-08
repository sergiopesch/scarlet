import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));

test("a shell can hand off, inspect and render a shot without starting the editor", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scarlet-scene-test-"));
  const run = (file, args) =>
    spawnSync(file, args, { cwd: dir, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
  const call = (...args) => {
    const result = run(process.execPath, [cli, ...args]);
    assert.equal(result.status, 0);
    return JSON.parse(result.stdout);
  };
  try {
    const { recipe: path } = call("init", "test");
    const recipe = JSON.parse(await readFile(path, "utf8"));
    recipe.width = 160;
    recipe.height = 90;
    recipe.fps = 10;
    recipe.duration = 1;
    const ff = process.env.FFMPEG_PATH || "ffmpeg";
    assert.equal(
      run(ff, [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=blue:s=160x90:r=10",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440",
        "-t",
        "2",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "plate.mp4",
      ]).status,
      0,
    );
    recipe.footage = { path: "../plate.mp4", start: 0.5 };
    await writeFile(path, JSON.stringify(recipe));
    assert.equal(call("validate", path).valid, true);
    assert.equal(call("frame", path, "--at", "0.45", "--out", "check.png").frame, 4);
    const overlay = call("render", path, "--out", "layer.mov");
    assert.match(overlay.pixelFormat, /^yuva/);
    const movie = call("render", path, "--out", "finished.mp4");
    assert.deepEqual([movie.frames, movie.audio, movie.codec], [10, true, "h264"]);
    assert.notEqual(run(process.execPath, [cli, "render", path, "--out", "finished.mp4"]).status, 0);
    assert.notEqual(
      run(process.execPath, [cli, "render", path, "--start", "1.8", "--out", "short.mp4"]).status,
      0,
    );
    await assert.rejects(readFile(join(dir, "short.mp4")), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
