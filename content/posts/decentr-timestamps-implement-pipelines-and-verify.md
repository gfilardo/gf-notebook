---
id: decentralized-timestamps-pt2
title: "Implementing decentralized timestamps: pipelines, state machines, and verification"
author: "Giovanni Filardo"
slug: implementing-decentralized-timestamps-pipelines-and-verification
date: "2026-12-01"
description: "Fundamental engineering patterns for automated, zero-cost OpenTimestamps pipelines: decoupling blockchain latency, versioning exact bytes across any storage backend, and tracing proofs manually to a Bitcoin block header."
tags:
  - architecture
  - software
  - git
  - blockchain
  - bitcoin
  - web-development
series:
  id: decentralized-timestamps
  title: "Decentralized timestamps"
  part: 2
draft: false
featured: true
---

The first part of this series (*Proving existence and authorship*) established the cryptographic principles behind decentralized timestamps: anchoring document hashes into the Bitcoin blockchain using OpenTimestamps (OTS) Merkle aggregation. It also drew a sharp line between **priority** and **endorsement**: embedding an author's name directly inside the hashed payload lets anyone verify that a specific version—bearing that byline—existed by a given Bitcoin block, in a single hash-based check. Detached private-key signatures remain a separate mechanism for readers who need to verify affirmative endorsement independently or enforce non-repudiation.

Moving from cryptographic theory to a production software system, however, exposes a fundamental engineering challenge: **an impedance mismatch in time**.

Modern application services, build tools, and deployment pipelines execute in seconds. They are designed to be fast, deterministic, and repeatable. In contrast, distributed blockchain consensus is fundamentally asynchronous: public calendar servers aggregate Merkle trees over several hours, and Bitcoin block confirmations arrive at variable intervals governed by Poisson processes.

If you bridge these two systems naively, you end up with blocked releases, fragile external dependencies, non-deterministic builds, and proofs that break the moment a record is edited.

This article analyzes the core architectural patterns required to operate decentralized timestamps reliably in production. These principles are independent of how the protected work is stored—whether as flat files in a Git repository, rows in a relational database, objects in cloud storage, or signed release archives—and independent of how the timestamp index itself is persisted (a JSON manifest, a database table, or an append-only event log). Where concrete commands help illustrate verification, standard command-line tools serve as a reference; the same state machine, byte-stability rules, and verification steps apply across any storage backend.

---

## Decoupling synchronous paths from confirmation latency

When automating timestamp generation, a common first instinct is to place both stamping and confirmation checks directly inside a synchronous publish path—such as a CI/CD deployment pipeline or a blocking API write handler:

```mermaid#wide Blocking deployment on blockchain confirmation versus decoupled out-of-band stamping.
flowchart TD
    subgraph BAD["Anti-Pattern: Blocking Release on Confirmation"]
        direction TB
        WRITE["Publish / Push Change"] --> SYNC["Synchronous Pipeline / Handler"]
        SYNC --> OTS_STAMP["Submit Hash to Calendar<br/>(Instant Pending Receipt)"]
        OTS_STAMP --> OTS_WAIT["Require Confirmation Before Release<br/>(Poll 'ots upgrade')"]
        OTS_WAIT -.->|Waiting for Calendar & Bitcoin (2 to 6 hours)| TIMEOUT["❌ Timeout / Blocked Release"]
    end

    subgraph GOOD["Decoupled Out-of-Band Stamping"]
        direction TB
        AUTHOR["Create / Revise Artifact"] --> LOCAL_STAMP["Stamp Step<br/>(Instant Pending Receipt)"]
        LOCAL_STAMP --> STORE["Persist Exact Bytes + Pending .ots + Index"]
        STORE --> PURE_SYNC["Deterministic Read-Only Build / Publish (Seconds)"]
        PURE_SYNC --> DEPLOY["Immediate Release<br/>(Async Worker Upgrades Proof Later)"]
    end
```

Coupling blockchain operations into a synchronous build or request path creates three failure modes:

