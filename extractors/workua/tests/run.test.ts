import { describe, expect, it } from "vitest";
import {
  buildSearchUrls,
  cardToJob,
  parseWorkuaListingCards,
  stripWaybackPrefix,
} from "../src/run";

const WAYBACK_PREFIX = "/web/20260316114727/";

function makeCardHtml(opts: {
  id: string;
  title: string;
  employer: string;
  salary?: string;
  date?: string;
  remote?: boolean;
  description?: string;
  wayback?: boolean;
}): string {
  const prefix = opts.wayback ? WAYBACK_PREFIX : "";
  const salarySpan = opts.salary
    ? `<div><span class="strong-600">${opts.salary}</span></div>`
    : "";
  const remoteSpan = opts.remote ? `<span class="">Дистанційно</span>` : "";
  const desc = opts.description
    ? `<p class="ellipsis ellipsis-line text-default-7 mb-0">${opts.description}</p>`
    : "";
  return `<a name="${opts.id}"></a>
<div tabindex="0" class="card card-hover card-visited wordwrap job-link js-hot-block">
    <div class="mb-lg ">
      <h2 class="my-0">
        <a tabindex="-1" href="${prefix}https://www.work.ua/jobs/${opts.id}/" title="${opts.title}${opts.date ? `, вакансія від ${opts.date}` : ""}">${opts.title}</a>
      </h2>
    </div>${salarySpan}<div class="mt-xs">
      <span class="mr-xs"><span class="strong-600">${opts.employer}</span></span>${remoteSpan}
    </div>${desc}
</div>`;
}

describe("stripWaybackPrefix", () => {
  it("removes the wayback /web/<ts>/ prefix", () => {
    expect(
      stripWaybackPrefix(
        "/web/20260316114727/https://www.work.ua/jobs/5890736/",
      ),
    ).toBe("https://www.work.ua/jobs/5890736/");
  });

  it("leaves live hrefs untouched", () => {
    expect(stripWaybackPrefix("https://www.work.ua/jobs/123/")).toBe(
      "https://www.work.ua/jobs/123/",
    );
  });
});

describe("parseWorkuaListingCards", () => {
  it("parses a live card with salary, employer, date, and remote marker", () => {
    const html = makeCardHtml({
      id: "5890736",
      title: "Junior Lawyer",
      employer: "TCM Group Ukraine",
      salary: "22&#8239;000&thinsp;–&thinsp;35&#8239;000&nbsp;грн",
      date: "6 березня 2026",
      remote: true,
      description: "Повна зайнятість. Вища освіта.",
    });

    const cards = parseWorkuaListingCards(html);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      sourceJobId: "5890736",
      title: "Junior Lawyer",
      employer: "TCM Group Ukraine",
      isRemote: true,
      salaryCurrency: "UAH",
      salaryMinAmount: 22000,
      datePosted: "2026-03-06T00:00:00.000Z",
    });
    expect(cards[0].href).toContain("/jobs/5890736/");
    expect(cards[0].description).toContain("Вища освіта");
  });

  it("strips wayback prefixes from archived fixtures", () => {
    const html = makeCardHtml({
      id: "4268128",
      title: "Driver",
      employer: "Carrier Co",
      wayback: true,
    });
    const cards = parseWorkuaListingCards(html);
    expect(cards[0].href).toBe("https://www.work.ua/jobs/4268128/");
    expect(cards[0].href).not.toContain("/web/");
  });

  it("omits salary fields when none is published", () => {
    const html = makeCardHtml({ id: "1", title: "X", employer: "Y" });
    const cards = parseWorkuaListingCards(html);
    expect(cards[0].salary).toBeUndefined();
    expect(cards[0].salaryMinAmount).toBeUndefined();
  });

  it("returns an empty list when there are no job-link cards", () => {
    expect(
      parseWorkuaListingCards("<html><body>nothing</body></html>"),
    ).toEqual([]);
  });

  it("parses multiple cards", () => {
    const html =
      makeCardHtml({ id: "1", title: "A", employer: "E1" }) +
      makeCardHtml({ id: "2", title: "B", employer: "E2", remote: true });
    const cards = parseWorkuaListingCards(html);
    expect(cards).toHaveLength(2);
    expect(cards.map((c) => c.sourceJobId)).toEqual(["1", "2"]);
  });
});

describe("cardToJob", () => {
  it("maps a card with a city into CreateJobInput", () => {
    const job = cardToJob(
      {
        href: "https://www.work.ua/jobs/99/",
        sourceJobId: "99",
        title: "Cook",
        employer: "Restaurant",
        salary: "30 000 грн",
        salaryMinAmount: 30000,
        salaryCurrency: "UAH",
        datePosted: "2026-03-06T00:00:00.000Z",
      },
      "kyiv",
    );

    expect(job).toMatchObject({
      source: "workua",
      sourceJobId: "99",
      title: "Cook",
      employer: "Restaurant",
      jobUrl: "https://www.work.ua/jobs/99/",
      applicationLink: "https://www.work.ua/jobs/99/",
      salaryInterval: "monthly",
      location: "kyiv",
    });
    expect(job.locationEvidence).toMatchObject({
      country: "ukraine",
      countryKey: "ukraine",
      source: "workua",
      evidenceQuality: "approximate",
    });
  });

  it("marks remote jobs without a city as Remote (Ukraine)", () => {
    const job = cardToJob(
      {
        href: "https://www.work.ua/jobs/remote/77/",
        sourceJobId: "77",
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
  it("builds city + term URLs", () => {
    expect(buildSearchUrls({ terms: ["driver"], cities: ["lviv"] })).toEqual([
      "https://www.work.ua/jobs-lviv/?search=driver",
    ]);
  });

  it("builds nationwide URLs when no city", () => {
    expect(buildSearchUrls({ terms: ["cook"], cities: [null] })).toEqual([
      "https://www.work.ua/jobs/?search=cook",
    ]);
  });

  it("omits the search param for an empty term", () => {
    expect(buildSearchUrls({ terms: [""], cities: [null] })).toEqual([
      "https://www.work.ua/jobs/",
    ]);
  });

  it("crosses terms and cities", () => {
    expect(
      buildSearchUrls({ terms: ["a", "b"], cities: [null, "kyiv"] }),
    ).toEqual([
      "https://www.work.ua/jobs/?search=a",
      "https://www.work.ua/jobs/?search=b",
      "https://www.work.ua/jobs-kyiv/?search=a",
      "https://www.work.ua/jobs-kyiv/?search=b",
    ]);
  });
});
