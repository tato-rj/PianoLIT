<?php

namespace App\Services\WebApp;

use App\{Favorite, FavoriteFolder, User};
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\{Rule, ValidationException};
use App\Support\FolderPalette;

class FavoriteAccess
{
    public function lock(User $user)
    {
        // Serialize web/v2 additions per owner so concurrent requests share each cap.
        DB::table('users')->where('id', $user->id)->lockForUpdate()->first();
    }

    public function lockedFolder(User $user, $id): FavoriteFolder
    {
        $this->lock($user);
        return $user->favoriteFolders()->lockForUpdate()->findOrFail($id);
    }

    // Called inside the same owner transaction on both transports.
    private function uniqueName(User $user, string $name, ?FavoriteFolder $folder = null): void
    {
        $unique = Rule::unique('favorite_folders')->where('user_id', $user->id);
        if ($folder) $unique->ignore($folder->id);
        validator(['name' => $name], ['name' => [$unique]],
            ['name.unique' => 'You already have a folder with this name.'])->validate();
    }

    public function createFolder(User $user, string $name, ?string $color): FavoriteFolder
    {
        $this->uniqueName($user, $name);
        $colors = FolderPalette::preserveExisting($user->id);
        return FavoriteFolder::create(['user_id' => $user->id, 'name' => $name,
            'web_color' => $color ?? FolderPalette::suggest($colors)]);
    }

    public function editFolder(User $user, FavoriteFolder $folder, array $attributes): void
    {
        if (isset($attributes['name'])) $this->uniqueName($user, $attributes['name'], $folder);
        FolderPalette::preserveExisting($user->id);
        $folder->update($attributes);
    }

    public function removeFolder(User $user, FavoriteFolder $folder): void
    {
        FolderPalette::preserveExisting($user->id);
        $folder->delete();
    }

    public function canEdit(User $user): bool
    {
        return app(AccessPolicy::class)->cap('folders', $user) !== 0;
    }

    public function canOrder(User $user): bool
    {
        return $this->canEdit($user) && app(AccessPolicy::class)->cap('folder_pieces', $user) !== 0;
    }

    public function reorder(FavoriteFolder $folder, array $ids, string $field = 'ids'): void
    {
        $current = MyPieces::visibleRows($folder->favorites(), $folder)
            ->lockForUpdate()->pluck('favorites.id')->all();
        if (count($current) !== count($ids) || array_diff($current, $ids)) {
            throw ValidationException::withMessages([$field => 'Include each piece in this folder exactly once.']);
        }
        $folder->sort(array_values($ids));
        $folder->touch();
    }

    public function canCreate(User $user, int $count)
    {
        $cap = app(AccessPolicy::class)->cap('folders', $user);
        return $cap === null || $count < $cap;
    }

    public function canAdd(User $user, int $count)
    {
        $cap = app(AccessPolicy::class)->cap('folder_pieces', $user);
        return $cap === null || $count < $cap;
    }

    public function assertCreate(User $user)
    {
        if ($failure = $this->creationRestriction($user)) $this->deny($failure['message'], 'folders');
    }

    public function assertAdd(User $user, ?FavoriteFolder $folder)
    {
        if ($failure = $this->additionRestriction($user, $folder)) $this->deny($failure['message'], $failure['feature']);
    }

    // Transport-independent decisions shared by browser and bearer-authenticated writes.
    public function creationRestriction(User $user): ?array
    {
        if ($this->canCreate($user, $user->favoriteFolders()->count())) return null;
        return ['code' => app(AccessPolicy::class)->cap('folders', $user) === 0 ? 'favorite_folders_blocked' : 'favorite_folder_limit_reached',
            'message' => 'You have reached your favorite-folder limit.', 'feature' => 'folders'];
    }

    public function additionRestriction(User $user, ?FavoriteFolder $folder): ?array
    {
        if ($folder && app(AccessPolicy::class)->cap('folders', $user) === 0) {
            return ['code' => 'favorite_folders_blocked', 'message' => 'Favorite folders are currently locked.', 'feature' => 'folders'];
        }
        $count = Favorite::where('user_id', $user->id)->where('favorite_folder_id', optional($folder)->id)->count();
        if ($this->canAdd($user, $count)) return null;
        return ['code' => app(AccessPolicy::class)->cap('folder_pieces', $user) === 0 ? 'favorite_saves_blocked' : 'favorite_piece_limit_reached',
            'message' => 'You have reached the limit of pieces in this folder.', 'feature' => 'folder_pieces'];
    }

    public function deny(string $message, string $feature = 'folder_pieces')
    {
        if (request()->expectsJson()) {
            abort(response()->json(['message' => $message, 'errors' => ['access' => [$message]], 'access_prompt' => app(AccessPolicy::class)->promptTarget(auth('web')->user(), $feature)], 403));
        }
        throw ValidationException::withMessages(['access' => $message]);
    }
}
