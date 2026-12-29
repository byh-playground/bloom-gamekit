"""Run an offline GameKit motion study from a local manifest or synthetic fixtures."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.request import urlopen

import imageio_ffmpeg
import numpy as np
from scipy.spatial.transform import Rotation

from motion_compare import MotionComparison
from motion_retarget import CapsuleRig
from motion_video import MotionVideo
from study_demo import BoxingDemo

HERE = Path(__file__).resolve().parent


class MotionStudy:
    def __init__(self, args):
        self.demo = args.demo
        self.out = args.out
        self.task = args.task
        manifest = HERE.parent / "example.json" if args.demo else args.config
        self.base = manifest.resolve().parent
        self.config = json.loads(manifest.read_text(encoding="utf-8-sig"))
        self.rig = CapsuleRig(**self.config.get("rig", {}))

    @staticmethod
    def node(**data):
        payload = json.dumps(data, allow_nan=False).encode()
        return json.loads(subprocess.check_output(
            ["node", HERE / "study.mjs"], input=payload, cwd=HERE))

    def detector(self):
        if self.task is None:
            url = ("https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
                   "pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task")
            with urlopen(url, timeout=90) as response:
                blob = response.read()
            if hashlib.sha256(blob).hexdigest() != "64437af838a65d18e5ba7a0d39b465540069bc8aae8308de3e318aad31fcbc7b":
                raise ValueError("Unexpected MediaPipe model checksum")
            self.task = self.out / "heavy.task"
            self.task.write_bytes(blob)
        return self.task

    def bodies(self, frame):
        r = self.rig
        parts = [("hips", -1, .16, .13, 8), ("chest", 0, r.spine, .14, 12),
                 ("head", 1, r.head, .11, 4)]
        for side in ("right", "left"):
            i = len(parts)
            parts.extend([(side+"Thigh", 0, r.thigh, .08, 5),
                          (side+"Shin", i, r.shin, .06, 3),
                          (side+"Foot", i+1, r.foot, r.ankle_height, 1)])
        for side in ("right", "left"):
            i = len(parts)
            parts.extend([(side+"Arm", 1, r.arm, .055, 2),
                          (side+"Forearm", i, r.forearm, .05, 1.5),
                          (side+"Hand", i+1, r.glove, .06, .7)])
        bodies = []
        for pose, (name, parent, length, radius, mass) in zip(np.reshape(frame, (15, 7)), parts):
            anchor = pose[:3].copy()
            if parent >= 0:
                anchor -= Rotation.from_quat(pose[3:]).apply([0, length/2, 0])
            bodies.append(dict(name=name, parent=parent, length=length, radius=radius,
                               mass=mass, rest=pose.tolist(), anchor=anchor.tolist()))
        return bodies

    def video(self, action):
        path = (self.base / action["video"]).resolve()
        if not path.is_relative_to(self.base) or not path.is_file():
            raise ValueError(f"Missing local video under manifest directory: {path.name}")
        return MotionVideo.decode(path, action.get("start", 0), action["duration"],
                                  action.get("fps", 30))

    def prepare(self, action, stem):
        effector = {"hand": 11, "foot": 5}[action["effector"]]
        raw = {}
        if self.demo:
            times, joints = BoxingDemo.sample(action)
        else:
            frames, times = self.video(action)
            world, pixels, scores = MotionVideo.detect(
                frames, times, self.detector(), action.get("person", "single"))
            take = MotionVideo.estimate(world, pixels, scores, times)
            joints = take["joints"]
            raw.update(world=world, pixels=pixels, scores=scores, lift=take["lift"])
        fitted = self.node(operation="solve", joints=joints.tolist())
        np.savez_compressed(self.out / (stem+".npz"), times=times, joints=joints,
                            fitted=fitted, **raw)
        clip = self.rig.make_clip(fitted, times, action["side"], action.get("impact_s"),
                                  clip_id=action["id"], lift=raw.get("lift"), effector=effector)
        clip["effector"] = effector
        if "goal" in action:
            clip["goal"] = action["goal"]
        return clip, times

    def compare(self, result, action, stem, times):
        video = None if self.demo else self.video(action)[0]
        tracks = []
        for name in ("source", "network", "physics"):
            data = np.asarray(result["frames"][name])
            clock = np.linspace(times[0], times[-1], len(data))
            tracks.append(np.column_stack([np.interp(times, clock, col) for col in data.T]))
        prefix = "SYNTHETIC  " if self.demo else ""
        errors = MotionComparison.trial(*tracks, times, self.out, frames=video,
                                        strike_side=action["side"], title=prefix+stem)
        for ext in (".mp4", ".html"):
            (self.out / ("trial"+ext)).rename(self.out / (stem+ext))
        return dict(file=stem+".mp4", goal=result["goal"], **errors)

    def run(self):
        self.out.mkdir(parents=True, exist_ok=False)
        groups = {"train": [], "heldOut": []}
        names = set()
        for action in self.config["actions"]:
            split = action.get("split", "train")
            stem = action["id"]
            if not re.fullmatch("[a-z][a-z0-9_-]{0,48}", stem):
                raise ValueError("Expected lowercase ASCII action id")
            if split == "heldOut":
                stem += "-validation"
            if stem in names:
                raise ValueError(f"Duplicate output: {stem}")
            names.add(stem)
            clip, times = self.prepare(action, stem)
            groups[split].append((clip, action, stem, times))
        if not groups["train"]:
            raise ValueError("At least one training clip required")
        data = dict(rig=self.bodies(groups["train"][0][0]["frames"][0]),
                    goals=["x", "y", "z"], options=self.config.get("options", {}),
                    clips=[item[0] for item in groups["train"]],
                    heldOut=[item[0] for item in groups["heldOut"]])
        (self.out / "dataset.json").write_text(json.dumps(data), encoding="utf-8")
        report = self.node(operation="train", **data)
        (self.out / "model.json").write_text(json.dumps(report.pop("model")), encoding="utf-8")
        report["source"] = "synthetic" if self.demo else "video"
        report["config"] = self.config
        report["comparisons"] = []
        for key, group in (("clips", "train"), ("heldOut", "heldOut")):
            for result, (_, action, stem, times) in zip(report.pop(key), groups[group], strict=True):
                report["comparisons"].append(self.compare(result, action, stem, times))
        (self.out / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(report["source"], report["evaluation"], report["selected"], self.out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--demo", action="store_true")
    source.add_argument("--config", type=Path)
    parser.add_argument("--task", type=Path, help="local MediaPipe Pose Landmarker model")
    parser.add_argument("--out", required=True, type=Path)
    os.environ.setdefault("FFMPEG_BINARY", imageio_ffmpeg.get_ffmpeg_exe())
    MotionStudy(parser.parse_args()).run()
