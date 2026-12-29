"""MediaPipe to a 22-joint body for one fixed-camera take. No face or hand mesh."""

import numpy as np
from scipy.spatial.transform import Rotation

# SMPL-X pelvis through wrists. Facial joints and fingers are descendants.
PARENTS = (-1, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 12, 13, 14, 16, 17, 18, 19)
BODY = [1, 2, 4, 5, 7, 8, 10, 11, 16, 17, 18, 19, 20, 21, 15]
MP = [23, 24, 25, 26, 27, 28, 31, 32, 11, 12, 13, 14, 15, 16, 0]


NAMES = "hips left_leg right_leg spine_1 left_knee right_knee spine_2 left_foot right_foot spine_3 left_toe_base right_toe_base neck left_shoulder right_shoulder head left_arm right_arm left_elbow right_elbow left_hand right_hand".split()


class BodyMotion:
    @staticmethod
    def clean(world, pixels, scores, times, required=MP):
        if (
            len(times) < 3
            or not np.isfinite(times).all()
            or (np.diff(times) <= 0).any()
            or not np.allclose(np.diff(times), np.median(np.diff(times)), rtol=1e-4, atol=1e-7)
            or not {11, 12, 23, 24} <= set(required) <= set(MP)
        ):
            raise ValueError("어깨와 골반 및 등간격 시간 필요")
        if not all(np.isfinite(x).all() for x in (world, pixels, scores)):
            raise ValueError("유효하지 않은 영상 관절 좌표입니다.")
        for j in MP:
            ok = scores[:, j] >= 0.4
            gaps = np.diff(np.flatnonzero(np.r_[True, ok, True])) - 1
            if j in required and (
                ok.mean() < 0.7 or gaps.max(initial=0) * np.median(np.diff(times)) > 0.25 + 1e-8
            ):
                raise ValueError(
                    f"랜드마크 {j} 추적 불안정. 발과 몸통이 가리지 않는 전신 영상을 사용하세요."
                )
            BodyMotion.interpolate(world, pixels, scores, times, j, ok)

    @staticmethod
    def interpolate(world, pixels, scores, times, j, ok):
        """Fill coordinates for initialization. Filled points have zero weight."""
        if ok.any():
            for a in (world, pixels):
                for c in range(a.shape[-1]):
                    a[~ok, j, c] = np.interp(times[~ok], times[ok], a[ok, j, c])
        scores[~ok, j] = 0

    @staticmethod
    def rest_joints(path):
        # Read numeric arrays only. No pickle, executable model or mesh export.
        with np.load(path, allow_pickle=False) as data:
            vertices = data["v_template"]
            regressor = data["J_regressor"]
            parent = data["kintree_table"][0]
            if (
                vertices.shape != (10475, 3)
                or regressor.shape != (55, 10475)
                or tuple(parent[1:22]) != PARENTS[1:]
            ):
                raise ValueError("공식 SMPL-X neutral NPZ의 관절 구조와 다릅니다.")
            rest = regressor[:22] @ vertices
        if (
            not np.isfinite(rest).all()
            or not 0.2 < np.linalg.norm(rest[4] - rest[7]) < 0.7
        ):
            raise ValueError("SMPL-X 관절 단위 또는 값이 올바르지 않습니다.")
        return rest

    @staticmethod
    def rotations(vec):
        import torch

        # Exponential map with a finite derivative at the zero pose.
        a, b, c = vec.unbind(-1)
        z = torch.zeros_like(a)
        k = torch.stack((z, -c, b, c, z, -a, -b, a, z), -1).reshape(
            *vec.shape[:-1], 3, 3
        )
        angle = torch.linalg.vector_norm(vec, dim=-1)[..., None, None]
        return (
            torch.eye(3, device=vec.device, dtype=vec.dtype)
            + torch.sinc(angle / torch.pi) * k
            + 0.5 * torch.sinc(angle / (2 * torch.pi)).square() * (k @ k)
        )

    @staticmethod
    def forward(rest, rot):
        # Identical joint-centre kinematics to neutral SMPL-X before surface skinning.
        import torch

        pos = [torch.zeros_like(rot[:, 0, :, 0])]
        orient = [rot[:, 0]]
        for i, parent in enumerate(PARENTS[1:], 1):
            pos.append(pos[parent] + orient[parent] @ (rest[i] - rest[parent]))
            orient.append(orient[parent] @ rot[:, i])
        return torch.stack(pos, 1)

    @staticmethod
    def unit(v):
        return v / np.maximum(1e-6, np.linalg.norm(v, axis=-1, keepdims=True))

    @staticmethod
    def fit(
        rest,
        world,
        pixels,
        confidence,
        times,
        device,
        steps=250,
        *,
        delta=None,
        arm_angle=1.1,
    ):
        import torch

        # Camera frame: +X screen right, +Y up, +Z toward viewer.
        x = BodyMotion.unit(world[:, 23] - world[:, 24])
        up = world[:, [11, 12]].mean(1) - world[:, [23, 24]].mean(1)
        z = BodyMotion.unit(np.cross(x, up))
        axes = np.stack((x, np.cross(z, x), z), axis=-1)
        valid = np.linalg.det(axes) > 0.5
        if valid.sum() < 2:
            raise ValueError("골반 방향을 확인할 수 없습니다.")
        axes[~valid] = axes[valid][0]
        tensor = lambda a: torch.as_tensor(a, dtype=torch.float32, device=device)
        orientation = tensor(Rotation.from_matrix(axes).as_rotvec())
        # Optimize small rotation increments so crossing +/- pi has no discontinuity.
        basis = BodyMotion.rotations(orientation)
        n = len(times)
        pose = torch.zeros(n, 22, 3, device=device)
        pose[:, 16, 2], pose[:, 17, 2] = -arm_angle, arm_angle
        pose.requires_grad_()
        origin = pixels[:, [23, 24]].mean(1)
        # One scale for the entire take preserves take-off and flight in screen Y.
        spans = []
        for i, j in ((23, 25), (24, 26), (25, 27), (26, 28), (11, 23), (12, 24)):
            length = np.linalg.norm(rest[BODY[MP.index(i)]] - rest[BODY[MP.index(j)]])
            mask = (confidence[:, i] > 0.5) & (confidence[:, j] > 0.5)
            spans.extend(
                np.linalg.norm(pixels[mask, i] - pixels[mask, j], axis=1) / length
            )
        if not spans or np.median(spans) < 10:
            raise ValueError(
                "선수 크기 추정 실패. 전신이 크게 보이는 구간을 선택하세요."
            )
        initial = float(np.percentile(spans, 75))
        base = tensor(rest)
        start = tensor(origin[0])
        flip = tensor([1, -1])
        center = tensor(origin)
        offset = torch.zeros(n, 2, device=device, requires_grad=True)
        log_scale = torch.zeros((), device=device, requires_grad=True)
        target = tensor(world[:, MP] - world[:, [23, 24]].mean(1, keepdims=True))
        observed = tensor(pixels[:, MP])
        weights = tensor(confidence[:, MP]).square()
        weights[:, [6, 7, 14]] *= 0.45  # toe end and nose are proxies for joint centres
        params = [pose, offset, log_scale]
        if delta is not None:
            delta = tensor(delta)
            shape = torch.zeros(len(delta), device=device, requires_grad=True)
            params.append(shape)
        optimizer = torch.optim.Adam(params, lr=0.045)
        dt = 1.0 / (30 * np.median(np.diff(times)))

        def evaluate():
            local = BodyMotion.rotations(pose)
            rot = torch.cat(((local[:, 0] @ basis)[:, None], local[:, 1:]), dim=1)
            joints = BodyMotion.forward(
                base if delta is None else base + (shape @ delta).reshape(22, 3), rot
            )
            scale = initial * log_scale.exp()
            root_xy = (center - start) * flip / scale + offset
            projected = start + (joints[:, :, :2] + root_xy[:, None]) * flip * scale
            return rot, joints, root_xy, projected, scale

        for step in range(steps):
            if step == steps * 4 // 5:
                optimizer.param_groups[0]["lr"] *= 0.2
            optimizer.zero_grad()
            rot, joints, root, projected, scale = evaluate()
            reprojection = (projected[:, BODY] - observed) / initial
            error3 = (joints[:, BODY] - target) * tensor([1, 1, 0.65])
            loss = (
                weights
                * (
                    reprojection.square().sum(-1)
                    + 0.35 * error3.square().sum(-1)
                    + 0.0004
                ).sqrt()
            ).mean()
            smooth = (torch.diff(rot, n=2, dim=0) * dt**2).abs().mean()
            loss = (
                loss
                + 0.045 * smooth
                + 0.04 * (torch.diff(root, n=2, dim=0) * dt**2).abs().mean()
                + 0.012 * pose.square().mean()
                + 0.03 * log_scale.square()
                + 0.12 * offset.square().mean()
            )
            if delta is not None:
                loss = loss + 0.00025 * shape.square().sum()
            loss.backward()
            optimizer.step()

        with torch.no_grad():
            rot, xyz, root, uv, scale = evaluate()
            # Depth of the pelvis is unobservable with a fixed weak-perspective camera.
            xyz[:, :, :2] += root[:, None]
            xyz[:, :, 1] -= torch.quantile(xyz[:, [7, 8, 10, 11], 1], 0.02)
            if not torch.isfinite(xyz).all():
                raise ValueError("관절 피팅 결과에 유효하지 않은 값이 있습니다.")
            aa = (
                Rotation.from_matrix(rot.cpu().numpy().reshape(-1, 3, 3))
                .as_rotvec()
                .reshape(n, 22, 3)
            )
            output = xyz.cpu().numpy()
            if delta is not None:
                rest = (base + (shape @ delta).reshape(22, 3)).cpu().numpy()
            return dict(
                rest=rest,
                **({"shape": shape.cpu().numpy()} if delta is not None else {}),
                joints=output,
                pixels=uv.cpu().numpy(),
                global_orient=aa[:, 0],
                body_pose=aa[:, 1:].reshape(n, 63),
                transl=output[:, 0] - rest[0],
                pixels_per_meter=float(scale),
            )

    @staticmethod
    def matrix(x):
        return (
            Rotation.from_rotvec(x.reshape(-1, 3)).as_matrix().reshape(x.shape + (3,))
        )

    @staticmethod
    def rv(x):
        return (
            Rotation.from_matrix(x.reshape(-1, 3, 3)).as_rotvec().reshape(x.shape[:-1])
        )

    @staticmethod
    def inv(x):
        return x.swapaxes(-2, -1)

    @staticmethod
    def fk(rest, r, t, parents=PARENTS):
        w = np.empty_like(r)
        pos = np.empty(r.shape[:-1])
        for j, k in enumerate(parents):
            w[:, j] = r[:, j] if k < 0 else w[:, k] @ r[:, j]
            pos[:, j] = (
                rest[0] + t if k < 0 else pos[:, k] + w[:, k] @ (rest[j] - rest[k])
            )
        return pos

    @staticmethod
    def two_bone(rest, r, trans, target):
        """Independent frame diagnostic. Preserve target foot orientation, no contact pin or smoothing."""
        r = r.copy()
        before = BodyMotion.fk(rest, r, trans)
        world = []
        for i, k in enumerate(PARENTS):
            world.append(r[:, i] if k < 0 else world[k] @ r[:, i])

        def normalize(a):
            return a / np.maximum(np.linalg.norm(a, axis=-1, keepdims=True), 1e-10)

        def align(a, b):
            a, b = normalize(a), normalize(b)
            v = np.cross(a, b)
            si = np.linalg.norm(v, axis=-1, keepdims=True)
            c = (a * b).sum(-1, keepdims=True)
            axis = np.where(
                (si < 1e-9) & (c < 0),
                normalize(np.cross(a, np.eye(3)[np.argmin(abs(a), axis=1)])),
                normalize(v),
            )
            return BodyMotion.matrix(axis * np.arctan2(si, c))

        for h, k, a in [(1, 4, 7), (2, 5, 8)]:
            l = np.linalg.norm(rest[k] - rest[h])
            m = np.linalg.norm(rest[a] - rest[k])
            ray = target[:, a] - before[:, h]
            d = np.clip(
                np.linalg.norm(ray, axis=-1, keepdims=True),
                abs(l - m) + 1e-6,
                l + m - 1e-6,
            )
            axis = normalize(
                np.where(
                    np.linalg.norm(ray, axis=1, keepdims=True) < 1e-9,
                    before[:, k] - before[:, h],
                    ray,
                )
            )
            t = (l * l - m * m + d * d) / (2 * d)
            bend = target[:, k] - target[:, h]
            bend = normalize(bend - axis * (axis * bend).sum(-1, keepdims=True))
            bend = np.where(
                np.linalg.norm(bend, axis=1, keepdims=True) < 1e-7,
                normalize(np.cross(axis, np.eye(3)[np.argmin(abs(axis), axis=1)])),
                bend,
            )
            top = axis * t + bend * np.sqrt(np.maximum(0, l * l - t * t))
            low = axis * d - top
            upper = align(before[:, k] - before[:, h], top) @ world[h]
            lower = align(before[:, a] - before[:, k], low) @ world[k]
            r[:, h] = BodyMotion.inv(world[0]) @ upper
            r[:, k] = BodyMotion.inv(upper) @ lower
            r[:, a] = BodyMotion.inv(lower) @ world[a]
        return r


