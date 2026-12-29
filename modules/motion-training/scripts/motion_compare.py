"""Render one timebase for the input frames and the fitted SMPL-X body."""
import base64
import os
from pathlib import Path
import subprocess

import cv2
import numpy as np

from body_motion import PARENTS


# Colours are BGR. SMPL-X joint numbers 0..21 follow the body kinematic tree.
INK, PANEL, GRID = (30, 21, 13), (52, 37, 24), (85, 67, 49)
WHITE, MUTED, LEFT, RIGHT = (249, 245, 239), (199, 177, 149), (204, 220, 75), (84, 185, 255)
FEET = ((10, LEFT), (11, RIGHT))


class MotionComparison:
    @staticmethod
    def _text(image, label, x, y, colour=WHITE, scale=.54, thickness=1):
        cv2.putText(image, label, (x, y), cv2.FONT_HERSHEY_SIMPLEX, scale,
                    colour, thickness, cv2.LINE_AA)

    @staticmethod
    def _point(pair):
        return tuple(np.rint(pair).astype(np.int32))

    @staticmethod
    def _stage(joints):
        """Use a fixed oblique camera over the entire sequence, preserving root motion."""
        yaw, pitch = np.deg2rad([26, 11])
        right = np.array([np.cos(yaw), 0, -np.sin(yaw)])
        forward = np.array([np.sin(yaw), 0, np.cos(yaw)])
        up = np.array([0, 1, 0])
        axes = np.stack([right, np.sin(pitch) * forward - np.cos(pitch) * up], axis=1)
        projected = joints @ axes
        low, high = projected.min((0, 1)), projected.max((0, 1))
        scale = min(np.array([532, 392]) / np.maximum(high - low, .1))
        shift = np.array([302, 235]) - scale * (high + low) / 2
        depth = joints @ (forward * np.cos(pitch) + up * np.sin(pitch))
        background = np.full((480, 604, 3), PANEL, np.uint8)
        origin = joints[:, 0].mean(0)
        origin[1] = joints[:, 7:12, 1][:, [0, 1, 3, 4]].min()
        for axis in (0, 2):
            for i in range(-12, 13):
                ends = np.tile(origin, (2, 1))
                ends[:, axis] += i * .25
                ends[:, 2 - axis] += [-3, 3]
                a, b = ends @ axes * scale + shift
                cv2.line(background, MotionComparison._point(a), MotionComparison._point(b), (67, 51, 36), 1, cv2.LINE_AA)
        return background, projected * scale + shift, depth

    @staticmethod
    def _skeleton(view, projected, depth, i, times):
        for foot, colour in FEET:
            start = np.searchsorted(times, times[i] - .23)
            trail = np.rint(projected[start:i + 1, foot]).astype(np.int32)
            cv2.polylines(view, [trail], False, colour, 2, cv2.LINE_AA)
        xy = projected[i]
        for idx in np.argsort(depth[i]):
            if not idx:
                continue
            colour = LEFT if idx in (1, 4, 7, 10) else RIGHT if idx in (2, 5, 8, 11) else WHITE
            a, b = MotionComparison._point(xy[PARENTS[idx]]), MotionComparison._point(xy[idx])
            cv2.line(view, a, b, INK, 13, cv2.LINE_AA)
            cv2.line(view, a, b, colour, 8, cv2.LINE_AA)
            cv2.circle(view, b, 6 if idx != 15 else 16, colour, -1, cv2.LINE_AA)
            cv2.circle(view, b, 3, PANEL, -1, cv2.LINE_AA)

    @staticmethod
    def _fps(times, n):
        if times.shape != (n,) or n < 2 or not np.isfinite(times).all():
            raise ValueError("One time per frame required")
        dt = (times[-1] - times[0]) / (n - 1)
        if dt <= 0 or not np.allclose(np.diff(times), dt, atol=1e-6):
            raise ValueError("Comparison requires a uniform sample clock")
        return 1 / dt

    @staticmethod
    def _encode(images, fps, n, out, stem, note):
        movie = Path(out) / (stem + ".mp4")
        movie.parent.mkdir(exist_ok=True, parents=True)
        args = [os.environ.get("FFMPEG_BINARY", "ffmpeg"), "-hide_banner", "-loglevel", "error",
                "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", "1280x720", "-framerate",
                str(fps), "-i", "pipe:0", "-an", "-c:v", "libx264", "-preset", "veryfast",
                "-crf", "17", "-g", str(max(1, round(fps / 2))), "-pix_fmt", "yuv420p",
                "-movflags", "+faststart", str(movie)]
        with subprocess.Popen(args, stdin=subprocess.PIPE) as encoder:
            with encoder.stdin as pipe:
                for image in images:
                    pipe.write(image.tobytes())
            if encoder.wait():
                raise RuntimeError("ffmpeg could not write comparison.mp4")
        html = _PLAYER.replace("PLAYER_NOTE", note).replace("FPS_VALUE", repr(float(fps))).replace("FRAME_COUNT", str(n))
        movie.with_suffix(".html").write_text(
            html.replace("VIDEO_DATA", base64.b64encode(movie.read_bytes()).decode("ascii")), encoding="utf-8")

    @staticmethod
    def render(frames, times, joints, pixels, out, strike_side, *, title="BODY MOTION", model="SMPL-X"):
        """Write comparison.mp4 and its self-contained viewer, in original frame order."""
        out = Path(out)
        out.mkdir(exist_ok=True, parents=True)
        n = len(frames)
        times, joints, pixels = (np.asarray(v, dtype=float) for v in (times, joints, pixels))
        if (n < 2 or times.shape != (n,) or joints.shape != (n, 22, 3)
                or pixels.shape != (n, 22, 2) or strike_side not in ("left", "right")
                or not all(np.isfinite(v).all() for v in (times, joints, pixels))):
            raise ValueError("Expected finite, aligned frames and SMPL-X joints")
        fps = MotionComparison._fps(times, n)
        base = np.full((720, 1280, 3), INK, np.uint8)
        MotionComparison._text(base, title, 25, 38, WHITE, .8, 2)
        MotionComparison._text(base, "01   VIDEO    /    FITTED FOOT MARKERS", 26, 74, MUTED)
        MotionComparison._text(base, f"02   {model}    /    3D VIEW", 653, 74, MUTED)
        MotionComparison._text(base, "LEFT", 1102, 74, LEFT, .52, 2)
        MotionComparison._text(base, "RIGHT", 1180, 74, RIGHT, .52, 2)
        MotionComparison._text(base, "STRIKE   " + strike_side.upper(), 655, 38, LEFT if strike_side == "left" else RIGHT)
        background, projected, depth = MotionComparison._stage(joints)
        h, w = frames[0].shape[:2]
        k = min(604 / w, 480 / h)
        width, height = max(1, round(k * w)), max(1, round(k * h))
        x, y = 25 + (604 - width) // 2, 89 + (480 - height) // 2
        base[89:569, 25:629] = PANEL
        # Vertical displacement chart uses one common scale for both feet and pelvis.
        MotionComparison._text(base, "HEIGHT", 25, 610, MUTED, .47)
        xs = np.linspace(128, 1245, n).round().astype(np.int32)
        alt = joints[:, :, 1] - joints[:, [10, 11], 1].min()
        ys = np.rint(682 - 91 * alt / max(.1, alt[:, [0, 10, 11]].max())).astype(np.int32)
        for row in [591, 637, 682]:
            cv2.line(base, (128, row), (1245, row), GRID)
        for j, colour, name, row in [(0, WHITE, "HIP", 634), (10, LEFT, "LEFT", 657), (11, RIGHT, "RIGHT", 680)]:
            MotionComparison._text(base, name, 25, row, colour, .48)
            cv2.polylines(base, [np.stack([xs, ys[:, j]], axis=1)], False, colour, 2, cv2.LINE_AA)
        def images():
            for i, raw in enumerate(frames):
                if raw.shape != (h, w, 3) or raw.dtype != np.uint8:
                    raise ValueError("Expected consistent uint8 BGR video frames")
                image = base.copy()
                left = image[y:y + height, x:x + width]
                left[:] = cv2.resize(raw, (width, height), interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_LINEAR)
                for foot, colour in FEET:
                    pos = pixels[i, foot] * [width / w, height / h]
                    if 0 <= pos[0] < width and 0 <= pos[1] < height:
                        cv2.circle(left, MotionComparison._point(pos), 8, INK, 4, cv2.LINE_AA)
                        cv2.circle(left, MotionComparison._point(pos), 8, colour, 2, cv2.LINE_AA)
                right = image[89:569, 652:1256]
                right[:] = background
                MotionComparison._skeleton(right, projected, depth, i, times)
                MotionComparison._text(image, f"{i+1:04d} / {n:04d}      {times[i]-times[0]:.3f} s", 993, 38)
                cv2.line(image, (xs[i], 583), (xs[i], 696), WHITE, 2)
                yield image
        note = ("영상 속 고리는 추정한 발의 위치입니다. <b>왼발</b>과 <strong>오른발</strong>은 출연자 기준입니다. "
                "아래 선은 골반과 두 발의 추정 높이입니다. 빠르게 회전하는 구간은 원본과 대조하세요.")
        MotionComparison._encode(images(), fps, n, out, "comparison", note)

    @staticmethod
    def trial(source, network, physics, times, out, *, frames=None,
              strike_side="right", title="BODY MOTION"):
        """Compare 15-body frames at the caller's sample times. No implicit time warp."""
        times = np.asarray(times, dtype=float)
        n = len(times)
        fps = MotionComparison._fps(times, n)
        if strike_side not in ("left", "right") or (frames is not None and len(frames) != n):
            raise ValueError("Expected a finishing side and aligned frame counts")
        data = np.asarray([source, network, physics], dtype=float)
        if data.shape != (3, n, 105) or not np.isfinite(data).all():
            raise ValueError("Expected three finite, aligned N x 105 arrays")
        xyz = data.reshape(3, n, 15, 7)[..., :3].copy()
        if strike_side == "left":
            # Reverse the strike-side canonicalization made by CapsuleRig.
            xyz[..., 2] *= -1
            xyz = xyz[:, :, [0, 1, 2, 6, 7, 8, 3, 4, 5, 12, 13, 14, 9, 10, 11]]
        errors = np.linalg.norm(xyz[1:] - xyz[:1], axis=-1) * 100
        # Fixed oblique projection at one shared scale, including horizontal travel.
        yaw = np.deg2rad(23)
        xy = xyz @ np.array([[np.cos(yaw), .15*np.sin(yaw)], [0, -1],
                             [-np.sin(yaw), .15*np.cos(yaw)]])
        low, high = xy.min((0, 1, 2)), xy.max((0, 1, 2))
        scale = min(np.array([352, 430]) / np.maximum(.1, high - low))
        centers = np.rint((xy - (low + high) / 2) * scale + [200, 240]).astype(np.int32)
        template = np.full((720, 1280, 3), INK, np.uint8)
        text = MotionComparison._text
        text(template, title, 24, 40, WHITE, .82, 2)
        text(template, "LEFT", 528, 40, LEFT, .55, 2)
        text(template, "RIGHT", 617, 40, RIGHT, .55, 2)
        labels = ("VIDEO" if frames is not None else "SOURCE", "NETWORK", "PHYSICS")
        for j, label in enumerate(labels):
            x = 20 + j * 420
            text(template, f"0{j+1}   {label}", x, 85, WHITE, .68, 2)
            template[103:583, x:x+400] = PANEL
            if j:
                text(template, "MEAN BODY ERROR    /    cm", x, 615, MUTED)
        text(template, "REFERENCE   /   15 BODIES", 20, 615, MUTED)
        text(template, "SOURCE CLIP", 20, 653, WHITE, .67, 2)

        def images():
            for i in range(n):
                image = template.copy()
                text(image, f"{i+1:04d} / {n:04d}      {times[i]-times[0]:.3f} s", 992, 40)
                for j in range(3):
                    x = 20 + j * 420
                    view = image[103:583, x:x+400]
                    if j == 0 and frames is not None:
                        raw = frames[i]
                        if raw.ndim != 3 or raw.shape[2] != 3 or raw.dtype != np.uint8:
                            raise ValueError("Expected BGR uint8 video frames")
                        h, w = raw.shape[:2]
                        ratio = min(400/w, 480/h)
                        a, b = max(1, round(w*ratio)), max(1, round(h*ratio))
                        ox, oy = (400-a)//2, (480-b)//2
                        view[oy:oy+b, ox:ox+a] = cv2.resize(raw, (a, b), interpolation=cv2.INTER_AREA)
                        continue
                    # The grey outline is the exact same-time retargeted reference.
                    for layer in ([0, j] if j else [0]):
                        points = centers[layer, i]
                        for path, tint in [([0, 1, 2], WHITE), ([1, 9, 10, 11], WHITE),
                                           ([1, 12, 13, 14], WHITE), ([0, 3, 4, 5], RIGHT),
                                           ([0, 6, 7, 8], LEFT)]:
                            c = tint if layer == j else MUTED
                            cv2.polylines(view, [points[path]], False, c, 8 if layer == j else 2, cv2.LINE_AA)
                            cv2.circle(view, tuple(points[path[-1]]), 15 if path[-1] == 2 else 6,
                                       c, -1 if layer == j else 1, cv2.LINE_AA)
                    if j:
                        text(image, f"{errors[j-1,i].mean():.2f}", x, 653, WHITE, .76, 2)
                cv2.line(image, (20, 690), (1260, 690), GRID, 5)
                cv2.line(image, (20, 690), (20+round(i/(n-1)*1240), 690), LEFT, 5)
                yield image

        note = ("회색 윤곽은 같은 시각의 원본 클립입니다. <b>왼발</b>과 <strong>오른발</strong>은 출연자 기준입니다. "
                "수치는 해당 프레임의 15개 강체 중심과 원본 클립 사이 평균 거리(cm)입니다.")
        MotionComparison._encode(images(), fps, n, out, "trial", note)
        return dict(network_cm=float(errors[0].mean()), physics_cm=float(errors[1].mean()))


