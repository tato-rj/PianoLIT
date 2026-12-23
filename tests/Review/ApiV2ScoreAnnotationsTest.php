<?php

namespace Tests\Review;

use App\{Piece, User};
use App\Services\Api\V2\Tokens;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\{DB, Http, Mail};

class ApiV2ScoreAnnotationsTest extends ReviewTestCase
{
    private $user, $piece, $headers, $url, $identity, $marks;

    public function setUp(): void
    {
        parent::setUp();
        $this->withExceptionHandling();
        $this->withoutMiddleware([\App\Http\Middleware\Logs\RecordWebAppLog::class, \App\Http\Middleware\UpdateLocation::class]);
        Model::withoutEvents(function () {
            $this->piece = create(Piece::class, ['score_path' => 'fixtures/score.pdf', 'score_url' => null]);
            $this->user = create(User::class, ['super_user' => true]);
        });
        $this->headers = $this->bearer($this->user);
        $this->url = '/api/v2/pieces/'.$this->piece->id.'/score/annotations';
        $this->identity = ['score' => hash('sha256', $this->piece->score_path), 'fingerprint' => '0123456789abcdef0123456789abcdef'];
        $this->marks = [
            ['id' => 'pen_1', 'type' => 'stroke', 'page' => 1, 'color' => '#20252b', 'width' => .004,
                'points' => [['x' => .12, 'y' => .25], ['x' => .36, 'y' => .27]]],
            ['id' => 'highlight-2', 'type' => 'highlight', 'page' => 1, 'color' => '#FFE066', 'width' => .02,
                'points' => [['x' => .1, 'y' => .4], ['x' => .8, 'y' => .4]]],
            ['id' => 'label3', 'type' => 'text', 'page' => 2, 'color' => '#1565c0', 'size' => .03,
                'x' => .25, 'y' => .3, 'text' => '1 2 3'],
        ];
    }

    private function bearer(User $user): array
    {
        return ['Authorization' => 'Bearer '.app(Tokens::class)->issue($user)['access_token']];
    }

    private function read(array $identity = [])
    {
        return $this->getJson($this->url.'?'.http_build_query($identity + $this->identity), $this->headers);
    }

    private function save(int $revision, array $marks)
    {
        return $this->putJson($this->url, $this->identity + compact('revision', 'marks'), $this->headers);
    }

    public function test_web_and_api_edit_erase_clear_undo_and_redo_the_same_snapshot()
    {
        $this->actingAs($this->user, 'web');
        $web = route('webapp.pieces.score.annotations.show', $this->piece);
        $this->read()->assertOk()->assertJsonPath('data', ['revision' => 0, 'marks' => []])
            ->assertJsonStructure(['meta' => ['request_id']])->assertHeader('Cache-Control', 'no-store, private')->assertHeaderMissing('Set-Cookie');
        $this->assertDatabaseCount('score_annotations', 0);
        $this->putJson($web, $this->identity + ['revision' => 0, 'marks' => $this->marks])->assertOk();
        $this->read()->assertOk()->assertJsonPath('data.revision', 1)->assertJsonPath('data.marks', $this->marks);
        $edited = [$this->marks[0], $this->marks[2]];
        $edited[1]['text'] = '5 4 ♯';
        $edited[1]['x'] = .78912;
        $edited[0]['width'] = .013;
        foreach ([$edited, $this->marks, $edited, []] as $index => $snapshot) {
            $this->save($index + 1, $snapshot)->assertOk()->assertJsonPath('data', ['revision' => $index + 2])
                ->assertHeader('Cache-Control', 'no-store, private')->assertHeaderMissing('Set-Cookie');
            $this->getJson($web.'?'.http_build_query($this->identity))->assertOk()
                ->assertExactJson(['revision' => $index + 2, 'marks' => $snapshot]);
        }
        $this->read()->assertJsonPath('data', ['revision' => 5, 'marks' => []]);
        $this->assertDatabaseCount('score_annotations', 1);
        Http::assertNothingSent();
        Mail::assertNothingSent();
    }

    public function test_retries_are_idempotent_and_stale_web_and_native_clients_cannot_overwrite()
    {
        $this->actingAs($this->user, 'web');
        $web = route('webapp.pieces.score.annotations.update', $this->piece);
        $this->save(8, [])->assertStatus(409)->assertJsonPath('error.code', 'annotation_conflict');
        $this->assertDatabaseCount('score_annotations', 0);
        $this->marks[2]['text'] = '01';
        $this->save(0, $this->marks)->assertJsonPath('data.revision', 1);
        $retry = array_map('array_reverse', $this->marks);
        $this->save(0, $retry)->assertOk()->assertJsonPath('data.revision', 1);
        $retry[2]['text'] = '1';
        $this->save(0, $retry)->assertStatus(409);
        $this->putJson($web, $this->identity + ['revision' => 0, 'marks' => []])->assertStatus(409);
        $this->putJson($web, $this->identity + ['revision' => 1, 'marks' => []])->assertOk();
        $this->save(1, $this->marks)->assertStatus(409)->assertJsonPath('error.code', 'annotation_conflict')
            ->assertJsonStructure(['error' => ['message', 'fields'], 'meta' => ['request_id']])->assertDontSee('label3');
        $this->save(0, $this->marks)->assertStatus(409);
        $this->read()->assertJsonPath('data', ['revision' => 2, 'marks' => []]);
    }

