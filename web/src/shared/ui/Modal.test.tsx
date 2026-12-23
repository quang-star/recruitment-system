import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { Modal } from "./Modal";

it("closes the nested confirmation first and returns focus without unlocking the page", async () => {
  const user = userEvent.setup();
  const closeParent = vi.fn();
  const overflow = document.body.style.overflow;
  function CompanyDialog() {
    const [confirm, setConfirm] = useState(false);
    return (
      <Modal open title="Công ty" onClose={closeParent}>
        <button onClick={() => setConfirm(true)}>Thu hồi</button>
        <Modal open={confirm} title="Thu hồi lời mời" onClose={() => setConfirm(false)}>
          <button data-modal-autofocus>Hủy</button>
          <button>Xác nhận</button>
        </Modal>
      </Modal>
    );
  }
  const view = render(<CompanyDialog />);
  const trigger = screen.getByText("Thu hồi");
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByText("Hủy")).toHaveFocus();
  await user.tab({ shift: true });
  expect(screen.getByRole("dialog", { name: "Thu hồi lời mời" }).querySelector("[aria-label='Đóng']")).toHaveFocus();
  await user.tab({ shift: true });
  expect(screen.getByText("Xác nhận")).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(trigger).toHaveFocus();
  expect(document.body.style.overflow).toBe("hidden");
  expect(closeParent).not.toHaveBeenCalled();
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(closeParent).toHaveBeenCalledOnce();
  view.unmount();
  expect(document.body.style.overflow).toBe(overflow);
});
