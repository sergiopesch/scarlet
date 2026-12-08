import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { link, lstat, mkdtemp, rm, stat } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { apiPathId, ScarletClient } from "@scarlet/shared";
import { defaultScarletDataDir, readDesktopSession } from "./desktop-session.js";

const usage = "scarlet-engine export --project ID --version ID --output FILE.mp4 [--server URL]";

export async function runExport(argv: string[], env = process.env, fetchImpl = fetch) {
  const { values } = parseArgs({ args: argv, options: {
    project: { type: "string" }, version: { type: "string" }, output: { type: "string" },
    server: { type: "string" }, help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    console.log(usage + "\nWith --server or SCARLET_SERVER, supply SCARLET_TOKEN. Otherwise open Scarlet locally.");
    return;
  }
  const { project, version, output } = values;
  if (!project || !version || !output || project.toLowerCase() === "latest" || version.toLowerCase() === "head") {
    throw new Error("Choose an explicit project, version and output. " + usage);
  }
  apiPathId(project);
  apiPathId(version);
  if (extname(output).toLowerCase() !== ".mp4") throw new Error("Choose an .mp4 output file.");
  const path = resolve(output);
  const existing = await lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "ENOENT") throw err;
    return undefined;
  });
  if (existing) throw new Error("Output already exists: " + path);
  const server = values.server ?? env.SCARLET_SERVER;
  const connection = server ? { url: server, token: env.SCARLET_TOKEN } : readDesktopSession(defaultScarletDataDir(env));
  if (!connection.token) throw new Error("Set SCARLET_TOKEN for this engine.");
  const controller = new AbortController();
  const stop = () => controller.abort();
  const signal = controller.signal;
  const client = new ScarletClient({
    baseUrl: connection.url, token: connection.token,
    fetch: (input, init) => fetchImpl(input, { ...init, signal: init?.signal ?? signal }),
  }).forProject(project);
  const owner = randomUUID();
  const staging = await mkdtemp(join(dirname(path), ".scarlet-export-"));
  const partial = join(staging, "video.mp4");
  let renderId: string | undefined;
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    let { render } = await client.requestRender(project, { kind: "export", quality: "delivery", version, owner });
    renderId = render.id;
    while (render.state === "queued" || render.state === "running") {
      await delay(500, undefined, { signal });
      ({ render } = await client.render(renderId));
    }
    if (render.state !== "done") throw new Error(render.error ?? `Render ${renderId} ended in state ${render.state}.`);
    if (render.projectId !== project || render.version !== version) throw new Error("The engine returned a different project or version.");
    const response = await fetchImpl(client.url(`/renders/${apiPathId(renderId)}/file`), {
      headers: { Authorization: `Bearer ${connection.token}` }, redirect: "error", signal,
    });
    if (response.status !== 200 || !response.body || response.headers.get("content-type")?.split(";")[0] !== "video/mp4") {
      await response.body?.cancel();
      throw new Error(`Expected an MP4 from the engine (HTTP ${response.status}).`);
    }
    await pipeline(response.body, createWriteStream(partial, { flags: "wx", mode: 0o600 }), { signal });
    const { size } = await stat(partial);
    const length = response.headers.get("content-length");
    if (!size || (length !== null && size !== Number(length))) throw new Error("Incomplete MP4 download.");
    // A completed file appears atomically. Another exporter may have claimed this name during the render.
    await link(partial, path);
    console.log(JSON.stringify({ project, version, renderId, path, bytes: size }));
  } finally {
    try {
      if (renderId) {
        await client.releaseRender(renderId, owner, AbortSignal.timeout(5000)).catch(() => console.error(`Could not release render ${renderId}.`));
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      await rm(staging, { recursive: true, force: true });
    }
  }
}
