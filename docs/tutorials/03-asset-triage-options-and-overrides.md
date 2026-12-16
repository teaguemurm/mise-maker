# 3. Asset Triage, Options & Safe Overrides

**Time:** 8 min · **Demo:** `cinder-hop`
**Goal:** Audition agent-proposed variants side-by-side, swap an asset manually with one-click Undo, and see how SHA-256 hashing catches silent disk regressions.
**Start here:** Open **Cinder Hop** (`cinder-hop`) and switch to **Assets** (`1`).

```mermaid
flowchart LR
    A["Step 1 · Options<br/>Compare 1–9 vs 0"] --> B["Step 2 · Promote<br/>Use Option & Approve"]
    B --> C["Step 3 · Override<br/>Replace File… + Undo"]
    C --> D["Step 4 · Guard<br/>SHA-256 Re-Review"]
```

---

## 1. Audition staged options & promote a winner

### What you do

1. In **Assets** (`1`), click the **Options** status filter chip and select `assets/audio/jump.ogg`.
2. Toggle between **Contact Sheet** and **Focus** (`G`), press `1`, `2`, and `0` (Current) to compare the two staged variants (`jump_seed1.ogg` and `jump_seed2.ogg`) with the **Pitch-Shift Stress-Tester**.
3. Click **Use Option 1 & Approve**.

### Impact

- Copies `jump_seed1.ogg` out of `assets/_staging/` over canonical `assets/audio/jump.ogg`, cleans up unused staging variants, and stamps the asset Emerald **Approved**.
- Updates `assets/provenance.json` and regenerates `assets/CREDITS.md` automatically.

![Assets Options Contact Sheet showing staged jump.ogg candidates side-by-side](../images/assets-options-sheet.png)

![Assets workspace audio waveform and pitch-shift stress-tester](../images/assets-audio-triage.png)

<details>
<summary><strong>Under the hood: Staging proposals &amp; provenance promotion</strong></summary>

- Agents stage 1–12 candidate files inside `assets/_staging/` and register them via MCP `asset_propose_options` (`POST /api/assets/propose-options`), storing `proposal.options[]` on `ledger.assets[key]` and setting status to `re-review`.
- Clicking **Use Option 1 & Approve** calls `POST /api/assets/promote-option`, which atomically replaces the canonical file, merges option provenance into `assets/provenance.json`, rebuilds `assets/CREDITS.md`, clears `proposal`, and refreshes the recorded SHA-256 digest.

</details>

---

## 2. Override manually with Replace File… & Undo

### What you do

1. Select any visual or audio asset in **Assets** and drop a replacement file directly onto the center stage (or click **Replace** `R` / **Replace File…**).
2. Observe how safe drop-in replacements (same-format audio or matching-dimension textures) commit immediately with an Emerald **Undo** bar, while dimension or `.glb` clip mismatches pause first with a **Confirm Asset Replacement** dialog.

### Impact

- Lets you drop in hand-authored polish directly without prompting an LLM.
- Marks the asset **Approved** (`manual-provide`) so future agent passes know not to overwrite your hand-authored file, while keeping the replacement safely reversible via **Undo**.

> **Unity projects (`driftline`):** In-place override is intentionally restricted to safe drop-ins (audio and single-mode textures); 3D models and `spriteMode: 2` sliced sprite sheets defer to Unity Editor (**Reveal in OS ↗**) so `.meta` sub-asset GUIDs stay intact.

<details>
<summary><strong>Under the hood: Pre-write structural checks &amp; cache backups</strong></summary>

- [`studio/server/assetReplace.ts`](../../studio/server/assetReplace.ts) inspects image dimensions, `.glb`/`.gltf` `animations[].name` & `skins`, `.obj` `usemtl` materials, git dirty state, and active proposals *before* writing to disk (`POST /api/assets/replace`).
- Before committing, the sidecar snapshots the previous bytes, ledger entry, and provenance into `~/.cache/mise-maker/asset-backups/<projectHash>/<backupId>`, keeping `git status` clean and enabling instant restoration via `POST /api/assets/undo-replace`.

</details>

---

## 3. Catch silent disk edits with SHA-256 re-review

### What you do

1. Modify or overwrite any **Approved** asset file directly on disk outside Studio.
2. Click **Refresh Files** in the Studio bottom bar (or let your agent run `rescan`).

### Impact

- Any previously green **Approved** asset whose file bytes changed automatically demotes to cyan **`re-review`** so silent regressions never ship unverified.

<details>
<summary><strong>Under the hood: Pure-Node SHA-256 asset scanner</strong></summary>

- [`studio/server/nodeAssetScanner.ts`](../../studio/server/nodeAssetScanner.ts) scans `assets/` in pure Node.js (zero ImageMagick or Python dependencies) and records each file's `sha256` inside `docs/review_ledger.json`.
- During `POST /api/ledger/rescan`, any hash mismatch on an `approved` asset transitions its status to `re-review` and broadcasts over `GET /api/ledger/events`. See [Review Ledger, Asset Scanner &amp; Capture Projection](../architecture/review-and-capture-engine.md#2-pure-node-asset-scanner-studioservernodeassetscannerts).

</details>

---

## Wrap-Up & Next Steps

- Click **↺ Reset Demo** on `cinder-hop` anytime to restore the original staged `jump.ogg` variants.
- Continue to **[4. Build a Custom Tab with Agent Discovery](04-custom-tabs-with-agent-discovery.md)** to add game-specific React tools inside `.mise-maker/tabs/`.
