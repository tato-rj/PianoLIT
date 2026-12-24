# My Pieces for iOS

Revision **2026-12-23.2** is live at [https://pianolit.com/api/v2](https://pianolit.com/api/v2). Use the existing Keychain bearer. The fourth tab can load every folder and piece after a fresh sign-in with one [GET /my-pieces](https://pianolit.com/api/v2/my-pieces). Load [GET /my-pieces/suggestions](https://pianolit.com/api/v2/my-pieces/suggestions) independently.

[Revision manifest and SHA-256 hashes](https://pianolit.com/api-handoff/v2/revisions/2026-12-23.2/manifest.yaml) · [OpenAPI 1.9.0](https://pianolit.com/api-handoff/v2/revisions/2026-12-23.2/openapi.yaml) · [Swift example](https://pianolit.com/api-handoff/v2/revisions/2026-12-23.2/examples/PianoLITV2Client.swift) · [Palette](https://pianolit.com/api-handoff/v2/revisions/2026-12-23.2/fixtures/folder-palette.json) · [Heart picker](favorite-folders.md)

## Request rules

Paths below are relative to the live base. Send `Accept: application/json` and `Authorization: Bearer <access_token>` to the API. Send `Content-Type: application/json` for JSON bodies. The signed PDF download is a separate, credential-free GET. Never forward a bearer to a resource, artwork, purchase or web URL. Never send `user_id`, cookies or CSRF tokens. Keep IDs as positive decimal strings without leading zeroes.

Responses are private and no-store. JSON returns either `data` or `error` plus a fresh `meta.request_id`. All fields are required in responses unless explicitly nullable or marked optional in OpenAPI. GET requests record no history or analytics. Only record a confirmed piece-page open through the existing history operation. Cancel outstanding requests and discard account data, capabilities and pending retries on sign-out or account change.

| Operation | Request | Success |
| --- | --- | --- |
| Favorites | `GET /my-pieces` | 200 [Complete library](../fixtures/my-pieces.json), [empty account](../fixtures/my-pieces-empty.json) or [limited access](../fixtures/my-pieces-limited.json) |
| Suggestions | `GET /my-pieces/suggestions` | 200 [Ordered pieces](../fixtures/my-pieces-suggestions.json) or [empty](../fixtures/my-pieces-suggestions-empty.json) |
| Refresh | `GET /favorite-folders/{folder}` | 200 [Complete data.folder](../fixtures/my-pieces-folder.json) |
| Heart picker | `GET /favorite-folders?piece_id={piece}` | 200 [Picker exchanges](../fixtures/favorite-folders-flow.json) |
| Create | `POST /favorite-folders` | 201 [Compact mutation state](../fixtures/my-pieces-created.json), including retries |
| Save or remove | `PUT` or `DELETE /favorite-folders/{folder}/pieces/{piece}` | 200 Compact mutation state |
| Rename or recolor | `PATCH /favorite-folders/{folder}` | 200 Complete `data.folder` |
| Reorder | `PUT /favorite-folders/{folder}/order` | 200 Complete `data.folder` |
| Delete | `DELETE /favorite-folders/{folder}` | 200 [Deleted ID, totals and creation permission](../fixtures/my-pieces-deleted.json) |
| Preview or generate | `POST /favorite-folders/{folder}/escore` | 200 [PDF metadata and signed URL](../fixtures/my-pieces-escore.json) |
| Retrieve PDF | `GET` the returned `download_url` exactly | 200 `application/pdf` |

All samples are synthetic. The sample URL has an invalid signature by design. Use the result of a real export to test PDF delivery.

## Swift entry points

Use the existing `PianoLITV2Client`. Handle the two tab requests in separate tasks so either result can render first. The example decodes the standard row fields as `row.piece` and its account fields directly on `row`.

| Action | Swift method |
| --- | --- |
| Library and Suggestions | `myPieces()` and `myPiecesSuggestions()` |
| Refresh or edit | `favoriteFolder(id:)` and `updateFavoriteFolder(_:name:color:)` |
| Create | `createFavoriteFolder(name:pieceID:idempotencyKey:color:)` |
| Reorder or delete | `reorderFavoriteFolder(_:pieceIDs:)` and `deleteFavoriteFolder(_:)` |
| Render or fetch | `createFolderEscore(_:draft:idempotencyKey:)` and `downloadFolderEscore(_:accountID:)` |

Pass the original folder snapshot to revision-checked methods. The Swift sample quotes its revision. Capture the account ID from the current session before starting the export. The PDF helper checks it locally and sends no account ID. Keep the draft and retry UUID together until the outcome is known.

## Favorites and local search

The tab has no required piece, history, Discover dependency, pagination or search parameters. The server reads one consistent library snapshot from the web tables. Folders use database name order then numeric ID. Rows use saved drag order then membership ID. Keep the returned order. Missing pieces and pieces without a composer are excluded. A restricted recording or score still has a row. Unfiled legacy saves stay untouched.

* `folder_count` and `piece_count` are integers. Count every folder, including empty ones. Sum its memberships, counting a piece once in each containing folder. Every folder has exactly `piece_count` rows. Empty arrays represent empty lists.
* Use `can_create_folder` and the returned `default_folder_color`. The site chooses among the least-used colors, so the next suggestion can vary. To keep the displayed choice, submit it explicitly. The server resolves old uncolored folders using their position in the shared palette. [Folder palette](../fixtures/folder-palette.json) contains all twelve sRGB keys with tab, body, border, text, button background and text, and hover colors.
* Each folder includes `id`, `name`, `color`, nullable ISO 8601 UTC `updated_at`, opaque `revision`, counts, `pieces`, `escore_defaults` and Boolean `can_edit`, `can_delete`, `can_reorder`, `can_add_piece`, `can_play_all`, `can_create_escore`. Use the first two rows’ `preview_title` and `composer.short_name` for previews. Show the normal empty-folder state when there are no rows.
* `MyPiecesSummary` extends the complete Discover `PieceSummary` and its composer and targets. Use `display_title` for longer text. `level_label` and `level_color` carry the website’s extended level and base level key. Either can be null. A null `duration_seconds` means unknown or unavailable. Display known whole seconds as minutes and two-digit seconds. The compatibility performance field retains the existing Discover behavior.
* For each folder, join its name and every row’s `title`, `preview_title` (includes catalogue when applicable), `composer.name` and `composer.short_name` with spaces. The separate `catalogue` field is available for catalogue matching. Normalize text and input to Unicode NFD, strip U+0300 through U+036F and lowercase. Trim input, split on whitespace and require every term to be a substring anywhere in the folder. Terms may match different rows. An empty query shows all. Show the matching-folder count separately and preserve totals, ordering and both original previews.
* Refresh after returning from other clients. There is no push channel. Replace an open folder from its detail response. Refresh the full library for renamed folders, totals, defaults and memberships elsewhere. Avoid applying an older response over a later save.

## Suggestions and hearts

Use the server’s `data.pieces` order and `piece_count`. The website uses `User::suggestions(20)` with up to six most frequent saved tag names, including the historical unfiled inputs. It draws from highlighted pieces using its local search and removes saved matches from that candidate set. The no-tag fallback draws from highlights and can include saved pieces. The shared service shuffles and takes up to ten. It can return fewer. Concurrent loads for one account and unchanged saves in the same second share the ordered IDs. A later load can draw again. Discover’s daily `for_you` has different rules. Do not mix, rerank, refill or poll these lists.

Empty results return 200 with `pieces: []` and count zero. `personalization_enabled: false` distinguishes disabled personalization from an empty draw. Suggestions can load or fail independently of Favorites. Use each row’s current `is_favorited` and `favorite_folder_ids` (numeric folder ID order). Only a membership and folder owned by the account count. A second save increments the total. Removing one save leaves the heart filled until the last is gone.

## Folder changes

Keep the existing [heart picker, quotas and retry behavior](favorite-folders.md). Its list requires a piece ID. Bodyless PUT and DELETE set desired membership and can be repeated. Neither the picker nor membership changes require a revision. Use the returned memberships, count and heart state across screens. The compact mutation’s `folder` adds the current `color` and `revision`. Refresh before editing a complete folder if its rows may have changed.

Create with `{"name":"Recital","color":"aqua","piece_id":"1032"}`. Omit either optional field for automatic web color or an empty folder. Names are trimmed, unique per account and 3–36 characters. The folder and optional save commit together. Supply a fresh UUID `Idempotency-Key` per creation. Retain the same key and payload on retry. The optional key is valid for 24 hours across this account’s tokens. Omitting color preserves earlier receipt identity. An explicit color participates in the comparison. Replays return the folder’s current state and never recreate a deleted folder or reapply a removed save.

For PATCH, folder DELETE, reorder and eScore, send the last reviewed revision in double quotes, for example `If-Match: "r7"`. Pass the entire actual value. The owner and folder are locked before comparison. Changes in name, color, membership or order from the web or v2 invalidate an earlier state, including changes within one second. Never use timestamps for this check. On 412 refresh the folder, preserve the user’s draft and ask them to review changes. Do not blindly replay destructive actions.

* PATCH accepts `{"name":"Concert"}`, `{"color":"rose"}` or both. Omitted fields are retained.
* PUT order accepts `{"piece_ids":["1032","1050","1041"]}`. Send the complete saved piece order, including locked tracks. Use piece IDs. Duplicates, omissions, unknown IDs and empty arrays fail atomically.
* Confirm folder deletion on the device. Send DELETE without a body. It removes that folder and its memberships. The original pieces and other folders stay intact.

## Playback and eScore

The web player skips missing audio and enforces its preview or access limits when playback is attempted. Full native playback requires both the website’s audio permission and the existing native media grant. `media.audio` describes availability. Queue only `can_play_audio` rows in saved order and manage shuffle, loop and queue position locally. In a mixed folder keep unavailable rows visible. Disable full playback when `can_play_all` is false. Resolve the selected track through `GET /pieces/{id}` before playing. Require `media.audio.mode == "full"` and a non-null URL for the selected track. Skip a newly locked track. See [playback and tempo](score-annotations.md). Do not prefetch every piece or record opens for queue advancement.

1. Enable Create eScore only with `can_create_escore`. Copy `escore_defaults` and let the user edit the cover. The verified account supplies the creator. Never send a creator, source URL or path.
2. Show each row’s eligibility. Select only `can_include_in_escore` pieces. The nullable `escore_exclusion` explains an external licensed score, missing internal score, blocked export, unavailable eScore feature or locked favorites through `external_score`, `missing_score`, `export_blocked`, `escore_forbidden` or `favorites_locked`. A Free Pick alone gives no export entitlement. Let users exclude or reorder eligible pieces without changing the folder. Disable generation with no selection.
3. Review the ordered list, page options and edition notes. Request a preview with `preview: true`. Show its page count and index. After explicit confirmation request the final PDF with a **new** UUID and `preview: false`. Changes after preview require fresh review. Each POST requires a quoted `If-Match` and UUID `Idempotency-Key`. Keep the same UUID, revision and body only for an identical retry.

```json
{
  "title": "Recital",
  "piece_ids": ["2", "1"],
  "page_size": "a4",
  "blank_pages": true,
  "preview": false
}
```

| Request field | Type and behavior |
| --- | --- |
| `title` | Required nonblank string up to 160 characters |
| `subtitle`, `bottom_text`, `comment`, `edition_notes` | Optional nullable strings, maximum 160, 160, 600 and 4,000 characters respectively. Explicit blank or null clears text. |
| `color` | Optional nullable six-digit hex with leading #. The cover defaults to #00a2ff. Folder palette names apply only to folders. |
| `cover_style`, `page_size` | Optional strings. Choose `modern` or `reference` and `letter` or `a4`. |
| `title_page`, `page_numbers`, `composer_names`, `include_edition`, `blank_pages`, `preview` | Optional JSON booleans. Omitted settings use the folder defaults. Preview defaults to false. |
| `piece_ids` | Optional array of 1–1,000 unique eligible string IDs in PDF order. Omission selects all eligible scores in saved order. Any explicitly ineligible or foreign ID rejects the request. |

The shared website generator runs synchronously. The v2 request accepts up to 64 MiB of combined source PDFs. Split larger selections. No polling or job endpoint is needed. Success contains `filename`, UTC `expires_at`, `download_url`, `preview`, total `pages`, section page counts and ordered `entries` with piece ID, title, composer, page count and one-based absolute PDF start page. Printed folios start with the first piece.

The signed URL is a private capability. Fetch it without cookies or a bearer. Never log or persist it. Expect an inline preview or an attachment for the final PDF. The result and its account-scoped retry record expire after 15 minutes. Retries do not extend expiry. Cache loss can end availability earlier. The server rechecks the folder revision, account, eligibility and source versions. Request a new result after expiry. Never reuse a key for changed options. Present the sharing or printing control only for the authorized file.

## Errors and recovery

Account limits come from the saved web policy and current local membership, including trial, grace and super-user handling. Positive quota reductions still allow reads and removals. A fully blocked feature can return 403. Saving alone gives no media rights. Failed writes leave saved state unchanged.

| HTTP | Codes and action |
| --- | --- |
| 401 | `unauthenticated`. Recover the existing sign-in only for an API authentication failure. |
| 403 | `favorite_folders_blocked`, `favorite_saves_blocked`, `favorite_folder_limit_reached`, `favorite_piece_limit_reached`, `favorites_locked`, `escore_forbidden`, `no_eligible_scores`. Keep the session. A bad or expired download signature gives `invalid_escore_link`. |
| 404 | `not_found` for missing or unowned resources. A malformed route can return `request_failed`. Refresh the library. |
| 409 | `idempotency_conflict` for a different valid request under an active key. Retry `escore_busy` later with the same submission. Reload after `escore_changed`. |
| 410 | `escore_expired` when the signed result is gone. Generate a new one. |
| 412, 428 | [`folder_conflict`](../fixtures/my-pieces-conflict.json) or `precondition_required`. Refresh and review before retry. |
| 422 | [`invalid_request`](../fixtures/my-pieces-invalid.json) with `error.fields`. For `escore_too_large` reduce the selection. For `escore_unavailable` check the selected sources. |
| 429 | `rate_limited`. Honor `Retry-After` seconds. Limits include 120 outer requests per minute per IP, 30 folder writes per minute per account and 10 eScore submissions per minute per account. Retries count. |
| 500, 503 | `server_error` or result storage failure `escore_unavailable`. Retain the confirmed state and retry later. |

## Verification on December 23, 2026

* **Production** ran backend commit `e33d440a1`. Both the November 9 receipt migration and November 14 duration migration were already installed. All 755 recordings had durations at the check. No migration or backfill was run. Public HTTPS checks confirmed 401 and private no-store JSON for all eleven authenticated operations and 403 for an unsigned PDF link. Authenticated production application checks used temporary accounts and a local synthetic PDF. They verified a fresh library, 13 saved rows, web and v2 order, Suggestions, the enabled favorite-write flag, picker, multi-folder hearts, retry, foreign ownership, conflicts, edits, deletion, PDF generation, replay, signed delivery and revocation. The transaction rolled back and cleanup was verified.
* **Local** checks covered 168 focused PHP tests, 150 JavaScript tests and three isolated MySQL 8.4.2 web-write races. Synthetic libraries with 1 and 414 memberships each used 10 queries. The 414-row response was about 448 KB uncompressed. Actual size depends on metadata. A PDF text check confirmed selected page order. The Swift example compiled in Swift 5 mode on macOS and decoded all 11 My Pieces response fixtures. Six broader web test failures also reproduced on the unchanged baseline.
* **Pending** work includes staging, authenticated end-to-end iOS networking, device performance with large libraries and exports, iPhone and iPad UI, audio, PDFKit, offline retries and account switching. The manifest stays draft for native acceptance. Installed legacy versions continue to use their existing endpoints.
