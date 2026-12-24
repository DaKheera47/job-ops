import { describe, expect, it } from "vitest";
import {
  buildSearchUrls,
  cardToJob,
  parseRelativePosted,
  parseRobotaListingCards,
} from "../src/run";

// Fixtures mirror the live Angular SSR card shape captured from robota.ua:
// the vacancy is its own top-level `<a class="card ... new-design-card"
// href="/company<id>/vacancy<id>">` wrapping the title, salary, employer,
// city, remote status label, relative posted time, and a hidden description.
function makeCardHtml(opts: {
  companyId: string;
  vacancyId: string;
  title: string;
  employer: string;
  city?: string;
  salary?: string;
  posted?: string;
  remote?: boolean;
  remoteWithOffice?: boolean;
  badge?: boolean;
  description?: string;
}): string {
  // Real markup wraps the remote status label in a `santa-typo-secondary` div —
  // the SAME class the posted-time div uses — so the parser must scan past it
  // rather than grab the first match.
  const statusLabel = opts.remote
    ? `<div class="santa-typo-secondary santa-text-black-500 ng-tns-x"><alliance-vac-list-status-label><span> Віддалена робота </span></alliance-vac-list-status-label></div>`
    : "";
  const salaryBlock = opts.salary
    ? `<div class="santa-mb-10 empty:santa-hidden ng-tns-x"><span class="ng-tns-x ng-star-inserted"> ${opts.salary} &nbsp; </span><span class="santa-text-black-500 ng-tns-x ng-star-inserted"> До оподаткування </span></div>`
    : "";
  // The "Компанія з відзнакою" badge sits between employer and city and also
  // carries `santa-typo-secondary`, so it must be skipped when reading the city.
  const badge = opts.badge
    ? `<span class="santa-typo-secondary santa-pl-10 ng-tns-x">Компанія з відзнакою</span>`
    : "";
  const cityInner = opts.remoteWithOffice
    ? `${opts.city} <span class="ng-tns-x"> (віддалено) </span>`
    : (opts.city ?? "");
  const meta = `<div class="santa-mb-10 santa-flex santa-items-center ng-tns-x"><span class="santa-mr-20 ng-tns-x ng-star-inserted"> ${opts.employer} </span>${badge}<span class="ng-tns-x ng-star-inserted"> ${cityInner} </span></div>`;
  const desc = opts.description
    ? `<div class="santa-mb-10 ng-tns-x ng-star-inserted" hidden=""><p class="santa-typo-additional santa-text-black-500 ng-tns-x"> ${opts.description} </p></div>`
    : "";
  const posted = opts.posted
    ? `<div class="santa-typo-secondary santa-text-black-500 ng-tns-x"> ${opts.posted} </div>`
    : "";

  return `<a class="card ng-tns-x new-design-card ng-star-inserted" href="/company${opts.companyId}/vacancy${opts.vacancyId}">${statusLabel}<div class="santa-flex"><div><h2 class="santa-typo-h3 santa-mb-10 ng-tns-x"> ${opts.title} </h2>${salaryBlock}${meta}</div></div>${desc}<div class="santa-flex santa-justify-between">${posted}</div></a>`;
}

