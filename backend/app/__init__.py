__version__ = "0.1.0"
# Bump when simulation or analysis logic changes, so cached results are not reused.
MODEL_VERSION = "1"
# Isaac Sim integration status (spec 11 and 21.11; decision D1). One of NOT_STARTED,
# PREPARED_NOT_EXECUTED, BLOCKED or NATIVE_VERIFIED; the last needs a recorded native run.
ISAAC_SIM_STATUS = "NOT_STARTED"
