// A standalone function shared by the saved browser page and the Linux command.
export const scenePainterSource = `function createScenePainter(scene, pictures, output, sample) {
const result = output.getContext("2d");
const ctx = sample.getContext("2d");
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
return function paint(seconds, w, h) {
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
}
`;
