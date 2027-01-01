import type { DesignResumeDocument, DesignResumeJson } from "@shared/types";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DesignResumeRail } from "./DesignResumeRail";

vi.mock("@client/hooks/useSettings", () => ({ useSettings: () => ({}) }));
vi.mock("@client/hooks/queries/useSettingsMutation", () => ({
  useUpdateSettingsMutation: () => ({}),
}));

it("toggles compact layout independently and only for short sections", () => {
  let resumeJson = {
    metadata: { compactSections: ["languages"] },
    sections: {},
  } as DesignResumeJson;
  const rail = (section: string) => (
    <DesignResumeRail
      draft={{ resumeJson } as DesignResumeDocument}
      activeSectionId={section}
      onUpdateResumeJson={(update) => {
        resumeJson = update(resumeJson);
      }}
      onOpenDialog={vi.fn()}
      onUploadPicture={vi.fn()}
      onDeletePicture={vi.fn()}
      pictureUploading={false}
      pictureEnabled={false}
    />
  );
  const { rerender } = render(rail("interests"));
  fireEvent.click(
    screen.getByRole("switch", { name: "Compact layout for Interests" }),
  );
  expect(resumeJson.metadata.compactSections).toEqual([
    "languages",
    "interests",
  ]);
  rerender(rail("languages"));
  fireEvent.click(
    screen.getByRole("switch", { name: "Compact layout for Languages" }),
  );
  expect(resumeJson.metadata.compactSections).toEqual(["interests"]);
  rerender(rail("experience"));
  expect(screen.queryByRole("switch")).toBeNull();
});