_PLAYER = """<!doctype html><html lang="ko"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>동작 비교</title>
<style>
body{background:#0d151e;color:#eef4ff;font:16px/1.6 system-ui,sans-serif;margin:2vw auto;padding:0 3%;max-width:1280px;word-break:keep-all}
h1{font-size:1.35rem}video,input{width:100%;accent-color:#ffb954}video{display:block;margin-bottom:14px}
nav{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0}
button,select{background:#20334b;border:1px solid #43566d;border-radius:8px;color:white;font:inherit;padding:6px 12px;cursor:pointer}
#play{background:#ffb954;color:#122031;font-weight:bold}p{color:#b3c6db;font-size:.92rem}b{color:#4bdccc}strong{color:#ffb954}output{margin-left:auto}
</style>
<h1>동작 비교</h1>
<video muted playsinline preload="auto" src="data:video/mp4;base64,VIDEO_DATA"></video>
<input type="range" id="seek" min="0" value="0" aria-label="프레임">
<nav><button id="play">재생</button><button id="prev">◀ 이전</button><button id="next">다음 ▶</button>
<select aria-label="재생 속도"><option value=".125">⅛배속</option><option value=".25" selected>¼배속</option>
<option value=".5">½배속</option><option value="1">1배속</option></select><output></output></nav>
<p>PLAYER_NOTE</p>
<p>Space 재생·정지　← → 한 프레임　·　이 파일에는 선택한 영상 구간이 포함됩니다.</p>
<script>
const fps=FPS_VALUE, count=FRAME_COUNT, video=document.querySelector('video'), seek=document.querySelector('#seek');
const play=document.querySelector('#play'),rate=document.querySelector('select'),output=document.querySelector('output');
seek.max=count-1;
function show(i){seek.value=i;output.value=(i+1)+' / '+count+' F';}
function refresh(){if(!video.seeking)show(Math.min(count-1,Math.floor(video.currentTime*fps+.0001)))}
function go(i){video.pause();i=Math.max(0,Math.min(count-1,i));show(i);video.currentTime=(i+.1)/fps}
function toggle(){if(video.paused){video.playbackRate=Number(rate.value);video.play()}else video.pause()}
play.onclick=toggle;video.onclick=toggle;seek.oninput=()=>go(Number(seek.value));
document.querySelector('#prev').onclick=()=>go(Number(seek.value)-1);
document.querySelector('#next').onclick=()=>go(Number(seek.value)+1);
rate.onchange=()=>video.playbackRate=Number(rate.value);
video.onplay=()=>{play.textContent='정지';loop()};video.onpause=()=>{play.textContent='재생';refresh()};
function loop(){if(!video.paused){refresh();requestAnimationFrame(loop)}}
video.onseeked=refresh;
document.onkeydown=e=>{if(e.target===rate)return;
if(e.code==='Space'){e.preventDefault();toggle()}
if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();go(Number(seek.value)+(e.key==='ArrowLeft'?-1:1))}};
show(0)
</script></html>"""
