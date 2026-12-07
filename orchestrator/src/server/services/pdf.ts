/**
 * Service for generating PDF resumes from the local Design Resume when available,
 * falling back to the configured Reactive Resume base resume otherwise.
 */

import { existsSync } from "node:fs";
import { access, mkdir, writeFile } from "node:fs/promises";
import { AppError, type AppErrorCode, notFound } from "@infra/errors";
import { logger } from "@infra/logger";
import { getJobOpsAppConfig } from "@server/config/app-mode";
import { getSetting } from "@server/repositories/settings";
import { getJobOpsPublicAvailability } from "@server/services/tracer-links";
import { safePdfFileName } from "@shared/filename-sanitizer";
import { settingsRegistry } from "@shared/settings-registry";
import type {
  DesignResumePdfResponse,
  PdfPaperSize,
  PdfRenderer,
} from "@shared/types";
import { getCurrentDesignResume } from "./design-resume";
import { resolveWritingOutputLanguageForResumeJson } from "./output-language";
import {
  getLegacyJobPdfPath,
  getTenantDesignResumePdfPath,
  getTenantJobPdfPath,
  getTenantPdfDir,
} from "./pdf-storage";
import {
  type LatexResumeStyleOverrides,
  renderResumePdf,
} from "./resume-renderer";
import {
  deleteResume as deleteRxResume,
  exportResumePdf as exportRxResumePdf,
  getResume as getRxResume,
  importResume as importRxResume,
  type PreparedRxResumePdfPayload,
  prepareTailoredResumeForPdf,
} from "./rxresume";
import { getConfiguredRxResumeBaseResumeId } from "./rxresume/baseResumeId";
import {
  mergeReactiveResumeV5Content,
  prepareReactiveResumeV5DocumentForExternalUse,
} from "./rxresume/document";
import { applyPdfPaperSizeToResumeData } from "./rxresume/paper-size";
import { parseV5ResumeData } from "./rxresume/schema/v5";
import { getWritingStyle } from "./writing-style";

export interface PdfResult {
  success: boolean;
  pdfPath?: string;
  error?: string;
  errorCode?: AppErrorCode;
}

export interface TailoredPdfContent {
  summary?: string | null;
  headline?: string | null;
  skills?: Array<{ name: string; keywords: string[] }> | null;
}

export interface GeneratePdfOptions {
  tracerLinksEnabled?: boolean;
  requestOrigin?: string | null;
  tracerCompanyName?: string | null;
}

async function ensureOutputDir(): Promise<void> {
  const outputDir = getTenantPdfDir();
  if (!existsSync(outputDir)) {
    await mkdir(outputDir, { recursive: true });
  }
}

async function resolvePdfRenderer(): Promise<PdfRenderer> {
  const storedValue = await getSetting("pdfRenderer");
  return (
    settingsRegistry.pdfRenderer.parse(storedValue ?? undefined) ??
    settingsRegistry.pdfRenderer.default()
  );
}

async function resolvePdfPaperSize(): Promise<PdfPaperSize> {
  const storedValue = await getSetting("pdfPaperSize");
  return (
    settingsRegistry.pdfPaperSize.parse(storedValue ?? undefined) ??
    settingsRegistry.pdfPaperSize.default()
  );
}

async function resolveTypstTheme() {
  const storedValue = await getSetting("typstTheme");
  return (
    settingsRegistry.typstTheme.parse(storedValue ?? undefined) ??
    settingsRegistry.typstTheme.default()
  );
}

async function resolveTypstStyleOverrides(): Promise<
  LatexResumeStyleOverrides | undefined
