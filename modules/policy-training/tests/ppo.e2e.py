"""Learn a delayed two-door choice from fresh games and verify the saved policy."""

import sys
import tempfile
from pathlib import Path

import torch
from torch import nn
from torch.distributions import Categorical

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from policy_training.ppo import RecurrentPPO
from policy_training.checkpoint import GenerationStore


class DoorPolicy(nn.Module):
    """Remember a cue that disappears before the agent reaches the doors."""

    def __init__(self):
        super().__init__()
        self.cell = nn.GRUCell(1, 8)
        self.policy = nn.Linear(8, 2)
        self.critic = nn.Linear(8, 1)

    def forward(self, steps, hidden, *, batch_sizes):
        observations = hidden.new_tensor([[row["cue"]] for row in steps])
        states = []
        for frame in observations.split(batch_sizes):
            hidden = self.cell(frame, hidden[: len(frame)])
            states.append(hidden)
        states = torch.cat(states)
        distribution = Categorical(logits=self.policy(states))
        actions = torch.tensor([row["door"] for row in steps])
        return {
            "hidden": states,
            "value": self.critic(states).squeeze(-1),
            "logProb": distribution.log_prob(actions),
            "entropy": distribution.entropy(),
        }


class TwoDoors:
    """A cue points left or right. Only the final tick accepts a choice."""

    @staticmethod
    @torch.no_grad()
    def play(model, correct, delay, *, greedy=False):
        hidden = torch.zeros(1, model.cell.hidden_size)
        steps = []
        for tick in range(delay + 1):
            cue = (2 * correct - 1) if tick == 0 else 0
            state = model.cell(torch.tensor([[float(cue)]]), hidden)
            distribution = Categorical(logits=model.policy(state))
            actor = tick == delay
            action = distribution.mode if greedy or not actor else distribution.sample()
            reward = (1 if action.item() == correct else -1) if actor else 0
            steps.append({
                "cue": cue,
                "door": action.item(),
                "actor": actor,
                "reward": reward,
                "hidden": hidden[0].tolist(),
                "nextHidden": state[0].tolist(),
                "logProb": distribution.log_prob(action).item(),
                "entropy": distribution.entropy().item(),
                "value": model.critic(state).item(),
            })
            hidden = state
        return {"steps": steps, "terminal": True, "bootstrap": 0}

    @classmethod
    def wins(cls, model):
        return sum(
            cls.play(model, door, delay, greedy=True)["steps"][-1]["reward"] > 0
            for door in (0, 1)
            for delay in (1, 2, 3)
        )

    @classmethod
    def run(cls):
        torch.manual_seed(31)
        torch.set_num_threads(1)
        model = DoorPolicy()
        optimizer = torch.optim.Adam(model.parameters(), lr=0.03)
        trainer = RecurrentPPO(model, optimizer)
        initial = cls.wins(model)
        for generation in range(20):
            batch = [cls.play(model, i % 2, 1 + (i // 2) % 2) for i in range(16)]
            trainer.update(batch, epochs=2, seed=generation)
        with tempfile.TemporaryDirectory() as tmp:
            store = GenerationStore(tmp)
            staging = Path(tmp) / "pending"
            staging.mkdir()
            def export(policy):
                return {k: v.tolist() for k, v in policy.state_dict().items()}
            store.commit(staging, model, optimizer, export(model), {"generation": 0})
            restored = DoorPolicy()
            resumed = torch.optim.Adam(restored.parameters(), lr=0.03)
            store.restore(0, restored, resumed, export)
            if not resumed.state:
                raise AssertionError("Missing optimizer state")
            final = cls.wins(restored)
        if not initial < final == 6:
            raise AssertionError(f"Door wins {initial}/6 -> {final}/6")
        print(f"Two doors, including an unseen delay: {initial}/6 -> {final}/6 wins")


if __name__ == "__main__":
    TwoDoors.run()