1. **Confirmation latency**: Submitting a digest (`ots stamp`) returns an *incomplete* (pending) proof receipt within seconds. However, that receipt is not anchored on-chain until the calendar's batch Merkle root is mined into a Bitcoin block—typically two to six hours later. Blocking deployment or user requests on L1 settlement turns a sub-second write or 20-second build into a multi-hour stall that times out runners and halts routine releases.
2. **External network fragility and write-back loops**: Even without waiting for confirmation, contacting public calendar servers inside a compilation step introduces external network outages and rate limits into what should be an isolated, offline build—and forces CI runners to write mutated proof artifacts back into the source store.
3. **Loss of determinism**: If a build or rendering pipeline queries an external network or injects newly confirmed block heights at build time, identical inputs produce different outputs over time, breaking reproducible builds.

Importantly, this decoupling is not merely a workaround for Bitcoin's confirmation time. Even on high-throughput blockchains with sub-second finality—networks already ruled out by the 30-year longevity test in Part 1—putting on-chain timestamping inside a synchronous build or request path remains an anti-pattern. Distributed consensus is still an external network dependency subject to RPC rate limits, congestion, outages, and reorgs; zero-fee Merkle aggregation is still batched asynchronously; and injecting live ledger state during compilation still breaks build determinism. Faster blocks shrink the wait, but they do not eliminate the failure boundary.

The architectural rule is simple: **stamping and upgrading are asynchronous, out-of-band operational cycles; build, compilation, and serving paths must remain strictly synchronous, offline, and read-only.** Publication proceeds immediately once a pending receipt exists, and an asynchronous upgrade pass seals the receipt with its Bitcoin Merkle branch once the block confirms.

---

## Ad-hoc normalization vs. exact byte hashing

Before hashing any digital artifact, you must answer a deceptively simple question: **exactly what bytes are being stamped?**

A common instinct across both file-based and database-backed systems is to normalize content before hashing:
1. Stripping metadata headers (such as YAML frontmatter) so taxonomy or tag edits do not alter the body hash.
2. Trimming trailing whitespace or rewriting line endings (`\r\n` to `\n`) dynamically at hash time.
3. Re-serializing structured database rows on the fly (for example, re-encoding JSON fields or formatting timestamps) whenever a proof is verified.

While convenient at first glance, this approach introduces three practical problems:

* **Format semantics corruption**: In CommonMark and standard Markdown, two trailing spaces at the end of a line encode a hard line break (`<br>`). Stripping trailing whitespace silently alters the document's meaning.
* **Verification brittleness**: If your pipeline normalizes bytes with custom regex rules or a bespoke serializer, every future auditor must execute that exact same preprocessing code before hashing. A subtle difference in whitespace handling, JSON key ordering, Unicode normalization, or numeric formatting will change the SHA-256 digest and cause verification to fail.
* **Loss of metadata integrity**: Fields such as publication date, title, version number, and author name are substantive claims of the work. Normalizing them away removes them from cryptographic commitment.

```mermaid#wide Ad-hoc normalization versus exact byte hashing.
flowchart TD
    subgraph FRAGILE["Fragile Approach: Ad-Hoc Normalization"]
        direction TB
        RAW1["Source Artifact (File or DB Record)"] --> REGEX["Ad-Hoc Normalizer<br/>(Strip headers, re-serialize, trim)"]
        REGEX --> HASH_FRAG["Normalized Hash"]
        HASH_FRAG -.-> FAIL["❌ Requires matching normalizer code"]
    end

    subgraph ROBUST["Robust Approach: Exact Byte Hashing"]
        direction TB
        RAW2["Immutable Byte Snapshot<br/>(Git Blob / Object / Frozen Payload)"] --> SHA["SHA-256<br/>(Exact Raw Bytes)"]
        SHA --> OTS["OpenTimestamps (.ots)"]
        OTS -.-> PASS["✔ Verifiable via standard 'sha256sum'"]
    end
```

