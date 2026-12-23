import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { AdminWorkspace } from "./AdminWorkspace";
import { ApiClientError, apiRequest } from "../../shared/api/client";
import { AuthSession } from "../../shared/auth/session";
vi.mock("../../shared/api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../shared/api/client")>(), apiRequest: vi.fn()
}));
const session = { accessToken: "admin", userId: "admin", roles: ["SYSTEM_ADMIN"] } as AuthSession;
const skill = { stableId: "skill", canonicalName: "NewX", status: "PENDING", aliases: [],
  type: "other", category: "cross_functional", relations: [] };
const catalog = { version: 4, taxonomyVersion: "1.0.1", skills: [skill,
  { ...skill, stableId: "active", canonicalName: "ActiveTarget", status: "ACTIVE" },
  { ...skill, stableId: "deferred", canonicalName: "DeferredTarget", status: "DEFERRED" }] };
function emptyLedger(path: string) {
  if (!path.startsWith("/api/v2/taxonomy/pending-skills")) return undefined;
  if (path.includes("/candidates?")) return { taxonomyVersion: "1.0.1", resolution: "UNRESOLVED", requiresReview: true,
    candidates: [], semanticStatus: "DISABLED", algorithmVersion: "skill-candidate-ranking-v1", scorePolicy: "RANKING_ONLY_UNCALIBRATED",
    rankingMethod: "FUZZY_RATIO", fuzzyMethod: "SEQUENCE_MATCHER_RATIO_AUTOJUNK", modelId: null, modelRevision: null };
  if (path.includes("/occurrences?") || path.includes("pending-skills?")) return {
    catalogVersion: 4, taxonomyVersion: "1.0.1", page: 0, size: 20, totalElements: 0, items: []
  };
  return { occurrenceCount: 0, sourceCount: 0, firstSeen: null, lastSeen: null };
}

function reason(value = "Đã kiểm tra đề xuất") {
  fireEvent.change(screen.getByLabelText("Lý do thay đổi"), { target: { value } });
}
async function selectSkill(id = "skill") {
  fireEvent.click(screen.getByRole("button", { name: "Kỹ năng / tên gọi khác" }));
  await screen.findByRole("button", { name: "Làm mới hàng chờ" });
  fireEvent.click(screen.getByRole("button", { name: "+ Thêm kỹ năng mới" }));
  await screen.findByRole("option", { name: "NewX · Chờ duyệt" });
  fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: id } });
}
function mutationBody() {
  const call = [...vi.mocked(apiRequest).mock.calls].reverse().find(([, options]) => options?.method);
  return call?.[1]?.body ? JSON.parse(String(call[1].body)) : null;
}

function ExternalNavigation() {
  const navigate = useNavigate();
  return <>
    <button onClick={() => navigate("/admin/skills")}>External skills route</button>
    <button onClick={() => navigate("/admin")}>External categories route</button>
  </>;
}

function renderWithRoute() {
  return render(<MemoryRouter initialEntries={["/admin"]}>
    <AdminWorkspace session={session} onLogout={vi.fn()} />
    <ExternalNavigation />
  </MemoryRouter>);
}

beforeEach(() => {
  vi.mocked(apiRequest).mockReset();
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (options?.method) return {};
    if (path.includes("catalog/history?")) return { items: [], total: 0, page: 0, size: 20 };
    const ledger = emptyLedger(path); if (ledger) return ledger;
    if (path === "/api/v2/dashboard/catalog") return [{ id: "pending", kind: "INDUSTRY", parentId: null, name: "Ngành mới", status: "PENDING", version: 3 }];
    return catalog;
  });
});

