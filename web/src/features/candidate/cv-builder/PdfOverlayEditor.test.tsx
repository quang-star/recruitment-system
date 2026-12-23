import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { AuthSession } from "../../../shared/auth/session";
import { PdfOverlayEditor } from "./PdfOverlayEditor";

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: vi.fn(async () => ({
        getViewport: () => ({ width: 500, height: 700 }),
        render: () => ({ promise: Promise.resolve() }),
      })),
      destroy: vi.fn(async () => {}),
    }),
  })),
}));

vi.mock("./pdfExtract", () => ({
  ensurePdfJsWorker: vi.fn(),
}));

vi.mock("./pdfOverlayExport", () => ({
  exportPdfWithOverlays: vi.fn(async () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])),
}));

vi.mock("../../../shared/api/client", async original => ({
  ...await original<typeof import("../../../shared/api/client")>(),
  apiRequest: vi.fn(),
}));

const session = { userId: "100", accessToken: "synthetic-test" } as AuthSession;
const validPdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

beforeEach(() => {
  vi.clearAllMocks();
});

async function setupWithOverlay() {
  render(<PdfOverlayEditor session={session} initialBytes={validPdfBytes} onClose={vi.fn()} />);
  await screen.findByText("Trang 1 / 1");
  const canvas = screen.getByLabelText("Trang PDF 1");
  const stage = canvas.parentElement!;
  stage.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 500, height: 700, right: 500, bottom: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

  fireEvent.click(canvas, { clientX: 100, clientY: 140 });
  const overlay = within(stage).getByText("Nội dung mới").parentElement!;
  return { stage, overlay };
}

it("offers just the file picker before a PDF is open", () => {
  render(<PdfOverlayEditor session={session} onClose={vi.fn()} />);
  expect(screen.getByLabelText("Chọn file PDF để sửa trực tiếp")).toBeEnabled();
  expect(screen.queryByRole("group", { name: "Công cụ sửa PDF" })).not.toBeInTheDocument();
  expect(screen.queryByText("Thuộc tính lớp phủ")).not.toBeInTheDocument();
});

it("preserves edits on cancel and resets them only after confirming another PDF", async () => {
  await setupWithOverlay();
  const choose = () => fireEvent.change(screen.getByLabelText("Chọn file PDF để sửa trực tiếp"), {
    target: { files: [{ name: "Demo.pdf", size: validPdfBytes.length, arrayBuffer: async () => validPdfBytes.buffer }] }
  });
  choose();
  fireEvent.click(await screen.findByRole("button", { name: "Tiếp tục sửa" }));
  expect(screen.getByLabelText("Nội dung chữ")).toHaveValue("Nội dung mới");
  choose();
  fireEvent.click(await screen.findByRole("button", { name: "Bỏ thay đổi và mở PDF" }));
  expect(screen.getByLabelText("Tên file PDF xuất")).toHaveValue("Demo (đã chỉnh sửa)");
  expect(screen.queryByLabelText("Nội dung chữ")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "↶ Hoàn tác" })).toBeDisabled();
});

it("does not push an undo snapshot when clicking an overlay without dragging", async () => {
  const { stage, overlay } = await setupWithOverlay();

  // Plain click (pointerDown + pointerUp without pointerMove) should only select, not push to undoStack.
  fireEvent.pointerDown(overlay, { pointerId: 1, clientX: 100, clientY: 140 });
  fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 100, clientY: 140 });

  // One undo click must revert the overlay creation itself, proving no duplicate drag snapshot was pushed.
  fireEvent.click(screen.getByRole("button", { name: "↶ Hoàn tác" }));
  expect(within(stage).queryByText("Nội dung mới")).not.toBeInTheDocument();
});

