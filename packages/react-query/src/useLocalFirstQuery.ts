"use client";

import { type Fetcher, refresh, type Retention, type Schema } from "@devi-cache/core";
import { useDevi } from "@devi-cache/react";
import {
  hashKey,
  type QueryKey,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { hasData, seedQuery } from "./seedQuery.ts";

export interface LocalFirstQueryOptions<TQueryFnData, TData = TQueryFnData>
  extends Omit<
    UseQueryOptions<TQueryFnData, Error, TData, QueryKey>,
    "queryFn" | "enabled" | "initialData" | "initialDataUpdatedAt" | "persister"
  > {
  /**
   * Loads the current value. Return the value itself, or use `etagFetch` from `@devi-cache/core`
   * to let the server answer 304 if nothing changed.
   */
  queryFn: Fetcher<TQueryFnData>;
  /**
   * What the value looks like: a schema of Zod, Valibot or any other library that follows
   * https://standardschema.dev. A stored value that does not fit is ignored and loaded again,
   * so an app update never has to work with old data. `"unchecked"` turns that off: then raise the
   * `version` of the devi instance when the shape changes.
   */
  schema: Schema<TQueryFnData> | "unchecked";
  /** `false` stops the request. A cached value is shown anyway. */
  enabled?: boolean;
  /** Key of the entry in devi. Default: derived from `queryKey`. */
  cacheKey?: string;
  /** Lifetime of the entry in milliseconds. Default: the `ttl` of the devi instance. */
  ttl?: number;
  /** Default: `persistent`. */
  retention?: Retention;
}

/**
 * `useQuery` that shows the cached value first and then loads the current one.
 *
 * Reading the cache comes before the request, because the request needs the ETag.
 * The result is the normal `useQuery` result: `isFetching` is `true` while a cached
 * value is being refreshed.
 */
export function useLocalFirstQuery<TQueryFnData, TData = TQueryFnData>(
  options: LocalFirstQueryOptions<TQueryFnData, TData>,
): UseQueryResult<TData, Error> {
  const {
    queryFn,
    enabled = true,
    cacheKey = hashKey(options.queryKey),
    ttl,
    retention,
    schema: schemaOption,
    ...queryOptions
  } = options;
  const schema = schemaOption === "unchecked" ? undefined : schemaOption;
  const devi = useDevi();
  const isSeeded = useSeededQuery(options.queryKey, cacheKey, schema);

  return useQuery({
    ...queryOptions,
    enabled: enabled && isSeeded,
    queryFn: ({ signal }) => refresh(devi, cacheKey, queryFn, { signal, schema, ttl, retention }),
  });
}

/** Seeds the query from devi. Returns whether that is done, with or without a cached value. */
function useSeededQuery(
  queryKey: QueryKey,
  cacheKey: string,
  schema: Schema | undefined,
): boolean {
  const devi = useDevi();
  const queryClient = useQueryClient();
  const queryHash = hashKey(queryKey);
  const [seededHash, setSeededHash] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void seedQuery(queryClient, devi, queryKey, cacheKey, schema, signal).then(() => {
      if (!signal.aborted) setSeededHash(queryHash);
    });
    return () => controller.abort();
    // `queryHash` stands for `queryKey`, which is a new array on every render. `schema` may be new, too.
  }, [queryClient, devi, queryHash, cacheKey]);

  return seededHash === queryHash || hasData(queryClient, queryKey);
}
