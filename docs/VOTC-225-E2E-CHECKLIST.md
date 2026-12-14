# VOTC-225 — Manual E2E Checklist (Section 10.9)

**Purpose**: execute every Section 11 E2E case (TC-080..TC-083) **without reading code**.
**App under test**: build once (`npm run build`), launch with an ISOLATED profile so the
user's real data is never touched:

```
electron . --user-data-dir=C:\tmp\votc-e2e-<case>
```

(Or rename `votc_data` in the profile dir between runs — the app stores everything under
`<profile>/votc_data`.) Model storage: `<profile>/votc_data/models/all-MiniLM-L6-v2/`
(5 files: config.json, tokenizer.json, tokenizer_config.json, vocab.txt, onnx/model_quantized.onnx).
Config: `<profile>/votc_data/configs/config.json`.
Memories DB: `<profile>/votc_data/memory/memories.db`.
Open the Memories tab via the config window → "Memories". DevTools console (Ctrl+Shift+I)
is available for IPC probes; every step notes what to observe in the UI itself.

---

## TC-080 — E2E fresh install (P0)
**Pre**: brand-new empty profile dir; network ON.
1. Launch app with the empty profile. Open the Memories tab.
2. **Observe**: the local-embedding panel shows a progress indicator without any user
   configuration ("Downloading model: N%", bar advancing). No API key prompt.
3. Wait for completion. **Observe**: indicator dismisses; status becomes the localized
   "Local embedding model is ready."; the 5 model files exist under
   `votc_data/models/all-MiniLM-L6-v2/` (check via file explorer).
4. Create a memory (in-game conversation path, or via the app's add-memory IPC from
   DevTools if the conversation path is impractical).
5. **Observe**: total-memories count updates; the constellation below renders a node.
**PASS when**: download was automatic, progress visible, ready status shown, count > 0,
constellation renders.

## TC-081 — E2E upgrade with existing 1536-dim memories (P0)
**Pre**: profile that simulates a prior version: `config.json` with a cloud embedding
provider (`type: "openai"`, dimension 1536) AND a `memories.db` whose vec0 index is
FLOAT[1536] with ≥3 memory rows (copy from a pre-225 backup or seed with the app at a
cloud setting).
1. Launch with this profile. Open the Memories tab.
2. **Observe**: red warning box near the top: "Existing memories were found. Your
   embedding model must produce 1536-dimensional vectors to retain them." (the stored
   dimension — localized).
3. Switch the embedding provider to "Local (all-MiniLM-L6-v2)" in the selector.
4. Click **Re-index Vector DB**.
5. **Observe**: re-index completes without an error dialog; the memories remain
   countable (count unchanged = no data loss); constellation still renders the same
   memories. Status shows the local model ready.
**PASS when**: warning explained the change, re-index reported success, memory count
preserved.

## TC-082 — E2E offline first-run recovery (P1)
**Pre**: brand-new empty profile; network DISABLED (unplug / firewall-block
`huggingface.co` for electron.exe).
1. Launch with the empty profile offline. Open the Memories tab.
2. **Observe**: after retries exhaust, the localized error appears: "Model download
   failed: …" (error class) with a **Download Model / Retry** button. The rest of the
   tab (character filter, re-index button) stays usable — no freeze, no crash dialog.
3. Re-enable the network.
4. Click the retry button.
5. **Observe**: download progress runs to 100%; status becomes "Local embedding model
   is ready."; embedding a memory now works (count updates, constellation renders).
**PASS when**: graceful localized failure offline; full recovery once network returns.

## TC-083 — E2E provider switch local ↔ cloud (P1)
**Pre**: profile with the local model ready and a few memories embedded at 384 dims.
1. Note the memory count on the Memories tab.
2. Switch the embedding provider to a cloud one (e.g. OpenAI). **Observe**: the
   local-embedding panel hides; count unchanged.
3. **Observe**: the dimension warning appears (stored 384 ≠ cloud 1536) prompting a
   re-index — memories are NOT silently deleted.
4. Switch back to Local. **Observe**: panel + "ready" status return; count unchanged.
5. Reload the tab (switch away and back, or reopen the config window). **Observe**:
   provider selection and status persist after reload.
**PASS when**: count identical at every step, no silent data loss, UI consistent after
reload.

## Re-index failure safety (covers TC-032 in production)
**Pre**: any profile with memories; provider set to a cloud provider with an INVALID API key.
1. Click **Re-index Vector DB**.
2. **Observe**: the re-index reports failures (401) and the existing memories/index are
   untouched (count unchanged, constellation still renders) — zero-success must never
   destroy the index.

---

### Evidence to capture for each case (qa_tester)
- Screenshot of the state the case asserts (warning / progress / ready / error+retry).
- The relevant `votc-electron*.log` lines (main-process log in the profile dir's parent
  temp, or the console where electron was launched).
- Final memory count + config snippet (`type`, `model`, `embeddingDimension`) proving
  persistence.

### Known-good baselines from earlier runs
- Fresh install: config auto-seeds `type: local, model: all-MiniLM-L6-v2,
  embeddingDimension: 384, useCustomEmbeddingDimension: true`.
- Re-index under local must target **384** (regression guard: TC-081's FLOAT[1536]
  SqliteError bug — fixed in apiSelector preset + getEffectiveEmbeddingDimension).
- Legacy import (`import-legacy-memories`) embeds via the local pipeline with **zero
  outbound HTTP** and is idempotent on re-run.
