<?php

namespace App\Services\Pieces;

use App\{Piece, User};
use Illuminate\Support\Facades\{DB, Validator};
use Illuminate\Validation\ValidationException;

/** Both editors replace one complete, ordered snapshot. Each caller authorizes its own principal. */
class ScoreAnnotations
{
    public const MAX_BYTES = 2000000;

    public function identity(User $user, Piece $piece, array $input): array
    {
        $data = Validator::make(array_intersect_key($input, ['score' => true, 'fingerprint' => true]), [
            'score' => ['required', 'string', 'regex:/\A[a-f0-9]{64}\z/'],
            'fingerprint' => ['required', 'string', 'regex:/\A[a-f0-9]{32,128}\z/'],
        ])->validate();
        $this->checkScore($piece, $data['score']);

        return [
            'user_id' => $user->id,
            'piece_id' => $piece->id,
            'score_key' => hash('sha256', $data['score'].':'.$data['fingerprint']),
        ];
    }

    private function checkScore(Piece $piece, string $version): void
    {
        if (!$piece->isPublicDomain || !$piece->score_path || !hash_equals(ScoreFiles::version($piece), $version)) {
            throw new ScoreAnnotationConflict('score_changed', 'The score has changed. Reload this page.');
        }
    }

    public function read(array $identity): array
    {
        $record = DB::table('score_annotations')->where($identity)->first();
        return [
            'revision' => $record ? (int) $record->revision : 0,
            'marks' => $record ? json_decode($record->marks, true, 512, JSON_THROW_ON_ERROR) : [],
        ];
    }

    public function save(array $identity, array $data): array
    {
        $revision = $data['revision'] ?? null;
        if (!is_int($revision) || $revision < 0 || $revision > 4294967294) {
            throw ValidationException::withMessages(['revision' => 'Send the last saved revision.']);
        }
        $marks = $data['marks'] ?? null;
        $this->validateMarks($marks);

        return DB::transaction(function () use ($identity, $data, $marks, $revision) {
            // Serialize against Piece::replaceScoreFile, including a replacement during validation.
            $piece = Piece::query()->setEagerLoads([])->select(['id', 'score_path', 'score_url'])
                ->sharedLock()->findOrFail($identity['piece_id']);
            $this->checkScore($piece, $data['score']);
            if ($revision === 0) {
                DB::table('score_annotations')->insertOrIgnore(array_merge($identity, [
                    'revision' => 0, 'marks' => '[]', 'created_at' => now(), 'updated_at' => now(),
                ]));
            }
            $row = DB::table('score_annotations')->where($identity)->lockForUpdate()->first();
            $previous = $row ? json_decode($row->marks, true, 512, JSON_THROW_ON_ERROR) : [];
            if (!$row || (int) $row->revision !== $revision) {
                // The response to this exact save may have been lost. Ignore object key order,
                // but never treat different numeric-looking text or IDs as equal.
                if ($row && (int) $row->revision === $revision + 1 && $this->sameMarks($previous, $marks)) {
                    return ['revision' => $revision + 1];
                }
                throw $this->conflict();
            }
            $updated = DB::table('score_annotations')->where($identity)->where('revision', $revision)->update([
                'marks' => json_encode($marks, JSON_THROW_ON_ERROR), 'revision' => $revision + 1, 'updated_at' => now(),
            ]);

            if (!$updated) throw $this->conflict();

            $old = collect($previous)->keyBy('id');
            $new = collect($marks)->keyBy('id');
            return ['revision' => $revision + 1, '_activity' => [
                'annotation_count' => $new->count(), 'created_count' => $new->keys()->diff($old->keys())->count(),
                'removed_count' => $old->keys()->diff($new->keys())->count(),
                'edited_count' => $new->filter(function ($mark, $id) use ($old) {
                    return isset($old[$id]) && !$this->sameMarks([$old[$id]], [$mark]);
                })->count(),
            ]];
        }, 3);
    }

    private function conflict(): ScoreAnnotationConflict
    {
        return new ScoreAnnotationConflict('annotation_conflict', 'Annotations changed in another tab or device. Reload saved markings before editing.');
    }

    private function sameMarks(array $saved, array $marks): bool
    {
        if ($saved != $marks) return false;
        foreach ($marks as $i => $mark) {
            if ($saved[$i]['id'] !== $mark['id'] || ($saved[$i]['text'] ?? null) !== ($mark['text'] ?? null)) return false;
        }
        return true;
    }

    // Validate in one pass. Expanding a Laravel wildcard for each coordinate of a large
    // drawing is quadratic. Always reject the whole snapshot on the first invalid mark.
    private function validateMarks($marks): void
    {
        if (!is_array($marks) || count($marks) > 1000 || array_values($marks) !== $marks) {
            throw ValidationException::withMessages(['marks' => 'Send an array of up to 1000 markings.']);
        }
        $seen = [];
        $common = ['id', 'type', 'page', 'color'];
        $textFields = array_merge($common, ['text', 'size', 'x', 'y']);
        $strokeFields = array_merge($common, ['points', 'width']);
        foreach ($marks as $i => $mark) {
            $id = $mark['id'] ?? null;
            $type = $mark['type'] ?? null;
            $page = $mark['page'] ?? null;
            $color = $mark['color'] ?? null;
            if (!is_string($id) || !preg_match('/\A[a-zA-Z0-9_-]{1,64}\z/', $id) || isset($seen[$id])) {
                throw ValidationException::withMessages(["marks.$i.id" => 'Use a unique marking ID.']);
            }
            $seen[$id] = true;
            if (!in_array($type, ['stroke', 'highlight', 'text'], true)
                || !is_int($page) || $page < 1 || $page > 2000
                || !is_string($color) || !preg_match('/\A#[a-fA-F0-9]{6}\z/', $color)) {
                throw ValidationException::withMessages(["marks.$i" => 'Check the type, page and color.']);
            }
            if ($type === 'text') {
                $text = $mark['text'] ?? null;
                if (array_diff(array_keys($mark), $textFields) || !$this->position($mark) || !$this->number($mark['size'] ?? null, .01, .08)
                    || !is_string($text) || trim($text) === '' || mb_strlen($text) > 80) {
                    throw ValidationException::withMessages(["marks.$i" => 'Check the text, position and font size.']);
                }
                continue;
            }
            $points = $mark['points'] ?? null;
            if (array_diff(array_keys($mark), $strokeFields) || !$this->number($mark['width'] ?? null, .001, .02)
                || !is_array($points) || !$points || count($points) > 1500 || array_values($points) !== $points) {
                throw ValidationException::withMessages(["marks.$i" => 'Check the stroke width and points.']);
            }
            foreach ($points as $j => $point) {
                if (!is_array($point) || count($point) !== 2 || !$this->position($point)) {
                    throw ValidationException::withMessages(["marks.$i.points.$j" => 'Send x and y between 0 and 1.']);
                }
            }
        }
    }

    private function position(array $value): bool
    {
        return $this->number($value['x'] ?? null, 0, 1) && $this->number($value['y'] ?? null, 0, 1);
    }

    private function number($value, float $min, float $max): bool
    {
        return (is_int($value) || is_float($value)) && $value >= $min && $value <= $max;
    }
}
