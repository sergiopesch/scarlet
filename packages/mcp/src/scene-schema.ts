import { z } from "zod/v3";

const number = z.number().finite();
const time = number.min(0).max(600);
const unit = number.min(0).max(1);
const coordinate = number.min(-8).max(8);
const point = z.tuple([coordinate, coordinate]);
const pathKey = z.object({
  t: time,
  x: coordinate,
  y: coordinate,
  scale: number.positive().max(32).default(1),
  angle: number.min(-36000).max(36000).default(0),
  opacity: unit.default(1),
  ease: z.enum(["linear", "smooth", "hold"]).default("linear"),
});
const maskKey = z.object({ t: time, points: z.array(point).min(3).max(128) });
const trackKey = z.object({ t: time, x: coordinate, y: coordinate, second: point.optional() });

const filePicture = z.object({ path: z.string().trim().min(1) });
const projectPicture = z.object({ mediaId: z.string().trim().min(1), t: time.optional() });

function sceneWithPictures<P extends z.ZodTypeAny>(picture: P) {
  return z
    .object({
      props: z
        .array(
          z.object({
            picture,
            width: number
              .positive()
              .max(8)
              .describe(
                "Unscaled picture width as a fraction of the frame width; aspect ratio is preserved",
              ),
            keys: z
              .array(pathKey)
              .min(1)
              .max(600)
              .describe(
                "Centre x/y as frame fractions, angle in degrees; ease controls the outgoing segment. End poses hold.",
              ),
            sheet: z
              .object({
                columns: z.number().int().min(1).max(128),
                rows: z.number().int().min(1).max(128),
                frames: z.number().int().min(1).max(16384),
                fps: number.positive().max(120),
                loop: z.boolean().default(true),
              })
              .optional()
              .describe(
                "Optional equal-size sprite cells, row-major, timed from the start of the graphic. Use for a turning ball, moving propeller or waving banner.",
              ),
            shadow: z
              .object({
                groundY: coordinate,
                offsetX: coordinate.default(0),
                width: number.positive().max(2),
                height: number.positive().max(2),
                opacity: unit.default(0.3),
                softness: unit.default(0.6),
              })
              .optional()
              .describe(
                "Elliptical ground shadow; dimensions and position are frame fractions, softness is the fraction of its radius that fades",
              ),
          }),
        )
        .min(1)
        .max(12)
        .describe("Back to front"),
      track: z
        .array(trackKey)
        .min(1)
        .max(2000)
        .optional()
        .describe(
          "Shared camera landmarks in frame fractions. One measures translation; include second at every key for zoom and rotation around the first landmark.",
        ),
      holdouts: z
        .array(
          z.object({
            keys: z.array(maskKey).min(1).max(600),
          }),
        )
        .max(12)
        .optional()
        .describe(
          "Foreground polygons in final frame coordinates, with corresponding vertices in the same order at each key",
        ),
      shutterSeconds: number
        .min(0)
        .max(0.1)
        .default(0)
        .describe(
          "Exposure duration, e.g. 0.01667 for a 180-degree shutter at 30 fps; zero draws a single instant",
        ),
    })
    .superRefine((scene, ctx) => {
      const checkTime = (keys: { t: number }[], path: (string | number)[]) => {
        if (keys.some((key, i) => i > 0 && key.t <= keys[i - 1]!.t)) {
          ctx.addIssue({ code: "custom", path, message: "Key times must strictly increase" });
        }
      };
      scene.props.forEach((p, i) => {
        checkTime(p.keys, ["props", i, "keys"]);
        if (p.sheet && p.sheet.frames > p.sheet.columns * p.sheet.rows) {
          ctx.addIssue({
            code: "custom",
            path: ["props", i, "sheet"],
            message: "Frame count exceeds the available cells",
          });
        }
      });
      if (scene.track) {
        checkTime(scene.track, ["track"]);
        const twoPoints = !!scene.track[0]!.second;
        if (
          scene.track.some(
            (k) =>
              !!k.second !== twoPoints ||
              (k.second && Math.hypot(k.second[0] - k.x, k.second[1] - k.y) < 0.001),
          )
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["track"],
            message: "Use the same number of distinct landmarks at every key",
          });
        }
      }
      scene.holdouts?.forEach((m, i) => {
        checkTime(m.keys, ["holdouts", i, "keys"]);
        if (m.keys.some((k) => k.points.length !== m.keys[0]!.points.length)) {
          ctx.addIssue({
            code: "custom",
            path: ["holdouts", i],
            message: "All keys of a polygon must have the same vertex count",
          });
        }
      });
    });
}

export const SceneInsert = sceneWithPictures(z.union([filePicture, projectPicture]));
export const FileSceneInsert = sceneWithPictures(filePicture);