it("scopes editor selection and drafts to the route even when category and skill IDs overlap", { timeout: 15000 }, async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (options?.method) return {};
    const ledger = emptyLedger(path); if (ledger) return ledger;
    return path === "/api/v2/dashboard/catalog"
      ? [{ id: "skill", kind: "INDUSTRY", parentId: null, name: "Ngành mới", status: "PENDING", version: 3 }]
      : catalog;
  });
  renderWithRoute();
  fireEvent.click(await screen.findByRole("button", { name: "Ngành mới" }));
  await screen.findByRole("option", { name: "Ngành mới · Chờ duyệt" });
  fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: "skill" } });
  fireEvent.change(screen.getByLabelText("Tên", { exact: true }), { target: { value: "Category-only draft" } });
  reason("Category-only reason");
  fireEvent.click(screen.getByRole("button", { name: "External skills route" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await screen.findByRole("button", { name: "Làm mới hàng chờ" });
  fireEvent.click(screen.getByRole("button", { name: "+ Thêm kỹ năng mới" }));
  await screen.findByRole("option", { name: "NewX · Chờ duyệt" });
  expect(screen.getByLabelText("Danh mục", { exact: true })).toHaveValue("");
  expect(screen.getByLabelText("Tên", { exact: true })).toHaveValue("");
  expect(screen.getByLabelText("Lý do thay đổi")).toHaveValue("");
  expect(mutationBody()).toBeNull();
});

it("ignores a late category-history response after navigating to the skill editor", async () => {
  let finishHistory!: (value: unknown) => void;
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (options?.method) return {};
    if (path === "/api/v2/dashboard/catalog/pending/history") {
      return new Promise(resolve => { finishHistory = resolve; });
    }
    const ledger = emptyLedger(path); if (ledger) return ledger;
    return path === "/api/v2/dashboard/catalog"
      ? [{ id: "pending", kind: "INDUSTRY", parentId: null, name: "Ngành mới", status: "PENDING", version: 3 }]
      : catalog;
  });
  renderWithRoute();
  fireEvent.click(await screen.findByRole("button", { name: "Ngành mới" }));
  await screen.findByRole("option", { name: "Ngành mới · Chờ duyệt" });
  fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: "pending" } });
  fireEvent.click(screen.getByRole("button", { name: "Xem lịch sử thay đổi" }));
  await waitFor(() => expect(finishHistory).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "External skills route" }));
  await screen.findByRole("button", { name: "Làm mới hàng chờ" });
  fireEvent.click(screen.getByRole("button", { name: "+ Thêm kỹ năng mới" }));
  await screen.findByRole("option", { name: "NewX · Chờ duyệt" });
  await act(async () => finishHistory([{ action: "EDIT", reason: "Old category history must not cross routes",
    actorUserId: "1", version: 3, afterState: '{"name":"Old category"}' }]));
  expect(screen.queryByText("Old category history must not cross routes")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Danh mục", { exact: true })).toBeEnabled();
});

it("does not let a late category write clear a draft on a different route", async () => {
  let finishWrite!: (value: unknown) => void;
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (options?.method) return new Promise(resolve => { finishWrite = resolve; });
    const ledger = emptyLedger(path); if (ledger) return ledger;
    return path === "/api/v2/dashboard/catalog"
      ? [{ id: "pending", kind: "INDUSTRY", parentId: null, name: "Ngành mới", status: "PENDING", version: 3 }]
      : catalog;
  });
  renderWithRoute();
  fireEvent.click(await screen.findByRole("button", { name: "Ngành mới" }));
  await screen.findByRole("option", { name: "Ngành mới · Chờ duyệt" });
  fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: "pending" } });
  reason();
  fireEvent.click(screen.getByRole("button", { name: "Lưu sửa đổi" }));
  await waitFor(() => expect(finishWrite).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "External skills route" }));
  await screen.findByRole("button", { name: "Làm mới hàng chờ" });
  fireEvent.click(screen.getByRole("button", { name: "+ Thêm kỹ năng mới" }));
  await screen.findByRole("option", { name: "NewX · Chờ duyệt" });
  fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: "skill" } });
  fireEvent.change(screen.getByLabelText("Tên", { exact: true }), { target: { value: "Current skill draft" } });
  reason("Current skill reason");
  await act(async () => finishWrite({}));
  expect(screen.getByLabelText("Danh mục", { exact: true })).toHaveValue("skill");
  expect(screen.getByLabelText("Tên", { exact: true })).toHaveValue("Current skill draft");
  expect(screen.getByLabelText("Lý do thay đổi")).toHaveValue("Current skill reason");
});

it("approves a pending category using its shown version", async () => {
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Ngành mới" }));
  await screen.findByRole("option", { name: "Ngành mới · Chờ duyệt" });
  fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: "pending" } });
  fireEvent.change(screen.getByLabelText("Tên", { exact: true }), { target: { value: "Tên đã kiểm tra" } });
  reason("  Chuẩn hóa tên trước khi duyệt  ");
  fireEvent.click(screen.getByRole("button", { name: "Duyệt" }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/api/v2/dashboard/catalog/pending", expect.objectContaining({
    method: "PUT", body: JSON.stringify({ version: 3, action: "APPROVE", reason: "Chuẩn hóa tên trước khi duyệt", name: "Tên đã kiểm tra", mergeTargetId: null })
  })));
});

