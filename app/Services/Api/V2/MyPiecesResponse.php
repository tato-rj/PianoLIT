<?php

namespace App\Services\Api\V2;

use App\{FavoriteFolder, Piece, User};
use App\PDF\EscoreOptions;
use App\Services\WebApp\{AccessPolicy, FavoriteAccess, FolderEscore, MyPieces, PieceCards};
use App\Support\FolderPalette;
use Illuminate\Support\Facades\DB;

class MyPiecesResponse
{
    public function __construct(private MyPieces $library, private FavoriteAccess $access,
        private FolderEscore $export, private DiscoverResponse $summary, private PieceAccess $media)
    {
    }

    // A content revision also detects changes made outside v2, even within one second.
    // Include membership row IDs so removing and re-saving a piece invalidates old edits.
    public function revision(FavoriteFolder $folder, string $color, ?array $members = null): string
    {
        if ($members === null) {
            $members = MyPieces::visibleRows($folder->favorites(), $folder)
                ->pluck('piece_id', 'id')->all();
        }
        return 'r'.hash('sha256', json_encode([$folder->id, $folder->name, $folder->description, $color,
            $folder->getRawOriginal('updated_at'), $members], JSON_THROW_ON_ERROR));
    }

    public function checkRevision(FavoriteFolder $folder, ?string $match): void
    {
        if (!$match) throw new FavoriteFailure('precondition_required', 'Send the folder revision in If-Match.', 428);
        $color = FolderPalette::forUser($folder->user_id)->get($folder->id);
        if (!hash_equals('"'.$this->revision($folder, $color).'"', $match)) {
            throw new FavoriteFailure('folder_conflict', 'This folder changed. Reload it before trying again.', 412);
        }
    }

    public function listing(User $user): array
    {
        return DB::transaction(function () use ($user) {
            $this->assertReadable($user);
            $folders = $this->library->folders($user);
            $colors = FolderPalette::colorsFor($folders);
            $groups = $this->library->grouped($this->library->favorites($user));
            $unique = $groups->collapse()->unique('id')->values();
            $cards = $this->cards($user, PieceCards::load($unique, false));
            $items = $folders->map(fn ($folder) => $this->folder($user, $folder, $colors->get($folder->id),
                $groups->get($folder->id, collect()), $cards));
            return ['folder_count' => $items->count(), 'piece_count' => $items->sum('piece_count'),
                'can_create_folder' => $this->access->canCreate($user, $items->count()),
                'default_folder_color' => FolderPalette::suggest($colors), 'folders' => $items->values()->all()];
        });
    }

    public function detail(User $user, string $id): array
    {
        return DB::transaction(function () use ($user, $id) {
            $folder = $user->favoriteFolders()->findOrFail($id);
            $this->assertReadable($user);
            $pieces = $this->library->grouped($this->library->favorites($user, $folder))->get($folder->id, collect());
            return ['folder' => $this->folder($user, $folder, FolderPalette::forUser($user->id)->get($folder->id),
                $pieces, $this->cards($user, PieceCards::load($pieces, false)))];
        });
    }

    public function suggestions(User $user): array
    {
        return DB::transaction(function () use ($user) {
            $pieces = $this->cards($user, $this->library->suggestions($user, false));
            return ['piece_count' => count($pieces), 'pieces' => array_values($pieces),
                'personalization_enabled' => app(AccessPolicy::class)->available('personalization', $user)];
        });
    }

    private function assertReadable(User $user): void
    {
        if (!$this->access->canEdit($user)) throw new FavoriteFailure('favorite_folders_blocked', 'Favorite folders are currently locked.', 403);
        if (!$this->access->canOrder($user)) throw new FavoriteFailure('favorite_saves_blocked', 'Pieces in favorite folders are currently locked.', 403);
    }

    private function folder(User $user, FavoriteFolder $folder, string $color, $pieces, array $cards): array
    {
        $rows = $pieces->map(fn ($piece) => $cards[$piece->id])->values();
        return [
            'id' => (string) $folder->id, 'name' => $folder->name, 'color' => $color,
            'updated_at' => optional($folder->updated_at)->toIso8601ZuluString(),
            'revision' => $this->revision($folder, $color, $pieces->pluck('id', 'pivot.id')->all()),
            'piece_count' => $rows->count(), 'can_edit' => $this->access->canEdit($user), 'can_delete' => true,
            'can_add_piece' => $this->access->canAdd($user, $rows->count()),
            'can_reorder' => $rows->count() > 1 && $this->access->canOrder($user),
            'can_play_all' => $rows->contains('can_play_audio', true),
            'can_create_escore' => $rows->contains('can_include_in_escore', true),
            'escore_defaults' => EscoreOptions::defaults($folder->name, $folder->description),
            'pieces' => $rows->all(),
        ];
    }

    private function cards(User $user, $pieces): array
    {
        if ($pieces->isEmpty()) return [];
        $memberships = app(FavoriteFolders::class)->memberships($user, $pieces->pluck('id')->all());
        $restriction = $this->export->restriction($user);
        $cards = [];
        foreach ($pieces as $piece) {
            $ids = $memberships[$piece->id] ?? [];
            $reason = $this->export->exclusion($user, $piece) ?? $restriction;
            $cards[$piece->id] = $this->summary->piece($piece) + [
                'preview_title' => $piece->short_name, 'display_title' => $piece->long_name,
                'level_label' => $piece->extended_level_name, 'level_color' => $piece->level_name,
                'is_favorited' => (bool) $ids, 'favorite_folder_ids' => $ids,
                'can_play_audio' => $piece->hasAudio() && $piece->hasWebMediaAccess($user, 'audio')
                    && $this->media->forUser($user, $piece)['full_media'],
                'can_include_in_escore' => $reason === null, 'escore_exclusion' => $reason,
            ];
        }
        return $cards;
    }
}
