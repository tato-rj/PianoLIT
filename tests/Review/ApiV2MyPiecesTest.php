<?php

namespace Tests\Review;

use App\{Composer, Favorite, FavoriteFolder, Piece, Tag, User};
use App\Services\Api\V2\Tokens;
use App\Services\WebApp\AccessPolicy;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\{DB, Http, Mail, Redis, Storage};
use Illuminate\Support\Str;
use setasign\Fpdi\Fpdi;
use setasign\Fpdi\PdfParser\StreamReader;

class ApiV2MyPiecesTest extends ReviewTestCase
{
    private $user, $headers, $composer, $tag;
    private const TAB = '/api/v2/my-pieces';
    private const FOLDERS = '/api/v2/favorite-folders';

    public function setUp(): void
    {
        parent::setUp();
        $this->withExceptionHandling();
        $this->travelTo(carbon('2026-12-23 12:00:00'));
        $this->withoutMiddleware([\App\Http\Middleware\Logs\RecordWebAppLog::class, \App\Http\Middleware\UpdateLocation::class]);
        Redis::shouldReceive('get')->andReturn(null);
        Model::withoutEvents(function () {
            $this->user = create(User::class, ['super_user' => true]);
            $this->composer = create(Composer::class, ['name' => 'Clara Schumann', 'cover_path' => 'fixtures/clara.jpg',
                'biography' => 'Synthetic biography.', 'curiosity' => null]);
            $this->tag = create(Tag::class, ['name' => 'beginner', 'type' => 'level']);
        });
        $this->headers = ['Authorization' => 'Bearer '.app(Tokens::class)->issue($this->user)['access_token']];
    }

    private function folder($name, $color = null)
    {
        return FavoriteFolder::create(['name' => $name, 'web_color' => $color, 'user_id' => $this->user->id]);
    }

    private function piece($n, $attributes = [])
    {
        $piece = Model::withoutEvents(fn () => create(Piece::class, $attributes + ['name' => 'Study '.$n, 'nickname' => null,
            'cover_path' => 'fixtures/study.jpg', 'composer_id' => $this->composer->id, 'collection_name' => null,
            'catalogue_name' => 'Op.', 'catalogue_number' => $n, 'collection_number' => null, 'movement_number' => null,
            'key' => 'C major', 'highlighted_at' => now()->subDay(), 'score_url' => null, 'score_path' => "test-$n.pdf",
            'audio_path' => 'test.mp3', 'audio_duration_seconds' => 126]));
        $piece->tags()->attach($this->tag);
        return $piece;
    }

    private function add($folder, $piece, $order = 0)
    {
        $this->user->favorites()->attach($piece->id, ['favorite_folder_id' => optional($folder)->id, 'order' => $order]);
    }

    private function getFolder($folder)
    {
        return $this->getJson(self::FOLDERS.'/'.$folder->id, $this->headers)->assertOk()->json('data.folder');
    }

    private function match($folder)
    {
        return $this->headers + ['If-Match' => '"'.$folder['revision'].'"'];
    }

    private function fixture($name, $response)
    {
        if ($dir = getenv('PIANOLIT_LIBRARY_FIXTURES')) {
            file_put_contents($dir.'/'.$name.'.json', json_encode(json_decode($response->getContent()), JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT)."\n");
        }
    }