it("opens the company review route without loading a taxonomy catalog", async () => {
  window.history.replaceState(null, "", "/admin/companies");
  vi.mocked(apiRequest).mockImplementation(async () => ({ items: [], total: 0, page: 0, size: 20 }));
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  expect(await screen.findByText("Không có công ty phù hợp")).toBeVisible();
  expect(apiRequest).toHaveBeenCalledWith(expect.stringContaining("/api/v2/dashboard/companies?status=PENDING"), expect.anything());
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes("/taxonomy/") || path === "/api/v2/dashboard/catalog")).toBe(false);
});

it("edits aliases with the current catalog version and displays a conflict without losing input", { timeout: 15000 }, async () => {
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  await selectSkill();
  fireEvent.change(screen.getByLabelText("Tên gọi khác (mỗi dòng một tên)"), { target: { value: "NFX" } });
  fireEvent.change(screen.getByLabelText("Loại kỹ năng"), { target: { value: "framework" } });
  fireEvent.change(screen.getByLabelText("Nhóm kỹ năng"), { target: { value: "backend" } });
  reason("Đã đối chiếu tên gọi");
  vi.mocked(apiRequest).mockRejectedValueOnce(new ApiClientError(409, { code: "CATALOG_CONFLICT",
    message: "Catalog changed; reload before retrying", details: {}, correlationId: "conflict-id", timestamp: "2026-10-02T00:00:00Z" }));
  fireEvent.click(screen.getByRole("button", { name: "Lưu sửa đổi" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Catalog changed");
  expect(screen.getByLabelText("Tên gọi khác (mỗi dòng một tên)")).toHaveValue("NFX");
  expect(screen.getByLabelText("Loại kỹ năng")).toHaveValue("framework");
  expect(screen.getByLabelText("Nhóm kỹ năng")).toHaveValue("backend");
  expect(screen.getByLabelText("Lý do thay đổi")).toHaveValue("Đã đối chiếu tên gọi");
  expect(screen.getByRole("button", { name: "Lưu sửa đổi" })).toBeDisabled();
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (options?.method) return {};
    const ledger = emptyLedger(path); if (ledger) return ledger;
    return { ...catalog, version: 5, skills: catalog.skills.map(entry => entry.stableId === "skill"
      ? { ...entry, aliases: [{ value: "Concurrent alias" }] } : entry) };
  });
  fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
  await screen.findByRole("region", { name: "Đối chiếu phiên bản mới" });
  expect(screen.getByRole("button", { name: "Lưu sửa đổi" })).toBeDisabled();
  expect(screen.getByText("Concurrent alias")).toBeVisible();
  expect(screen.getByLabelText("Tên gọi khác (mỗi dòng một tên)")).toHaveValue("NFX");
  fireEvent.click(screen.getByRole("button", { name: "Giữ bản nháp sau đối chiếu" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu sửa đổi" })).toBeEnabled());
  expect(screen.getByLabelText("Tên gọi khác (mỗi dòng một tên)")).toHaveValue("NFX");
  fireEvent.click(screen.getByRole("button", { name: "Lưu sửa đổi" }));
  await waitFor(() => expect(mutationBody()).toEqual({ version: 5, action: "EDIT", skillId: "skill", reason: "Đã đối chiếu tên gọi",
    name: "NewX", aliases: ["NFX"], type: "framework", category: "backend", relations: [], mergeTargetId: null }));
});

it("opens audit search without loading either catalog and keeps the services separate", async () => {
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  await screen.findByRole("button", { name: "Ngành mới" });
  vi.mocked(apiRequest).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Nhật ký thay đổi" }));
  await screen.findByText("Không có thay đổi phù hợp bộ lọc.");
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual(["/api/v2/dashboard/catalog/history?page=0&size=20"]);
  expect(screen.queryByLabelText("Lý do thay đổi")).not.toBeInTheDocument();
});

it("keeps one source and candidate panel while switching skills repeatedly", async () => {
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  await selectSkill();
  for (const id of ["active", "skill", "deferred", "skill"]) {
    fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: id } });
    fireEvent.change(screen.getByLabelText("Tên", { exact: true }), { target: { value: "Bản nháp kỹ năng" } });
    fireEvent.click(screen.getByRole("tab", { name: "Nguồn kỹ năng" }));
    await waitFor(() => expect(screen.getAllByRole("region", { name: "Nguồn kỹ năng" })).toHaveLength(1));
    expect(screen.getAllByRole("button", { name: "Làm mới nguồn kỹ năng" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Lưu sửa đổi" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Gợi ý chuẩn hóa" }));
    expect(screen.getAllByRole("region", { name: "Gợi ý chuẩn hóa kỹ năng" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("tab", { name: "Thông tin và duyệt" }));
    expect(screen.getByLabelText("Tên", { exact: true })).toHaveValue("Bản nháp kỹ năng");
  }
});

it("waits for the skill catalog version before allowing a write", async () => {
  let resolveCatalog!: (value: unknown) => void;
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (options?.method) return {};
    const ledger = emptyLedger(path); if (ledger) return ledger;
    if (path === "/api/v2/dashboard/catalog") return [];
    return new Promise((resolve) => { resolveCatalog = resolve; });
  });
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Kỹ năng / tên gọi khác" }));
  fireEvent.click(screen.getByRole("button", { name: "+ Thêm kỹ năng mới" }));
  const submit = screen.getByRole("button", { name: "Thêm kỹ năng" });
  expect(submit).toBeDisabled();
  expect(screen.getByLabelText("Tên", { exact: true })).toBeDisabled();
  resolveCatalog({ version: 7, taxonomyVersion: "1.0.7", skills: [] });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Tên", { exact: true }), { target: { value: "SyntheticSkill" } });
  reason();
  fireEvent.click(submit);
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/api/v2/taxonomy/skills", expect.objectContaining({
    method: "POST", body: JSON.stringify({ version: 7, action: "CREATE", skillId: null,
      reason: "Đã kiểm tra đề xuất", name: "SyntheticSkill", aliases: [], type: "other", category: "cross_functional", relations: [], mergeTargetId: null })
  })));
});

