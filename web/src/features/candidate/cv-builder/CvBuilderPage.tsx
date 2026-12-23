import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ApiClientError, apiRequest } from "../../../shared/api/client";
import type { AuthSession } from "../../../shared/auth/session";
import { routes } from "../../../shared/router";
import { Button, ErrorBanner } from "../../../shared/ui";
import type { CandidateCvRecord } from "../CandidateCvPanel";
import type { CandidateProfile } from "../CandidateProfilePage";
import CvBuilder from "./CvBuilder";
import type { CvDocument, CvDraftRecord } from "./cvDocument";

export type CvBuilderRouteState = {
  draft?: CvDraftRecord | null;
  doc?: CvDocument | null;
  referencePdfBytes?: Uint8Array | null;
  referencePdfTitle?: string;
  cvs?: CandidateCvRecord[];
};

type Props = {
  session: AuthSession;
  profile: CandidateProfile | null;
  onProfileUpdated: (updated: CandidateProfile) => void;
  onLogout: () => void;
};

export default function CvBuilderPage({ session, profile, onProfileUpdated, onLogout }: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const routeState = (location.state as CvBuilderRouteState | null) ?? null;
  const draftIdParam = new URLSearchParams(location.search).get("draft");

  const [cvs, setCvs] = useState<CandidateCvRecord[]>(() => routeState?.cvs ?? []);
  const [resolvedDraft, setResolvedDraft] = useState<CvDraftRecord | null>(() => routeState?.draft ?? null);
  const [loadingDraft, setLoadingDraft] = useState(() => Boolean(draftIdParam && !routeState?.draft));
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    if (!routeState?.cvs) {
      void apiRequest<CandidateCvRecord[]>("/api/v2/cvs", {
        accessToken: session.accessToken,
        signal: controller.signal,
      })
        .then(items => {
          if (!active || controller.signal.aborted) return;
          setCvs(Array.isArray(items) ? items.filter(item => item.status === "ACTIVE") : []);
        })
        .catch(err => {
          if (!active || controller.signal.aborted) return;
          if (err instanceof ApiClientError && err.status === 401) {
            onLogout();
          }
        });
    }

    if (draftIdParam && (!routeState?.draft || routeState.draft.draftId !== draftIdParam)) {
      setLoadingDraft(true);
      setLoadError(null);
      void apiRequest<CvDraftRecord[]>("/api/v2/cvs/drafts", {
        accessToken: session.accessToken,
        signal: controller.signal,
      })
        .then(items => {
          if (!active || controller.signal.aborted) return;
          const matched = Array.isArray(items)
            ? items.find(item => item.draftId === draftIdParam) ?? null
            : null;
          if (!matched) {
            setLoadError("Không tìm thấy bản nháp CV được yêu cầu.");
          } else {
            setResolvedDraft(matched);
          }
        })
        .catch(err => {
          if (!active || controller.signal.aborted) return;
          if (err instanceof ApiClientError && err.status === 401) {
            onLogout();
          } else {
            setLoadError(
              err instanceof ApiClientError
                ? err.error.message
                : "Không tải được bản nháp CV. Vui lòng thử lại.",
            );
          }
        })
        .finally(() => {
          if (active && !controller.signal.aborted) setLoadingDraft(false);
        });
    }

    return () => {
      active = false;
      controller.abort();
    };
  }, [draftIdParam, onLogout, routeState, session.accessToken]);

  if (loadingDraft) {
    return (
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-[#e5eaf0] px-4">
        <div className="rounded-lg border border-border-subtle bg-white p-6 text-center shadow-card space-y-3">
          <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
          <p className="m-0 text-sm font-medium text-ink-700">Đang mở bản nháp CV…</p>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-[#e5eaf0] px-4">
        <div className="w-full max-w-md rounded-lg border border-border-subtle bg-white p-6 shadow-card space-y-4">
          <ErrorBanner message={loadError} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => navigate(routes.candidate.cv)}>
              Quay lại CV của tôi
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const resolvedDoc = resolvedDraft ? null : (routeState?.doc ?? null);
  const autoPrefillProfile = !resolvedDraft && !resolvedDoc;

  return (
    <CvBuilder
      key={session.userId}
      session={session}
      cvs={cvs}
      profile={profile}
      autoPrefillProfile={autoPrefillProfile}
      initialDraft={resolvedDraft}
      initialDoc={resolvedDoc}
      initialReferencePdfBytes={routeState?.referencePdfBytes ?? null}
      initialReferencePdfTitle={routeState?.referencePdfTitle}
      onDraftSaved={saved => {
        setResolvedDraft(saved);
        const expectedSearch = `?draft=${encodeURIComponent(saved.draftId)}`;
        if (location.search !== expectedSearch) {
          navigate(`${routes.candidate.cvBuilder}${expectedSearch}`, {
            replace: true,
            state: { ...(routeState ?? {}), draft: saved },
          });
        }
      }}
      onProfileUpdated={onProfileUpdated}
      onSwitchToOverlayEditor={(bytes, title) => {
        navigate(routes.candidate.cv, {
          state: { overlayEditor: { initialBytes: bytes, initialTitle: title } },
        });
      }}
      onClose={() => navigate(routes.candidate.cv)}
      onLogout={onLogout}
    />
  );
}
