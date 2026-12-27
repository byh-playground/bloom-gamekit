"""Offline PCA pose code and fully trained tanh networks. Requires NumPy."""
import os
os.environ["OPENBLAS_NUM_THREADS"] = "1"
import json
import sys
import numpy as np


def fit(x, y, width, steps, rng):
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


def train(data, width, steps):
    rng = np.random.default_rng(712)
    query, score, entry, cond, prev, pose = np.split(data, [15, 16, 26, 38, 48], axis=1)
    center = pose.mean(0)
    basis = np.linalg.svd(pose - center, full_matrices=False)[2][:8].T
    z = (pose - center) @ basis
    start = (entry - center) @ basis
    last = (prev - center) @ basis
    # Perturb teacher histories to prevent accumulation of rollout error.
    last += rng.normal(0, .042, last.shape)
    return dict(version="bloom-strike-1", latentSize=8, querySize=15, conditionSize=12, poseSize=10,
                projector=fit(query, np.c_[score, start], width, steps, rng),
                stepper=fit(np.c_[last, cond], z, width, steps*2, rng),
                decoder=fit(z, pose, 24, steps, rng),
                policy=dict(mean=[0, 0], scale=[.05, 4], hidden=[[1, 0, 0], [0, 1, 0]], weights=[[0, 0, 0]]))


if __name__ == "__main__":
    print(json.dumps(train(np.asarray(json.load(sys.stdin)), int(sys.argv[1]), int(sys.argv[2])), separators=(",", ":")))
