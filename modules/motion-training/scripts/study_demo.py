"""Small synthetic movement fixtures. No video or trained weights."""
import numpy as np


class BoxingDemo:
    targets = {
        "jab": ([.54, .48, .15], [.27, .42, .18]),
        "hook": ([.36, .43, -.025], [.26, .43, .23]),
        "uppercut": ([.31, .59, .16], [.24, .31, .17]),
    }

    @staticmethod
    def sample(action):
        t = np.linspace(0, 1, 31)
        p = np.zeros((len(t), 22, 3))
        p[:, 12] = [0, .48, 0]
        p[:, 15] = [0, .68, 0]
        for i, sign in enumerate((-1, 1)):
            z = sign * .1
            p[:, 1+i] = [0, 0, z]
            p[:, 4+i] = [.09, -.45, z]
            p[:, 7+i] = [0, -.90, z]
            p[:, 10+i] = [.18, -.90, z]
            p[:, 16+i] = [0, .43, sign*.19]
            p[:, 18+i] = [.16, .19, sign*.19]
            p[:, 20+i] = [.26, .43, sign*.16]
        i = int(action["side"] == "right")
        weight = np.sin(np.pi*t[:, None])**4
        for joint, target in zip((20+i, 18+i), BoxingDemo.targets[action["id"]]):
            p[:, joint] += weight * (np.array(target)*[1, 1, 2*i-1] - p[:, joint])
        return t, p
