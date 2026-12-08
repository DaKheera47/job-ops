import { describe, expect, it, vi } from "vitest";
import { buildListingUrl, parseLobbyxListing, runLobbyx } from "../src/run";

function listingHtml(
  cards: Array<{
    slug: string;
    employer: string;
    title: string;
    open?: boolean;
    classes?: string;
  }>,
): string {
  const items = cards
    .map(
      (card) => `
    <div id="post-1" class="col-xs-6 square clearfix post_item tors type-tors status-publish hentry ${card.classes ?? ""} ${card.open === false ? "tors-status-is-closed" : "tors-status-is-open"}">
      <div class="square-content">
        <a href="https://thelobbyx.com/tor/${card.slug}/" target="_blank" class="job-item centered">
          <div class="absolute-center">
            <h4 class="white uppercase bold square-content__title">${card.employer}</h4>
            <h4 class="white dot vacancy_content square-content__content">${card.title}</h4>
          </div>
        </a>
      </div>
    </div>`,
    )
    .join("");
  return `<!DOCTYPE html><html><body>${items}</body></html>`;
}

function createResponse(body: string): Response {
  return { ok: true, status: 200, text: async () => body } as Response;
}

describe("parseLobbyxListing", () => {
  it("extracts employer, title, url, slug and open status from wrapper classes", () => {
    const cards = parseLobbyxListing(
      listingHtml([
        {
          slug: "hr-menedzher-to-lobby-x-rec",
          employer: "Lobby X",
          title: "HR менеджер",
          open: true,
          classes:
            "category-full-time category-hybrid category-office category-hr",
        },
      ]),
    );

    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      employer: "Lobby X",
      title: "HR менеджер",
      jobUrl: "https://thelobbyx.com/tor/hr-menedzher-to-lobby-x-rec/",
      slug: "hr-menedzher-to-lobby-x-rec",
      isOpen: true,
    });
  });

  it("reads remote flag and employment type from category classes", () => {
    const cards = parseLobbyxListing(
      listingHtml([
        {
          slug: "x",
          employer: "Acme",
          title: "Engineer",
          classes:
            "category-remote category-full-time category-it category-ngo",
        },
      ]),
    );

    expect(cards[0]?.isRemote).toBe(true);
    expect(cards[0]?.employmentType).toBe("full-time");
  });

  it("excludes closed vacancies by status class", () => {
    const cards = parseLobbyxListing(
      listingHtml([
        { slug: "open-one", employer: "A", title: "T", open: true },
        { slug: "closed-one", employer: "B", title: "T", open: false },
      ]),
    );

    expect(cards).toHaveLength(2);
    expect(cards.find((c) => c.slug === "open-one")?.isOpen).toBe(true);
    expect(cards.find((c) => c.slug === "closed-one")?.isOpen).toBe(false);
  });

  it("de-duplicates cards by slug", () => {
    const cards = parseLobbyxListing(
      listingHtml([
        { slug: "dup", employer: "A", title: "T" },
        { slug: "dup", employer: "A", title: "T" },
      ]),
    );
    expect(cards).toHaveLength(1);
  });

  it("returns empty for markup with no job-item cards", () => {
    expect(parseLobbyxListing("<html><body>nothing</body></html>")).toEqual([]);
  });
});

describe("buildListingUrl", () => {
  it("uses the romanized city archive path", () => {
    expect(buildListingUrl({ cityLocations: ["Kyiv"], pageIndex: 1 })).toBe(
      "https://thelobbyx.com/city/kyiv/",
    );
  });

  it("falls back to the homepage when no city is selected", () => {
    expect(buildListingUrl({ cityLocations: [], pageIndex: 1 })).toBe(
      "https://thelobbyx.com/",
    );
  });

  it("appends the WordPress page segment past page 1", () => {
    expect(buildListingUrl({ cityLocations: ["Lviv"], pageIndex: 3 })).toBe(
      "https://thelobbyx.com/city/lviv/page/3/",
    );
  });
});

