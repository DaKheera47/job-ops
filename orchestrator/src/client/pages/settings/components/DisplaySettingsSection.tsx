import { SettingsSectionFrame } from "@client/pages/settings/components/SettingsSectionFrame";
import type { DisplayValues } from "@client/pages/settings/types";
import type { UpdateSettingsInput } from "@shared/settings-schema.js";
import type React from "react";
import { Controller, useFormContext } from "react-hook-form";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";

type DisplaySettingsSectionProps = {
  values: DisplayValues;
  isLoading: boolean;
  isSaving: boolean;
  layoutMode?: "accordion" | "panel";
};

export const DisplaySettingsSection: React.FC<DisplaySettingsSectionProps> = ({
  values,
  isLoading,
  isSaving,
  layoutMode,
}) => {
  const {
    showSponsorInfo,
    renderMarkdownInJobDescriptions,
    autoTailorOnManualImport,
    autoTailorOnMoveToReady,
  } = values;
  const { control } = useFormContext<UpdateSettingsInput>();

  return (
    <SettingsSectionFrame
      mode={layoutMode}
      title="Display Settings"
      value="display"
    >
      <div className="space-y-4">
        <div className="flex items-start space-x-3">
          <Controller
            name="showSponsorInfo"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="showSponsorInfo"
                checked={field.value ?? showSponsorInfo.default}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked === "indeterminate" ? null : checked === true,
                  );
                }}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="showSponsorInfo"
              className="text-sm font-medium leading-none cursor-pointer"
            >
              Show visa sponsor information
            </label>
            <p className="text-xs text-muted-foreground">
              Display a badge next to the employer name showing the match
              percentage with the UK visa sponsor list. This helps identify
              employers that are licensed to sponsor work visas.
            </p>
          </div>
        </div>

        <Separator />

        <div className="flex items-start space-x-3">
          <Controller
            name="renderMarkdownInJobDescriptions"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="renderMarkdownInJobDescriptions"
                checked={field.value ?? renderMarkdownInJobDescriptions.default}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked === "indeterminate" ? null : checked === true,
                  );
                }}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="renderMarkdownInJobDescriptions"
              className="text-sm font-medium leading-none cursor-pointer"
            >
              Render Markdown in job descriptions
            </label>
            <p className="text-xs text-muted-foreground">
              Show headings, bold text, lists, and code blocks as formatted
              content when you expand a full job description. Turn this off if
              you prefer the raw source text.
            </p>
          </div>
        </div>

        <Separator />

        <div className="flex items-start space-x-3">
          <Controller
            name="autoTailorOnManualImport"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="autoTailorOnManualImport"
                checked={field.value ?? autoTailorOnManualImport.default}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked === "indeterminate" ? null : checked === true,
                  );
                }}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="autoTailorOnManualImport"
              className="text-sm font-medium leading-none cursor-pointer"
            >
              Auto-tailor manually imported jobs
            </label>
            <p className="text-xs text-muted-foreground">
              When enabled, jobs added via Manual Import are immediately scored
              and have a tailored resume PDF generated. Turn off to save LLM
              tokens and tailor later from the job detail view. You can override
              this per import in the review step.
            </p>
          </div>
        </div>

        <Separator />

        <div className="flex items-start space-x-3">
          <Controller
            name="autoTailorOnMoveToReady"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="autoTailorOnMoveToReady"
                checked={field.value ?? autoTailorOnMoveToReady.default}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked === "indeterminate" ? null : checked === true,
                  );
                }}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="autoTailorOnMoveToReady"
              className="text-sm font-medium leading-none cursor-pointer"
            >
              Generate a tailored resume when moving jobs to Ready
            </label>
            <p className="text-xs text-muted-foreground">
              When enabled, moving a discovered job to Ready uses AI to tailor
              its summary and selected projects, then generates a resume PDF.
              Turn this off to skip those automatic AI and PDF steps and use
              your own resume instead. You can still tailor or generate a PDF
              manually from the job.
            </p>
          </div>
        </div>

        <Separator />

        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <div className="text-xs text-muted-foreground">
              Sponsor info effective
            </div>
            <div className="break-words font-mono text-xs">
              {showSponsorInfo.effective ? "Enabled" : "Disabled"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              Sponsor info default
            </div>
            <div className="break-words font-mono text-xs font-semibold">
              {showSponsorInfo.default ? "Enabled" : "Disabled"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              Markdown rendering effective
            </div>
            <div className="break-words font-mono text-xs">
              {renderMarkdownInJobDescriptions.effective
                ? "Enabled"
                : "Disabled"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              Markdown rendering default
            </div>
            <div className="break-words font-mono text-xs font-semibold">
              {renderMarkdownInJobDescriptions.default ? "Enabled" : "Disabled"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              Auto-tailor on import effective
            </div>
            <div className="break-words font-mono text-xs">
              {autoTailorOnManualImport.effective ? "Enabled" : "Disabled"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              Auto-tailor on import default
            </div>
            <div className="break-words font-mono text-xs font-semibold">
              {autoTailorOnManualImport.default ? "Enabled" : "Disabled"}
            </div>
          </div>
        </div>
      </div>
    </SettingsSectionFrame>
  );
};
