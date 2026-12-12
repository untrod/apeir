import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Composer } from "../components/Composer";

const props = { onSend: vi.fn(), onStop: vi.fn(), disabled: false, streaming: false, models: [], nodes: [] };
describe("unsupported Chat attachments", () => {
  it("labels the local abort as stopping the wait rather than confirmed model cancellation", () => {
    const stop = vi.fn(), send = vi.fn();
    render(<Composer {...props} streaming onStop={stop} onSend={send} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
    expect(stop).toHaveBeenCalledOnce(); expect(send).not.toHaveBeenCalled();
    expect(screen.queryByTitle("Stop generation")).not.toBeInTheDocument();
  });

  it("keeps a follow-up draft without dispatching another request during the active wait", () => {
    const send = vi.fn();
    const view = render(<Composer {...props} onSend={send} streaming />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Keep this follow-up" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(send).not.toHaveBeenCalled(); expect(input).toHaveValue("Keep this follow-up");
    view.rerender(<Composer {...props} onSend={send} streaming={false} />);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(send).toHaveBeenCalledExactlyOnceWith("Keep this follow-up", [], { agent_mode: "chat" });
  });

  it("disables attachment selection and explains the governed workspace alternative", () => {
    render(<Composer {...props} attachmentsSupported={false} />);
    expect(screen.queryByTitle("Attach files")).not.toBeInTheDocument();
    expect(screen.getByText(/File attachment delivery is unavailable/)).toBeInTheDocument();
  });

  it("refuses dropped files without sending or clearing the typed draft", () => {
    const send = vi.fn();
    render(<Composer {...props} onSend={send} attachmentsSupported={false} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Keep this draft" } });
    fireEvent.drop(input.closest("div")!, { dataTransfer: { files: [new File(["file content"], "report.txt", { type: "text/plain" })] } });
    expect(screen.getByRole("alert")).toHaveTextContent("File attachment delivery is unavailable");
    expect(input).toHaveValue("Keep this draft");
    expect(screen.queryByText("report.txt")).not.toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses pasted images without creating a preview or dispatching a request", () => {
    const send = vi.fn(), preview = vi.fn();
    const previous = URL.createObjectURL; URL.createObjectURL = preview;
    try {
      render(<Composer {...props} onSend={send} attachmentsSupported={false} />);
      fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files: [new File(["image"], "diagram.png", { type: "image/png" })] } });
      expect(screen.getByRole("alert")).toHaveTextContent("File attachment delivery is unavailable");
      expect(send).not.toHaveBeenCalled(); expect(preview).not.toHaveBeenCalled();
    } finally { URL.createObjectURL = previous; }
  });

  it("preserves the ordinary text-only send path", () => {
    const send = vi.fn();
    render(<Composer {...props} onSend={send} attachmentsSupported={false} />);
    const input = screen.getByRole("textbox"); fireEvent.change(input, { target: { value: "Explain the saved file" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(send).toHaveBeenCalledWith("Explain the saved file", [], { agent_mode: "chat" });
    expect(input).toHaveValue("");
  });
  it("keeps Enter in the text box while an IME is composing", () => {
    const send = vi.fn();
    render(<Composer {...props} onSend={send} locale="zh" />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "检查这段代码" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(send).not.toHaveBeenCalled();
    expect(input).toHaveValue("检查这段代码");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("flushes a cleared draft when the page reloads before the save timer", () => {
    localStorage.setItem("nous_draft_reload-test", "Existing draft");
    render(<Composer {...props} conversationId="reload-test" />);
    const input = screen.getByRole("textbox");
    expect(input).toHaveValue("Existing draft");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent(window, new Event("pagehide"));
    expect(localStorage.getItem("nous_draft_reload-test")).toBeNull();
  });

  it("only shows supported controls when composing a Chat request", () => {
    render(<Composer {...props} extendedConstraintsSupported={false} />);
    expect(screen.queryByTitle("Constraints")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Node target")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Mode" })).toHaveValue("chat");
    expect(screen.getByDisplayValue("Auto model")).not.toBeDisabled();
  });

  it("requests a grouped review only for an explicit writable Work", () => {
    const run = vi.fn().mockReturnValue(false), send = vi.fn().mockReturnValue(false);
    render(<Composer {...props} onRunWork={run} onSend={send} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Edit two files" } });
    fireEvent.click(screen.getByLabelText("Review files together"));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(send).toHaveBeenCalledWith("Edit two files", [], { agent_mode: "chat" });
    const button = screen.getByRole("button", { name: "Run as Work" });
    fireEvent.click(button);
    expect(run).toHaveBeenCalledWith("Edit two files", { agent_mode: "chat", group_file_edits: true });
    fireEvent.change(screen.getByLabelText("Mode"), { target: { value: "read_only" } });
    expect(screen.queryByLabelText("Review files together")).toBeNull();
    fireEvent.click(button);
    expect(run).toHaveBeenLastCalledWith("Edit two files", { agent_mode: "read_only" });
  });

  it("keeps explicit Work available and sends selected files in the supplied read-only mode", () => {
    const send = vi.fn(), run = vi.fn().mockResolvedValue(false);
    const view = render(<Composer {...props} onSend={send} onRunWork={run} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Review the project" } });
    fireEvent.click(screen.getByRole("button", { name: "Run as Work" }));
    expect(run).toHaveBeenCalledWith("Review the project", { agent_mode: "chat" });
    expect(send).not.toHaveBeenCalled();

    view.unmount();
    render(<Composer {...props} onSend={send} defaultMode="read_only" />);
    const selectedFileInput = screen.getByRole("textbox");
    fireEvent.change(selectedFileInput, { target: { value: "Read this file" } });
    fireEvent.keyDown(selectedFileInput, { key: "Enter" });
    expect(send).toHaveBeenCalledWith("Read this file", [], { agent_mode: "read_only" });
  });
  it("keeps the draft if a handler loses attachment support before Send", () => {
    const send = vi.fn();
    const view = render(<Composer {...props} onSend={send} attachmentsSupported />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Keep draft and selection" } });
    fireEvent.drop(input.closest("div")!, { dataTransfer: { files: [new File(["data"], "report.txt")] } });
    view.rerender(<Composer {...props} onSend={send} attachmentsSupported={false} />);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(send).not.toHaveBeenCalled(); expect(input).toHaveValue("Keep draft and selection");
    expect(screen.getByText("report.txt")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("File attachment delivery is unavailable");
  });
});
