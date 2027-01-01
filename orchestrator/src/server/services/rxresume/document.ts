import { createId } from "@paralleldrive/cuid2";
import { resolveTracerPublicBaseUrl } from "@server/services/tracer-links";
import { normalizeLanguageLevel } from "./language-level";
import {
  defaultV5ResumeData,
  metadataSchema,
  parseV5ResumeData,
} from "./schema/v5";

type RecordLike = Record<string, unknown>;

const VALID_TEMPLATES = new Set([
  "azurill",
  "bronzor",
  "chikorita",
  "ditgar",
  "ditto",
  "gengar",
  "glalie",
  "kakuna",
  "lapras",
  "leafish",
  "meowth",
  "onyx",
  "pikachu",
  "rhyhorn",
]);

const VALID_PAGE_FORMATS = new Set(["a4", "letter", "free-form"]);
const VALID_LEVEL_TYPES = new Set([
  "hidden",
  "circle",
  "square",
  "rectangle",
  "rectangle-full",
  "progress-bar",
  "icon",
]);

const DEFAULT_MAIN_SECTIONS = [
  "profiles",
  "summary",
  "education",
  "experience",
  "projects",
  "volunteer",
  "references",
];

const DEFAULT_SIDEBAR_SECTIONS = [
  "skills",
  "certifications",
  "awards",
  "languages",
  "interests",
  "publications",
];

const STANDARD_SECTION_KEYS = Object.keys(defaultV5ResumeData.sections);