describe("runLobbyx", () => {
  it("returns no jobs when the selected country is not Ukraine", async () => {
    const fetchMock = vi.fn();
    const result = await runLobbyx({
      selectedCountry: "germany",
      fetchImpl: fetchMock,
    });
    expect(result).toEqual({ success: true, jobs: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches the homepage and maps open jobs for Ukraine", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        createResponse(
          listingHtml([
            {
              slug: "engineer-to-acme",
              employer: "Acme",
              title: "Backend Engineer",
              classes: "category-full-time category-it category-remote",
            },
          ]),
        ),
      )
      .mockResolvedValueOnce(
        createResponse(
          `<html><body><div class="container vacancy-description"><h2>Огляд</h2><p>We are hiring.</p></div></div></body></html>`,
        ),
      )
      // second page returns empty to stop pagination
      .mockResolvedValueOnce(createResponse(listingHtml([])));

    const result = await runLobbyx({
      selectedCountry: "ukraine",
      fetchImpl: fetchMock,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({
      source: "lobbyx",
      sourceJobId: "engineer-to-acme",
      employer: "Acme",
      title: "Backend Engineer",
      isRemote: true,
      jobType: "full-time",
    });
    expect(result.jobs[0]?.jobDescription).toContain("We are hiring.");
  });

  it("skips closed vacancies and applies a search-term filter", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        createResponse(
          listingHtml([
            { slug: "a", employer: "A", title: "Data Analyst", open: true },
            { slug: "b", employer: "B", title: "HR Manager", open: true },
            { slug: "c", employer: "C", title: "Data Engineer", open: false },
          ]),
        ),
      )
      .mockResolvedValueOnce(
        createResponse("<div class='vacancy-description'><p>hi</p></div>"),
      )
      .mockResolvedValueOnce(createResponse(listingHtml([])));

    const result = await runLobbyx({
      selectedCountry: "ukraine",
      searchTerms: ["data"],
      fetchImpl: fetchMock,
    });

    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.slug).toBeUndefined();
    expect(result.jobs[0]?.sourceJobId).toBe("a");
  });

  it("filters by requested city using the archive city", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        createResponse(
          listingHtml([{ slug: "a", employer: "A", title: "Analyst" }]),
        ),
      )
      .mockResolvedValueOnce(
        createResponse("<div class='vacancy-description'><p>x</p></div>"),
      )
      .mockResolvedValueOnce(createResponse(listingHtml([])));

    const result = await runLobbyx({
      selectedCountry: "ukraine",
      cityLocations: ["Lviv"],
      fetchImpl: fetchMock,
    });

    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.location).toBe("Lviv");
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string;
    expect(calledUrl).toContain("/city/lviv/");
  });

  it("caps output at maxJobs", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      slug: `job-${i}`,
      employer: "Acme",
      title: `Engineer ${i}`,
      open: true,
    }));
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (String(url).includes("/tor/")) {
        return Promise.resolve(
          createResponse("<div class='vacancy-description'><p>d</p></div>"),
        );
      }
      return Promise.resolve(createResponse(listingHtml(many)));
    });

    const result = await runLobbyx({
      selectedCountry: "ukraine",
      maxJobs: 3,
      fetchImpl: fetchMock,
    });

    expect(result.jobs).toHaveLength(3);
  });

  it("keeps page-1 jobs and stops cleanly when pagination returns 404", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        createResponse(
          listingHtml([
            { slug: "a", employer: "A", title: "Analyst", open: true },
          ]),
        ),
      )
      .mockResolvedValueOnce(
        createResponse("<div class='vacancy-description'><p>x</p></div>"),
      )
      // WordPress city archives 404 once past the last page; that is a normal
      // end-of-archive signal, not a fatal error, and must not discard page 1.
      .mockResolvedValue({ ok: false, status: 404 } as Response);

    const result = await runLobbyx({
      selectedCountry: "ukraine",
      cityLocations: ["Lutsk"],
      fetchImpl: fetchMock,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.sourceJobId).toBe("a");
  });

  it("reports an error when the listing request fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 403 } as Response);

    const result = await runLobbyx({
      selectedCountry: "ukraine",
      fetchImpl: fetchMock,
    });

    expect(result.success).toBe(false);
    expect(result.jobs).toEqual([]);
    expect(result.error).toContain("403");
  });
});
