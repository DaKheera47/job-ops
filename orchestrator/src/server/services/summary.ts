/**
 * Service for generating tailored resume content (Summary, Headline, Skills).
 */

import { logger } from "@infra/logger";
import type { ResumeProfile } from "@shared/types";
import { stripHtmlTags } from "@shared/utils/string";
import type { JsonSchemaDefinition } from "./llm/types";
import { isPlainJsonObject } from "./llm/utils/json";
import { createConfiguredLlmService, resolveLlmModel } from "./modelSelection";
import {
  getWritingLanguageLabel,
  resolveWritingOutputLanguage,
} from "./output-language";
import {
  getEffectivePromptTemplate,
  renderPromptTemplate,
} from "./prompt-templates";
import { filterProfileProjectsForAi } from "./resumeProjects";
import {
  getWritingStyle,
  stripKeywordLimitFromConstraints,
  stripLanguageDirectivesFromConstraints,
  stripWordLimitFromConstraints,
} from "./writing-style";

export interface TailoredData {
  summary: string;
  headline: string;
  skills: Array<{ name: string; keywords: string[] }>;
}

export interface TailoringResult {
  success: boolean;
  data?: TailoredData;
  error?: string;
}

/** JSON schema for resume tailoring response */
const TAILORING_SCHEMA: JsonSchemaDefinition = {
  name: "resume_tailoring",
  schema: {
    type: "object",
    properties: {
      headline: {
        type: "string",
        description: "Job title headline matching the JD exactly",
      },
      summary: {
        type: "string",
        description: "Tailored resume summary paragraph",
      },
      skills: {
        type: "array",
        description: "Skills sections with keywords tailored to the job",
        items: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Skill category name (e.g., Frontend, Backend)",
            },
            keywords: {
              type: "array",
              items: { type: "string" },
              description: "List of skills/technologies in this category",
            },
          },
          required: ["name", "keywords"],
          additionalProperties: false,
        },
      },
    },
    required: ["headline", "summary", "skills"],
    additionalProperties: false,
  },
};

/**
 * Generate tailored resume content (summary, headline, skills) for a job.
 */
export async function generateTailoring(
  jobDescription: string,
  profile: ResumeProfile,
): Promise<TailoringResult> {
  const [model, writingStyle, aiProfile] = await Promise.all([
    resolveLlmModel("tailoring"),
    getWritingStyle(),
    filterProfileProjectsForAi(profile),
  ]);
  const prompt = await buildTailoringPrompt(
    aiProfile,
    jobDescription,
    writingStyle,
  );

  const llm = await createConfiguredLlmService("tailoring");
  const result = await llm.callJson<TailoredData>({
    model,
    messages: [{ role: "user", content: prompt }],
    jsonSchema: TAILORING_SCHEMA,
  });

  if (!result.success) {
    const context = `provider=${llm.getProvider()} baseUrl=${llm.getBaseUrl()}`;
    if (result.error.toLowerCase().includes("api key")) {
      const message = `LLM API key not set, cannot generate tailoring. (${context})`;
      logger.warn(message);
      return { success: false, error: message };
    }
    return {
      success: false,
      error: `${result.error} (${context})`,
    };
  }

  const rawData: unknown = result.data;
  const candidate =
    Array.isArray(rawData) &&
    rawData.length === 1 &&
    isPlainJsonObject(rawData[0])
      ? rawData[0]
      : rawData;

  if (!isPlainJsonObject(candidate)) {
    const receivedType = Array.isArray(rawData)
      ? `array(length=${rawData.length})`
      : rawData === null
        ? "null"
        : typeof rawData;
    logger.warn("AI tailoring response was not a JSON object", {
      provider: llm.getProvider(),
      receivedType,
    });
    return {
      success: false,
      error: `Invalid tailoring response: expected a JSON object, received ${receivedType}`,
    };
  }

  const rawSummary =
    typeof candidate.summary === "string" ? candidate.summary : "";
  const rawHeadline =
    typeof candidate.headline === "string" ? candidate.headline : "";
  const rawSkills = Array.isArray(candidate.skills)
    ? candidate.skills
        .filter((item): item is { name: string; keywords: unknown[] } =>
          isPlainObjectSkill(item),
        )
        .map((item) => ({
          name: item.name,
          keywords: item.keywords.filter(
            (kw): kw is string => typeof kw === "string",
          ),
        }))
    : null;

  const summary = sanitizeText(rawSummary);
  const headline = sanitizeText(rawHeadline);
  const skills = rawSkills ?? [];

  if (!summary && !headline && skills.length === 0) {
    logger.warn("AI tailoring response contained no usable tailoring fields", {
      provider: llm.getProvider(),
      hasSummary: false,
      hasHeadline: false,
      hasValidSkillsArray: rawSkills !== null,
      skillsCount: 0,
      keys: Object.keys(candidate).slice(0, 10),
    });
    return {
      success: false,
      error: "AI response contained no usable tailoring fields",
    };
  }

  // Basic validation for partially missing fields
  if (!summary || !headline || rawSkills === null) {
    logger.warn("AI response missing required tailoring fields", {
      provider: llm.getProvider(),
      hasSummary: Boolean(summary),
      hasHeadline: Boolean(headline),
      hasValidSkillsArray: rawSkills !== null,
      skillsCount: skills.length,
    });
  }

  return {
    success: true,
    data: {
      summary,
      headline,
      skills,
    },
  };
}

