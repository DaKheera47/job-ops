import { describe, expect, it, vi } from "vitest";
import { mapDouItem, parseDouFeed, runDou } from "../src/run";

function feedXml(items: Array<Record<string, string>>): string {
  const body = items
    .map(
      (item) =>
        `<item><title>${item.title ?? ""}</title><link>${item.link ?? ""}</link><description>${item.description ?? ""}</description><pubDate>${item.pubDate ?? ""}</pubDate><guid>${item.guid ?? ""}</guid></item>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>DOU</title>${body}</channel></rss>`;
}

function createResponse(xml: string): Response {
  return { ok: true, status: 200, text: async () => xml } as Response;
}

const SAMPLE_LINK =
  "https://jobs.dou.ua/companies/ciklum/vacancies/381986/?utm_source=jobsrss";

describe("parseDouFeed", () => {
  it("extracts the standard RSS fields from each item", () => {
    const items = parseDouFeed(
      feedXml([
        {
          title: "Senior Python Engineer в Ciklum, Київ",
          link: SAMPLE_LINK,
          description: "<p>We are hiring.</p>",
          pubDate: "Fri, 04 Dec 2026 14:42:00 +0200",
          guid: `${SAMPLE_LINK}?1796388120`,
        },
      ]),
    );

    expect(items).toHaveLength(1);
    expect(items[0]?.title).toContain("Senior Python Engineer");
    expect(items[0]?.link).toBe(SAMPLE_LINK);
    expect(items[0]?.pubDate).toBe("Fri, 04 Dec 2026 14:42:00 +0200");
  });
});

describe("mapDouItem", () => {
  it("parses title, employer, location and builds canonical job fields", () => {
    const mapped = mapDouItem({
      title: "Senior Python Engineer в Ciklum, Київ, Львів",
      link: SAMPLE_LINK,
      description:
        "<p><strong>Ciklum</strong> is hiring a&nbsp;Python engineer.</p>",
      pubDate: "Fri, 04 Dec 2026 14:42:00 +0200",
      guid: `${SAMPLE_LINK}?1796388120`,
    });

    expect(mapped).not.toBeNull();
    expect(mapped?.job).toEqual(
      expect.objectContaining({
        source: "dou",
        sourceJobId: "381986",
        title: "Senior Python Engineer",
        employer: "Ciklum",
        jobUrl: "https://jobs.dou.ua/companies/ciklum/vacancies/381986/",
        employerUrl: "https://jobs.dou.ua/companies/ciklum/vacancies/",
        location: "Київ, Львів",
        datePosted: "Fri, 04 Dec 2026 14:42:00 +0200",
      }),
    );
    expect(mapped?.locationList).toEqual(["Київ", "Львів"]);
  });

  it("separates salary from locations and flags remote listings", () => {
    const mapped = mapDouItem({
      title: "Senior QA Automation Engineer в TrueLabel, $4000–5000, віддалено",
      link: SAMPLE_LINK,
      description: "<p>Automate tests.</p>",
    });

    expect(mapped?.job.salary).toBe("$4000–5000");
    expect(mapped?.job.isRemote).toBe(true);
    expect(mapped?.job.location).toBe("віддалено");
  });

  it("does not read a digit-containing employer name as salary", () => {
    const mapped = mapDouItem({
      title: "DevOps engineer в 411 Окрема Бригада БПС, $700, Запоріжжя",
      link: "https://jobs.dou.ua/companies/411-polk-bps/vacancies/367184/",
      description: "<p>Hiring.</p>",
    });

    expect(mapped?.job.employer).toBe("411 Окрема Бригада БПС");
    expect(mapped?.job.salary).toBe("$700");
    expect(mapped?.job.location).toBe("Запоріжжя");
  });

  it("derives the company board URL from the link slug, not the display name", () => {
    const mapped = mapDouItem({
      title: "FullStack Developer в Agentpunkt, Київ",
      link: "https://jobs.dou.ua/companies/simplexoft/vacancies/370001/",
      description: "<p>Hiring.</p>",
    });

    expect(mapped?.job.employer).toBe("Agentpunkt");
    expect(mapped?.job.employerUrl).toBe(
      "https://jobs.dou.ua/companies/simplexoft/vacancies/",
    );
    expect(mapped?.job.jobUrl).toBe(
      "https://jobs.dou.ua/companies/simplexoft/vacancies/370001/",
    );
  });

  it("converts the HTML description into readable plain text", () => {
    const mapped = mapDouItem({
      title: "Backend Engineer в Acme, Київ",
      link: SAMPLE_LINK,
      description:
        "<p>First paragraph.</p><ul><li>Go</li><li>Postgres</li></ul>",
    });

    expect(mapped?.job.jobDescription).toContain("First paragraph.");
    expect(mapped?.job.jobDescription).toContain("Go");
    expect(mapped?.job.jobDescription).not.toContain("<");
  });

  it("returns null when the title has no в separator", () => {
    expect(
      mapDouItem({ title: "No Separator Here", link: SAMPLE_LINK }),
    ).toBeNull();
  });

  it("returns null when the link has no vacancy id", () => {
    expect(
      mapDouItem({
        title: "Engineer в Acme, Київ",
        link: "https://jobs.dou.ua/companies/acme/",
      }),
    ).toBeNull();
  });
});

describe("runDou", () => {
  it("returns no jobs when the selected country is not Ukraine", async () => {
    const fetchMock = vi.fn();

    const result = await runDou({
      selectedCountry: "germany",
      searchTerms: ["python"],
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({ success: true, jobs: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches the search feed and maps jobs for Ukraine", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      createResponse(
        feedXml([
          {
            title: "Senior Python Engineer в Ciklum, Київ",
            link: SAMPLE_LINK,
            description: "<p>Hiring.</p>",
            guid: `${SAMPLE_LINK}?1796388120`,
          },
        ]),
      ),
    );

    const result = await runDou({
      selectedCountry: "ukraine",
      searchTerms: ["python"],
      fetchImpl: fetchMock,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.source).toBe("dou");

    const calledUrl = fetchMock.mock.calls[0]?.[0] as string;
    expect(calledUrl).toContain("dou.ua/vacancies/feeds/");
    expect(calledUrl).toContain("search=python");
  });

  it("applies requested-city filtering, matching Cyrillic cities from Latin input", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      createResponse(
        feedXml([
          {
            title: "Engineer в Acme, Київ",
            link: SAMPLE_LINK,
            description: "<p>Work in Kyiv.</p>",
          },
          {
            title: "Engineer в Beta, Львів",
            link: "https://jobs.dou.ua/companies/beta/vacancies/900001/",
            description: "<p>Work in Lviv.</p>",
          },
        ]),
      ),
    );

    const result = await runDou({
      selectedCountry: "ukraine",
      searchTerms: ["engineer"],
      cityLocations: ["Lviv"],
      fetchImpl: fetchMock,
    });

    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.employer).toBe("Beta");
  });

  it("keeps remote listings even when they are not in a requested city", async () => {
    // Under "selected cities plus remote worldwide", a віддалено job must
    // survive the city filter — matching the lobbyx extractor's semantics.
    const fetchMock = vi.fn().mockResolvedValueOnce(
      createResponse(
        feedXml([
          {
            title: "Engineer в Acme, Київ, віддалено",
            link: SAMPLE_LINK,
            description: "<p>Work remotely.</p>",
          },
          {
            title: "Engineer в Beta, Львів",
            link: "https://jobs.dou.ua/companies/beta/vacancies/900001/",
            description: "<p>Work in Lviv.</p>",
          },
        ]),
      ),
    );

    const result = await runDou({
      selectedCountry: "ukraine",
      searchTerms: ["engineer"],
      cityLocations: ["Lutsk"],
      fetchImpl: fetchMock,
    });

    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.isRemote).toBe(true);
    expect(result.jobs[0]?.employer).toBe("Acme");
  });

  it("caps jobs per term at maxJobsPerTerm", async () => {
    const items = Array.from({ length: 5 }, (_, index) => ({
      title: `Engineer ${index} в Acme, Київ`,
      link: `https://jobs.dou.ua/companies/acme/vacancies/38${index}000/`,
      description: "<p>Hiring.</p>",
    }));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(createResponse(feedXml(items)));

    const result = await runDou({
      selectedCountry: "ukraine",
      searchTerms: ["engineer"],
      maxJobsPerTerm: 2,
      fetchImpl: fetchMock,
    });

    expect(result.jobs).toHaveLength(2);
  });

  it("reports an error when the feed request fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 500 } as Response);

    const result = await runDou({
      selectedCountry: "ukraine",
      searchTerms: ["python"],
      fetchImpl: fetchMock,
    });

    expect(result.success).toBe(false);
    expect(result.jobs).toEqual([]);
    expect(result.error).toContain("500");
  });
});
