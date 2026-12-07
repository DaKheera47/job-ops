import { createJob } from "@shared/testing/factories";
import { describe, expect, it } from "vitest";
import type { PdfFingerprintContext } from "./pdf-fingerprint";
import { createJobPdfFingerprint, getJobPdfFreshness } from "./pdf-fingerprint";

const context: PdfFingerprintContext = {
  version: "v1",
  designResumeDocumentId: "design-resume-1",
  designResumeRevision: 2,
  designResumeUpdatedAt: "2026-05-01T10:00:00.000Z",
  pdfRenderer: "latex",
  typstTheme: "classic",
  typstBodyFont: null,
  typstHeadingFont: null,
  typstPrimaryColor: null,
  typstTextColor: null,
  typstBackgroundColor: null,
  typstSecondaryBackgroundColor: null,
  pdfPaperSize: "auto",
  rxresumeBaseResumeId: "rxresume-base-1",
  resumeProjects: {
    maxProjects: 3,
    lockedProjectIds: ["must"],
    aiSelectableProjectIds: ["selectable"],
  },
};

describe("PDF freshness", () => {
  it("maps missing PDFs to missing", () => {
    expect(getJobPdfFreshness(createJob(), context)).toBe("missing");
  });

  it("maps uploaded PDFs to uploaded", () => {
    expect(
      getJobPdfFreshness(
        createJob({
          pdfPath: "data/pdfs/uploaded.pdf",
          pdfSource: "uploaded",
        }),
        context,
      ),
    ).toBe("uploaded");
  });

  it("maps active PDF generation to regenerating", () => {
    expect(
      getJobPdfFreshness(
        createJob({
          pdfPath: "data/pdfs/generated.pdf",
          pdfSource: "generated",
          pdfRegenerating: true,
        }),
        context,
      ),
    ).toBe("regenerating");
  });

  it("maps generated PDFs with matching fingerprints to current", () => {
    const job = createJob({
      pdfPath: "data/pdfs/generated.pdf",
      pdfSource: "generated",
      tailoredSummary: "Summary",
    });
    const pdfFingerprint = createJobPdfFingerprint(job, context);

    expect(getJobPdfFreshness({ ...job, pdfFingerprint }, context)).toBe(
      "current",
    );
  });

  it("maps generated PDFs with mismatched fingerprints to stale", () => {
    expect(
      getJobPdfFreshness(
        createJob({
          pdfPath: "data/pdfs/generated.pdf",
          pdfSource: "generated",
          pdfFingerprint: "old-fingerprint",
        }),
        context,
      ),
    ).toBe("stale");
  });

  it("ignores Typst theme changes for non-Typst renderers", () => {
    const job = createJob({
      pdfPath: "data/pdfs/generated.pdf",
      pdfSource: "generated",
      tailoredSummary: "Summary",
    });

    expect(createJobPdfFingerprint(job, context)).toBe(
      createJobPdfFingerprint(job, {
        ...context,
        typstTheme: "compact",
      }),
    );
  });

  it("includes Typst theme changes for Typst renderers", () => {
    const job = createJob({
      pdfPath: "data/pdfs/generated.pdf",
      pdfSource: "generated",
      tailoredSummary: "Summary",
    });

    expect(
      createJobPdfFingerprint(job, {
        ...context,
        pdfRenderer: "typst",
        typstTheme: "classic",
      }),
    ).not.toBe(
      createJobPdfFingerprint(job, {
        ...context,
        pdfRenderer: "typst",
        typstTheme: "compact",
      }),
    );
  });

  it("keeps existing fingerprints valid while the paper size is left to the renderer", () => {
    const job = createJob({
      id: "job-1",
      tailoredSummary: "Summary",
      jobDescription: "Build things",
      employer: "Acme",
    });

    expect(
      createJobPdfFingerprint(job, { ...context, pdfPaperSize: "auto" }),
    ).toBe("81b507dbebf69af4959b8bde9bb93465e790076876bb6dcdbea1de596e3276c5");
  });

  it("includes paper size changes for every renderer", () => {
    const job = createJob({ tailoredSummary: "Summary" });

    for (const pdfRenderer of ["rxresume", "latex", "typst"] as const) {
      const fingerprints = (["auto", "a4", "letter"] as const).map(
        (pdfPaperSize) =>
          createJobPdfFingerprint(job, {
            ...context,
            pdfRenderer,
            pdfPaperSize,
          }),
      );

      expect(new Set(fingerprints).size, pdfRenderer).toBe(3);
    }
  });

  it("includes resume project policy changes", () => {
    const job = createJob({ tailoredSummary: "Summary" });

    expect(createJobPdfFingerprint(job, context)).not.toBe(
      createJobPdfFingerprint(job, {
        ...context,
        resumeProjects: { ...context.resumeProjects, maxProjects: 4 },
      }),
    );
  });

  it("treats legacy PDFs without a source as generated for freshness", () => {
    expect(
      getJobPdfFreshness(
        createJob({
          pdfPath: "data/pdfs/legacy-generated.pdf",
          pdfSource: null,
          pdfFingerprint: "old-fingerprint",
        }),
        context,
      ),
    ).toBe("stale");
  });
});
