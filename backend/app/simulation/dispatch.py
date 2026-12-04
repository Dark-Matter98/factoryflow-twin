"""Which waiting transfer the shared handler takes next (workstream W3a).

Without a policy the handler serves requests first come, first served through a SimPy resource
(`line.py`), and traces are unchanged. With a policy, every time the handler is free and at least
one transfer waits, the policy picks one of the waiting requests. The handler never idles while a
transfer waits, whatever the policy.

A policy is given as a rule name, as ("mlp", weights) for a learned scorer, or as a callable
`policy(model, pending) -> index`. Names and weight lists pickle, so they cross the process pool.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import simpy

N_FEATURES = 10
HIDDEN = 16
N_WEIGHTS = N_FEATURES * HIDDEN + HIDDEN + HIDDEN + 1


@dataclass
class Request:
    link_index: int      # position of the gap in the line, 0-based
    link_id: str
    t: float             # when the transfer was requested
    pick_node: str
    drop_node: str
    stg: object          # SimBuffer: the outbound staging spot
    rack: object         # SimBuffer: the inbound rack
    granted: simpy.Event


def _waiting(model, station_index: int, states: tuple[str, ...]) -> float:
    """Share of a station's servers whose state is one of `states`."""
    sv = [s for s in model.servers if s.si == station_index]
    return sum(s.base_state in states for s in sv) / len(sv)


def _cycle(model, station_index: int) -> float:
    """The station's mean cycle time in minutes, as entered."""
    return sum(c.mean_min for c in model.f.stations[station_index].components)


def _minutes_left(model, station_index: int) -> float:
    """Expected minutes until the station next finishes a part: the mean cycle less the time already spent on
    the part in service (0 if a finished part is waiting to leave, a whole cycle if nothing is in service).
    It uses only what a person at the line can see: the entered cycle time and when the part was started."""
    cycle, now, best = _cycle(model, station_index), model.env.now, float("inf")
    for s in model.servers:
        if s.si != station_index:
            continue
        if s.base_state in ("blocked", "transfer_wait"):
            return 0.0
        best = min(best, max(0.0, cycle - (now - s.t_start)) if s.base_state == "busy" else cycle)
    return best


FEATURE_NAMES = ["minutes waited", "empty travel to the pickup", "loaded travel", "position in the line", "sender held up",
                 "receiver's rack fill", "receiver starved", "receiver down", "transfers waiting", "share of the shift gone",
                 "minutes until the sender finishes", "minutes until the receiver finishes", "work waiting at the receiver",
                 "empty travel to the next pickup"]
N_LOOKAHEAD = 14


def features(model, r: Request, n: int = N_FEATURES) -> np.ndarray:
    """What the handler can see about one waiting transfer. `n` is 10, or 14 with the look-ahead inputs."""
    h, f = model.handler, model.f
    speed = h.cfg.speed_m_per_min
    n_gaps = len(f.links)
    rack_cap = max(1, r.rack.capacity)
    x = [
        (model.env.now - r.t) / 5.0,                                    # minutes waited, in units of 5
        model.graph.path(h.node, r.pick_node)[0] / speed,               # empty travel to the pickup, minutes
        model.graph.path(r.pick_node, r.drop_node)[0] / speed,          # loaded travel, minutes
        r.link_index / max(1, n_gaps - 1),                              # where in the line (0 upstream, 1 downstream)
        _waiting(model, r.link_index, ("blocked", "transfer_wait")),    # sender held up by this gap
        len(r.rack.store.items) / rack_cap,                             # how full the receiver's rack is
        _waiting(model, r.link_index + 1, ("starved",)),                # receiver out of parts
        _waiting(model, r.link_index + 1, ("failed", "repairing")),     # receiver down
        len(model.pending) / max(1, n_gaps),                            # how many transfers wait
        (model.env.now - model.t0) / max(1.0, model.t1 - model.t0),     # share of the shift gone
    ]
    if n > N_FEATURES:
        receivers = sum(s.si == r.link_index + 1 for s in model.servers)
        others = [model.graph.path(r.drop_node, o.pick_node)[0] / speed for o in model.pending if o is not r]
        x += [
            _minutes_left(model, r.link_index) / 5.0,                   # expected minutes until the sender finishes its part
            _minutes_left(model, r.link_index + 1) / 5.0,               # ... until the receiver finishes its part
            len(r.rack.store.items) * _cycle(model, r.link_index + 1) / receivers / 10.0,  # work waiting at the receiver (10 min)
            min(others) if others else 0.0,                             # empty travel from this drop to the nearest other pickup
        ]
    return np.array(x)


