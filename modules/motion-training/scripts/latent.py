"""Compatibility adapter for the original 10-channel laboratory."""
import sys
import json
from motion_trainer import fit, np, train_latent


def train(data, width, steps):
    return dict(version="bloom-strike-1",
                **train_latent(data, width, steps, query_size=15, condition_size=12,
                               pose_size=10, latent_size=8),
                policy=dict(mean=[0, 0], scale=[.05, 4], hidden=[[1, 0, 0], [0, 1, 0]], weights=[[0, 0, 0]]))


if __name__ == "__main__":
    print(json.dumps(train(np.asarray(json.load(sys.stdin)), int(sys.argv[1]), int(sys.argv[2])), separators=(",", ":")))
