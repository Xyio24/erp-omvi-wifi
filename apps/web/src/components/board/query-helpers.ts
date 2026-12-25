/**
 * Adaptor kecil antara hasil useQuery dan komponen kit yang menerima QueryLike (QuerySelect, QueryState),
 * mis. untuk memakai sebagian data (daftar teknisi dari objek opsi WO) tanpa kehilangan keadaan memuat/galat.
 * Murni (diuji).
 */
import type { QueryLike } from "../ui";

export function mapQuery<T, U>(query: QueryLike<T>, pick: (data: T) => U): QueryLike<U> {
  return {
    data: query.data === undefined ? undefined : pick(query.data),
    error: query.error,
    isPending: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  };
}
