"""Fixed-camera human observations on a single uniform video clock."""
import os
import subprocess

import numpy as np
from scipy.ndimage import gaussian_filter1d, median_filter

from body_motion import BODY, MP, BodyMotion


class MotionVideo:
    @staticmethod
    def decode(video, start, duration, fps, *, width=960):
        if not (np.isfinite([start, duration, fps]).all() and start >= 0 and duration > 0
                and 0 < fps <= 1000 and isinstance(width, int) and width > 0):
            raise ValueError("Invalid sample clock or frame width")
        args = [os.environ.get("FFMPEG_BINARY", "ffmpeg"), "-v", "error", "-nostdin",
                "-ss", str(start), "-i", str(video), "-t", str(duration), "-map", "0:v:0",
                "-vf", f"fps={fps},scale={width}:{width}:force_original_aspect_ratio=decrease,"
                f"pad={width}:{width}:(ow-iw)/2:(oh-ih)/2,setsar=1", "-an", "-pix_fmt", "bgr24",
                "-f", "rawvideo", "pipe:1"]
        frames = []
        with subprocess.Popen(args, stdout=subprocess.PIPE) as proc:
            while True:
                buf = proc.stdout.read(width * width * 3)
                if not buf:
                    break
                frames.append(np.frombuffer(buf, np.uint8).reshape(width, width, 3))
            if proc.wait() or len(frames) < 3:
                raise ValueError("영상 구간에 3프레임 이상이 필요합니다.")
        return frames, np.arange(len(frames), dtype=float) / fps

    @staticmethod
    def select(centers, person):
        """A screen-space selector, not biometric identification."""
        if person not in ("single", "left", "right", "center"):
            raise ValueError("Expected single, left, right or center")
        if not len(centers):
            return None
        x = np.asarray(centers)
        if x.ndim != 1 or not np.isfinite(x).all():
            raise ValueError("Invalid pelvis positions")
        if person == "single":
            if len(x) > 1:
                raise ValueError("여러 사람이 보입니다. 화면에서 분석할 사람의 위치를 선택하세요.")
            return 0
        if person == "center":
            return int(np.argmin(abs(x - .5)))
        sign = 1 if person == "right" else -1
        i = int(np.argmax(sign * x))
        return i if sign * (x[i] - .5) >= -.035 else None

    @staticmethod
    def detect(frames, times, task, person="single"):
        import cv2
        import mediapipe as mp
        from mediapipe.tasks.python import vision

        times = np.asarray(times)
        ticks = np.rint(times * 1000)
        if (times.shape != (len(frames),) or len(frames) < 3 or not np.isfinite(times).all()
                or times[0] < 0 or (np.diff(ticks) <= 0).any()
                or not np.allclose(np.diff(times), times[1]-times[0], atol=1e-6)):
            raise ValueError("Expected one uniformly spaced timestamp per frame")
        options = vision.PoseLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_path=str(task)),
            running_mode=vision.RunningMode.VIDEO, num_poses=2 if person == "single" else 4)
        world = np.zeros((len(times), 33, 3))
        pixels = np.zeros((len(times), 33, 2))
        scores = np.zeros((len(times), 33))
        with vision.PoseLandmarker.create_from_options(options) as tracker:
            for i, frame in enumerate(frames):
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                result = tracker.detect_for_video(
                    mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), int(ticks[i]))
                centers = [(p[23].x + p[24].x) / 2 for p in result.pose_landmarks]
                index = MotionVideo.select(centers, person)
                if index is None:
                    continue
                points = zip(result.pose_landmarks[index], result.pose_world_landmarks[index])
                for j, (pt, pt3) in enumerate(points):
                    world[i, j] = [pt3.x, -pt3.y, -pt3.z]
                    pixels[i, j] = [pt.x * frame.shape[1], pt.y * frame.shape[0]]
                    scores[i, j] = min(pt.visibility, pt.presence)
        return world, pixels, scores

    @staticmethod
    def estimate(world, pixels, scores, times):
        """Prepare a 22-joint target for external IK, without a body fit or Torch."""
        w, uv, c = (np.array(v, dtype=float, copy=True) for v in (world, pixels, scores))
        times = np.asarray(times, dtype=float)
        n = len(times)
        if (times.shape != (n,) or n < 3 or not np.isfinite(times).all()
                or times[1] <= times[0] or not np.allclose(np.diff(times), times[1]-times[0], atol=1e-6)
                or w.shape != (n, 33, 3) or uv.shape != (n, 33, 2) or c.shape != (n, 33)
                or not all(np.isfinite(a).all() for a in (w, uv, c)) or c.min() < 0 or c.max() > 1):
            raise ValueError("Invalid MediaPipe observations or sample times")
        fps = 1 / (times[1] - times[0])
        # Unlike the fitted route, allow low-confidence limbs while retaining missing-data flags.
        for i in range(33):
            ok = c[:, i] >= .4
            if ok.mean() < .65:
                ok = c[:, i] >= .12
            if i in MP and (ok.sum() < 2 or (i in (11, 12, 23, 24) and ok.mean() < .35)):
                raise ValueError(f"Insufficient landmark coverage: {i}")
            BodyMotion.interpolate(w, uv, c, times, i, ok)
        w = gaussian_filter1d(median_filter(w, size=(5, 1, 1)), .065 * fps, axis=0)
        uv = gaussian_filter1d(median_filter(uv, size=(3, 1, 1)), .048 * fps, axis=0)
        hip = uv[:, [23, 24]].mean(1)
        w -= w[:, [23, 24]].mean(1, keepdims=True)
        spans = []
        for a, b in ((23, 25), (24, 26), (25, 27), (26, 28), (11, 23), (12, 24)):
            good = (c[:, a] > .5) & (c[:, b] > .5)
            spans.extend(np.linalg.norm(uv[good, a] - uv[good, b], axis=1)
                         / np.maximum(.1, np.linalg.norm(w[good, a] - w[good, b], axis=1)))
        if not spans or np.median(spans) <= 10:
            raise ValueError("Insufficient body scale")
        scale = float(np.median(spans))
        w[:, :, :2] = .6 * (uv - hip[:, None]) * [1, -1] / scale + .4 * w[:, :, :2]
        w[:, :, :2] += (hip - hip[0])[:, None] * [1, -1] / scale
        j = np.zeros((n, 22, 3))
        j[:, BODY] = w[:, MP]
        j[:, 0] = w[:, [23, 24]].mean(1)
        j[:, 12] = w[:, [11, 12]].mean(1)
        if all(np.count_nonzero(c[:, k]) >= 2 for k in (7, 8)):
            j[:, 15] = w[:, [7, 8]].mean(1)
        for i in (0, 1):
            j[:, 13+i] = (j[:, 12] + j[:, 16+i]) / 2
        for i in (3, 6, 9):
            j[:, i] = j[:, 0] + (j[:, 12] - j[:, 0]) * i / 12
        projection = j[:, :, :2] * [scale, -scale] + hip[0]
        j[:, :, 1] -= np.percentile(j[:, [7, 8, 10, 11], 1], 2)
        sole = uv[:, [31, 32], 1].max(axis=1)
        for heel in (29, 30):
            if np.count_nonzero(c[:, heel]) >= 2:
                sole = np.maximum(sole, uv[:, heel, 1])
        edge = max(1, min(round(.4 * fps), n // 4))
        line = np.interp(times, [times[0], times[-1]],
                         [np.median(sole[:edge]), np.median(sole[-edge:])])
        lift = gaussian_filter1d(np.maximum(0, (line - median_filter(sole, size=3)) / scale - .02),
                                 .03 * fps)
        return dict(joints=j, pixels=projection, lift=lift, scale=scale, confidence=c)
