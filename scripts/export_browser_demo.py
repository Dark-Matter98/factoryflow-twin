"""Export the public synthetic window and its reference trials from the local engine."""
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.api.floor_data import demo_window
from app.analysis.floor_data import evaluate
from app.models.floor_data import QueueScenario, RepairScenario


def main():
    window = demo_window()

    def stream(kind):
        bindings = {(e["source"], e["asset_id"]) for e in window["events"] if e["kind"] == kind}
        if len(bindings) != 1:
            raise ValueError(f"The browser demo expects one {kind} stream.")
        source, asset_id = bindings.pop()
        return {"source": source, "asset_id": asset_id}

    queue = []
    for count in range(1, 17):
        trial = QueueScenario(scenario="queue", arrivals=stream("part_arrival"),
                              cycles=stream("cycle_duration"), trial_servers=count)
        queue.append(evaluate(window, trial))
    repair = evaluate(window, RepairScenario(scenario="repair", states=stream("machine_state"), reduction_pct=0))
    output = ROOT / "frontend/src/portfolio/demo.json"
    output.write_text(json.dumps({"window": window, "queue": queue, "repair": repair}, indent=2) + "\n",
                      encoding="utf-8")


if __name__ == "__main__":
    main()