function asRecord(value: unknown): RecordLike | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordLike)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toText(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function toBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function toNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function defaultSectionBase(title: string) {
  return { title, columns: 1, hidden: false };
}

function defaultPicture() {
  return {
    hidden: false,
    url: "",
    size: 80,
    rotation: 0,
    aspectRatio: 1,
    borderRadius: 0,
    borderColor: "rgba(0, 0, 0, 0.5)",
    borderWidth: 0,
    shadowColor: "rgba(0, 0, 0, 0.5)",
    shadowWidth: 0,
  };
}

function buildDefaultPageLayout(customSections: unknown) {
  const customIds = asArray(customSections)
    .map((section) => asRecord(section))
    .filter((section): section is RecordLike => Boolean(section))
    .map((section) => toText(section.id))
    .filter(Boolean);

  return {
    fullWidth: false,
    main: [...DEFAULT_MAIN_SECTIONS],
    sidebar: [...DEFAULT_SIDEBAR_SECTIONS, ...customIds],
  };
}

function pickTemplate(value: unknown): string {
  const template = toText(value).trim().toLowerCase();
  return VALID_TEMPLATES.has(template) ? template : "onyx";
}

function normalizeFontWeights(value: unknown): string[] {
  const weights = asArray(value)
    .map((entry) => toText(entry).trim())
    .filter((entry) =>
      ["100", "200", "300", "400", "500", "600", "700", "800", "900"].includes(
        entry,
      ),
    );
  return weights.length > 0 ? weights : ["400"];
}

function normalizeTypographyBlock(
  value: unknown,
  fallback: {
    fontFamily: string;
    fontWeights: string[];
    fontSize: number;
    lineHeight: number;
  },
) {
  const record = asRecord(value);
  return {
    fontFamily: toText(record?.fontFamily, fallback.fontFamily),
    fontWeights: normalizeFontWeights(
      record?.fontWeights ?? fallback.fontWeights,
    ),
    fontSize: toNumber(record?.fontSize, fallback.fontSize),
    lineHeight: toNumber(record?.lineHeight, fallback.lineHeight),
  };
}

function normalizeLayoutPages(
  value: unknown,
  defaultPage: { fullWidth: boolean; main: string[]; sidebar: string[] },
) {
  const pages = asArray(value);
  if (pages.length === 0) {
    return [defaultPage];
  }

  const normalized = pages
    .map((page) => {
      const record = asRecord(page);
      if (record) {
        return {
          fullWidth: toBoolean(record.fullWidth, false),
          main: asArray(record.main).map((entry) => toText(entry)),
          sidebar: asArray(record.sidebar).map((entry) => toText(entry)),
        };
      }

      if (Array.isArray(page)) {
        const [main, sidebar] = page as unknown[];
        return {
          fullWidth: false,
          main: asArray(main).map((entry) => toText(entry)),
          sidebar: asArray(sidebar).map((entry) => toText(entry)),
        };
      }

      return null;
    })
    .filter(
      (
        page,
      ): page is { fullWidth: boolean; main: string[]; sidebar: string[] } =>
        Boolean(page),
    );

  return normalized.length > 0 ? normalized : [defaultPage];
}

function normalizeUrl(
  value: unknown,
  publicBaseUrl: string | null,
): { url: string; label: string } {
  const record = asRecord(value);
  const rawUrl = toText(record?.url ?? record?.href ?? value).trim();
  const url =
    rawUrl.startsWith("/") && publicBaseUrl
      ? `${publicBaseUrl}${rawUrl}`
      : rawUrl;

  return {
    url,
    label: toText(record?.label),
  };
}

function normalizeItemUrl(
  value: unknown,
  publicBaseUrl: string | null,
  legacyOptions?: unknown,
): { url: string; label: string; inlineLink: boolean } {
  const record = asRecord(value);
  const options = asRecord(legacyOptions);
  return {
    ...normalizeUrl(value, publicBaseUrl),
    inlineLink: toBoolean(
      record?.inlineLink,
      toBoolean(options?.showLinkInTitle, false),
    ),
  };
}

function absolutizeUrlString(
  value: string,
  publicBaseUrl: string | null,
): string {
  return value.startsWith("/") && publicBaseUrl
    ? `${publicBaseUrl}${value}`
    : value;
}

function absolutizeV5UrlNode(
  value: unknown,
  publicBaseUrl: string | null,
): unknown {
  const record = asRecord(value);
  if (!record) return value;

  const url = toText(record.url).trim();
  if (!url || !publicBaseUrl || !url.startsWith("/")) {
    return structuredClone(record);
  }

  return {
    ...record,
    url: `${publicBaseUrl}${url}`,
  };
}

function absolutizeSectionWebsites(
  section: unknown,
  publicBaseUrl: string | null,
): unknown {
  const record = asRecord(section);
  if (!record) return section;

  return {
    ...record,
    items: asArray(record.items).map((item) => {
      const itemRecord = asRecord(item);
      if (!itemRecord) return item;
      return {
        ...itemRecord,
        website: absolutizeV5UrlNode(itemRecord.website, publicBaseUrl),
      };
    }),
  };
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function looksLikeHtml(value: string): boolean {
  return /<\/?[a-z][\s\S]*>/i.test(value);
}

function ensureHtmlBlock(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || looksLikeHtml(trimmed)) return value;

  return trimmed
    .split(/\n{2,}/)
    .map((paragraph) => {
      const html = escapeHtmlText(paragraph.trim()).replace(/\n/g, "<br>");
      return `<p>${html}</p>`;
    })
    .join("");
}

function prepareRichTextItemForExternalUse(item: unknown): unknown {
  const record = asRecord(item);
  if (!record) return item;

  return {
    ...record,
    ...(typeof record.description === "string"
      ? { description: ensureHtmlBlock(record.description) }
      : {}),
    ...(typeof record.content === "string"
      ? { content: ensureHtmlBlock(record.content) }
      : {}),
    ...(typeof record.recipient === "string"
      ? { recipient: ensureHtmlBlock(record.recipient) }
      : {}),
    ...(Array.isArray(record.roles)
      ? {
          roles: record.roles.map((role) =>
            prepareRichTextItemForExternalUse(role),
          ),
        }
      : {}),
  };
}

function prepareSectionForExternalUse(
  section: unknown,
  publicBaseUrl: string | null,
): unknown {
  const withAbsoluteWebsites = absolutizeSectionWebsites(
    section,
    publicBaseUrl,
  );
  const record = asRecord(withAbsoluteWebsites);
  if (!record) return withAbsoluteWebsites;

  return {
    ...record,
    items: asArray(record.items).map((item) =>
      prepareRichTextItemForExternalUse(item),
    ),
  };
}

function normalizeCustomFields(value: unknown) {
  return asArray(value).map((field) => {
    const record = asRecord(field) ?? {};
    return {
      id: toText(record.id, createId()),
      icon: toText(record.icon),
      text: toText(record.text ?? record.name ?? record.value),
      link: toText(record.link ?? record.value),
    };
  });
}

function normalizeRoles(value: unknown) {
  return asArray(value).map((role) => {
    const record = asRecord(role) ?? {};
    return {
      id: toText(record.id, createId()),
      position: toText(record.position),
      period: toText(record.period),
      description: toText(record.description),
    };
  });
}

function resolveHidden(
  record: RecordLike | null,
  visibleFallback = true,
): boolean {
  if (!record) return !visibleFallback;
  if (typeof record.hidden === "boolean") return record.hidden;
  if (typeof record.show === "boolean") return !record.show;
  if (typeof record.visible === "boolean") return !record.visible;
  return !visibleFallback;
}

function normalizeSectionBase(section: RecordLike | null, title: string) {
  return {
    title: toText(section?.title ?? section?.name, title),
    columns: toNumber(section?.columns, 1),
    hidden: resolveHidden(section, true),
  };
}

function buildMetadata(
  source: RecordLike,
  publicBaseUrl: string | null,
): RecordLike {
  const metadata = asRecord(source.metadata) ?? {};
  const layout = asRecord(metadata.layout);
  const css = asRecord(metadata.css);
  const page = asRecord(metadata.page);
  const design = asRecord(metadata.design);
  const legacyTheme = asRecord(metadata.theme);
  const legacyTypography = asRecord(metadata.typography);
  const legacyFont = asRecord(legacyTypography?.font);
  const bodyTypography = asRecord(legacyTypography?.body);
  const headingTypography = asRecord(legacyTypography?.heading);
  const fallbackTypography = {
    fontFamily: toText(legacyFont?.family, "IBM Plex Serif"),
    fontWeights: normalizeFontWeights(legacyFont?.variants ?? ["400", "500"]),
    fontSize: clamp(toNumber(legacyFont?.size, 10), 6, 24),
    lineHeight: clamp(toNumber(legacyTypography?.lineHeight, 1.5), 0.5, 4),
  };
  const defaultPage = buildDefaultPageLayout(source.customSections);

  void publicBaseUrl;

  return {
    ...metadataSchema
      .pick({ stylesheet: true, styleRules: true })
      .parse(metadata),
    template: pickTemplate(metadata.template),
    layout: {
      sidebarWidth: toNumber(layout?.sidebarWidth, 35),
      pages: normalizeLayoutPages(
        layout?.pages ?? metadata.layout,
        defaultPage,
      ),
    },
    css: {
      enabled: toBoolean(css?.enabled, toBoolean(css?.visible, false)),
      value: toText(css?.value),
    },
    page: {
      gapX: toNumber(page?.gapX, 4),
      gapY: toNumber(page?.gapY, 6),
      marginX: toNumber(page?.marginX, toNumber(page?.margin, 14)),
      marginY: toNumber(page?.marginY, toNumber(page?.margin, 12)),
      format: VALID_PAGE_FORMATS.has(toText(page?.format))
        ? toText(page?.format)
        : "a4",
      locale: toText(page?.locale, "en-US"),
      hideIcons: toBoolean(
        page?.hideIcons,
        toBoolean(legacyTypography?.hideIcons, false),
      ),
    },
    design: {
      level: {
        icon: toText(asRecord(design?.level)?.icon, "star"),
        type: VALID_LEVEL_TYPES.has(toText(asRecord(design?.level)?.type))
          ? toText(asRecord(design?.level)?.type)
          : "circle",
      },
      colors: {
        primary: toText(
          asRecord(design?.colors)?.primary ?? legacyTheme?.primary,
          "rgba(220, 38, 38, 1)",
        ),
        text: toText(
          asRecord(design?.colors)?.text ?? legacyTheme?.text,
          "rgba(0, 0, 0, 1)",
        ),
        background: toText(
          asRecord(design?.colors)?.background ?? legacyTheme?.background,
          "rgba(255, 255, 255, 1)",
        ),
      },
    },
    typography: {
      body: normalizeTypographyBlock(bodyTypography, fallbackTypography),
      heading: normalizeTypographyBlock(headingTypography, {
        fontFamily: fallbackTypography.fontFamily,
        fontWeights: ["600"],
        fontSize: 14,
        lineHeight: fallbackTypography.lineHeight,
      }),
    },
    notes: toText(metadata.notes),
  };
}

export function buildDefaultReactiveResumeDocument(): RecordLike {
  return structuredClone(defaultV5ResumeData) as RecordLike;
}

export function normalizeReactiveResumeV5Document(
  input: unknown,
  options: { requestOrigin?: string | null } = {},
): RecordLike {
  const source = asRecord(input) ?? {};
  const basics = asRecord(source.basics) ?? {};
  const picture = asRecord(source.picture) ?? {};
  const summary = asRecord(source.summary) ?? {};
  const sections = asRecord(source.sections) ?? {};
  const customSections = asArray(source.customSections);
  const defaults = buildDefaultReactiveResumeDocument();
  const publicBaseUrl = resolveTracerPublicBaseUrl({
    requestOrigin: options.requestOrigin ?? null,
  });

  return {
    picture: {
      ...defaultPicture(),
      hidden: resolveHidden(picture, true),
      url: normalizeUrl(picture.url, publicBaseUrl).url,
      size: clamp(toNumber(picture.size, 80), 32, 512),
      rotation: clamp(toNumber(picture.rotation, 0), 0, 360),
      aspectRatio: clamp(toNumber(picture.aspectRatio, 1), 0.5, 2.5),
      borderRadius: clamp(toNumber(picture.borderRadius, 0), 0, 100),
      borderColor: toText(
        picture.borderColor,
        toText(asRecord(defaults.picture)?.borderColor),
      ),
      borderWidth: Math.max(0, toNumber(picture.borderWidth, 0)),
      shadowColor: toText(
        picture.shadowColor,
        toText(asRecord(defaults.picture)?.shadowColor),
      ),
      shadowWidth: Math.max(0, toNumber(picture.shadowWidth, 0)),
    },
    basics: {
      name: toText(basics.name),
      headline: toText(basics.headline),
      email: toText(basics.email),
      phone: toText(basics.phone),
      location: toText(basics.location),
      website: normalizeUrl(basics.website, publicBaseUrl),
      customFields: normalizeCustomFields(basics.customFields),
    },
    summary: {
      ...defaultSectionBase(""),
      ...normalizeSectionBase(summary, ""),
      content: toText(summary.content),
    },
    sections: {
      profiles: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.profiles), ""),
        items: asArray(asRecord(sections.profiles)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            icon: toText(record.icon),
            network: toText(record.network),
            username: toText(record.username),
            website: normalizeItemUrl(
              record.website,
              publicBaseUrl,
              record.options,
            ),
          };
        }),
      },
      experience: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.experience), ""),
        items: asArray(asRecord(sections.experience)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            company: toText(record.company),
            position: toText(record.position),
            location: toText(record.location),
            period: toText(record.period ?? record.date),
            website: normalizeItemUrl(
              record.website ?? record.url,
              publicBaseUrl,
              record.options,
            ),
            description: toText(record.description ?? record.summary),
            roles: normalizeRoles(record.roles),
          };
        }),
      },
      education: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.education), ""),
        items: asArray(asRecord(sections.education)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            school: toText(record.school ?? record.institution),
            degree: toText(record.degree ?? record.studyType),
            area: toText(record.area),
            grade: toText(record.grade ?? record.score),
            location: toText(record.location),
            period: toText(record.period ?? record.date),
            website: normalizeItemUrl(
              record.website ?? record.url,
              publicBaseUrl,
              record.options,
            ),
            description: toText(record.description ?? record.summary),
          };
        }),
      },
      projects: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.projects), ""),
        items: asArray(asRecord(sections.projects)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            name: toText(record.name),
            period: toText(record.period ?? record.date),
            website: normalizeItemUrl(
              record.website ?? record.url,
              publicBaseUrl,
              record.options,
            ),
            description: toText(record.description ?? record.summary),
          };
        }),
      },
      skills: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.skills), ""),
        items: asArray(asRecord(sections.skills)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            icon: toText(record.icon),
            name: toText(record.name),
            proficiency: toText(record.proficiency ?? record.description),
            level: toNumber(record.level, 0),
            keywords: asArray(record.keywords).map((entry) => toText(entry)),
          };
        }),
      },
      languages: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.languages), ""),
        items: asArray(asRecord(sections.languages)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            language: toText(record.language ?? record.name),
            fluency: toText(record.fluency ?? record.description),
            level: normalizeLanguageLevel(record.level),
          };
        }),
      },
      interests: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.interests), ""),
        items: asArray(asRecord(sections.interests)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            icon: toText(record.icon),
            name: toText(record.name),
            keywords: asArray(record.keywords).map((entry) => toText(entry)),
          };
        }),
      },
      awards: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.awards), ""),
        items: asArray(asRecord(sections.awards)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            title: toText(record.title),
            awarder: toText(record.awarder),
            date: toText(record.date),
            website: normalizeItemUrl(
              record.website ?? record.url,
              publicBaseUrl,
              record.options,
            ),
            description: toText(record.description ?? record.summary),
          };
        }),
      },
      certifications: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.certifications), ""),
        items: asArray(asRecord(sections.certifications)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            title: toText(record.title ?? record.name),
            issuer: toText(record.issuer),
            date: toText(record.date),
            website: normalizeItemUrl(
              record.website ?? record.url,
              publicBaseUrl,
              record.options,
            ),
            description: toText(record.description ?? record.summary),
          };
        }),
      },
      publications: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.publications), ""),
        items: asArray(asRecord(sections.publications)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            title: toText(record.title ?? record.name),
            publisher: toText(record.publisher),
            date: toText(record.date),
            website: normalizeItemUrl(
              record.website ?? record.url,
              publicBaseUrl,
              record.options,
            ),
            description: toText(record.description ?? record.summary),
          };
        }),
      },
      volunteer: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.volunteer), ""),
        items: asArray(asRecord(sections.volunteer)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            organization: toText(record.organization),
            location: toText(record.location),
            period: toText(record.period ?? record.date),
            website: normalizeItemUrl(
              record.website ?? record.url,
              publicBaseUrl,
              record.options,
            ),
            description: toText(record.description ?? record.summary),
          };
        }),
      },
      references: {
        ...defaultSectionBase(""),
        ...normalizeSectionBase(asRecord(sections.references), ""),
        items: asArray(asRecord(sections.references)?.items).map((item) => {
          const record = asRecord(item) ?? {};
          return {
            id: toText(record.id, createId()),
            hidden: resolveHidden(record, true),
            name: toText(record.name),
            position: toText(record.position ?? record.description),
            website: normalizeItemUrl(
              record.website ?? record.url,
              publicBaseUrl,
              record.options,
            ),
            phone: toText(record.phone),
            description: toText(record.description ?? record.summary),
          };
        }),
      },
    },
    customSections: customSections.map((section) =>
      structuredClone(section),
    ) as unknown[],
    metadata: buildMetadata(source, publicBaseUrl),
  };
}

