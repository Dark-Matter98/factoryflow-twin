"""Exchange the simulated planning study as CAD geometry, tabular evidence and its full inputs."""
import csv
import io
import json
import zipfile

from app.analysis.hall_planning import METRICS


def drawing(hall, positions, reserved, crossing):
    """Portable ASCII DXF R12. Each dimension is in meters, north is positive Y."""
    pairs = []
    def add(*items):
        pairs.extend(map(str, items))
    layers = {"HALL": 7, "BAYS": 8, "MACHINES": 3, "AISLES": 5, "NEW_LINE": 2, "LABELS": 7}
    add(0,"SECTION",2,"HEADER",9,"$ACADVER",1,"AC1009",0,"ENDSEC",
        0,"SECTION",2,"TABLES",0,"TABLE",2,"LAYER",70,len(layers)+1)
    for layer, color in {"0":7, **layers}.items():
        add(0,"LAYER",2,layer,70,0,62,color,6,"CONTINUOUS")
    add(0,"ENDTAB",0,"ENDSEC",0,"SECTION",2,"BLOCKS",0,"ENDSEC",0,"SECTION",2,"ENTITIES")

    def box(layer, x, y, w, d):
        corners = [(x,y),(x+w,y),(x+w,y+d),(x,y+d),(x,y)]
        for (ax,ay),(bx,by) in zip(corners, corners[1:]):
            add(0,"LINE",8,layer,10,ax,20,ay,30,0,11,bx,21,by,31,0)

    def label(x, y, value):
        add(0,"TEXT",8,"LABELS",10,x,20,y,30,0,40,0.7,1,value)
    w, d, aisle = hall["bay_width_m"], hall["bay_depth_m"], hall["aisle_width_m"]
    width, height = aisle + hall["columns"] * w, 2*d + 2*aisle
    box("HALL", 0, 0, width, height)
    box("AISLES", 0, 0, width, aisle)
    box("AISLES", 0, height-aisle, width, aisle)
    box("AISLES", 0, aisle, aisle, 2*d)
    occupants = {slot:m for m,slot in positions.items()}
    for side, y in [("N",aisle+d), ("S",aisle)]:
        for col in range(1,hall["columns"]+1):
            slot = f"{side}{col}"
            x = aisle+(col-1)*w
            layer = "NEW_LINE" if slot in reserved else "MACHINES" if slot in occupants else "BAYS"
            box(layer, x, y, w, d)
            label(x+.25, y+1, slot + " " + occupants.get(slot, "LINE" if slot in reserved else ""))
    if crossing is not None:
        box("AISLES", aisle+(crossing-.5)*w-aisle/2, aisle, aisle, 2*d)
    label(0, height+1, hall["name"] + " / block layout / drawing units: meters")
    add(0,"ENDSEC",0,"EOF")
    return "\r\n".join(pairs)+"\r\n"


def csv_table(header, rows):
    out = io.StringIO(newline="")
    writer = csv.writer(out)
    writer.writerow(header)
    writer.writerows(rows)
    return out.getvalue().encode("utf-8-sig")


def packet(result):
    out = io.BytesIO()
    hall = result["hall"]
    machines = list(hall["machines"])
    flow = {(r["origin"],r["destination"]):r["loads"] for r in result["flow"]}
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        def table(name, header, rows):
            archive.writestr(name + ".csv", csv_table(header, rows))

        archive.writestr("study.json", json.dumps(result, indent=2, allow_nan=False))
        selection = result["decision"]["option"]
        option = result["choices"][selection-1]["title"] if selection else "No feasible layout"
        archive.writestr("decision.txt", f"{hall['name']}\n{hall['basis']}\n\n"
                         f"Priority: {result['priority']}\nSelected: {option}\n{result['decision']['reason']}\n")
        archive.writestr("current.dxf", drawing(hall, result["baseline"]["positions"], [], None))
        table("from-to-loads", ["From / to"]+machines, ([a, *(flow.get((a,b),0) for b in machines)] for a in machines))
        fields = ["machine","visits","cycle_min","required_min","available_min"]
        table("capacity", fields, ([row[k] for k in fields] for row in result["capacity"]))
        table("ideal-single-row", ["Position","Machine"], enumerate(result["ideal_sequence"], start=1))
        metrics = []
        def record_runs(name, runs):
            for seed, r in zip(result["seeds"], runs, strict=True):
                metrics.append([name, seed, r["orders"], *(r[k] for k in METRICS)])
        record_runs("Current", result["baseline"]["runs"])
        for index, choice in enumerate(result["choices"], start=1):
            prefix = f"option-{index}/"
            plan, checks = choice["plan"], choice["checks"]
            record_runs(choice["title"], choice["runs"])
            archive.writestr(prefix+"layout.dxf", drawing(hall, plan["positions"], plan["reserved"], plan["crossing"]))
            table(prefix+"relocations", ["Machine","From","To","Start min","End min","Department","Online peers"],
                  ([m["machine"],m["origin"],m["destination"],m["start_min"],m["end_min"],
                    m["department"],", ".join(m["online_peers"])] for m in checks["moves"]))
            table(prefix+"risks", ["Open item"], ([risk] for risk in choice["risks"]))
        table("paired-shifts", ["Layout","Seed","Orders",*METRICS], metrics)
        table("options", ["Folder","Option","Reserved bays","Reserved m2","Cost USD","Loaded m per cohort",
                          "Mean lead min","Completions by shift cutoff","Survives single crossing closure"],
              ([f"option-{i}", c["title"]," ".join(c["plan"]["reserved"]),c["checks"]["area_m2"],
                c["checks"]["cost_usd"],c["means"]["loaded_m"],c["means"]["mean_lead_min"],
                c["means"]["finished_by_cutoff"],all(c["checks"]["all_machines_reachable_after_closure"].values())]
               for i,c in enumerate(result["choices"],start=1)))
        archive.writestr("READ-ME.txt", (
            f"FactoryFlow | {hall['name']}\n{hall['basis']}. One CAD drawing unit = one meter.\n"
            "Machine blocks are reserved operating bays. Survey the individual machine, utilities and access on site.\n"
            "The ideal single-row file orders equally spaced machines by weighted flow only.\n"
            "The search uses approved bays, direct relocations, one crew and the specified budget. "
            "A second crossing uses two entire bays as a corridor allowance. Mark it after the relocations.\n"
            "Machine availability during relocation is checked by department. Confirm product qualification, "
            "customer delivery and actual downtime before moving equipment.\n"
            "Each seed releases one shift's fixed order book, starts empty and drains to completion. "
            f"Distance and lead time include the entire cohort. Finished by cutoff counts through minute {hall['shift_min']:g}. "
            "Replay covers the existing products after relocation. The new line reserves floor only.\n"
            "No breakdowns or handling congestion beyond the one forklift. Source assumptions, per-family changes, "
            "paired intervals, closure results and evaluator fingerprint are in study.json.\n"))
    return out.getvalue()