it("requires a meaningful reason before deferring and sends no editor changes", async () => {
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Ngành mới" }));
  await screen.findByRole("option", { name: "Ngành mới · Chờ duyệt" });
  fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: "pending" } });
  reason("   ");
  fireEvent.click(screen.getByRole("button", { name: "Tạm hoãn" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Nhập lý do");
  expect(mutationBody()).toBeNull();
  reason("Cần bổ sung nguồn");
  fireEvent.click(screen.getByRole("button", { name: "Tạm hoãn" }));
  await waitFor(() => expect(mutationBody()).toEqual({ version: 3, action: "DEFER", reason: "Cần bổ sung nguồn", mergeTargetId: null }));
});

it("requires reopening a deferred skill before editing or approving it", async () => {
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  await selectSkill("deferred");
  expect(screen.queryByRole("button", { name: "Duyệt" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Gộp danh mục" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Lưu sửa đổi" })).toBeDisabled();
  expect(screen.getByLabelText("Tên", { exact: true })).toBeDisabled();
  reason("Đã nhận nguồn bổ sung");
  fireEvent.click(screen.getByRole("button", { name: "Mở lại đề xuất" }));
  await waitFor(() => expect(mutationBody()).toEqual({ version: 4, action: "REOPEN", skillId: "deferred", reason: "Đã nhận nguồn bổ sung", mergeTargetId: null }));
});

it("approves the edited skill metadata and relation together with one version", async () => {
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  await selectSkill();
  fireEvent.change(screen.getByLabelText("Tên", { exact: true }), { target: { value: "VerifiedX" } });
  fireEvent.change(screen.getByLabelText("Tên gọi khác (mỗi dòng một tên)"), { target: { value: " VX \nVerified framework" } });
  fireEvent.change(screen.getByLabelText("Loại kỹ năng"), { target: { value: "framework" } });
  fireEvent.change(screen.getByLabelText("Nhóm kỹ năng"), { target: { value: "backend" } });
  fireEvent.click(screen.getByRole("button", { name: "Thêm quan hệ" }));
  const targets = within(screen.getByLabelText("Kỹ năng đích 1"));
  expect(targets.getByRole("option", { name: "ActiveTarget" })).toBeInTheDocument();
  expect(targets.queryByRole("option", { name: "DeferredTarget" })).not.toBeInTheDocument();
  expect(targets.queryByRole("option", { name: "NewX" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Kỹ năng đích 1"), { target: { value: "active" } });
  fireEvent.change(screen.getByLabelText("Loại quan hệ 1"), { target: { value: "NARROWER" } });
  reason("Chuẩn hóa tên và quan hệ");
  fireEvent.click(screen.getByRole("button", { name: "Duyệt" }));
  await waitFor(() => expect(mutationBody()).toEqual({ version: 4, action: "APPROVE", skillId: "skill", reason: "Chuẩn hóa tên và quan hệ",
    name: "VerifiedX", aliases: ["VX", "Verified framework"], type: "framework", category: "backend",
    relations: [{ type: "NARROWER", targetSkillId: "active" }], mergeTargetId: null }));
});

it("does not publish an incomplete relation and allows removing the draft row", async () => {
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  await selectSkill();
  fireEvent.click(screen.getByRole("button", { name: "Thêm quan hệ" }));
  reason();
  fireEvent.click(screen.getByRole("button", { name: "Duyệt" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("kỹ năng đích đang hoạt động");
  expect(mutationBody()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Xóa quan hệ 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Duyệt" }));
  await waitFor(() => expect(mutationBody()).toMatchObject({ action: "APPROVE", relations: [] }));
});

it("shows auditable category history while explicitly identifying missing legacy fields", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => path.endsWith("/history") ? [{
    id: 1, action: "DEFER", actorUserId: "reviewer-id", version: 4, reason: "Cần bổ sung nguồn", correlationId: "request-id",
    occurredAt: "2026-10-02T00:00:00Z", beforeState: '{"name":"Ngành mới","status":"PENDING","version":3}',
    afterState: '{"name":"Ngành mới","status":"DEFERRED","version":4}'
  }, { id: 2, action: "PROPOSE", afterState: '{"name":"Ngành mới","status":"PENDING","version":0}' }]
    : [{ id: "pending", kind: "INDUSTRY", parentId: null, name: "Ngành mới", status: "DEFERRED", version: 4 }]);
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Ngành mới" }));
  await screen.findByRole("option", { name: "Ngành mới · Tạm hoãn" });
  fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: "pending" } });
  fireEvent.click(screen.getByRole("button", { name: "Xem lịch sử thay đổi" }));
  const history = within(await screen.findByRole("region", { name: "Lịch sử thay đổi" }));
  expect(history.getByText("reviewer-id")).toBeInTheDocument();
  expect(history.getByText("Cần bổ sung nguồn")).toBeInTheDocument();
  expect(history.getByText("request-id")).toBeInTheDocument();
  expect(history.getByText("4", { exact: true })).toBeInTheDocument();
  expect(history.getAllByText(/Chưa được ghi \(dữ liệu cũ\)/)).toHaveLength(4);
  expect(history.queryByText(/Invalid Date/)).not.toBeInTheDocument();
});

it("renders the skill audit actor and metadata from the AI history shape", async () => {
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  await selectSkill();
  vi.mocked(apiRequest).mockResolvedValueOnce([{ id: 1, actorId: "skill-reviewer", action: "APPROVE", version: 8,
    createdAt: "2026-10-02T01:00:00Z", reason: "Đã kiểm tra", correlationId: "skill-request",
    redacted: true,
    before: skill, after: { ...skill, status: "ACTIVE", type: "framework", category: "backend", aliases: [{ value: "NFX" }] } }]);
  fireEvent.click(screen.getByRole("button", { name: "Xem lịch sử thay đổi" }));
  const history = within(await screen.findByRole("region", { name: "Lịch sử thay đổi" }));
  expect(history.getByText("skill-reviewer")).toBeInTheDocument();
  expect(history.getByText("skill-request")).toBeInTheDocument();
  expect(history.getByText("Tên gọi khác: NFX")).toBeInTheDocument();
  expect(history.getByText("Loại kỹ năng: Framework · Nhóm: Backend")).toBeInTheDocument();
  expect(history.getByText("Thông tin liên hệ đã được che trong bản ghi này.")).toBeInTheDocument();
});

it("opens a queued skill using fresh catalog metadata and preserves the draft when selecting it again", async () => {
  let catalogReads = 0;
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (options?.method) return {};
    if (path === "/api/v2/dashboard/catalog") return [];
    if (path === "/api/v2/taxonomy/skills") {
      catalogReads += 1;
      return catalogReads === 1 ? catalog : { ...catalog, version: 5, skills: [
        { ...skill, canonicalName: "FreshDefinition", type: "framework", category: "backend" }, ...catalog.skills.slice(1)
      ] };
    }
    if (path.includes("pending-skills?")) return { catalogVersion: 5, taxonomyVersion: "1.0.1", page: 0, size: 20,
      totalElements: 1, items: [{ skillId: "skill", name: "Queued proposal", status: "PENDING", type: "framework", category: "backend",
        occurrenceCount: 1, sourceCount: 1, firstSeen: null, lastSeen: null }] };
    return emptyLedger(path);
  });
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Kỹ năng / tên gọi khác" }));
  fireEvent.click(await screen.findByRole("button", { name: "Queued proposal" }));
  await waitFor(() => expect(screen.getByLabelText("Tên", { exact: true })).toHaveValue("FreshDefinition"));
  expect(screen.getByLabelText("Loại kỹ năng")).toHaveValue("framework");
  reason("Giữ lý do đang soạn");
  fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
  fireEvent.click(await screen.findByRole("button", { name: "Queued proposal" }));
  expect(screen.getByLabelText("Lý do thay đổi")).toHaveValue("Giữ lý do đang soạn");
  expect(catalogReads).toBe(2);
  fireEvent.click(screen.getByRole("button", { name: "Duyệt" }));
  await waitFor(() => expect(mutationBody()).toMatchObject({ version: 5, action: "APPROVE", name: "FreshDefinition",
    type: "framework", category: "backend", reason: "Giữ lý do đang soạn" }));
});

it("requires clean replacement of masked skill values while retaining reason-only review actions", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (options?.method) return {};
    const ledger = emptyLedger(path); if (ledger) return ledger;
    if (path === "/api/v2/dashboard/catalog") return [];
    return { ...catalog, skills: [{ ...skill, canonicalName: "Legacy ████", aliases: [{ value: "████" }], redacted: true }] };
  });
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Kỹ năng / tên gọi khác" }));
  await screen.findByRole("button", { name: "Làm mới hàng chờ" });
  fireEvent.click(screen.getByRole("button", { name: "+ Thêm kỹ năng mới" }));
  await screen.findByRole("option", { name: "Legacy ████ · Chờ duyệt" });
  fireEvent.change(screen.getByLabelText("Danh mục", { exact: true }), { target: { value: "skill" } });
  expect(screen.getByText(/Tên hoặc tên gọi khác có thông tin liên hệ đã được che/)).toBeInTheDocument();
  reason("Cần kiểm tra tên kỹ năng");
  fireEvent.click(screen.getByRole("button", { name: "Duyệt" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Thay nội dung đã che");
  expect(mutationBody()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tạm hoãn" }));
  await waitFor(() => expect(mutationBody()).toMatchObject({ action: "DEFER", reason: "Cần kiểm tra tên kỹ năng" }));
  expect(mutationBody()).not.toHaveProperty("name");
  expect(mutationBody()).not.toHaveProperty("aliases");
});

it("filters job categories by query, kind, and status, and clears selection via + Thêm mới", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === "/api/v2/dashboard/catalog") {
      return [
        { id: "pending", kind: "INDUSTRY", parentId: null, name: "Ngành mới", status: "PENDING", version: 3 },
        { id: "active-spec", kind: "SPECIALIZATION", parentId: "pending", name: "Backend", status: "ACTIVE", version: 1 }
      ];
    }
    return catalog;
  });
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  await screen.findByRole("button", { name: "Ngành mới" });
  fireEvent.change(screen.getByLabelText("Lọc trạng thái danh mục"), { target: { value: "ACTIVE" } });
  expect(screen.queryByRole("button", { name: "Ngành mới" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Backend" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Xóa bộ lọc danh mục" }));
  fireEvent.click(await screen.findByRole("button", { name: "Ngành mới" }));
  expect(screen.getByLabelText("Tên", { exact: true })).toHaveValue("Ngành mới");
  fireEvent.click(screen.getAllByRole("button", { name: "+ Thêm mới" })[0]);
  expect(screen.getByLabelText("Danh mục", { exact: true })).toHaveValue("");
  expect(screen.getByLabelText("Tên", { exact: true })).toHaveValue("");
});