    public function test_fresh_sign_in_gets_every_piece_in_web_order_even_without_history()
    {
        $empty = $this->getJson(self::TAB, $this->headers)->assertOk()->assertJsonPath('data.folders', [])
            ->assertJsonPath('data.piece_count', 0)->assertJsonPath('data.folder_count', 0);
        $this->fixture('my-pieces-empty', $empty);
        $folder = $this->folder('Recital', 'aqua');
        $other = $this->folder('Another');
        $this->folder('Empty');
        $ids = [];
        foreach (range(1, 16) as $n) {
            $piece = $this->piece($n, $n === 3 ? ['audio_path' => null, 'score_url' => 'https://example.test/buy'] : []);
            $ids[] = (string) $piece->id;
            $this->add($folder, $piece, 16 - $n);
        }
        $this->add($other, $piece);
        $this->add(null, $piece);
        $response = $this->getJson(self::TAB, $this->headers)->assertOk()->assertJsonPath('data.folder_count', 3)
            ->assertJsonPath('data.piece_count', 17)->assertJsonPath('data.folders.0.color', 'sky')
            ->assertJsonPath('data.folders.1.pieces', [])->assertJsonPath('data.folders.2.name', 'Recital')
            ->assertJsonPath('data.folders.2.color', 'aqua')->assertJsonPath('data.folders.2.can_reorder', true)
            ->assertJsonPath('data.folders.2.pieces.0.favorite_folder_ids', [(string) $folder->id, (string) $other->id])
            ->assertJsonPath('data.folders.2.pieces.13.duration_seconds', null)
            ->assertJsonPath('data.folders.2.pieces.13.escore_exclusion', 'external_score')
            ->assertHeader('Cache-Control', 'no-store, private')->assertHeaderMissing('Set-Cookie')
            ->assertDontSee('test.mp3')->assertDontSee('test-3.pdf');
        $actual = $response->json('data.folders.2');
        $this->assertSame(array_reverse($ids), array_column($actual['pieces'], 'id'));
        $this->assertSame($actual, $this->getFolder($folder));
        $this->assertDatabaseCount('recently_viewed_pieces', 0);
        $this->assertDatabaseCount('activity_events', 0);
        $web = $this->actingAs($this->user, 'web')->get(route('webapp.my-pieces'))->assertOk();
        $this->assertSame($web->viewData('folderPreviews')->get($folder->id)->pluck('short_name')->all(),
            array_slice(array_column($actual['pieces'], 'preview_title'), 0, 2));
        $this->assertStringContainsString('Study 3', $web->viewData('folderSearch')->get($folder->id));
        Http::assertNothingSent();
        Mail::assertNothingSent();
    }

    public function test_color_create_replay_web_edits_revision_preconditions_and_folder_deletion()
    {
        $key = $this->headers + ['Idempotency-Key' => (string) Str::uuid()];
        $piece = $this->piece(1);
        $body = ['name' => ' Recital ', 'color' => 'aqua', 'piece_id' => (string) $piece->id];
        $first = $this->postJson(self::FOLDERS, $body, $key)->assertCreated()->assertJsonPath('data.folder.color', 'aqua');
        $this->fixture('my-pieces-created', $first);
        $folder = FavoriteFolder::firstOrFail();
        $url = self::FOLDERS.'/'.$folder->id;
        $initial = $this->getFolder($folder);
        $this->assertSame($first->json('data.folder.revision'), $initial['revision']);
        $this->patchJson($url, ['name' => 'Concert'], $this->headers)->assertStatus(428)->assertJsonPath('error.code', 'precondition_required');
        $this->patchJson($url, ['color' => 'unknown'], $this->match($initial))->assertStatus(422);
        $this->patchJson($url, ['color' => 'mint'], $this->match($initial))->assertOk()
            ->assertJsonPath('data.folder.name', 'Recital')->assertJsonPath('data.folder.color', 'mint');
        $this->postJson(self::FOLDERS, $body, $key)->assertCreated()->assertJsonPath('data.folder.color', 'mint');
        $this->postJson(self::FOLDERS, array_merge($body, ['color' => 'rose']), $key)->assertStatus(409);
        $before = $this->getFolder($folder);
        $this->actingAs($this->user, 'web')->patch(route('webapp.users.favorites.folders.update', $folder),
            ['name' => 'Renamed on web', 'color' => 'rose'])->assertRedirect();
        $conflict = $this->patchJson($url, ['color' => 'mint'], $this->match($before))->assertStatus(412)->assertJsonPath('error.code', 'folder_conflict');
        $this->fixture('my-pieces-conflict', $conflict);
        $after = $this->getFolder($folder);
        $this->assertSame('Renamed on web', $after['name']);
        $other = $this->folder('Another');
        $this->add($other, $piece);
        $this->add(null, $piece);
        $this->patchJson($url, ['name' => 'Another'], $this->match($after))->assertStatus(422);
        $this->delete($url, [], $this->match($before))->assertStatus(412);
        $delete = $this->delete($url, [], $this->match($after))->assertOk()->assertJsonPath('data.folder_count', 1)
            ->assertJsonPath('data.piece_count', 1)->assertJsonPath('data.deleted_folder_id', (string) $folder->id);
        $this->fixture('my-pieces-deleted', $delete);
        $this->assertDatabaseCount('favorites', 2);
        $this->assertDatabaseHas('pieces', ['id' => $piece->id]);
        $this->postJson(self::FOLDERS, $body, $key)->assertNotFound();
    }