The robust solution is **exact byte hashing**:
* Hash the exact, immutable raw byte snapshot as stored (a committed file blob, an immutable object-store version, or a frozen serialized payload column in a database).
* **What happens when you correct a typo?** Suppose you fix a typo or adjust metadata in an artifact you already timestamped on Bitcoin. Because the raw bytes changed, the SHA-256 digest changes completely—and that edit constitutes a legitimate **new revision** (`v2`).
* Rather than overwriting history or trying to make two different payloads share one digest, the system appends a new `.ots` receipt for `v2` while keeping `v1.ots` untouched. The `v1` proof remains 100% valid for the exact `v1` bytes forever, the `v2` edit receives a fresh pending receipt in seconds so publishing is never blocked, and `v2.ots` anchors into a later Bitcoin block once confirmed.

---

## The provenance index state machine

To bridge instant local edits and multi-hour blockchain confirmation, the system maintains a lightweight, append-only **provenance index**. How you persist this index is an implementation detail—a JSON manifest checked into Git, a `timestamp_versions` table in PostgreSQL, or metadata objects in S3 all implement the exact same state machine:

```mermaid#wide State transition lifecycle of a versioned artifact in the provenance index.
stateDiagram-v2
    [*] --> UNTRACKED: New artifact created
    UNTRACKED --> PENDING: Stamp executed (Pending .ots stored)
    PENDING --> PENDING: Upgrade attempted (Block not yet confirmed)
    PENDING --> ANCHORED: Upgrade succeeds (Merkle root confirmed on Bitcoin L1)
    ANCHORED --> MODIFIED: Artifact edited (New SHA-256 digest)
    MODIFIED --> PENDING: New version stamped (Prior .ots retained in history)
```

### Core index fields

Whether represented as rows in a relational table (keyed by `(artifact_id, version)`) or entries in a flat JSON manifest, every version record only needs a small, storage-agnostic set of fields:

| Field | Role | Storage-agnostic examples |
| :--- | :--- | :--- |
| **`artifact_id`** | Stable logical identifier that survives file renames, URL changes, or record moves. | Slug, UUID, or primary key (`doc-42`, `decentralized-timestamps-pt1`). |
| **`version`** | Monotonically increasing revision number (`1`, `2`, `3`, ...), append-only per artifact. | Integer sequence; fixing a typo appends `v2` without touching `v1`. |
| **`payload_hash`** | Hex-encoded SHA-256 digest of the exact raw bytes for this revision. | 32-byte digest (`16efa7ab...`), compared against current bytes to detect `MODIFIED` state. |
| **`snapshot_ref`** | Immutable pointer to the exact byte snapshot that produced `payload_hash`. | Git commit SHA + path, S3 object key + `VersionId`, or an immutable archive table row ID. |
| **`proof_ref` / `proof_bytes`** | Pointer to (or binary blob of) the detached `.ots` receipt for this revision. | Relative file path (`proofs/<id>/v1.ots`), object key, or `BYTEA` / `BLOB` column. |
| **`status`** | Current confirmation state of this specific revision's proof. | `pending` (calendar receipt only) or `anchored` (upgraded with Bitcoin Merkle path). |
| **`stamped_at`** | Local UTC timestamp recorded when the digest was submitted to the calendar pool. | ISO-8601 string or `TIMESTAMPTZ` (operational metadata only—not a trust anchor). |
| **`bitcoin_block`** | Confirmed Bitcoin block height extracted from the upgraded `.ots` receipt (`null` while pending). | Integer block height (e.g., `975431` for `v1`, `977216` for `v2`). |

### The four operational states

