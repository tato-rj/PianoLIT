<?php

namespace App\Services\Pieces;

use Symfony\Component\HttpKernel\Exception\ConflictHttpException;

class ScoreAnnotationConflict extends ConflictHttpException
{
    public function __construct(public string $errorCode, string $message)
    {
        parent::__construct($message);
    }
}
