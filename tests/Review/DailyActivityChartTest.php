<?php

namespace Tests\Review;

use App\{Admin, User};
use App\Activity\{Filters, Queries};
use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class DailyActivityChartTest extends ReviewTestCase
{
    private function visit($userId, $at, $platform = 'webapp')
    {
        $id = (string) Str::uuid();
        DB::table('activity_visits')->insert(['id' => $id, 'user_id' => $userId, 'visitor_id' => (string) Str::uuid(), 'platform' => $platform, 'started_at' => $at, 'last_activity_at' => carbon($at)->addMinutes(8)]);
        return $id;
    }

    private function event($visitId, $type, $at, array $extra = [])
    {
        $visit = $visitId ? DB::table('activity_visits')->where('id', $visitId)->first() : null;
        DB::table('activity_events')->insert(array_merge(['event_id' => (string) Str::uuid(), 'visit_id' => $visitId,
            'platform' => $visit->platform ?? 'app', 'type' => $type, 'source' => $type === 'page_view' ? 'server' : 'browser',
            'occurred_at' => $at, 'received_at' => '2026-10-13 12:00:00', 'metadata' => '{}'], $extra));
    }

    private function filters(array $values = [])
    {
        return new Filters(Request::create('/', 'GET', array_merge(['range' => 'custom', 'from' => '2026-10-11', 'to' => '2026-10-13', 'platform' => 'webapp'], $values)));
    }

    public function test_daily_series_match_the_metric_totals_and_keep_visit_and_event_dates_separate()
    {
        $user = Model::withoutEvents(function () { return create(User::class); });
        $visit = $this->visit($user->id, '2026-10-11 23:50:00');
        $linked = $this->visit(null, '2026-10-11 14:00:00');
        DB::table('activity_visit_links')->insert(['visit_id' => $linked, 'user_id' => $user->id, 'reason' => 'login', 'linked_at_utc' => '2026-10-11 18:01:00']);
        $this->visit($user->id, '2026-10-12 08:00:00');
        $piece = ['resource_type' => 'piece', 'resource_id' => '1178'];
        $this->event($visit, 'page_view', '2026-10-11 23:50:00', $piece);
        $this->event($visit, 'media_play', '2026-10-11 23:59:59');
        $this->event($visit, 'page_view', '2026-10-12 00:00:00', $piece);
        $this->event($visit, 'page_view', '2026-10-12 00:02:00', $piece);
        $this->event($linked, 'media_play', '2026-10-12 00:03:00');
        $this->event($visit, 'media_play', '2026-10-12 00:04:00');
        $this->event($visit, 'media_pause', '2026-10-12 00:05:00');
        $this->event($visit, 'media_progress', '2026-10-12 00:06:00');
        $this->event($visit, 'page_view', '2026-10-12 00:07:00', array_merge($piece, ['source' => 'browser']));
        $this->event($visit, 'page_view', '2026-10-12 00:08:00', ['resource_type' => 'piece']);
        $this->event($visit, 'page_view', '2026-10-12 00:09:00', ['resource_type' => 'playlist', 'resource_id' => '20']);
        $this->event($visit, 'media_play', null);
        $this->event($visit, 'media_play', '2026-10-10 23:59:59');
        $this->event($visit, 'media_play', '2026-10-14 00:00:00');
        $queries = new Queries; $filters = $this->filters();
        $trend = $queries->trend($filters);
        $this->assertSame([2, 1, 0], array_column($trend, 'total'));
        $this->assertSame([1, 2, 0], array_column($trend, 'pieces'));
        $this->assertSame([1, 2, 0], array_column($trend, 'media_starts'));
        $this->assertSame(['2026-10-11', '2026-10-12', '2026-10-13'], array_column($trend, 'day'));
        $this->assertSame(['Sun', 'Mon', 'Tue'], array_column($trend, 'weekday'));
        $metrics = $queries->metrics($filters);
        foreach (['total' => 'Visits', 'pieces' => 'Pieces opened', 'media_starts' => 'Media starts'] as $key => $label) {
            $this->assertSame((int) $metrics[$label], array_sum(array_column($trend, $key)));
        }
    }

    public function test_series_exclude_other_platforms_audiences_old_visits_and_ungrouped_history()
    {
        $user = Model::withoutEvents(function () { return create(User::class); });
        foreach ([$this->visit($user->id, '2026-10-10 23:59:59'), $this->visit($user->id, '2026-10-11 12:00:00', 'web'), $this->visit(null, '2026-10-11 12:00:00'), null] as $visit) {
            $this->event($visit, 'page_view', '2026-10-12 12:00:00', ['resource_type' => 'piece', 'resource_id' => '1178']);
            $this->event($visit, 'media_play', '2026-10-12 12:00:01');
        }
        $queries = new Queries;
        $trend = $queries->trend($this->filters());
        foreach (['total', 'pieces', 'media_starts'] as $key) $this->assertSame([0, 0, 0], array_column($trend, $key));
        $anonymous = $queries->trend($this->filters(['audience' => 'anonymous']));
        $this->assertSame([1, 0, 0], array_column($anonymous, 'total'));
        $this->assertSame([0, 1, 0], array_column($anonymous, 'pieces'));
        $this->assertSame([0, 1, 0], array_column($anonymous, 'media_starts'));
        $all = $queries->trend($this->filters(['audience' => 'all', 'platform' => 'all']));
        $this->assertSame(1, array_sum(array_column($all, 'total')));
        $this->assertSame(1, array_sum(array_column($all, 'pieces')));
        $this->assertSame(1, array_sum(array_column($all, 'media_starts')));
    }

    public function test_chart_shares_one_scale_and_renders_exact_values_for_all_series_including_zero_days()
    {
        $trend = [['day' => '2026-10-12', 'weekday' => 'Mon', 'date' => 'Oct 12', 'total' => 7, 'pieces' => 23, 'media_starts' => 19],
            ['day' => '2026-10-13', 'weekday' => 'Tue', 'date' => 'Oct 13', 'total' => 0, 'pieces' => 0, 'media_starts' => 0]];
        $html = view('admin.pages.analytics.users.daily-activity-chart', compact('trend'))->render();
        $document = new \DOMDocument; @$document->loadHTML($html); $xpath = new \DOMXPath($document);
        $bars = $xpath->query('//div[contains(@class,"ua-chart-bar ")]');
        $this->assertCount(6, $bars);
        $this->assertStringContainsString('Mon<br>Oct 12', $html);
        $this->assertStringContainsString('Tue<br>Oct 13', $html);
        foreach ([7, 23, 19, 0, 0, 0] as $index => $value) $this->assertSame('height:'.($value / 24 * 100).'%', $bars[$index]->getAttribute('style'));
        $this->assertStringContainsString('Pieces opened: 23, Media starts: 19', $html);
        $this->assertStringContainsString('>Count</div>', $html);
        $this->assertStringContainsString('>Date</div>', $html);
        $this->assertStringContainsString('>24</span>', $html);
        $this->assertStringContainsString('ua-chart-series--visits', $html);
        $this->assertStringContainsString('ua-chart-series--pieces', $html);
        $this->assertStringContainsString('ua-chart-series--media', $html);
        $zero = view('admin.pages.analytics.users.daily-activity-chart', ['trend' => [$trend[1]]])->render();
        $this->assertStringContainsString('>4</span>', $zero);
        $this->assertStringNotContainsString('NAN', $zero);
        $this->actingAs(create(Admin::class), 'admin');
        $response = $this->get(route('admin.analytics.users'))->assertOk()->assertSee('Daily activity')->assertSee('Chart series')->assertSee('Daily counts and metric definitions');
        $this->assertSame(4, substr_count($response->getContent(), 'class="ua-chart-swatch '));
    }

    public function test_daily_queries_remain_constant_for_week_year_and_multi_year_ranges()
    {
        $queries = new Queries;
        foreach ([['2026-10-07', '2026-10-13', 7], ['2026-01-01', '2027-01-01', 366], ['2024-01-01', '2026-01-01', 732]] as [$from, $to, $count]) {
            $filters = $this->filters(compact('from', 'to'));
            DB::flushQueryLog(); DB::enableQueryLog();
            $trend = $queries->trend($filters);
            $queryCount = count(DB::getQueryLog()); DB::disableQueryLog();
            $this->assertSame(3, $queryCount, 'Daily series use grouped queries, not one query per date.');
            $this->assertCount($count, $trend);
        }
    }

    public function test_interval_links_follow_the_default_window_and_keep_the_selected_platform_and_sort()
    {
        $this->travelTo(carbon('2026-12-24 12:00:00'));
        $this->actingAs(create(Admin::class), 'admin');
        $url = route('admin.analytics.users', ['platform' => ['app'], 'audience' => 'all', 'visit_sort' => 'duration', 'visit_order' => 'asc']);
        foreach ([
            ['daily', '2026-12-15', 'weekly'],
            ['weekly', '2026-10-18', 'monthly'],
            ['monthly', '2026-03-01', 'yearly'],
            ['yearly', '2017-01-01', 'daily'],
        ] as [$interval, $first, $next]) {
            $response = $this->get($url)->assertOk()->assertSee(ucfirst($interval).' activity')
                ->assertSee(ucfirst($interval).' counts and metric definitions');
            $this->assertSame(['ios_requests'], array_keys($response->viewData('series')));
            $this->assertSame('all', $response->viewData('filters')->values['audience']);
            $this->assertSame('duration', $response->viewData('visitSort')->field);
            $this->assertSame('asc', $response->viewData('visitSort')->order);
            $this->assertSame($first, $response->viewData('filters')->start->toDateString());
            $this->assertSame('2026-12-25', $response->viewData('filters')->end->toDateString());
            $this->assertCount(10, $response->viewData('trend'));
            $document = new \DOMDocument; @$document->loadHTML($response->getContent()); $xpath = new \DOMXPath($document);
            $links = '//nav[@aria-label="Activity interval"]/a';
            $this->assertCount(4, $xpath->query($links));
            $this->assertSame(ucfirst($interval), $xpath->evaluate('string('.$links.'[@aria-current="true"])'));
            $url = $xpath->evaluate('string('.$links.'[text()="'.ucfirst($next).'"]/@href)');
            $this->assertStringEndsWith('#activity-chart', $url);
        }
    }

    public function test_grouped_activity_respects_partial_calendar_periods_and_all_four_metric_totals()
    {
        $user = Model::withoutEvents(function () { return create(User::class); });
        $this->visit($user->id, '2025-12-26 23:59:59');
        $saturday = $this->visit($user->id, '2025-12-27 23:59:00');
        $newYear = $this->visit($user->id, '2025-12-31 23:59:00');
        $sunday = $this->visit($user->id, '2026-01-04 08:00:00');
        $piece = ['resource_type' => 'piece', 'resource_id' => '1178'];
        $this->event($saturday, 'page_view', '2025-12-28 00:00:00', $piece);
        $this->event($newYear, 'media_play', '2025-12-31 23:59:59');
        $this->event($newYear, 'media_play', '2026-01-01 00:00:00');
        $this->event($newYear, 'page_view', '2026-01-03 23:59:59', $piece);
        $this->event($sunday, 'media_play', '2026-01-04 08:01:00');
        foreach (['2025-12-27', '2025-12-28', '2026-01-03', '2026-01-05', '2026-01-06'] as $day) {
            $this->event(null, 'request', $day.' 00:00:00', ['user_id' => $user->id, 'source' => 'server']);
        }
        $this->actingAs(create(Admin::class), 'admin');
        $range = ['range' => 'custom', 'from' => '2025-12-27', 'to' => '2026-01-05', 'platform' => ['webapp', 'app']];
        foreach (['weekly', 'monthly', 'yearly'] as $interval) {
            $response = $this->get(route('admin.analytics.users', $range + compact('interval')))->assertOk()
                ->assertSee('name="interval" value="'.$interval.'"', false);
            $trend = $response->viewData('trend');
            $weekly = $interval === 'weekly';
            $this->assertSame($weekly
                ? ['2025-12-27', '2025-12-28 – 2026-01-03', '2026-01-04 – 2026-01-05']
                : ['2025-12-27 – 2025-12-31', '2026-01-01 – 2026-01-05'], array_column($trend, 'range'));
            $this->assertSame($weekly ? [1, 1, 1] : [2, 1], array_column($trend, 'total'));
            $this->assertSame($weekly ? [0, 2, 0] : [1, 1], array_column($trend, 'pieces'));
            $this->assertSame($weekly ? [0, 2, 1] : [1, 2], array_column($trend, 'media_starts'));
            $this->assertSame($weekly ? [1, 2, 1] : [2, 2], array_column($trend, 'ios_requests'));
            foreach ($response->viewData('series') as $key => [$label]) {
                $this->assertSame($response->viewData('metrics')[$label], array_sum(array_column($trend, $key)));
            }
            $response->assertSee($trend[0]['range'].' · Visits: ')->assertSee($trend[1]['range'].'</th>', false);
            $document = new \DOMDocument; @$document->loadHTML($response->getContent()); $xpath = new \DOMXPath($document);
            $daily = $xpath->evaluate('string(//nav[@aria-label="Activity interval"]/a[text()="Daily"]/@href)');
            parse_str(parse_url($daily, PHP_URL_QUERY), $query);
            $this->assertEquals(['interval' => 'daily'] + $range, $query);
        }
    }

    public function test_grouped_history_keeps_empty_months_and_rejects_invalid_intervals()
    {
        $this->travelTo(carbon('2024-03-04 12:00:00'));
        $this->visit(null, '2024-01-31 13:00:00');
        $this->visit(null, '2024-03-03 11:00:00');
        $this->actingAs(create(Admin::class), 'admin');
        $response = $this->get(route('admin.analytics.users', ['range' => 'all', 'interval' => 'monthly', 'audience' => 'anonymous', 'platform' => 'webapp']))
            ->assertOk()->assertSee('2024-02-01 – 2024-02-29 · Visits: 0')->assertSee('2024-03-01 – 2024-03-04');
        $this->assertSame([1, 0, 1], array_column($response->viewData('trend'), 'total'));
        $this->withExceptionHandling();
        foreach (['hourly', ['weekly']] as $interval) {
            $this->getJson(route('admin.analytics.users', compact('interval')))->assertStatus(422)->assertJsonValidationErrors('interval');
        }
    }
}
