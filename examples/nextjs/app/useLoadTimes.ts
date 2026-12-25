"use client";

import { useEffect, useState } from "react";

interface Answer {
  status: number;
  after: number;
}

export interface LoadTimes {
  /** Milliseconds from the start of the page load until there was something to show. */
  visibleAfter: number | undefined;
  /** The answer of the server to the first request, measured from the same start. */
  answer: Answer | undefined;
}

/** Measures what this example is about. Your app doesn't need this. */
export function useLoadTimes(path: string, isVisible: boolean, updatedAt: number): LoadTimes {
  const [visibleAfter, setVisibleAfter] = useState<number>();
  const [answer, setAnswer] = useState<Answer>();

  useEffect(() => {
    if (isVisible) setVisibleAfter((first) => first ?? Math.round(performance.now()));
  }, [isVisible]);

  useEffect(() => {
    const url = new URL(path, location.href).href;
    const [request] = performance.getEntriesByName(url) as PerformanceResourceTiming[];
    if (request) {
      setAnswer({ status: request.responseStatus, after: Math.round(request.responseEnd) });
    }
  }, [path, updatedAt]);

  return { visibleAfter, answer };
}