/**
 * Backwards compatibility wrapper if needed, or alias.
 */
export async function generateSummary(
  jobDescription: string,
  profile: ResumeProfile,
): Promise<{ success: boolean; summary?: string; error?: string }> {
  // If we just need summary, we can discard the rest (or cache it? but here we just return summary)
  const result = await generateTailoring(jobDescription, profile);
  return {
    success: result.success,
    summary: result.data?.summary,
    error: result.error,
  };
}

async function buildTailoringPrompt(
  profile: ResumeProfile,
  jd: string,
  writingStyle: Awaited<ReturnType<typeof getWritingStyle>>,
): Promise<string> {
  const jobDescription = stripHtmlTags(jd);
  const resolvedLanguage = resolveWritingOutputLanguage({
    style: writingStyle,
    profile,
    jobDescription,
  });
  const outputLanguage = getWritingLanguageLabel(resolvedLanguage.language);
  let effectiveConstraints = stripLanguageDirectivesFromConstraints(
    writingStyle.constraints,
  );
  if (writingStyle.summaryMaxWords != null) {
    effectiveConstraints = stripWordLimitFromConstraints(effectiveConstraints);
  }
  if (writingStyle.maxKeywordsPerSkill != null) {
    effectiveConstraints =
      stripKeywordLimitFromConstraints(effectiveConstraints);
  }

  // Extract only needed parts of profile to save tokens
  const relevantProfile = {
    basics: {
      name: profile.basics?.name,
      label: profile.basics?.label, // Original headline
      summary: profile.basics?.summary,
    },
    skills: profile.sections?.skills,
    projects: profile.sections?.projects?.items?.map((p) => ({
      name: p.name,
      description: p.description,
      keywords: p.keywords,
    })),
    experience: profile.sections?.experience?.items?.map((e) => ({
      company: e.company,
      position: e.position,
      summary: e.summary,
    })),
  };

  const template = await getEffectivePromptTemplate("tailoringPromptTemplate");

  return renderPromptTemplate(template, {
    jobDescription,
    profileJson: JSON.stringify(relevantProfile),
    outputLanguage,
    tone: writingStyle.tone,
    formality: writingStyle.formality,
    summaryMaxWordsLine:
      writingStyle.summaryMaxWords != null
        ? ` Maximum ${writingStyle.summaryMaxWords} ${writingStyle.summaryMaxWords === 1 ? "word" : "words"}.`
        : "",
    maxKeywordsPerSkillLine:
      writingStyle.maxKeywordsPerSkill != null
        ? `\n   - Maximum ${writingStyle.maxKeywordsPerSkill} ${writingStyle.maxKeywordsPerSkill === 1 ? "keyword" : "keywords"} per category. If a category has more, keep only the most JD-relevant ones.`
        : "",
    constraintsBullet: effectiveConstraints
      ? `- Additional constraints: ${effectiveConstraints}`
      : "",
    avoidTermsBullet: writingStyle.doNotUse
      ? `- Avoid these words or phrases: ${writingStyle.doNotUse}`
      : "",
  });
}

function isPlainObjectSkill(
  value: unknown,
): value is { name: string; keywords: unknown[] } {
  return (
    isPlainJsonObject(value) &&
    typeof value.name === "string" &&
    Array.isArray(value.keywords)
  );
}

function sanitizeText(text: string): string {
  return text
    .replace(/\*\*[\s\S]*?\*\*/g, "") // remove markdown bold
    .trim();
}