def fcfs(model, pending) -> int:
    return 0


def nearest(model, pending) -> int:
    """Shortest empty travel to the pickup; first come on a tie."""
    return int(np.argmin([model.graph.path(model.handler.node, r.pick_node)[0] for r in pending]))


def downstream_first(model, pending) -> int:
    """Clear the end of the line first (pull)."""
    return int(np.argmax([r.link_index for r in pending]))


def upstream_first(model, pending) -> int:
    return int(np.argmin([r.link_index for r in pending]))


def starved_first(model, pending) -> int:
    """Feed a receiver that has no parts; otherwise first come."""
    for i, r in enumerate(pending):
        if _waiting(model, r.link_index + 1, ("starved",)) > 0:
            return i
    return 0


def blocked_first(model, pending) -> int:
    """Free a sender that is held up; otherwise first come."""
    for i, r in enumerate(pending):
        if _waiting(model, r.link_index, ("blocked", "transfer_wait")) > 0:
            return i
    return 0


def emptiest_rack(model, pending) -> int:
    """The transfer whose receiving rack holds the least, as a share of its size; first come on a tie."""
    return int(np.argmin([len(r.rack.store.items) / max(1, r.rack.capacity) for r in pending]))


RULES = {"fcfs": fcfs, "nearest": nearest, "downstream_first": downstream_first, "upstream_first": upstream_first,
         "starved_first": starved_first, "blocked_first": blocked_first, "emptiest_rack": emptiest_rack}


class MlpPolicy:
    """Scores each waiting transfer with one small network (10 or 14 inputs, 16 tanh units, 1 output) and takes the highest.

    `fixed` maps an input's index to a constant that replaces it for every transfer. That removes the input from
    the choice; it is used to leave the clock out and to measure what each input is worth.
    """

    def __init__(self, weights, fixed: dict | None = None):
        w = np.asarray(weights, dtype=float)
        n = (w.size - 2 * HIDDEN - 1) // HIDDEN
        if n not in (N_FEATURES, N_LOOKAHEAD) or w.size != n_weights(n):
            raise ValueError(f"the policy needs {N_WEIGHTS} weights ({n_weights(N_LOOKAHEAD)} with look-ahead inputs), got {w.size}")
        self.n = n
        a = n * HIDDEN
        self.w1 = w[:a].reshape(n, HIDDEN)
        self.b1 = w[a:a + HIDDEN]
        self.w2 = w[a + HIDDEN:a + 2 * HIDDEN]
        self.b2 = w[-1]
        self.fixed = [(int(i), float(v)) for i, v in (fixed or {}).items()]

    def __call__(self, model, pending) -> int:
        if len(pending) == 1:
            return 0
        x = np.stack([features(model, r, self.n) for r in pending])
        for i, v in self.fixed:
            x[:, i] = v
        return int(np.argmax(np.tanh(x @ self.w1 + self.b1) @ self.w2 + self.b2))


def n_weights(n_features: int) -> int:
    return n_features * HIDDEN + 2 * HIDDEN + 1


def nearest_weights(n_features: int = N_FEATURES, seed: int = 0, spread: float = 0.05) -> np.ndarray:
    """Weights that make the network choose as the nearest rule does.

    One unit reads only the empty travel (input 1) and scores a shorter trip higher. The other weights are
    small random numbers, so that training has something to move (with all of them at zero the first step
    of evolution strategies has no direction).
    """
    w = np.random.default_rng(seed).normal(0.0, spread, n_weights(n_features))
    a = n_features * HIDDEN
    w[:a].reshape(n_features, HIDDEN)[:, 0] = 0.0
    w[1 * HIDDEN] = -3.0      # input 1 to unit 0
    w[a] = 0.0                # bias of unit 0
    w[a + HIDDEN] = 3.0       # unit 0 to the score
    return w