    public function test_bearer_piece_and_both_pdf_identifiers_scope_every_read_and_write()
    {
        $this->actingAs($this->user, 'web');
        $this->getJson($this->url)->assertUnauthorized()->assertJsonPath('error.code', 'unauthenticated');
        $this->putJson($this->url, [])->assertUnauthorized();
        $this->save(0, $this->marks)->assertOk();
        $this->read(['fingerprint' => str_repeat('b', 32)])->assertJsonPath('data.marks', []);
        $other = Model::withoutEvents(fn () => create(User::class, ['super_user' => true]));
        $this->headers = $this->bearer($other);
        $this->read()->assertJsonPath('data.marks', []);
        $this->save(0, [])->assertOk();
        $this->read(['user_id' => $this->user->id])->assertStatus(422);
        $this->headers = $this->bearer($this->user);
        $this->read()->assertJsonPath('data.marks', $this->marks);
        $otherPiece = Model::withoutEvents(fn () => create(Piece::class, ['score_path' => $this->piece->score_path, 'score_url' => null]));
        $this->getJson('/api/v2/pieces/'.$otherPiece->id.'/score/annotations?'.http_build_query($this->identity), $this->headers)
            ->assertOk()->assertJsonPath('data.marks', []);
        $this->piece->updateQuietly(['score_path' => 'fixtures/replaced.pdf']);
        $this->read()->assertStatus(409)->assertJsonPath('error.code', 'score_changed');
        $this->save(1, [])->assertStatus(409)->assertJsonPath('error.code', 'score_changed');
        $this->read(['score' => hash('sha256', $this->piece->score_path)])->assertOk()->assertJsonPath('data.marks', []);
        $this->assertDatabaseCount('score_annotations', 2);
        $this->assertDatabaseCount('recently_viewed_pieces', 0);
        $this->assertDatabaseCount('activity_events', 0);
    }

    public function test_replacing_the_pdf_during_validation_prevents_the_old_write()
    {
        $annotations = app(\App\Services\Pieces\ScoreAnnotations::class);
        $identity = $annotations->identity($this->user, $this->piece, $this->identity);
        $this->piece->updateQuietly(['score_path' => 'fixtures/other.pdf']);
        try {
            $annotations->save($identity, $this->identity + ['marks' => $this->marks, 'revision' => 0]);
            $this->fail('The locked score check must reject the old version.');
        } catch (\App\Services\Pieces\ScoreAnnotationConflict $error) {
            $this->assertSame('score_changed', $error->errorCode);
        }
        $this->assertDatabaseCount('score_annotations', 0);
    }

    public function test_access_is_rechecked_after_rotation_and_saved_marks_survive()
    {
        $this->user->updateQuietly(['super_user' => false]);
        setFreePick($this->piece, true);
        $this->save(0, $this->marks)->assertOk();
        setFreePick($this->piece, false);
        $this->read()->assertForbidden()->assertJsonPath('error.code', 'score_access_denied')->assertDontSee('label3');
        $this->save(1, [])->assertForbidden();
        $this->user->updateQuietly(['super_user' => true]);
        $this->read()->assertOk()->assertJsonPath('data.marks', $this->marks);
        foreach ([['score_url' => 'https://example.test/buy'], ['score_path' => null, 'score_url' => null]] as $change) {
            $this->piece->updateQuietly($change);
            $this->read()->assertNotFound()->assertJsonPath('error.code', 'score_unavailable');
            $this->save(1, [])->assertNotFound();
        }
        $this->url = '/api/v2/pieces/999999999/score/annotations';
        $this->read()->assertNotFound()->assertJsonPath('error.code', 'not_found');
    }

    public function test_bad_shapes_and_large_payloads_cannot_clear_or_corrupt_a_snapshot()
    {
        $this->save(0, $this->marks)->assertOk();
        $valid = $this->identity + ['revision' => 1, 'marks' => $this->marks];
        foreach ([
            ['user_id', 9], ['piece_id', 7], ['score', null], ['fingerprint', 'xyz'], ['revision', '1'],
            ['marks', (object) []], ['marks', null], ['marks', array_fill(0, 1001, $this->marks[0])],
            ['marks.1.id', 'pen_1'], ['marks.1.width', .021], ['marks.1.color', '#fff'],
            ['marks.1.points', (object) [['x' => 0, 'y' => 1]]], ['marks.0.points.0.x', '0.1'],
            ['marks.0.points.0.y', 1.1], ['marks.2.page', true], ['marks.2.size', .009],
            ['marks.2.points', []], ['marks.2.text', str_repeat('a', 81)], ['marks.0.type', 'ink'],
        ] as [$key, $value]) {
            $invalid = $valid;
            data_set($invalid, $key, $value);
            $this->putJson($this->url, $invalid, $this->headers)->assertStatus(422)->assertJsonPath('error.code', 'invalid_request');
        }
        $this->putJson($this->url.'?revision=1', $valid, $this->headers)->assertStatus(422);
        $this->putJson($this->url, ['extra' => str_repeat('x', 2000000)], $this->headers)
            ->assertStatus(413)->assertJsonPath('error.code', 'payload_too_large');
        $this->read()->assertJsonPath('data.revision', 1)->assertJsonPath('data.marks', $this->marks);
    }
}
