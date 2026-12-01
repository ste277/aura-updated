# Superseded: sweeps on a9b26499

These are runs on code head a9b26499, superseded by the 39301 correction.

**Results**
- Complete:
  - math-core: 293/293.
  - REL-04 Chromium multi-tab: 1/1.
  - REL-04 Next.js app rendering: 12/12.
- Day Constructor acceptance DB: 27/27 completed steps, then STOPPED.
- Migration validation: not started.

**The DB run is not clean evidence.** While that sweep was running, the working tree's `apps/web/components/PeopleView.tsx` was edited for the 39301 correction (operator error: the edit should have waited for the sweep). Its later steps may therefore have run against mixed code, and the run was stopped as soon as this was noticed.

The three complete sweeps finished before the DB sweep started, and before the edit. They are superseded only because the code head changed.

All final evidence is from sweeps on the final code head, with no edits during the run.
