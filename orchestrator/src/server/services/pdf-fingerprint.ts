import { createHash } from "node:crypto";
import * as settingsRepo from "@server/repositories/settings";
import { settingsRegistry } from "@shared/settings-registry";
import type {
  Job,
  JobPdfFreshness,
  PdfPaperSize,
  PdfRenderer,
  ResumeProjectsSettings,
  TypstTheme,
} from "@shared/types";
import { getCurrentDesignResumeOrNullOnLegacy } from "./design-resume";
import { getConfiguredRxResumeBaseResumeId } from "./rxresume/baseResumeId";

const PDF_FINGERPRINT_VERSION = "v1";
type JobPdfFingerprintInput = Pick<
  Job,
  | "tailoredSummary"
  | "tailoredHeadline"
  | "tailoredSkills"
  | "selectedProjectIds"
  | "jobDescription"
  | "tracerLinksEnabled"
  | "employer"
>;

type JobPdfFreshnessInput = JobPdfFingerprintInput &
  Pick<Job, "pdfPath" | "pdfSource" | "pdfRegenerating" | "pdfFingerprint">;

export interface PdfFingerprintContext {
  version: typeof PDF_FINGERPRINT_VERSION;
  designResumeDocumentId: string | null;
  designResumeRevision: number | null;
  designResumeUpdatedAt: string | null;
  pdfRenderer: PdfRenderer;
  typstTheme: TypstTheme;
  typstBodyFont: string | null;
  typstHeadingFont: string | null;
  typstPrimaryColor: string | null;
  typstTextColor: string | null;
  typstBackgroundColor: string | null;
  typstSecondaryBackgroundColor: string | null;
  pdfPaperSize: PdfPaperSize;
  rxresumeBaseResumeId: string | null;
  resumeProjects: ResumeProjectsSettings;
}

export async function resolvePdfFingerprintContext(): Promise<PdfFingerprintContext> {
  const [
    designResume,
    rawRenderer,
    rawTypstTheme,
    rawPaperSize,
    rawResumeProjects,
    configuredBaseResume,
    rawBodyFont,
    rawHeadingFont,
    rawPrimaryColor,
    rawTextColor,
    rawBackgroundColor,
    rawSecondaryBackgroundColor,
  ] = await Promise.all([
    getCurrentDesignResumeOrNullOnLegacy(),
    settingsRepo.getSetting("pdfRenderer"),
    settingsRepo.getSetting("typstTheme"),
    settingsRepo.getSetting("pdfPaperSize"),
    settingsRepo.getSetting("resumeProjects"),
    getConfiguredRxResumeBaseResumeId(),
    settingsRepo.getSetting("typstBodyFont"),
    settingsRepo.getSetting("typstHeadingFont"),
    settingsRepo.getSetting("typstPrimaryColor"),
    settingsRepo.getSetting("typstTextColor"),
    settingsRepo.getSetting("typstBackgroundColor"),
    settingsRepo.getSetting("typstSecondaryBackgroundColor"),
  ]);

  const parsedRenderer = settingsRegistry.pdfRenderer.parse(
    rawRenderer ?? undefined,
  );
  const parsedTypstTheme = settingsRegistry.typstTheme.parse(
    rawTypstTheme ?? undefined,
  );

  return {
    version: PDF_FINGERPRINT_VERSION,
    designResumeDocumentId: designResume?.id ?? null,
    designResumeRevision: designResume?.revision ?? null,
    designResumeUpdatedAt: designResume?.updatedAt ?? null,
    pdfRenderer: parsedRenderer ?? settingsRegistry.pdfRenderer.default(),
    typstTheme: parsedTypstTheme ?? settingsRegistry.typstTheme.default(),
    typstBodyFont:
      settingsRegistry.typstBodyFont.parse(rawBodyFont ?? undefined) ?? null,
    typstHeadingFont:
      settingsRegistry.typstHeadingFont.parse(rawHeadingFont ?? undefined) ??
      null,
    typstPrimaryColor:
      settingsRegistry.typstPrimaryColor.parse(rawPrimaryColor ?? undefined) ??
      null,
    typstTextColor:
      settingsRegistry.typstTextColor.parse(rawTextColor ?? undefined) ?? null,
    typstBackgroundColor:
      settingsRegistry.typstBackgroundColor.parse(
        rawBackgroundColor ?? undefined,
      ) ?? null,
    typstSecondaryBackgroundColor:
      settingsRegistry.typstSecondaryBackgroundColor.parse(
        rawSecondaryBackgroundColor ?? undefined,
      ) ?? null,
    pdfPaperSize:
      settingsRegistry.pdfPaperSize.parse(rawPaperSize ?? undefined) ??
      settingsRegistry.pdfPaperSize.default(),
    rxresumeBaseResumeId: configuredBaseResume.resumeId ?? null,
    resumeProjects:
      settingsRegistry.resumeProjects.parse(rawResumeProjects ?? undefined) ??
      settingsRegistry.resumeProjects.default(),
  };
}

export function createJobPdfFingerprint(
  job: JobPdfFingerprintInput,
  context: PdfFingerprintContext,
): string {
  const payload = {
    version: context.version,
    renderer: context.pdfRenderer,
    ...(context.pdfRenderer === "typst"
      ? {
          typstTheme: context.typstTheme,
          typstBodyFont: context.typstBodyFont,
          typstHeadingFont: context.typstHeadingFont,
          typstPrimaryColor: context.typstPrimaryColor,
          typstTextColor: context.typstTextColor,
          typstBackgroundColor: context.typstBackgroundColor,
          typstSecondaryBackgroundColor: context.typstSecondaryBackgroundColor,
        }
      : {}),
    // Omitted while unset so fingerprints stored before this field existed stay valid.
    ...(context.pdfPaperSize !== "auto"
      ? { paperSize: context.pdfPaperSize }
      : {}),
    rxresumeBaseResumeId: context.rxresumeBaseResumeId,
    resumeProjects: context.resumeProjects,
    designResumeDocumentId: context.designResumeDocumentId,
    designResumeRevision: context.designResumeRevision,
    designResumeUpdatedAt: context.designResumeUpdatedAt,
    job: {
      tailoredSummary: job.tailoredSummary ?? null,
      tailoredHeadline: job.tailoredHeadline ?? null,
      tailoredSkills: job.tailoredSkills ?? null,
      selectedProjectIds: job.selectedProjectIds ?? null,
      jobDescription: job.jobDescription ?? null,
      tracerLinksEnabled: Boolean(job.tracerLinksEnabled),
      employer: job.employer ?? null,
    },
  };

  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function getJobPdfFreshness(
  job: JobPdfFreshnessInput,
  context: PdfFingerprintContext,
): JobPdfFreshness {
  if (job.pdfRegenerating) return "regenerating";
  if (!job.pdfPath) return "missing";
  if (job.pdfSource === "uploaded") return "uploaded";

  const nextFingerprint = createJobPdfFingerprint(job, context);
  return job.pdfFingerprint === nextFingerprint ? "current" : "stale";
}

export function applyJobPdfFreshness<T extends JobPdfFreshnessInput>(
  job: T,
  context: PdfFingerprintContext,
): T & { pdfFreshness: JobPdfFreshness } {
  return {
    ...job,
    pdfFreshness: getJobPdfFreshness(job, context),
  };
}

export function applyJobsPdfFreshness<T extends JobPdfFreshnessInput>(
  jobs: T[],
  context: PdfFingerprintContext,
): Array<T & { pdfFreshness: JobPdfFreshness }> {
  return jobs.map((job) => applyJobPdfFreshness(job, context));
}
