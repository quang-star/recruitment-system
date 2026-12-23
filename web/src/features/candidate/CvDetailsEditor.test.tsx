import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { CvDetails, CvDetailsEditor } from "./CvDetailsEditor";

function Harness({ initial }: { initial?: CvDetails }) {
  const [value, setValue] = useState<CvDetails>(
    initial ?? { education: [], languages: [], projects: [], certificates: [] }
  );
  return (
    <>
      <CvDetailsEditor value={value} onChange={(patch) => setValue({ ...value, ...patch })} />
      <output data-testid="payload">{JSON.stringify(value)}</output>
    </>
  );
}

describe("CvDetailsEditor", () => {
  it("renders empty states for sections and clears them when entries are added", () => {
    render(<Harness />);
    expect(screen.getByText("Chưa có thông tin học vấn nào được trích xuất.")).toBeInTheDocument();
    expect(screen.getByText("Chưa có ngoại ngữ nào được trích xuất.")).toBeInTheDocument();
    expect(screen.getByText("Chưa có dự án nào được trích xuất.")).toBeInTheDocument();
    expect(screen.getByText("Chưa có chứng chỉ nào được trích xuất.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Thêm dự án" }));
    expect(screen.queryByText("Chưa có dự án nào được trích xuất.")).not.toBeInTheDocument();
  });

  it("keeps independent education, language, project and certificate edits", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Thêm học vấn"));
    fireEvent.change(screen.getByLabelText("Bằng cấp 1"), { target: { value: "BACHELOR" } });
    fireEvent.change(screen.getByLabelText("Chuyên ngành 1"), { target: { value: "Computer Science" } });
    fireEvent.click(screen.getByText("Thêm ngoại ngữ"));
    fireEvent.change(screen.getByLabelText("Trình độ 1"), { target: { value: "B2" } });
    fireEvent.click(screen.getByText("Thêm dự án"));
    fireEvent.change(screen.getByLabelText("Tên dự án 1"), { target: { value: "Portal" } });
    fireEvent.click(screen.getByText("Thêm chứng chỉ"));
    fireEvent.change(screen.getByLabelText("Tên chứng chỉ 1"), { target: { value: "AWS Certified Developer" } });
    const value = JSON.parse(screen.getByTestId("payload").textContent!);
    expect(value.education[0].degreeLevel).toBe("BACHELOR");
    expect(value.languages[0].proficiency).toBe("B2");
    expect(value.projects[0].name).toBe("Portal");
    expect(value.certificates[0].evidenceIds).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Xóa ngoại ngữ 1" }));
    expect(JSON.parse(screen.getByTestId("payload").textContent!).languages).toEqual([]);
  });

  it("gives project description at least 4 rows, updates description, and deletes via accessible button", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Thêm dự án" }));
    const description = screen.getByLabelText("Mô tả dự án 1") as HTMLTextAreaElement;
    expect(description.rows).toBeGreaterThanOrEqual(4);

    fireEvent.change(description, {
      target: { value: "Jun 2026 - Present\nFull-stack Developer\nBuilt candidate & recruiter flows." }
    });
    expect(JSON.parse(screen.getByTestId("payload").textContent!).projects[0].description).toBe(
      "Jun 2026 - Present\nFull-stack Developer\nBuilt candidate & recruiter flows."
    );

    fireEvent.click(screen.getByRole("button", { name: "Xóa dự án 1" }));
    expect(JSON.parse(screen.getByTestId("payload").textContent!).projects).toEqual([]);
    expect(screen.getByText("Chưa có dự án nào được trích xuất.")).toBeInTheDocument();
  });
});

describe("AutoGrowTextarea", () => {
  it("expands height when scrollHeight is positive and caps at maxAutoHeight with scroll", () => {
    let mockedScrollHeight = 160;
    const originalDescriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "scrollHeight");
    Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return mockedScrollHeight;
      }
    });

    try {
      const { rerender } = render(
        <AutoGrowTextarea
          aria-label="Auto"
          value="line 1"
          maxAutoHeight={240}
          style={{ borderTopWidth: "1px", borderBottomWidth: "1px" }}
          onChange={() => {}}
        />
      );
      const textarea = screen.getByLabelText("Auto") as HTMLTextAreaElement;
      expect(textarea.style.height).toBe("162px");
      expect(textarea.style.overflowY).toBe("hidden");

      mockedScrollHeight = 320;
      rerender(
        <AutoGrowTextarea
          aria-label="Auto"
          value="line 1\nline 2"
          maxAutoHeight={240}
          style={{ borderTopWidth: "1px", borderBottomWidth: "1px" }}
          onChange={() => {}}
        />
      );
      expect(textarea.style.height).toBe("240px");
      expect(textarea.style.overflowY).toBe("auto");
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", originalDescriptor);
      } else {
        delete (HTMLTextAreaElement.prototype as { scrollHeight?: number }).scrollHeight;
      }
    }
  });
});
