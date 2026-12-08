import { describe, expect, it, vi } from "vitest";
import {
  extractCityFromOgTitle,
  extractJobPosting,
  matchesRequestedCityAny,
  matchesTermInSlug,
  parseCandidate,
  pickJobsSitemapUrls,
  postingToJob,
  runJobsua,
} from "../src/run";

function jsonResponse(body: string): Response {
  return { ok: true, status: 200, text: async () => body } as Response;
}

function errorResponse(status: number): Response {
  return {
    ok: false,
    status,
    text: async () => "",
  } as Response;
}

function sitemapXml(locs: string[]): string {
  const body = locs.map((loc) => `<url><loc>${loc}</loc></url>`).join("");
  return `<?xml version="1.0" encoding="utf-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</urlset>`;
}

function sitemapIndexXml(urls: string[]): string {
  const body = urls
    .map(
      (url) =>
        `<sitemap><loc>${url}</loc><lastmod>2026-12-06</lastmod></sitemap>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</sitemapindex>`;
}

function jobPostingHtml(args: {
  title: string;
  employer: string;
  city: string;
  description?: string;
  salary?: number;
  employmentType?: string;
  datePosted?: string;
  validThrough?: string;
}): string {
  const salary =
    args.salary === undefined
      ? ""
      : `"baseSalary": {"@type": "MonetaryAmount", "currency": "UAH", "value": {"@type": "QuantitativeValue", "value": "${args.salary}", "unitText": "MONTH"}},`;
  const employmentType = args.employmentType
    ? `"employmentType": "${args.employmentType}",`
    : "";
  const datePosted = args.datePosted
    ? `"datePosted": "${args.datePosted}",`
    : "";
  const validThrough = args.validThrough
    ? `"validThrough": "${args.validThrough}",`
    : "";
  const description = args.description ?? "<p>Great role.</p>";

  const ld = `{
    "@context": "https://schema.org",
    "@type": "JobPosting",
    "title": "${args.title}",
    ${employmentType}${datePosted}${validThrough}${salary}
    "hiringOrganization": "${args.employer}",
    "jobLocation": {"@type": "Place", "address": {"@type": "PostalAddress", "addressCountry": "UA"}},
    "description": ${JSON.stringify(description)}
  }`;

  return `<html><head>
    <meta property="og:title" content="${args.title} в  ${args.city}, вакансія від компанії ${args.employer} | Jobs.ua" />
    <script type="application/ld+json">${ld}</script>
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Jobs.ua"}</script>
  </head><body></body></html>`;
}

describe("parseCandidate", () => {
  it("extracts slug text and numeric id from a job URL", () => {
    const candidate = parseCandidate(
      "https://jobs.ua/job-recruitment-officer-3857248",
    );
    expect(candidate).not.toBeNull();
    expect(candidate?.sourceJobId).toBe("3857248");
    expect(candidate?.slugText).toBe("recruitment officer");
    expect(candidate?.jobUrl).toBe(
      "https://jobs.ua/job-recruitment-officer-3857248",
    );
  });

  it("returns null for URLs that are not job postings", () => {
    expect(parseCandidate("https://jobs.ua/vacancy/it_web_specialists")).toBe(
      null,
    );
    expect(parseCandidate("https://jobs.ua/job-no-id")).toBeNull();
  });
});

describe("pickJobsSitemapUrls", () => {
  it("prefers the Ukrainian jobs sitemap over the Russian mirror", () => {
    const urls = pickJobsSitemapUrls([
      "https://jobs.ua/sitemap/0001_main.xml",
      "https://jobs.ua/sitemap/0033_jobs.xml",
      "https://jobs.ua/sitemap/0033_jobs_rus.xml",
    ]);
    expect(urls).toEqual(["https://jobs.ua/sitemap/0033_jobs.xml"]);
  });

  it("falls back to any jobs sitemap when only a mirror exists", () => {
    const urls = pickJobsSitemapUrls([
      "https://jobs.ua/sitemap/0033_jobs_rus.xml",
    ]);
    expect(urls).toEqual(["https://jobs.ua/sitemap/0033_jobs_rus.xml"]);
  });

  it("returns empty when no jobs sitemap is listed", () => {
    expect(
      pickJobsSitemapUrls(["https://jobs.ua/sitemap/0001_main.xml"]),
    ).toEqual([]);
  });
});

describe("extractCityFromOgTitle", () => {
  it("reads the locative-case city between 'в' and the comma", () => {
    expect(
      extractCityFromOgTitle(
        "Recruitment Officer в  Одесі, вакансія від компанії V.Ships Offshore Ukraine | Jobs.ua",
      ),
    ).toBe("Одесі");
  });

  it("returns empty when the 'в' marker is absent", () => {
    expect(extractCityFromOgTitle("Some title with no city")).toBe("");
    expect(extractCityFromOgTitle(undefined)).toBe("");
  });
});

describe("matchesRequestedCityAny", () => {
  it("passes when no cities are requested", () => {
    expect(matchesRequestedCityAny("Київ", [])).toBe(true);
  });

  it("matches a Latin request against a Cyrillic locative city", () => {
    expect(matchesRequestedCityAny("Одесі", ["Odesa"])).toBe(true);
    expect(matchesRequestedCityAny("Львові", ["Lviv"])).toBe(true);
  });

  it("matches a Cyrillic nominative request against a locative city", () => {
    expect(matchesRequestedCityAny("Одесі", ["Одеса"])).toBe(true);
  });

  it("does not match an unrelated city", () => {
    expect(matchesRequestedCityAny("Одесі", ["Kyiv"])).toBe(false);
  });

  it("passes a remote job regardless of the requested city", () => {
    // Under "selected cities plus remote worldwide", a remote posting in any
    // city must survive the city filter — matching lobbyx semantics.
    expect(matchesRequestedCityAny("Київ", ["Lutsk"], true)).toBe(true);
    expect(matchesRequestedCityAny("", ["Lutsk"], true)).toBe(true);
  });
});

describe("matchesTermInSlug", () => {
  it("matches when ANY of several terms is present (not all)", () => {
    // A single job slug can only ever describe one role, so requiring every
    // term of a multi-term profile matched nothing — the every→some regression.
    expect(
      matchesTermInSlug("outbound sales manager", [
        "business development manager",
        "sales manager",
        "project manager",
      ]),
    ).toBe(true);
  });

  it("returns false when no term is present", () => {
    expect(
      matchesTermInSlug("kuhar v rodinu", ["sales manager", "project manager"]),
    ).toBe(false);
  });

  it("passes when no terms are requested", () => {
    expect(matchesTermInSlug("anything", [])).toBe(true);
  });
});

describe("extractJobPosting", () => {
  it("returns the JobPosting block and ignores the Organization block", () => {
    const html = jobPostingHtml({
      title: "Backend Engineer",
      employer: "Acme",
      city: "Київ",
    });
    const posting = extractJobPosting(html);
    expect(posting).not.toBeNull();
    expect(posting?.["@type"]).toBe("JobPosting");
    expect(posting?.title).toBe("Backend Engineer");
  });

  it("returns null when no JobPosting is present", () => {
    expect(
      extractJobPosting(
        `<script type="application/ld+json">{"@type":"Organization"}</script>`,
      ),
    ).toBeNull();
  });

  it("survives malformed JSON-LD", () => {
    expect(
      extractJobPosting(`<script type="application/ld+json">{broken</script>`),
    ).toBeNull();
  });
});

describe("postingToJob", () => {
  const candidate = {
    jobUrl: "https://jobs.ua/job-backend-engineer-123",
    sourceJobId: "123",
    slugText: "backend engineer",
  };

  it("maps JobPosting fields onto CreateJobInput", () => {
    const posting = {
      "@type": "JobPosting",
      title: "Backend Engineer",
      hiringOrganization: "Acme Labs",
      employmentType: "FULL_TIME",
      datePosted: "2026-11-06 10:47:05",
      validThrough: "2026-12-06 11:59:55",
      baseSalary: {
        "@type": "MonetaryAmount",
        currency: "UAH",
        value: { "@type": "QuantitativeValue", value: "27000" },
      },
      description: "<p>We are hiring.</p>",
    };

    const job = postingToJob({
      candidate,
      posting,
      ogTitle:
        "Backend Engineer в  Києві, вакансія від компанії Acme Labs | Jobs.ua",
    });

    expect(job).not.toBeNull();
    expect(job).toEqual(
      expect.objectContaining({
        source: "jobsua",
        sourceJobId: "123",
        title: "Backend Engineer",
        employer: "Acme Labs",
        jobUrl: "https://jobs.ua/job-backend-engineer-123",
        location: "Києві",
        jobType: "full-time",
        salary: "27000 UAH",
        salaryMinAmount: 27000,
        salaryCurrency: "UAH",
        salaryInterval: "monthly",
        isRemote: false,
      }),
    );
    expect(job?.datePosted).toBe("2026-11-06T10:47:05");
    expect(job?.deadline).toBe("2026-12-06T11:59:55");
    expect(job?.locationEvidence).toEqual(
      expect.objectContaining({ country: "ukraine", source: "jobsua" }),
    );
  });

  it("marks a remote title as remote with a Remote (Ukraine) location", () => {
    const posting = {
      "@type": "JobPosting",
      title: "Sales Manager (Remote)",
      hiringOrganization: "Laba Group",
    };
    const job = postingToJob({ candidate, posting, ogTitle: undefined });
    expect(job?.isRemote).toBe(true);
    expect(job?.location).toBe("Remote (Ukraine)");
  });

  it("returns null when title or employer is missing", () => {
    expect(
      postingToJob({
        candidate,
        posting: { "@type": "JobPosting", title: "No employer" },
        ogTitle: undefined,
      }),
    ).toBeNull();
  });

  it("ignores a zero salary", () => {
    const posting = {
      "@type": "JobPosting",
      title: "Operator",
      hiringOrganization: "Company",
      baseSalary: {
        "@type": "MonetaryAmount",
        currency: "UAH",
        value: { "@type": "QuantitativeValue", value: "0" },
      },
    };
    const job = postingToJob({ candidate, posting, ogTitle: undefined });
    expect(job?.salary).toBeUndefined();
    expect(job?.salaryMinAmount).toBeUndefined();
  });
});

describe("runJobsua", () => {
  it("returns empty for a non-Ukraine country", async () => {
    const result = await runJobsua({
      selectedCountry: "united kingdom",
      fetchImpl: vi.fn(),
    });
    expect(result).toEqual({ success: true, jobs: [] });
  });

  it("crawls the sitemap and returns enriched jobs", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/sitemap.xml")) {
        return jsonResponse(
          sitemapIndexXml([
            "https://jobs.ua/sitemap/0033_jobs.xml",
            "https://jobs.ua/sitemap/0033_jobs_rus.xml",
          ]),
        );
      }
      if (url.endsWith("/sitemap/0033_jobs.xml")) {
        return jsonResponse(
          sitemapXml([
            "https://jobs.ua/job-backend-engineer-100",
            "https://jobs.ua/job-kuhar-200",
          ]),
        );
      }
      if (url.includes("backend-engineer-100")) {
        return jsonResponse(
          jobPostingHtml({
            title: "Backend Engineer",
            employer: "Acme",
            city: "Київ",
            salary: 60000,
            employmentType: "FULL_TIME",
          }),
        );
      }
      if (url.includes("kuhar-200")) {
        return jsonResponse(
          jobPostingHtml({
            title: "Кухар",
            employer: "Restaurant",
            city: "Львів",
          }),
        );
      }
      return errorResponse(404);
    });

    const result = await runJobsua({
      selectedCountry: "Ukraine",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(2);
    expect(result.jobs[0]?.title).toBe("Backend Engineer");
    expect(result.jobs[0]?.salary).toBe("60000 UAH");
  });

  it("filters candidates by search term using the slug", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/sitemap.xml")) {
        return jsonResponse(
          sitemapIndexXml(["https://jobs.ua/sitemap/0033_jobs.xml"]),
        );
      }
      if (url.endsWith("/sitemap/0033_jobs.xml")) {
        return jsonResponse(
          sitemapXml([
            "https://jobs.ua/job-backend-engineer-100",
            "https://jobs.ua/job-kuhar-200",
          ]),
        );
      }
      if (url.includes("backend-engineer-100")) {
        return jsonResponse(
          jobPostingHtml({
            title: "Backend Engineer",
            employer: "Acme",
            city: "Київ",
          }),
        );
      }
      return errorResponse(404);
    });

    const result = await runJobsua({
      selectedCountry: "Ukraine",
      searchTerms: ["backend"],
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.title).toBe("Backend Engineer");
    // The kuhar candidate must never be fetched.
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes("kuhar-200")),
    ).toBe(false);
  });

  it("applies the requested-city filter on the locative city", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/sitemap.xml")) {
        return jsonResponse(
          sitemapIndexXml(["https://jobs.ua/sitemap/0033_jobs.xml"]),
        );
      }
      if (url.endsWith("/sitemap/0033_jobs.xml")) {
        return jsonResponse(
          sitemapXml([
            "https://jobs.ua/job-backend-engineer-100",
            "https://jobs.ua/job-frontend-engineer-200",
          ]),
        );
      }
      if (url.includes("backend-engineer-100")) {
        return jsonResponse(
          jobPostingHtml({
            title: "Backend Engineer",
            employer: "Acme",
            city: "Київ",
          }),
        );
      }
      if (url.includes("frontend-engineer-200")) {
        return jsonResponse(
          jobPostingHtml({
            title: "Frontend Engineer",
            employer: "Beta",
            city: "Львів",
          }),
        );
      }
      return errorResponse(404);
    });

    const result = await runJobsua({
      selectedCountry: "Ukraine",
      cityLocations: ["Kyiv"],
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.employer).toBe("Acme");
  });

  it("caps results at maxJobs", async () => {
    const locs = Array.from(
      { length: 10 },
      (_, i) => `https://jobs.ua/job-dev-${100 + i}`,
    );
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/sitemap.xml")) {
        return jsonResponse(
          sitemapIndexXml(["https://jobs.ua/sitemap/0033_jobs.xml"]),
        );
      }
      if (url.endsWith("/sitemap/0033_jobs.xml")) {
        return jsonResponse(sitemapXml(locs));
      }
      return jsonResponse(
        jobPostingHtml({
          title: "Developer",
          employer: "Co",
          city: "Київ",
        }),
      );
    });

    const result = await runJobsua({
      selectedCountry: "Ukraine",
      maxJobs: 3,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(3);
  });

  it("skips a candidate whose detail page fails", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/sitemap.xml")) {
        return jsonResponse(
          sitemapIndexXml(["https://jobs.ua/sitemap/0033_jobs.xml"]),
        );
      }
      if (url.endsWith("/sitemap/0033_jobs.xml")) {
        return jsonResponse(
          sitemapXml([
            "https://jobs.ua/job-dev-100",
            "https://jobs.ua/job-dev-101",
          ]),
        );
      }
      if (url.includes("dev-100")) return errorResponse(500);
      return jsonResponse(
        jobPostingHtml({ title: "Developer", employer: "Co", city: "Київ" }),
      );
    });

    const result = await runJobsua({
      selectedCountry: "Ukraine",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
  });

  it("propagates a sitemap failure as an error", async () => {
    const fetchMock = vi.fn(async () => errorResponse(403));

    const result = await runJobsua({
      selectedCountry: "Ukraine",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("403");
    expect(result.jobs).toEqual([]);
  });
});
