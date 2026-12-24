# Score annotations for iOS

Revision **2026-12-23.1** adds two operations at
`https://pianolit.com/api/v2/pieces/{piece}/score/annotations`.
Use the existing Keychain bearer, `Accept: application/json` and the canonical
decimal piece ID. PUT also needs `Content-Type: application/json`. Send no
user ID, subscription claim, browser cookie or CSRF token.

## Open the editor

1. Load `GET /api/v2/pieces/{piece}`. Check `data.account.annotations_supported`,
   `data.media.score.mode == "full"`, `pdf_url` and `version`. Disable editing if
   any requirement is missing. Fetch the **original** PDF with a plain request.
   Never send a bearer to a PDF, recording, image or purchase link.
2. Copy `media.score.version` verbatim into `score`. It identifies the stored path.
   Compute `fingerprint` from the downloaded PDF as described below.
3. GET the snapshot before enabling changes. A failed read must never initialize
   an empty editable score. The response contains all pages, in painting order,
   with no pagination. A new score has revision 0 and an empty array.
4. Keep one in-flight save per account, piece, version and fingerprint. Cancel
   pending work on account changes and ignore stale responses. Refresh on reopen
   or return to the foreground when clean. This is request-based sync. There is
   no live push, automatic merge or shared undo stack.

### PDF identity

The server validates the current score version and keys the existing web record
by authenticated account, piece and the combination of version and fingerprint.
The client supplies the fingerprint. A different value selects a different
record, even if the path is unchanged. Use the exact bytes that the app displays.
Do not generate a UUID, hash the URL, re-save the PDF or use the second file ID.

The [Swift sample](PianoLITV2Client.swift) implements the web editor's PDF.js
2.3.200 `document.fingerprint`. Read the **raw bytes** of the first PDF trailer
`/ID` string, including leading zeros, and encode them as lowercase hex. If that
ID is absent, empty or exactly 16 zero bytes, use the lowercase MD5 of the
first 1,024 original bytes, padding a shorter file with zero bytes to 1,024.
This is a compatibility identifier only. The accepted fingerprint length is
32–128 hex characters. If parsing fails or the length is unsupported, keep
editing disabled. Never guess a replacement identity.

```swift
// Capture accountID alongside the piece request. Use the PDF returned by its pdf_url.
let identity = try V2ScoreIdentity(accountID: accountID, detail: detail, originalPDF: pdfBytes)
let snapshot = try await client.scoreAnnotations(identity)
var marks = snapshot.marks
var revision = snapshot.revision
// After an edit, freeze the complete array and save the last acknowledged revision.
let pending = marks
revision = try await client.saveScoreAnnotations(identity, revision: revision, marks: pending)
```

## Example requests and responses

These values match the [synthetic piece](../fixtures/piece-full.json).
Replace the example ID, score and fingerprint with the current values.

```http
GET /api/v2/pieces/1/score/annotations?score=c95f0c8283e90dbf2eb8fe8fa6b8fe6e4243ce3ff827adf9a116adda2dd5fb6a&fingerprint=0123456789abcdef0123456789abcdef
Accept: application/json
Authorization: Bearer <existing v2 token>
```

```json
{"data":{"revision":0,"marks":[]},"meta":{"request_id":"00000000-0000-4000-8000-000000000001"}}
```

```http
PUT /api/v2/pieces/1/score/annotations
Accept: application/json
Content-Type: application/json
Authorization: Bearer <existing v2 token>

{
  "score": "c95f0c8283e90dbf2eb8fe8fa6b8fe6e4243ce3ff827adf9a116adda2dd5fb6a",
  "fingerprint": "0123456789abcdef0123456789abcdef",
  "revision": 0,
  "marks": [
    {"id":"pen_1","type":"stroke","page":1,"color":"#20252b","width":0.004,
     "points":[{"x":0.12,"y":0.25},{"x":0.36,"y":0.27}]},
    {"id":"highlight-2","type":"highlight","page":1,"color":"#FFE066","width":0.02,
     "points":[{"x":0.1,"y":0.4},{"x":0.8,"y":0.4}]},
    {"id":"label3","type":"text","page":2,"color":"#1565c0","size":0.03,
     "x":0.25,"y":0.3,"text":"1 2 3"}
  ]
}
```

```json
{"data":{"revision":1},"meta":{"request_id":"00000000-0000-4000-8000-000000000002"}}
```

The next GET returns [all three marks at revision 1](../fixtures/score-annotations-full.json).
Other fixtures cover the [empty response](../fixtures/score-annotations-empty.json),
[first PUT](../fixtures/score-annotations-save.json), [acknowledgement](../fixtures/score-annotations-saved.json),
[clear request](../fixtures/score-annotations-clear.json) and [conflict](../fixtures/score-annotations-conflict.json).

## Geometry and mark formats

Use the visible PDF page rectangle after the document's crop and intrinsic
rotation. Exclude padding, margins, scroll offsets and gaps between pages.
The origin is the **top left**. X increases right and Y increases down.
Convert PDFKit coordinates to this displayed page space before normalizing.

