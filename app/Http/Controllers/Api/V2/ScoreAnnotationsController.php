<?php

namespace App\Http\Controllers\Api\V2;

use App\Http\Controllers\Controller;
use App\Piece;
use App\Services\Api\V2\{PieceAccess, PieceResponse, Response};
use App\Services\Pieces\ScoreAnnotations;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

class ScoreAnnotationsController extends Controller
{
    public function show(Request $request, string $piece, ScoreAnnotations $annotations)
    {
        return $this->handle($request, $piece, $annotations, false);
    }

    public function update(Request $request, string $piece, ScoreAnnotations $annotations)
    {
        return $this->handle($request, $piece, $annotations, true);
    }

    private function handle(Request $request, string $id, ScoreAnnotations $annotations, bool $write)
    {
        $user = $request->user();
        $piece = Piece::query()->setEagerLoads([])->select('pieces.*')->findOrFail($id);
        $score = app(PieceResponse::class)->score($piece, app(PieceAccess::class)->forUser($user, $piece));
        if ($score['mode'] === 'blocked') {
            return Response::error('score_access_denied', 'This score requires membership.', 403);
        }
        if ($score['mode'] !== 'full') {
            return Response::error('score_unavailable', 'This piece has no score available for annotations.', 404);
        }
        if (strlen($request->getContent()) > ScoreAnnotations::MAX_BYTES) {
            return Response::error('payload_too_large', 'Send at most 2000000 bytes.', 413);
        }

        $input = $write ? $this->snapshot($request) : $request->query();
        $allowed = $write ? ['score', 'fingerprint', 'revision', 'marks'] : ['score', 'fingerprint'];
        if (array_diff(array_keys($input), $allowed) || ($write && $request->query())) {
            throw ValidationException::withMessages(['request' => 'Unexpected annotation request fields.']);
        }
        $identity = $annotations->identity($user, $piece, $input);
        if (!$write) {
            return Response::data($annotations->read($identity));
        }

        $saved = $annotations->save($identity, $input);
        return Response::data(['revision' => $saved['revision']]);
    }

    private function snapshot(Request $request): array
    {
        // Laravel decodes {} and [] alike. Only an explicit marks array can clear the score.
        $body = json_decode($request->getContent(), false, 16);
        if (!$request->isJson() || !$body instanceof \stdClass || !is_array($body->marks ?? null)) {
            throw ValidationException::withMessages(['marks' => 'Send a JSON object with a marks array.']);
        }
        foreach ($body->marks as $i => $mark) {
            if (isset($mark->points) && !is_array($mark->points)) {
                throw ValidationException::withMessages(["marks.$i.points" => 'Send points as an array.']);
            }
        }
        return $request->json()->all();
    }
}
