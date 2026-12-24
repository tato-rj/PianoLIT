<?php

namespace App\Services\Api\V2;

use App\{FavoriteFolder, User};
use App\PDF\EscoreOptions;
use App\Services\Pieces\ScoreFiles;
use App\Services\WebApp\{FavoriteAccess, FolderEscore};
use App\Support\ProfileUrl;
use Illuminate\Support\Facades\{Cache, DB, URL};

/** Short-lived private results. No PDF, title or subscription state in the signed URL. */
class FolderExports
{
    public function __construct(private FolderEscore $export, private MyPiecesResponse $response)
    {
    }

    public function generate(User $user, string $id, ?string $match, string $key, array $options): array
    {
        ksort($options);
        $hash = hash('sha256', json_encode([$id, $match, $options], JSON_THROW_ON_ERROR));
        $asset = hash_hmac('sha256', $user->id.':'.$key, config('app.key'));
        $lock = Cache::lock('folder-escore.lock:'.$user->id, 180);
        if (!$lock->get()) throw new FavoriteFailure('escore_busy', 'An eScore is being prepared. Retry shortly.', 409);

        try {
            // Release SQL locks before rendering. Recheck the version and rights at delivery.
            [$folder, $pieces] = DB::transaction(function () use ($user, $id, $match, $options) {
                $folder = app(FavoriteAccess::class)->lockedFolder($user, $id);
                $this->response->checkRevision($folder, $match);
                $this->authorize($user);
                $pieces = $this->export->select($user, $this->export->pieces($folder), $options);
                if (!$pieces->count()) throw new FavoriteFailure('no_eligible_scores', 'This folder has no eligible scores.', 403);
                if ($pieces->count() > 1000) throw \Illuminate\Validation\ValidationException::withMessages(['piece_ids' => 'Select at most 1000 scores.']);
                return [$folder, $pieces];
            }, 3);

            $versions = $this->versions($pieces);
            $previous = Cache::get('folder-escore:'.$asset);
            if ($previous) {
                if (!hash_equals($previous['hash'], $hash)) {
                    throw new FavoriteFailure('idempotency_conflict', 'This Idempotency-Key was used with different request data.', 409);
                }
                if ($versions !== $previous['versions']) throw $this->changed();
                return $previous['result'];
            }

            $options += EscoreOptions::defaults($folder->name, $folder->description);
            try {
                $bytes = 0;
                foreach ($pieces as $piece) {
                    $source = app(ScoreFiles::class)->saved($piece->score_path);
                    $bytes += filesize($source);
                    if ($bytes > 64 * 1024 * 1024) throw new FavoriteFailure('escore_too_large', 'Choose fewer scores.', 422);
                }
                $generator = $this->export->generator($user, $folder, $pieces, $options);
                $pdf = $generator->generate()->output();
                $metadata = $generator->metadata();
                if (!is_string($pdf) || !str_starts_with($pdf, '%PDF-')) throw new \RuntimeException();
            } catch (FavoriteFailure $failure) {
                throw $failure;
            } catch (\Throwable $failure) {
                throw new FavoriteFailure('escore_unavailable', 'A score could not be processed. Check the selection and try again.', 422);
            }
            foreach ($metadata['entries'] as &$entry) $entry['id'] = (string) $entry['id'];
            unset($entry);
            $expires = now()->addMinutes(15);
            // A new render after cache eviction must never revive a previously issued URL.
            $nonce = bin2hex(random_bytes(16));
            $url = URL::temporarySignedRoute('api.v2.folder-escores.download', $expires, compact('asset', 'nonce'), false);
            $result = ['filename' => 'escore.pdf', 'expires_at' => $expires->copy()->utc()->toIso8601ZuluString(),
                'download_url' => MatchTourMedia::https(ProfileUrl::base()).$url,
                'preview' => $options['preview'] ?? false] + $metadata;
            $record = compact('nonce', 'hash', 'versions', 'match', 'result', 'pdf') + ['owner' => $user->id, 'folder' => $folder->id];
            if (!Cache::put('folder-escore:'.$asset, $record, $expires)) {
                throw new FavoriteFailure('escore_unavailable', 'Unable to save the eScore. Retry later.', 503);
            }
            return $result;
        } finally {
            $lock->release();
        }
    }

    public function download(string $asset, string $nonce): array
    {
        $record = Cache::get('folder-escore:'.$asset);
        if (!$record || !hash_equals($record['nonce'], $nonce)) throw new FavoriteFailure('escore_expired', 'Request a new eScore.', 410);
        $user = User::findOrFail($record['owner']);
        $folder = $user->favoriteFolders()->findOrFail($record['folder']);
        $this->authorize($user);
        $this->response->checkRevision($folder, $record['match']);
        $current = $this->export->pieces($folder)->keyBy('id');
        foreach ($record['versions'] as $id => $version) {
            $piece = $current->get($id);
            if (!$piece || $this->export->exclusion($user, $piece) || ScoreFiles::version($piece) !== $version) {
                throw $this->changed();
            }
        }
        return $record;
    }

    private function versions($pieces): array
    {
        return $pieces->mapWithKeys(fn ($piece) => [$piece->id => ScoreFiles::version($piece)])->all();
    }

    private function authorize(User $user): void
    {
        if ($code = $this->export->restriction($user)) {
            throw new FavoriteFailure($code, 'You cannot create an eScore from this folder.', 403);
        }
    }

    private function changed(): FavoriteFailure
    {
        return new FavoriteFailure('escore_changed', 'Score availability changed. Reload the folder.', 409);
    }
}
