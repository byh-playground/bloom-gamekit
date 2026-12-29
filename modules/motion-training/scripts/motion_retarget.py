"""Retarget an upward-Y, camera-relative 22-joint take to a 15-capsule body."""
from dataclasses import dataclass

import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.spatial.transform import Rotation

UP = np.array([0.0, 1.0, 0.0])


@dataclass(frozen=True)
class CapsuleRig:
    """Dimensions in metres. The default preset matches BLOOM's 15-body rig."""
    height: float = 0.96
    thigh: float = 0.47
    shin: float = 0.47
    foot: float = 0.18
    arm: float = 0.29
    forearm: float = 0.26
    glove: float = np.hypot(0.065, 0.062)
    spine: float = 0.48
    head: float = 0.27
    hip_offset: float = 0.1
    shoulder_drop: float = 0.05
    shoulder_offset: float = 0.19
    ankle_height: float = 0.049

    def __post_init__(self):
        if not all(np.isfinite(v) and v > 0 for v in vars(self).values()):
            raise ValueError("Expected positive finite rig dimensions")

    @staticmethod
    def _unit(v):
        length = np.linalg.norm(v, axis=-1, keepdims=True)
        if np.any(length < 1e-7):
            raise ValueError("Degenerate joint direction; inspect the fitted SMPL-X sequence.")
        return v / length

    @staticmethod
    def _basis(up, right):
        """Make an orthonormal local frame with +X forward and +Z right."""
        y = CapsuleRig._unit(up)
        x = CapsuleRig._unit(np.cross(y, right))
        return np.stack((x, y, np.cross(x, y)), axis=-1)

    @staticmethod
    def _limb_rotation(axes):
        # A capsule has no observable roll. Transport the prior transverse axis
        # along the limb so a straight leg pointing down cannot flip at -Y.
        x = np.eye(3)[np.argmin(np.abs(axes[0]))]
        out = np.empty((len(axes), 3, 3))
        for i, y in enumerate(axes):
            if abs(x @ y) > 0.999:
                x = np.eye(3)[np.argmin(np.abs(y))]
            z = CapsuleRig._unit(np.cross(x, y))
            x = np.cross(y, z)
            out[i] = np.stack((x, y, z), axis=-1)
        return out


    def make_clip(self, joints, times, strike_side, impact_s=None, *, clip_id, lift=None, effector=5):
        """Return one GameKit motion-training clip. The selected side becomes game +Z."""
        if not isinstance(clip_id, str) or not clip_id.strip():
            raise ValueError("clip_id required")
        xyz = np.asarray(joints, dtype=np.float64)
        t = np.asarray(times, dtype=np.float64)
        if strike_side not in ("left", "right"):
            raise ValueError("strike_side must be left or right")
        if t.ndim != 1 or len(t) < 3 or xyz.shape != (len(t), 22, 3):
            raise ValueError("Expected N x 22 x 3 SMPL-X joints and N timestamps, N >= 3")
        if not np.isfinite(xyz).all() or not np.isfinite(t).all() or np.any(np.diff(t) <= 0):
            raise ValueError("Joints must be finite and timestamps strictly increasing")

        # Turn the entire take once, preserving yaw changes and the flight arc.
        # The short initial stance determines the sagittal plane.
        start = xyz[t <= t[0] + min(0.1, (t[-1] - t[0]) / 10)]
        side = np.median(start[:, 2] - start[:, 1], axis=0)
        xyz = (xyz - xyz[0, 0]) @ self._basis(UP, side)
        right, left = (2, 5, 8, 11, 17, 19, 21), (1, 4, 7, 10, 16, 18, 20)
        if strike_side == "left":
            xyz[:, :, 2] *= -1
            right, left = left, right

        # Match overall translation scale to game legs. Do not root-center each
        # frame: doing so would remove the very jump this sequence is capturing.
        lengths = [np.linalg.norm(xyz[:, hip] - xyz[:, knee], axis=1)
                   + np.linalg.norm(xyz[:, knee] - xyz[:, ankle], axis=1)
                   for hip, knee, ankle, *_ in (right, left)]
        scale = float(np.median(lengths))
        if scale < 1e-6:
            raise ValueError("Invalid leg length")
        j = PchipInterpolator(t, xyz, axis=0)(np.linspace(t[0], t[-1], 101))
        base = j[:, 0] * ((self.thigh + self.shin) / scale)
        turn = self._basis(np.broadcast_to(UP, base.shape), j[:, right[0]] - j[:, left[0]])
        chest = self._basis(j[:, 12] - j[:, 0], j[:, right[4]] - j[:, left[4]])
        head = self._basis(j[:, 15] - j[:, 12], chest[:, :, 2])
        bodies = []

        def add(center, rotation):
            quat = Rotation.from_matrix(rotation).as_quat()
            # Antipodal quaternions encode one orientation but jump in PCA space.
            signs = np.where((quat[1:] * quat[:-1]).sum(axis=1) < 0, -1, 1)
            quat[1:] *= np.cumprod(signs)[:, None]
            bodies.append(np.column_stack((center, quat)))

        def bone(origin, direction, length):
            axis = self._unit(direction)
            delta = length * axis
            add(origin + delta / 2, self._limb_rotation(axis))
            return origin + delta

        add(base, turn)
        top = base + self.spine * chest[:, :, 1]
        add((base + top) / 2, chest)
        add(top + self.head / 2 * head[:, :, 1], head)
        soles = []
        for sign, (hip, knee, ankle, toe, *_) in ((1, right), (-1, left)):
            h = base + sign * self.hip_offset * turn[:, :, 2]
            k = bone(h, j[:, knee] - j[:, hip], self.thigh)
            a = bone(k, j[:, ankle] - j[:, knee], self.shin)
            tip = bone(a, j[:, toe] - j[:, ankle], self.foot)
            soles.append(np.minimum(a[:, 1], tip[:, 1]))
        for sign, (*_, shoulder, elbow, wrist) in ((1, right), (-1, left)):
            s = top - self.shoulder_drop * chest[:, :, 1] + sign * self.shoulder_offset * chest[:, :, 2]
            e = bone(s, j[:, elbow] - j[:, shoulder], self.arm)
            forearm = j[:, wrist] - j[:, elbow]
            w = bone(e, forearm, self.forearm)
            # The 22-joint input ends at the wrists. Extrapolate the glove axis.
            bone(w, forearm, self.glove)

        frames = np.stack(bodies, axis=1)
        # A single floor offset, using the game's resting ankle height. Avoid
        # pinning either support foot during cross-over or a two-foot flight.
        frames[:, :, 1] += self.ankle_height - np.min(soles)
        if lift is not None:
            # A single translation of the whole rig preserves limb lengths.
            lift = np.asarray(lift, dtype=float)
            if lift.shape != t.shape or not np.isfinite(lift).all() or (lift < 0).any():
                raise ValueError("Expected one nonnegative sole height per input frame")
            clearance = np.interp(np.linspace(t[0], t[-1], 101), t, lift)
            frames[:, :, 1] += (clearance - (np.minimum(*soles) - np.min(soles)))[:, None]
        if effector not in (5, 11):
            raise ValueError('Expected foot (5) or hand (11)')
        target = frames[:, effector, :3]
        if impact_s is not None and not t[0] <= impact_s <= t[-1]:
            raise ValueError("타격 시점이 추출 구간을 벗어납니다.")
        index = (np.argmax(target[:, 1 if effector == 5 else 0]) if impact_s is None else
                 np.argmin(np.abs(np.linspace(t[0], t[-1], 101) - impact_s)))
        goal = target[index].copy()
        goal[1] -= self.height
        return {
            "id": clip_id,
            "durationMs": float((t[-1] - t[0]) * 1000),
            "goal": goal.tolist(),
            "frames": frames.reshape(101, 105).tolist(),
        }