class PoseBridge:
    def __init__(self, gnm, rest, identity=None):
        self.rest = np.asarray(rest, dtype=float)[:22]
        if self.rest.shape != (22, 3) or not np.isfinite(self.rest).all():
            raise ValueError("기준 골격 오류")
        z = gnm
        if str(z["rotation_frame"]) != "bone_aligned":
            raise ValueError("GNM 회전축 오류")
        self.sel = [list(z["joint_names"]).index(n) for n in NAMES]
        self.parents = z["joint_parent_indices"].tolist()
        if [
            self.sel.index(i) if i >= 0 else -1
            for i in np.array(self.parents)[self.sel]
        ] != list(PARENTS):
            raise ValueError("관절 계층 오류")
        self.B = Rotation.from_matrix(
            z["bone_aligned_template_joint_orientations"].astype(float)
        ).as_matrix()
        self.identity = np.zeros(352) if identity is None else identity
        self.rest64 = z["template_joint_positions"] + np.einsum(
            "i,ijk->jk", self.identity, z["joint_identity_basis"]
        )
        self.g = self.rest64[self.sel]
        # Minimal bind correction for single-child segments. Retain root/branch orientation.
        self.Q = np.tile(np.eye(3), (22, 1, 1))
        for j in range(22):
            if PARENTS.count(j) != 1:
                continue
            k = PARENTS.index(j)
            a, b = [r[k] - r[j] for r in (self.rest, self.g)]
            self.Q[j] = Rotation.align_vectors(a[None], b[None])[0].as_matrix()
        self.H = np.array([self.Q[k] if k >= 0 else np.eye(3) for k in PARENTS])

    def pack(self, local, trans, extra=None):
        bone = np.zeros((len(local), 64, 3)) if extra is None else extra.copy()
        b = self.B[self.sel]
        bone[:, self.sel] = BodyMotion.rv(BodyMotion.inv(b) @ local @ b)
        return dict(
            rotations=bone, translation=trans.copy(), identity=self.identity.copy()
        )

    def unpack(self, g):
        b = self.B[self.sel]
        return b @ BodyMotion.matrix(g["rotations"][:, self.sel]) @ BodyMotion.inv(b)

    def to_gnm(self, s):
        x = np.concatenate(
            [
                s["global_orient"][:, None],
                s["body_pose"].reshape(len(s["transl"]), -1, 3),
            ],
            axis=1,
        )
        if x.shape[1] not in [22, 24]:
            raise ValueError("expected 63 or 69 body values")
        local = BodyMotion.inv(self.H) @ BodyMotion.matrix(x[:, :22]) @ self.Q
        g = self.pack(local, s["transl"] + self.rest[0] - self.g[0], s.get("gnm_extra"))
        if x.shape[1] == 24:
            g["smpl_end"] = x[:, 22:].copy()
        if "times" in s:
            g["times"] = s["times"].copy()
        return g

    def to_smpl(self, g):
        a = BodyMotion.rv(self.H @ self.unpack(g) @ BodyMotion.inv(self.Q))
        if "smpl_end" in g:
            a = np.concatenate([a, g["smpl_end"]], axis=1)
        extra = g["rotations"].copy()
        extra[:, self.sel] = 0
        return dict(
            global_orient=a[:, 0],
            body_pose=a[:, 1:].reshape(len(a), -1),
            transl=g["translation"] + self.g[0] - self.rest[0],
            gnm_extra=extra,
            **({"times": g["times"].copy()} if "times" in g else {}),
        )

    def forward_gnm(self, g):
        return BodyMotion.fk(
            self.rest64,
            self.B @ BodyMotion.matrix(g["rotations"]) @ BodyMotion.inv(self.B),
            g["translation"],
            self.parents,
        )

    def fit_gnm(self, z, world, pixels, scores, times, device, steps=250):
        if not all(n.startswith("skel_") for n in z["identity_names"][:61]):
            raise ValueError("GNM skeletal basis")
        mapping = z["skeletal_pca_mapping"]
        delta = mapping @ z["joint_identity_basis"][:61, self.sel].reshape(61, -1)
        result = BodyMotion.fit(
            z["template_joint_positions"][self.sel],
            world,
            pixels,
            scores,
            times,
            device,
            steps,
            delta=delta,
            arm_angle=0.30,
        )
        identity = np.zeros(352)
        identity[:61] = result["shape"] @ mapping
        fitted = PoseBridge(z, self.rest, identity)
        rot = BodyMotion.matrix(
            np.c_[result["global_orient"], result["body_pose"]].reshape(-1, 22, 3)
        )
        native = fitted.pack(rot, result["joints"][:, 0] - fitted.g[0])
        native["times"] = times.copy()
        return result, native

    def retarget(self, g):
        if not np.array_equal(g["identity"], self.identity):
            raise ValueError("GNM identity 불일치")
        target = self.forward_gnm(g)[:, self.sel]
        s = self.to_smpl(g)
        r = BodyMotion.matrix(
            np.c_[s["global_orient"], s["body_pose"][:, :63]].reshape(-1, 22, 3)
        )
        fixed = BodyMotion.two_bone(self.rest, r, s["transl"], target)
        return BodyMotion.fk(self.rest, fixed, s["transl"])