    public function test_reorder_requires_complete_membership_and_rejects_lost_updates()
    {
        $folder = $this->folder('Winter');
        $a = $this->piece(1);
        $b = $this->piece(2, ['score_path' => null, 'audio_path' => null]);
        $this->add($folder, $a);
        $this->add($folder, $b, 1);
        $url = self::FOLDERS.'/'.$folder->id;
        $initial = $this->getFolder($folder);
        $ids = array_reverse(array_column($initial['pieces'], 'id'));
        foreach ([[], [$ids[0]], [$ids[1], $ids[1]], [$ids[1], '99999'], [1, 2], (object) $ids] as $invalid) {
            $this->putJson($url.'/order', ['piece_ids' => $invalid], $this->match($initial))->assertStatus(422);
        }
        $this->putJson($url.'/order', ['piece_ids' => $ids], $this->headers)->assertStatus(428);
        $result = $this->putJson($url.'/order', ['piece_ids' => $ids], $this->match($initial))->assertOk()
            ->assertJsonPath('data.folder.pieces.0.id', $ids[0]);
        $this->fixture('my-pieces-folder', $result);
        $this->fixture('my-pieces', $this->getJson(self::TAB, $this->headers)->assertOk());
        $this->assertSame($ids, $folder->favorites()->pluck('piece_id')->map(fn ($id) => (string) $id)->all());
        $this->putJson($url.'/order', ['piece_ids' => $ids], $this->match($initial))->assertStatus(412);
        $this->actingAs($this->user, 'web')->patchJson(route('webapp.users.favorites.folders.reorder', $folder),
            ['ids' => $folder->favorites()->pluck('id')->reverse()->values()->all()])->assertOk();
        $this->assertSame(array_reverse($ids), array_column($this->getFolder($folder)['pieces'], 'id'));
        $this->patchJson($url, ['name' => 'Stale edit'], $this->match($result->json('data.folder')))->assertStatus(412);
        $now = $this->getFolder($folder);
        $this->postJson(route('webapp.users.favorites.update', $a), ['folder_id' => $folder->id])->assertOk();
        $this->delete($url, [], $this->match($now))->assertStatus(412);
    }

    public function test_suggestions_match_web_order_and_respect_personalization()
    {
        $this->user->updateQuietly(['super_user' => false]);
        $folder = $this->folder('Another');
        $this->add($folder, $this->piece(1));
        foreach (range(2, 17) as $n) $this->piece($n);
        $response = $this->getJson(self::TAB.'/suggestions', $this->headers)->assertOk()->assertJsonPath('data.piece_count', 10);
        $this->fixture('my-pieces-suggestions', $response);
        $ids = array_column($response->json('data.pieces'), 'id');
        $web = $this->actingAs($this->user, 'web')->get(route('webapp.my-pieces'))->assertOk();
        $this->assertSame($ids, $web->viewData('suggestions')->pluck('id')->map(fn ($id) => (string) $id)->all());
        $this->assertNotContains('1', $ids);
        $policy = app(AccessPolicy::class);
        $rules = $policy->snapshot()['rules'];
        $rules['account']['personalization']['registered'] = 'blocked';
        $policy->save($rules, $policy->snapshot()['revision'], 1);
        $this->getJson(self::TAB.'/suggestions', $this->headers)->assertOk()
            ->assertJsonPath('data.pieces', [])->assertJsonPath('data.personalization_enabled', false);
    }

