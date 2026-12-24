<?php

namespace App\Http\Controllers\Api\V2;

use App\Http\Controllers\Controller;
use App\Services\Api\V2\{FavoriteFailure, FolderExports};
use Illuminate\Http\Request;
use Illuminate\Support\Facades\URL;

class FolderEscoreController extends Controller
{
    public function download(Request $request, string $asset, FolderExports $exports)
    {
        if (!URL::hasValidSignature($request, false)) {
            throw new FavoriteFailure('invalid_escore_link', 'Request a new eScore link.', 403);
        }
        $record = $exports->download($asset, (string) $request->query('nonce'));
        $disposition = $record['result']['preview'] ? 'inline' : 'attachment';
        return response($record['pdf'], 200, ['Content-Type' => 'application/pdf',
            'Content-Disposition' => $disposition.'; filename="escore.pdf"',
            'X-Content-Type-Options' => 'nosniff', 'Referrer-Policy' => 'no-referrer']);
    }
}