- For a displayed page at `(left, top)` with dimensions `W × H`, store
  `x = (screenX - left) / W` and `y = (screenY - top) / H`. Both are numbers
  in [0, 1]. The web editor rounds point coordinates to five decimal places.
- Draw at `(left + x × W, top + y × H)`. Multiply **both** stroke width and
  font size by **W**. Recompute on zoom, layout changes and print.
- On an 800 × 1000 page the example text starts at baseline (200, 300) with
  size 24. The pen is 3.2 wide. Render in array order, later marks on top.

| Mark | Required fields and limits |
| --- | --- |
| All | Unique stable string `id` of 1–64 ASCII letters, digits, underscores or hyphens. String `type`. Integer `page` from 1 through 2000, starting at 1. String `color` in #RRGGBB format. |
| `stroke`, `highlight` | Numeric `width` from 0.001 to 0.02. Ordered `points` array of 1–1500 objects containing only numeric `x` and `y`. Join consecutive points with straight segments and round joins and caps. One point draws a dot. Pen opacity is 1 and highlight opacity is 0.45. |
| `text` | Numeric `x` and `y` at the left end of the text baseline. Numeric `size` from 0.01 to 0.08. Plain `text` of 1–80 characters after trimming. Use a single line. The web font is Arial or sans-serif, weight 600. |

Send exactly the fields for that mark type. Omit unused fields. No field
accepts null. Maximum 1,000 marks across all pages and 2,000,000 bytes for
the complete JSON body. The web editor targets 1,900,000 bytes for marks.
Check the actual page count locally. The API validates the page range.

## Editing, undo and conflicts

Each PUT replaces the full document snapshot, including unchanged pages.
Keep the ID on edits. To erase one mark, omit only that ID. To clear all
pages, send `"marks":[]` with the current identity and revision. The row keeps
its revision history counter. Undo and redo are local operations. Save their
resulting arrays with the **latest acknowledged revision**, even when restoring
an older drawing. Only the current snapshot is stored.

Use an integer revision from 0 through 4294967294. A successful PUT returns the
submitted value plus one. If edits arrive during a save, queue the newer
snapshot until the first save is acknowledged. On timeout retry the identical
snapshot with its original revision. If that exact result is still current,
the server returns the same acknowledgement without writing it again.

| HTTP | `error.code` | iOS action |
| --- | --- | --- |
| 401 | `unauthenticated` | Use the existing v2 sign-in recovery. |
| 403 | `score_access_denied` | Stop editing and refresh piece detail. Keep the session. Saved marks survive lost access. |
| 404 | `not_found`, `score_unavailable` | The piece is missing or has no eligible internal score. |
| 409 | `annotation_conflict` | Stop autosave, preserve the draft, GET current marks and offer reload or deliberate reconciliation. Never blindly retry against the new revision. |
| 409 | `score_changed` | Reload detail, the PDF and its identity. Never apply old coordinates to the replacement. |
| 413 | `payload_too_large` | Reduce the request size without silently discarding work. |
| 422 | `invalid_request` | Review `error.fields` and fix the payload. |
| 429 | `rate_limited` | Wait for `Retry-After` before retrying. |
| 500 | `server_error` | Retain the pending snapshot and retry safely. |

Use `meta.request_id` for support. Keep annotation content and tokens out of logs.
Both endpoints use private no-store responses. Reading annotations does not record
a piece open. No separate annotation analytics call is needed.

## Score and playback permissions

The current piece response supplies the following controls. Treat absent or
unknown flags and modes as denied. Recheck after account, membership or Free Pick
changes. Never infer access from a cached URL or a list summary.

| Action | Required fields from `data` | Native behavior |
| --- | --- | --- |
| Read and annotate | Full `media.score.mode`, non-null `pdf_url` and `version`, plus `account.annotations_supported` for editing | Load the original PDF, then overlay the account's marks. |
| Download | Full score with `pdf_url` and `media.score.can_download == true` | Save the original PDF. The file contains no account markings. |
| Print | Full score with `pdf_url` and `media.score.can_print == true` | Print locally. For web parity, render the current overlays onto each printed page. |
| Audio | `media.audio.mode == "full"` and a non-null URL for that track | Play the supplied `full`, `right_hand` or `left_hand` resource. Use available tracks only. |
| Tempo | Same permission as audio | Adjust playback speed locally. There is no server time-stretch, reference BPM, tempo sync or pre-rendered speed variant. |

Full native access comes from active membership, trial, grace period, the
super-user override or the current scheduled Free Pick for a signed-in account.
Free Pick access alone allows reading, annotations and playback. Download and
print require membership or the super-user override, including on the Free Pick.
An external score supplies a purchase link only. Blocked and unavailable scores
cannot be annotated or exported.

The existing plain media URLs remain compatible with installed apps. The native
app enforces the export controls. Original resource URLs do not independently
enforce download or printing restrictions. No extra API endpoint is needed for
native printing, exporting the original file or adjusting playback rate.
