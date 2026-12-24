<?php

namespace App\Http\Controllers\Api\V2;

use App\Http\Controllers\Controller;
use App\PDF\EscoreOptions;
use App\Services\Api\V2\{FavoriteFailure, FavoriteFolders, FolderExports, MyPiecesResponse, Response};
use App\Support\FolderPalette;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\{Rule, ValidationException};

class FavoriteFoldersController extends Controller
{
    private const ID = 'required|string|regex:/^[1-9][0-9]*$/D';

    public function library(Request $request, MyPiecesResponse $response)
    {
        $this->readOnly($request);
        return Response::data($response->listing($request->user()));
    }

    public function suggestions(Request $request, MyPiecesResponse $response)
    {
        $this->readOnly($request);
        return Response::data($response->suggestions($request->user()));
    }

    public function show(Request $request, string $folder, MyPiecesResponse $response)
    {
        $this->readOnly($request);
        return Response::data($response->detail($request->user(), $folder));
    }

    public function index(Request $request, FavoriteFolders $folders)
    {
        $this->readOnly($request, ['piece_id']);
        $input = Validator::make($request->query(), ['piece_id' => self::ID])->validate();
        return Response::data($folders->listing($request->user(), $input['piece_id']));
    }

    public function save(Request $request, string $folder, string $piece, FavoriteFolders $folders)
    {
        $this->emptyPayload($request);
        return Response::data($folders->change($request->user(), $folder, $piece, true));
    }

    public function remove(Request $request, string $folder, string $piece, FavoriteFolders $folders)
    {
        $this->emptyPayload($request);
        return Response::data($folders->change($request->user(), $folder, $piece, false));
    }

    public function store(Request $request, FavoriteFolders $folders)
    {
        $input = $this->folderInput($request, true);
        return Response::data($folders->create($request->user(), $input, $this->key($request)), 201);
    }

    public function update(Request $request, string $folder, FavoriteFolders $folders)
    {
        return Response::data($folders->modify($request->user(), $folder, $request->header('If-Match'),
            'edit', $this->folderInput($request, false)));
    }

    public function destroy(Request $request, string $folder, FavoriteFolders $folders)
    {
        $this->emptyPayload($request);
        return Response::data($folders->modify($request->user(), $folder, $request->header('If-Match'), 'delete'));
    }

    public function reorder(Request $request, string $folder, FavoriteFolders $folders)
    {
        $input = $this->objectPayload($request, ['piece_ids']);
        $this->validateIds($input);
        return Response::data($folders->modify($request->user(), $folder, $request->header('If-Match'), 'order', $input));
    }

    public function export(Request $request, string $folder, FolderExports $exports)
    {
        $input = $this->objectPayload($request, array_diff(array_keys(EscoreOptions::rules()), ['piece_ids.*']));
        if (array_key_exists('piece_ids', $input)) $this->validateIds($input);
        foreach (EscoreOptions::rules() as $field => $rules) {
            if (is_string($rules) && str_contains($rules, 'boolean') && array_key_exists($field, $input) && !is_bool($input[$field])) {
                throw ValidationException::withMessages([$field => 'Send a boolean.']);
            }
        }
        $key = $this->key($request, true);
        $options = EscoreOptions::validate($request);
        return Response::data($exports->generate($request->user(), $folder, $request->header('If-Match'), $key, $options));
    }

    private function folderInput(Request $request, bool $creating): array
    {
        $rules = ['name' => ($creating ? '' : 'sometimes|').'required|string|min:3|max:36',
            'color' => ['sometimes', 'required', 'string', Rule::in(FolderPalette::COLORS)]];
        if ($creating) $rules['piece_id'] = 'sometimes|'.self::ID;
        $input = $this->objectPayload($request, array_keys($rules));
        if (!$input) throw ValidationException::withMessages(['name' => 'Send a folder name or color.']);
        if (isset($input['name']) && is_string($input['name'])) $input['name'] = trim($input['name']);
        return Validator::make($input, $rules)->validate();
    }

    private function validateIds(array $input): void
    {
        $ids = $input['piece_ids'] ?? null;
        if (!is_array($ids) || !$ids) throw ValidationException::withMessages(['piece_ids' => 'Send a nonempty array of piece IDs.']);
        $seen = [];
        foreach ($ids as $id) {
            if (!is_string($id) || !preg_match('/^[1-9][0-9]*$/D', $id) || isset($seen[$id])) {
                throw ValidationException::withMessages(['piece_ids' => 'Send each decimal string ID only once.']);
            }
            $seen[$id] = true;
        }
    }

    private function key(Request $request, bool $required = false): ?string
    {
        $key = $request->header('Idempotency-Key');
        if (!$required && $key === null) return null;
        Validator::make(['Idempotency-Key' => $key], ['Idempotency-Key' => 'required|uuid'])->validate();
        return strtolower($key);
    }

    private function readOnly(Request $request, array $allowed = []): void
    {
        if (array_diff(array_keys($request->query()), $allowed) || $request->request->all()) {
            throw ValidationException::withMessages(['request' => 'Unexpected request fields.']);
        }
    }

    private function emptyPayload(Request $request): void
    {
        if ($request->query() || $request->getContent() !== '' && $this->objectPayload($request, []) !== []) {
            throw new FavoriteFailure('invalid_request', 'This operation accepts no request fields.', 422);
        }
    }

    private function objectPayload(Request $request, array $allowed): array
    {
        $json = json_decode($request->getContent());
        if (!$request->isJson() || !$json instanceof \stdClass || $request->query() || array_diff(array_keys((array) $json), $allowed)) {
            throw ValidationException::withMessages(['request' => 'Send a JSON object with only the documented fields.']);
        }
        return (array) $json;
    }
}
