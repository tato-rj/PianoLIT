<?php

namespace App\Services\WebApp;

use App\{FavoriteFolder, Piece, User};
use App\PDF\{EscoreOptions, PDFGenerator};

class FolderEscore
{
    public function restriction(User $user): ?string
    {
        $policy = app(AccessPolicy::class);
        if (!$policy->available('escores', $user)) return 'escore_forbidden';
        if ($policy->cap('folders', $user) === 0 || $policy->cap('folder_pieces', $user) === 0) return 'favorites_locked';
        return null;
    }

    public function exclusion(User $user, Piece $piece): ?string
    {
        if (!$piece->is_public_domain) return 'external_score';
        if (!$piece->score_path) return 'missing_score';
        if (!$piece->hasWebMediaAccess($user, 'exports')) return 'export_blocked';
        return null;
    }

    public function pieces(FavoriteFolder $folder)
    {
        return MyPieces::visibleRows($folder->favorites(), $folder)
            ->get()->pluck('piece');
    }

    public function select(User $user, $pieces, array $options)
    {
        $eligible = $pieces->filter(fn ($piece) => $piece && !$this->exclusion($user, $piece));
        return EscoreOptions::selectPieces($eligible, $options);
    }

    public function generator(User $user, FavoriteFolder $folder, $pieces, array $options): PDFGenerator
    {
        $options['comment'] = $options['comment'] ?? ($folder->description ?: 'for piano');
        $options['creator'] = $user->full_name;
        foreach ($pieces as $piece) {
            // Some historical paths still carry the local disk's public/ prefix.
            if (str_starts_with($piece->score_path, 'public/')) $piece->score_path = substr($piece->score_path, 7);
        }
        return app(PDFGenerator::class)->pieces($pieces)->request($options, true, true);
    }
}
