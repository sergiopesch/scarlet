import { z } from "zod/v3";

const number = z.number().finite();
const time = number.min(0).max(600);
const unit = number.min(0).max(1);
const coordinate = number.min(-8).max(8);
const point = z.tuple([coordinate, coordinate]);
const pathKey = z.object({
  t: time, x: coordinate, y: coordinate,
  scale: number.positive().max(32).default(1),
  angle: number.min(-36000).max(36000).default(0),
  opacity: unit.default(1),
  ease: z.enum(["linear", "smooth", "hold"]).default("linear"),
});
const maskKey = z.object({ t: time, points: z.array(point).min(3).max(128) });
const trackKey = z.object({ t: time, x: coordinate, y: coordinate, second: point.optional() });

export const SceneInsert = z.object({
  props: z.array(z.object({
    picture: z.union([z.object({ path: z.string().trim().min(1) }), z.object({ mediaId: z.string().trim().min(1), t: time.optional() })]),
    width: number.positive().max(8).describe("Unscaled picture width as a fraction of the frame width; aspect ratio is preserved"),
    keys: z.array(pathKey).min(1).max(600).describe("Centre x/y as frame fractions, angle in degrees; ease controls the outgoing segment. End poses hold."),
    sheet: z.object({
      columns: z.number().int().min(1).max(128), rows: z.number().int().min(1).max(128),
      frames: z.number().int().min(1).max(16384), fps: number.positive().max(120), loop: z.boolean().default(true),
    }).optional().describe("Optional equal-size sprite cells, row-major, timed from the start of the graphic. Use for a turning ball, moving propeller or waving banner."),
    shadow: z.object({
      groundY: coordinate, offsetX: coordinate.default(0), width: number.positive().max(2),
      height: number.positive().max(2), opacity: unit.default(0.3), softness: unit.default(0.6),
    }).optional().describe("Elliptical ground shadow; dimensions and position are frame fractions, softness is the fraction of its radius that fades"),
  })).min(1).max(12).describe("Back to front"),
  track: z.array(trackKey).min(1).max(2000).optional().describe("Shared camera landmarks in frame fractions. One measures translation; include second at every key for zoom and rotation around the first landmark."),
  holdouts: z.array(z.object({
    keys: z.array(maskKey).min(1).max(600),
  })).max(12).optional().describe("Foreground polygons in final frame coordinates, with corresponding vertices in the same order at each key"),
  shutterSeconds: number.min(0).max(0.1).default(0).describe("Exposure duration, e.g. 0.01667 for a 180-degree shutter at 30 fps; zero draws a single instant"),
}).superRefine((scene, ctx) => {
  const checkTime = (keys: { t: number }[], path: (string | number)[]) => {
    if (keys.some((key, i) => i > 0 && key.t <= keys[i - 1]!.t)) {
      ctx.addIssue({ code: "custom", path, message: "Key times must strictly increase" });
    }
  };
  scene.props.forEach((p, i) => {
    checkTime(p.keys, ["props", i, "keys"]);
    if (p.sheet && p.sheet.frames > p.sheet.columns * p.sheet.rows) {
      ctx.addIssue({ code: "custom", path: ["props", i, "sheet"], message: "Frame count exceeds the available cells" });
    }
  });
  if (scene.track) {
    checkTime(scene.track, ["track"]);
    const twoPoints = !!scene.track[0]!.second;
    if (scene.track.some(k => !!k.second !== twoPoints || (k.second && Math.hypot(k.second[0]-k.x, k.second[1]-k.y) < 0.001))) {
      ctx.addIssue({ code: "custom", path: ["track"], message: "Use the same number of distinct landmarks at every key" });
    }
  }
  scene.holdouts?.forEach((m, i) => {
    checkTime(m.keys, ["holdouts", i, "keys"]);
    if (m.keys.some(k => k.points.length !== m.keys[0]!.points.length)) {
      ctx.addIssue({ code: "custom", path: ["holdouts", i], message: "All keys of a polygon must have the same vertex count" });
    }
  });
});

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
const scene = JSON.parse(document.getElementById("scene").textContent);
const output = document.querySelector("canvas");
const sample = document.createElement("canvas");
const result = output.getContext("2d");
const ctx = sample.getContext("2d");
const pictures = scene.props.map(p => { const image = new Image(); image.src = p.picture; return image; });
const ready = Promise.all(pictures.map(image => image.decode()));
function segment(keys, t) {
  let low = 0, high = keys.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (keys[mid].t <= t) low = mid + 1; else high = mid;
  }
  const a = keys[Math.max(0, low - 1)], b = keys[Math.min(low, keys.length - 1)];
  let f = a === b ? 0 : (t - a.t) / (b.t - a.t);
  if (a.ease === "hold") f = 0;
  if (a.ease === "smooth") f = f*f*(3-2*f);
  return [a, b, f];
}
const mix = (a, b, f) => a + (b-a)*f;
function draw(t, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  if (scene.track) {
    const [a,b,f] = segment(scene.track,t);
    const origin = scene.track[0];
    const x = mix(a.x,b.x,f)*w, y = mix(a.y,b.y,f)*h;
    ctx.translate(x,y);
    if (origin.second) {
      const ux = (origin.second[0]-origin.x)*w, uy = (origin.second[1]-origin.y)*h;
      const vx = mix(a.second[0],b.second[0],f)*w-x, vy = mix(a.second[1],b.second[1],f)*h-y;
      const lengthSquared = ux*ux + uy*uy;
      const cosScale = (ux*vx+uy*vy)/lengthSquared, sinScale = (ux*vy-uy*vx)/lengthSquared;
      ctx.transform(cosScale,sinScale,-sinScale,cosScale,0,0);
    }
    ctx.translate(-origin.x*w,-origin.y*h);
  }
  scene.props.forEach((prop, i) => {
    const [a,b,f] = segment(prop.keys,t);
    const x = mix(a.x,b.x,f)*w, y = mix(a.y,b.y,f)*h;
    const width = prop.width*w*mix(a.scale,b.scale,f);
    const alpha = mix(a.opacity,b.opacity,f), img = pictures[i];
    const sheet = prop.sheet;
    const sw = img.naturalWidth/(sheet ? sheet.columns : 1), sh = img.naturalHeight/(sheet ? sheet.rows : 1);
    const height = width*sh/sw;
    ctx.save();
    if (prop.shadow) {
      const s = prop.shadow;
      ctx.save();
      ctx.translate(x+s.offsetX*w,s.groundY*h);
      ctx.scale(s.width*w/2,s.height*h/2);
      const g = ctx.createRadialGradient(0,0,0,0,0,1);
      g.addColorStop(0,"black"); g.addColorStop(1-s.softness,"black"); g.addColorStop(1,"transparent");
      ctx.fillStyle = g; ctx.globalAlpha = alpha*s.opacity;
      ctx.beginPath(); ctx.arc(0,0,1,0,Math.PI*2); ctx.fill();
      ctx.restore();
    }
    ctx.translate(x,y); ctx.rotate(mix(a.angle,b.angle,f)*Math.PI/180);
    ctx.globalAlpha = alpha;
    let sx = 0, sy = 0;
    if (sheet) {
      const n = Math.max(0,Math.floor(t*sheet.fps));
      const frame = sheet.loop ? n % sheet.frames : Math.min(n,sheet.frames-1);
      sx = (frame % sheet.columns)*sw; sy = Math.floor(frame/sheet.columns)*sh;
    }
    ctx.drawImage(img,sx,sy,sw,sh,-width/2,-height/2,width,height);
    ctx.restore();
  });
  ctx.restore();
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  for (const mask of scene.holdouts || []) {
    const [a,b,f] = segment(mask.keys,t);
    ctx.beginPath();
    a.points.forEach(([x,y],i) => {
      const px = mix(x,b.points[i][0],f)*w, py = mix(y,b.points[i][1],f)*h;
      if (i === 0) ctx.moveTo(px,py); else ctx.lineTo(px,py);
    });
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();
}
window.scarletSeek = async seconds => {
  await ready;
  const w = Math.max(1,Math.round(innerWidth*devicePixelRatio)), h = Math.max(1,Math.round(innerHeight*devicePixelRatio));
  if (sample.width !== w || sample.height !== h || output.width !== w || output.height !== h) {
    output.width = sample.width = w; output.height = sample.height = h;
  }
  result.clearRect(0,0,w,h);
  const count = scene.shutterSeconds > 0 ? 8 : 1;
  result.save(); result.globalCompositeOperation = "lighter"; result.globalAlpha = 1/count;
  for (let i=0;i<count;i++) {
    draw(seconds + ((i+0.5)/count-0.5)*scene.shutterSeconds,w,h);
    result.drawImage(sample,0,0);
  }
  result.restore();
};
`;