export function prepareReactiveResumeV5DocumentForExternalUse(
  input: unknown,
  options: { requestOrigin?: string | null } = {},
): RecordLike {
  const publicBaseUrl = resolveTracerPublicBaseUrl({
    requestOrigin: options.requestOrigin ?? null,
  });
  const parsed = parseV5ResumeData(input) as RecordLike;
  const picture = asRecord(parsed.picture) ?? {};
  const basics = asRecord(parsed.basics) ?? {};
  const summary = asRecord(parsed.summary) ?? {};
  const sections = asRecord(parsed.sections) ?? {};

  return {
    ...parsed,
    picture: {
      ...picture,
      url: absolutizeUrlString(toText(picture.url), publicBaseUrl),
    },
    basics: {
      ...basics,
      website: absolutizeV5UrlNode(basics.website, publicBaseUrl),
    },
    summary: {
      ...summary,
      content:
        typeof summary.content === "string"
          ? ensureHtmlBlock(summary.content)
          : summary.content,
    },
    sections: {
      ...sections,
      profiles: prepareSectionForExternalUse(sections.profiles, publicBaseUrl),
      experience: prepareSectionForExternalUse(
        sections.experience,
        publicBaseUrl,
      ),
      education: prepareSectionForExternalUse(
        sections.education,
        publicBaseUrl,
      ),
      projects: prepareSectionForExternalUse(sections.projects, publicBaseUrl),
      awards: prepareSectionForExternalUse(sections.awards, publicBaseUrl),
      certifications: prepareSectionForExternalUse(
        sections.certifications,
        publicBaseUrl,
      ),
      publications: prepareSectionForExternalUse(
        sections.publications,
        publicBaseUrl,
      ),
      volunteer: prepareSectionForExternalUse(
        sections.volunteer,
        publicBaseUrl,
      ),
      references: prepareSectionForExternalUse(
        sections.references,
        publicBaseUrl,
      ),
    },
    customSections: asArray(parsed.customSections).map((section) => {
      const record = asRecord(section);
      if (!record) return section;
      return {
        ...record,
        items: asArray(record.items).map((item) =>
          prepareRichTextItemForExternalUse(item),
        ),
      };
    }),
  };
}

