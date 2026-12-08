import importlib.util
from pathlib import Path
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location("track_point", Path(__file__).with_name("track-point.py"))
tracker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tracker)


class PointTrackingTest(unittest.TestCase):
    def test_known_pan(self):
        rng = np.random.default_rng(37)
        original = rng.integers(0, 256, (96, 128), dtype=np.uint8)
        frames = [np.roll(original, (i, -2*i), axis=(0, 1)) for i in range(12)]
        keys = tracker.camera_keys(frames, (0.5, 0.5), (0.75, 0.25), 12, 5, 6, 0.8)
        for i, key in enumerate(keys):
            self.assertAlmostEqual(key["x"], (64-2*i)/128)
            self.assertAlmostEqual(key["y"], (48+i)/96)
            self.assertAlmostEqual(key["second"][0], (96-2*i)/128)
            self.assertAlmostEqual(key["second"][1], (24+i)/96)
            self.assertAlmostEqual(key["t"], i/12, places=5)

    def test_occlusion_and_repeated_texture(self):
        rng = np.random.default_rng(37)
        frame = rng.integers(0, 256, (96, 128), dtype=np.uint8)
        blank = np.zeros_like(frame)
        repeated = np.tile(frame[:10, :8], (10, 16))
        for frames in ([frame, blank], [repeated, repeated]):
            with self.assertRaisesRegex(ValueError, "lost or ambiguous"):
                tracker.camera_keys(frames, (0.5, 0.5), None, 12, 5, 10, 0.8)
        with self.assertRaisesRegex(ValueError, "too little texture"):
            tracker.camera_keys([blank], (0.5, 0.5), None, 12, 5, 10, 0.8)


if __name__ == "__main__":
    unittest.main()