> {
  const [
    bodyFont,
    headingFont,
    primaryColor,
    textColor,
    backgroundColor,
    secondaryBackgroundColor,
  ] = await Promise.all([
    getSetting("typstBodyFont"),
    getSetting("typstHeadingFont"),
    getSetting("typstPrimaryColor"),
    getSetting("typstTextColor"),
    getSetting("typstBackgroundColor"),
    getSetting("typstSecondaryBackgroundColor"),
  ]);

  let hasValues = false;
  const typography: { bodyFontFamily?: string; headingFontFamily?: string } =
    {};
  const colors: {
    primaryHex?: string;
    textHex?: string;
    backgroundHex?: string;
    secondaryBackgroundHex?: string;
  } = {};

  const parsedBodyFont = settingsRegistry.typstBodyFont.parse(
    bodyFont ?? undefined,
  );
  if (parsedBodyFont) {
    typography.bodyFontFamily = parsedBodyFont;
    hasValues = true;
  }

  const parsedHeadingFont = settingsRegistry.typstHeadingFont.parse(
    headingFont ?? undefined,
  );
  if (parsedHeadingFont) {
    typography.headingFontFamily = parsedHeadingFont;
    hasValues = true;
  }

  const parsedPrimary = settingsRegistry.typstPrimaryColor.parse(
    primaryColor ?? undefined,
  );
  if (parsedPrimary) {
    colors.primaryHex = parsedPrimary;
    hasValues = true;
  }

  const parsedText = settingsRegistry.typstTextColor.parse(
    textColor ?? undefined,
  );
  if (parsedText) {
    colors.textHex = parsedText;
    hasValues = true;
  }

  const parsedBg = settingsRegistry.typstBackgroundColor.parse(
    backgroundColor ?? undefined,
  );
  if (parsedBg) {
    colors.backgroundHex = parsedBg;
    hasValues = true;
  }

  const parsedSecondaryBg =
    settingsRegistry.typstSecondaryBackgroundColor.parse(
      secondaryBackgroundColor ?? undefined,
    );
  if (parsedSecondaryBg) {
    colors.secondaryBackgroundHex = parsedSecondaryBg;
    hasValues = true;
  }

  if (!hasValues) return undefined;

  return {
    ...(Object.keys(typography).length > 0 ? { typography } : {}),
    ...(Object.keys(colors).length > 0 ? { colors } : {}),
  };
}

async function resolveLocalResumeLanguage(
  resumeJson: Record<string, unknown>,
  jobDescription?: string | null,
) {
  const writingStyle = await getWritingStyle();
  return resolveWritingOutputLanguageForResumeJson({
    style: writingStyle,
    resumeJson,
    jobDescription,
  }).language;
}

