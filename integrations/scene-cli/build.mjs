import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

const dist = new URL("./dist/", import.meta.url);
const source = new URL("../../packages/mcp/src/", import.meta.url);
await mkdir(dist, { recursive: true });
const schema = await readFile(new URL("scene-schema.ts", source), "utf8");
await writeFile(new URL("schema.mjs", dist), stripTypeScriptTypes(schema));
// The browser page embeds this same function as source, so bundling cannot rename its free variables.
const painter = await readFile(new URL("scene-painter.ts", source), "utf8");
const { scenePainterSource } = await import(
  "data:text/javascript;base64," + Buffer.from(painter).toString("base64")
);
await writeFile(new URL("painter.mjs", dist), "export " + scenePainterSource);
await copyFile(new URL("../../tools/track-point.py", import.meta.url), new URL("track-point.py", dist));
await copyFile(new URL("../../LICENSE", import.meta.url), new URL("LICENSE", dist));
