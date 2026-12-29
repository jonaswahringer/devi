"use client";

import { type Fetcher, refresh, type Schema } from "@devi-cache/core";
import { useDevi } from "@devi-cache/react";
import {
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
    | "queryFn"
    | "enabled"
    | "staleTime"
    | "refetchOnMount"
    | "initialData"
    | "initialDataUpdatedAt"
    | "persister"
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
  /** `false` stops automatic requests. A cached value is shown anyway. */
  enabled?: boolean;
  /** Lifetime of the entry in milliseconds. Default: the `ttl` of the devi instance. */
  ttl?: number;
}

/**
 * The app can have defaults for all of its queries. These would get in the way of the cached value,
 * or of asking the server every time.
 */
const SET_BY_DEVI = {
  staleTime: 0,
  refetchOnMount: true,
  initialData: undefined,
  initialDataUpdatedAt: undefined,
  persister: undefined,
};

/**
 * `useQuery` that shows the cached value first and always asks the server for the current one.
 *
 * Reading the cache comes before the request, because the request needs the ETag.
 * The result is the normal `useQuery` result: `isFetching` is `true` while a cached
 * value is being refreshed. In devi, the entry has the hash of the `queryKey` as its key.
 */
export function useLocalFirstQuery<TQueryFnData, TData = TQueryFnData>(
  options: LocalFirstQueryOptions<TQueryFnData, TData>,
): UseQueryResult<TData, Error> {
  const {
    queryFn,
    enabled = true,
    ttl,
    schema: schemaOption,
    ...queryOptions
  } = options;
  const schema = schemaOption === "unchecked" ? undefined : schemaOption;
  const devi = useDevi();
  const { queryHash } = useQueryClient().defaultQueryOptions(queryOptions);
  const isSeeded = useSeededQuery(queryHash, schema);

  return useQuery({
    ...queryOptions,
    ...SET_BY_DEVI,
    enabled: enabled && isSeeded,
    queryFn: ({ signal }) => refresh(devi, queryHash, queryFn, { signal, schema, ttl }),
  });
}

/** Seeds the query from devi. Returns whether that is done, with or without a cached value. */
function useSeededQuery(queryHash: string, schema: Schema | undefined): boolean {
  const devi = useDevi();
  const queryCache = useQueryClient().getQueryCache();
  const [seededHash, setSeededHash] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void seedQuery(queryCache, queryHash, devi, schema, signal).then(() => {
      if (!signal.aborted) setSeededHash(queryHash);
    });
    return () => controller.abort();
    // `schema` may be a new object on every render.
  }, [queryCache, devi, queryHash]);

  return seededHash === queryHash || hasData(queryCache.get(queryHash));
}
