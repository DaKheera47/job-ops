import type { CreateJobInput } from "@shared/types/jobs";
import { z } from "zod";

export const origin = "https://ceruleanjobs.com";
const text = z.string().trim();
const nonempty = text.min(1);

const card = z.object({
  title: nonempty,
  slug: nonempty,
  url: nonempty,
  brand: z.object({ name: nonempty }),
  city: text.optional(),
  region: text.optional(),
  country: text.optional(),
  description: text.optional(),
  datePosted: text.optional(),
  pay: text.optional(),
  employmentType: text.optional(),
  seniorityLevel: text.optional(),
  industry: text.optional(),
  department: text.optional(),
});

export const pageSchema = z.object({
  results: z.array(z.unknown()),
  hasMore: z.boolean(),
});

export const detailSchema = z.object({
  status: z.enum(["open", "closed"]),
  canApply: z.boolean(),
  description: text.optional(),
  responsibilities: z.array(text).optional(),
  qualifications: z.array(text).optional(),
  skills: z.array(text).optional(),
  experience: text.optional(),
  education: text.optional(),
  benefits: text.optional(),
  compensation: z
    .object({
      min: z.number().optional(),
      max: z.number().optional(),
      currency: text.optional(),
      period: text.optional(),
      text: text.optional(),
    })
    .optional(),
});

export function readCard(value: unknown) {
  const parsed = card.safeParse(value);
  if (!parsed.success) return null;
  const row = parsed.data;
  return row.url === `${origin}/jobs/${encodeURIComponent(row.slug)}/`
    ? row
    : null;
}

type Card = z.infer<typeof card>;
type Detail = z.infer<typeof detailSchema>;

export function toJob(row: Card, detail?: Detail): CreateJobInput {
  const location = [
    ...new Set([row.city, row.region, row.country].filter(Boolean)),
  ].join(", ");
  const description = [
    detail?.description || row.description,
    detail?.responsibilities?.join("\n"),
    detail?.qualifications?.join("\n"),
    detail?.experience,
    detail?.education,
    detail?.benefits,
    `Listings from Cerulean\n${row.url}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const pay = detail?.compensation;
  return {
    source: "cerulean",
    sourceJobId: row.slug,
    title: row.title,
    employer: row.brand.name,
    jobUrl: row.url,
    applicationLink: row.url,
    location,
    locationEvidence: {
      location,
      city: row.city,
      country: row.country,
      source: "cerulean",
    },
    jobDescription: description,
    datePosted: row.datePosted,
    jobType: row.employmentType || undefined,
    jobLevel: row.seniorityLevel || undefined,
    jobFunction: row.department || undefined,
    companyIndustry: row.industry || undefined,
    skills: detail?.skills?.join(", ") || undefined,
    salary: row.pay || pay?.text,
    salaryMinAmount: pay?.min,
    salaryMaxAmount: pay?.max,
    salaryCurrency: pay?.currency,
    salaryInterval: pay?.period === "annual" ? "yearly" : pay?.period,
  };
}
