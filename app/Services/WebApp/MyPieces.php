<?php

namespace App\Services\WebApp;

use App\{FavoriteFolder, Piece, User};
use Illuminate\Support\Facades\Cache;

/** Account library and Suggestions shared by the browser tab and iOS. */
class MyPieces
{
    public function folders(User $user)
    {
        return $user->favoriteFolders()->alphabetical('name')->orderBy('id')->get();
    }

    public function favorites(User $user, ?FavoriteFolder $folder = null)
    {
        // Include the user's old unfiled rows only as inputs to User::suggestions.
        $query = $user->favorites()->without('favorites')->withPivot('id', 'favorite_folder_id', 'order')
            ->with('tags')->has('composer')->orderByDesc('favorites.id');
        if ($folder) {
            return $query->wherePivot('favorite_folder_id', $folder->id)->get();
        }
        $pieces = $query->where(function ($q) use ($user) {
            $q->whereNull('favorites.favorite_folder_id')->orWhereIn('favorites.favorite_folder_id',
                $user->favoriteFolders()->select('id')->getQuery());
        })->get();
        $user->setRelation('favorites', $pieces);
        return $pieces;
    }

    public static function visibleRows($query, FavoriteFolder $folder)
    {
        return $query->where('user_id', $folder->user_id)->whereHas('piece.composer')->orderBy('id');
    }

    public function grouped($pieces)
    {
        return $pieces->toBase()->filter(fn ($piece) => $piece->pivot->favorite_folder_id !== null)
            ->groupBy('pivot.favorite_folder_id')->map(function ($group) {
                return $group->sortBy([['pivot.order', 'asc'], ['pivot.id', 'asc']])->values();
            });
    }

    public function suggestions(User $user, bool $web = true)
    {
        if (!app(AccessPolicy::class)->available('personalization', $user)) return collect();
        if (!$user->relationLoaded('favorites')) $this->favorites($user);

        // The site draws on each page load. Concurrent clients in the same second
        // share only the ordered IDs, never the models, hearts or permissions.
        $key = 'my-pieces.suggestions:'.$user->id.':'.now()->timestamp.':'.hash('sha256',
            json_encode($user->favorites->pluck('pivot.id')->all()));
        $ids = Cache::get($key);
        if ($ids === null) {
            $draw = $user->suggestions(20)->filter(fn ($piece) => $piece->composer)->shuffle()->take(10)->values();
            if (Cache::add($key, $draw->pluck('id')->all(), 3)) return PieceCards::load($draw, $web);
            $ids = Cache::get($key, $draw->pluck('id')->all());
        }
        $pieces = Piece::with('tags')->has('composer')->whereKey($ids)->get()->keyBy('id');
        return PieceCards::load(collect($ids)->map(fn ($id) => $pieces->get($id))->filter()->values(), $web);
    }

    public function searchText(Piece $piece): string
    {
        return implode(' ', [$piece->name, $piece->short_name, $piece->composer->name, $piece->composer->short_name]);
    }
}