it("pre-fills merge target and returns to edit tab when selecting a candidate suggestion", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (options?.method) return {};
    if (path.includes("/candidates?")) {
      return {
        taxonomyVersion: "1.0.1", resolution: "UNRESOLVED", requiresReview: true, semanticStatus: "DISABLED",
        candidates: [{ skillId: "active", canonicalName: "ActiveX", matchedAlias: "activex", fuzzyScore: 0.88, semanticScore: null }],
        algorithmVersion: "v1", scorePolicy: "RANKING_ONLY", rankingMethod: "FUZZY_RATIO", fuzzyMethod: "RATIO", modelId: null, modelRevision: null
      };
    }
    const ledger = emptyLedger(path); if (ledger) return ledger;
    if (path === "/api/v2/dashboard/catalog") return [];
    return catalog;
  });
  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);
  await selectSkill();
  fireEvent.click(screen.getByRole("tab", { name: "Gợi ý chuẩn hóa" }));
  fireEvent.click(await screen.findByRole("button", { name: "Chọn làm đích gộp" }));
  expect(screen.getByRole("tab", { name: "Thông tin và duyệt" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByLabelText("Gộp vào kỹ năng đã có")).toHaveValue("active");
  expect(screen.getByText(/Đã chọn "ActiveX" làm đích gộp/)).toBeInTheDocument();
});