    public function test_tagless_suggestions_and_both_hearts_follow_each_membership()
    {
        $empty = $this->getJson(self::TAB.'/suggestions', $this->headers)->assertOk()
            ->assertJsonPath('data.pieces', [])->assertJsonPath('data.personalization_enabled', true);
        $this->fixture('my-pieces-suggestions-empty', $empty);
        $this->travel(1)->seconds();
        $a = $this->folder('Monday');
        $b = $this->folder('Tuesday');
        $piece = $this->piece(1);
        $piece->tags()->detach();
        $id = (string) $piece->id;
        $ids = [(string) $a->id, (string) $b->id];
        foreach ([['PUT', $a, [$ids[0]]], ['PUT', $b, $ids], ['DELETE', $a, [$ids[1]]], ['DELETE', $b, []]] as [$verb, $folder, $expected]) {
            $this->call($verb, self::FOLDERS.'/'.$folder->id.'/pieces/'.$id, [], [], [], $this->transformHeadersToServerVars($this->headers))
                ->assertOk()->assertJsonPath('data.favorite_folder_ids', $expected);
            $this->getJson(self::TAB, $this->headers)->assertOk()->assertJsonPath('data.piece_count', count($expected));
            $this->getJson(self::TAB.'/suggestions', $this->headers)->assertOk()
                ->assertJsonPath('data.pieces.0.favorite_folder_ids', $expected)->assertJsonPath('data.pieces.0.is_favorited', (bool) $expected);
            $this->getJson(self::FOLDERS.'?piece_id='.$id, $this->headers)->assertOk()->assertJsonPath('data.favorite_folder_ids', $expected);
            $this->getJson('/api/v2/pieces/'.$id, $this->headers)->assertOk()->assertJsonPath('data.account.is_favorited', (bool) $expected);
        }
    }

    public function test_full_audio_and_exports_for_member_trial_and_grace()
    {
        $this->user->updateQuietly(['super_user' => false]);
        $folder = $this->folder('Recital');
        $this->add($folder, $this->piece(1));
        $source = Model::withoutEvents(function () {
            $source = create(\App\Billing\Sources\Stripe::class, ['status' => 'trialing', 'renews_at' => now()->addWeek()]);
            \App\Billing\Membership::create(['user_id' => $this->user->id, 'source_id' => $source->id, 'source_type' => get_class($source)]);
            return $source;
        });
        foreach (['trialing', 'active', 'canceled'] as $status) {
            $source->updateQuietly(['status' => $status, 'membership_ends_at' => now()->addWeek()]);
            $data = $this->getFolder($folder);
            $this->assertTrue($data['can_play_all'], $status);
            $this->assertTrue($data['can_create_escore'], $status);
        }
        Http::assertNothingSent();
    }

    public function test_authorization_rejects_spoofing_expired_bearers_and_foreign_folders()
    {
        $other = Model::withoutEvents(fn () => create(User::class, ['super_user' => true]));
        $foreign = FavoriteFolder::create(['name' => 'Secret', 'user_id' => $other->id]);
        $url = self::FOLDERS.'/'.$foreign->id;
        $this->actingAs($other, 'web');
        $this->getJson(self::TAB)->assertUnauthorized();
        $this->getJson(self::TAB.'?user_id='.$other->id, $this->headers)->assertStatus(422);
        $this->getJson(self::TAB.'/suggestions?user_id=1', $this->headers)->assertStatus(422);
        $this->getJson($url, $this->headers)->assertNotFound();
        $this->patchJson($url, ['name' => 'Wrong'], $this->headers)->assertNotFound();
        $this->delete($url, [], $this->headers)->assertNotFound();
        $this->putJson($url.'/order', ['piece_ids' => ['1']], $this->headers)->assertNotFound();
        $this->postJson($url.'/escore', ['title' => 'Wrong'], $this->headers + ['Idempotency-Key' => (string) Str::uuid()])->assertNotFound();
        $this->getJson(self::TAB, $this->headers)->assertJsonPath('data.folders', []);
        DB::table('api_v2_tokens')->update(['expires_at' => now()->subDay()]);
        $this->getJson(self::TAB, $this->headers)->assertUnauthorized();
        $this->assertSame('Secret', $foreign->fresh()->name);
    }

