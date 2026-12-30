"""A completed generation is published as one directory on the same filesystem."""

import hashlib
import json
from pathlib import Path
import tempfile

import torch


class GenerationStore:
    """Store a game-defined inference manifest alongside the exact training state.

    Each run has one writer. Only load checkpoints you generated yourself.
    The file digests detect incomplete copies, not malicious publishers.
    """

    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(exist_ok=True, parents=True)

    @staticmethod
    def digest(path):
        with open(path, "rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()

    @staticmethod
    def write(path, data):
        path = Path(path)
        encoded = json.dumps(data, allow_nan=False, separators=(",", ":"))
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            tmp.write(encoded.encode("utf8"))
        try:
            Path(tmp.name).replace(path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)

    @staticmethod
    def read(path):
        return json.loads(Path(path).read_bytes())

    def folder(self, n):
        if type(n) is not int or not 0 <= n <= 999999:
            raise ValueError("Invalid generation")
        return self.root / f"g{n:06}"

    def generations(self):
        folders = sorted(self.root.glob("g" + "[0-9]" * 6))
        parent = None
        for index, path in enumerate(folders):
            record = self.read(path / "record.json")
            if (path != self.folder(index) or record["generation"] != index
                    or record.get("parent") != parent):
                raise ValueError("Broken generation chain")
            parent = record["sha256"]
            yield record

    def policy(self, n):
        path = self.folder(n) / "model.json"
        if self.digest(path) != self.read(path.parent / "record.json")["sha256"]:
            raise ValueError("Modified model")
        return path

    def commit(self, staging, model, optimizer, manifest, record):
        """Publish after all files close. Caller may include game-specific evidence."""
        staging = Path(staging)
        n = record["generation"]
        dest = self.folder(n)
        if staging.parent.resolve() != self.root.resolve() or dest.exists():
            raise ValueError("Use a fresh staging directory in this run")
        if n and record.get("parent") != self.digest(self.policy(n - 1)):
            raise ValueError("Wrong parent")
        if not n and record.get("parent") is not None:
            raise ValueError("Initial generation has no parent")
        self.write(staging / "model.json", manifest)
        torch.save({"model": model.state_dict(), "optimizer": optimizer.state_dict()},
                   staging / "state.pt")
        complete = dict(record, sha256=self.digest(staging / "model.json"),
                        stateHash=self.digest(staging / "state.pt"))
        self.write(staging / "record.json", complete)
        staging.rename(dest)
        return complete

    def restore(self, n, model, optimizer, export):
        path = self.policy(n)
        state_file = path.parent / "state.pt"
        if self.digest(state_file) != self.read(path.parent / "record.json")["stateHash"]:
            raise ValueError("Modified training checkpoint")
        state = torch.load(state_file, weights_only=True, map_location="cpu")
        model.load_state_dict(state["model"], strict=True)
        if export(model) != self.read(path):
            raise ValueError("Inference manifest differs from the training state")
        optimizer.load_state_dict(state["optimizer"])
