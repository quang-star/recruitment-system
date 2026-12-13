import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "./client";

export type PageResult<T> = { items: T[]; total: number; page: number; size: number };
const emptyItems: never[] = [];

function getErrorText(failure: unknown): string {
  if (failure && typeof failure === "object" && "error" in failure) {
    const err = (failure as { error?: unknown }).error;
    if (err && typeof err === "object" && "message" in err && typeof (err as { message?: unknown }).message === "string") {
      return (err as { message: string }).message;
    }
  }
  return "Không thể tải danh sách. Vui lòng thử lại.";
}

function buildPagedUrl(path: string, params: string, page: number, size: number): string {
  const query = new URLSearchParams(params);
  query.set("page", String(page));
  query.set("size", String(size));
  return `${path}${path.includes("?") ? "&" : "?"}${query.toString()}`;
}

export function usePagedResource<T>(path: string | null, filters: Record<string, string | number | undefined | null>, accessToken?: string, size = 12, urlPage?: { page: number; onChange: (page: number) => void }) {
  const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== "" && value !== undefined && value !== null).map(([k, v]) => [k, String(v)])).toString();
  const scope = params ? `${path}?${params}` : `${path}`;
  const [position, setPosition] = useState({ scope, page: 0 });
  const page = urlPage ? Math.max(0, urlPage.page) : position.scope === scope ? position.page : 0;
  const [revision, setRevision] = useState(0);
  const authMode = accessToken ? "auth" : "anon";
  const tokenRef = useRef(accessToken);
  tokenRef.current = accessToken;
  const key = `${authMode}|${scope}&page=${page}&size=${size}&revision=${revision}`;
  const [result, setResult] = useState<{ key: string; data?: PageResult<T>; error?: string }>();
  const setPage = (next: number) => urlPage ? urlPage.onChange(Math.max(0, next)) : setPosition({ scope, page: Math.max(0, next) });
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    void apiRequest<PageResult<T>>(buildPagedUrl(path, params, page, size), {
      accessToken: tokenRef.current, signal: controller.signal
    }).then((data) => {
      if (controller.signal.aborted) return;
      const lastPage = Math.max(0, Math.ceil(data.total / size) - 1);
      if (page > 0 && data.items.length === 0 && lastPage < page) {
        setPage(lastPage);
      } else {
        setResult({ key, data });
      }
    }).catch((failure) => {
      if (controller.signal.aborted) return;
      setResult({ key, error: getErrorText(failure) });
    });
    return () => controller.abort();
  }, [path, params, page, size, authMode, revision, key, scope]);

  const current = path && result?.key === key ? result : undefined;
  return { items: current?.data?.items ?? emptyItems, total: current?.data?.total ?? 0,
    page, size, setPage, refresh, loading: !!path && !current, error: current?.error ?? null };
}