it("opens the account security tab from navigation", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === "/api/v2/dashboard/catalog") return [];
    if (path === "/api/v2/auth/sessions") return [];
    return catalog;
  });
  renderWithRoute();
  fireEvent.click(screen.getByRole("button", { name: "Bảo mật" }));
  expect(await screen.findByText("Mật khẩu & phiên đăng nhập")).toBeInTheDocument();
});

it("omits the redundant top page heading banner across admin views", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === "/api/v2/dashboard/catalog") return [];
    if (path === "/api/v2/auth/sessions") return [];
    if (path.startsWith("/api/v2/dashboard/companies")) return { items: [], total: 0, page: 0, size: 20 };
    if (path.includes("catalog/history?")) return { items: [], total: 0, page: 0, size: 20 };
    const ledger = emptyLedger(path);
    if (ledger) return ledger;
    return catalog;
  });
  renderWithRoute();
  expect(await screen.findByRole("heading", { name: "Danh mục nghề" })).toBeInTheDocument();
  const sidebar = screen.getByRole("complementary", { name: "Điều hướng không gian làm việc" });
  expect(sidebar).toContainElement(screen.getByText("Quản trị hệ thống"));
  expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Duyệt công ty" }));
  expect(await screen.findByRole("heading", { name: "Danh sách công ty" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Bảo mật" }));
  expect(await screen.findByRole("heading", { name: "Mật khẩu & phiên đăng nhập" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
});

it("opens the sidebar Tài khoản popover for security navigation and logout", async () => {
  const onLogout = vi.fn();
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === "/api/v2/dashboard/catalog") return [];
    if (path === "/api/v2/auth/sessions") return [];
    return catalog;
  });
  render(
    <MemoryRouter initialEntries={["/admin"]}>
      <AdminWorkspace session={session} onLogout={onLogout} />
    </MemoryRouter>
  );

  const accountTrigger = screen.getByRole("button", { name: "Tài khoản" });
  expect(screen.queryByRole("button", { name: "Đăng xuất" })).not.toBeInTheDocument();

  fireEvent.click(accountTrigger);
  expect(screen.getByText("Admin")).toBeInTheDocument();
  expect(screen.getByText("Quản trị viên")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Bảo mật tài khoản" }));
  expect(await screen.findByText("Mật khẩu & phiên đăng nhập")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Tài khoản" }));
  fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
  expect(onLogout).toHaveBeenCalledOnce();
});

it("pre-fills kind and parent when adding a specialization under an active industry", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === "/api/v2/dashboard/catalog") {
      return [{ id: "ind-it", kind: "INDUSTRY", parentId: null, name: "Công nghệ thông tin", status: "ACTIVE", version: 1 }];
    }
    return catalog;
  });

  render(<AdminWorkspace session={session} onLogout={vi.fn()} />);

  fireEvent.click(await screen.findByRole("button", { name: "Thêm nhóm chuyên môn vào Công nghệ thông tin" }));

  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.getByLabelText("Cấp")).toHaveValue("SPECIALIZATION");
  expect(screen.getByLabelText("Danh mục cha")).toHaveValue("ind-it");
});
