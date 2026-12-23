<?php

namespace App\Http\Controllers\WebApp;

use App\Piece;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use App\Services\Pieces\ScoreAnnotations;

class ScoreAnnotationsController extends Controller
{
    public function __construct(private ScoreAnnotations $annotations)
    {
    }

    private function identity(Request $request, Piece $piece): array
    {
        $user = auth('web')->user();
        abort_unless($piece->hasWebMediaAccess($user, 'annotations'), 403);
        if (!$piece->score_path || !$piece->isPublicDomain) {
            abort(response()->json(['message' => 'No annotatable score is available for this piece.'], 404));
        }
        abort_if(strlen($request->getContent()) > ScoreAnnotations::MAX_BYTES, 413);
        return $this->annotations->identity($user, $piece, $request->only('score', 'fingerprint'));
    }

    public function show(Request $request, Piece $piece)
    {
        $data = $this->annotations->read($this->identity($request, $piece));
        return response()->json($data)->header('Cache-Control', 'private, no-store');
    }

    public function update(Request $request, Piece $piece)
    {
        $identity = $this->identity($request, $piece);
        $result = $this->annotations->save($identity, $request->only('score', 'revision', 'marks'));

        if (isset($result['_activity'])) {
            $id = (string) \Ramsey\Uuid\Uuid::uuid5(\Ramsey\Uuid\Uuid::NAMESPACE_URL, 'pianolit:annotation:'.implode(':', $identity).':'.$result['revision']);
            \App\Activity\Actions::record($request, 'annotation_saved', array_merge($result['_activity'], ['revision' => $result['revision']]), 'piece', $piece->id, $id);
            unset($result['_activity']);
        }

        return response()->json($result)->header('Cache-Control', 'private, no-store');
    }
}
