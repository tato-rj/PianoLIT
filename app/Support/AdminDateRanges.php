<?php

namespace App\Support;

use Carbon\Carbon;

class AdminDateRanges
{
    const LABELS = [
        'today' => 'Today', 'yesterday' => 'Yesterday', '7' => 'Last 7 days',
        'this_month' => 'This month', 'last_month' => 'Last month', 'all' => 'All history', 'custom' => 'Custom range',
    ];

    public static function bounds($range, $today = null)
    {
        $today = ($today ?: now())->copy()->startOfDay();
        switch ((string) $range) {
            case 'today': return [$today->copy(), $today];
            case 'yesterday': return [$today->copy()->subDay(), $today->copy()->subDay()];
            case '7': return [$today->copy()->subDays(6), $today];
            case '10': return [$today->copy()->subDays(9), $today];
            case '10_weeks': return [$today->copy()->startOfWeek(Carbon::SUNDAY)->subWeeks(9), $today];
            case '10_months': return [$today->copy()->startOfMonth()->subMonths(9), $today];
            case '10_years': return [$today->copy()->startOfYear()->subYears(9), $today];
            case '30': return [$today->copy()->subDays(29), $today];
            case 'this_month': return [$today->copy()->startOfMonth(), $today];
            case 'last_month': return [$today->copy()->startOfMonth()->subMonth(), $today->copy()->startOfMonth()->subDay()];
            case 'all': return [null, $today];
        }
        throw new \InvalidArgumentException('Unknown date preset.');
    }

    public static function presets(array $labels = self::LABELS)
    {
        $presets = [];
        foreach ($labels as $key => $label) {
            if ($key === 'custom') continue;
            [$from, $to] = self::bounds($key);
            $presets[$key] = ['label' => $label, 'from' => $from ? $from->toDateString() : '', 'to' => $key === 'all' ? '' : $to->toDateString()];
        }
        return $presets;
    }
}