1. **`UNTRACKED`**: A newly created artifact with no record in the index yet.
2. **`PENDING`**: An initial stamp has been created and persisted. The `.ots` bytes hold the calendar server's pending attestation receipt, allowing immediate commit or publication while awaiting on-chain inclusion.
3. **`ANCHORED` (`CONFIRMED`)**: An upgrade pass has fetched the completed Merkle path connecting `payload_hash` to a confirmed Bitcoin block header. The `.ots` proof is now self-contained and no longer depends on any calendar server.
4. **`MODIFIED` (`REVISED`)**: Recomputing SHA-256 on the current artifact produces a digest different from the latest indexed `payload_hash`. The index preserves every earlier version's hash, snapshot pointer, and `.ots` receipt untouched and opens a fresh `PENDING` cycle for the new revision.

---

## Out-of-band stamping and upgrade cycles

In practice, the entire lifecycle reduces to two small, idempotent cycles that can be implemented in any language—whether triggered by a local CLI, a pre-publish job queue, or a scheduled background worker—using either an OpenTimestamps client library or direct HTTPS calls to public calendars.

> [!NOTE] Zero financial cost and zero credentials
> OpenTimestamps requires no cryptocurrency wallet, no API tokens, and zero fees for the submitter. Public calendar servers aggregate incoming hashes into off-chain Merkle trees and pay the single Bitcoin transaction fee on submitters' behalf. The only operational requirement is outbound HTTPS access to submit the 32-byte digest and later fetch the upgraded Merkle branch once the batch confirms on-chain.

### 1. The stamping cycle (write-time / pre-publish)

When a new or revised artifact is ready to publish, the stamping cycle executes four deterministic steps and finishes within seconds:

1. **Hash exact immutable bytes**: Read the frozen byte snapshot and compute its 32-byte SHA-256 digest (`payload_hash`).
2. **Short-circuit unchanged artifacts**: Compare `payload_hash` against the latest recorded version for that `artifact_id`. If the digest matches, exit without stamping.
3. **Submit to redundant calendars**: Send the 32-byte digest (never the content itself) to multiple independent public calendar servers (for example, `alice.btc.calendar.opentimestamps.org`, `bob.btc.calendar.opentimestamps.org`, and the public pools `a.pool` / `b.pool`). Requiring at least one response (`m = 1`) keeps the operation resilient to individual server outages while embedding redundant Merkle paths for long-term liveness.
4. **Persist the pending receipt**: Serialize the returned `PendingAttestation` receipt as detached `.ots` bytes and append a new `pending` version record to the provenance index. Release or deployment can now proceed immediately without waiting for Bitcoin.

**Pre-publish protection**: When content will be exposed publicly (pushed to a public Git remote or published through an open endpoint), stamping should occur *before* publication. A lightweight guard—such as a Git `pre-push` hook or a publish-gate check in an application service—verifies that every modified snapshot already has a `pending` receipt before anyone else can observe the content and submit the same hash into the same confirmation window, while leaving local drafts and intermediate edits unhindered.

### 2. The asynchronous upgrade cycle (background worker / cron)

Two to six hours later—once the calendar servers have anchored their aggregate batch into a mined Bitcoin block—a separate out-of-band sweep settles pending receipts:

1. **Query pending records**: Select every version record in the provenance index whose status is still `pending`.
2. **Fetch completed Merkle paths**: For each pending `.ots` receipt, query the calendar server embedded in its `PendingAttestation` URI for the remaining operations linking the calendar commitment to a confirmed Bitcoin block. If the batch has not yet confirmed on-chain, the receipt remains unchanged and is retried on the next pass.
3. **Replace the receipt and record the block height**: Once a `BitcoinBlockHeaderAttestation(height)` is returned, overwrite the stored `.ots` bytes with the upgraded self-contained proof, mark the version `anchored`, and store the confirmed `bitcoin_block` height in the index.

Because upgrading is strictly idempotent, this sweep can run safely on a periodic schedule (such as an hourly cron job or background worker) without ever coupling into the build, deployment, or serving path.

---

## Storage hygiene and byte stability

Incorporating cryptographic proofs into a repository, object store, or database raises two practical engineering concerns: **storage overhead** and **byte drift**.