it("pushes a single undo snapshot on actual drag and clears drag state on pointerCancel", async () => {
  const { stage, overlay } = await setupWithOverlay();
  const initialLeft = overlay.style.left;
  const initialTop = overlay.style.top;

  fireEvent.pointerDown(overlay, { pointerId: 1, clientX: 100, clientY: 140 });
  fireEvent.pointerMove(overlay, { pointerId: 1, clientX: 150, clientY: 210 });
  fireEvent.pointerMove(overlay, { pointerId: 1, clientX: 175, clientY: 245 });
  fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 175, clientY: 245 });

  const movedLeft = overlay.style.left;
  const movedTop = overlay.style.top;
  expect(movedLeft).not.toBe(initialLeft);
  expect(movedTop).not.toBe(initialTop);

  // Single undo restores the pre-drag position (overlay still exists).
  fireEvent.click(screen.getByRole("button", { name: "↶ Hoàn tác" }));
  expect(within(stage).getByText("Nội dung mới")).toBeInTheDocument();
  expect(overlay.style.left).toBe(initialLeft);
  expect(overlay.style.top).toBe(initialTop);

  fireEvent.click(screen.getByRole("button", { name: "↷ Làm lại" }));
  expect(overlay.style.left).toBe(movedLeft);
  expect(overlay.style.top).toBe(movedTop);

  // pointerCancel must clear dragState so subsequent pointerMove does not move the overlay.
  fireEvent.pointerDown(overlay, { pointerId: 2, clientX: 175, clientY: 245 });
  fireEvent.pointerCancel(overlay, { pointerId: 2 });
  fireEvent.pointerMove(overlay, { pointerId: 2, clientX: 250, clientY: 350 });
  expect(overlay.style.left).toBe(movedLeft);
  expect(overlay.style.top).toBe(movedTop);
});

it("keeps whiteout privacy warning visible when opaqueBg item exists, batches consecutive text edits in undo, and renders upload errors inside upload modal", async () => {
  const { apiRequest } = await import("../../../shared/api/client");
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error("Upload network error"));

  await setupWithOverlay();
  // Text item defaults to opaqueBg=true, so privacy warning remains visible even when tool switched back to select.
  expect(screen.getByText(/Vùng che nền trắng chỉ phủ lớp trắng/)).toBeInTheDocument();

  const textarea = screen.getByLabelText("Nội dung chữ");
  fireEvent.change(textarea, { target: { value: "Dòng 1" } });
  fireEvent.change(textarea, { target: { value: "Dòng 12" } });
  fireEvent.change(textarea, { target: { value: "Dòng 123" } });

  // One undo reverts the batched text edit back to "Nội dung mới".
  fireEvent.click(screen.getByRole("button", { name: "↶ Hoàn tác" }));
  expect(screen.getByLabelText("Nội dung chữ")).toHaveValue("Nội dung mới");

  // Upload error displays inside the upload confirmation modal.
  fireEvent.click(screen.getByRole("button", { name: "Lưu vào thư viện CV" }));
  const modal = await screen.findByRole("dialog", { name: "Lưu PDF đã chỉnh sửa vào thư viện" });
  expect(within(modal).getByText(/Vùng che nền trắng chỉ phủ lớp trắng/)).toBeInTheDocument();
  fireEvent.click(within(modal).getByRole("button", { name: "Xác nhận lưu PDF mới" }));
  expect(await within(modal).findByText(/Chưa lưu được PDF lên thư viện CV/)).toBeInTheDocument();
});

it("re-renders the PDF canvas when returning from a child modal", async () => {
  const { getDocument } = await import("pdfjs-dist");
  render(<PdfOverlayEditor session={session} initialBytes={validPdfBytes} onClose={vi.fn()} />);
  await screen.findByText("Trang 1 / 1");
  expect(vi.mocked(getDocument)).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "Lưu vào thư viện CV" }));
  const uploadDialog = await screen.findByRole("dialog", { name: "Lưu PDF đã chỉnh sửa vào thư viện" });
  fireEvent.click(within(uploadDialog).getByRole("button", { name: "Hủy" }));

  await screen.findByRole("dialog", { name: "Sửa nhanh trực tiếp trên PDF gốc" });
  await waitFor(() => expect(vi.mocked(getDocument)).toHaveBeenCalledTimes(2));
});
