"""PyTorch PPO with time-major packed recurrent windows."""

import math
import random

import torch


class RecurrentPPO:
    """Own the update rule for a caller-supplied model and optimizer.

    Each episode provides steps, terminal, bootstrap and an optional positive
    weight. Each step stores reward, actor (whether a new action was sampled),
    hidden, nextHidden, logProb, entropy and value, plus model-specific fields.
    Recurrent states are lists of numbers. The model is an nn.Module taking
    (steps, hidden, batch_sizes=active_counts) and returning a mapping of
    hidden, logProb, entropy and value tensors in packed time-major order.
    Each row must be re-scored using its recorded action and legal choices.
    """

    def __init__(
        self, model, optimizer, *, window=16, batch_size=16, clip=0.2,
        entropy_bonus=0.003, value_weight=0.5, max_grad_norm=0.5, tolerance=3e-5,
    ):
        if any(type(n) is not int or n < 1 for n in (window, batch_size)):
            raise ValueError("Expected positive window and batch size")
        if not 0 < clip < 1 or not 0 < max_grad_norm < math.inf:
            raise ValueError("Invalid clipping parameters")
        if not all(0 <= x < math.inf for x in (entropy_bonus, value_weight, tolerance)):
            raise ValueError("Invalid PPO loss coefficient or drift tolerance")
        self.model = model
        self.optimizer = optimizer
        self.window = window
        self.batch_size = batch_size
        self.clip = clip
        self.entropy_bonus = entropy_bonus
        self.value_weight = value_weight
        self.max_grad_norm = max_grad_norm
        self.tolerance = tolerance

    @staticmethod
    def _trajectory(episode):
        """Default to the undiscounted outcome. Bootstrap only on a time cut.

        Applying per-step GAE decay to sparse
        terminal rewards would erase the outcome from the early decisions.
        Compute returns before dividing the game into recurrent windows.
        """
        future = episode["bootstrap"]
        gamma = episode.get("gamma", 1.0)
        if type(gamma) not in (int, float) or not 0 <= gamma <= 1:
            raise ValueError("Invalid discount")
        steps = episode["steps"]
        if not steps or type(episode["terminal"]) is not bool:
            raise ValueError("Expected nonempty trajectory and terminal flag")
        if not math.isfinite(future) or (episode["terminal"] and future != 0):
            raise ValueError("Invalid bootstrap")
        targets = []
        previous = None
        actors = 0
        for row in steps:
            if previous is not None and previous != row["hidden"]:
                raise ValueError("Discontinuous recurrent state")
            previous = row["nextHidden"]
            actors += int(row["actor"])
            if not math.isfinite(row["reward"]) or not math.isfinite(row["value"]):
                raise ValueError("Nonfinite reward or value")
            targets.append(row["reward"])
        for i in range(len(targets) - 1, -1, -1):
            future = targets[i] + gamma * future
            targets[i] = future
        if "discountedReturn" in episode and not math.isclose(
            targets[0], episode["discountedReturn"], rel_tol=1e-7, abs_tol=1e-8
        ):
            raise ValueError("Simulator and learner disagree on episode return")
        return targets, actors

    def _windows(self, episodes):
        windows = []
        actors = ticks = 0
        actor_mass = tick_mass = 0.0
        for ep in episodes:
            weight = ep.get("weight", 1.0)
            if type(weight) not in (int, float) or not math.isfinite(weight) or weight <= 0:
                raise ValueError("Expected a positive finite sample weight")
            steps = ep["steps"]
            targets, decisions = self._trajectory(ep)
            ticks += len(steps)
            actors += decisions
            actor_mass += weight * decisions
            tick_mass += weight * len(steps)
            for start in range(0, len(steps), self.window):
                end = min(start + self.window, len(steps))
                windows.append((steps, start, targets[start:end], weight))
        if not actors:
            raise ValueError("No sampled decisions")
        return windows, actors, ticks, actor_mass, tick_mass

    def _loss(self, group, actor_mass, tick_mass, check):
        # Initial states are snapshots from the behavior policy. Never connect
        # gradients between windows, seats or games. Sort so tails can drop out
        # without padding fictitious actions or joining unrelated streams.
        group.sort(key=lambda w: -len(w[0]))
        hidden = next(self.model.parameters()).new_tensor([s[0]["hidden"] for s, _, _ in group])
        sizes, batch, labels = [], [], []
        for t in range(len(group[0][0])):
            start = len(batch)
            for steps, targets, weight in group:
                if t >= len(steps):
                    break
                row = steps[t]
                batch.append(row)
                labels.append((row["logProb"], row["value"], row["actor"], targets[t], weight))
            sizes.append(len(batch) - start)

        out = self.model(batch, hidden, batch_sizes=sizes)
        old, values, actor, target, weights = hidden.new_tensor(labels).unbind(1)
        drift = hidden.new_zeros(())
        if check:
            for name, ref in (
                ("logProb", old),
                ("value", values),
                ("entropy", hidden.new_tensor([s["entropy"] for s in batch])),
                ("hidden", hidden.new_tensor([s["nextHidden"] for s in batch])),
            ):
                if ref.shape != out[name].shape:
                    raise ValueError("Invalid rollout shape")
                drift = torch.maximum(drift, (out[name].detach() - ref).abs().amax())
        # Keep the sign of the advantage even for a single winner or loser.
        adv = target - values
        ratio = (out["logProb"] - old).exp()
        surrogate = torch.minimum(ratio * adv, ratio.clamp(1 - self.clip, 1 + self.clip) * adv)
        policy = ((surrogate + self.entropy_bonus * out["entropy"]) * actor * weights).sum()
        critic = ((out["value"] - target).square() * weights).sum()
        total = -policy / actor_mass + self.value_weight * critic / tick_mass
        return total, drift

    def update(self, episodes, epochs, seed):
        """A bounded graph per BPTT batch, one full on-policy gradient per epoch."""
        if type(epochs) is not int or epochs < 1:
            raise ValueError("Invalid epoch count")
        windows, actors, ticks, actor_mass, tick_mass = self._windows(episodes)
        rng = random.Random(seed)
        max_drift = next(self.model.parameters()).new_zeros(())
        for epoch in range(epochs):
            rng.shuffle(windows)
            self.optimizer.zero_grad(set_to_none=True)
            objective = next(self.model.parameters()).new_zeros(())
            for i in range(0, len(windows), self.batch_size):
                batch = [(steps[start:start + len(r)], r, w)
                         for steps, start, r, w in windows[i:i+self.batch_size]]
                loss, drift = self._loss(batch, actor_mass, tick_mass, epoch == 0)
                max_drift = torch.maximum(max_drift, drift)
                objective += loss.detach()
                loss.backward()
            if not max_drift.item() <= self.tolerance:
                raise ValueError(f"Behavior trajectory drift {max_drift.item()}")
            if not torch.isfinite(objective):
                raise ValueError("Nonfinite PPO objective")
            norm = torch.nn.utils.clip_grad_norm_(
                self.model.parameters(), self.max_grad_norm, error_if_nonfinite=True)
            self.optimizer.step()
        return {
            "decisions": actors, "ticks": ticks, "maxDrift": max_drift.item(),
            "actorWeight": actor_mass, "tickWeight": tick_mass,
            "loss": objective.item(), "gradNorm": norm.item(),
        }
