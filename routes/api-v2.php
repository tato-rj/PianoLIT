<?php

use App\Http\Controllers\Api\V2\{AuthController, CollectionsController, DiscoverController, ExploreController, FavoriteFoldersController, MatchTourController, PiecesController, ScoreAnnotationsController};
use App\Http\Middleware\Api\V2\Authenticate;
use Illuminate\Support\Facades\Route;

Route::post('auth/login', [AuthController::class, 'login'])->middleware('throttle:5,1,v2-login:')->name('auth.login');
// Capability URLs serve only prebuilt, bounded samples; never require/forward bearer.
Route::get('match-tour-media/{asset}/{kind}', [MatchTourController::class, 'media'])
    ->where(['asset' => '[a-f0-9]{64}', 'kind' => 'audio|excerpt|sample'])->name('match-tour-media');
Route::get('folder-escores/{asset}', [\App\Http\Controllers\Api\V2\FolderEscoreController::class, 'download'])
    ->where('asset', '[a-f0-9]{64}')->name('folder-escores.download');
Route::middleware(Authenticate::class)->group(function () {
    Route::post('auth/logout', [AuthController::class, 'logout'])->name('auth.logout');
    Route::get('discover', [DiscoverController::class, 'show'])->name('discover');
    Route::get('explore', [ExploreController::class, 'show'])->name('explore');
    Route::get('explore/pieces', [ExploreController::class, 'pieces'])->name('explore.pieces');
    Route::get('collections', [CollectionsController::class, 'index'])->name('collections.index');
    Route::get('collections/{collection}', [CollectionsController::class, 'show'])->where('collection', '[1-9][0-9]*')->name('collections.show');
    Route::get('pieces/{piece}', [PiecesController::class, 'show'])->where('piece', '[1-9][0-9]*')->name('pieces.show');
    Route::prefix('pieces/{piece}/score/annotations')->where(['piece' => '[1-9][0-9]*'])->group(function () {
        Route::get('', [ScoreAnnotationsController::class, 'show'])->name('pieces.score.annotations.show');
        Route::put('', [ScoreAnnotationsController::class, 'update'])->name('pieces.score.annotations.update');
    });
    Route::post('pieces/{piece}/view', [DiscoverController::class, 'view'])->where('piece', '[1-9][0-9]*')->name('pieces.view');
    Route::get('my-pieces', [FavoriteFoldersController::class, 'library'])->name('my-pieces');
    Route::get('my-pieces/suggestions', [FavoriteFoldersController::class, 'suggestions'])->name('my-pieces.suggestions');
    Route::get('favorite-folders/{folder}', [FavoriteFoldersController::class, 'show'])
        ->where('folder', '[1-9][0-9]*')->name('favorite-folders.show');
    Route::get('favorite-folders', [FavoriteFoldersController::class, 'index'])->name('favorite-folders.index');
    Route::middleware('throttle:30,1,v2-favorites-write:')->group(function () {
        Route::prefix('favorite-folders/{folder}')->where(['folder' => '[1-9][0-9]*'])->group(function () {
            Route::patch('', [FavoriteFoldersController::class, 'update'])->name('favorite-folders.update');
            Route::delete('', [FavoriteFoldersController::class, 'destroy'])->name('favorite-folders.destroy');
            Route::put('order', [FavoriteFoldersController::class, 'reorder'])->name('favorite-folders.reorder');
            Route::post('escore', [FavoriteFoldersController::class, 'export'])
                ->middleware('throttle:10,1,v2-folder-export:')->name('favorite-folders.export');
        });
        Route::post('favorite-folders', [FavoriteFoldersController::class, 'store'])->name('favorite-folders.store');
        Route::put('favorite-folders/{folder}/pieces/{piece}', [FavoriteFoldersController::class, 'save'])
            ->where(['folder' => '[1-9][0-9]*', 'piece' => '[1-9][0-9]*'])->name('favorite-folders.save');
        Route::delete('favorite-folders/{folder}/pieces/{piece}', [FavoriteFoldersController::class, 'remove'])
            ->where(['folder' => '[1-9][0-9]*', 'piece' => '[1-9][0-9]*'])->name('favorite-folders.remove');
    });
    Route::post('match-tours', [MatchTourController::class, 'start'])->middleware('throttle:10,1,v2-match-start:')->name('match-tours.start');
    Route::prefix('match-tours/{tour}')->where(['tour' => '[a-fA-F0-9-]{36}'])->group(function () {
        Route::get('', [MatchTourController::class, 'show'])->name('match-tours.show');
        Route::put('answers/{slot}', [MatchTourController::class, 'answer'])->where('slot', implode('|', \App\Services\Api\V2\MatchTours::SLOTS))->name('match-tours.answer');
        Route::get('result', [MatchTourController::class, 'result'])->name('match-tours.result');
    });
});