def resolve(spec):
    """None, a rule name, ("mlp", weights), ("mlp", weights, fixed inputs) or a callable, as a callable or None."""
    if spec is None or callable(spec):
        return spec
    if isinstance(spec, str):
        if spec not in RULES:
            raise ValueError(f"unknown dispatching rule {spec!r}; known: {', '.join(RULES)}")
        return RULES[spec]
    kind, weights, *rest = spec
    if kind != "mlp":
        raise ValueError(f"unknown policy kind {kind!r}")
    return MlpPolicy(weights, rest[0] if rest else None)


def forward(layers, x: np.ndarray) -> np.ndarray:
    """A plain network: tanh after every layer but the last. `layers` is a list of (weights, bias)."""
    for i, (w, b) in enumerate(layers):
        x = x @ w + b
        if i < len(layers) - 1:
            x = np.tanh(x)
    return x


class NetPolicy:
    """Scores each waiting transfer with a network of any depth and takes the highest."""

    def __init__(self, layers):
        self.layers = [(np.asarray(w, dtype=float), np.asarray(b, dtype=float)) for w, b in layers]
        if self.layers[0][0].shape[0] != N_FEATURES or self.layers[-1][0].shape[1] != 1:
            raise ValueError(f"the network needs {N_FEATURES} inputs and 1 output")

    def __call__(self, model, pending) -> int:
        if len(pending) == 1:
            return 0
        x = np.stack([features(model, r) for r in pending])
        return int(np.argmax(forward(self.layers, x)[:, 0]))


class Recorder:
    """Plays a shift and records every choice between two or more transfers, for training.

    mode "sample": the transfer is drawn with probability softmax of the network's scores.
    mode <rule name>: the rule chooses (used to collect examples of a rule to copy).
    The reward of a choice is the number of units finished inside the shift window before the next choice.
    """

    def __init__(self, layers, mode: str, seed: int, k_max: int):
        self.layers = None if layers is None else [(np.asarray(w, dtype=float), np.asarray(b, dtype=float)) for w, b in layers]
        self.mode, self.k_max = mode, k_max
        self.rng = np.random.default_rng(seed)
        self.x, self.mask, self.action, self.logp, self.reward = [], [], [], [], []
        self.last_finished = 0

    def __call__(self, model, pending) -> int:
        k = len(pending)
        if k == 1:
            return 0
        if self.x:
            self.reward.append(model.finished_in_window - self.last_finished)
        self.last_finished = model.finished_in_window
        x = np.zeros((self.k_max, N_FEATURES))
        x[:k] = np.stack([features(model, r) for r in pending])
        mask = np.zeros(self.k_max, dtype=bool)
        mask[:k] = True
        if self.mode == "sample":
            z = forward(self.layers, x[:k])[:, 0]
            p = np.exp(z - z.max())
            p /= p.sum()
            a = int(self.rng.choice(k, p=p))
            logp = float(np.log(p[a]))
        else:
            a, logp = RULES[self.mode](model, pending), 0.0
        self.x.append(x)
        self.mask.append(mask)
        self.action.append(a)
        self.logp.append(logp)
        return a

    def finish(self, finished: int) -> dict:
        if self.x:
            self.reward.append(finished - self.last_finished)
        return {"x": np.array(self.x), "mask": np.array(self.mask), "action": np.array(self.action, dtype=np.int64),
                "logp": np.array(self.logp), "reward": np.array(self.reward, dtype=float), "good_units": finished}


def resolve_any(spec):
    """`resolve`, plus ("net", layers) for a network of any depth."""
    if isinstance(spec, tuple) and spec and spec[0] == "net":
        return NetPolicy(spec[1])
    return resolve(spec)
