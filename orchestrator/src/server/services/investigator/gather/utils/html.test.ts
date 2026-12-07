import { describe, expect, it } from "vitest";
import { fetchPageText } from "./html";

describe("fetchPageText", () => {
  it("refuses private and loopback destinations instead of fetching them", async () => {
    await expect(fetchPageText("http://127.0.0.1:1/")).resolves.toBeNull();
    await expect(
      fetchPageText("http://169.254.169.254/latest/meta-data/"),
    ).resolves.toBeNull();
  });
});
