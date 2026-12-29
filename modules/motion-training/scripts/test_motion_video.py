"""Offline motion pipeline. Does not require athlete footage, pose weights or Torch."""
import base64
from pathlib import Path
import tempfile
import unittest

import numpy as np

from body_motion import BodyMotion
from motion_compare import MotionComparison
from motion_retarget import CapsuleRig
from motion_video import MotionVideo


class VideoTest(unittest.TestCase):
    def test_people(self):
        with self.assertRaises(ValueError):
            MotionVideo.select([.6, .3], "single")
        self.assertEqual(MotionVideo.select([.6, .3], "left"), 1)
        self.assertEqual(MotionVideo.select([.3, .6], "right"), 1)
        self.assertEqual(MotionVideo.select([.6, .3], "center"), 0)
        self.assertIsNone(MotionVideo.select([.7], "left"))
        self.assertIsNone(MotionVideo.select([], "single"))

    def test_pipeline(self):
        n = 24
        t = np.arange(n) / 24
        world = np.zeros((n, 33, 3))
        world[:, 0, 1] = .72
        for i, side in enumerate([1, -1]):
            world[:, 7+i] = [side*.06, .72, 0]
            world[:, 11+i] = [side*.2, .46, 0]
            world[:, 13+i] = [side*.28, .15, 0]
            world[:, 15+i] = [side*.28, .08, .25]
            world[:, 23+i] = [side*.1, 0, 0]
            world[:, 25+i] = [side*.1, -.47, 0]
            world[:, 27+i] = [side*.1, -.94, 0]
            world[:, 29+i] = [side*.1, -.94, -.05]
            world[:, 31+i] = [side*.1, -.94, .18]
        uv = world[:, :, :2] * [95, -95] + [120, 100]
        uv[:, :, 1] -= 25 * np.sin(np.pi*t[:, None])**8
        c = np.ones((n, 33))
        c[5, 27] = 0
        uv[5, 27] = 0
        estimate = MotionVideo.estimate(world, uv, c, t)
        self.assertEqual(estimate["confidence"][5, 27], 0)
        self.assertGreater(estimate["lift"].max(), .1)
        self.assertTrue((uv[5, 27] == 0).all())
        with self.assertRaises(ValueError):
            MotionVideo.estimate(world, uv, c*0, t)
        BodyMotion.clean(world, uv, c, t)
        self.assertGreater(uv[5, 27, 1], 100)
        self.assertEqual(c[5, 27], 0)
        rig = CapsuleRig()
        clip = rig.make_clip(estimate["joints"], t, "left", clip_id="leap", lift=estimate["lift"])
        body = np.asarray(clip["frames"])
        self.assertEqual(body.shape, (101, 105))
        self.assertGreater(np.ptp(body[:, 1]), .1)
        source = body[np.linspace(0, 100, n).round().astype(int)]
        predicted = source.copy()
        predicted[:, ::7] += .04
        frames = [np.full((90, 160, 3), 8*i, np.uint8) for i in range(n)]
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            MotionComparison.render(frames, t, estimate["joints"], estimate["pixels"], out, "left")
            stats = MotionComparison.trial(source, predicted, source, t, out, frames=frames, strike_side="left")
            self.assertAlmostEqual(stats["network_cm"], 4)
            self.assertEqual(stats["physics_cm"], 0)
            for stem in ("comparison", "trial"):
                mp4 = out / (stem + ".mp4")
                page = mp4.with_suffix(".html").read_text(encoding="utf-8")
                self.assertEqual(base64.b64decode(page.split("base64,")[1].split('"')[0]), mp4.read_bytes())
                movie, clock = MotionVideo.decode(mp4, 0, 1, 24, width=192)
                np.testing.assert_allclose(clock, t)
                for i, frame in enumerate(movie):
                    self.assertAlmostEqual(frame[95, 35].mean(), 8*i, delta=7)
        with self.assertRaises(ValueError):
            MotionComparison.trial(source, source[:-1], source, t, out)
        with self.assertRaises(ValueError):
            MotionComparison.trial(source, source, source, t ** 2, out)


if __name__ == "__main__":
    unittest.main()
