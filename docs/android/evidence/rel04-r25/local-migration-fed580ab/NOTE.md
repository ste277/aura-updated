# Migration-validation run 1 on fed580ab: 9/12 (environmental stall; kept unchanged)

Three MCP I2b OAuth DB tests failed. R25 does not touch this code.

| Test | Result | Time |
|---|---|---|
| I2b-S2 | exit 1 | 205 s |
| I2b-S10 | killed by the sweep timeout (SIGTERM) | 968 s |
| I2b-S11 | exit 1 | 359 s |

**Symptoms**
- I2b-S2: "timeout exceeded when trying to connect".
- I2b-S10: a request budget overrun, with a worst request of 959 s.
- I2b-S11: the frozen backend's rollback was not observed.
- I2b-S6 passed, but took 103 s.

**Cause.** Afterwards, the disposable PostgreSQL 16 on 127.0.0.1:55497 was idle (6 of 100 connections, no leftover test processes). The run followed several stopped sweeps on the same server, so this points to a stalled local server or machine, not to the code.

**Rerun.** The same job on the same code head, on a fresh migrated database (`r25_mig2`), is in `../local-migration-fed580ab-run2/`: **12/12**, with normal timings (S2 83 s, S10 10 s, S11 8 s, S6 14 s).

This is local evidence only. It is not a hosted CI rerun.