    public function test_downgrade_preserves_reads_and_removal_and_playback_uses_actual_free_pick()
    {
        $policy = app(AccessPolicy::class);
        $rules = $policy->snapshot()['rules'];
        $rules['account']['folders']['registered'] = 'limited';
        $rules['account']['folder_pieces']['registered'] = 'limited';
        $policy->save($rules, $policy->snapshot()['revision'], 1);
        $folder = $this->folder('Red');
        $this->folder('Yellow');
        $this->folder('Green');
        foreach (range(1, 6) as $i) $this->add($folder, $this->piece($i), $i);
        $before = $this->getFolder($folder);
        $this->assertTrue($before['can_play_all']);
        $this->assertTrue($before['can_create_escore']);
        $this->user->updateQuietly(['super_user' => false]);
        $after = $this->getFolder($folder);
        $this->assertFalse($after['can_play_all']);
        $this->assertFalse($after['can_add_piece']);
        $this->assertFalse($after['can_create_escore']);
        $this->assertCount(6, $after['pieces']);
        $this->getJson(self::TAB, $this->headers)->assertJsonPath('data.can_create_folder', false);
        $url = self::FOLDERS.'/'.$folder->id;
        $this->postJson($url.'/escore', ['title' => 'Music'], $this->match($after) + ['Idempotency-Key' => (string) Str::uuid()])
            ->assertForbidden()->assertJsonPath('error.code', 'escore_forbidden');
        $pick = Piece::findOrFail($after['pieces'][1]['id']);
        setFreePick($pick, true);
        $mixed = $this->getFolder($folder);
        $this->assertTrue($mixed['can_play_all']);
        $this->assertTrue($mixed['pieces'][1]['can_play_audio']);
        $this->assertFalse($mixed['pieces'][0]['can_play_audio']);
        $this->assertFalse($mixed['pieces'][1]['can_include_in_escore']);
        $this->fixture('my-pieces-limited', $this->getJson(self::TAB, $this->headers)->assertOk());
        $this->delete($url.'/pieces/'.$pick->id, [], $this->headers)->assertOk()->assertJsonPath('data.folder.piece_count', 5);
        $this->assertNotSame($after['revision'], $this->getFolder($folder)['revision']);
    }

    public function test_query_count_is_bounded_for_a_large_library()
    {
        $folder = $this->folder('Large');
        $counts = [];
        $piece = $this->piece(1);
        $this->add($folder, $piece);
        $this->getJson(self::TAB, $this->headers)->assertOk();
        foreach ([1, 414] as $size) {
            if ($size > 1) {
                $base = $piece->getAttributes();
                unset($base['id']);
                $rows = [];
                foreach (range(2, $size) as $id) {
                    $rows[] = ['id' => $id, 'name' => "Synthetic study $id"] + $base;
                    $saves[] = ['piece_id' => $id, 'favorite_folder_id' => $folder->id, 'user_id' => $this->user->id, 'order' => $id];
                }
                foreach (array_chunk($rows, 20) as $batch) DB::table('pieces')->insert($batch);
                foreach (array_chunk($saves, 100) as $batch) DB::table('favorites')->insert($batch);
            }
            DB::enableQueryLog();
            DB::flushQueryLog();
            $response = $this->getJson(self::TAB, $this->headers)->assertOk()->assertJsonCount($size, 'data.folders.0.pieces');
            $counts[] = count(DB::getQueryLog());
            DB::disableQueryLog();
            if (getenv('PIANOLIT_LIBRARY_FIXTURES')) {
                fwrite(STDERR, "Library $size: ".end($counts)." queries, ".strlen($response->getContent())." bytes\n");
            }
        }
        $this->assertSame($counts[0], $counts[1]);
        $this->assertLessThan(20, $counts[1]);
    }

