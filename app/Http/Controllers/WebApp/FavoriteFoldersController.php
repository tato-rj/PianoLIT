<?php

namespace App\Http\Controllers\WebApp;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use App\{FavoriteFolder, Piece, Favorite, User};
use App\Http\Requests\FavoriteFoldersForm;
use Illuminate\Validation\ValidationException;
use App\Services\WebApp\{FavoriteAccess, FolderEscore};
use App\Events\eScoreGenerated;
use Illuminate\Support\Facades\DB;

class FavoriteFoldersController extends Controller
{
    public function reorder(Request $request, FavoriteFolder $folder)
    {
        abort_unless($folder->user_id == auth()->id(), 403);

        $request->validate([
            'ids' => 'required|array',
            'ids.*' => 'required|integer|distinct',
        ]);

        DB::transaction(function () use ($request, $folder) {
            $user = auth('web')->user();
            $access = app(FavoriteAccess::class);
            $locked = $access->lockedFolder($user, $folder->id);
            if (!$access->canOrder($user)) $access->deny('Favorites are currently locked.');
            $access->reorder($locked, $request->ids);
        }, 3);

        return view('components.feedback.alert', [
            'color' => 'green',
            'message' => '<i class="fas fa-check-circle mr-2"></i>The order has been updated',
            'temporary' => true,
            'dismissible' => true,
            'floating' => 'top',
        ])->render();
    }

    public function pdf(Request $request, FavoriteFolder $folder)
    {
        abort_unless($folder->user_id == auth()->id(), 403);
        $user = auth('web')->user();
        $export = app(FolderEscore::class);
        $restriction = $export->restriction($user);
        abort_if($restriction, 403, $restriction === 'escore_forbidden' ? 'Go Premium to create eScores.' : 'Favorites are currently locked.');
        $options = \App\PDF\EscoreOptions::validate($request);
        $pieces = $export->select($user, $export->pieces($folder), $options);
        abort_if($pieces->isEmpty(), 403, 'No eligible scores are available in this folder.');

        try {
            $generator = $export->generator($user, $folder, $pieces, $options);
            $pdf = $generator->generate();

            if ($request->boolean('preview')) {
                return response()->json(array_merge($generator->metadata(), ['pdf' => base64_encode($pdf->output())]))->header('Cache-Control', 'private, no-store');
            }

            event(new eScoreGenerated(auth()->user(), $folder));
        } catch (\Exception $e) {
            if ($request->boolean('preview')) {
                report($e);
                return response()->json(['message' => 'One of these scores could not be processed. Adjust your selection or try again.'], 422);
            }
            bugreport($e);

            return back()->with('error', 'Sorry, one of the scores in this folder cannot be processed. This error has been reported and we will fix this issue soon!');
        }

        return $request->isMethod('post') ? $pdf->download() : $pdf->stream();
    }

    public function store(Request $request, FavoriteFoldersForm $form)
    {
        $piece = Piece::find($form->piece_id);
        $folder = DB::transaction(function () use ($form, $piece) {
            $access = app(\App\Services\WebApp\FavoriteAccess::class);
            $access->lock(auth('web')->user());
            $access->assertCreate(auth('web')->user());
            $folder = $access->createFolder(auth('web')->user(), $form->name, $form->color);
            if ($piece) {
                $access->assertAdd(auth('web')->user(), $folder);
                Favorite::toggle(auth('web')->user(), $piece, $folder);
            }
            return $folder;
        });
        \App\Activity\Actions::record($request, 'folder_created', [], 'folder', $folder->id);

        if ($piece) \App\Activity\Actions::record($request, 'favorite_changed', ['result' => true, 'folder_id' => $folder->id], 'piece', $piece->id);

        $folders = auth()->user()->favoriteFolders()->withCount(['favorites as piece_favorites_count' => function ($query) use ($piece) {
            $query->where('piece_id', optional($piece)->id);
        }])->lastUpdated()->get();

        if ($request->wantsJson())
        	return response()->json([
                'favorite' => $piece ? [
                    'piece_id' => $piece->id,
                    'is_favorited' => $piece->favorites()->where('user_id', auth('web')->id())->whereNotNull('favorite_folder_id')->exists(),
                ] : null,
                'html' => [
                    'list' => $piece ? view('webapp.piece.components.saveto.content', compact(['piece', 'folders']))->render() : null,
                    'flex' => null
                ]
            ]);

        return back()->with(['status' => 'You have a new folder!']);
    }

    public function update(Request $request, FavoriteFoldersForm $form, FavoriteFolder $folder)
    {
        $renamed = DB::transaction(function () use ($folder, $form) {
            $user = auth('web')->user();
            $access = app(FavoriteAccess::class);
            $locked = $access->lockedFolder($user, $folder->id);
            if (!$access->canEdit($user)) $access->deny('Favorite folders are currently locked.', 'folders');
            $attributes = ['name' => $form->name, 'description' => $form->description];
            if ($form->has('color')) $attributes['web_color'] = $form->color;
            $renamed = $locked->name !== $form->name;
            $access->editFolder($user, $locked, $attributes);
            return $renamed;
        }, 3);
        \App\Activity\Actions::record($request, $renamed ? 'folder_renamed' : 'folder_updated', [], 'folder', $folder->id);

        return back()->with(['status' => 'The folder has been updated.']);
    }

    public function destroy(Request $request, FavoriteFolder $folder)
    {
        if (! auth()->user()->favoriteFolders()->whereKey($folder->id)->exists())
            throw ValidationException::withMessages(['folder' => 'You must own this folder to make changes to it.']);

        DB::transaction(function () use ($folder) {
            $user = auth('web')->user();
            $access = app(FavoriteAccess::class);
            $access->removeFolder($user, $access->lockedFolder($user, $folder->id));
        }, 3);
        \App\Activity\Actions::record($request, 'folder_deleted', [], 'folder', $folder->id);

    	return back()->with(['status' => 'The folder has been removed.']);
    }
}