* **Detached proof storage**: Store `.ots` bytes separately from the payload being hashed—a sibling directory in Git, a separate key in object storage, or a `BYTEA` / `BLOB` column in a relational table—so updating or upgrading a receipt never mutates the artifact's hash.
* **Measured storage footprint**: Proof size scales linearly with how many redundant calendar servers you submit to, because each calendar contributes its own Merkle branch inside the `.ots` file:
  * A **single-calendar** upgraded `.ots` receipt—containing one calendar Merkle path, one serialized Bitcoin transaction wrapper, and one ~12-level block Merkle path—measures roughly **1.2 KB** in practice (the real block `#975431` receipt traced below is **1,238 bytes**).
  * A **four-calendar redundant** upgraded receipt (for liveness resilience across independent calendar operators) bundles four parallel branches and measures roughly **4.6 to 5.2 KB** (typically around **4.9 KB**).
  * Across 1,000 stamped specifications, records, or essays, total proof storage is only **~1.2 MB** (single calendar) to **~5 MB** (four-calendar redundancy)—negligible in either a Git repository or a database.
* **Byte-for-byte preservation**: An auditor must be able to retrieve the exact byte sequence that produced `payload_hash`.
  * In **Git-backed workflows**, cross-platform checkouts with `core.autocrlf` can silently convert Unix `LF` into Windows `CRLF`, mutating the SHA-256 digest and breaking verification. Pin deterministic `LF` endings for text sources and explicit binary handling for `.ots` receipts in `.gitattributes`:
    ```gitattributes
    * text=auto eol=lf
    *.md text eol=lf
    **/*.ots binary
    ```
  * In **database or API workflows**, store the exact hashed byte payload as an immutable snapshot (such as a versioned object or frozen text/blob column) rather than reconstructing it dynamically from normalized columns at verification time.

---

## Tracing a proof from bytes to a Bitcoin block header

The defining strength of an upgraded OpenTimestamps proof is that **the entire cryptographic path is self-contained**. Once anchored, verification requires no account, no API key, and zero trust in either the author or the calendar servers that aggregated the batch—only SHA-256 and a trusted view of Bitcoin block headers.

To verify a proof manually and independently, it helps to see exactly where every piece of data comes from as the hash travels from your raw bytes into a Bitcoin block header:

![Tracing an OpenTimestamps proof from a document hash to a Bitcoin block header](/assets/posts/implementing-decentralized-timestamps-pipelines-and-verification/merkle-verification-trace.svg#default "Four data roles across the five verification stages: hashes recomputed by the verifier, sibling hashes and transaction bytes supplied by the .ots receipt, block headers taken from Bitcoin, and unrelated leaves never needed for verification.")

Every element in the proof belongs to one of four distinct data roles:

1. **Recomputed by you (the verifier)**: Your payload's SHA-256 digest, every intermediate parent hash along both Merkle trees, the 32-byte calendar root, the commitment transaction's `txid`, and the final 32-byte block Merkle root.
2. **Stored inside the upgraded `.ots` file**: The sibling hashes needed at each level of both trees, plus the raw serialized Bitcoin transaction bytes immediately surrounding the calendar root.
3. **Taken from the Bitcoin blockchain**: The 80-byte block header for the attested height and the linked chain of headers back to the genesis block.
4. **Never needed for verification**: Every other submitter's digest in the calendar batch and every other transaction in the Bitcoin block. Their entire subtrees collapse into single 32-byte sibling hashes.

**The proof is valid if and only if the block Merkle root you recompute matches the Merkle root stored inside the 80-byte Bitcoin block header byte-for-byte.**

For clarity, the diagram above simplifies both trees to 4 leaves (2 levels). In a real Bitcoin block containing roughly 4,000 transactions, the block's Merkle tree has `⌈log₂(4,000)⌉ = 12` levels, so the `.ots` file stores roughly 12 sibling hashes for the block tree alone.

### Step-by-step manual verification walkthrough

The walkthrough below traces a **real 1,238-byte upgraded OpenTimestamps proof** anchored in Bitcoin mainnet block `#975431`, so you can verify every intermediate hash, transaction byte, and block header value independently.

#### Step 1: Retrieve the exact revision bytes and compute the leaf hash

When an artifact has multiple revisions (`v1`, `v2`, `v3`), each `.ots` file verifies **only the exact bytes of the revision it was stamped for**—never a later edited version. Fetch the immutable snapshot referenced by that version's `snapshot_ref` (for example, an archived object version, a frozen database blob, or an exact Git commit):

```bash
git show <commit-sha>:<path/to/artifact> > artifact-v1.bin
shasum -a 256 artifact-v1.bin
```

This yields the 32-byte digest (`H₀`), `16efa7abadaf4f86969bacbf0f7db2acce22d88927760d01d82b13e71903281b`, which is the starting leaf at the top of the calendar's Merkle tree.

#### Step 2: Inspect the `.ots` recipe and climb the calendar's Merkle tree

An `.ots` file is not an opaque signature—it is a deterministic sequence of `append`, `prepend`, and `sha256` operations. Inspecting the receipt prints the entire recipe:

```bash
npx --package=opentimestamps ots-cli.js info v1.ots
```

The decoded output reveals all three segments of the trace (abbreviated with `...` where intermediate sibling levels repeat):

```text
File sha256 hash: 16efa7abadaf4f86969bacbf0f7db2acce22d88927760d01d82b13e71903281b
Timestamp:
append 432c9ad4330a567a
sha256
prepend c81dd1e2e31c1f8487185dc055accd5c0fe38a368ddb8978b664fb789ec08ed5
sha256
... (16 more calendar sibling steps) ...
prepend 37ae5dac947a52365e5c070f414a0881f38ec5782998f81e332f41d77250686f
sha256
prepend 010000000115f8e938e0af9b86ce909cf7bb104647428a21459b29435d446df4e4011c32860000000000feffffff0275aa000000000000160014623c2e78f361a4b1c7b93a33570701c1b996b2e70000000000000000226a20
append 46e20e00
# transaction id 8a45961925c0a76f953fa9c4c741bfdf3d46074341a94d129c87ebfc6e28254f
sha256
sha256
prepend e532b8dd39c6f34518d95bbcb281e74a69b10f6844f020d6675a9b50a3ed097f
sha256
sha256
... (11 more block sibling steps, each followed by double sha256) ...
verify BitcoinBlockHeaderAttestation(975431)
# Bitcoin block merkle root affcd985cdea192f1fba9fa3cfb3be5b00b8ac359552aa91685ebff7882fbb72
```

First, confirm that `File sha256 hash` equals the digest computed in Step 1 (`H₀`). Then execute the calendar operations sequentially on raw binary bytes (not ASCII hex strings): `append` places the sibling or nonce on the right (`H₁ = SHA256(H₀ || 432c9ad4330a567a)`), and `prepend` places it on the left (`H₂ = SHA256(c81dd1e2...9ec08ed5 || H₁)`).

Inside the **calendar's Merkle tree**, each level applies **single SHA-256**. Executing all 18 calendar SHA-256 steps in this receipt yields the 32-byte **Calendar Merkle Root**: `50248564725d9b322e82f2f2dbe8edd0146ed04215ea15d32616ddbb4ee24be3`.

#### Step 3: Reconstruct the raw Bitcoin transaction and compute `txid`

Immediately after the calendar root, two unusually shaped operations appear: an **89-byte `prepend`** (`010000000115f8e938...0000000000000000226a20`) and a **4-byte `append`** (`46e20e00`). Rather than Merkle siblings, these are the **raw serialized bytes of the calendar's Bitcoin transaction** wrapping the recomputed 32-byte calendar root:

| Byte slice | Length | Field in serialized Bitcoin transaction |
| :--- | :--- | :--- |
| `01000000` | 4 B | Transaction `version` (1, little-endian) |
| `01 15f8e938...feffffff` | 42 B | Input count (`01`) + single UTXO input |
| `02 75aa0000...b996b2e7` | 32 B | Output count (`02`) + calendar `change` output |
| `0000000000000000 22 6a 20` | 11 B | Output 1: 0 satoshis, 34-byte script (`0x22`), **`OP_RETURN` (`0x6a`)**, push 32 bytes (`0x20`) |
| *`50248564...4ee24be3`* | **32 B** | **Recomputed Calendar Merkle Root** |
| `46e20e00` | 4 B | Transaction `locktime` (block `975,430`, little-endian) |

Concatenating `prefix || calendar_root || suffix` yields the complete **125-byte non-SegWit serialized transaction**. (Depending on how a calendar orders its outputs, `change` may appear before or after `OP_RETURN`, which simply shifts how many bytes sit in `prepend` versus `append`.)

Applying Bitcoin's **double SHA-256** (`SHA256(SHA256(raw_tx))`) to those 125 bytes produces the transaction hash:

* **Internal byte order** (little-endian, used inside the block tree): `4f25286efceb879c124da9414307463ddfbf41c7c4a93f956fa7c0251996458a`
* **Display byte order** (byte-reversed, used by block explorers and RPC): `8a45961925c0a76f953fa9c4c741bfdf3d46074341a94d129c87ebfc6e28254f`

That byte reversal is a classic Bitcoin gotcha: block explorers and `bitcoin-cli` display `txid`s reversed, whereas Bitcoin's Merkle tree hashes transactions in raw internal byte order (`4f25286e...`).

#### Step 4: Climb the Bitcoin block's Merkle tree

Starting from the **internal** 32-byte `txid`, execute the remaining operations in the `.ots` receipt. After every `prepend` or `append`, `sha256` appears **twice** because Bitcoin's block Merkle tree applies **double SHA-256** at every level (`Mᵢ = SHA256(SHA256(left || right))`).

In block `#975431`, there are exactly **12 sibling hashes** (`2¹² = 4,096` transaction slots). After the twelfth double SHA-256, the calculation reaches the 32-byte **Block Merkle Root**:

* **Internal byte order** (stored verbatim in the 80-byte block header): `72bb2f88f7bf5e6891aa529535acb8005bbeb3cfa39fba1f2f19eacd85d9fcaf`
* **Display byte order** (reversed for explorers): `affcd985cdea192f1fba9fa3cfb3be5b00b8ac359552aa91685ebff7882fbb72`

#### Step 5: Verify against the 80-byte block header and header chain

Every Bitcoin block header is a fixed **80-byte** structure: `version` (bytes `0..3`), `prev_block_hash` (`4..35`), `merkle_root` (`36..67`), `time` (`68..71`), `bits` (`72..75`), and `nonce` (`76..79`).

Verification finishes with two checks against the blockchain:

1. **Exact Merkle root match**: Bytes `36..67` of block `#975431`'s 80-byte header must equal your recomputed internal Merkle root (`72bb2f88...85d9fcaf`) byte-for-byte.
2. **Proof-of-Work and chain continuity**: `SHA256(SHA256(header))` must satisfy the difficulty target encoded in `bits`, and `prev_block_hash` must link continuously through the header chain back to Bitcoin's genesis block. Because all ~975,000 headers since 2009 occupy roughly **78 MB** (`80 bytes × 975,000`), a verifier can perform this entire check completely offline with no multi-hundred-gigabyte full node required.

### Why inclusion cannot be forged

Why does this single 32-byte equality prove that your exact payload bytes existed by block `#975431`?

* **Avalanche sensitivity**: Changing a single bit anywhere in the payload—even a comma or trailing newline—completely scrambles `H₀`. Every downstream hash (the calendar root, the 125-byte transaction's `txid`, and all 12 block-tree parents) diverges, and the computed Merkle root will not match bytes `36..67` of the block header.
* **Preimage and collision resistance**: Because SHA-256 is one-way, finding any alternative payload that evaluates to the same committed Merkle root through that operation chain requires on the order of `2¹²⁸` to `2²⁵⁶` operations—computationally infeasible even with quantum hardware.

### Independent audit options

Depending on your threat model and available infrastructure, you can execute this verification at three levels of independence:

1. **Zero-tooling spot check via any public block explorer**: Look up the transaction (`8a459619...`) on any independent explorer such as [mempool.space](https://mempool.space/tx/8a45961925c0a76f953fa9c4c741bfdf3d46074341a94d129c87ebfc6e28254f) or [blockstream.info](https://blockstream.info/tx/8a45961925c0a76f953fa9c4c741bfdf3d46074341a94d129c87ebfc6e28254f). Confirm that its `OP_RETURN` output carries the exact 32-byte calendar root (`50248564...4ee24be3`) and that [block `#975431`](https://mempool.space/block/975431) records the exact Merkle root (`affcd985...82fbb72`).
2. **Automated CLI verification against your own Bitcoin node**: If you run a local `bitcoind` with RPC credentials in your standard `bitcoin.conf` (`~/.bitcoin/bitcoin.conf` on Linux or `~/Library/Application Support/Bitcoin/bitcoin.conf` on macOS), the Node.js OpenTimestamps CLI queries it automatically—no third-party explorer involved; pass `-i` to skip the local node and fall back to public block explorers as semi-trusted header oracles:
   ```bash
   npx --package=opentimestamps ots-cli.js verify v1.ots -f artifact-v1.bin
   npx --package=opentimestamps ots-cli.js verify -i v1.ots -f artifact-v1.bin
   ```
   *(If you use the reference Python client `opentimestamps-client`, you can also point `ots --bitcoin-node http://user:pass@127.0.0.1:8332 verify v1.ots -f artifact-v1.bin` at an explicit RPC endpoint.)*
3. **Browser convenience**: When no local node is available, dragging the exact revision file and its `.ots` receipt into [opentimestamps.org](https://opentimestamps.org) recomputes the Merkle branch client-side and queries public block explorers as semi-trusted header oracles.

### What Bitcoin actually verifies (and where signatures stay separate)

When an author's name is included directly inside the hashed payload (for example, in document frontmatter or a serialized record's metadata fields), verification collapses into a single hash-based command with no external keyservers or X.509 certificates.

It is important to state the cryptographic guarantee with precision: **anyone can verify that this exact version, bearing that name, existed by that Bitcoin block.** Bitcoin consensus proves chronological existence of those exact bytes—it does not authenticate who typed the name. If a reader needs to verify an author's affirmative endorsement independently (for example, to authenticate a software release channel or prevent a party from repudiating a binding commitment), that is a separate reason to verify a detached cryptographic signature alongside the timestamp.

---

## Conclusion

Treating decentralized timestamps as storage-agnostic, out-of-band cryptographic anchors yields a durable, zero-fee architecture for verifiable digital priority:

1. **Decouple synchronous paths from blockchain latency**: Treat stamping and upgrading as asynchronous operational cycles. Persist pending receipts upfront, keep build and serving paths strictly synchronous and offline, and let on-chain confirmation settle in the background without blocking release.
2. **Hash immutable bytes and append revisions**: Avoid fragile normalization code, preserve exact byte snapshots (enforcing `eol=lf` in Git or storing frozen serialized payloads in databases), and retain every historical `.ots` receipt in an append-only index so typo fixes and edits never invalidate earlier proofs.
3. **Keep priority and endorsement distinct**: Include author metadata in the raw hashed payload so anyone can verify that a specific revision, bearing that byline, existed by a given block—and layer detached digital signatures only where independent endorsement or non-repudiation is required.
4. **Verify independently down to the header**: An upgraded `.ots` receipt is compact (roughly 1.2 KB for a single calendar, or ~5 KB with four-calendar redundancy) and completely self-contained, letting any third party trace a payload's SHA-256 digest step-by-step into an 80-byte Bitcoin block header using nothing but open-source tools and a trusted header chain.