    private function source($n, $pages)
    {
        $pdf = new \FPDF();
        foreach (range(1, $pages) as $page) {
            $pdf->AddPage();
            $pdf->SetFont('Helvetica', '', 18);
            $pdf->Text(15, 45, "Synthetic score $n page $page");
        }
        Storage::disk('public')->put("test-$n.pdf", $pdf->Output('S'));
        return $this->piece($n);
    }

    public function test_escore_uses_shared_generator_selection_and_protected_expiring_result()
    {
        Storage::fake('public');
        $folder = $this->folder('Recital');
        $a = $this->source(1, 2);
        $b = $this->source(2, 1);
        $c = $this->piece(3, ['score_url' => 'https://example.test/purchase']);
        foreach ([$a, $b, $c] as $n => $piece) $this->add($folder, $piece, $n);
        $url = self::FOLDERS.'/'.$folder->id.'/escore';
        $info = $this->getFolder($folder);
        $headers = $this->match($info) + ['Idempotency-Key' => (string) Str::uuid()];
        $body = ['title' => 'Recital', 'piece_ids' => [(string) $b->id, (string) $a->id], 'blank_pages' => true, 'page_size' => 'a4'];
        $this->postJson($url, $body, $this->match($info))->assertStatus(422);
        $this->postJson($url, $body, ['Idempotency-Key' => (string) Str::uuid()] + $this->headers)->assertStatus(428);
        foreach ([['piece_ids' => [(string) $c->id]], ['piece_ids' => ['9999']], ['piece_ids' => []], ['piece_ids' => [1]], ['creator' => 'Wrong'], ['user_id' => 99], ['color' => '#ff0']] as $invalid) {
            $this->postJson($url, $invalid + $body, $headers)->assertStatus(422);
        }
        $this->postJson($url, ['piece_ids' => ['0']] + $body, $headers)->assertStatus(422);
        $this->postJson($url, $body, $headers)->assertStatus(429)->assertHeader('Retry-After');
        $this->travel(61)->seconds();
        $result = $this->postJson($url, $body, $headers)->assertOk()->assertJsonPath('data.filename', 'escore.pdf')
            ->assertJsonPath('data.entries.0.id', (string) $b->id)->assertJsonPath('data.entries.1.id', (string) $a->id)
            ->assertJsonPath('data.sections.blank', 1)->assertJsonCount(2, 'data.entries')->assertDontSee('test-1.pdf');
        $this->fixture('my-pieces-escore', $result);
        $this->assertSame($result->json('data'), $this->postJson($url, $body, $headers)->assertOk()->json('data'));
        $this->postJson($url, ['title' => 'Different'] + $body, $headers)->assertStatus(409)->assertJsonPath('error.code', 'idempotency_conflict');
        $link = $result->json('data.download_url');
        $this->get($link.'&other=1')->assertForbidden();
        $file = $this->get($link)->assertOk()->assertHeader('Content-Type', 'application/pdf')->assertHeader('Cache-Control', 'no-store, private');
        $reader = new Fpdi();
        $this->assertSame($result->json('data.pages'), $reader->setSourceFile(StreamReader::createByString($file->getContent())));
        $this->assertSame(1, $result->json('data.entries.0.pages'));
        $this->assertSame(2, $result->json('data.entries.1.pages'));
        $this->assertSame($result->json('data.entries.0.start') + 2, $result->json('data.entries.1.start'));
        if ($dir = getenv('PIANOLIT_LIBRARY_FIXTURES')) file_put_contents($dir.'/escore.pdf', $file->getContent());
        $this->user->updateQuietly(['super_user' => false]);
        $this->get($link)->assertForbidden();
        $this->user->updateQuietly(['super_user' => true]);
        $b->updateQuietly(['score_url' => 'https://example.test/buy']);
        $this->get($link)->assertStatus(409)->assertJsonPath('error.code', 'escore_changed');
        $this->travel(16)->minutes();
        $this->get($link)->assertForbidden();
    }
}
