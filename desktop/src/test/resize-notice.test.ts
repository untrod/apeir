import { it, expect, vi } from "vitest";
import { registerGlobalErrorHandlers } from "../components/ErrorBoundary";

it("leaves deferred resize delivery to the browser and preserves actual exceptions", () => {
  const fatal = vi.fn();
  const remove = registerGlobalErrorHandlers(fatal);
  const notice = "ResizeObserver loop completed with undelivered notifications.";
  try {
    window.onerror!(notice);
    window.onerror!("ResizeObserver loop limit exceeded");
    expect(fatal).not.toHaveBeenCalled();
    window.onerror!(notice, "app.js", 1, 1, new Error(notice));
    window.onerror!("other failure");
    expect(fatal).toHaveBeenCalledTimes(2);
  } finally { remove(); }
});