describe("parseRobotaListingCards", () => {
  it("parses a remote card with title, employer, city, salary, and description", () => {
    const html = makeCardHtml({
      companyId: "589525",
      vacancyId: "11381253",
      title: "Java developer (middle+)",
      employer: "Ukrainian Processing Center",
      city: "Київ",
      remote: true,
      posted: "2 дні тому",
      description: "Основні задачі: розробка сервісів.",
    });

    const cards = parseRobotaListingCards(
      html,
      new Date("2026-12-06T12:00:00Z"),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      sourceJobId: "11381253",
      title: "Java developer (middle+)",
      employer: "Ukrainian Processing Center",
      city: "Київ",
      isRemote: true,
    });
    expect(cards[0].href).toBe("/company589525/vacancy11381253");
    expect(cards[0].description).toContain("розробка сервісів");
    expect(cards[0].datePosted).toBeDefined();
  });

  it("parses a salary card and extracts min amount in UAH", () => {
    const html = makeCardHtml({
      companyId: "9592061",
      vacancyId: "10767294",
      title: "Junior Java Developer",
      employer: "Test Labs Incorporated",
      city: "Арбузинка",
      salary: "10 000 — 15 000 ₴",
    });

    const cards = parseRobotaListingCards(html);
    expect(cards[0].salary).toBe("10 000 — 15 000 ₴");
    expect(cards[0].salaryMinAmount).toBe(10000);
    expect(cards[0].salaryCurrency).toBe("UAH");
    expect(cards[0].city).toBe("Арбузинка");
  });

  it("detects remote-with-office via the (віддалено) city suffix", () => {
    const html = makeCardHtml({
      companyId: "1",
      vacancyId: "2",
      title: "QA Engineer",
      employer: "SoftServe",
      city: "Львів",
      remoteWithOffice: true,
    });

    const cards = parseRobotaListingCards(html);
    expect(cards[0].isRemote).toBe(true);
    expect(cards[0].city).toBe("Львів");
  });

  it("omits salary fields when none is published", () => {
    const html = makeCardHtml({
      companyId: "1",
      vacancyId: "2",
      title: "X",
      employer: "Y",
    });
    const cards = parseRobotaListingCards(html);
    expect(cards[0].salary).toBeUndefined();
    expect(cards[0].salaryMinAmount).toBeUndefined();
  });

  it("returns an empty list when there are no vacancy cards", () => {
    expect(
      parseRobotaListingCards("<html><body>nothing</body></html>"),
    ).toEqual([]);
  });

  it("reads posted time from the right div on remote cards (status label shares the class)", () => {
    const html = makeCardHtml({
      companyId: "1",
      vacancyId: "5",
      title: "Remote Dev",
      employer: "Co",
      city: "Київ",
      remote: true,
      posted: "5 днів тому",
    });
    const cards = parseRobotaListingCards(
      html,
      new Date("2026-12-06T20:00:00Z"),
    );
    // Must NOT read "Віддалена робота" as posted, and must parse "днів".
    expect(cards[0].datePosted).toBe("2026-12-01T20:00:00.000Z");
  });

  it("skips the company-distinction badge when reading the city", () => {
    const html = makeCardHtml({
      companyId: "1",
      vacancyId: "6",
      title: "Badged Dev",
      employer: "1+1 media",
      city: "Київ",
      badge: true,
    });
    const cards = parseRobotaListingCards(html);
    expect(cards[0].employer).toBe("1+1 media");
    expect(cards[0].city).toBe("Київ");
  });

  it("parses multiple cards and de-duplicates by vacancy id order", () => {
    const html =
      makeCardHtml({
        companyId: "1",
        vacancyId: "100",
        title: "A",
        employer: "E1",
        city: "Київ",
      }) +
      makeCardHtml({
        companyId: "2",
        vacancyId: "200",
        title: "B",
        employer: "E2",
        remote: true,
      });
    const cards = parseRobotaListingCards(html);
    expect(cards).toHaveLength(2);
    expect(cards.map((c) => c.sourceJobId)).toEqual(["100", "200"]);
  });
});

