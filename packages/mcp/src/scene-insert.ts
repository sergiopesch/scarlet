import type { z } from "zod/v3";
import { SceneInsert } from "./scene-schema.js";
import { scenePainterSource } from "./scene-painter.js";

export { SceneInsert };

type Scene = z.infer<typeof SceneInsert>;

/** The stored page is self-contained apart from its bundled pictures. Its clock can seek in any order. */
export function scenePage(scene: Scene, pictures: string[]): string {
  const recipe = { ...scene, props: scene.props.map((p, i) => ({ ...p, picture: pictures[i] })) };
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:transparent;overflow:hidden}canvas{display:block;width:100vw;height:100vh}
</style></head><body><canvas></canvas><script type="application/json" id="scene">${JSON.stringify(recipe).replace(/</g, "\\u003c")}</script>
<script>${scenePlayer}</script></body></html>`;
}

const scenePlayer = `
${scenePainterSource}
const scene = JSON.parse(document.getElementById("scene").textContent);
const output = document.querySelector("canvas");
const sample = document.createElement("canvas");
const pictures = scene.props.map(p => { const image = new Image(); image.src = p.picture; return image; });
const ready = Promise.all(pictures.map(image => image.decode()));
const paint = createScenePainter(scene, pictures, output, sample);
window.scarletSeek = async seconds => {
  await ready;
  paint(seconds, Math.max(1, Math.round(innerWidth * devicePixelRatio)), Math.max(1, Math.round(innerHeight * devicePixelRatio)));
};
`;
