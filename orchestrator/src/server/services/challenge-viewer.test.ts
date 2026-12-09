import { ChildProcess, spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  createChallengeViewerSession,
  ensureChallengeViewer,
  revokeChallengeViewerSessions,
} from "./challenge-viewer";

describe("challenge viewer tenant ownership", () => {
  it("issues a viewer token only while its private scope owns the desktop", () => {
    const first = createChallengeViewerSession("scope-a");
    expect(first?.token).toBeTruthy();
    expect(createChallengeViewerSession("scope-b")).toBeNull();

    revokeChallengeViewerSessions("scope-a");
    expect(createChallengeViewerSession("scope-b")?.token).toBeTruthy();
    revokeChallengeViewerSessions("scope-b");
  });
});

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));

it("disables IPv6 while preserving the configured IPv4 endpoint", async () => {
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "linux" });
  vi.stubEnv("JOBOPS_CHALLENGE_VIEWER", "enabled");
  vi.stubEnv("DISPLAY", ":99");
  vi.stubEnv("VNC_HOST", "localhost");
  vi.stubEnv("VNC_PORT", "5912");
  vi.mocked(spawn).mockImplementation(() => new ChildProcess());
  try {
    expect(await ensureChallengeViewer()).toEqual({ available: true });
    const call = vi.mocked(spawn).mock.calls.find(([cmd]) => cmd === "x11vnc");
    const args = call?.[1];
    expect(args).toContain("-noipv6");
    for (const [flag, value] of [
      ["-rfbportv6", "0"],
      ["-listen", "localhost"],
      ["-rfbport", "5912"],
    ]) {
      expect(args).toContain(flag);
      expect(args?.[args.indexOf(flag) + 1]).toBe(value);
    }
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
    vi.unstubAllEnvs();
  }
});