function mergeSectionWithTitleFallback(
  upstreamSection: unknown,
  localSection: unknown,
): RecordLike {
  const upstream = asRecord(upstreamSection) ?? {};
  const local = asRecord(localSection) ?? {};

  const upstreamTitle = toText(upstream.title);
  const localTitle = toText(local.title);

  const resolvedTitle =
    localTitle.trim().length === 0 && upstreamTitle.trim().length > 0
      ? upstreamTitle
      : localTitle;

  return {
    ...structuredClone(local),
    title: resolvedTitle,
  };
}

export function mergeReactiveResumeV5Content(
  templateInput: unknown,
  contentInput: unknown,
  options: { requestOrigin?: string | null } = {},
): RecordLike {
  void options;

  const template = parseV5ResumeData(templateInput) as RecordLike;
  const content = parseV5ResumeData(contentInput) as RecordLike;

  const templateSections = asRecord(template.sections) ?? {};
  const contentSections = asRecord(content.sections) ?? {};
  const mergedSections: RecordLike = structuredClone(contentSections);

  for (const sectionKey of STANDARD_SECTION_KEYS) {
    mergedSections[sectionKey] = mergeSectionWithTitleFallback(
      templateSections[sectionKey],
      contentSections[sectionKey],
    );
  }

  return {
    ...template,
    picture: structuredClone(content.picture),
    basics: structuredClone(content.basics),
    summary: mergeSectionWithTitleFallback(template.summary, content.summary),
    sections: mergedSections,
    customSections: structuredClone(content.customSections),
  };
}
