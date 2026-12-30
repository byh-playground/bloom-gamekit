"""Deterministic paired competitions. No simulator or model dependencies."""

import math


class EvaluationSchedule:
    """Allocate disjoint upper-half uint32 seeds and a total 5% error budget."""

    MIN_SEEDS = 8
    TIE_ALLOWANCE = 4
    ALPHA_DENOMINATOR = 20

    @classmethod
    def _size(cls, look, count):
        # The smallest possible one-sided p with n non-tied seeds is 2**-n.
        if count < cls.MIN_SEEDS:
            return count  # Explicit diagnostic run.
        minimum = (cls.ALPHA_DENOMINATOR * look * (look + 1) - 1).bit_length()
        return max(count, minimum + cls.TIE_ALLOWANCE)

    @classmethod
    def seeds(cls, look, count):
        """Return (seeds, alpha) for a one-based look, holding count fixed across looks."""
        if any(type(v) is not int or v < 1 for v in (look, count)):
            raise ValueError("Invalid look or seed count")
        if look * count > 2**31:
            raise ValueError("Evaluation seed range exhausted")
        start = 2**31 + sum(cls._size(k, count) for k in range(1, look))
        end = start + cls._size(look, count)
        if end > 2**32:
            raise ValueError("Evaluation seed range exhausted")
        return list(range(start, end)), (1 / cls.ALPHA_DENOMINATOR) / (look * (look + 1))


class PairedRotation:
    """One challenger per table. Rotate challengers and opponents together."""

    def __init__(self, seeds, panels):
        self.seeds = tuple(seeds)
        self.panels = tuple(tuple(panel) for panel in panels)
        if not self.seeds or any(type(s) is not int or not 0 <= s < 2**32 for s in self.seeds):
            raise ValueError("Expected uint32 evaluation seeds")
        if len(self.seeds) != len(set(self.seeds)):
            raise ValueError("Duplicate evaluation seed")
        if not self.panels or not self.panels[0] or any(
            len(row) != len(self.panels[0]) for row in self.panels
        ):
            raise ValueError("Expected equally sized nonempty opponent panels")
        self.seats = len(self.panels[0]) + 1
        self.per_seed = self.seats * len(self.panels)
        self.total = self.per_seed * len(self.seeds)

    def pairs(self):
        for seed in self.seeds:
            for index, panel in enumerate(self.panels):
                for seat in range(self.seats):
                    yield seed, index, seat, panel

    @staticmethod
    def lineup(learner, panel, seat):
        table = [learner, *panel]
        if type(seat) is not int or not 0 <= seat < len(table):
            raise ValueError("Invalid learner seat")
        return table[-seat:] + table[:-seat]


class PromotionGate:
    """Accumulate binary win differences in plan order. Only a complete plan may pass."""

    def __init__(self, plan, alpha):
        if not 0 < alpha <= 1 / EvaluationSchedule.ALPHA_DENOMINATOR:
            raise ValueError("Invalid significance threshold")
        self.plan = plan
        self.alpha = alpha
        self._pairs = 0
        self._by_seed = []
        self._by_seat = [0] * plan.seats
        self._by_opponent = [0] * len(plan.panels)
        self._delta = 0

    @staticmethod
    def sign_test(deltas):
        """Exact one-sided binomial tail. A seed contributes at most one sign."""
        better = worse = 0
        for value in deltas:
            better += value > 0
            worse += value < 0
        n = better + worse
        p = sum(math.comb(n, i) for i in range(better, n + 1)) / (1 << n)
        return better, worse, p

    def record(self, win_delta):
        if self._pairs >= self.plan.total or type(win_delta) is not int or abs(win_delta) > 1:
            raise ValueError("Unexpected paired outcome")
        panel, seat = divmod(self._pairs % self.plan.per_seed, self.plan.seats)
        self._by_seat[seat] += win_delta
        self._by_opponent[panel] += win_delta
        self._delta += win_delta
        self._pairs += 1
        if self._pairs % self.plan.per_seed == 0:
            self._by_seed.append(self._delta)
            self._delta = 0

    def futile(self):
        """At a seed boundary, even winning all remaining pairs cannot pass."""
        if self._pairs == self.plan.total or self._pairs % self.plan.per_seed:
            return False
        remaining = len(self.plan.seeds) - len(self._by_seed)
        best = self._by_seed + [self.plan.per_seed] * remaining
        return (
            self.sign_test(best)[2] > self.alpha
            or sum(best) <= 0
            or min(self._by_seat) + remaining * len(self.plan.panels) < 0
            or min(self._by_opponent) + remaining * self.plan.seats < 0
        )

    def verdict(self, vetoes=()):
        """Partial results are descriptive only. Game-specific vetoes stay in the adapter."""
        better, worse, p = self.sign_test(self._by_seed)
        failures = {
            "tooFewSeeds": len(self.plan.seeds) < EvaluationSchedule.MIN_SEEDS,
            "incomplete": self._pairs != self.plan.total,
            "noWinGain": sum(self._by_seat) <= 0,
            "seatRegression": min(self._by_seat) < 0,
            "opponentRegression": min(self._by_opponent) < 0,
            "insufficientEvidence": p > self.alpha,
        }
        reasons = [*vetoes, *(name for name, failed in failures.items() if failed)]
        return {
            "passed": not reasons,
            "reasons": reasons,
            "pairs": self._pairs,
            "bySeed": list(self._by_seed),
            "bySeat": list(self._by_seat),
            "byOpponent": list(self._by_opponent),
            "betterSeeds": better,
            "worseSeeds": worse,
            "pValue": p,
            "alpha": self.alpha,
        }
