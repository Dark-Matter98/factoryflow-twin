# 3D models in the Digital Factory (3D) view

Seventeen props from **NVIDIA SimReady** are used, converted from USD to GLB. The machines, robot cell, conveyors, buffer stands, operators and the hall itself are built in code in `src/three/equipment.tsx`.

## Licence and credit

The NVIDIA SimReady datasets on Hugging Face (`nvidia/simready-assets` and `nvidia/PhysicalAI-SimReady-Warehouse-01`) are published under **Creative Commons Attribution 4.0 International (CC-BY-4.0)**: use, change and share, including commercially, with credit to the author and a note of changes. The licence text is in each asset's `.metadata/LICENSE.txt` and is stated on the dataset cards.

**Credit: 3D models by NVIDIA Corporation, SimReady assets, CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/). Changed: converted from USD to GLB, textures resized (1024 px for the stacker, pallet jack, rack, pallet and shelving; 512 px for the rest; three UDIM tiles joined into one image where a model used them), NVIDIA's MDL materials rebuilt as glTF materials from the assets' own texture maps, meshes merged and reduced in triangle count.**

## Files in this folder (17 files, 17.8 MB)

| File | Asset | Dataset path | Size | Used for |
|---|---|---|---|---|
| `forklift.glb` | `vehicle_forklift_orange_a01`, an electric walk-behind pallet stacker with a tiller | `nvidia/simready-assets` | 3.2 MB | the material handler |
| `pallet.glb` | `Pallet_A1` | Warehouse-01, `Props/general` | 0.5 MB | pallets in the shipping area |
| `rack.glb` | `RackLargeEmpty_A1` | Warehouse-01, `Props/general` | 2.6 MB | rack buffers |
| `cardbox_a.glb`, `cardbox_b.glb` | `Cardbox_A1`, `Cardbox_B1` | Warehouse-01, `Props/general` | 0.2 MB each | cartons on the pallets |
| `crate.glb` | `SM_Crate_A08_Blue_01`, plastic crate 0.60 x 0.40 x 0.17 m | Warehouse-01, `Props/general` | 0.2 MB | every part in the system, and stock on the shelves |
| `palletjack.glb` | `SM_HeavyDutyPalletTruck_A01_01` | Warehouse-01, `Props/general` | 2.7 MB | manual pallet jack parked by the right wall |
| `handtruck.glb` | `SM_ConvertibleSteelHandTruck_A01_Orange_01` | Warehouse-01, `Props/general` | 0.5 MB | hand truck beside it |
| `shelving.glb` | `HeavyDutySteelShelving_A06_PR_NVD_01` | Warehouse-01, `Props/general` | 2.2 MB | ten shelving bays on the back wall |
| `steeldrum.glb`, `plasticdrum.glb` | `SM_SteelDrum_A01_01`, `SM_PlasticDrum_A02_Blue_01` | Warehouse-01, `Props/general` | 0.6 and 0.4 MB | drum clusters on the left wall |
| `ibc.glb` | `SM_IBCTank_A02_01` | Warehouse-01, `Props/general` | 1.1 MB | liquid tanks on the left wall |
| `guardrail.glb` | `SM_GuardRail_A09_01` | Warehouse-01, `Props/general` | 1.1 MB | walkway rail along the left side |
| `guard.glb` | `SM_MachineGuard_A01_01` | Warehouse-01, `Props/general` | 0.5 MB | yellow floor guards at presses and machining centres |
| `wireguard.glb` | `SM_WireMachineGuard_A01_01` | Warehouse-01, `Props/general` | 1.1 MB | wire-mesh guards across the front of robot cells |
| `extinguisher.glb` | `SM_ABCFireExtinguisher_A03_01` | Warehouse-01, `Props/general` | 0.5 MB | extinguishers on the wall columns |
| `steeltable.glb` | `SM_MetalStainlessTable_A03_01` | Warehouse-01, `Props/general` | 0.3 MB | two stainless tables by the right wall |

They are loaded when the 3D tab opens (`useGLTF`). Until a file is loaded, or if it cannot be loaded, the shapes built in code are drawn for the handler, rack, pallets and parts, and nothing is drawn for the hall dressing. Repeated props are drawn instanced (one draw call per mesh of a model).

Only the handler, the rack and the crates are tied to the simulation. Everything else is dressing and carries no state.

## How they were made (reproducible)

Downloaded from the two datasets with the Hugging Face file API (asset folders only, no thumbnails or physics layers). Converted with Blender 5.2.3, headless:

- the first five files: `scripts/convert_simready_to_glb.py` (the stacker's point instances are realised, the stacker, pallet and rack each use one set of maps, three UDIM tiles joined into one image);
- the other twelve: `scripts/convert_simready_plant_to_glb.py` (several materials per asset, matched to the asset's texture sets by name; where the material name gives a colour that differs from the matched set, for example yellow paint on the white paint's maps, the roughness, metal and normal maps are kept and a plain colour is used).

Both bake the USD root's centimetre scale into the meshes, write each texture to a real PNG before export (the glTF exporter ignores generated images), and export GLB with JPEG textures at quality 85.

What NVIDIA's set does not have: a machining centre, press, robot cell or test stand for a production line (its robot assets are surgical or hobby arms), and its conveyors, wall columns and ceiling lights run to 120 to 390 MB each. Those stay built in code.
