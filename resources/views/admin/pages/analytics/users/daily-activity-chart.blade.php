@php
    $interval = $interval ?? 'daily';
    $axis = $interval === 'daily' ? 'Date' : ucfirst(\App\Activity\Filters::INTERVALS[$interval]);
    $series = $series ?? ['total' => ['Visits', 'visits'], 'pieces' => ['Pieces opened', 'pieces'], 'media_starts' => ['Media starts', 'media']];
    $peak = 0;
    foreach ($series as $key => $definition) $peak = max($peak, max(array_column($trend, $key) ?: [0]));
    $seriesDescription = implode(', ', array_column($series, 0));
    $rawStep = max(1, $peak / 4);
    $magnitude = pow(10, floor(log10($rawStep)));
    $step = (int) (ceil($rawStep / $magnitude) * $magnitude);
    $maximum = $step * 4;
    $pointCount = count($trend);
    $visiblePoints = 10;
    $canvasWidth = max(100, 100 * $pointCount / $visiblePoints);
    $seriesWidth = max(22, strlen(number_format($peak)) * 10 + 2);
    $pointWidth = max($interval === 'weekly' ? 120 : 64, $seriesWidth * count($series) + 12);
@endphp
<div class="ua-chart">
    <div class="ua-chart-key">
        <div class="ua-chart-unit" aria-hidden="true">Count</div>
        <ul class="ua-chart-legend" aria-label="Chart series">
            @foreach($series as [$label, $tone])
                <li><span class="ua-chart-swatch ua-chart-series--{{ $tone }}" aria-hidden="true"></span>{{ $label }}</li>
            @endforeach
        </ul>
    </div>
    <div class="ua-chart-layout">
        <div class="ua-chart-y" aria-hidden="true" style="min-width:{{ max(36, strlen(number_format($maximum)) * 9) }}px">
            @for($tick = 0; $tick <= 4; $tick++)
            <span style="bottom:{{ $tick * 25 }}%">{{ number_format($tick * $step) }}</span>
            @endfor
        </div>
        <div class="ua-chart-scroll" data-daily-activity-scroll tabindex="0" role="region" aria-label="{{ ucfirst($interval) }} activity by {{ strtolower($axis) }}: {{ $seriesDescription }}. Scroll horizontally if needed to see all dates.">
            <div class="ua-chart-canvas" style="--ua-chart-width:{{ $canvasWidth }}%; --ua-chart-min-width:{{ $pointCount * $pointWidth }}px">
                <div class="ua-chart-grid" aria-hidden="true">
                    @for($tick = 0; $tick <= 4; $tick++)
                    <span style="bottom:{{ $tick * 25 }}%"></span>
                    @endfor
                </div>
                <ol class="ua-chart-bars" role="list">
                    @foreach($trend as $point)
                    @php
                        $dates = $point['range'] ?? ($point['weekday'].', '.$point['day']);
                        $lines = $point['lines'] ?? [$point['weekday'], $point['date']];
                        $descriptions = [];
                        foreach ($series as $key => [$label, $tone]) $descriptions[] = $label.': '.number_format($point[$key]);
                    @endphp
                    <li class="ua-chart-column" aria-label="{{ $dates }} · {{ implode(', ', $descriptions) }}">
                        <div class="ua-chart-group" aria-hidden="true">
                            @foreach($series as $key => [$label, $tone])
                            <div class="ua-chart-track" title="{{ $dates }} · {{ $label }}: {{ number_format($point[$key]) }}">
                                <div class="ua-chart-bar ua-chart-series--{{ $tone }}" style="height:{{ $point[$key] / $maximum * 100 }}%">
                                    <span class="ua-chart-count">{{ number_format($point[$key]) }}</span>
                                </div>
                            </div>
                            @endforeach
                        </div>
                        <span class="ua-chart-date" aria-hidden="true">{{ $lines[0] }}@isset($lines[1])<br>{{ $lines[1] }}@endisset</span>
                    </li>
                    @endforeach
                </ol>
            </div>
        </div>
    </div>
    <div class="ua-chart-x" aria-hidden="true">{{ $axis }}</div>
    <p class="ua-chart-hint">Swipe or scroll horizontally if needed to see all dates.</p>
</div>