describe("parseRelativePosted", () => {
  const now = new Date("2026-12-06T12:00:00Z");

  it("converts days ago", () => {
    expect(parseRelativePosted("2 дні тому", now)).toBe(
      new Date(now.getTime() - 2 * 86_400_000).toISOString(),
    );
  });

  it("converts weeks ago", () => {
    expect(parseRelativePosted("1 тиждень тому", now)).toBe(
      new Date(now.getTime() - 604_800_000).toISOString(),
    );
  });

  it("converts months ago", () => {
    expect(parseRelativePosted("3 місяці тому", now)).toBe(
      new Date(now.getTime() - 3 * 30 * 86_400_000).toISOString(),
    );
  });

  it("converts 5+ days and weeks (Ukrainian plural forms)", () => {
    expect(parseRelativePosted("5 днів тому", now)).toBe(
      new Date(now.getTime() - 5 * 86_400_000).toISOString(),
    );
    expect(parseRelativePosted("2 тижні тому", now)).toBe(
      new Date(now.getTime() - 2 * 7 * 86_400_000).toISOString(),
    );
    expect(parseRelativePosted("1 тиждень тому", now)).toBe(
      new Date(now.getTime() - 7 * 86_400_000).toISOString(),
    );
  });

  it("returns undefined for an absolute or unrecognized phrase", () => {
    expect(parseRelativePosted("6 березня 2026", now)).toBeUndefined();
    expect(parseRelativePosted("", now)).toBeUndefined();
  });
});

describe("cardToJob", () => {
  it("maps a card with a city into CreateJobInput", () => {
    const job = cardToJob(
      {
        href: "/company589525/vacancy11381253",
        sourceJobId: "11381253",
        title: "Cook",
        employer: "Restaurant",
        city: "Одеса",
        salary: "30 000 ₴",
        salaryMinAmount: 30000,
        salaryCurrency: "UAH",
      },
      null,
    );

    expect(job).toMatchObject({
      source: "robota",
      sourceJobId: "11381253",
      title: "Cook",
      employer: "Restaurant",
      jobUrl: "https://robota.ua/company589525/vacancy11381253",
      applicationLink: "https://robota.ua/company589525/vacancy11381253",
      salaryInterval: "monthly",
      location: "Одеса",
    });
    expect(job.locationEvidence).toMatchObject({
      country: "ukraine",
      countryKey: "ukraine",
      source: "robota",
      evidenceQuality: "approximate",
    });
  });

  it("falls back to the requested city when the card has none", () => {
    const job = cardToJob(
      {
        href: "/company1/vacancy2",
        sourceJobId: "2",
        title: "Dev",
        employer: "Co",
      },
      "Львів",
    );
    expect(job.location).toBe("Львів");
    expect(job.locationEvidence.evidenceQuality).toBe("approximate");
  });

  it("marks remote jobs without a city as Remote (Ukraine)", () => {
    const job = cardToJob(
      {
        href: "/company1/vacancy2",
        sourceJobId: "2",
        title: "Dev",
        employer: "Co",
        isRemote: true,
      },
      null,
    );
    expect(job.location).toBe("Remote (Ukraine)");
    expect(job.isRemote).toBe(true);
    expect(job.locationEvidence.evidenceQuality).toBe("weak");
  });
});

describe("buildSearchUrls", () => {
  it("maps a Ukrainian city name to its robota slug", () => {
    expect(buildSearchUrls({ terms: ["java"], cities: ["Київ"] })).toEqual([
      "https://robota.ua/zapros/java/kyiv",
    ]);
  });

  it("builds nationwide URLs when no city", () => {
    expect(buildSearchUrls({ terms: ["cook"], cities: [null] })).toEqual([
      "https://robota.ua/zapros/cook/ukraine",
    ]);
  });

  it("URL-encodes multiword terms", () => {
    expect(
      buildSearchUrls({ terms: ["web developer"], cities: [null] }),
    ).toEqual(["https://robota.ua/zapros/web%20developer/ukraine"]);
  });

  it("crosses terms and cities", () => {
    expect(
      buildSearchUrls({ terms: ["a", "b"], cities: [null, "Львів"] }),
    ).toEqual([
      "https://robota.ua/zapros/a/ukraine",
      "https://robota.ua/zapros/b/ukraine",
      "https://robota.ua/zapros/a/lviv",
      "https://robota.ua/zapros/b/lviv",
    ]);
  });
});
