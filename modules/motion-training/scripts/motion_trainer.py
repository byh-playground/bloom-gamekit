"""Offline PCA pose code and fully trained tanh networks. Requires NumPy."""
import os
os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np


def fit(x, y, width, steps, rng):
    if (x.ndim != 2 or y.ndim != 2 or not len(x) or len(x) != len(y) or
            min(width, steps, x.shape[1], y.shape[1]) < 1 or not np.isfinite(x).all() or not np.isfinite(y).all()):
        raise ValueError("Invalid supervised rows")
    mean = x.mean(0)
    scale = np.maximum(x.std(0), .0001)
    x = (x - mean) / scale
    w = rng.normal(0, .35 / np.sqrt(x.shape[1]), (x.shape[1], width))
    b = rng.normal(0, .3, width)
    v = rng.normal(0, .2, (width, y.shape[1]))
    a = y.mean(0)
    params = [w, b, v, a]
    moment = [np.zeros_like(p) for p in params]
    variance = [np.zeros_like(p) for p in params]
    for t in range(1, steps + 1):
        idx = rng.integers(len(x), size=192)
        inputs = x[idx]
        h = np.tanh(inputs @ w + b)
        d = (h @ v + a - y[idx]) / len(idx)
        g = (d @ v.T) * (1 - h * h)
        lr = .006 * (.04 + .96 * (1 - t / steps)**1.2)
        for p, m, s, grad in zip(params, moment, variance,
                                [inputs.T @ g, g.sum(0), h.T @ d, d.sum(0)]):
            m *= .9
            m += .1 * grad
            s *= .999
            s += .001 * grad**2
            p -= lr * m / (np.sqrt(s) + 1e-8)
    return {k: val.round(7).tolist() for k, val in
            dict(mean=mean, scale=scale, hidden=np.c_[w.T, b], weights=np.c_[v.T, a]).items()}


def train_latent(data, width, steps, *, query_size, condition_size, pose_size, latent_size, seed=712, jitter=.042):
    """Rows: query, score, entry pose, condition, previous pose, next pose."""
    dims = [query_size, condition_size, pose_size, latent_size, steps, width]
    if not all(isinstance(d, int) and d > 0 for d in dims) or latent_size > pose_size:
        raise ValueError("Invalid dimensions")
    data = np.asarray(data, dtype=float)
    cuts = np.cumsum([query_size, 1, pose_size, condition_size, pose_size])
    if data.ndim != 2 or data.shape[1] != cuts[-1] + pose_size or len(data) < latent_size or not np.isfinite(data).all():
        raise ValueError("Invalid latent rows")
    rng = np.random.default_rng(seed)
    query, score, entry, cond, prev, pose = np.split(data, cuts, axis=1)
    center = pose.mean(0)
    basis = np.linalg.svd(pose - center, full_matrices=False)[2][:latent_size].T
    z = (pose - center) @ basis
    start = (entry - center) @ basis
    last = (prev - center) @ basis
    # Perturb teacher histories to prevent accumulation of rollout error.
    last += rng.normal(0, jitter, last.shape)
    return dict(latentSize=latent_size, querySize=query_size, conditionSize=condition_size, poseSize=pose_size,
                projector=fit(query, np.c_[score, start], width, steps, rng),
                stepper=fit(np.c_[last, cond], z, width, steps*2, rng),
                decoder=fit(z, pose, 24, steps, rng))
