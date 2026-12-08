import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createScarletMcpServer } from "@scarlet/mcp";
import { runExport } from "@scarlet/mcp/export-cli";
import { resolveFfmpeg, resolveFfprobe } from "@scarlet/render";
import { ScarletClient } from "@scarlet/shared";
import { createProject, timelineFromKeepRanges } from "@scarlet/timeline";
import { expect, it } from "vitest";
import { createApp } from "./app.js";
import { accessToken } from "./auth.js";
import { storeVersion } from "./services/timeline.js";

it("exports the four-second cut of a six-second recording edited over MCP", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scarlet-export-test-"));
  const { app, ctx } = createApp({ dataDir: dir, env: {}, log: () => {} });
  const env = { SCARLET_SERVER: "https://engine.test", SCARLET_TOKEN: accessToken(ctx) };
  const dispatch: typeof fetch = (input, init) => Promise.resolve(app.request(input, init));
  const api = new ScarletClient({ baseUrl: env.SCARLET_SERVER, token: env.SCARLET_TOKEN, fetch: dispatch });
  const project = ctx.repos.projects.insert(createProject("Export", { width: 320, height: 180, fps: 25 }), true);
  const server = createScarletMcpServer(api, { projectId: project.id, allowProjectSwitch: true,
    author: { type: "agent", name: "Test editor" }, fetch: dispatch });
  const editor = new Client({ name: "external-editor", version: "1" });
  try {
    ctx.paths.ensureProject(project.id);
    execFileSync(resolveFfmpeg(), ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=25:d=6",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "6", "-c:v", "libx264", "-c:a", "aac",
      join(ctx.paths.media(project.id), "source.mp4")]);
    ctx.repos.projects.putMedia(project.id, { id: "source", transcriptId: "silent", name: "source.mp4", path: "source.mp4",
      kind: "video", width: 320, height: 180, fps: 25, duration: 6, hasAudio: true }, "ready");
    ctx.repos.transcripts.put({ id: "silent", projectId: project.id, mediaId: "source", segments: [] });
    const initial = storeVersion(ctx, project.id, timelineFromKeepRanges(project.id, "source", [{ start: 0, end: 6 }]), { parent: null });
    ctx.repos.projects.update(project.id, { head: initial.version });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await editor.connect(b);
    const edit = await editor.callTool({ name: "timeline_propose", arguments: {
      fromVersion: initial.version, description: "Trimmed the last two seconds", reason: "The requested cut is four seconds long.", intent: "requested",
      ops: [{ op: "rippleDelete", start: 4, end: 6 }],
    } }) as CallToolResult;
    expect(edit.isError, JSON.stringify(edit.content)).toBeFalsy();
    const result = edit.content[0];
    if (result?.type !== "text") throw new Error("Expected the edit to return a timeline version.");
    const { toVersion, duration } = JSON.parse(result.text);
    expect(duration).toBe(4);
    expect(toVersion).not.toBe(initial.version);

    const output = join(dir, "cut.mp4");
    const args = ["--project", project.id, "--version", toVersion, "--output", output];
    await runExport(args, env, dispatch);
    const probe = JSON.parse(execFileSync(resolveFfprobe(), ["-v", "error", "-show_streams",
      "-show_format", "-of", "json", output], { encoding: "utf8" }));
    expect(probe.streams.map((s: { codec_type: string }) => s.codec_type)).toEqual(["video", "audio"]);
    expect(Number(probe.format.duration)).toBeCloseTo(4, 1);
    execFileSync(resolveFfmpeg(), ["-v", "error", "-xerror", "-i", output, "-f", "null", "-"]);
    const original = await readFile(output);
    await expect(runExport(args, env, dispatch)).rejects.toThrow("already exists");
    expect(await readFile(output)).toEqual(original);
  } finally {
    await editor.close();
    await server.close();
    await ctx.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

it("removes a partial download and releases its render for retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scarlet-export-retry-"));
  const env = { SCARLET_SERVER: "https://engine.test", SCARLET_TOKEN: "fixture" };
  const args = ["--project", "project", "--version", "cut", "--output", join(dir, "cut.mp4")];
  let released = false;
  const dispatch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/api/projects/project/renders") && init?.method === "POST") {
      return Response.json({ render: { id: "test", projectId: "project", version: "cut", state: "done" } });
    }
    if (url.endsWith("/api/renders/test/file")) {
      return new Response("abc", { headers: { "content-type": "video/mp4", "content-length": "10" } });
    }
    if (url.includes("/api/renders/test/owners/") && init?.method === "DELETE") {
      released = true;
      return new Response(null, { status: 204 });
    }
    throw new Error("Unexpected export request");
  };
  try {
    await expect(runExport(args, env, dispatch)).rejects.toThrow("Incomplete MP4");
    expect(released).toBe(true);
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