async function downloadRxResumePdf(
  url: string,
  outputPath: string,
): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Reactive Resume PDF download failed with HTTP ${response.status}.`,
    );
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  await writeFile(outputPath, bytes);
}

async function stripPictureWhenJobOpsIsNotHosted(args: {
  data: Record<string, unknown>;
  requestOrigin?: string | null;
}): Promise<Record<string, unknown>> {
  const picture =
    args.data.picture &&
    typeof args.data.picture === "object" &&
    !Array.isArray(args.data.picture)
      ? (args.data.picture as Record<string, unknown>)
      : null;
  if (!picture) return args.data;

  const pictureUrl = typeof picture.url === "string" ? picture.url.trim() : "";
  if (!/^\/api\/design-resume\/assets\/[^/]+\/content$/.test(pictureUrl)) {
    return args.data;
  }

  const availability = await getJobOpsPublicAvailability({
    requestOrigin: args.requestOrigin ?? null,
    force: false,
  });
  if (availability.isPubliclyAvailable) {
    return args.data;
  }

  return {
    ...args.data,
    picture: {
      ...picture,
      hidden: true,
      url: "",
    },
  };
}

async function renderRxResumePdf(args: {
  preparedResume: PreparedRxResumePdfPayload;
  outputPath: string;
  jobId: string;
  name?: string;
  requestOrigin?: string | null;
  paperSize: PdfPaperSize;
}): Promise<void> {
  const { preparedResume, outputPath, jobId } = args;
  let importedResumeId: string | null = null;
  const importData = applyPdfPaperSizeToResumeData(
    prepareReactiveResumeV5DocumentForExternalUse(
      await stripPictureWhenJobOpsIsNotHosted({
        data: preparedResume.data,
        requestOrigin: args.requestOrigin ?? null,
      }),
      {
        requestOrigin: args.requestOrigin ?? null,
      },
    ),
    args.paperSize,
  );

  try {
    importedResumeId = await importRxResume({
      name: args.name?.trim() || `JobOps Tailored Resume ${jobId}`,
      data: importData,
    });

    const exportResult = await exportRxResumePdf(importedResumeId);
    if (exportResult.kind === "pdf") {
      await writeFile(outputPath, exportResult.bytes);
    } else {
      await downloadRxResumePdf(exportResult.url, outputPath);
    }
  } finally {
    if (importedResumeId) {
      try {
        await deleteRxResume(importedResumeId);
      } catch (error) {
        logger.warn("Failed to clean up temporary Reactive Resume PDF export", {
          jobId,
          importedResumeId,
          error,
        });
      }
    }
  }
}

function classifyPdfGenerationError(error: unknown): AppErrorCode {
  if (error instanceof AppError) {
    return error.code;
  }

  if (
    error instanceof Error &&
    /Reactive Resume|RxResume/i.test(error.message)
  ) {
    return "UPSTREAM_ERROR";
  }

  if (error instanceof Error && error.name === "AbortError") {
    return "REQUEST_TIMEOUT";
  }

  return "INTERNAL_ERROR";
}

async function resolveDesignResumeForRenderer(args: {
  renderer: PdfRenderer;
  requestOrigin?: string | null;
}): Promise<{
  documentId: string;
  title: string;
  data: Record<string, unknown>;
  mode: "v5";
}> {
  const designResume = await getCurrentDesignResume();
  if (!designResume?.resumeJson) {
    throw notFound("Resume Studio has not been imported yet.");
  }

  const localDocument = parseV5ResumeData(
    designResume.resumeJson as Record<string, unknown>,
  ) as Record<string, unknown>;

  if (
    args.renderer !== "rxresume" ||
    !designResume.sourceResumeId ||
    designResume.sourceMode !== "v5"
  ) {
    return {
      documentId: designResume.id,
      title: designResume.title,
      data: localDocument,
      mode: "v5",
    };
  }

  try {
    const upstreamResume = await getRxResume(designResume.sourceResumeId);

    if (!upstreamResume.data || typeof upstreamResume.data !== "object") {
      throw new Error("Reactive Resume base resume is empty or invalid.");
    }

    const upstreamDocument = parseV5ResumeData(
      upstreamResume.data as Record<string, unknown>,
    ) as Record<string, unknown>;

    return {
      documentId: designResume.id,
      title: designResume.title,
      data: mergeReactiveResumeV5Content(upstreamDocument, localDocument, {
        requestOrigin: args.requestOrigin ?? null,
      }) as Record<string, unknown>,
      mode: "v5",
    };
  } catch (error) {
    logger.warn(
      "Failed to refresh Reactive Resume template metadata for Design Resume rendering",
      {
        documentId: designResume.id,
        sourceResumeId: designResume.sourceResumeId,
        sourceMode: designResume.sourceMode,
        error,
      },
    );

    return {
      documentId: designResume.id,
      title: designResume.title,
      data: localDocument,
      mode: "v5",
    };
  }
}

async function loadBaseResumeSource(args: {
  renderer: PdfRenderer;
  requestOrigin?: string | null;
}): Promise<{
  data: Record<string, unknown>;
  mode: "v5";
}> {
  const designResume = await getCurrentDesignResume();
  if (designResume?.resumeJson) {
    if (args.renderer === "rxresume") {
      const resolved = await resolveDesignResumeForRenderer({
        renderer: args.renderer,
        requestOrigin: args.requestOrigin ?? null,
      });
      return {
        data: resolved.data,
        mode: "v5",
      };
    }

    return {
      data: parseV5ResumeData(
        designResume.resumeJson as Record<string, unknown>,
      ) as Record<string, unknown>,
      mode: "v5",
    };
  }

  const { resumeId: baseResumeId } = await getConfiguredRxResumeBaseResumeId();
  if (!baseResumeId) {
    throw new Error(
      "No Resume Studio document found, and no Reactive Resume base resume is configured. Import a resume into Resume Studio or select a base resume in Settings.",
    );
  }

  const baseResume = await getRxResume(baseResumeId);
  if (!baseResume.data || typeof baseResume.data !== "object") {
    throw new Error("Reactive Resume base resume is empty or invalid.");
  }

  return {
    data: baseResume.data as Record<string, unknown>,
    mode: "v5",
  };
}

/**
 * Generate a tailored PDF resume for a job using the configured resume source.
 *
 * Flow:
 * 1. Prepare resume data with tailored content and project selection
 * 2. Normalize the tailored resume into the renderer document model
 * 3. Render a PDF with the active renderer
 */
export async function generatePdf(
  jobId: string,
  tailoredContent: TailoredPdfContent,
  jobDescription: string,
  _baseResumePath?: string, // Deprecated: now always uses Design Resume or the configured Reactive Resume base resume
  selectedProjectIds?: string | null,
  options?: GeneratePdfOptions,
): Promise<PdfResult> {
  let renderer: PdfRenderer | null = null;

  try {
    renderer = await resolvePdfRenderer();
    logger.info("Generating PDF resume", { jobId, renderer });

    // Ensure output directory exists
    await ensureOutputDir();

    const baseResume = await loadBaseResumeSource({
      renderer,
      requestOrigin: options?.requestOrigin ?? null,
    });

    let preparedResume: Awaited<
      ReturnType<typeof prepareTailoredResumeForPdf>
    > | null = null;
    try {
      preparedResume = await prepareTailoredResumeForPdf({
        resumeData: baseResume.data,
        tailoredContent,
        jobDescription,
        selectedProjectIds,
        jobId,
        tracerLinks: {
          enabled: Boolean(options?.tracerLinksEnabled),
          requestOrigin: options?.requestOrigin ?? null,
          companyName: options?.tracerCompanyName ?? null,
        },
      });
    } catch (err) {
      logger.warn("Resume tailoring step failed during PDF generation", {
        jobId,
        error: err,
      });
      throw err;
    }

    const outputPath = getTenantJobPdfPath(jobId);
    const paperSize = await resolvePdfPaperSize();
    if (renderer !== "rxresume") {
      const [language, typstTheme, typstStyleOverrides] = await Promise.all([
        resolveLocalResumeLanguage(preparedResume.data, jobDescription),
        renderer === "typst" ? resolveTypstTheme() : Promise.resolve(undefined),
        renderer === "typst"
          ? resolveTypstStyleOverrides()
          : Promise.resolve(undefined),
      ]);
      await renderResumePdf({
        resumeJson: preparedResume.data,
        outputPath,
        jobId,
        language,
        renderer,
        typstTheme,
        typstStyleOverrides,
        paperSize,
      });
    } else {
      await renderRxResumePdf({
        preparedResume,
        outputPath,
        jobId,
        requestOrigin: options?.requestOrigin ?? null,
        paperSize,
      });
    }

    logger.info("PDF generated successfully", { jobId, outputPath, renderer });
    return { success: true, pdfPath: outputPath };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    logger.error("PDF generation failed", { jobId, renderer, error });
    return {
      success: false,
      error: message,
      errorCode: classifyPdfGenerationError(error),
    };
  }
}

export async function generateDesignResumePdf(options?: {
  requestOrigin?: string | null;
}): Promise<DesignResumePdfResponse> {
  if (getJobOpsAppConfig().appMode !== "hosted") {
    return generateDesignResumePdfImpl(options);
  }
  const { withHostedUsageReservation } = await import("./hosted-usage");
  return withHostedUsageReservation({ action: "pdf_export" }, async () => ({
    result: await generateDesignResumePdfImpl(options),
    usedUnits: 1,
  }));
}

async function generateDesignResumePdfImpl(options?: {
  requestOrigin?: string | null;
}): Promise<DesignResumePdfResponse> {
  const renderer = await resolvePdfRenderer();
  const designResume = await resolveDesignResumeForRenderer({
    renderer,
    requestOrigin: options?.requestOrigin ?? null,
  });
  const generatedAt = new Date().toISOString();
  const outputPath = getTenantDesignResumePdfPath();
  const preparedResume: PreparedRxResumePdfPayload = {
    mode: "v5",
    data: structuredClone(designResume.data) as Record<string, unknown>,
    projectCatalog: [],
    selectedProjectIds: [],
  };

  await ensureOutputDir();
  const [language, paperSize] = await Promise.all([
    resolveLocalResumeLanguage(designResume.data),
    resolvePdfPaperSize(),
  ]);

  logger.info("Generating Design Resume PDF", {
    renderer,
    documentId: designResume.documentId,
  });

  if (renderer !== "rxresume") {
    const [typstTheme, typstStyleOverrides] = await Promise.all([
      renderer === "typst" ? resolveTypstTheme() : Promise.resolve(undefined),
      renderer === "typst"
        ? resolveTypstStyleOverrides()
        : Promise.resolve(undefined),
    ]);
    await renderResumePdf({
      resumeJson: designResume.data,
      outputPath,
      jobId: "design-resume",
      language,
      renderer,
      typstTheme,
      typstStyleOverrides,
      paperSize,
    });
  } else {
    await renderRxResumePdf({
      preparedResume,
      outputPath,
      jobId: "design-resume",
      name: designResume.title,
      requestOrigin: options?.requestOrigin ?? null,
      paperSize,
    });
  }

  return {
    fileName: safePdfFileName(designResume.title, {
      fallbackBase: "Design_Resume",
      language,
    }),
    pdfUrl: `/api/design-resume/pdf?v=${encodeURIComponent(generatedAt)}`,
    generatedAt,
  };
}

/**
 * Check if a PDF exists for a job.
 */
export async function pdfExists(jobId: string): Promise<boolean> {
  const pdfPath = getTenantJobPdfPath(jobId);
  try {
    await access(pdfPath);
    return true;
  } catch {
    try {
      await access(getLegacyJobPdfPath(jobId));
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Get the path to a job's PDF.
 */
export function getPdfPath(jobId: string): string {
  const pdfPath = getTenantJobPdfPath(jobId);
  if (existsSync(pdfPath)) return pdfPath;
  return getLegacyJobPdfPath(jobId);
}
